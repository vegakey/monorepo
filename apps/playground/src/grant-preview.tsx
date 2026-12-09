import { useCallback, useEffect, useMemo, useState } from "react";
import { VEGAKEY_SPACE } from "@vegakey/design-system";
import { VegakeyButton } from "@vegakey/design-system/react";
import {
	VegakeyAccountSurface,
	VegakeyGrantField,
	type VegakeyAccountButtonStyle,
	type VegakeyAccountSecurityOptions,
	type VegakeySignInApprovalIdentity,
} from "@vegakey/widget";
import { demonstratorAccountClient } from "./account-client";
import { createGrantExample, type PlaygroundGrantOptions } from "./grant-examples";
import { playgroundNetwork } from "./localnet-config";
import { playgroundEmailAuth } from "./account-email-auth";
import type { PasskeyWalletPermissionPolicy } from "@vegakey/sdk/passkey-wallet";
import { loadLocalnetGrantReviewTime } from "./grant-review-clock";
import { confirmAccountProgramGrant } from "./account-program-grant-confirmation";

/** Authentication precedes review. Approval creates the selected scoped authority. */
export function GrantPreview({
	options,
	appearance,
	buttonStyle,
	security,
	onClose,
}: {
	options: PlaygroundGrantOptions;
	appearance: "light" | "dark";
	buttonStyle: VegakeyAccountButtonStyle;
	security?: VegakeyAccountSecurityOptions | undefined;
	onClose(): void;
}) {
	const [openedAt, setOpenedAt] = useState<number | null>(() =>
		playgroundNetwork === "localnet" ? null : Date.now(),
	);
	const [clockError, setClockError] = useState<string | null>(null);
	const [clockAttempt, setClockAttempt] = useState(0);
	useEffect(() => {
		if (playgroundNetwork !== "localnet") return;
		const controller = new AbortController();
		const display = playgroundEmailAuth.getWalletDisplay(playgroundNetwork);
		const savedReview = display
			? import("./account-program-grant").then(({ loadAccountProgramGrantReview }) =>
					loadAccountProgramGrantReview({
						wallet: display.binding,
						identity: display.identity,
						network: playgroundNetwork,
						origin: window.location.origin,
						signal: controller.signal,
					}),
				)
			: Promise.resolve(null);
		void Promise.all([loadLocalnetGrantReviewTime(controller.signal), savedReview]).then(
			([time, saved]) => {
				if (controller.signal.aborted) return;
				if (saved)
					setRecovery({
						options: saved.options,
						policy: saved.policy,
						message: saved.message,
					});
				setOpenedAt(time);
			},
			(error: unknown) => {
				if (!controller.signal.aborted)
					setClockError(
						error instanceof Error ? error.message : "Your grant review is unavailable.",
					);
			},
		);
		return () => controller.abort();
	}, [clockAttempt]);
	const [recovery, setRecovery] = useState<{
		options: PlaygroundGrantOptions;
		policy: PasskeyWalletPermissionPolicy;
		message: string;
	} | null>(null);
	const reviewedOptions = useMemo(() => {
		const selected = recovery?.options ?? options;
		return {
			signing: selected.signing,
			...(selected.keySource ? { keySource: selected.keySource } : {}),
			...(selected.authority ? { authority: { ...selected.authority } } : {}),
			permission: selected.permission,
			duration: selected.duration,
			transactionLimit: selected.transactionLimit,
			...(selected.permission === "sol-recipient-budget"
				? { recipient: selected.recipient ?? "" }
				: {}),
		};
	}, [recovery, options]);
	const review = useMemo(() => {
		try {
			return {
				example: createGrantExample(
					reviewedOptions,
					recovery ? Number(recovery.policy.validFrom) * 1000 : (openedAt ?? 0),
					recovery?.policy,
					playgroundNetwork,
				),
				error: null,
			};
		} catch (error) {
			return {
				example: null,
				error: error instanceof Error ? error.message : "Your grant review is unavailable.",
			};
		}
	}, [reviewedOptions, recovery, openedAt]);
	const example = review.example;
	const reviewedPolicy = recovery?.policy ?? example?.policy;
	const expiresAt = reviewedPolicy
		? Number(reviewedPolicy.validUntil) * 1000
		: (example?.expiresAt ?? 0);
	const approve = useCallback(
		async (identity: VegakeySignInApprovalIdentity, signal: AbortSignal) => {
			if (openedAt === null) throw new Error("Wait for Localnet time before approving this grant.");
			if (identity.method === "passkey")
				throw new Error("Sign in to your Vegakey account to create this grant.");
			if (!reviewedPolicy) throw new Error("Choose the access this grant should allow.");
			if (playgroundNetwork === "mainnet")
				throw new Error("Select your account wallet’s test network to create a grant.");
			const { createAccountProgramGrant, AccountGrantReviewRequiredError } =
				await import("./account-program-grant");
			try {
				const result = await createAccountProgramGrant({
					expectedIdentity: identity.user,
					options: reviewedOptions,
					policy: reviewedPolicy,
					signal,
				});
				await confirmAccountProgramGrant(result, identity.user, signal);
			} catch (error) {
				if (!signal.aborted && error instanceof AccountGrantReviewRequiredError)
					setRecovery({
						options: error.options,
						policy: error.policy,
						message: error.message,
					});
				throw error;
			}
			signal.throwIfAborted();
		},
		[reviewedPolicy, reviewedOptions, openedAt],
	);
	if (review.error || clockError || (openedAt !== null && !example?.policy))
		return (
			<div style={{ padding: VEGAKEY_SPACE[3] }}>
				<p role="alert">{review.error ?? clockError ?? example?.warning}</p>
				<div style={{ display: "flex", gap: VEGAKEY_SPACE[1] }}>
					{clockError && (
						<VegakeyButton
							onClick={() => {
								setClockError(null);
								setClockAttempt((value) => value + 1);
							}}
						>
							Retry
						</VegakeyButton>
					)}
					<VegakeyButton variant="secondary" onClick={onClose}>
						Cancel
					</VegakeyButton>
				</div>
			</div>
		);
	return (
		<VegakeyAccountSurface
			loading={openedAt === null}
			signInReviewNotice={
				[recovery?.message, example?.warning].filter(Boolean).join(" ") || undefined
			}
			client={demonstratorAccountClient}
			mode="sign-in"
			signInRequestKind="grant"
			emailAuth={playgroundEmailAuth}
			appearance={appearance}
			buttonStyle={buttonStyle}
			security={security}
			network={playgroundNetwork}
			requestingAppName="Vegakey Playground"
			requestingOrigin={window.location.origin}
			signInExpiresAt={expiresAt}
			grantDetails={[
				...(example?.grantDetails ?? []).map((permission) =>
					permission.field === VegakeyGrantField.Expires
						? {
								...permission,
								value: reviewedPolicy
									? reviewedPolicy.validUntil * 1_000_000_000n
									: BigInt(expiresAt) * 1_000_000n,
							}
						: permission,
				),
			]}
			onApproveSignIn={approve}
			onClose={onClose}
			onDeny={onClose}
		/>
	);
}
