import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { VegakeyGrantField, type VegakeyGrantDetail } from "@vegakey/widget";
import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { permissions, exactMints } from "@vegakey/sdk/passkey-wallet";
import { PublicKey } from "@solana/web3.js";
import type { VegakeySignInApprovalIdentity } from "@vegakey/widget";
import { GrantPreview } from "./grant-preview";
import { DEFAULT_GRANT_OPTIONS, type PlaygroundGrantOptions } from "./grant-examples";

const mock = vi.hoisted(() => {
	class ReviewRequired extends Error {
		constructor(
			readonly policy: unknown,
			readonly options: unknown,
		) {
			super("Review the saved grant");
		}
	}
	return {
		create: vi.fn(),
		confirm: vi.fn(),
		connect: vi.fn(),
		surface: vi.fn(),
		clock: vi.fn(async (_signal: AbortSignal) => 1_800_000_000_000),
		display: vi.fn(),
		loadDisplay: vi.fn(),
		loadReview: vi.fn(),
		ReviewRequired,
	};
});
vi.mock("@vegakey/widget", async (importOriginal) => ({
	...(await importOriginal<typeof import("@vegakey/widget")>()),
	VegakeyAccountSurface: (props: unknown) => {
		mock.surface(props);
		return null;
	},
}));
vi.mock("./account-client", () => ({ demonstratorAccountClient: {} }));
vi.mock("./account-email-auth", () => ({
	playgroundEmailAuth: {
		completeSignIn: mock.connect,
		getWalletDisplay: mock.display,
		loadWalletDisplay: mock.loadDisplay,
	},
}));
vi.mock("./localnet-config", () => ({ playgroundNetwork: "localnet" }));
vi.mock("./grant-review-clock", () => ({ loadLocalnetGrantReviewTime: mock.clock }));
vi.mock("./account-program-grant", () => ({
	createAccountProgramGrant: mock.create,
	AccountGrantReviewRequiredError: mock.ReviewRequired,
	loadAccountProgramGrantReview: mock.loadReview,
}));
vi.mock("./account-program-grant-confirmation", () => ({
	confirmAccountProgramGrant: mock.confirm,
}));
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	mock.display.mockReset();
	mock.loadDisplay.mockReset();
	mock.loadReview.mockReset();
	mock.confirm.mockReset();
});

function review() {
	return mock.surface.mock.lastCall![0] as {
		onApproveSignIn(identity: VegakeySignInApprovalIdentity, signal: AbortSignal): Promise<void>;
		signInExpiresAt: number;
		loading: boolean;
		signInReviewNotice?: string;
		grantDetails: readonly VegakeyGrantDetail[];
	};
}
const user = { id: "review-account", name: "Account", email: null };
const options = { ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" as const };
async function open(selected: PlaygroundGrantOptions = options) {
	await act(async () => {
		render(
			createElement(GrantPreview, {
				options: selected,
				appearance: "dark",
				buttonStyle: { radius: "md", size: "md" },
				onClose: vi.fn(),
			}),
		);
	});
}

it("passes explicit authenticated approval to the grant service without a duplicate wallet lookup", async () => {
	await open();
	expect(review().loading).toBe(false);
	expect(review().grantDetails).toContainEqual({
		field: VegakeyGrantField.SpendingLimit,
		value: 1_000_000_000n,
	});
	expect(review().signInExpiresAt).toBe(1_800_003_600_000);
	expect(review().grantDetails).toContainEqual({
		field: VegakeyGrantField.Expires,
		value: 1_800_003_600_000_000_000n,
	});
	expect(review().grantDetails).toContainEqual({
		field: VegakeyGrantField.Transactions,
		value: 10n,
	});
	expect(mock.create).not.toHaveBeenCalled();
	expect(mock.connect).not.toHaveBeenCalled();
	const signal = new AbortController().signal;
	await review().onApproveSignIn({ method: "account", user }, signal);
	expect(mock.loadDisplay).not.toHaveBeenCalled();
	expect(mock.connect).not.toHaveBeenCalled();
	expect(mock.create).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ expectedIdentity: user, options, signal }),
	);
});

it("keeps page presentation options out of the signed grant request", async () => {
	const visual = {
		...options,
		appearance: "dark",
		experience: "sign-in-review",
		tokenMint: "ignored",
	};
	mock.loadDisplay.mockResolvedValue(null);
	await open(visual);
	await review().onApproveSignIn({ method: "account", user }, new AbortController().signal);
	expect(mock.create.mock.lastCall?.[0].options).toEqual(options);
});

it("retains explicit burner custody through review and owner approval", async () => {
	const burner = {
		...options,
		signing: PasskeyWalletAlgorithm.MlDsa44,
		keySource: "burner" as const,
	};
	await open(burner);
	await review().onApproveSignIn({ method: "account", user }, new AbortController().signal);
	expect(mock.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ options: burner }));
});

it("lets the grant service check the wallet binding and waits for canonical confirmation", async () => {
	const grant = { status: "active", policyAddress: "created-policy" };
	mock.create.mockResolvedValueOnce(grant);
	mock.loadDisplay.mockResolvedValue({
		identity: user,
		binding: { walletAddress: "ready-wallet" },
	});
	mock.display.mockReturnValue(null);
	await open();
	const signal = new AbortController().signal;
	await review().onApproveSignIn({ method: "account", user }, signal);
	expect(mock.loadDisplay).not.toHaveBeenCalled();
	expect(mock.connect).not.toHaveBeenCalled();
	expect(mock.create).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ expectedIdentity: user, options, signal }),
	);
	expect(mock.confirm).toHaveBeenCalledExactlyOnceWith(grant, user, signal);
});

it("waits for canonical grant visibility and rejects approval when it is not confirmed", async () => {
	const grant = { status: "active", policyAddress: "unconfirmed-policy" };
	mock.create.mockResolvedValueOnce(grant);
	let rejectConfirmation!: (error: Error) => void;
	mock.confirm.mockImplementationOnce(
		() =>
			new Promise<void>((_resolve, reject) => {
				rejectConfirmation = reject;
			}),
	);
	await open();
	const signal = new AbortController().signal;
	let succeeded = false;
	const approval = review()
		.onApproveSignIn({ method: "account", user }, signal)
		.then(() => {
			succeeded = true;
		});
	const rejected = expect(approval).rejects.toThrow("Your account has not confirmed this grant.");
	await vi.waitFor(() => expect(mock.confirm).toHaveBeenCalledExactlyOnceWith(grant, user, signal));
	expect(succeeded).toBe(false);
	rejectConfirmation(new Error("Your account has not confirmed this grant."));
	await rejected;
	expect(succeeded).toBe(false);
});

it("keeps the review open when the grant service rejects a changed account", async () => {
	mock.display.mockReturnValue({ identity: user, binding: { walletAddress: "cached-wallet" } });
	mock.create.mockRejectedValueOnce(new Error("Your account changed. Sign in again."));
	await open();
	await expect(
		review().onApproveSignIn({ method: "account", user }, new AbortController().signal),
	).rejects.toThrow("Your account changed. Sign in again.");
	expect(mock.connect).not.toHaveBeenCalled();
	expect(mock.confirm).not.toHaveBeenCalled();
});

it("blocks approval while the finalized Clock is loading and cancels its read on close", async () => {
	let resolve!: (time: number) => void;
	mock.clock.mockImplementationOnce(
		() =>
			new Promise<number>((done) => {
				resolve = done;
			}),
	);
	await open();
	expect(review().loading).toBe(true);
	await expect(
		review().onApproveSignIn({ method: "account", user }, new AbortController().signal),
	).rejects.toThrow("Wait for Localnet time");
	expect(mock.connect).not.toHaveBeenCalled();
	expect(mock.create).not.toHaveBeenCalled();
	const clockSignal = mock.clock.mock.lastCall![0] as AbortSignal;
	cleanup();
	expect(clockSignal.aborted).toBe(true);
	await act(async () => resolve(1_800_000_000_000));
});

it("shows the retained scope and exact expiry before a second explicit recovery approval", async () => {
	const savedOptions = {
		...options,
		keySource: undefined,
		signing: PasskeyWalletAlgorithm.Falcon512,
		duration: "15m" as const,
	};
	const policy = permissions.transfers({
		validFrom: 1_800_000_000n,
		validUntil: 1_800_000_900n,
		nativeSol: { total: 1_234_567_890n },
		maxTransactions: 10n,
	});
	mock.create.mockRejectedValueOnce(new mock.ReviewRequired(policy, savedOptions));
	await open();
	const signal = new AbortController().signal;
	await act(async () => {
		await expect(review().onApproveSignIn({ method: "account", user }, signal)).rejects.toThrow(
			"Review the saved grant",
		);
	});
	expect(mock.create).toHaveBeenCalledOnce();
	expect(review().signInReviewNotice).toBe("Review the saved grant");
	expect(review().signInExpiresAt).toBe(Number(policy.validUntil) * 1000);
	expect(review().grantDetails).toContainEqual({
		field: VegakeyGrantField.SpendingLimit,
		value: 1_234_567_890n,
	});
	expect(review().grantDetails).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				field: VegakeyGrantField.Signing,
				value: PasskeyWalletAlgorithm.Falcon512,
			}),
			expect.objectContaining({
				field: VegakeyGrantField.Expires,
				value: policy.validUntil * 1_000_000_000n,
			}),
		]),
	);
	expect(
		review().grantDetails.filter(({ field }) => field === VegakeyGrantField.Expires),
	).toHaveLength(1);
	expect(review().grantDetails.some(({ field }) => field === VegakeyGrantField.Authority)).toBe(
		false,
	);
	await review().onApproveSignIn({ method: "account", user }, signal);
	expect(mock.create).toHaveBeenLastCalledWith({
		expectedIdentity: user,
		options: savedOptions,
		policy,
		signal,
	});
});

it("loads an unfinished Localnet grant before review and resumes on the first explicit approval", async () => {
	const savedOptions = {
		...options,
		signing: PasskeyWalletAlgorithm.Falcon512,
		duration: "15m" as const,
	};
	const policy = permissions.transfers({
		validFrom: 1_800_000_000n,
		validUntil: 1_800_000_900n,
		nativeSol: { total: 1_000_000_000n },
		maxTransactions: 10n,
	});
	const wallet = { walletAddress: "saved-wallet" };
	mock.display.mockReturnValue({ identity: user, binding: wallet });
	mock.loadReview.mockResolvedValue(new mock.ReviewRequired(policy, savedOptions));
	await open();
	expect(mock.loadReview).toHaveBeenCalledWith(expect.objectContaining({ wallet, identity: user }));
	expect(review().loading).toBe(false);
	expect(review().signInExpiresAt).toBe(Number(policy.validUntil) * 1000);
	expect(review().grantDetails).toContainEqual(
		expect.objectContaining({
			field: VegakeyGrantField.Signing,
			value: PasskeyWalletAlgorithm.Falcon512,
		}),
	);
	expect(mock.create).not.toHaveBeenCalled();
	expect(mock.connect).not.toHaveBeenCalled();
	const signal = new AbortController().signal;
	await review().onApproveSignIn({ method: "account", user }, signal);
	expect(mock.create).toHaveBeenCalledExactlyOnceWith({
		expectedIdentity: user,
		options: savedOptions,
		policy,
		signal,
	});
});

it("shows a blocking metadata error when retained token precision is unavailable", async () => {
	const savedOptions = { ...options, permission: "token-budget" as const };
	const policy = permissions.transfers({
		validFrom: 1_800_000_000n,
		validUntil: 1_800_000_900n,
		tokens: exactMints([
			{
				program: "spl-token",
				mint: new PublicKey(new Uint8Array(32).fill(8)),
				totalRawAmount: 1_234n,
			},
		]),
	});
	mock.display.mockReturnValue({ identity: user, binding: { walletAddress: "saved-wallet" } });
	mock.loadReview.mockResolvedValue(new mock.ReviewRequired(policy, savedOptions));
	await open();
	expect(screen.getByRole("alert")).toHaveTextContent("Verified token metadata is required");
	expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
	expect(mock.create).not.toHaveBeenCalled();
});

it("binds native approval to the exact address shown before later caller mutation", async () => {
	const address = new PublicKey(new Uint8Array(32).fill(11)).toBase58();
	const selected = { ...options, authority: { kind: "solana" as const, address } };
	await open(selected);
	expect(review().grantDetails).toContainEqual({
		field: VegakeyGrantField.Authority,
		value: address,
	});
	expect(review().grantDetails.some(({ field }) => field === VegakeyGrantField.Signing)).toBe(
		false,
	);
	expect(review().signInReviewNotice).toContain("without your account passkey");
	selected.authority.address = new PublicKey(new Uint8Array(32).fill(12)).toBase58();
	await review().onApproveSignIn({ method: "account", user }, new AbortController().signal);
	expect(mock.create.mock.lastCall?.[0].options.authority).toEqual({ kind: "solana", address });
});

it("restores the saved native authority and exact policy before explicit recovery approval", async () => {
	const address = new PublicKey(new Uint8Array(32).fill(11)).toBase58();
	const savedOptions = { ...options, authority: { kind: "solana" as const, address } };
	const policy = permissions.transfers({
		validFrom: 1_800_000_000n,
		validUntil: 1_800_000_900n,
		nativeSol: { total: 1_000_000_000n },
		maxTransactions: 10n,
	});
	mock.display.mockReturnValue({ identity: user, binding: { walletAddress: "saved-wallet" } });
	mock.loadReview.mockResolvedValue(new mock.ReviewRequired(policy, savedOptions));
	await open({
		...options,
		authority: { kind: "solana", address: new PublicKey(new Uint8Array(32).fill(12)).toBase58() },
	});
	expect(review().grantDetails).toContainEqual({
		field: VegakeyGrantField.Authority,
		value: address,
	});
	expect(review().grantDetails.some(({ field }) => field === VegakeyGrantField.Signing)).toBe(
		false,
	);
	expect(review().signInExpiresAt).toBe(Number(policy.validUntil) * 1000);
	expect(review().signInReviewNotice).toContain("Review the saved grant");
	expect(review().signInReviewNotice).toContain("without your account passkey");
	expect(mock.create).not.toHaveBeenCalled();
	const signal = new AbortController().signal;
	await review().onApproveSignIn({ method: "account", user }, signal);
	expect(mock.create).toHaveBeenCalledExactlyOnceWith({
		expectedIdentity: user,
		options: savedOptions,
		policy,
		signal,
	});
});
