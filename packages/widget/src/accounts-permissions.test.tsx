import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { PublicKey } from "@solana/web3.js";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VegakeyAccountSurface } from "./accounts";
import type { VegakeyAccountSurfaceProps } from "./accounts";
import type { EmailAuthAdapter } from "./accounts-email";
import {
	VegakeyAccountPermission,
	VegakeyGrantField,
	VegakeyTokenProgram,
	type VegakeyGrantDetail,
	type VegakeyGrantTokenAmount,
} from "./index";
import { resolveAccountPermissions } from "./accounts-permissions";

afterEach(() => vi.restoreAllMocks());

const tokenMint = new PublicKey("So11111111111111111111111111111111111111112");
const usdcMint = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const usdcAmount = (amount: bigint): VegakeyGrantTokenAmount => ({
	amount,
	mint: usdcMint,
	decimals: 6,
	symbol: "USDC",
});
const formatExpiry = (milliseconds: number) =>
	new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
		milliseconds,
	);

describe("typed account permission contract", () => {
	it("owns all account labels and purposes", () => {
		render(
			<VegakeyAccountSurface
				requestedPermissions={[
					VegakeyAccountPermission.UserId,
					VegakeyAccountPermission.Email,
					VegakeyAccountPermission.Name,
					VegakeyAccountPermission.WalletAddress,
				]}
			/>,
		);
		expect(screen.queryByRole("button", { name: /^Permissions \(/ })).toBeNull();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		const access = within(screen.getByLabelText("Requested access"));
		expect(access.getAllByRole("term").map((term) => term.textContent)).toEqual([
			"User ID",
			"Email address",
			"Name",
			"Wallet address",
		]);
		expect(access.getAllByRole("definition").map((definition) => definition.textContent)).toEqual([
			"Identify your account",
			"Read your email",
			"Read your account name",
			"View your wallet address",
		]);
	});

	it("owns grant labels and address presentation with unique repeated row IDs", () => {
		const details: VegakeyGrantDetail[] = Object.values(VegakeyGrantField).map((field) => {
			if (field === VegakeyGrantField.SpendingLimit) return { field, value: 1_000_000_000n };
			if (field === VegakeyGrantField.TokenAmounts)
				return { field, value: usdcAmount(100_000_000n) };
			if (field === VegakeyGrantField.TokenProgram)
				return { field, value: VegakeyTokenProgram.Tokenkeg };
			if (field === VegakeyGrantField.Signing)
				return { field, value: PasskeyWalletAlgorithm.MlDsa44 };
			if (field === VegakeyGrantField.Expires) return { field, value: 2_000_000_000_000_000_000n };
			if (field === VegakeyGrantField.Transactions) return { field, value: 10n };
			if (field === VegakeyGrantField.TokenMint) return { field, value: tokenMint };
			return { field, value: `Value for ${field}` };
		});
		const rows = resolveAccountPermissions(undefined, [
			...details,
			{ field: VegakeyGrantField.TokenMint, value: PublicKey.default },
		]);
		expect(rows.map((row) => row.title)).toEqual([
			"Can send",
			"Spending limit",
			"Number of payments",
			"Recipient",
			"Token mint",
			"Token program",
			"Tokens",
			"Token amounts",
			"Program",
			"Instruction prefix",
			"Execution",
			"Signing",
			"Transactions",
			"Instructions",
			"Expires",
			"Authority",
			"Token mint",
		]);
		expect(rows.filter((row) => row.format === "address").map((row) => row.title)).toEqual([
			"Recipient",
			"Token mint",
			"Program",
			"Token mint",
		]);
		expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
		expect(rows.map((row) => row.description)).toEqual([
			...details.map((detail) => {
				if (detail.field === VegakeyGrantField.SpendingLimit) return "1 SOL";
				if (detail.field === VegakeyGrantField.TokenAmounts) return "100 USDC";
				if (detail.field === VegakeyGrantField.TokenProgram) return "SPL Token";
				if (detail.field === VegakeyGrantField.Signing) return "ML-DSA-44";
				if (detail.field === VegakeyGrantField.Expires) return formatExpiry(2_000_000_000_000);
				if (detail.field === VegakeyGrantField.Transactions) return "Up to 10";
				if (detail.field === VegakeyGrantField.TokenMint) return tokenMint.toBase58();
				return detail.value;
			}),
			PublicKey.default.toBase58(),
		]);
	});

	it.each([
		[PasskeyWalletAlgorithm.MlDsa44, "ML-DSA-44"],
		[PasskeyWalletAlgorithm.Es256, "ES256"],
		[PasskeyWalletAlgorithm.Falcon512, "Falcon-512"],
		[PasskeyWalletAlgorithm.Winternitz, "Winternitz"],
	] as const)("renders the canonical signing label for %s", (value, label) => {
		const detail: VegakeyGrantDetail = { field: VegakeyGrantField.Signing, value };
		render(<VegakeyAccountSurface grantDetails={[detail]} />);
		const access = within(screen.getByLabelText("Requested access"));
		expect(access.getByRole("term")).toHaveTextContent("Signing");
		expect(access.getByRole("definition")).toHaveTextContent(label);
	});

	it.each([
		[0n, "0 SOL"],
		[1n, "0.000000001 SOL"],
		[10n, "0.00000001 SOL"],
		[1_000_000_000n, "1 SOL"],
		[1_234_567_890n, "1.23456789 SOL"],
		[9_007_199_254_740_992n, "9007199.254740992 SOL"],
		[9_007_199_254_740_993n, "9007199.254740993 SOL"],
		[18_446_744_073_709_551_614n, "18446744073.709551614 SOL"],
		[18_446_744_073_709_551_615n, "18446744073.709551615 SOL"],
	] as const)("formats exact lamports case %#", (value, description) => {
		expect(
			resolveAccountPermissions(undefined, [{ field: VegakeyGrantField.SpendingLimit, value }])[0]
				?.description,
		).toBe(description);
	});

	it("formats zero and exact unsigned u64 token budgets", () => {
		const rows = resolveAccountPermissions(undefined, [
			{ field: VegakeyGrantField.TokenAmounts, value: usdcAmount(0n) },
			{ field: VegakeyGrantField.TokenAmounts, value: usdcAmount(100_000_000n) },
			{ field: VegakeyGrantField.TokenAmounts, value: usdcAmount(18_446_744_073_709_551_615n) },
			{ field: VegakeyGrantField.TokenProgram, value: VegakeyTokenProgram.Tokenkeg },
			{ field: VegakeyGrantField.TokenProgram, value: VegakeyTokenProgram.Token2022 },
		]);
		expect(rows.map((row) => row.description)).toEqual([
			"0 USDC",
			"100 USDC",
			"18446744073709.551615 USDC",
			"SPL Token",
			"Token-2022",
		]);
	});

	it.each([
		[1n, 6, "0.000001 tokens"],
		[1_000_000_000n, 9, "1 token"],
		[1_234_500_000n, 9, "1.2345 tokens"],
		[9_007_199_254_740_993n, 9, "9007199.254740993 tokens"],
		[18_446_744_073_709_551_615n, 0, "18446744073709551615 tokens"],
	] as const)(
		"formats mint decimals without floating-point rounding: %#",
		(amount, decimals, label) => {
			expect(
				resolveAccountPermissions(undefined, [
					{ field: VegakeyGrantField.TokenAmounts, value: { amount, mint: tokenMint, decimals } },
				])[0]?.description,
			).toBe(label);
		},
	);

	it("uses each mint's metadata independently for mixed-token reviews", () => {
		render(
			<VegakeyAccountSurface
				grantDetails={[
					{ field: VegakeyGrantField.TokenAmounts, value: usdcAmount(100_000_000n) },
					{
						field: VegakeyGrantField.TokenAmounts,
						value: { amount: 1_000_000_000n, mint: tokenMint, decimals: 9, symbol: "wrapped SOL" },
					},
				]}
			/>,
		);
		expect(screen.getByLabelText("Requested access")).toHaveTextContent("100 USDC");
		expect(screen.getByLabelText("Requested access")).toHaveTextContent("1 wrapped SOL");
		expect(screen.getByLabelText("Requested access")).not.toHaveTextContent("raw units");
	});

	it.each([0n, 1n, 2_000_000_000_000_999_999n, 18_446_744_073_709_551_615n])(
		"formats Unix nanoseconds after exact integer conversion: %s",
		(value) => {
			expect(
				resolveAccountPermissions(undefined, [{ field: VegakeyGrantField.Expires, value }])[0]
					?.description,
			).toBe(formatExpiry(Number(value / 1_000_000n)));
		},
	);

	it.each([
		[0n, "Unlimited"],
		[1n, "Up to 1"],
		[10n, "Up to 10"],
		[9_007_199_254_740_993n, "Up to 9007199254740993"],
		[18_446_744_073_709_551_615n, "Up to 18446744073709551615"],
	] as const)("formats exact unsigned transaction counts: %s", (value, label) => {
		expect(
			resolveAccountPermissions(undefined, [{ field: VegakeyGrantField.Transactions, value }])[0]
				?.description,
		).toBe(label);
	});

	it("renders PublicKey token mints as canonical copyable addresses", () => {
		expect(
			resolveAccountPermissions(undefined, [
				{ field: VegakeyGrantField.TokenMint, value: tokenMint },
			]),
		).toEqual([
			{
				id: "grant:token-mint:0",
				title: "Token mint",
				description: tokenMint.toBase58(),
				format: "address",
			},
		]);
	});

	it.each([
		{ requestedPermissions: [{ id: "user-id", title: "Host label" }] },
		{ requestedPermissions: ["unknown-permission"] },
		{ requestedPermissions: ["toString"] },
		{ requestedPermissions: "user-id" },
		{ requestedPermissions: null },
		{ grantDetails: [{ field: "unknown-field", value: "Value" }] },
		{ grantDetails: [{ field: "toString", value: "Value" }] },
		{ grantDetails: [{ field: VegakeyGrantField.SpendingLimit, value: 10 }] },
		{
			grantDetails: [
				{ field: VegakeyGrantField.SpendingLimit, value: 1_000_000_000n, title: "Host label" },
			],
		},
		...[VegakeyGrantField.SpendingLimit, VegakeyGrantField.TokenAmounts].flatMap((field) =>
			[
				"100 USDC",
				"1 SOL",
				"1",
				"0.0000000001 SOL",
				0,
				1.5,
				0.1,
				Number.MAX_SAFE_INTEGER + 1,
				-1n,
				18_446_744_073_709_551_616n,
				null,
				undefined,
			].map((value) => ({ grantDetails: [{ field, value }] })),
		),
		...[
			0n,
			100_000_000n,
			{ amount: -1n, mint: usdcMint, decimals: 6 },
			{ amount: 18_446_744_073_709_551_616n, mint: usdcMint, decimals: 6 },
			{ amount: 100, mint: usdcMint, decimals: 6 },
			{ amount: 1n, mint: usdcMint },
			{ amount: 1n, mint: usdcMint.toBase58(), decimals: 6 },
			...[-1, 256, 1.5, NaN, Infinity, "6"].map((decimals) => ({
				amount: 1n,
				mint: usdcMint,
				decimals,
			})),
			...["", " USDC", "USDC\n", "US\u0000DC", "X".repeat(33), null].map((symbol) => ({
				...usdcAmount(1n),
				symbol,
			})),
			{ ...usdcAmount(1n), label: "Host label" },
		].map((value) => ({ grantDetails: [{ field: VegakeyGrantField.TokenAmounts, value }] })),
		...[
			"SPL Token",
			"Token-2022",
			"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
			"toString",
			"constructor",
			"unknown",
			null,
			0n,
		].map((value) => ({
			grantDetails: [{ field: VegakeyGrantField.TokenProgram, value }],
		})),
		...[
			"ML-DSA-44",
			"ES256",
			"Falcon-512",
			"unknown",
			"toString",
			"constructor",
			null,
			0n,
			undefined,
		].map((value) => ({
			grantDetails: [{ field: VegakeyGrantField.Signing, value }],
		})),
		...[VegakeyGrantField.Expires, VegakeyGrantField.Transactions].flatMap((field) =>
			[
				"Dec 5, 2026, 4:31 PM",
				"Up to 10",
				"10",
				10,
				1.5,
				-1n,
				18_446_744_073_709_551_616n,
				null,
				undefined,
			].map((value) => ({ grantDetails: [{ field, value }] })),
		),
		...[tokenMint.toBase58(), tokenMint.toBytes(), { address: tokenMint.toBase58() }, null].map(
			(value) => ({ grantDetails: [{ field: VegakeyGrantField.TokenMint, value }] }),
		),
		{ grantDetails: [Object.create({ field: VegakeyGrantField.SpendingLimit, value: 0n })] },
		{ grantDetails: [{ field: VegakeyGrantField.TokenAmounts, value: null, label: "Host label" }] },
		{ grantDetails: [null] },
		{ grantDetails: {} },
	])("rejects invalid runtime inputs before authentication: %#", (input) => {
		const auth: EmailAuthAdapter = {
			start: vi.fn(),
			verify: vi.fn(),
			password: vi.fn(),
			getSession: vi.fn(),
		};
		const onApproveSignIn = vi.fn();
		const onAuthenticated = vi.fn();
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() =>
			render(
				<VegakeyAccountSurface
					{...(input as unknown as VegakeyAccountSurfaceProps)}
					emailAuth={auth}
					onApproveSignIn={onApproveSignIn}
					onAuthenticated={onAuthenticated}
				/>,
			),
		).toThrow(TypeError);
		expect(auth.getSession).not.toHaveBeenCalled();
		expect(auth.start).not.toHaveBeenCalled();
		expect(onApproveSignIn).not.toHaveBeenCalled();
		expect(onAuthenticated).not.toHaveBeenCalled();
	});

	it("requires enum account permissions and typed grant fields at compile time", () => {
		const accepted: VegakeyAccountSurfaceProps = {
			requestedPermissions: [VegakeyAccountPermission.UserId],
			grantDetails: [{ field: VegakeyGrantField.SpendingLimit, value: 1_000_000_000n }],
		};
		expect(accepted.requestedPermissions).toEqual([VegakeyAccountPermission.UserId]);
		const raw: VegakeyAccountSurfaceProps = {
			// @ts-expect-error Raw host permission rows are not part of the public contract.
			requestedPermissions: [{ id: "user-id", title: "User ID" }],
		};
		// @ts-expect-error Literal strings must use the exported permission enum.
		const literal: VegakeyAccountSurfaceProps = { requestedPermissions: ["user-id"] };
		// @ts-expect-error Grant fields must use the exported field enum.
		const field: VegakeyGrantDetail = { field: "spending-limit", value: 1_000_000_000n };
		void raw;
		void literal;
		void field;
		// @ts-expect-error Spending limits accept raw bigint lamports only.
		const spendingText: VegakeyGrantDetail = {
			field: VegakeyGrantField.SpendingLimit,
			value: "100 USDC",
		};
		// @ts-expect-error Numbers can lose raw-unit precision.
		const spendingNumber: VegakeyGrantDetail = { field: VegakeyGrantField.SpendingLimit, value: 1 };
		const spendingNull: VegakeyGrantDetail = {
			field: VegakeyGrantField.SpendingLimit,
			// @ts-expect-error Spending limits require an explicit bigint cap.
			value: null,
		};
		// @ts-expect-error Token amounts accept raw bigint base units only.
		const tokenText: VegakeyGrantDetail = {
			field: VegakeyGrantField.TokenAmounts,
			value: "100 USDC",
		};
		// @ts-expect-error Token amounts require an explicit bigint cap.
		const tokenNull: VegakeyGrantDetail = { field: VegakeyGrantField.TokenAmounts, value: null };
		const tokenUndefined: VegakeyGrantDetail = {
			field: VegakeyGrantField.TokenAmounts,
			// @ts-expect-error Undefined cannot omit the token cap.
			value: undefined,
		};
		const spendingUndefined: VegakeyGrantDetail = {
			field: VegakeyGrantField.SpendingLimit,
			// @ts-expect-error Undefined cannot omit the spending cap.
			value: undefined,
		};
		// @ts-expect-error Numbers can lose raw-unit precision.
		const tokenNumber: VegakeyGrantDetail = { field: VegakeyGrantField.TokenAmounts, value: 1 };
		// @ts-expect-error Bare base units cannot describe token decimals or mint identity.
		const tokenBigint: VegakeyGrantDetail = { field: VegakeyGrantField.TokenAmounts, value: 1n };
		// @ts-expect-error Token programs require the exported enum.
		const programText: VegakeyGrantDetail = {
			field: VegakeyGrantField.TokenProgram,
			value: "spl-token",
		};
		// @ts-expect-error Signing requires the SDK enum rather than its literal string.
		const signingText: VegakeyGrantDetail = {
			field: VegakeyGrantField.Signing,
			value: "ml-dsa-44",
		};
		// @ts-expect-error Display labels are not signing algorithm values.
		const signingLabel: VegakeyGrantDetail = { field: VegakeyGrantField.Signing, value: "ES256" };
		// @ts-expect-error An unrelated enum cannot select a signing algorithm.
		const signingProgram: VegakeyGrantDetail = {
			field: VegakeyGrantField.Signing,
			value: VegakeyTokenProgram.Tokenkeg,
		};
		// @ts-expect-error Other fields retain their string contract.
		const otherBigint: VegakeyGrantDetail = { field: VegakeyGrantField.Recipient, value: 0n };
		// @ts-expect-error Expiry requires Unix nanoseconds as bigint.
		const expiryText: VegakeyGrantDetail = { field: VegakeyGrantField.Expires, value: "Tomorrow" };
		// @ts-expect-error Transaction counts require bigint, not display text.
		const countText: VegakeyGrantDetail = { field: VegakeyGrantField.Transactions, value: "10" };
		// @ts-expect-error Numbers cannot preserve u64 precision.
		const countNumber: VegakeyGrantDetail = { field: VegakeyGrantField.Transactions, value: 10 };
		// @ts-expect-error Token mints require web3.js PublicKey instances.
		const mintText: VegakeyGrantDetail = { field: VegakeyGrantField.TokenMint, value: "Mint" };
		void [
			spendingText,
			spendingNumber,
			spendingNull,
			spendingUndefined,
			tokenText,
			tokenNull,
			tokenUndefined,
			tokenNumber,
			tokenBigint,
			programText,
			signingText,
			signingLabel,
			signingProgram,
			otherBigint,
			expiryText,
			countText,
			countNumber,
			mintText,
		];
	});
});
