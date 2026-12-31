import { InvalidAuthSessionExpiryError, liveAuthSession } from "./session";
import { createHash, ECDH, randomBytes, randomUUID } from "node:crypto";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { SolanaJSONRPCErrorCode } from "@solana/web3.js";
import type { Pool, PoolClient } from "pg";
import type { VegakeyAuthSession } from "./auth";
import type { AccountPasskeyConfig } from "./passkeys";
import { accountCanUsePasskeys } from "./passkeys";
import { extractNativePasskeyPublicKey, verifyNativePasskeyAuthentication } from "./native-passkey";
import { withAccountWalletLock } from "./account-wallet-store";
import {
	AccountWalletSponsorshipError,
	parseAccountWalletSponsorshipRequest,
	readAccountWalletSponsorshipBody,
	ACCOUNT_WALLET_SPONSORSHIP_GENESIS,
} from "./account-wallet-sponsorship";
import { createAccountWalletSponsorshipBudget } from "./account-wallet-sponsorship-budget";
import {
	AccountWalletDeviceError,
	approveAccountDevice,
	assertDeviceAwaiting,
	assertDevicePolicy,
	createAccountWalletDeviceService,
	deviceErrorResponse,
	finishAccountDevice,
	isPublicDevicePath,
	readAccountDevice,
} from "./account-wallet-device";
import { createAccountWalletFundingQueue } from "./account-wallet-funding";
import { AccountWalletPermissionLimitError } from "./account-wallet-permissions";
import {
	AccountWalletActivationPendingError,
	AccountWalletUnsupportedJournalError,
	accountWalletRpcErrorCode,
	accountWalletRpcHttpStatus,
	type AccountWalletChain,
	type AccountWalletChainState,
} from "./account-wallet-chain";
import {
	AccountWalletFreshApprovalRequired,
	AccountWalletGrantValidationError,
	accountWalletCreatedGrant,
	type AccountWalletSendIntent,
	type createAccountWalletSend,
} from "./account-wallet-send";

const TTL = 300_000;
interface KeyRow {
	id: string;
	userId: string;
	credentialID: string;
	publicKey: string;
	counter: number;
	transports?: string | null;
}
interface WalletRow {
	account_id: string;
	genesis_hash: string;
	operation_id: string;
	passkey_id: string;
	credential_id: string;
	cose_public_key: string;
	chain_state: AccountWalletChainState;
	approval: { response: AuthenticationResponseJSON; sessionId: string; origin: string };
	status: "pending" | "ready";
	receipt: unknown;
}
interface SendRow {
	operation_id: string;
	account_id: string;
	genesis_hash: string;
	session_id: string;
	origin: string;
	intent: AccountWalletSendIntent;
	approval: AuthenticationResponseJSON | null;
	status: "awaiting" | "pending" | "confirmed" | "failed";
	expires_at: Date;
	consumed_at: Date | null;
	signature: string | null;
	acknowledged_at: Date | null;
}
interface CeremonyRow {
	id: string;
	account_id: string;
	genesis_hash: string;
	session_id: string;
	origin: string;
	passkey_id: string;
	credential_id: string;
	cose_public_key: string;
	challenge: string;
	chain_state: AccountWalletChainState;
	expires_at: Date;
}
export interface AccountWalletDependencies {
	pool: Pool;
	passkeys: AccountPasskeyConfig;
	getSession(input: { headers: Headers }): Promise<VegakeyAuthSession | null>;
	chain(): Promise<AccountWalletChain>;
	send?(): Promise<ReturnType<typeof createAccountWalletSend>>;
	forNetwork?(network: AccountWalletNetwork): AccountWalletRuntime;
	verificationOrigin?: string;
}
export type AccountWalletNetwork = "localnet" | "devnet";
export interface AccountWalletRuntime {
	chain(): Promise<AccountWalletChain>;
	send?(): Promise<ReturnType<typeof createAccountWalletSend>>;
}
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PUBLIC_GENESIS = [
	DEVNET_GENESIS,
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
];
export class AccountWalletError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400,
	) {
		super(message);
	}
}
const rejected = () =>
	new AccountWalletError(
		"wallet_not_accepted",
		"Wallet approval was not accepted. Start again.",
		401,
	);
const unavailable = () =>
	new AccountWalletError("wallet_unavailable", "The account wallet is unavailable.", 503);
function sameKey(
	key: KeyRow,
	row: { passkey_id: string; credential_id: string; cose_public_key: string },
) {
	return (
		key.id === row.passkey_id &&
		key.credentialID === row.credential_id &&
		key.publicKey === row.cose_public_key
	);
}
function sameNativeRoot(key: KeyRow, state: AccountWalletChainState) {
	const native = extractNativePasskeyPublicKey(Buffer.from(key.publicKey, "base64"));
	return (
		native.algorithm === (state.algorithm ?? "ml-dsa-44") &&
		Buffer.from(native.publicKey).toString("base64") === state.rawPublicKeyBase64
	);
}
function inputString(value: unknown): string {
	if (typeof value !== "string" || !value || value.length > 2048) throw rejected();
	return value;
}
/** Keep database statements, URLs, key material and native assertions out of diagnostics. */
function failureCode(error: unknown): string {
	if (error instanceof InvalidAuthSessionExpiryError) return "wallet_session_expiry_invalid";
	if ([429, 502, 503, 504].includes(accountWalletRpcHttpStatus(error) ?? 0))
		return "wallet_rpc_unavailable";
	const rpcCode = accountWalletRpcErrorCode(error);
	if (rpcCode !== undefined) {
		switch (rpcCode) {
			case SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED:
				return "wallet_rpc_context_pending";
			case SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_NODE_UNHEALTHY:
				return "wallet_rpc_node_unhealthy";
			case -32603:
				return "wallet_rpc_unavailable";
			case SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE:
				return "wallet_transaction_preflight_failed";
			case SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_TRANSACTION_SIGNATURE_VERIFICATION_FAILURE:
				return "wallet_transaction_signature_invalid";
			case SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_TRANSACTION_PRECOMPILE_VERIFICATION_FAILURE:
				return "wallet_transaction_precompile_invalid";
			default:
				return "wallet_rpc_error";
		}
	}
	if (error && typeof error === "object" && "code" in error) {
		const code = error.code;
		if (typeof code === "string" && /^(?:[0-9A-Z]{5}|E[A-Z_]{2,40})$/.test(code)) return code;
	}
	if (error instanceof Error) {
		if (
			[
				"Unsupported or duplicate client JSON property",
				"Escaped client JSON is unsupported",
				"Client JSON must be an object",
			].includes(error.message)
		)
			return "wallet_assertion_profile_unsupported";
		if (error.message.startsWith("VEGAKEY_ACCOUNT_WALLET_")) return "wallet_configuration_missing";
		if (error.message === "Wallet RPC genesis mismatch") return "wallet_genesis_mismatch";
		if (error.message === "Wallet deployment binding mismatch")
			return "wallet_deployment_binding_mismatch";
		if (
			error.message.startsWith("Finalized wallet") ||
			error.message === "Finalized activation transaction has no activated wallet state"
		)
			return "wallet_state_mismatch";
		if (error.message === "Invalid finalized wallet context slot")
			return "wallet_rpc_context_invalid";
		if (error.message === "Invalid finalized wallet journal slot")
			return "wallet_journal_slot_invalid";
		if (error.message === "Activation challenge changed after approval")
			return "wallet_activation_approval_mismatch";
		if (error.message.startsWith("Wallet program must")) return "wallet_program_mismatch";
		if (error.name === "TimeoutError" || error.name === "AbortError") return "wallet_rpc_timeout";
	}
	return "wallet_internal_error";
}
function network(genesisHash: string): "localnet" | "devnet" | "testnet" {
	if (genesisHash === "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") return "devnet";
	if (genesisHash === "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY") return "testnet";
	if (genesisHash === "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw unavailable();
	return "localnet";
}
const WEBAUTHN_TRANSPORTS = new Set(["ble", "hybrid", "internal", "nfc", "usb"]);
function publicWallet(row: WalletRow, key?: KeyRow) {
	const state = row.chain_state;
	const credentialTransports: readonly string[] =
		key && sameKey(key, row)
			? [...new Set(key.transports?.split(",").map((value) => value.trim()) ?? [])].filter(
					(value) => WEBAUTHN_TRANSPORTS.has(value),
				)
			: [];
	return {
		accountId: row.account_id,
		passkeyId: row.passkey_id,
		credentialId: row.credential_id,
		...(credentialTransports.length ? { credentialTransports } : {}),
		algorithm: state.algorithm ?? "ml-dsa-44",
		publicKey: state.rawPublicKeyBase64,
		programAddress: state.programAddress,
		walletAddress: state.walletAddress,
		address: state.vaultAddress,
		genesisHash: state.genesisHash,
		domain: state.domain,
		rpId: state.rpId,
		origins: state.origins,
		network: network(state.genesisHash),
	};
}

/** Cookies locate an account. Only a fresh enrolled native key can authorize binding. */
export function createAccountWalletHandler(dependencies: AccountWalletDependencies) {
	const handlers = new Map<
		AccountWalletNetwork | undefined,
		(request: Request) => Promise<Response>
	>();
	return async (request: Request) => {
		const selected = new URL(request.url).searchParams.getAll("network");
		if (
			selected.length > 1 ||
			(selected.length === 1 && !["localnet", "devnet"].includes(selected[0]!))
		)
			return json(
				{ error: { code: "invalid_wallet_network", message: "Choose localnet or devnet." } },
				400,
			);
		const network = selected[0] as AccountWalletNetwork | undefined;
		let handler = handlers.get(network);
		if (!handler) {
			if (network && !dependencies.forNetwork)
				return json(
					{
						error: {
							code: "wallet_network_unavailable",
							message: "This wallet network is not configured.",
						},
					},
					503,
				);
			try {
				const runtime = network ? dependencies.forNetwork!(network) : dependencies;
				const scoped = { ...dependencies, chain: runtime.chain };
				delete scoped.send;
				if (runtime.send) scoped.send = runtime.send;
				handler = createAccountWalletNetworkHandler(scoped, network);
				handlers.set(network, handler);
			} catch {
				return json(
					{
						error: {
							code: "wallet_network_unavailable",
							message: "This wallet network is not configured.",
						},
					},
					503,
				);
			}
		}
		return handler(request);
	};
}

function createAccountWalletNetworkHandler(
	dependencies: AccountWalletDependencies,
	selectedNetwork?: AccountWalletNetwork,
) {
	const funding = createAccountWalletFundingQueue(dependencies);
	const { pool, passkeys } = dependencies;
	async function genesis() {
		const value = (await dependencies.chain()).getDeployment?.().genesisHash;
		if (value && selectedNetwork && network(value) !== selectedNetwork) throw unavailable();
		return value;
	}
	// Concrete runtimes always supply exact genesis metadata. Classification is
	// retained for injected legacy adapters and durable history without chain I/O.
	function scope(alias = "") {
		const column = `${alias ? `${alias}.` : ""}"genesis_hash"`;
		return selectedNetwork === "devnet"
			? `${column} = '${DEVNET_GENESIS}'`
			: selectedNetwork === "localnet"
				? `${column} NOT IN (${PUBLIC_GENESIS.map((value) => `'${value}'`).join(",")})`
				: "TRUE";
	}
	async function assertRoot(
		client: Pick<PoolClient, "query">,
		accountId: string,
		selected: KeyRow,
	) {
		const retained = await client.query<WalletRow>(
			'SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1',
			[accountId],
		);
		if (retained.rows.some((wallet) => !sameKey(selected, wallet)))
			throw new AccountWalletError(
				"wallet_root_mismatch",
				"Use the passkey that owns this wallet.",
				409,
			);
	}
	async function key(
		client: Pick<PoolClient, "query">,
		accountId: string,
		id: string,
	): Promise<KeyRow> {
		const result = await client.query<KeyRow>(
			'SELECT * FROM "passkey" WHERE "userId" = $1 AND "id" = $2',
			[accountId, id],
		);
		if (!result.rows[0]) throw rejected();
		return result.rows[0];
	}
	async function live(
		client: Pick<PoolClient, "query">,
		session: VegakeyAuthSession,
		lock = false,
	) {
		const result = await client.query(
			`SELECT s."id", clock_timestamp() AS checked_at FROM "session" s JOIN "user" u ON u."id" = s."userId"
			WHERE s."id" = $1 AND s."userId" = $2 AND s."expiresAt" > clock_timestamp()
			AND ((u."email" IS NULL AND u."emailVerified" = false) OR (u."email" IS NOT NULL AND u."email" <> '' AND u."emailVerified" = true))
			${lock ? "FOR UPDATE OF s, u" : ""}`,
			[session.session.id, session.user.id],
		);
		if (result.rowCount !== 1) throw rejected();
		return result.rows[0].checked_at as Date;
	}
	async function read(client: Pick<PoolClient, "query">, accountId: string) {
		const expectedGenesis = dependencies.forNetwork ? await genesis() : undefined;
		const result = await client.query<WalletRow>(
			`SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1 AND ${expectedGenesis ? '"genesis_hash" = $2' : scope()}`,
			expectedGenesis ? [accountId, expectedGenesis] : [accountId],
		);
		if (result.rows.length > 1) throw unavailable();
		return result.rows[0];
	}
	async function reconcile(client: PoolClient, session: VegakeyAuthSession, row: WalletRow) {
		await live(client, session);
		const currentKey = await key(client, session.user.id, row.passkey_id);
		if (
			!sameKey(currentKey, row) ||
			!sameNativeRoot(currentKey, row.chain_state) ||
			row.chain_state.rpId !== passkeys.rpID ||
			JSON.stringify(row.chain_state.origins) !== JSON.stringify(passkeys.origins)
		)
			throw new AccountWalletError(
				"wallet_state_mismatch",
				"The account wallet is unavailable.",
				503,
			);
		const chain = await dependencies.chain();
		const result = await chain.reconcile(row.chain_state, async (state) => {
			await live(client, session);
			if (!sameKey(await key(client, session.user.id, row.passkey_id), row)) throw rejected();
			const saved = await client.query(
				'UPDATE "vegakey_account_wallet" SET "chain_state" = $2::jsonb, "updated_at" = now() WHERE "account_id" = $1 AND "operation_id" = $3',
				[row.account_id, JSON.stringify(state), row.operation_id],
			);
			if (saved.rowCount !== 1) throw rejected();
			row.chain_state = structuredClone(state);
		});
		await live(client, session);
		if (!sameKey(await key(client, session.user.id, row.passkey_id), row)) throw rejected();
		if (result.status === "finalized") {
			const completed = await client.query(
				'UPDATE "vegakey_account_wallet" SET "status" = \'ready\', "receipt" = $2::jsonb, "updated_at" = now() WHERE "account_id" = $1 AND "operation_id" = $3',
				[row.account_id, JSON.stringify(result.receipt), row.operation_id],
			);
			if (completed.rowCount !== 1) throw rejected();
			row.status = "ready";
			row.receipt = result.receipt;
			if (
				row.chain_state.localnetFundingSecretBase64 &&
				!row.chain_state.localnetFundingTransactions?.some((tx) => tx.status === "finalized")
			)
				funding.schedule(row.account_id, row.operation_id);
		} else if (row.status === "ready") {
			const reset = await client.query(
				`UPDATE "vegakey_account_wallet" SET "status" = 'pending', "receipt" = NULL, "updated_at" = now() WHERE "account_id" = $1 AND "operation_id" = $2`,
				[row.account_id, row.operation_id],
			);
			if (reset.rowCount !== 1) throw rejected();
			row.status = "pending";
			row.receipt = null;
		}
		return {
			status: result.status === "finalized" ? "ready" : result.status,
			wallet: publicWallet(row, currentKey),
		};
	}
	async function readyWallet(client: PoolClient, session: VegakeyAuthSession) {
		const row = await read(client, session.user.id);
		if (!row)
			throw new AccountWalletError(
				"wallet_not_ready",
				"Connect your wallet before continuing.",
				409,
			);
		// A prior reconciliation can leave a confirmed binding pending after an
		// uncertain RPC result. Recheck it before deciding whether it is usable.
		if ((await reconcile(client, session, row)).status !== "ready")
			throw new AccountWalletError(
				"wallet_not_ready",
				"Wait for your wallet confirmation before continuing.",
				409,
			);
		return row;
	}
	async function sendDriver() {
		if (!dependencies.send) throw unavailable();
		return dependencies.send();
	}
	async function pendingRootMutation(client: PoolClient, accountId: string, genesisHash: string) {
		const result = await client.query(
			`SELECT "operation_id" FROM "vegakey_account_wallet_send" WHERE "account_id" = $1 AND "genesis_hash" = $2 AND "status" = 'pending'
			UNION ALL SELECT "operation_id" FROM "vegakey_account_wallet_revoke" WHERE "account_id" = $1 AND "genesis_hash" = $2 AND "status" = 'pending'
			UNION ALL SELECT "operation_id" FROM "vegakey_account_wallet_create" WHERE "account_id" = $1 AND "genesis_hash" = $2 AND "status" = 'pending' LIMIT 1`,
			[accountId, genesisHash],
		);
		if (result.rows.length)
			throw new AccountWalletError(
				"wallet_action_pending",
				"Check the pending wallet action before approving another.",
				409,
			);
	}
	async function runSend(
		client: PoolClient,
		session: VegakeyAuthSession | null,
		wallet: WalletRow,
		send: SendRow,
		readOnly = false,
		revoke = false,
		create = false,
		deviceLinked = false,
		runtime: AccountWalletRuntime = dependencies,
	) {
		const accountId = wallet.account_id;
		if (send.genesis_hash !== undefined && send.genesis_hash !== wallet.chain_state.genesisHash)
			throw rejected();
		async function checkApprovalOwner() {
			if (session) await live(client, session);
			else {
				const linked = await client.query(
					`SELECT "id" FROM "vegakey_account_wallet_device" WHERE "operation_id" = $1 AND "account_id" = $2 AND "approved_at" IS NOT NULL AND "state" = 'approved'`,
					[send.operation_id, accountId],
				);
				if (linked.rowCount !== 1 || !create || !send.approval) throw rejected();
			}
			const selected = await key(client, accountId, wallet.passkey_id);
			if (
				!sameKey(selected, wallet) ||
				!sameNativeRoot(selected, wallet.chain_state) ||
				wallet.chain_state.rpId !== passkeys.rpID ||
				JSON.stringify(wallet.chain_state.origins) !== JSON.stringify(passkeys.origins)
			)
				throw rejected();
		}
		const table = create
			? "vegakey_account_wallet_create"
			: revoke
				? "vegakey_account_wallet_revoke"
				: "vegakey_account_wallet_send";
		if (send.status === "confirmed" && !revoke && !create)
			return { status: "confirmed", operationId: send.operation_id, signature: send.signature };
		if (readOnly && send.status === "failed")
			return {
				status: "failed",
				operationId: send.operation_id,
				signature: send.signature ?? send.intent.journal.at(-1)?.transaction.signature,
				code: "wallet_fresh_approval_required",
				...(revoke ? { target: send.intent.revoke } : {}),
				...(create ? { grant: accountWalletCreatedGrant(send.intent) } : {}),
			};
		if (
			(send.status !== "pending" && !((revoke || create) && send.status === "confirmed")) ||
			!send.approval
		)
			throw new AccountWalletError(
				"wallet_fresh_approval_required",
				"Request a new passkey approval before continuing.",
				409,
			);
		await checkApprovalOwner();
		try {
			if (!runtime.send) throw unavailable();
			const driver = await runtime.send();
			const execute = create
				? driver.executeCreate
				: revoke
					? driver.executeRevoke
					: driver.executeSend;
			const reconcileAction = create
				? driver.reconcileCreate
				: revoke
					? driver.reconcileRevoke
					: driver.reconcileSend;
			if (!execute || !reconcileAction) throw unavailable();
			const result = readOnly
				? await reconcileAction(wallet.chain_state, send.intent)
				: await execute(wallet.chain_state, send.intent, send.approval, async (intent) => {
						await checkApprovalOwner();
						const saved = await client.query(
							`UPDATE "${table}" SET "intent" = $2::jsonb, "updated_at" = now() WHERE "operation_id" = $1 AND "account_id" = $3`,
							[send.operation_id, JSON.stringify(intent), accountId],
						);
						if (saved.rowCount !== 1) throw rejected();
						send.intent = structuredClone(intent);
					});
			await checkApprovalOwner();
			if (result.status === "confirmed") {
				const completed = await client.query(
					`UPDATE "${table}" SET "status" = 'confirmed', "signature" = $2, "updated_at" = now() WHERE "operation_id" = $1 AND "account_id" = $3`,
					[send.operation_id, result.signature, accountId],
				);
				if (completed.rowCount !== 1) throw rejected();
			}
			const publicResult = {
				...result,
				...(create && result.status === "confirmed" ? { wallet: publicWallet(wallet) } : {}),
				operationId: send.operation_id,
				...(revoke ? { target: send.intent.revoke } : {}),
				...(create ? { grant: accountWalletCreatedGrant(send.intent) } : {}),
				...(revoke && result.snapshot
					? {
							snapshot: {
								accountId,
								checkedAt: session ? (await live(client, session)).getTime() : Date.now(),
								state: "available",
								wallet: {
									walletAddress: wallet.chain_state.walletAddress,
									vaultAddress: wallet.chain_state.vaultAddress,
									programAddress: wallet.chain_state.programAddress,
									genesisHash: wallet.chain_state.genesisHash,
									network: network(wallet.chain_state.genesisHash),
								},
								...result.snapshot,
							},
						}
					: {}),
			};
			if (deviceLinked) await finishAccountDevice(client, send.operation_id, publicResult);
			return publicResult;
		} catch (error) {
			if (error instanceof AccountWalletFreshApprovalRequired) {
				const completed = await client.query(
					`UPDATE "${table}" SET "status" = 'failed', "updated_at" = now() WHERE "operation_id" = $1 AND "account_id" = $2`,
					[send.operation_id, accountId],
				);
				if (completed.rowCount !== 1) throw rejected();
				await checkApprovalOwner();
				if (deviceLinked)
					await finishAccountDevice(client, send.operation_id, { status: "failed" });
				if (readOnly)
					return {
						status: "failed",
						operationId: send.operation_id,
						signature: send.intent.journal.at(-1)?.transaction.signature,
						code: error.code,
						...(revoke ? { target: send.intent.revoke } : {}),
						...(create ? { grant: accountWalletCreatedGrant(send.intent) } : {}),
					};
				throw new AccountWalletError(error.code, error.message, 409);
			}
			throw error;
		}
	}
	const device = createAccountWalletDeviceService({
		pool,
		...(selectedNetwork ? { network: selectedNetwork } : {}),
		async getNetwork() {
			if (selectedNetwork) return selectedNetwork;
			if (!dependencies.forNetwork) return undefined;
			const value = await genesis();
			if (!value) throw unavailable();
			const retainedNetwork = network(value);
			if (retainedNetwork === "testnet") throw unavailable();
			return retainedNetwork;
		},
		verificationOrigin: dependencies.verificationOrigin ?? passkeys.origins[0]!,
		async resume(accountId, operationId) {
			await withAccountWalletLock(pool, accountId, async (client) => {
				const operation = (
					await client.query<SendRow>(
						'SELECT * FROM "vegakey_account_wallet_create" WHERE "operation_id" = $1 AND "account_id" = $2',
						[operationId, accountId],
					)
				).rows[0];
				if (!operation) throw rejected();
				const wallet = (
					await client.query<WalletRow>(
						'SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1 AND "genesis_hash" = $2',
						[accountId, operation.genesis_hash],
					)
				).rows[0];
				if (!wallet || wallet.status !== "ready") throw unavailable();
				const retainedNetwork = network(wallet.chain_state.genesisHash);
				if (retainedNetwork === "testnet") throw unavailable();
				const runtime = dependencies.forNetwork?.(retainedNetwork) ?? dependencies;
				if (operation.status === "failed") {
					await finishAccountDevice(client, operationId, { status: "failed" });
					return;
				}
				try {
					await runSend(client, null, wallet, operation, false, false, true, true, runtime);
				} catch (error) {
					if (
						!(
							error instanceof AccountWalletError && error.code === "wallet_fresh_approval_required"
						)
					)
						throw error;
				}
			});
		},
	});
	return async (request: Request): Promise<Response> => {
		let operation = "unknown";
		let phase:
			| "operation"
			| "session_read"
			| "live_session"
			| "runtime_initialize"
			| "wallet_lock"
			| "wallet_read"
			| "unbound_live_session"
			| "wallet_reconcile" = "operation";
		try {
			const url = new URL(request.url);
			const path = url.pathname.slice(url.pathname.indexOf("/wallet") + "/wallet".length) || "/";
			const walletRead = request.method === "GET" && path === "/";
			if (isPublicDevicePath(path)) return device.handle(request, path);
			const revoke =
				path === "/grants/revoke-options" ||
				path === "/grants/revoke" ||
				path === "/grants/revoke/reconcile";
			const create = [
				"/grants/create-options",
				"/grants/create",
				"/grants/create/reconcile",
			].includes(path);
			const actionTable = create
				? "vegakey_account_wallet_create"
				: revoke
					? "vegakey_account_wallet_revoke"
					: "vegakey_account_wallet_send";
			if (
				[
					"/",
					"/receive",
					"/balance",
					"/approvals",
					"/grants",
					"/agents",
					"/grants/create-options",
					"/grants/create",
					"/grants/create/reconcile",
					"/grants/revoke-options",
					"/grants/revoke",
					"/grants/revoke/reconcile",
					"/connect-options",
					"/connect",
					"/send-options",
					"/send",
					"/send/reconcile",
					"/send/acknowledge",
					"/sponsorship",
				].includes(path)
			)
				operation = `${request.method} ${path}`;
			let origin = request.headers.get("origin");
			if (!origin && request.method === "GET") {
				try {
					origin = new URL(request.headers.get("referer") ?? "").origin;
				} catch {
					/* Reject below. */
				}
			}
			if (!origin || !passkeys.origins.includes(origin))
				throw new AccountWalletError(
					"origin_not_allowed",
					"The request Origin is not allowed.",
					403,
				);
			const headers = new Headers(request.headers);
			headers.delete("authorization");
			if (walletRead) phase = "session_read";
			const session = liveAuthSession(await dependencies.getSession({ headers }));
			const body =
				request.method === "POST"
					? path === "/sponsorship"
						? await readAccountWalletSponsorshipBody(request)
						: ((await request.json()) as Record<string, unknown>)
					: {};
			if (!body || typeof body !== "object" || Array.isArray(body)) throw rejected();
			const expectedAccountId =
				request.method === "GET"
					? url.searchParams.get("expectedAccountId")
					: body.expectedAccountId;
			if (
				!session ||
				session.session.userId !== session.user.id ||
				!accountCanUsePasskeys(session.user) ||
				expectedAccountId !== session.user.id
			)
				throw rejected();
			if (walletRead) phase = "live_session";
			await live(pool, session);
			if (path === "/sponsorship" && request.method === "POST") {
				if (
					selectedNetwork !== "devnet" ||
					(await genesis()) !== ACCOUNT_WALLET_SPONSORSHIP_GENESIS
				)
					throw new AccountWalletSponsorshipError(
						"Grant sponsorship requires the selected Devnet wallet.",
						409,
					);
				const input = parseAccountWalletSponsorshipRequest(body);
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						const row = await read(client, session.user.id);
						if (
							!row ||
							row.status !== "ready" ||
							row.genesis_hash !== ACCOUNT_WALLET_SPONSORSHIP_GENESIS ||
							body.walletAddress !== row.chain_state.walletAddress
						)
							throw new AccountWalletSponsorshipError(
								"Connect the selected Devnet wallet before requesting sponsorship.",
								409,
							);
						const retainedState = JSON.stringify(row.chain_state);
						const recheck = async () => {
							await live(client, session);
							const current = await read(client, session.user.id);
							const root = await key(client, session.user.id, row.passkey_id);
							if (
								!current ||
								current.operation_id !== row.operation_id ||
								current.status !== "ready" ||
								JSON.stringify(current.chain_state) !== retainedState ||
								!sameKey(root, current) ||
								!sameNativeRoot(root, current.chain_state) ||
								current.chain_state.rpId !== passkeys.rpID ||
								JSON.stringify(current.chain_state.origins) !== JSON.stringify(passkeys.origins)
							)
								throw rejected();
							await assertRoot(client, session.user.id, root);
						};
						await recheck();
						const budget = createAccountWalletSponsorshipBudget(
							client,
							session.user.id,
							row.genesis_hash,
						);
						await budget.request();
						const chain = await dependencies.chain();
						if (!chain.sponsorGrant) throw unavailable();
						const result = await chain.sponsorGrant(row.chain_state, input, {
							charge: budget.charge,
							recheck,
						});
						await recheck();
						return { jsonrpc: "2.0", id: body.id, result };
					}),
				);
			}
			const browserDeviceCode =
				request.method === "GET" ? (url.searchParams.get("userCode") ?? undefined) : body.userCode;
			// All short-code entrypoints share durable lookup limits, including native
			// create selectors. Recheck the association under the mutation lock below.
			if ((create && browserDeviceCode !== undefined) || path === "/device/deny")
				await device.view(pool, session.user.id, browserDeviceCode);
			if (path === "/device" && request.method === "GET")
				return json(await device.view(pool, session.user.id, url.searchParams.get("userCode")));
			if (path === "/device/deny" && request.method === "POST") {
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						await client.query("BEGIN");
						try {
							await live(client, session, true);
							const result = await device.deny(client, session.user.id, body.userCode);
							await client.query("COMMIT");
							return result;
						} catch (error) {
							await client.query("ROLLBACK");
							throw error;
						}
					}),
				);
			}
			if (request.method === "GET" && (path === "/grants" || path === "/agents")) {
				const displayMetadata = url.searchParams.getAll("displayMetadata");
				if (
					displayMetadata.length > 1 ||
					(displayMetadata.length === 1 && !["full", "none"].includes(displayMetadata[0]!))
				)
					throw new AccountWalletError(
						"invalid_display_metadata",
						"displayMetadata must be full or none.",
						400,
					);
				const row = await read(pool, session.user.id);
				if (!row || row.status !== "ready") {
					const checkedAt = await live(pool, session);
					return json({
						accountId: session.user.id,
						checkedAt: checkedAt.getTime(),
						state: row ? "pending" : "unbound",
					});
				}
				const currentKey = await key(pool, session.user.id, row.passkey_id);
				if (
					!sameKey(currentKey, row) ||
					!sameNativeRoot(currentKey, row.chain_state) ||
					row.chain_state.rpId !== passkeys.rpID ||
					JSON.stringify(row.chain_state.origins) !== JSON.stringify(passkeys.origins)
				)
					throw unavailable();
				const chain = await dependencies.chain();
				if (!chain.getGrants) throw unavailable();
				const snapshot = await (displayMetadata.length
					? chain.getGrants(row.chain_state, {
							displayMetadata: displayMetadata[0] as "full" | "none",
						})
					: chain.getGrants(row.chain_state));
				// Algorithm alone does not establish agent provenance. Only the dedicated
				// confirmed enrollment journal can identify an agent-owned software key.
				const agents: {
					name: null;
					publicKey: string;
					signerAddress: string;
					policyAddress: string;
				}[] = [];
				if (path === "/agents" && snapshot.grants.length) {
					const retained = await pool.query<{
						public_key: string;
						signer_address: string;
						policy_address: string;
						policy_base64: string;
						policy_hash: string;
						grant_id: string;
					}>(
						`SELECT DISTINCT "intent"->'create'->>'publicKey' AS public_key,
						 "intent"->'create'->>'signerAddress' AS signer_address,
						 "intent"->'create'->>'policyAddress' AS policy_address,
						 "intent"->'create'->>'policyBase64' AS policy_base64,
						 "intent"->'create'->>'policyHash' AS policy_hash,
						 "intent"->>'nonce' AS grant_id
						 FROM "vegakey_account_wallet_create"
						 WHERE "account_id" = $1 AND "status" = 'confirmed'
						 AND "genesis_hash" = $3
						 AND "approval" IS NOT NULL AND "signature" IS NOT NULL
						 AND "intent"->>'action' = 'create'
						 AND "intent"->'create'->>'signerAddress' = ANY($2::text[])`,
						[
							session.user.id,
							snapshot.grants.map((grant) => grant.signerAddress),
							row.chain_state.genesisHash,
						],
					);
					for (const grant of snapshot.grants) {
						if (grant.algorithm !== "es256") continue;
						const matches = retained.rows.filter(
							(enrollment) =>
								enrollment.signer_address === grant.signerAddress &&
								enrollment.policy_address === grant.policyAddress &&
								enrollment.policy_base64 === grant.policyBase64 &&
								enrollment.policy_hash === grant.policyHash &&
								enrollment.grant_id === grant.grantId,
						);
						if (!matches.length) continue;
						if (matches.length !== 1) throw unavailable();
						const publicKey = matches[0]!.public_key;
						const bytes = Buffer.from(publicKey, "base64");
						if (bytes.length !== 33 || bytes.toString("base64") !== publicKey) throw unavailable();
						ECDH.convertKey(bytes, "prime256v1", undefined, undefined, "compressed");
						agents.push({
							name: null,
							publicKey,
							signerAddress: grant.signerAddress,
							policyAddress: grant.policyAddress,
						});
					}
				}
				const checkedAt = await live(pool, session);
				if (!sameKey(await key(pool, session.user.id, row.passkey_id), row)) throw rejected();
				return json({
					accountId: session.user.id,
					checkedAt: checkedAt.getTime(),
					state: "available",
					capabilities: chain.getCapabilities?.(row.chain_state) ?? {
						permissionVersion: 0,
						policyEnrollment: false,
					},
					wallet: {
						walletAddress: row.chain_state.walletAddress,
						vaultAddress: row.chain_state.vaultAddress,
						programAddress: row.chain_state.programAddress,
						genesisHash: row.chain_state.genesisHash,
						network: network(row.chain_state.genesisHash),
					},
					...snapshot,
					...(path === "/agents"
						? {
								agents,
								grants: snapshot.grants.filter((grant) =>
									agents.some((agent) => agent.signerAddress === grant.signerAddress),
								),
							}
						: {}),
				});
			}
			if (request.method === "GET" && path === "/approvals") {
				// This is durable history, not chain reconciliation or current authority.
				// Legacy injected adapters need no driver. Configured registries resolve
				// the default deployment metadata without reconciling or spending.
				const historyGenesis =
					!selectedNetwork && dependencies.forNetwork ? await genesis() : undefined;
				const historyScope = (alias: string) =>
					historyGenesis ? `${alias}."genesis_hash" = $2` : scope(alias);
				const result = await pool.query<{
					id: string;
					kind: "wallet-connection" | "sol-transfer";
					origin: string;
					approved_at: Date;
					status: "pending" | "confirmed" | "failed";
					wallet_address: string;
					genesis_hash: string;
					recipient: string | null;
					amount_lamports: string | null;
					signature: string | null;
				}>(
					`SELECT a."operation_id" AS id, 'wallet-connection' AS kind, a."origin", a."approved_at",
						CASE WHEN w."status" = 'ready' THEN 'confirmed' ELSE 'pending' END AS status,
						a."wallet_address", a."genesis_hash", NULL::text AS recipient,
						NULL::text AS amount_lamports, NULL::text AS signature
					FROM "vegakey_account_wallet_approval" a
					JOIN "vegakey_account_wallet" w ON w."account_id" = a."account_id" AND w."genesis_hash" = a."genesis_hash"
					WHERE a."account_id" = $1 AND ${historyScope("a")}
					UNION ALL
					SELECT s."operation_id", 'sol-transfer', s."origin", s."approved_at", s."status",
						w."chain_state"->>'vaultAddress', w."chain_state"->>'genesisHash',
						s."intent"->>'recipient', s."intent"->>'lamports',
						CASE WHEN s."status" = 'confirmed' THEN s."signature" ELSE NULL END
					FROM "vegakey_account_wallet_send" s
					JOIN "vegakey_account_wallet" w ON w."account_id" = s."account_id" AND w."genesis_hash" = s."genesis_hash"
					WHERE s."account_id" = $1 AND ${historyScope("s")} AND s."approval" IS NOT NULL AND s."approval" <> 'null'::jsonb
					AND s."approved_at" IS NOT NULL AND s."status" IN ('pending', 'confirmed', 'failed')
					ORDER BY approved_at DESC, id`,
					historyGenesis ? [session.user.id, historyGenesis] : [session.user.id],
				);
				const checkedAt = await live(pool, session);
				return json({
					accountId: session.user.id,
					checkedAt: checkedAt.getTime(),
					approvals: result.rows.map((row) => ({
						id: row.id,
						kind: row.kind,
						origin: row.origin,
						approvedAt: row.approved_at.getTime(),
						status: row.status,
						walletAddress: row.wallet_address,
						network: network(row.genesis_hash),
						...(row.kind === "sol-transfer"
							? { recipient: row.recipient, amountLamports: row.amount_lamports }
							: {}),
						...(row.signature ? { signature: row.signature } : {}),
					})),
				});
			}
			if (request.method === "GET" && path === "/receive") {
				// Receiving uses the retained binding, even while activation or RPC
				// confirmation is pending. Never initialize a driver or resume its journal.
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						await live(client, session);
						const retained = await client.query<WalletRow>(
							`SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1 AND ${scope()}`,
							[session.user.id],
						);
						// Several offline ledgers may be retained. Do not choose an arbitrary
						// address or contact an RPC server to decide which one to display.
						if (retained.rows.length > 1) throw unavailable();
						const row = retained.rows[0];
						if (!row) {
							await live(client, session);
							return { status: "unbound" };
						}
						const currentKey = await key(client, session.user.id, row.passkey_id);
						if (
							!sameKey(currentKey, row) ||
							!sameNativeRoot(currentKey, row.chain_state) ||
							row.genesis_hash !== row.chain_state.genesisHash ||
							row.chain_state.rpId !== passkeys.rpID ||
							JSON.stringify(row.chain_state.origins) !== JSON.stringify(passkeys.origins) ||
							(row.status !== "ready" && row.status !== "pending")
						)
							throw new AccountWalletError(
								"wallet_state_mismatch",
								"The account wallet is unavailable.",
								503,
							);
						if (!sameKey(await key(client, session.user.id, row.passkey_id), row)) throw rejected();
						await live(client, session);
						return { status: row.status, wallet: publicWallet(row, currentKey) };
					}),
				);
			}
			if (request.method === "GET" && path === "/") {
				// Missing configuration never looks like a successful wallet connection.
				phase = "runtime_initialize";
				await dependencies.chain();
				phase = "wallet_lock";
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						phase = "wallet_read";
						const row = await read(client, session.user.id);
						if (!row) {
							phase = "unbound_live_session";
							await live(client, session);
							return { status: "unbound" };
						}
						phase = "wallet_reconcile";
						return reconcile(client, session, row);
					}),
				);
			}
			if (request.method === "GET" && path === "/balance") {
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						const row = await readyWallet(client, session);
						const lamports = await (await dependencies.chain()).getBalance(row.chain_state);
						await live(client, session);
						return {
							address: row.chain_state.vaultAddress,
							lamports: lamports.toString(),
							network: network(row.chain_state.genesisHash),
						};
					}),
				);
			}
			if (request.method === "POST" && path === "/connect-options") {
				const chain = await dependencies.chain();
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						await live(client, session);
						const existing = await read(client, session.user.id);
						let selectedId =
							typeof body.passkeyId === "string" ? body.passkeyId : existing?.passkey_id;
						if (!selectedId) {
							const count = await client.query(
								'SELECT "id" FROM "passkey" WHERE "userId" = $1 LIMIT 1',
								[session.user.id],
							);
							throw new AccountWalletError(
								count.rowCount ? "wallet_passkey_required" : "passkey_required",
								"Choose a device passkey to connect your wallet.",
								409,
							);
						}
						const selected = await key(client, session.user.id, selectedId);
						await assertRoot(client, session.user.id, selected);
						let native: ReturnType<typeof extractNativePasskeyPublicKey>;
						try {
							native = extractNativePasskeyPublicKey(Buffer.from(selected.publicKey, "base64"));
						} catch {
							throw new AccountWalletError(
								"wallet_passkey_required",
								"Use a supported device passkey to connect your wallet.",
								409,
							);
						}
						if (existing && !sameKey(selected, existing))
							throw new AccountWalletError(
								"wallet_root_mismatch",
								"Use the passkey that owns this wallet.",
								409,
							);
						const operationId = randomUUID();
						const ceremonyContextBase64 = createHash("sha256")
							.update(
								JSON.stringify({
									action: "activate-account-wallet-v1",
									accountId: session.user.id,
									sessionId: session.session.id,
									origin,
									operationId,
									credentialId: selected.credentialID,
									cosePublicKey: selected.publicKey,
									nonce: randomBytes(32).toString("base64"),
								}),
							)
							.digest("base64");
						let state =
							existing?.chain_state ??
							(await chain.prepare({
								algorithm: native.algorithm,
								ceremonyContextBase64,
								rawPublicKeyBase64: Buffer.from(native.publicKey).toString("base64"),
								rpId: passkeys.rpID,
								origins: [...passkeys.origins],
							}));
						const activating =
							!existing || (await reconcile(client, session, existing)).status !== "ready";
						if (existing && activating) {
							state = await chain.prepareApproval(
								existing.chain_state,
								async (next) => {
									await live(client, session);
									if (!sameKey(await key(client, session.user.id, existing.passkey_id), existing))
										throw rejected();
									const saved = await client.query(
										`UPDATE "vegakey_account_wallet" SET "chain_state" = $2::jsonb, "status" = 'pending', "receipt" = NULL, "updated_at" = now() WHERE "account_id" = $1 AND "operation_id" = $3`,
										[session.user.id, JSON.stringify(next), existing.operation_id],
									);
									if (saved.rowCount !== 1) throw rejected();
									existing.chain_state = structuredClone(next);
								},
								{ ceremonyContextBase64 },
							);
						}
						if (
							activating &&
							(!state.activation ||
								state.activation.ceremonyContextBase64 !== ceremonyContextBase64)
						)
							throw unavailable();
						// The server ceremony uses wall time. Activation expiry is enforced separately
						// against chain time, which can lag the server clock on a persistent local ledger.
						const expiresAt = new Date(Date.now() + TTL);
						const challenge = activating
							? state.activation!.challenge
							: createHash("sha256")
									.update(
										JSON.stringify({
											action: "connect-account-wallet-v1",
											nonce: randomBytes(32).toString("base64url"),
											accountId: session.user.id,
											sessionId: session.session.id,
											origin,
											operationId,
											expiresAt: expiresAt.getTime(),
											passkeyId: selected.id,
											credentialId: selected.credentialID,
											publicKey: selected.publicKey,
											algorithm: state.algorithm ?? "ml-dsa-44",
											programAddress: state.programAddress,
											genesisHash: state.genesisHash,
											domain: state.domain,
											walletAddress: state.walletAddress,
											vaultAddress: state.vaultAddress,
											rpId: state.rpId,
											origins: state.origins,
										}),
									)
									.digest("base64url");
						await live(client, session);
						await client.query(
							'DELETE FROM "vegakey_account_wallet_ceremony" WHERE "expires_at" < now() - interval \'1 day\'',
						);
						await client.query(
							`INSERT INTO "vegakey_account_wallet_ceremony"
						("id","account_id","session_id","origin","passkey_id","credential_id","cose_public_key","challenge","chain_state","expires_at","genesis_hash")
						VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`,
							[
								operationId,
								session.user.id,
								session.session.id,
								origin,
								selected.id,
								selected.credentialID,
								selected.publicKey,
								challenge,
								JSON.stringify(state),
								expiresAt,
								state.genesisHash,
							],
						);
						return {
							operationId,
							publicKey: {
								challenge,
								rpId: passkeys.rpID,
								userVerification: "required",
								timeout: TTL,
								allowCredentials: [{ id: selected.credentialID, type: "public-key" }],
								hints: ["client-device"],
							},
						};
					}),
				);
			}
			if (request.method === "POST" && path === "/connect") {
				const operationId = inputString(body.operationId);
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						// A retained approved operation can reconcile after a lost response. It never picks another root.
						const existing = await read(client, session.user.id);
						const expectedGenesis = dependencies.forNetwork ? await genesis() : undefined;
						const bindingScope = expectedGenesis ? '"genesis_hash" = $3' : scope();
						const bindingValues = expectedGenesis
							? [operationId, session.user.id, expectedGenesis]
							: [operationId, session.user.id];
						if (existing?.operation_id === operationId) return reconcile(client, session, existing);
						const approved = await client.query(
							`SELECT "operation_id" FROM "vegakey_account_wallet_approval" WHERE "operation_id" = $1 AND "account_id" = $2 AND ${bindingScope}`,
							bindingValues,
						);
						if (approved.rowCount === 1 && existing) return reconcile(client, session, existing);
						const consumed = await client.query<CeremonyRow>(
							`UPDATE "vegakey_account_wallet_ceremony" SET "consumed_at" = now()
							WHERE "id" = $1 AND "account_id" = $2 AND ${bindingScope} AND "consumed_at" IS NULL RETURNING *`,
							bindingValues,
						);
						const pending = consumed.rows[0];
						if (
							!pending ||
							pending.expires_at.getTime() <= Date.now() ||
							pending.session_id !== session.session.id ||
							pending.origin !== origin ||
							!body.response
						)
							throw rejected();
						const selected = await key(client, session.user.id, pending.passkey_id);
						await assertRoot(client, session.user.id, selected);
						if (!sameKey(selected, pending) || (existing && !sameKey(selected, existing)))
							throw rejected();
						const activation = pending.chain_state.activation;
						const activating = activation?.challenge === pending.challenge;
						if (
							existing &&
							(existing.chain_state.walletAddress !== pending.chain_state.walletAddress ||
								(activating &&
									(existing.chain_state.activation?.generation !== activation.generation ||
										existing.chain_state.activation?.challenge !== pending.challenge)))
						)
							throw rejected();
						let newCounter: number;
						try {
							if (!sameNativeRoot(selected, pending.chain_state)) throw rejected();
							const verification = await verifyNativePasskeyAuthentication({
								response: body.response as AuthenticationResponseJSON,
								expectedChallenge: pending.challenge,
								expectedOrigin: origin!,
								expectedRPID: passkeys.rpID,
								credential: {
									id: selected.credentialID,
									publicKey: Buffer.from(selected.publicKey, "base64"),
									counter: selected.counter,
								},
							});
							newCounter = verification.authenticationInfo.newCounter;
						} catch {
							throw rejected();
						}
						if (activating) {
							const response = body.response as AuthenticationResponseJSON;
							activation.assertion = {
								authenticatorDataBase64: Buffer.from(
									response.response.authenticatorData,
									"base64url",
								).toString("base64"),
								clientDataJSONBase64: Buffer.from(
									response.response.clientDataJSON,
									"base64url",
								).toString("base64"),
								signatureBase64: Buffer.from(response.response.signature, "base64url").toString(
									"base64",
								),
							};
						}
						await client.query("BEGIN");
						try {
							await live(client, session, true);
							const updated = await client.query(
								`UPDATE "passkey" SET "counter" = $5 WHERE "id" = $1 AND "userId" = $2 AND "publicKey" = $3 AND "counter" = $4 AND "credentialID" = $6 AND $7::timestamptz > clock_timestamp()`,
								[
									selected.id,
									session.user.id,
									selected.publicKey,
									selected.counter,
									newCounter,
									selected.credentialID,
									pending.expires_at,
								],
							);
							if (updated.rowCount !== 1) throw rejected();
							if (!existing)
								await client.query(
									`INSERT INTO "vegakey_account_wallet" ("account_id","operation_id","passkey_id","credential_id","cose_public_key","chain_state","approval","status","genesis_hash") VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,'pending',$8)`,
									[
										session.user.id,
										operationId,
										selected.id,
										selected.credentialID,
										selected.publicKey,
										JSON.stringify(pending.chain_state),
										JSON.stringify({
											response: body.response,
											sessionId: session.session.id,
											origin,
										}),
										pending.chain_state.genesisHash,
									],
								);
							else if (activating) {
								const saved = await client.query(
									`UPDATE "vegakey_account_wallet" SET "chain_state" = $2::jsonb, "approval" = $3::jsonb, "status" = 'pending', "receipt" = NULL, "updated_at" = now() WHERE "account_id" = $1 AND "operation_id" = $4`,
									[
										session.user.id,
										JSON.stringify(pending.chain_state),
										JSON.stringify({
											response: body.response,
											sessionId: session.session.id,
											origin,
										}),
										existing.operation_id,
									],
								);
								if (saved.rowCount !== 1) throw rejected();
							}
							const recorded = await client.query(
								`INSERT INTO "vegakey_account_wallet_approval"
								("operation_id","account_id","origin","wallet_address","genesis_hash","approval")
								VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
								[
									operationId,
									session.user.id,
									origin,
									pending.chain_state.vaultAddress,
									pending.chain_state.genesisHash,
									JSON.stringify(body.response),
								],
							);
							if (recorded.rowCount !== 1) throw rejected();
							await client.query("COMMIT");
						} catch (error) {
							await client.query("ROLLBACK");
							throw error;
						}
						const row = await read(client, session.user.id);
						if (!row) throw unavailable();
						return reconcile(client, session, row);
					}),
				);
			}
			if (
				request.method === "POST" &&
				(path === "/send-options" ||
					path === "/grants/revoke-options" ||
					path === "/grants/create-options")
			) {
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						const wallet = await readyWallet(client, session);
						if (create && body.userCode !== undefined) {
							const linked = await readAccountDevice(client, body.userCode, session.user.id);
							await device.assertNetwork(linked);
							assertDevicePolicy(linked, body.publicKey, body.policyBase64);
							const options = (
								operationId: string,
								intent: AccountWalletSendIntent,
								expiresAt: Date,
							) => ({
								operationId,
								grant: accountWalletCreatedGrant(intent),
								publicKey: {
									challenge: intent.challenge,
									rpId: wallet.chain_state.rpId,
									userVerification: "required",
									timeout: Math.max(1, Math.min(TTL, expiresAt.getTime() - Date.now())),
									allowCredentials: [{ id: wallet.credential_id, type: "public-key" }],
								},
							});
							if (linked.operation_id) {
								const retained = (
									await client.query<SendRow>(
										'SELECT * FROM "vegakey_account_wallet_create" WHERE "operation_id" = $1 AND "account_id" = $2 AND "genesis_hash" = $3',
										[linked.operation_id, session.user.id, wallet.chain_state.genesisHash],
									)
								).rows[0];
								if (
									!retained ||
									retained.status !== "awaiting" ||
									retained.session_id !== session.session.id ||
									retained.origin !== origin ||
									retained.intent.create?.publicKey !== body.publicKey ||
									retained.intent.create?.policyBase64 !== body.policyBase64 ||
									retained.expires_at.getTime() <= Date.now()
								)
									throw new AccountWalletDeviceError(
										"device_request_conflict",
										"Resume the exact associated grant or start a new approval after checking its outcome.",
										409,
									);
								return options(retained.operation_id, retained.intent, retained.expires_at);
							}
							await pendingRootMutation(client, session.user.id, wallet.chain_state.genesisHash);
							const driver = await sendDriver();
							if (!driver.prepareCreate) throw unavailable();
							const prepared = await driver.prepareCreate(wallet.chain_state, {
								publicKey: linked.request.publicKey,
								policyBase64: inputString(body.policyBase64),
								origin: origin!,
							});
							const operationId = randomUUID();
							const expiresAt = new Date(Math.min(Date.now() + TTL, linked.expires_at.getTime()));
							await client.query("BEGIN");
							try {
								await live(client, session, true);
								const locked = await readAccountDevice(
									client,
									body.userCode,
									session.user.id,
									true,
								);
								assertDevicePolicy(locked, body.publicKey, body.policyBase64);
								await device.assertNetwork(locked);
								if (locked.operation_id)
									throw new AccountWalletDeviceError(
										"device_request_conflict",
										"This code already has an associated approval.",
										409,
									);
								await client.query(
									`UPDATE "vegakey_account_wallet_create" SET "status" = 'failed' WHERE "account_id" = $1 AND "genesis_hash" = $2 AND "status" = 'awaiting'`,
									[session.user.id, wallet.chain_state.genesisHash],
								);
								await client.query(
									`INSERT INTO "vegakey_account_wallet_create" ("operation_id","account_id","session_id","origin","intent","status","expires_at","genesis_hash") VALUES ($1,$2,$3,$4,$5::jsonb,'awaiting',$6,$7)`,
									[
										operationId,
										session.user.id,
										session.session.id,
										origin,
										JSON.stringify(prepared.intent),
										expiresAt,
										wallet.chain_state.genesisHash,
									],
								);
								const associated = await client.query(
									`UPDATE "vegakey_account_wallet_device" SET "account_id" = $2, "session_id" = $3, "operation_id" = $4 WHERE "id" = $1 AND "state" = 'awaiting' AND "operation_id" IS NULL AND "expires_at" > clock_timestamp()`,
									[locked.id, session.user.id, session.session.id, operationId],
								);
								if (associated.rowCount !== 1) throw rejected();
								await client.query("COMMIT");
							} catch (error) {
								await client.query("ROLLBACK");
								throw error;
							}
							return options(operationId, prepared.intent, expiresAt);
						}
						// Unapproved options are replaceable. An approved unknown send blocks another spend.
						await client.query(
							`UPDATE "${actionTable}" SET "status" = 'failed' WHERE "account_id" = $1 AND "genesis_hash" = $2 AND "status" = 'awaiting'`,
							[session.user.id, wallet.chain_state.genesisHash],
						);
						await pendingRootMutation(client, session.user.id, wallet.chain_state.genesisHash);
						const driver = await sendDriver();
						if (revoke && !driver.prepareRevoke) throw unavailable();
						if (create && !driver.prepareCreate) throw unavailable();
						const prepared = create
							? await driver.prepareCreate!(wallet.chain_state, {
									publicKey: inputString(body.publicKey),
									policyBase64: inputString(body.policyBase64),
									origin: origin!,
								})
							: revoke
								? await driver.prepareRevoke!(wallet.chain_state, {
										signerAddress: inputString(body.signerAddress),
										policyAddress: inputString(body.policyAddress),
										grantId: inputString(body.grantId),
										policyHash: inputString(body.policyHash),
										origin: origin!,
									})
								: await driver.prepareSend(wallet.chain_state, {
										recipient: inputString(body.recipient),
										amount: inputString(body.amount),
										origin: origin!,
									});
						await live(client, session);
						const operationId = randomUUID();
						await client.query(
							`INSERT INTO "${actionTable}" ("operation_id","account_id","session_id","origin","intent","status","expires_at","genesis_hash") VALUES ($1,$2,$3,$4,$5::jsonb,'awaiting',$6,$7)`,
							[
								operationId,
								session.user.id,
								session.session.id,
								origin,
								JSON.stringify(prepared.intent),
								new Date(Date.now() + TTL),
								wallet.chain_state.genesisHash,
							],
						);
						return {
							operationId,
							...(create ? { grant: accountWalletCreatedGrant(prepared.intent) } : {}),
							publicKey: {
								challenge: prepared.challenge,
								rpId: wallet.chain_state.rpId,
								userVerification: "required",
								timeout: TTL,
								allowCredentials: [{ id: wallet.credential_id, type: "public-key" }],
							},
						};
					}),
				);
			}
			if (request.method === "POST" && path === "/send/acknowledge") {
				const operationId = inputString(body.operationId);
				const acknowledgedGenesis =
					!selectedNetwork && dependencies.forNetwork ? await genesis() : undefined;
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						await client.query("BEGIN");
						try {
							await live(client, session, true);
							// Acknowledgement is presentation metadata. Never reconcile an unknown
							// outcome or alter its retained approval, journal or terminal result.
							const acknowledged = await client.query(
								`UPDATE "vegakey_account_wallet_send"
								SET "acknowledged_at" = COALESCE("acknowledged_at", clock_timestamp())
								WHERE "operation_id" = $1 AND "account_id" = $2
								AND ${acknowledgedGenesis ? '"genesis_hash" = $3' : scope()}
								AND "status" IN ('confirmed', 'failed')`,
								acknowledgedGenesis
									? [operationId, session.user.id, acknowledgedGenesis]
									: [operationId, session.user.id],
							);
							if (acknowledged.rowCount !== 1)
								throw new AccountWalletError(
									"wallet_transfer_not_terminal",
									"Check this transfer’s final result before continuing.",
									409,
								);
							await client.query("COMMIT");
							return { status: "acknowledged", operationId };
						} catch (error) {
							await client.query("ROLLBACK");
							throw error;
						}
					}),
				);
			}
			if (
				(request.method === "POST" &&
					[
						"/send",
						"/send/reconcile",
						"/grants/revoke",
						"/grants/revoke/reconcile",
						"/grants/create",
						"/grants/create/reconcile",
					].includes(path)) ||
				(request.method === "GET" &&
					(path === "/send" || path === "/grants/revoke" || path === "/grants/create"))
			) {
				return json(
					await withAccountWalletLock(pool, session.user.id, async (client) => {
						const wallet = await readyWallet(client, session);
						let linkedCode: unknown = create
							? request.method === "GET"
								? (url.searchParams.get("userCode") ?? undefined)
								: body.userCode
							: undefined;
						let requestedId =
							request.method === "GET"
								? url.searchParams.get("operationId")
								: linkedCode !== undefined && body.operationId === undefined
									? null
									: inputString(body.operationId);
						if (create && linkedCode !== undefined) {
							if (url.searchParams.getAll("userCode").length > 1)
								throw new AccountWalletDeviceError(
									"invalid_device_request",
									"Use one device code.",
								);
							const linked = await readAccountDevice(client, linkedCode, session.user.id);
							await device.assertNetwork(linked);
							if (linked.state === "awaiting") assertDeviceAwaiting(linked);
							if (linked.state === "canceled" || linked.state === "denied")
								throw new AccountWalletDeviceError(
									`device_${linked.state}`,
									"This device request has ended.",
									linked.state === "denied" ? 403 : 410,
								);
							if (!linked.operation_id) {
								if (request.method === "GET") return { status: "none" };
								throw new AccountWalletDeviceError(
									"device_request_conflict",
									"Prepare this device approval first.",
									409,
								);
							}
							if (requestedId && requestedId !== linked.operation_id)
								throw new AccountWalletDeviceError(
									"device_request_conflict",
									"The operation does not belong to this code.",
									409,
								);
							requestedId = linked.operation_id;
						}
						// A previous terminal grant may have been closed through the SDK. Recovery
						// for another row must still find any pending action without depending on it.
						const requestedSigner =
							revoke && request.method === "GET" && !requestedId
								? url.searchParams.get("signerAddress")
								: null;
						const send = (
							await client.query<SendRow>(
								`SELECT * FROM "${actionTable}" WHERE "account_id" = $1 AND "genesis_hash" = $2 ${requestedId ? 'AND "operation_id" = $3' : requestedSigner ? `AND ("status" = 'pending' OR "intent"->'revoke'->>'signerAddress' = $3)` : ""} ORDER BY ${requestedSigner || (create && !requestedId) ? `CASE WHEN "status" = 'pending' THEN 0 ELSE 1 END, ` : ""}"created_at" DESC LIMIT 1`,
								requestedId
									? [session.user.id, wallet.chain_state.genesisHash, requestedId]
									: requestedSigner
										? [session.user.id, wallet.chain_state.genesisHash, requestedSigner]
										: [session.user.id, wallet.chain_state.genesisHash],
							)
						).rows[0];
						if (!send) {
							if (requestedId) throw rejected();
							return { status: "none" };
						}
						if (create && linkedCode === undefined) {
							const associated = (
								await client.query<{ user_code: string }>(
									'SELECT "user_code" FROM "vegakey_account_wallet_device" WHERE "operation_id" = $1',
									[send.operation_id],
								)
							).rows[0];
							linkedCode = associated?.user_code;
						}
						// Check only the selected latest row. Filtering in SQL would revive
						// older history after Continue. Exact reads retain every final result.
						if (
							request.method === "GET" &&
							!requestedId &&
							send.acknowledged_at &&
							(send.status === "confirmed" || send.status === "failed")
						)
							return { status: "none" };
						if (
							send.status === "awaiting" &&
							request.method === "POST" &&
							(path === "/send" || path === "/grants/revoke" || path === "/grants/create")
						) {
							// Options may overlap, but only one approved shared-nonce action can commit.
							await pendingRootMutation(client, session.user.id, wallet.chain_state.genesisHash);
							const consumed = await client.query(
								`UPDATE "${actionTable}" SET "consumed_at" = now() WHERE "operation_id" = $1 AND "account_id" = $2 AND "consumed_at" IS NULL`,
								[send.operation_id, session.user.id],
							);
							if (
								consumed.rowCount !== 1 ||
								send.session_id !== session.session.id ||
								send.origin !== origin ||
								send.expires_at.getTime() <= Date.now() ||
								!body.response
							)
								throw rejected();
							const selected = await key(client, session.user.id, wallet.passkey_id);
							if (!sameKey(selected, wallet)) throw rejected();
							let newCounter: number;
							try {
								const verified = await verifyNativePasskeyAuthentication({
									response: body.response as AuthenticationResponseJSON,
									expectedChallenge: send.intent.challenge,
									expectedOrigin: origin!,
									expectedRPID: wallet.chain_state.rpId,
									credential: {
										id: selected.credentialID,
										publicKey: Buffer.from(selected.publicKey, "base64"),
										counter: selected.counter,
									},
								});
								newCounter = verified.authenticationInfo.newCounter;
							} catch {
								throw rejected();
							}
							await client.query("BEGIN");
							try {
								await live(client, session, true);
								if (create && linkedCode !== undefined)
									await approveAccountDevice(
										client,
										linkedCode,
										session.user.id,
										session.session.id,
										send.operation_id,
									);
								const updated = await client.query(
									`UPDATE "passkey" SET "counter" = $5 WHERE "id" = $1 AND "userId" = $2 AND "publicKey" = $3 AND "counter" = $4 AND "credentialID" = $6 AND $7::timestamptz > clock_timestamp()`,
									[
										selected.id,
										session.user.id,
										selected.publicKey,
										selected.counter,
										newCounter,
										selected.credentialID,
										send.expires_at,
									],
								);
								if (updated.rowCount !== 1) throw rejected();
								const saved = await client.query(
									`UPDATE "${actionTable}" SET "status" = 'pending', "approval" = $2::jsonb, "approved_at" = clock_timestamp() WHERE "operation_id" = $1 AND "account_id" = $3`,
									[send.operation_id, JSON.stringify(body.response), session.user.id],
								);
								if (saved.rowCount !== 1) throw rejected();
								await client.query("COMMIT");
							} catch (error) {
								await client.query("ROLLBACK");
								throw error;
							}
							send.status = "pending";
							send.approval = body.response as AuthenticationResponseJSON;
						}
						if (send.status === "awaiting")
							return {
								status: "awaiting",
								operationId: send.operation_id,
								...(revoke ? { target: send.intent.revoke } : {}),
								...(create ? { grant: accountWalletCreatedGrant(send.intent) } : {}),
							};
						// Recovery always uses the retained native approval and exact journal, never supplied bytes.
						return runSend(
							client,
							session,
							wallet,
							send,
							request.method === "GET",
							revoke,
							create,
							linkedCode !== undefined,
						);
					}),
				);
			}
			throw new AccountWalletError("not_found", "Wallet route not found.", 404);
		} catch (error) {
			if (error instanceof AccountWalletSponsorshipError)
				return json(
					{ error: { code: "wallet_sponsorship_rejected", message: error.message } },
					error.status,
				);
			if (error instanceof AccountWalletDeviceError) return deviceErrorResponse(error);
			if (error instanceof AccountWalletGrantValidationError)
				return json({ error: { code: error.code, message: error.message } }, 400);
			if (error instanceof AccountWalletPermissionLimitError)
				return json({ error: { code: error.code, message: error.message } }, 503);
			if (error instanceof AccountWalletUnsupportedJournalError)
				return json({ error: { code: error.code, message: error.message } }, 409);
			if (error instanceof AccountWalletActivationPendingError)
				return json(
					{
						error: {
							code: error.code,
							message: "Check the existing wallet transaction before approving setup again.",
						},
					},
					409,
				);
			if (error instanceof AccountWalletError)
				return json({ error: { code: error.code, message: error.message } }, error.status);
			const code = failureCode(error);
			const rpcCode = accountWalletRpcErrorCode(error);
			const httpStatus = accountWalletRpcHttpStatus(error);
			console.error({
				event: "account_wallet_failure",
				operation,
				phase,
				code,
				...(rpcCode !== undefined && Number.isSafeInteger(rpcCode) ? { rpcCode } : {}),
				...(httpStatus !== undefined ? { rpcHttpStatus: httpStatus } : {}),
			});
			if (code === "wallet_deployment_binding_mismatch")
				return json(
					{
						error: {
							code,
							message:
								"This account's wallet was set up on a different deployment and cannot be used here.",
						},
					},
					409,
				);
			return json(
				{
					error: {
						code: [
							"wallet_rpc_context_pending",
							"wallet_rpc_node_unhealthy",
							"wallet_rpc_timeout",
							"wallet_rpc_unavailable",
						].includes(code)
							? "wallet_rpc_unavailable"
							: code.startsWith("wallet_") && code !== "wallet_internal_error"
								? code
								: "wallet_unavailable",
						message: "The account wallet is unavailable. Try again.",
					},
				},
				503,
			);
		}
	};
}
function json(value: unknown, status = 200) {
	return Response.json(value, { status, headers: { "cache-control": "no-store" } });
}
