// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { encodePasskeyWalletPermissionPolicy, permissions } from "@vegakey/sdk/passkey-wallet";
import { confirmAccountProgramGrant } from "./account-program-grant-confirmation";
import type { AccountProgramGrantResult } from "./account-program-grant";
import { base64 } from "./account-program-grant-credential";
import { PublicKey } from "@solana/web3.js";

const identity = { id: "account/a", email: null, name: "Account" };
const grant: AccountProgramGrantResult = {
	status: "active",
	walletAddress: "wallet",
	address: "vault",
	signerAddress: "signer",
	policyAddress: "policy",
	controlAddress: "control",
	policy: permissions.transfers({
		validFrom: 10n,
		validUntil: 1000n,
		maxTransactions: 10n,

		nativeSol: { total: 1_000_000n },
	}),
};
function snapshot() {
	return {
		accountId: identity.id,
		state: "available",
		wallet: { walletAddress: grant.walletAddress, vaultAddress: grant.address },
		grants: [
			{
				policyAddress: grant.policyAddress,
				signerAddress: grant.signerAddress,
				controlAddress: grant.controlAddress,
				policyBase64: base64(encodePasskeyWalletPermissionPolicy(grant.policy)),
				status: "active",
				signerStatus: "active",
				grantStatus: "active",
			},
		],
	};
}
const signal = () => new AbortController().signal;

describe("account grant confirmation before closing review", () => {
	const authorityAddress = new PublicKey(new Uint8Array(32).fill(11)).toBase58();
	const nativeGrant = {
		...grant,
		authority: { kind: "solana" as const, address: authorityAddress },
	};
	it("requires the exact native authority as well as the original policy and record", async () => {
		const value = snapshot();
		Object.assign(value.grants[0]!, { authorityKind: "native", authorityAddress });
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(value));
		await expect(
			confirmAccountProgramGrant(nativeGrant, identity, signal(), fetcher),
		).resolves.toBeUndefined();
	});
	it.each([
		{},
		{
			authorityKind: "native",
			authorityAddress: new PublicKey(new Uint8Array(32).fill(12)).toBase58(),
		},
		{ authorityKind: "crypto", authorityAddress },
		{ authorityKind: "native", authorityAddress, algorithm: "es256" },
	])("rejects native confirmation with mismatched authority data %j", async (authority) => {
		const value = snapshot();
		Object.assign(value.grants[0]!, authority);
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(value));
		await expect(
			confirmAccountProgramGrant(nativeGrant, identity, signal(), fetcher),
		).rejects.toThrow("Your account has not confirmed this grant");
	});

	it("requires the exact created grant from a fresh account-scoped read", async () => {
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(snapshot()));
		await expect(
			confirmAccountProgramGrant(grant, identity, signal(), fetcher),
		).resolves.toBeUndefined();
		expect(fetcher).toHaveBeenCalledExactlyOnceWith(
			"/api/v1/account/wallet/grants?displayMetadata=none&expectedAccountId=account%2Fa&network=devnet",
			expect.objectContaining({
				credentials: "include",
				cache: "no-store",
				referrerPolicy: "same-origin",
				signal: expect.any(AbortSignal),
			}),
		);
	});

	for (const [name, change] of [
		[
			"empty account list",
			(value: ReturnType<typeof snapshot>) => {
				value.grants = [];
			},
		],
		[
			"another account",
			(value: ReturnType<typeof snapshot>) => {
				value.accountId = "other";
			},
		],
		[
			"another wallet",
			(value: ReturnType<typeof snapshot>) => {
				value.wallet.walletAddress = "other";
			},
		],
		[
			"another vault",
			(value: ReturnType<typeof snapshot>) => {
				value.wallet.vaultAddress = "other";
			},
		],
		[
			"another signer",
			(value: ReturnType<typeof snapshot>) => {
				value.grants[0]!.signerAddress = "other";
			},
		],
		[
			"another control",
			(value: ReturnType<typeof snapshot>) => {
				value.grants[0]!.controlAddress = "other";
			},
		],
		[
			"different permissions",
			(value: ReturnType<typeof snapshot>) => {
				value.grants[0]!.policyBase64 = "AA==";
			},
		],
		[
			"inactive grant",
			(value: ReturnType<typeof snapshot>) => {
				value.grants[0]!.status = "expired";
			},
		],
		[
			"inactive signer",
			(value: ReturnType<typeof snapshot>) => {
				value.grants[0]!.signerStatus = "pending";
			},
		],
		[
			"revoked policy",
			(value: ReturnType<typeof snapshot>) => {
				value.grants[0]!.grantStatus = "revoked";
			},
		],
		[
			"duplicate policy",
			(value: ReturnType<typeof snapshot>) => {
				value.grants.push(value.grants[0]!);
			},
		],
	] as const) {
		it(`keeps approval incomplete for ${name}`, async () => {
			const value = snapshot();
			change(value);
			const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(value));
			await expect(confirmAccountProgramGrant(grant, identity, signal(), fetcher)).rejects.toThrow(
				"Your account has not confirmed this grant",
			);
		});
	}

	it("keeps approval incomplete when the reader fails", async () => {
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
		await expect(confirmAccountProgramGrant(grant, identity, signal(), fetcher)).rejects.toThrow(
			"Your account has not confirmed this grant",
		);
	});

	it("does not complete after the review is cancelled during its read", async () => {
		const controller = new AbortController();
		const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
			controller.abort();
			return Response.json(snapshot());
		});
		await expect(
			confirmAccountProgramGrant(grant, identity, controller.signal, fetcher),
		).rejects.toMatchObject({ name: "AbortError" });
	});
});
