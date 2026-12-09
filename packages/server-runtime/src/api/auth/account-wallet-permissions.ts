/** Read-only retained scoped policies. Discovery is an index, never authority. */
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import {
	decodePasskeyWalletPermissionControl,
	decodePasskeyWalletPermissionState,
	decodePasskeyWalletSignerState,
	decodePasskeyWalletNativeAuthorityState,
	decodePasskeyWalletNativePermissionState,
	encodePasskeyWalletPermissionPolicy,
	getPasskeyWalletPermissionControlSeeds,
	getPasskeyWalletPermissionSeeds,
	type PermissionMintRule,
	type PasskeyWalletPermissionState,
	type PasskeyWalletNativePermissionState,
	type PasskeyWalletSignerState,
} from "@vegakey/sdk/passkey-wallet";
import {
	assertAccountWalletChainDeployment,
	validateAccountWalletChainState,
	type AccountWalletChainState,
	type AccountWalletChainConfig,
	type AccountWalletGrantReadOptions,
} from "./account-wallet-chain";

export type AccountWalletPermissionStatus =
	| "active"
	| "pending"
	| "not-started"
	| "expired"
	| "revoked"
	| "exhausted"
	| "unavailable";
interface AccountWalletPermissionGrantFields {
	/** Finalized policy creation block time in Unix milliseconds, when proven. */
	createdAt?: number | null;
	signerAddress: string;
	policyAddress: string;
	controlAddress: string;
	signerStatus: PasskeyWalletSignerState["status"];
	grantStatus: PasskeyWalletPermissionState["status"];
	status: AccountWalletPermissionStatus;
	grantId: string;
	sequence: string;
	enrollmentEpoch: string;
	controlEpoch: string;
	walletNonce: string;
	remainingTransactions: string | null;
	remainingInstructions: string | null;
	remainingNative: string;
	remainingTokens: string[];
	/** Display-only mint precision in canonical exact-rule order, with eight entries. */
	tokenDecimals?: (number | null)[];
	policyBase64: string;
	policyHash: string;
}
export type AccountWalletPermissionGrant = AccountWalletPermissionGrantFields &
	(
		| {
				authorityKind?: "cryptographic";
				algorithm: PasskeyWalletPermissionState["algorithm"];
				authorityAddress?: never;
		  }
		| { authorityKind: "native"; authorityAddress: string; algorithm?: never }
	);
export interface AccountWalletPermissionSnapshot {
	observedSlot: string;
	chainTime: string;
	grants: AccountWalletPermissionGrant[];
}
export class AccountWalletPermissionLimitError extends Error {
	readonly code = "wallet_grants_limit_exceeded";
	constructor() {
		super(
			"The wallet has more than 48 retained program policies. This read cannot return a partial list.",
		);
	}
}
type TrustedPermissionDeployment = Pick<
	AccountWalletChainConfig,
	"rpcUrl" | "genesisHash" | "permissionClockMode"
>;
const PUBLIC_GENESIS_HASHES = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
/** Opt in only from driver configuration, never from the retained journal alone. */
function clockSlotTolerance(
	connection: Connection,
	state: AccountWalletChainState,
	trustedDeployment?: TrustedPermissionDeployment,
): bigint {
	if (
		!trustedDeployment ||
		trustedDeployment.rpcUrl !== state.rpcUrl ||
		trustedDeployment.rpcUrl !== connection.rpcEndpoint ||
		trustedDeployment.genesisHash !== state.genesisHash ||
		PUBLIC_GENESIS_HASHES.has(trustedDeployment.genesisHash)
	)
		return 0n;
	const endpoint = new URL(trustedDeployment.rpcUrl);
	if (
		!["http:", "https:"].includes(endpoint.protocol) ||
		endpoint.username ||
		endpoint.password ||
		endpoint.hash
	)
		return 0n;
	if (
		trustedDeployment.permissionClockMode !== "surfpool" &&
		!["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
	)
		return 0n;
	// Surfpool can expose its live Clock up to 32 slots ahead of finalized context.
	return 32n;
}
const U64_MAX = (1n << 64n) - 1n;
const SYSVAR_OWNER = new PublicKey("Sysvar1111111111111111111111111111111111111");
const TOKEN_OWNERS = {
	"spl-token": new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
	"token-2022": new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"),
};
type VerifiedPermissions = {
	snapshot: AccountWalletPermissionSnapshot;
	tokenRules: (readonly PermissionMintRule[])[];
};

/** SPL mint base layout and Token-2022 mint envelope, never a token directory hint.
 * Layout sources match the pinned SPL interfaces in permissions/assets.rs.
 * Extension support and transfer authorization remain the program's responsibility.
 */
function mintDecimals(
	account: Awaited<ReturnType<Connection["getAccountInfo"]>>,
	program: PermissionMintRule["program"],
): number | null {
	if (!account || account.executable || !account.owner.equals(TOKEN_OWNERS[program])) return null;
	const data = account.data;
	if (data.length < 82 || data[45] !== 1) return null;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	if (view.getUint32(0, true) > 1 || view.getUint32(46, true) > 1) return null;
	if (program === "spl-token") {
		if (data.length !== 82) return null;
	} else if (data.length !== 82) {
		// Extended mints pad to the token-account size, then carry AccountType::Mint.
		// 355 bytes is the reserved multisig layout, never an extended mint.
		if (data.length < 166 || data.length === 355 || data[165] !== 1) return null;
		if (data.subarray(82, 165).some((byte) => byte !== 0)) return null;
		const extensionTypes = new Set<number>();
		for (let offset = 166; offset < data.length;) {
			// Token-2022 permits zero allocation slack, including a short zero tail.
			if (data.subarray(offset).every((byte) => byte === 0)) break;
			if (offset + 4 > data.length) return null;
			const type = view.getUint16(offset, true);
			const end = offset + 4 + view.getUint16(offset + 2, true);
			if (type === 0 || extensionTypes.has(type) || end > data.length) return null;
			extensionTypes.add(type);
			offset = end;
		}
	}
	return data[44]!;
}

async function addTokenDecimals(
	connection: Connection,
	{ snapshot, tokenRules }: VerifiedPermissions,
	deadline: number,
): Promise<AccountWalletPermissionSnapshot> {
	const unique = new Map<string, PublicKey>();
	for (const rules of tokenRules)
		for (const rule of rules) {
			const mint = new PublicKey(rule.mint);
			unique.set(mint.toBase58(), mint);
		}
	if (unique.size === 0) return snapshot;
	// The verified read permits at most 48 policies with eight exact mint rules each.
	const mints = [...unique.values()];
	const accounts = new Map<string, Awaited<ReturnType<Connection["getAccountInfo"]>>>();
	const observedSlot = BigInt(snapshot.observedSlot);
	try {
		for (let start = 0; start < mints.length; start += 100) {
			if (Date.now() >= deadline) return snapshot;
			const batch = mints.slice(start, start + 100);
			const result = await connection.getMultipleAccountsInfoAndContext(batch, {
				commitment: "finalized",
				minContextSlot: observedSlot,
			});
			if (slot(result.context.slot) < observedSlot || result.value.length !== batch.length)
				return snapshot;
			for (const [index, mint] of batch.entries())
				accounts.set(mint.toBase58(), result.value[index]!);
		}
		return {
			...snapshot,
			grants: snapshot.grants.map((grant, index) => ({
				...grant,
				tokenDecimals: Array.from({ length: 8 }, (_, ruleIndex) => {
					const rule = tokenRules[index]![ruleIndex];
					return rule
						? mintDecimals(accounts.get(new PublicKey(rule.mint).toBase58()) ?? null, rule.program)
						: null;
				}),
			})),
		};
	} catch {
		// Display metadata failure must preserve every verified row and authority field.
		return snapshot;
	}
}

/** Pure precedence, including financial budgets only in direct mode. */
export function accountWalletPermissionStatus(
	grant: PasskeyWalletPermissionState | PasskeyWalletNativePermissionState,
	signerStatus: PasskeyWalletSignerState["status"],
	controlEpoch: bigint,
	chainTime: bigint,
	walletNonce: bigint,
): AccountWalletPermissionStatus {
	if (
		grant.status === "revoked" ||
		signerStatus === "revoked" ||
		grant.enrollmentEpoch !== controlEpoch
	)
		return "revoked";
	if (signerStatus !== "active") return "pending";
	if (chainTime < grant.policy.validFrom) return "not-started";
	if (chainTime >= grant.policy.validUntil) return "expired";
	if (grant.remainingTransactions === 0n || grant.remainingInstructions === 0n) return "exhausted";
	const policy = grant.policy;
	if (policy.mode === "direct-transfers") {
		const hasBudget =
			policy.nativeSol.kind === "unlimited" ||
			(policy.nativeSol.kind === "capped" && grant.remainingNative > 0n) ||
			policy.tokens.kind === "all-supported" ||
			(policy.tokens.kind === "exact" &&
				policy.tokens.rules.some(
					(rule, i) => rule.totalRawAmount === undefined || grant.remainingTokens[i]! > 0n,
				));
		if (!hasBudget) return "exhausted";
	}
	if (walletNonce === U64_MAX || grant.sequence === U64_MAX) return "unavailable";
	return "active";
}
function slot(value: unknown): bigint {
	if (typeof value !== "bigint" && (typeof value !== "number" || !Number.isSafeInteger(value)))
		throw new Error("Invalid finalized permission slot");
	const result = BigInt(value);
	if (result < 0n || result > U64_MAX) throw new Error("Invalid finalized permission slot");
	return result;
}
function owned(account: Awaited<ReturnType<Connection["getAccountInfo"]>>, owner: PublicKey) {
	if (!account || account.executable || !account.owner.equals(owner))
		throw new Error("Invalid permission account owner or missing account");
	return account;
}

export async function readAccountWalletPermissions(
	connection: Connection,
	state: AccountWalletChainState,
	maxDurationMs = 15_000,
	trustedDeployment?: TrustedPermissionDeployment,
	options?: AccountWalletGrantReadOptions,
): Promise<AccountWalletPermissionSnapshot> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = Date.now() + maxDurationMs;
	try {
		const verified = await Promise.race([
			read(connection, state, clockSlotTolerance(connection, state, trustedDeployment)),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new DOMException("Wallet permission read timed out", "TimeoutError")),
					maxDurationMs,
				);
			}),
		]);
		clearTimeout(timer);
		if (options?.displayMetadata === "none") return verified.snapshot;
		const creationTimes = addCreationTimes(
			connection,
			state,
			verified.snapshot,
			Math.min(2_000, deadline - Date.now() - 50),
		);
		// Keep the overall deadline, but once authority is verified metadata may only
		// improve its display. Late metadata cannot mutate the returned snapshot.
		return await Promise.race([
			Promise.all([addTokenDecimals(connection, verified, deadline), creationTimes]).then(
				([snapshot, times]) => ({
					...snapshot,
					grants: snapshot.grants.map((grant, index) => ({
						...grant,
						createdAt: times[index] ?? null,
					})),
				}),
			),
			new Promise<AccountWalletPermissionSnapshot>((resolve) => {
				timer = setTimeout(() => resolve(verified.snapshot), Math.max(0, deadline - Date.now()));
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
/** Only lifecycle event kind 13 establishes policy creation. */
function creationEvent(data: Buffer, wallet: PublicKey, grant: AccountWalletPermissionGrant) {
	return (
		data.length === 258 &&
		data.subarray(0, 8).toString() === "VGEVENT1" &&
		data[8] === 1 &&
		data[9] === 13 &&
		data.subarray(10, 42).equals(Buffer.from(wallet.toBytes())) &&
		data.readBigUInt64LE(42) === BigInt(grant.grantId) &&
		data.subarray(50, 82).equals(Buffer.from(new PublicKey(grant.signerAddress).toBytes())) &&
		data.subarray(82, 114).equals(Buffer.from(new PublicKey(grant.policyAddress).toBytes())) &&
		data.readBigUInt64LE(114) === BigInt(grant.enrollmentEpoch) &&
		data.readBigUInt64LE(122) === BigInt(grant.grantId) &&
		data.readBigUInt64LE(130) === 0n &&
		data.subarray(138, 170).toString("hex") === grant.policyHash
	);
}

function hasCommittedCreation(
	logs: string[],
	program: string,
	wallet: PublicKey,
	grant: AccountWalletPermissionGrant,
) {
	// Runtime invocation boundaries attribute data even across CPI. Failed frames
	// and failed ancestors discard their events. Incomplete logs prove nothing.
	const stack: { program: string; creation: boolean }[] = [];
	let committed = false;
	for (const log of logs) {
		const invoke = /^Program (\w+) invoke \[(\d+)\]$/.exec(log);
		if (invoke) {
			if (Number(invoke[2]) !== stack.length + 1) return false;
			stack.push({ program: invoke[1]!, creation: false });
			continue;
		}
		const exit = /^Program (\w+) (success|failed:.*)$/.exec(log);
		if (exit) {
			const frame = stack.pop();
			if (!frame || frame.program !== exit[1]) return false;
			if (exit[2] === "success" && frame.creation) {
				const parent = stack.at(-1);
				if (parent) parent.creation = true;
				else committed = true;
			}
			continue;
		}
		const frame = stack.at(-1);
		if (frame?.program === program && /^Program data: [A-Za-z0-9+/]+={0,2}$/.test(log))
			frame.creation ||= creationEvent(Buffer.from(log.slice(14), "base64"), wallet, grant);
	}
	return stack.length === 0 && committed;
}

async function addCreationTimes(
	connection: Connection,
	state: AccountWalletChainState,
	snapshot: AccountWalletPermissionSnapshot,
	durationMs: number,
): Promise<(number | null)[]> {
	const times: (number | null)[] = snapshot.grants.map(() => null);
	if (durationMs <= 0 || times.length === 0) return times;
	const deadline = Date.now() + durationMs;
	const wallet = new PublicKey(state.walletAddress);
	let active = true,
		next = 0,
		pagesLeft = 96,
		transactionsLeft = 192;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const available = () => active && Date.now() < deadline;
	async function lookup(grant: AccountWalletPermissionGrant): Promise<number | null> {
		let before: string | undefined;
		const seen = new Set<string>();
		// Exhaustion does not establish creation: a pruned history can hide older
		// transactions even when the final retained page contains fewer than 16.
		for (let page = 0; page < 3 && available() && pagesLeft > 0; page++) {
			pagesLeft--;
			const history = await connection.getSignaturesForAddress(
				new PublicKey(grant.policyAddress),
				{ limit: 16, minContextSlot: BigInt(snapshot.observedSlot), ...(before ? { before } : {}) },
				"finalized",
			);
			if (!available() || history.length > 16) return null;
			for (const signature of history) {
				if (!available() || transactionsLeft <= 0) return null;
				if (seen.has(signature.signature)) continue;
				seen.add(signature.signature);
				if (
					signature.err !== null ||
					signature.confirmationStatus !== "finalized" ||
					slot(signature.slot) > BigInt(snapshot.observedSlot)
				)
					continue;
				transactionsLeft--;
				try {
					const transaction = await connection.getTransaction(signature.signature, {
						commitment: "finalized",
						maxSupportedTransactionVersion: 1,
					});
					if (!available()) return null;
					if (
						!transaction ||
						slot(transaction.slot) !== slot(signature.slot) ||
						transaction.meta?.err !== null ||
						!transaction.meta.logMessages
					)
						continue;
					const seconds = transaction.blockTime;
					if (
						(typeof seconds !== "bigint" &&
							(typeof seconds !== "number" || !Number.isSafeInteger(seconds))) ||
						seconds < 0 ||
						seconds > 8_640_000_000_000n
					)
						continue;
					if (
						hasCommittedCreation(transaction.meta.logMessages, state.programAddress, wallet, grant)
					)
						return Number(seconds) * 1_000;
				} catch {
					// Another retained transaction can still supply a complete proof.
				}
			}
			const cursor = history.at(-1)?.signature;
			if (history.length < 16 || !cursor || cursor === before) break;
			before = cursor;
		}
		return null;
	}
	async function worker() {
		while (available() && next < snapshot.grants.length) {
			const index = next++;
			try {
				const createdAt = await lookup(snapshot.grants[index]!);
				if (available()) times[index] = createdAt;
			} catch {
				// Optional index failure preserves every verified row.
			}
		}
	}
	try {
		await Promise.race([
			Promise.all(Array.from({ length: Math.min(4, times.length) }, worker)),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, durationMs);
			}),
		]);
	} finally {
		active = false;
		clearTimeout(timer);
	}
	return times;
}

async function read(
	connection: Connection,
	state: AccountWalletChainState,
	clockTolerance: bigint,
): Promise<VerifiedPermissions> {
	await assertAccountWalletChainDeployment(connection, state);
	const program = new PublicKey(state.programAddress),
		wallet = new PublicKey(state.walletAddress);
	const [[control, controlBump], discovery] = await Promise.all([
		PublicKey.findProgramAddress(
			[...getPasskeyWalletPermissionControlSeeds(wallet.toBytes())],
			program,
		),
		connection.getProgramAccounts(program, {
			commitment: "finalized",
			withContext: true,
			filters: [
				{ dataSize: 1536 },
				{
					memcmp: {
						offset: 0,
						encoding: "base64",
						bytes: Buffer.from("VGGRT001").toString("base64"),
					},
				},
				{ memcmp: { offset: 16, bytes: wallet.toBase58() } },
			],
		}),
	]);
	const discoverySlot = slot(discovery.context.slot);
	if (discovery.value.length > 48) throw new AccountWalletPermissionLimitError();
	const seenPolicies = new Set<string>(),
		seenSigners = new Set<string>();
	const pairs = await Promise.all(
		discovery.value.map(async ({ pubkey, account }) => {
			owned(account, program);
			if (
				account.data.length !== 1536 ||
				Buffer.from(account.data.subarray(0, 8)).toString() !== "VGGRT001" ||
				!Buffer.from(account.data.subarray(16, 48)).equals(Buffer.from(wallet.toBytes()))
			)
				throw new Error("Invalid permission discovery record");
			const signer = new PublicKey(account.data.subarray(56, 88));
			const [policy] = await PublicKey.findProgramAddress(
				[...getPasskeyWalletPermissionSeeds(wallet.toBytes(), signer.toBytes())],
				program,
			);
			if (
				!policy.equals(pubkey) ||
				seenPolicies.has(pubkey.toBase58()) ||
				seenSigners.has(signer.toBase58())
			)
				throw new Error("Noncanonical or duplicate permission discovery record");
			seenPolicies.add(pubkey.toBase58());
			seenSigners.add(signer.toBase58());
			return { policy, signer };
		}),
	);
	pairs.sort((a, b) => a.policy.toBase58().localeCompare(b.policy.toBase58()));
	const keys = [
		wallet,
		SYSVAR_CLOCK_PUBKEY,
		control,
		...pairs.flatMap(({ policy, signer }) => [policy, signer]),
	];
	if (new Set(keys.map((key) => key.toBase58())).size !== keys.length)
		throw new Error("Permission account aliases protected account");
	// One finalized bank supplies every field used in every row.
	const bank = await connection.getMultipleAccountsInfoAndContext(keys, {
		commitment: "finalized",
		minContextSlot: discoverySlot,
	});
	const observedSlot = slot(bank.context.slot);
	if (observedSlot < discoverySlot || bank.value.length !== keys.length)
		throw new Error("Stale or incomplete permission bank");
	const parent = await validateAccountWalletChainState(bank.value[0]!, state);
	const clock = owned(bank.value[1]!, SYSVAR_OWNER);
	if (clock.data.length !== 40) throw new Error("Invalid finalized Clock layout");
	const clockView = new DataView(clock.data.buffer, clock.data.byteOffset, clock.data.byteLength);
	const chainTime = clockView.getBigInt64(32, true);
	const clockSlot = clockView.getBigUint64(0, true);
	if (chainTime < 0n || clockSlot < observedSlot || clockSlot - observedSlot > clockTolerance)
		throw new Error("Invalid finalized Clock slot or time");
	const controlAccount = bank.value[2];
	if (!controlAccount && pairs.length > 0) throw new Error("Missing permission control");
	const epoch = controlAccount
		? decodePasskeyWalletPermissionControl(owned(controlAccount, program).data, {
				walletAddress: wallet.toBytes(),
				bump: controlBump,
			}).epoch
		: 0n;
	const grants: AccountWalletPermissionGrant[] = [];
	const tokenRules: (readonly PermissionMintRule[])[] = [];
	for (const [index, pair] of pairs.entries()) {
		// Signer tombstones are permanent, even when a discovered policy closes.
		const signerAccount = owned(bank.value[4 + index * 2]!, program);
		const native = signerAccount.data[12] === 4;
		const signer = (
			native ? decodePasskeyWalletNativeAuthorityState : decodePasskeyWalletSignerState
		)(signerAccount.data, {
			walletAddress: wallet.toBytes(),
			walletState: parent,
		});
		if (
			!signer.policyAddress ||
			!Buffer.from(signer.policyAddress).equals(Buffer.from(pair.policy.toBytes()))
		)
			throw new Error("Signer immutable policy pointer mismatch");
		if (
			"authorityAddress" in signer &&
			[wallet, pair.signer, pair.policy, control, new PublicKey(state.vaultAddress), program].some(
				(address) => address.equals(new PublicKey(signer.authorityAddress)),
			)
		)
			throw new Error("Native authority aliases a protected account");
		const policyAccount = bank.value[3 + index * 2];
		if (!policyAccount) continue; // Closed after discovery, never present this as unrestricted.
		const grant = await (
			native ? decodePasskeyWalletNativePermissionState : decodePasskeyWalletPermissionState
		)(owned(policyAccount, program).data, {
			programAddress: program.toBytes(),
			walletAddress: wallet.toBytes(),
			signerAddress: pair.signer.toBytes(),
			policyAddress: pair.policy.toBytes(),
			controlAddress: control.toBytes(),
			signerData: signerAccount.data,
			controlData: controlAccount!.data,
		});
		grants.push({
			createdAt: null,
			signerAddress: pair.signer.toBase58(),
			policyAddress: pair.policy.toBase58(),
			controlAddress: control.toBase58(),
			...("authority" in grant
				? {
						authorityKind: "native" as const,
						authorityAddress: new PublicKey(grant.authorityAddress).toBase58(),
					}
				: { algorithm: grant.algorithm }),
			signerStatus: signer.status,
			grantStatus: grant.status,
			status: accountWalletPermissionStatus(grant, signer.status, epoch, chainTime, parent.nonce),
			grantId: grant.grantId.toString(),
			sequence: grant.sequence.toString(),
			enrollmentEpoch: grant.enrollmentEpoch.toString(),
			controlEpoch: epoch.toString(),
			walletNonce: parent.nonce.toString(),
			remainingTransactions: grant.remainingTransactions?.toString() ?? null,
			remainingInstructions: null,
			remainingNative: grant.remainingNative.toString(),
			remainingTokens: grant.remainingTokens.map(String),
			tokenDecimals: Array(8).fill(null),
			policyBase64: Buffer.from(encodePasskeyWalletPermissionPolicy(grant.policy)).toString(
				"base64",
			),
			policyHash: Buffer.from(grant.policyHash).toString("hex"),
		});
		tokenRules.push(
			grant.policy.mode === "direct-transfers" && grant.policy.tokens.kind === "exact"
				? grant.policy.tokens.rules
				: [],
		);
	}
	await assertAccountWalletChainDeployment(connection, state);
	return {
		snapshot: { observedSlot: observedSlot.toString(), chainTime: chainTime.toString(), grants },
		tokenRules,
	};
}
