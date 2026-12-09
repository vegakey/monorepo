import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { describe, expect, it } from "vitest";
import { accountPages } from "./account-pages";
import { DEFAULT_GRANT_OPTIONS, type PlaygroundGrantOptions } from "./grant-examples";
import { grantPreviewKey, showsGrantPreview } from "./grant-preview-mode";

describe("grant preview routing", () => {
	it("retains a review for presentation changes and restarts it for each policy field", () => {
		const visual = { ...DEFAULT_GRANT_OPTIONS, appearance: "light", radius: "md" };
		const key = grantPreviewKey(visual);
		expect(
			grantPreviewKey({ ...visual, appearance: "dark", radius: "pill" } as typeof visual),
		).toBe(key);
		const changes: Partial<PlaygroundGrantOptions>[] = [
			{ signing: PasskeyWalletAlgorithm.Falcon512, keySource: "burner" },
			{ authority: { kind: "solana", address: "first" } },
			{ permission: "token-budget" },
			{ duration: "24h" },
			{ transactionLimit: "1" },
		];
		for (const change of changes) expect(grantPreviewKey({ ...visual, ...change })).not.toBe(key);
		expect(
			grantPreviewKey({
				...visual,
				tokenMint: "11111111111111111111111111111111",
				tokenProgram: "token-2022",
			} as typeof visual),
		).toBe(key);
	});
	it("restarts the review when custody changes for the same algorithm", () => {
		const legacy = { ...DEFAULT_GRANT_OPTIONS, signing: PasskeyWalletAlgorithm.MlDsa44 };
		delete legacy.keySource;
		expect(grantPreviewKey({ ...legacy, keySource: "burner" })).not.toBe(grantPreviewKey(legacy));
	});
	it("restarts an exact-recipient review when that recipient changes", () => {
		const options = {
			...DEFAULT_GRANT_OPTIONS,
			permission: "sol-recipient-budget" as const,
			duration: "365d" as const,
			recipient: "first",
		};
		expect(grantPreviewKey({ ...options, recipient: "second" })).not.toBe(grantPreviewKey(options));
		expect(grantPreviewKey(DEFAULT_GRANT_OPTIONS)).toBe(
			grantPreviewKey({ ...DEFAULT_GRANT_OPTIONS, recipient: "irrelevant" }),
		);
	});

	it("restarts native review for the exact authority address and ignores hidden browser signing", () => {
		const options = {
			...DEFAULT_GRANT_OPTIONS,
			permission: "sol-budget" as const,
			authority: { kind: "solana" as const, address: "first" },
		};
		expect(
			grantPreviewKey({ ...options, authority: { ...options.authority, address: "second" } }),
		).not.toBe(grantPreviewKey(options));
		expect(grantPreviewKey({ ...options, signing: PasskeyWalletAlgorithm.Es256 })).toBe(
			grantPreviewKey(options),
		);
	});

	it("keeps identity requests on the existing account surfaces", () => {
		for (const mode of accountPages)
			expect(showsGrantPreview(mode, DEFAULT_GRANT_OPTIONS)).toBe(false);
	});
	it("routes a selected grant through explicit approval and agent pages", () => {
		const options = { ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" as const };
		for (const mode of accountPages) {
			expect(showsGrantPreview(mode, options)).toBe(
				["sign-in-review", "email-review", "agent-access"].includes(mode),
			);
		}
	});
	it("keeps the launcher identity-only while preserving explicit grant reviews", () => {
		const options = { ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" as const };
		expect(showsGrantPreview("sign-in-review", options)).toBe(true);
		expect(showsGrantPreview("sign-in", options)).toBe(false);
	});
});
