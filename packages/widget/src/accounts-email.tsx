import { FingerprintIcon, MailIcon } from "@vegakey/design-system/icons";
import {
	VegakeyInput,
	VegakeyInputShell,
	VegakeyOtpCodeInput,
	useVegakeyTheme,
} from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import type { ImmediatePasskeySignInResult } from "./email-passkey-sign-in";
import { useId, useLayoutEffect, useRef } from "react";
import { accountStyles as s, accountDarkTheme } from "./accounts.stylex";
import { AccountButton } from "./accounts-button";
import { emailStyles as e } from "./accounts-email.stylex";
import { useAccountRounding } from "./accounts-rounding";
import { useEmailSignIn } from "./use-email-sign-in";
import { useAccountPageTransition } from "./accounts-page-transition";

export type VegakeyEmailUser = (
	| { id?: string; email: string; name: string }
	| { id: string; email: null; name: string }
) & {
	/** Fixed cookie identity deadline in Unix milliseconds, supplied by the account service. */
	sessionExpiresAt?: number;
};
/** Cookie-backed email identity. This does not issue a Solana account session. */
export interface EmailAuthAdapter {
	/** Origin-local display hint of a previously verified account. Missing history is unknown, never proof of absence or an active session. */
	hasRememberedAccount?(): true | undefined;
	/** Legacy browser-local passkey hint. This never confirms identity, credential availability or whether registration should start. */
	hasRememberedPasskey?(): boolean | undefined;
	/** Offer Immediate UI during a gesture. Incomplete or unsupported UI opens saved-passkey sign-in. Cancellation never starts registration. */
	tryImmediateSignIn?(input: { signal: AbortSignal }): Promise<ImmediatePasskeySignInResult>;
	/** Create a cookie account with a new passkey through the native prompt. Email is optional. */
	createAccountWithPasskey?(input: { signal: AbortSignal }): Promise<VegakeyEmailUser>;
	/** Authenticate the cookie account with its server-enrolled passkey. Creates no wallet session. */
	signInWithPasskey?(input: { signal: AbortSignal }): Promise<VegakeyEmailUser>;
	/** Prefer a phone authenticator through the browser-owned WebAuthn prompt. */
	signInWithPhone?(input: { signal: AbortSignal }): Promise<VegakeyEmailUser>;
	/** Email-code providers confirm their session after verification, without creating a password. */
	readonly verificationMode?: "sign-in";
	/** Check server enrollment for this cookie account, not credential availability on this device. */
	hasPasskey?(input: { signal: AbortSignal; expectedIdentity: VegakeyEmailUser }): Promise<boolean>;
	/** Register a passkey on the trusted service for the verified cookie session. */
	createPasskey?(input: {
		signal: AbortSignal;
		expectedIdentity?: VegakeyEmailUser;
	}): Promise<void>;
	/** Finish host-required account setup before email sign-in completes. Never enroll a replacement key. */
	prepareSignIn?(input: { signal: AbortSignal; expectedIdentity: VegakeyEmailUser }): Promise<void>;
	/** Require passkey setup instead of offering optional enrollment dismissal. */
	readonly passkeyRequired?: boolean;
	start(input: { email: string }): Promise<{ next: "password" | "verification" }>;
	verify(input: { email: string; otp: string }): Promise<void>;
	password(input: { email: string; password: string; mode: "create" | "sign-in" }): Promise<void>;
	/** Last confirmed identity for display only. Undefined means the session is not known yet. */
	getSessionSnapshot?(): VegakeyEmailUser | null | undefined;
	/** Restore display identity from an adapter-owned snapshot. Approval always uses getSession. */
	restoreSession?(): Promise<VegakeyEmailUser | null>;
	getSession(): Promise<VegakeyEmailUser | null>;
}
export type EmailSignInStep =
	| "identifier"
	| "password"
	| "verification"
	| "create-password"
	| "create-passkey"
	| "wallet-setup"
	| "complete";
export interface VegakeyEmailSignInProps {
	adapter: EmailAuthAdapter;
	disabled?: boolean;
	onAuthenticated?: (user: VegakeyEmailUser) => void;
	onStepChange?: (step: EmailSignInStep, email: string) => void;
	/** Reports foreground requests without unmounting their form owner. */
	onPendingChange?: ((pending: boolean, feedback?: "inline" | "surface") => void) | undefined;
	showStepHeading?: boolean;
}
export function VegakeyEmailSignIn(props: VegakeyEmailSignInProps) {
	const rounding = useAccountRounding();
	const theme = useVegakeyTheme();
	const errorId = useId();
	const {
		step,
		email,
		password,
		error,
		user,
		cooldown,
		otpRevision,
		pending,
		blocked,
		update,
		begin,
		submitPassword,
		verify,
		resend,
		back,
		createPasskey,
		retryWalletSetup,
		skipPasskey,
		cancel,
	} = useEmailSignIn(props);
	const emailInput = useRef<HTMLInputElement>(null);
	const previousStep = useRef(step);
	useLayoutEffect(() => {
		if (step === "identifier" && previousStep.current !== "identifier")
			emailInput.current?.focus({ preventScroll: true });
		previousStep.current = step;
	}, [step]);
	const showStepHeading = props.showStepHeading ?? true;
	const pageRef = useAccountPageTransition(showStepHeading ? step : undefined);
	const title =
		step === "verification"
			? "Check your email"
			: step === "wallet-setup"
				? error
					? "Wallet setup couldn't complete"
					: "Setting up your wallet"
				: step === "create-passkey"
					? "Create a passkey"
					: step === "create-password"
						? "Create a password"
						: "Enter your password";
	if (user)
		return (
			<div {...stylex.props(e.root, theme === "dark" && accountDarkTheme)} role="status">
				<p {...stylex.props(e.copy)}>
					Signed in as {user.email ?? (user.name || "your passkey account")}.
				</p>
			</div>
		);
	return (
		<div
			ref={pageRef}
			{...stylex.props(
				e.root,
				step !== "identifier" && e.stage,
				theme === "dark" && accountDarkTheme,
			)}
			style={rounding.style}
			aria-busy={pending}
		>
			{step === "identifier" ? (
				<form {...stylex.props(e.root)} onSubmit={begin}>
					<VegakeyInputShell
						controlSurface
						controlContinuousRadius={rounding.radius}
						controlShape={rounding.shape}
						style={e.field}
					>
						<VegakeyInput
							ref={emailInput}
							aria-label="Email address"
							aria-describedby={error ? errorId : undefined}
							autoComplete="email"
							type="email"
							placeholder="Email address"
							required
							disabled={blocked}
							value={email}
							onChange={(event) => update({ email: event.target.value })}
						/>
					</VegakeyInputShell>
					<AccountButton type="submit" style={[s.action, s.primary]} disabled={blocked}>
						<MailIcon aria-hidden="true" />
						{pending ? "Sending…" : "Continue with email"}
					</AccountButton>
				</form>
			) : (
				<>
					{showStepHeading && (
						<div {...stylex.props(e.intro)}>
							<h2 {...stylex.props(e.heading)}>{title}</h2>
							<p {...stylex.props(e.copy)}>
								{step === "verification" ? (
									<>
										Enter the six-digit code sent to
										<br />
										<strong {...stylex.props(e.email)}>{email}</strong>.
									</>
								) : step === "wallet-setup" ? (
									error ? (
										"Try again, or cancel to return to email sign-in."
									) : (
										"Your account will be ready automatically."
									)
								) : step === "create-passkey" ? (
									<>
										Use your device to sign in as{" "}
										<strong {...stylex.props(e.email)}>{email}</strong> next time.
									</>
								) : step === "create-password" ? (
									"Create a password to finish setting up your email account."
								) : (
									`Enter your password for ${email}.`
								)}
							</p>
						</div>
					)}
					{step === "verification" ? (
						<div {...stylex.props(e.verification)}>
							<VegakeyOtpCodeInput
								key={otpRevision}
								controlSurface
								controlContinuousRadius={rounding.radius}
								controlShape={rounding.shape}
								disabled={blocked}
								invalid={Boolean(error)}
								ariaDescribedBy={error ? errorId : undefined}
								onComplete={verify}
							/>
							<AccountButton
								type="button"
								variant="text"
								xstyle={[e.textButton, step === "verification" && e.verificationAction]}
								disabled={blocked || cooldown > 0}
								onClick={() => void resend()}
							>
								{cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
							</AccountButton>
						</div>
					) : step === "wallet-setup" ? (
						<div {...stylex.props(e.passkeyActions)}>
							{pending && (
								<p {...stylex.props(e.copy)} role="status">
									Setting up your wallet…
								</p>
							)}
							{error && (
								<AccountButton
									disabled={blocked}
									xstyle={[s.action, s.primary]}
									onClick={() => void retryWalletSetup()}
								>
									Try again
								</AccountButton>
							)}
							<AccountButton
								variant="text"
								disabled={props.disabled}
								xstyle={[e.textButton, e.verificationAction]}
								onClick={cancel}
							>
								Cancel
							</AccountButton>
						</div>
					) : step === "create-passkey" ? (
						<div {...stylex.props(e.passkeyActions)}>
							<AccountButton
								disabled={blocked}
								xstyle={[s.action, s.primary]}
								onClick={() => void createPasskey()}
							>
								<FingerprintIcon size={24} />
								{pending ? "Creating passkey…" : "Create passkey"}
							</AccountButton>
							{!props.adapter.passkeyRequired && (
								<AccountButton
									variant="text"
									disabled={blocked}
									xstyle={[e.textButton, e.verificationAction]}
									onClick={() => void skipPasskey()}
								>
									Not now
								</AccountButton>
							)}
						</div>
					) : (
						<form {...stylex.props(e.root)} onSubmit={submitPassword}>
							<label {...stylex.props(e.label)}>
								Password
								<VegakeyInputShell
									controlSurface
									controlContinuousRadius={rounding.radius}
									controlShape={rounding.shape}
									style={e.field}
								>
									<VegakeyInput
										type="password"
										autoComplete={step === "create-password" ? "new-password" : "current-password"}
										required
										minLength={8}
										maxLength={128}
										disabled={blocked}
										value={password}
										onChange={(event) => update({ password: event.target.value })}
										aria-describedby={error ? errorId : undefined}
									/>
								</VegakeyInputShell>
							</label>
							<AccountButton
								type="submit"
								style={[s.action, s.primary]}
								disabled={blocked || password.length < 8}
							>
								{pending
									? "Signing in…"
									: step === "create-password"
										? "Create account"
										: "Sign in"}
							</AccountButton>
						</form>
					)}
					{step !== "create-passkey" && step !== "wallet-setup" && (
						<AccountButton
							type="button"
							variant="text"
							xstyle={[e.textButton, step === "verification" && e.verificationAction]}
							disabled={blocked}
							onClick={back}
						>
							{step === "verification" ? "Use a different email" : "Back to email"}
						</AccountButton>
					)}
				</>
			)}
			{error && (
				<p id={errorId} {...stylex.props(e.copy)} role="alert">
					{error}
				</p>
			)}
		</div>
	);
}
