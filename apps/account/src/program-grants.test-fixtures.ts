import {
	encodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	permissions,
	type PasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";
import { programAddressText, type ProgramGrant } from "./program-grants-service";
export const programUser = { id: "account/one", email: "person@example.test", name: "Person" };
export const programWallet = {
	walletAddress: programAddressText(new Uint8Array(32).fill(1)),
	vaultAddress: programAddressText(new Uint8Array(32).fill(2)),
	programAddress: programAddressText(new Uint8Array(32).fill(3)),
	genesisHash: programAddressText(new Uint8Array(32).fill(4)),
	network: "localnet" as const,
};
export const fullPolicy = permissions.fullExecution({ validUntil: 2_000_000_000n });
export async function programGrant(
	policy: PasskeyWalletPermissionPolicy = fullPolicy,
	overrides: Partial<Extract<ProgramGrant, { algorithm: string }>> = {},
): Promise<ProgramGrant> {
	const bytes = encodePasskeyWalletPermissionPolicy(policy);
	const hash = await hashPasskeyWalletPermissionPolicy(bytes);
	return {
		createdAt: null,
		signerAddress: programAddressText(new Uint8Array(32).fill(5)),
		policyAddress: programAddressText(new Uint8Array(32).fill(6)),
		controlAddress: programAddressText(new Uint8Array(32).fill(7)),
		algorithm: "es256",
		signerStatus: "active",
		grantStatus: "active",
		status: "active",
		grantId: "1",
		sequence: "0",
		enrollmentEpoch: "0",
		controlEpoch: "0",
		walletNonce: "0",
		remainingTransactions: policy.maxTransactions === 0n ? null : policy.maxTransactions.toString(),
		remainingInstructions: null,
		remainingNative:
			policy.mode === "direct-transfers" && policy.nativeSol.kind === "capped"
				? policy.nativeSol.total.toString()
				: "0",
		remainingTokens: Array.from({ length: 8 }, (_, i) =>
			policy.mode === "direct-transfers" && policy.tokens.kind === "exact"
				? (policy.tokens.rules[i]?.totalRawAmount ?? 0n).toString()
				: "0",
		),
		policyBase64: btoa(String.fromCharCode(...bytes)),
		policyHash: Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(""),
		policy,
		...overrides,
	};
}
export async function nativeProgramGrant(
	policy: PasskeyWalletPermissionPolicy = fullPolicy,
	overrides: Partial<Extract<ProgramGrant, { authorityKind: "native" }>> = {},
): Promise<ProgramGrant> {
	const { algorithm: _algorithm, ...grant } = await programGrant(policy);
	return {
		...grant,
		...overrides,
		authorityKind: "native",
		authorityAddress: overrides.authorityAddress ?? programAddressText(new Uint8Array(32).fill(9)),
	};
}
export function programSnapshot(grants: readonly ProgramGrant[] = []) {
	return {
		accountId: programUser.id,
		checkedAt: 1_800_000_000_000,
		state: "available" as const,
		capabilities: { permissionVersion: 3 as const, policyEnrollment: true },
		wallet: programWallet,
		observedSlot: "18446744073709551615",
		chainTime: "1000000000",
		grants,
	};
}
export function wireSnapshot(grants: readonly ProgramGrant[] = []) {
	return {
		...programSnapshot(grants),
		grants: grants.map(({ policy: _policy, ...grant }) => grant),
	};
}
