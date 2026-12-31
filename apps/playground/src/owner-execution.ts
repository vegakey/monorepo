import { PublicKey, SystemProgram } from "@solana/web3.js";
import {
	decodePasskeyWalletState,
	getPasskeyWalletAlgorithmAdapter,
	getPasskeyWalletVaultSeeds,
} from "@vegakey/sdk/passkey-wallet";
import type {
	PasskeyWalletClient,
	PasskeyWalletTransactionIntent,
} from "@vegakey/sdk/passkey-wallet/client";
import type { VegakeyEmailUser } from "@vegakey/widget";
import {
	accountGrantExecutionBindings,
	createAccountProgramGrantDependencies,
	type AccountProgramGrantDependencies,
} from "./account-program-grant";
import { accountGrantAssertion, fromBase64 } from "./account-program-grant-credential";
import type { AccountGrantRecord } from "./account-program-grant-storage";
import {
	notifyAccountProgramGrantChanged,
	subscribeAccountProgramGrantChanged,
} from "./account-program-grant-notifications";
import { GrantExecutionPendingError, GrantExecutionRpcError } from "./grant-execution-context";
import { accountSponsorshipUrl } from "./account-sponsorship";

export interface OwnerExecutionInput {
	expectedIdentity?: VegakeyEmailUser;
	/** Pin the account shown in the transaction draft across account revision updates. */
	expectedWalletAddress?: string;
	signal: AbortSignal;
}
export interface OwnerExecutionAccount {
	readonly kind: "owner";
	readonly label: string;
	/** The owner is the wallet root, never a grant allocation address. */
	readonly signerAddress: string;
	readonly walletAddress: string;
	readonly vaultAddress: string;
	readonly algorithm: "es256" | "ml-dsa-44";
}
export interface OwnerExecutionSnapshot extends OwnerExecutionAccount {
	readonly status: "active" | "unavailable";
	readonly walletNonce: bigint;
	readonly observedSlot: bigint;
	readonly balanceLamports: bigint;
	readonly executable: boolean;
	readonly pendingSignature?: string;
	readonly receipt?: OwnerExecutionOutcome;
}
export interface OwnerExecutionOutcome {
	readonly kind: "owner";
	readonly status: "client-blocked" | "simulation-rejected" | "submitted" | "finalized" | "unknown";
	readonly message: string;
	readonly signature?: string;
	readonly logs: readonly string[];
	readonly cpiPrograms: readonly string[];
	readonly before?: OwnerExecutionSnapshot;
	readonly after?: OwnerExecutionSnapshot;
}
export interface OwnerExecutionSubmitInput extends OwnerExecutionInput {
	expectedWalletAddress: string;
	mode: "single" | "batch";
	recipient: string;
	/** Per-transfer amount; a batch contains two identical transfers. */
	amountSol: string;
	scenario?: "valid";
}

export const subscribeOwnerExecution = subscribeAccountProgramGrantChanged;

type Bound = ReturnType<typeof accountGrantExecutionBindings.binding>;
type OwnerIntent = PasskeyWalletTransactionIntent & {
	ownerExecution?: { kind: "owner"; signature: string; binding: string };
};
const U64_MAX = (1n << 64n) - 1n;
const GENESIS: Readonly<Record<string, string>> = {
	mainnet: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
};
const equal = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((byte, index) => byte === b[index]);
const changed = () =>
	new Error("Your account or wallet changed. Reload the playground before continuing.");
const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : "The owner execution did not return an outcome.";
function outcome(
	status: OwnerExecutionOutcome["status"],
	message: string,
	fields: Partial<OwnerExecutionOutcome> = {},
): OwnerExecutionOutcome {
	const logs = fields.logs ?? [];
	const cpiPrograms = [
		...new Set(
			logs.flatMap((line) => {
				const match = /^Program (\w+) invoke \[(\d+)\]$/.exec(line);
				return match && Number(match[2]) >= 2 ? [match[1]!] : [];
			}),
		),
	];
	return { kind: "owner", status, message, logs, cpiPrograms, ...fields };
}
function metadata(bound: Bound): OwnerExecutionAccount {
	return Object.freeze({
		kind: "owner",
		label: "Current passkey account",
		signerAddress: bound.walletAddress,
		walletAddress: bound.walletAddress,
		vaultAddress: bound.address,
		algorithm: bound.algorithm,
	});
}
function sameIntent(a: PasskeyWalletTransactionIntent, b: PasskeyWalletTransactionIntent) {
	return (
		a.kind === b.kind &&
		a.signature === b.signature &&
		a.lastValidBlockHeight === b.lastValidBlockHeight &&
		a.requiredCommitment === b.requiredCommitment &&
		equal(a.transaction, b.transaction)
	);
}
function recoverable(intent: PasskeyWalletTransactionIntent) {
	return (
		intent.kind === "execute" &&
		typeof intent.signature === "string" &&
		intent.signature.length > 0 &&
		typeof intent.lastValidBlockHeight === "bigint" &&
		intent.lastValidBlockHeight >= 0n &&
		intent.transaction instanceof Uint8Array &&
		intent.transaction.length > 0 &&
		// Owner execution uses approveRoot's confirmed submission contract.
		// The host upgrades its durable recovery barrier to finalized below.
		(intent.requiredCommitment === "confirmed" || intent.requiredCommitment === "finalized")
	);
}

/** Every boundary uses the same immutable binding as enrollment and saved grants. */
async function pin(deps: AccountProgramGrantDependencies, input: OwnerExecutionInput) {
	const { signal } = input;
	const { network, origin, rpcUrl } = deps;
	const expected = input.expectedIdentity?.id;
	const hasExpected = input.expectedIdentity !== undefined;
	const expectedWalletAddress = input.expectedWalletAddress;
	const { binding, bindingKey, grantScope } = accountGrantExecutionBindings;
	signal.throwIfAborted();
	const session = await deps.getSession(signal);
	signal.throwIfAborted();
	if (!session?.id) throw new Error("Sign in before using your passkey account.");
	const identity = Object.freeze({ ...session });
	if (hasExpected && expected !== identity.id) throw changed();
	const bound = binding(
		await deps.getWallet({ expectedIdentity: identity, signal }),
		network,
		origin,
	);
	if (bound.accountId !== identity.id) throw changed();
	if (expectedWalletAddress !== undefined && bound.walletAddress !== expectedWalletAddress)
		throw changed();
	const key = bindingKey(bound);
	async function check() {
		signal.throwIfAborted();
		if (deps.network !== network || deps.origin !== origin || deps.rpcUrl !== rpcUrl)
			throw changed();
		if ((await deps.getSession(signal))?.id !== identity.id) throw changed();
		signal.throwIfAborted();
		const current = binding(
			await deps.getWallet({ expectedIdentity: identity, signal }),
			network,
			origin,
		);
		if (current.accountId !== identity.id || bindingKey(current) !== key) throw changed();
		if ((await deps.getSession(signal))?.id !== identity.id) throw changed();
		signal.throwIfAborted();
		if (deps.network !== network || deps.origin !== origin || deps.rpcUrl !== rpcUrl)
			throw changed();
	}
	await check();
	return {
		bound,
		key,
		scope: grantScope(origin, identity.id, bound),
		network,
		origin,
		rpcUrl,
		check,
	};
}

interface Context {
	client: PasskeyWalletClient;
	check(): Promise<void>;
	snapshot(): Promise<OwnerExecutionSnapshot>;
	finish(before?: OwnerExecutionSnapshot, clear?: boolean): Promise<OwnerExecutionOutcome>;
	readonly pending: PasskeyWalletTransactionIntent | undefined;
	readonly ownsPending: boolean;
}

async function withContext<T>(
	deps: AccountProgramGrantDependencies,
	input: OwnerExecutionInput,
	write: boolean,
	run: (context: Context) => Promise<T>,
): Promise<T> {
	const pinned = await pin(deps, input);
	const { bound, key, scope, network, origin, check, rpcUrl: initialRpc } = pinned;
	const { signal } = input;
	if (write && network === "mainnet")
		throw new Error("Owner execution requires Localnet, Devnet or Testnet.");
	const lockedResult = await deps.lock(
		`vegakey-account-program-grant:${scope}`,
		signal,
		async () => {
			await check();
			const loaded = await deps.store.read(scope);
			const state: AccountGrantRecord = loaded
				? structuredClone(loaded)
				: { version: 1, binding: key, completed: {} };
			await check();
			if (
				state.version !== 1 ||
				state.binding !== key ||
				!state.completed ||
				typeof state.completed !== "object" ||
				Array.isArray(state.completed)
			)
				throw new Error(
					"The saved account journal binding changed. Retain this browser’s storage.",
				);
			let rpcUrl = new URL(initialRpc, origin).href;
			let sponsorshipUrl: string | undefined;
			if (network === "localnet") {
				const response = await deps.fetch("/__vegakey/localnet/config", {
					cache: "no-store",
					signal,
				});
				if (!response.ok) throw new Error("The Localnet program configuration is unavailable.");
				const config = await response.json();
				await check();
				if (
					!config ||
					config.rpcPath !== "/__vegakey/localnet/rpc" ||
					(config.sponsorshipPath !== undefined &&
						config.sponsorshipPath !== "/__vegakey/localnet/sponsorship") ||
					config.programAddress !== bound.programAddress ||
					config.genesisHash !== bound.genesisHash ||
					Object.values(GENESIS).includes(bound.genesisHash)
				)
					throw new Error("Localnet must match your account wallet’s offline program deployment.");
				rpcUrl = new URL(config.rpcPath, origin).href;
				if (config.sponsorshipPath) sponsorshipUrl = new URL(config.sponsorshipPath, origin).href;
			} else if (!GENESIS[network] || GENESIS[network] !== bound.genesisHash) throw changed();
			sponsorshipUrl = accountSponsorshipUrl(network, origin, sponsorshipUrl);
			let rpcId = 0;
			// JSON-RPC shapes are validated by each public-state consumer below.
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			async function rpc(method: string, params: unknown[]): Promise<any> {
				await check();
				const id = ++rpcId;
				const response = await deps.fetch(rpcUrl, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
					cache: "no-store",
					signal,
				});
				if (!response.ok) throw new Error(`The owner RPC request failed (${response.status}).`);
				const value = await response.json();
				await check();
				if (!value || value.jsonrpc !== "2.0" || value.id !== id)
					throw new Error("The owner RPC response is invalid.");
				if (value.error && typeof value.error === "object")
					throw new GrantExecutionRpcError(value.error);
				if (!Object.hasOwn(value, "result"))
					throw new Error("The owner RPC response has no result.");
				return value.result;
			}
			if ((await rpc("getGenesisHash", [])) !== bound.genesisHash)
				throw new Error("The owner RPC does not match this wallet’s network.");
			const [vault, bump] = await PublicKey.findProgramAddress(
				[...getPasskeyWalletVaultSeeds(new PublicKey(bound.walletAddress).toBytes())],
				new PublicKey(bound.programAddress),
			);
			if (vault.toBase58() !== bound.address) throw changed();
			const rpHash = new Uint8Array(
				await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bound.rpId)),
			);
			await check();
			let journaled = state.intent ? structuredClone(state.intent) : undefined;
			let submittedIntent: PasskeyWalletTransactionIntent | undefined;
			let journalCommitted = !!state.intent;
			const owns = (intent: PasskeyWalletTransactionIntent | undefined) => {
				const owner = (intent as OwnerIntent | undefined)?.ownerExecution;
				return (
					!!intent &&
					recoverable(intent) &&
					owner?.kind === "owner" &&
					owner.signature === intent.signature &&
					owner.binding === key &&
					!Object.hasOwn(intent, "execution")
				);
			};
			function exactPending(intent: PasskeyWalletTransactionIntent, fromSdk = false) {
				const expected = fromSdk ? submittedIntent : journaled;
				if (
					!state.intent ||
					!journaled ||
					!owns(state.intent) ||
					!owns(journaled) ||
					!expected ||
					!sameIntent(intent, expected) ||
					!sameIntent(state.intent, journaled)
				)
					throw new GrantExecutionPendingError(state.intent);
			}
			async function save() {
				await check();
				await deps.store.write(scope, structuredClone(state));
				await check();
			}
			async function journal(supplied: PasskeyWalletTransactionIntent) {
				const intent = structuredClone(supplied);
				await check();
				if (!write || state.intent) throw new GrantExecutionPendingError(state.intent);
				if (
					!recoverable(intent) ||
					Object.hasOwn(intent, "execution") ||
					Object.hasOwn(intent, "ownerExecution")
				)
					throw new Error("Unexpected owner transaction journal.");
				state.intent = {
					...intent,
					// Shared account/grant recovery also consumes this journal. Persist the
					// owner's finality barrier rather than the SDK's submission minimum.
					requiredCommitment: "finalized",
					ownerExecution: { kind: "owner", signature: intent.signature, binding: key },
				} as OwnerIntent;
				submittedIntent = intent;
				journaled = structuredClone(state.intent);
				await check();
				await deps.store.write(scope, structuredClone(state));
				journalCommitted = true;
				await check();
				exactPending(intent, true);
			}
			const sponsor =
				write && !state.intent
					? await deps.createSponsor({
							url: sponsorshipUrl,
							expectedAccountId: bound.accountId,
							walletAddress: bound.walletAddress,
							signal,
						})
					: {
							address: bound.address,
							async signTransaction() {
								throw new Error("This owner context only reads public state.");
							},
						};
			await check();
			const client = await deps.createClient({
				rpcUrl,
				programAddress: bound.programAddress,
				genesisHash: bound.genesisHash,
				wallet: new PublicKey(bound.walletAddress),
				domain: fromBase64(bound.domain),
				publicKey: fromBase64(bound.publicKey),
				algorithm: bound.algorithm,
				rpId: bound.rpId,
				origin,
				allowedOrigins: bound.origins,
				transactionVersion: 1,
				sponsor,
				requestAssertion: write
					? accountGrantAssertion({
							credentialId: bound.credentialId,
							...(bound.credentialTransports
								? { credentialTransports: bound.credentialTransports }
								: {}),
							rpId: bound.rpId,
							origin,
							algorithm: bound.algorithm,
							credentials: deps.credentials,
							check,
							beforePrompt: check,
							afterPrompt: check,
						})
					: async () => {
							throw new Error("This owner context only reads public state.");
						},
				beforeTransactionSubmit: journal,
				beforeTransactionBroadcast: async (intent) => {
					await check();
					exactPending(intent, true);
				},
			});
			await check();
			if (
				client.walletStateAddress !== bound.walletAddress ||
				client.vaultAddress !== bound.address ||
				client.programAddress !== bound.programAddress
			)
				throw changed();
			async function snapshot(): Promise<OwnerExecutionSnapshot> {
				const result = await rpc("getMultipleAccounts", [
					[bound.walletAddress, bound.address],
					{ commitment: "finalized", encoding: "base64" },
				]);
				if (
					!Number.isSafeInteger(result?.context?.slot) ||
					result.context.slot < 0 ||
					!Array.isArray(result.value) ||
					result.value.length !== 2
				)
					throw new Error("RPC returned invalid owner account evidence.");
				const [account, vaultAccount] = result.value;
				if (
					!account ||
					account.owner !== bound.programAddress ||
					account.executable !== false ||
					!Array.isArray(account.data) ||
					account.data[1] !== "base64" ||
					typeof account.data[0] !== "string"
				)
					throw new Error("The owner wallet state is unavailable.");
				const decoded = decodePasskeyWalletState(fromBase64(account.data[0]));
				const root = getPasskeyWalletAlgorithmAdapter(bound.algorithm).rootIdentityFromPublicKey(
					fromBase64(bound.publicKey),
				);
				if (
					decoded.algorithm !== bound.algorithm ||
					decoded.vaultBump !== bump ||
					!equal(decoded.rootIdentity, root) ||
					!equal(decoded.domain, fromBase64(bound.domain)) ||
					!equal(decoded.rpIdHash, rpHash) ||
					decoded.origins.length !== bound.origins.length ||
					decoded.origins.some((value, index) => value !== bound.origins[index])
				)
					throw new Error("The finalized wallet root differs from your account passkey.");
				if (
					!vaultAccount ||
					vaultAccount.owner !== SystemProgram.programId.toBase58() ||
					vaultAccount.executable !== false ||
					!Array.isArray(vaultAccount.data) ||
					vaultAccount.data[0] !== "" ||
					vaultAccount.data[1] !== "base64" ||
					!Number.isSafeInteger(vaultAccount.lamports) ||
					vaultAccount.lamports < 0
				)
					throw new Error("RPC returned an invalid owner vault balance.");
				await check();
				const executable = !decoded.busy && decoded.nonce < U64_MAX;
				return {
					...metadata(bound),
					status: executable ? "active" : "unavailable",
					walletNonce: decoded.nonce,
					observedSlot: BigInt(result.context.slot),
					balanceLamports: BigInt(vaultAccount.lamports),
					executable,
					...(state.intent ? { pendingSignature: state.intent.signature } : {}),
				};
			}
			async function finish(
				before?: OwnerExecutionSnapshot,
				clear = false,
			): Promise<OwnerExecutionOutcome> {
				const intent = journaled;
				if (!journalCommitted) throw new GrantExecutionPendingError(state.intent);
				if (!intent || !owns(intent))
					return outcome(
						"unknown",
						"A saved grant transaction must be checked in its original grant before owner execution.",
						state.intent ? { signature: state.intent.signature } : {},
					);
				exactPending(intent);
				const status = await client.reconcileTransaction({
					signature: intent.signature,
					lastValidBlockHeight: intent.lastValidBlockHeight,
					requiredCommitment: "finalized",
					signal,
				});
				await check();
				if (status !== "confirmed" && status !== "failed")
					return outcome(
						"unknown",
						"The signed owner transaction is retained until its final outcome is established.",
						{ signature: intent.signature },
					);
				// Evidence is read before clearing. A failed read must never let a retry make a second transfer.
				const [afterRead, logsRead] = await Promise.allSettled([
					snapshot(),
					rpc("getTransaction", [
						intent.signature,
						{ commitment: "finalized", maxSupportedTransactionVersion: 1 },
					]),
				]);
				await check();
				const transactionEvidence =
					logsRead.status === "fulfilled" &&
					(logsRead.value === null
						? status === "failed"
						: Array.isArray(logsRead.value?.meta?.logMessages));
				let retained = afterRead.status === "rejected" || !transactionEvidence;
				if (clear && !retained) {
					exactPending(intent);
					delete state.intent;
					try {
						await save();
						journaled = undefined;
					} catch {
						state.intent = structuredClone(intent);
						retained = true;
					}
				}
				const logs: string[] =
					logsRead.status === "fulfilled" && Array.isArray(logsRead.value?.meta?.logMessages)
						? logsRead.value.meta.logMessages.filter(
								(line: unknown): line is string => typeof line === "string",
							)
						: [];
				let after = afterRead.status === "fulfilled" ? afterRead.value : undefined;
				if (after && clear && !retained) {
					const { pendingSignature: _pending, ...rest } = after;
					after = rest;
				}
				// Clearing storage may commit immediately before an account change. Preserve the
				// established public receipt even when private snapshot presentation is no longer safe.
				let presentationSafe = true;
				try {
					await check();
				} catch {
					presentationSafe = false;
				}
				return outcome(
					"finalized",
					status === "failed"
						? "The submitted owner transaction failed onchain."
						: retained
							? "The owner transaction reached finality. Its receipt is retained until evidence can be refreshed."
							: "The owner transaction reached finality.",
					{
						signature: intent.signature,
						logs: presentationSafe ? logs : [],
						...(presentationSafe && before ? { before } : {}),
						...(presentationSafe && after ? { after } : {}),
					},
				);
			}
			const context: Context = {
				client,
				check,
				snapshot,
				finish,
				get pending() {
					return state.intent;
				},
				get ownsPending() {
					return owns(state.intent);
				},
			};
			return run(context);
		},
	);
	await check();
	return lockedResult;
}

function transferAmount(value: string) {
	if (!/^(0|[1-9]\d*)(\.\d{1,9})?$/.test(value))
		throw new Error("Enter a positive SOL amount with at most nine decimal places.");
	const [whole, fraction = ""] = value.split(".");
	const amount = BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"));
	if (amount <= 0n || amount > U64_MAX)
		throw new Error("The SOL amount is outside the supported range.");
	return amount;
}

export function createOwnerExecutionService(deps: AccountProgramGrantDependencies) {
	return {
		async current(input: OwnerExecutionInput): Promise<OwnerExecutionAccount> {
			const { bound, check } = await pin(deps, input);
			await check();
			return metadata(bound);
		},
		refresh(input: OwnerExecutionInput): Promise<OwnerExecutionSnapshot> {
			return withContext(deps, input, false, async (context) => {
				const current = await context.snapshot();
				if (!context.pending) return current;
				const receipt = await context.finish();
				return { ...current, receipt };
			});
		},
		async submit(supplied: OwnerExecutionSubmitInput): Promise<OwnerExecutionOutcome> {
			const input = Object.freeze({ ...supplied });
			let receipt: OwnerExecutionOutcome | undefined;
			try {
				// Reject grant-only failure scenarios and malformed drafts before any prompt or journal write.
				if (typeof input.expectedWalletAddress !== "string" || !input.expectedWalletAddress)
					throw new Error("Refresh the owner wallet before submitting this draft.");
				if (input.scenario !== undefined && input.scenario !== "valid")
					throw new Error("Owner execution supports valid transfers only.");
				if (input.mode !== "single" && input.mode !== "batch")
					throw new Error("Select single or batch execution.");
				const amount = transferAmount(input.amountSol);
				const target = new PublicKey(input.recipient);
				if (target.toBase58() !== input.recipient)
					throw new Error("Enter a canonical recipient address.");
				const count = input.mode === "batch" ? 2n : 1n;
				if (amount > U64_MAX / count)
					throw new Error("The batch amount exceeds the supported range.");
				return await withContext(deps, input, true, async (context) => {
					let before: OwnerExecutionSnapshot | undefined;
					try {
						// A retry reports the previous receipt; it never signs another transfer in this call.
						if (context.pending) return (receipt = await context.finish(undefined, true));
						before = await context.snapshot();
						if (!before.executable) throw new Error("The owner wallet cannot execute.");
						if (amount * count > before.balanceLamports)
							throw new Error("The transfer exceeds the vault’s SOL balance.");
						const instructions = Array.from({ length: Number(count) }, () =>
							SystemProgram.transfer({
								fromPubkey: new PublicKey(before!.vaultAddress),
								toPubkey: target,
								lamports: amount,
							}),
						);
						await context.check();
						const signature = await context.client.execute({
							authorization: { kind: "owner" },
							instructions,
							authority: before.vaultAddress,
							signal: input.signal,
						});
						const pending = context.pending as PasskeyWalletTransactionIntent | undefined;
						if (!pending || pending.signature !== signature)
							throw new Error("The owner transaction did not match its durable journal.");
						notifyAccountProgramGrantChanged();
						return (receipt = await context.finish(before, true));
					} catch (error) {
						if (context.pending) {
							try {
								return (receipt = await context.finish(undefined, false));
							} catch {
								return (receipt = outcome("unknown", errorMessage(error), {
									signature: context.pending.signature,
								}));
							}
						}
						throw error;
					}
				});
			} catch (error) {
				if (receipt)
					return outcome(
						receipt.status,
						receipt.message,
						receipt.signature ? { signature: receipt.signature } : {},
					);
				const record = error as { logs?: unknown; signature?: unknown; pending?: boolean };
				const logs = Array.isArray(record?.logs)
					? record.logs.filter((line): line is string => typeof line === "string")
					: [];
				return outcome(
					record?.pending
						? "unknown"
						: logs.length || errorMessage(error).startsWith("Wallet simulation failed:")
							? "simulation-rejected"
							: "client-blocked",
					errorMessage(error),
					{
						logs,
						...(typeof record?.signature === "string" ? { signature: record.signature } : {}),
					},
				);
			}
		},
	};
}

let defaultService: ReturnType<typeof createOwnerExecutionService> | undefined;
async function service() {
	return (defaultService ??= createOwnerExecutionService(
		await createAccountProgramGrantDependencies(),
	));
}
export async function getCurrentOwnerExecutionAccount(input: OwnerExecutionInput) {
	return (await service()).current(input);
}
export async function refreshOwnerExecution(input: OwnerExecutionInput) {
	return (await service()).refresh(input);
}
export async function submitOwnerExecution(input: OwnerExecutionSubmitInput) {
	return (await service()).submit(input);
}
