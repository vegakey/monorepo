import type { PasskeyWalletNativePermissionSnapshot } from "@vegakey/sdk/passkey-wallet/client";
import { encodePasskeyWalletPermissionPolicy, permissions } from "@vegakey/sdk/passkey-wallet";
import { PublicKey } from "@solana/web3.js";

/** Local UI projection of the retained scoped native grant, never an SDK delegation API. */
export type LocalnetSessionSnapshot = {
	readonly programAddress: string;
	readonly walletAddress: string;
	readonly genesisHash: string;
	readonly observedSlot: bigint;
	readonly nonce: bigint;
	readonly chainTime: bigint;
} & (
	| { readonly status: "none" }
	| {
			readonly status: "active" | "expired" | "exhausted";
			readonly key: string;
			readonly recipient: string;
			readonly remainingLamports: bigint;
			readonly deadline: bigint;
	  }
);

export const LOCALNET_SESSION_BUDGET = 1_000_000_000n;
export const LOCALNET_SESSION_LIFETIME = 3600n;

/** The original gross budget and expiry are immutable, even after partial spending. */
export function localnetNativePolicy(recipient: string, deadline: bigint) {
	return permissions.transfers({
		validUntil: deadline,
		nativeSol: { total: LOCALNET_SESSION_BUDGET },
		recipients: { kind: "owners", addresses: [recipient] },
	});
}

export function localnetNativeSession(
	base: LocalnetSessionSnapshot,
	native: PasskeyWalletNativePermissionSnapshot | null,
	binding: LocalnetSessionBinding,
	retained: { signerAddress: string; deadline: bigint; policy: Uint8Array; grantId?: bigint },
): LocalnetSessionSnapshot {
	if (!matchesDeployment(base, binding))
		throw new Error("The local session belongs to another wallet deployment.");
	if (!native) return { ...base, status: "none" };
	const actual = encodePasskeyWalletPermissionPolicy(native.permission.policy);
	const expected = encodePasskeyWalletPermissionPolicy(
		localnetNativePolicy(binding.recipient, retained.deadline),
	);
	if (
		native.signer.signerAddress !== retained.signerAddress ||
		(retained.grantId !== undefined && native.permission.grantId !== retained.grantId) ||
		new PublicKey(native.signer.authorityAddress).toBase58() !== binding.sessionKey ||
		new PublicKey(native.permission.authorityAddress).toBase58() !== binding.sessionKey ||
		new PublicKey(native.permission.walletAddress).toBase58() !== binding.walletAddress ||
		actual.length !== expected.length ||
		actual.some((byte, index) => byte !== expected[index]) ||
		actual.length !== retained.policy.length ||
		actual.some((byte, index) => byte !== retained.policy[index]) ||
		native.permission.remainingNative < 0n ||
		native.permission.remainingNative > LOCALNET_SESSION_BUDGET
	)
		throw new Error("The retained native grant does not match the approved local policy.");
	const observed = {
		...base,
		chainTime: native.chainTime,
		observedSlot: native.observedSlot,
		nonce: native.walletNonce,
	};
	if (
		native.signer.status === "revoked" ||
		native.permission.status === "revoked" ||
		native.permission.enrollmentEpoch !== native.controlEpoch
	)
		return { ...observed, status: "none" };
	const status =
		native.chainTime >= retained.deadline
			? "expired"
			: native.permission.remainingNative === 0n
				? "exhausted"
				: "active";
	if (status === "active" && !native.executable)
		throw new Error("The retained native grant cannot execute. Revoke it before reconnecting.");
	return {
		...observed,
		status,
		key: binding.sessionKey,
		recipient: binding.recipient,
		remainingLamports: native.permission.remainingNative,
		deadline: retained.deadline,
	};
}

export type LocalnetApprovalRequest = {
	readonly sessionKey: string;
	readonly programAddress: string;
	readonly walletAddress: string;
	readonly genesisHash: string;
	readonly recipient: string;
	readonly totalBudget: bigint;
	readonly deadline: bigint;
};

export type LocalnetSessionBinding = {
	readonly programAddress: string;
	readonly genesisHash: string;
	readonly walletAddress: string;
	readonly sessionKey: string;
	readonly recipient: string;
};

export function localnetDelegateStorageKey(
	origin: string,
	binding: Omit<LocalnetSessionBinding, "sessionKey" | "recipient">,
): string {
	return `delegate-v1:${JSON.stringify([origin, binding.genesisHash, binding.programAddress, binding.walletAddress])}`;
}

function matchesDeployment(
	snapshot: LocalnetSessionSnapshot,
	binding: LocalnetSessionBinding,
): boolean {
	return (
		snapshot.programAddress === binding.programAddress &&
		snapshot.genesisHash === binding.genesisHash &&
		snapshot.walletAddress === binding.walletAddress
	);
}

function matchesReviewedBinding(
	request: LocalnetApprovalRequest,
	binding: LocalnetSessionBinding,
): boolean {
	return (
		request.sessionKey === binding.sessionKey &&
		request.programAddress === binding.programAddress &&
		request.walletAddress === binding.walletAddress &&
		request.genesisHash === binding.genesisHash
	);
}

/** Public grant discovery is usable only with the retained private key and this demo's policy. */
export function matchesLocalnetSession(
	snapshot: LocalnetSessionSnapshot,
	binding: LocalnetSessionBinding,
	request?: LocalnetApprovalRequest,
): boolean {
	return (
		matchesDeployment(snapshot, binding) &&
		snapshot.status === "active" &&
		snapshot.key === binding.sessionKey &&
		snapshot.recipient === binding.recipient &&
		snapshot.remainingLamports > 0n &&
		snapshot.remainingLamports <= LOCALNET_SESSION_BUDGET &&
		snapshot.deadline > snapshot.chainTime &&
		snapshot.deadline <= snapshot.chainTime + LOCALNET_SESSION_LIFETIME &&
		(!request ||
			(matchesReviewedBinding(request, binding) &&
				request.recipient === binding.recipient &&
				request.totalBudget === LOCALNET_SESSION_BUDGET &&
				snapshot.deadline === request.deadline))
	);
}

export function localnetApprovalRequest(
	snapshot: LocalnetSessionSnapshot,
	binding: LocalnetSessionBinding,
): LocalnetApprovalRequest {
	if (!matchesDeployment(snapshot, binding))
		throw new Error("The local session belongs to another wallet deployment.");
	return Object.freeze({
		sessionKey: binding.sessionKey,
		programAddress: binding.programAddress,
		walletAddress: binding.walletAddress,
		genesisHash: binding.genesisHash,
		recipient: binding.recipient,
		totalBudget: LOCALNET_SESSION_BUDGET,
		// Reviewing a retained grant never renews its lifetime or replenishes its budget.
		deadline:
			snapshot.status === "active" && matchesLocalnetSession(snapshot, binding)
				? snapshot.deadline
				: snapshot.chainTime + LOCALNET_SESSION_LIFETIME,
	});
}

export function validateLocalnetApprovalRequest(
	request: LocalnetApprovalRequest,
	snapshot: LocalnetSessionSnapshot,
	binding: LocalnetSessionBinding,
): void {
	if (!matchesDeployment(snapshot, binding))
		throw new Error("The local session belongs to another wallet deployment.");
	if (!matchesReviewedBinding(request, binding))
		throw new Error("The reviewed local session signer or deployment changed. Review it again.");
	if (request.recipient !== binding.recipient || request.totalBudget !== LOCALNET_SESSION_BUDGET)
		throw new Error("Review the local session recipient and 1 SOL budget again.");
	if (
		typeof request.deadline !== "bigint" ||
		request.deadline <= snapshot.chainTime ||
		request.deadline > snapshot.chainTime + LOCALNET_SESSION_LIFETIME
	)
		throw new Error("The local session approval expired or exceeds one hour. Review it again.");
}
