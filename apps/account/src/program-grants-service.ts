import {
	decodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	PasskeyWalletAlgorithm,
	type PasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";
import { sameVegakeyAccount, type VegakeyEmailUser } from "@vegakey/widget";
import { accountService, type AccountService } from "./account-service";
import { accountWalletFetch } from "./account-network";
import {
	createProgramGrantRevoker,
	type ProgramGrantRevokeDependencies,
} from "./program-grant-revoke";

export type ProgramGrantStatus =
	| "active"
	| "pending"
	| "not-started"
	| "expired"
	| "revoked"
	| "exhausted"
	| "unavailable";
interface ProgramGrantFields {
	/** Grant-account creation time from finalized transaction history, in UTC milliseconds. */
	createdAt?: number | null;
	signerAddress: string;
	policyAddress: string;
	controlAddress: string;
	signerStatus: "pending" | "active" | "revoked" | "prepared";
	grantStatus: "active" | "revoked";
	status: ProgramGrantStatus;
	grantId: string;
	sequence: string;
	enrollmentEpoch: string;
	controlEpoch: string;
	walletNonce: string;
	remainingTransactions: string | null;
	remainingInstructions: null;
	remainingNative: string;
	remainingTokens: readonly string[];
	/** Display-only mint decimals in canonical token rule order; unavailable entries are null. */
	tokenDecimals?: readonly (number | null)[];
	policyBase64: string;
	policyHash: string;
	policy: PasskeyWalletPermissionPolicy;
}
export type ProgramGrantAuthority =
	| {
			authorityKind?: "cryptographic";
			algorithm: `${PasskeyWalletAlgorithm}`;
			authorityAddress?: never;
	  }
	| { authorityKind: "native"; authorityAddress: string; algorithm?: never };
export type ProgramGrant = ProgramGrantFields & ProgramGrantAuthority;
export type ProgramGrantsResult = { accountId: string; checkedAt: number } & (
	| { state: "unbound" | "pending" }
	| {
			state: "available";
			capabilities?: { permissionVersion: 0 | 3; policyEnrollment: boolean };
			wallet: {
				walletAddress: string;
				vaultAddress: string;
				programAddress: string;
				genesisHash: string;
				network: "localnet" | "devnet" | "testnet";
			};
			observedSlot: string;
			chainTime: string;
			grants: readonly ProgramGrant[];
	  }
);
export interface ProgramGrantsService {
	load(input: {
		expectedIdentity: VegakeyEmailUser;
		signal: AbortSignal;
	}): Promise<ProgramGrantsResult>;
	/** Fresh main-passkey approval, exact scoped revocation and a finalized display snapshot. */
	revoke?(input: {
		expectedIdentity: VegakeyEmailUser;
		grant: ProgramGrant;
		signal: AbortSignal;
	}): Promise<ProgramGrantsResult>;
}
const U64_MAX = (1n << 64n) - 1n;
const invalid = () => new Error("On-chain permissions could not be verified. Try again.");
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
	return value as Record<string, unknown>;
}
function decimal(value: unknown, maximum = U64_MAX): string {
	if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/.test(value) || BigInt(value) > maximum)
		throw invalid();
	return value;
}
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
	if (typeof value !== "string" || !choices.includes(value as T)) throw invalid();
	return value as T;
}
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Portable address formatting without a Solana transport dependency. */
export function programAddressText(bytes: Uint8Array): string {
	let number = 0n;
	for (const byte of bytes) number = number * 256n + BigInt(byte);
	let encoded = "";
	while (number > 0n) {
		encoded = alphabet[Number(number % 58n)] + encoded;
		number /= 58n;
	}
	let leading = 0;
	while (leading < bytes.length && bytes[leading] === 0) leading++;
	return "1".repeat(leading) + encoded;
}
function address(value: unknown): string {
	if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) throw invalid();
	let number = 0n;
	for (const char of value) number = number * 58n + BigInt(alphabet.indexOf(char));
	let length = 0;
	while (number > 0n) {
		length++;
		number >>= 8n;
	}
	if (length + (value.match(/^1*/)?.[0].length ?? 0) !== 32) throw invalid();
	return value;
}
function authority(raw: Record<string, unknown>): ProgramGrantAuthority {
	if (raw.authorityKind === "native") {
		if (raw.algorithm !== undefined) throw invalid();
		const authorityAddress = address(raw.authorityAddress);
		if (authorityAddress === "1".repeat(32)) throw invalid();
		return { authorityKind: "native", authorityAddress };
	}
	if (
		(raw.authorityKind !== undefined && raw.authorityKind !== "cryptographic") ||
		raw.authorityAddress !== undefined
	)
		throw invalid();
	return {
		...(raw.authorityKind === "cryptographic" ? { authorityKind: "cryptographic" as const } : {}),
		algorithm: choice(raw.algorithm, Object.values(PasskeyWalletAlgorithm)),
	};
}
function hex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function finite(value: unknown, limit: bigint): string | null {
	if (limit === 0n) {
		if (value !== null) throw invalid();
		return null;
	}
	return decimal(value, limit);
}
function counter(value: string, limit: bigint | undefined): void {
	if (limit === undefined ? value !== "0" : BigInt(value) > limit) throw invalid();
}
function snapshotStatus(grant: ProgramGrant, chainTime: string): ProgramGrantStatus {
	if (
		grant.grantStatus === "revoked" ||
		grant.signerStatus === "revoked" ||
		grant.enrollmentEpoch !== grant.controlEpoch
	)
		return "revoked";
	if (grant.signerStatus !== "active") return "pending";
	const policy = grant.policy;
	if (BigInt(chainTime) < policy.validFrom) return "not-started";
	if (BigInt(chainTime) >= policy.validUntil) return "expired";
	const financial =
		policy.mode !== "direct-transfers" ||
		policy.nativeSol.kind === "unlimited" ||
		(policy.nativeSol.kind === "capped" && BigInt(grant.remainingNative) > 0n) ||
		policy.tokens.kind === "all-supported" ||
		(policy.tokens.kind === "exact" &&
			policy.tokens.rules.some(
				(rule, index) =>
					rule.totalRawAmount === undefined || BigInt(grant.remainingTokens[index]!) > 0n,
			));
	if (grant.remainingTransactions === "0" || !financial) return "exhausted";
	if (BigInt(grant.walletNonce) === U64_MAX || BigInt(grant.sequence) === U64_MAX)
		return "unavailable";
	return "active";
}
async function parse(value: unknown, accountId: string): Promise<ProgramGrantsResult> {
	const body = record(value);
	if (
		body.accountId !== accountId ||
		!Number.isSafeInteger(body.checkedAt) ||
		(body.checkedAt as number) < 0 ||
		(body.checkedAt as number) > 8.64e15
	)
		throw invalid();
	const base = { accountId, checkedAt: body.checkedAt as number };
	const state = choice(body.state, ["unbound", "pending", "available"]);
	if (state !== "available") return { ...base, state };
	const rawCapabilities = body.capabilities === undefined ? null : record(body.capabilities);
	if (
		rawCapabilities &&
		(![0, 3].includes(rawCapabilities.permissionVersion as number) ||
			typeof rawCapabilities.policyEnrollment !== "boolean" ||
			rawCapabilities.policyEnrollment !== (rawCapabilities.permissionVersion === 3))
	)
		throw invalid();
	const capabilities = {
		permissionVersion: (rawCapabilities?.permissionVersion ?? 0) as 0 | 3,
		policyEnrollment: rawCapabilities?.policyEnrollment === true,
	};
	const rawWallet = record(body.wallet);
	const wallet = {
		walletAddress: address(rawWallet.walletAddress),
		vaultAddress: address(rawWallet.vaultAddress),
		programAddress: address(rawWallet.programAddress),
		genesisHash: address(rawWallet.genesisHash),
		network: choice(rawWallet.network, ["localnet", "devnet", "testnet"]),
	};
	const observedSlot = decimal(body.observedSlot),
		chainTime = decimal(body.chainTime, (1n << 63n) - 1n);
	if (!Array.isArray(body.grants)) throw invalid();
	const seen = new Set<string>();
	const grants: ProgramGrant[] = [];
	for (const entry of body.grants) {
		const raw = record(entry);
		if (
			raw.createdAt != null &&
			(!Number.isSafeInteger(raw.createdAt) ||
				(raw.createdAt as number) < 0 ||
				(raw.createdAt as number) > 8.64e15)
		)
			throw invalid();
		if (
			typeof raw.policyBase64 !== "string" ||
			raw.policyBase64.length > 1708 ||
			!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw.policyBase64)
		)
			throw invalid();
		let bytes: Uint8Array;
		let policy: PasskeyWalletPermissionPolicy;
		try {
			const binary = atob(raw.policyBase64);
			if (btoa(binary) !== raw.policyBase64) throw invalid();
			bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
			policy = decodePasskeyWalletPermissionPolicy(bytes);
		} catch {
			throw invalid();
		}
		if (
			typeof raw.policyHash !== "string" ||
			!/^[0-9a-f]{64}$/.test(raw.policyHash) ||
			hex(await hashPasskeyWalletPermissionPolicy(bytes)) !== raw.policyHash
		)
			throw invalid();
		if (raw.remainingInstructions !== null) throw invalid();
		if (!Array.isArray(raw.remainingTokens) || raw.remainingTokens.length !== 8) throw invalid();
		const grant: ProgramGrant = {
			createdAt: (raw.createdAt as number | null | undefined) ?? null,
			signerAddress: address(raw.signerAddress),
			policyAddress: address(raw.policyAddress),
			controlAddress: address(raw.controlAddress),
			...authority(raw),
			signerStatus: choice(raw.signerStatus, ["pending", "active", "revoked", "prepared"]),
			grantStatus: choice(raw.grantStatus, ["active", "revoked"]),
			status: choice(raw.status, [
				"active",
				"pending",
				"not-started",
				"expired",
				"revoked",
				"exhausted",
				"unavailable",
			]),
			grantId: decimal(raw.grantId),
			sequence: decimal(raw.sequence),
			enrollmentEpoch: decimal(raw.enrollmentEpoch),
			controlEpoch: decimal(raw.controlEpoch),
			walletNonce: decimal(raw.walletNonce),
			remainingTransactions: finite(raw.remainingTransactions, policy.maxTransactions),
			remainingInstructions: null,
			remainingNative: decimal(raw.remainingNative),
			remainingTokens: raw.remainingTokens.map((item) => decimal(item)),
			policyBase64: raw.policyBase64,
			policyHash: raw.policyHash,
			policy,
		};
		if (
			grant.authorityKind === "native" &&
			(!["active", "revoked"].includes(grant.signerStatus) ||
				[
					wallet.walletAddress,
					wallet.vaultAddress,
					wallet.programAddress,
					grant.signerAddress,
					grant.policyAddress,
					grant.controlAddress,
				].includes(grant.authorityAddress))
		)
			throw invalid();
		if (seen.has(grant.policyAddress) || BigInt(grant.enrollmentEpoch) > BigInt(grant.controlEpoch))
			throw invalid();
		seen.add(grant.policyAddress);
		const direct = policy.mode === "direct-transfers" ? policy : null;
		counter(
			grant.remainingNative,
			direct?.nativeSol.kind === "capped" ? direct.nativeSol.total : undefined,
		);
		const rules = direct?.tokens.kind === "exact" ? direct.tokens.rules : [];
		if (raw.tokenDecimals !== undefined) {
			if (
				!Array.isArray(raw.tokenDecimals) ||
				raw.tokenDecimals.length !== 8 ||
				raw.tokenDecimals.some(
					(decimals, index) =>
						decimals !== null &&
						(!rules[index] || !Number.isInteger(decimals) || decimals < 0 || decimals > 255),
				)
			)
				throw invalid();
			grant.tokenDecimals = [...raw.tokenDecimals];
		}
		grant.remainingTokens.forEach((amount, index) => counter(amount, rules[index]?.totalRawAmount));
		if (grant.status !== snapshotStatus(grant, chainTime)) throw invalid();
		grants.push(grant);
	}
	return { ...base, state, capabilities, wallet, observedSlot, chainTime, grants };
}
export function createProgramGrantsService(
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = accountWalletFetch,
	identity: Pick<AccountService, "getSession"> = accountService,
	revokeDependencies: ProgramGrantRevokeDependencies = {},
): ProgramGrantsService {
	return {
		revoke: createProgramGrantRevoker(fetcher, identity, parse, revokeDependencies),
		async load({ expectedIdentity, signal }) {
			if (!expectedIdentity.id) throw invalid();
			const before = await identity.getSession();
			signal.throwIfAborted();
			if (!before || !sameVegakeyAccount(before, expectedIdentity)) throw invalid();
			const response = await fetcher(
				`/api/v1/account/wallet/grants?expectedAccountId=${encodeURIComponent(expectedIdentity.id)}`,
				{ credentials: "include", cache: "no-store", referrerPolicy: "same-origin", signal },
			);
			if (!response.ok) throw new Error("On-chain permissions are unavailable. Try again.");
			const result = await parse(await response.json(), expectedIdentity.id);
			signal.throwIfAborted();
			const after = await identity.getSession();
			signal.throwIfAborted();
			if (!after || !sameVegakeyAccount(after, expectedIdentity)) throw invalid();
			return result;
		},
	};
}
export const programGrantsService = createProgramGrantsService();
