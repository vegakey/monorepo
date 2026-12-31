import { VEGAKEY_MOTION } from "@vegakey/design-system";
import {
	ArrowLeftIcon,
	CheckIcon,
	GlobeIcon,
	KeyIcon,
	LockIcon,
	MailIcon,
	XIcon,
} from "@vegakey/design-system/icons";
import { VegakeyInput, VegakeyInputShell, VegakeyOtpCodeInput } from "@vegakey/design-system/react";
import { VegakeyWorldMark } from "@vegakey/widget/components";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, domAnimation, LazyMotion, m, MotionConfig } from "motion/react";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import { accountStyles as styles } from "./account-app.stylex";
import {
	ACCOUNT_OAUTH_STORAGE_KEY,
	accountRequest,
	approveOAuthConsent,
	cancelAndClose,
	launchFromParameters,
	loadAccountSession,
	loadOAuthClient,
	messageFrom,
	oauthContinuationUrl,
	postLifecycle,
	resolveOAuthCallback,
	scopeLabel,
	storedLaunch,
	type AccountSessionContext,
	type OAuthClientContext,
} from "./account-oauth-lifecycle";

type AuthStep = "identifier" | "password" | "verification" | "create-password";

export function AccountApp() {
	if (window.self !== window.top) {
		return (
			<AccountShell onClose={() => window.close()}>
				<AccountState title="Vegakey Account cannot be embedded">
					Open this page in a new window.
				</AccountState>
			</AccountShell>
		);
	}
	const path = window.location.pathname;
	return (
		<LazyMotion features={domAnimation} strict>
			<MotionConfig reducedMotion="user">
				{path === "/oauth/callback" ? (
					<OAuthCallback />
				) : path === "/popup/consent" ? (
					<ConsentFlow />
				) : (
					<AuthFlow />
				)}
			</MotionConfig>
		</LazyMotion>
	);
}

function AuthFlow() {
	const parameters = useMemo(() => new URLSearchParams(window.location.search), []);
	const signedOAuthQuery = parameters.has("sig") ? parameters.toString() : null;
	const [step, setStep] = useState<AuthStep>("identifier");
	const [direction, setDirection] = useState(1);
	const [email, setEmail] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const [client, setClient] = useState<OAuthClientContext | null>(null);

	useEffect(() => {
		if (signedOAuthQuery) return;
		try {
			const launch = launchFromParameters(parameters);
			sessionStorage.setItem(ACCOUNT_OAUTH_STORAGE_KEY, JSON.stringify(launch));
			const authorize = new URL(`${launch.authorizationServer}/oauth2/authorize`);
			for (const name of [
				"client_id",
				"code_challenge",
				"code_challenge_method",
				"redirect_uri",
				"resource",
				"response_type",
				"scope",
				"state",
			]) {
				const value = parameters.get(name);
				if (value) authorize.searchParams.set(name, value);
			}
			window.location.replace(authorize);
		} catch (cause) {
			setError(messageFrom(cause));
		}
	}, [parameters, signedOAuthQuery]);

	useEffect(() => {
		if (!signedOAuthQuery) return;
		const clientId = parameters.get("client_id");
		if (!clientId) return;
		const controller = new AbortController();
		let cancelled = false;
		async function loadClient() {
			try {
				const result = await loadOAuthClient(clientId!, controller.signal);
				if (cancelled) return;
				setClient(result);
			} catch {
				// Client metadata is optional; server consent still verifies the client.
			}
		}
		void loadClient();
		postLifecycle({ type: "ready", payload: {} });
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [parameters, signedOAuthQuery]);

	const move = (next: AuthStep, nextDirection = 1) => {
		setDirection(nextDirection);
		setError(null);
		setStep(next);
	};

	const continueOAuth = (mode: "create" | "sign-in") => {
		if (!signedOAuthQuery) return;
		window.location.assign(oauthContinuationUrl(parameters, signedOAuthQuery, mode));
	};

	const begin = async (event: FormEvent) => {
		event.preventDefault();
		setPending(true);
		setError(null);
		try {
			const result = await accountRequest<{ next: "password" | "verification" }>("start", {
				email,
			});
			setEmail(email.trim().toLowerCase());
			move(result.next);
		} catch (cause) {
			setError(messageFrom(cause));
		} finally {
			setPending(false);
		}
	};

	const submitPassword = async (password: string, mode: "create" | "sign-in") => {
		setPending(true);
		setError(null);
		let navigating = false;
		try {
			await accountRequest("password", { email, mode, password });
			continueOAuth(mode);
			navigating = true;
		} catch (cause) {
			setError(messageFrom(cause));
		} finally {
			setPending(navigating);
		}
	};

	const verify = async (otp: string) => {
		setPending(true);
		setError(null);
		try {
			await accountRequest("verify", { email, otp });
			move("create-password");
		} catch (cause) {
			setError(messageFrom(cause));
		} finally {
			setPending(false);
		}
	};

	const resend = async () => {
		setError(null);
		await accountRequest("start", { email });
	};
	const goBack =
		step === "identifier"
			? undefined
			: step === "create-password"
				? () => move("verification", -1)
				: () => move("identifier", -1);

	const hasSignInContext = Boolean(signedOAuthQuery);
	const appName = client?.name;

	if (!hasSignInContext && !error) {
		return <AuthBootState />;
	}

	return (
		<AccountShell appName={appName} onBack={goBack} onClose={() => cancelAndClose()}>
			{hasSignInContext ? (
				<AnimatePresence initial={false} mode="wait" custom={direction}>
					<Step key={step} direction={direction} identifier={step === "identifier"}>
						{step === "identifier" ? (
							<IdentifierStep
								email={email}
								error={error}
								onChange={setEmail}
								onSubmit={begin}
								pending={pending}
								appName={appName}
							/>
						) : step === "password" ? (
							<PasswordStep
								email={email}
								error={error}
								mode="sign-in"
								onSubmit={(value) => submitPassword(value, "sign-in")}
								pending={pending}
							/>
						) : step === "verification" ? (
							<VerificationStep
								email={email}
								error={error}
								onComplete={verify}
								onResend={resend}
								pending={pending}
							/>
						) : (
							<PasswordStep
								email={email}
								error={error}
								mode="create"
								onSubmit={(value) => submitPassword(value, "create")}
								pending={pending}
							/>
						)}
					</Step>
				</AnimatePresence>
			) : (
				<AccountState title="Sign-in unavailable">{error}</AccountState>
			)}
		</AccountShell>
	);
}

function AuthBootState() {
	return (
		<main
			{...stylex.props(styles.authBoot)}
			aria-busy="true"
			data-vegakey-design-system
			data-vegakey-popup-loading
		/>
	);
}

export function IdentifierStep({
	appName,
	email,
	error,
	onChange,
	onSubmit,
	pending,
}: {
	appName?: string | undefined;
	email: string;
	error: string | null;
	onChange(value: string): void;
	onSubmit(event: FormEvent): void;
	pending: boolean;
}) {
	return (
		<>
			<FeatureIcon plain>
				<VegakeyWorldMark size={32} aria-hidden="true" />
			</FeatureIcon>
			<h1 {...stylex.props(styles.title)}>Continue with Vegakey</h1>
			<p {...stylex.props(styles.subtitle, styles.identifierSubtitle)}>
				to sign in to {appName ?? "this application"}
			</p>
			<form {...stylex.props(styles.form, styles.identifierForm)} onSubmit={onSubmit}>
				<VegakeyInputShell style={[styles.inputShell, styles.identifierInputShell]}>
					<VegakeyInput
						aria-label="Email"
						aria-busy={pending}
						autoComplete="email"
						autoFocus
						disabled={pending}
						onChange={(event) => onChange(event.target.value)}
						placeholder={pending ? "Checking…" : "Email address"}
						required
						type="email"
						value={email}
					/>
				</VegakeyInputShell>
				{error ? (
					<p {...stylex.props(styles.error)} role="alert">
						{error}
					</p>
				) : null}
			</form>
		</>
	);
}

function PasswordStep({
	email,
	error,
	mode,
	onSubmit,
	pending,
}: {
	email: string;
	error: string | null;
	mode: "create" | "sign-in";
	onSubmit(value: string): void;
	pending: boolean;
}) {
	const [password, setPassword] = useState("");
	return (
		<>
			<FeatureIcon>
				{mode === "create" ? (
					<KeyIcon size={32} aria-hidden="true" />
				) : (
					<LockIcon size={32} aria-hidden="true" />
				)}
			</FeatureIcon>
			<h1 {...stylex.props(styles.title)}>
				{mode === "create" ? "Create your password" : "Enter your password"}
			</h1>
			<p {...stylex.props(styles.subtitle)}>
				{mode === "create"
					? "Use at least 8 characters for your Vegakey account."
					: `Continue as ${email}.`}
			</p>
			<form
				{...stylex.props(styles.form)}
				onSubmit={(event) => {
					event.preventDefault();
					onSubmit(password);
				}}
			>
				<VegakeyInputShell style={styles.inputShell}>
					<VegakeyInput
						aria-label="Password"
						autoComplete={mode === "create" ? "new-password" : "current-password"}
						autoFocus
						minLength={8}
						maxLength={128}
						onChange={(event) => setPassword(event.target.value)}
						placeholder={mode === "create" ? "Create a password" : "Enter your password"}
						required
						type="password"
						value={password}
					/>
				</VegakeyInputShell>
				{error ? (
					<p {...stylex.props(styles.error)} role="alert">
						{error}
					</p>
				) : null}
				<button
					{...stylex.props(styles.button)}
					disabled={pending || password.length < 8}
					type="submit"
				>
					{pending ? "Continuing…" : "Continue"}
				</button>
			</form>
		</>
	);
}

function VerificationStep({
	email,
	error,
	onComplete,
	onResend,
	pending,
}: {
	email: string;
	error: string | null;
	onComplete(code: string): void;
	onResend(): Promise<void>;
	pending: boolean;
}) {
	const [cooldown, setCooldown] = useState(30);
	const [resendError, setResendError] = useState<string | null>(null);
	const errorId = `${useId()}-error`;
	const visibleError = error ?? resendError;
	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1_000);
		return () => window.clearTimeout(timer);
	}, [cooldown]);
	return (
		<>
			<FeatureIcon>
				<MailIcon size={32} aria-hidden="true" />
			</FeatureIcon>
			<h1 {...stylex.props(styles.title)}>Check your email</h1>
			<p {...stylex.props(styles.subtitle)}>Enter the six-digit code sent to {email}.</p>
			<VegakeyOtpCodeInput
				ariaDescribedBy={visibleError ? errorId : undefined}
				disabled={pending}
				invalid={Boolean(visibleError)}
				onComplete={onComplete}
			/>
			{visibleError ? (
				<p {...stylex.props(styles.error)} id={errorId} role="alert">
					{visibleError}
				</p>
			) : null}
			<p {...stylex.props(styles.resend)}>
				Didn’t receive a code?{" "}
				<button
					{...stylex.props(styles.textButton)}
					disabled={cooldown > 0 || pending}
					onClick={() => {
						setResendError(null);
						void onResend()
							.then(() => setCooldown(30))
							.catch((cause: unknown) => setResendError(messageFrom(cause)));
					}}
					type="button"
				>
					{cooldown > 0 ? `Resend in ${cooldown}s` : "Resend"}
				</button>
			</p>
		</>
	);
}

function ConsentFlow() {
	const query = useMemo(() => new URLSearchParams(window.location.search), []);
	const oauthQuery = query.toString();
	const [client, setClient] = useState<OAuthClientContext | null>(null);
	const [account, setAccount] = useState<AccountSessionContext | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	useEffect(() => {
		const controller = new AbortController();
		let cancelled = false;
		async function loadClient() {
			const clientId = query.get("client_id");
			if (!clientId) return;
			try {
				const result = await loadOAuthClient(clientId, controller.signal);
				if (cancelled) return;
				setClient(result);
			} catch {
				// Client metadata is optional; server consent still verifies the client.
			}
		}
		async function loadSession() {
			try {
				const session = await loadAccountSession(controller.signal);
				if (cancelled) return;
				if (session) setAccount(session);
				else window.location.replace(`/popup/auth?${oauthQuery}`);
			} catch {
				if (!cancelled)
					setError("We couldn’t confirm which Vegakey account is signed in. Try again.");
			}
		}
		void loadClient();
		void loadSession();
		postLifecycle({ type: "ready", payload: {} });
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [oauthQuery, query]);
	const requested = (query.get("scope") ?? "").split(/\s+/).filter(Boolean);
	const submitConsent = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError(null);
		setPending(true);
		let navigating = false;
		try {
			window.location.assign(await approveOAuthConsent(oauthQuery));
			navigating = true;
		} catch (cause) {
			setError(messageFrom(cause));
		} finally {
			setPending(navigating);
		}
	};
	return (
		<AccountShell hideFooter onClose={() => cancelAndClose()}>
			<div {...stylex.props(styles.step, styles.consentStep)} data-consent-step>
				<form {...stylex.props(styles.form, styles.consentForm)} onSubmit={submitConsent}>
					<input name="oauth_query" type="hidden" value={oauthQuery} />
					<div {...stylex.props(styles.consentScroll)} data-consent-scroll>
						<FeatureIcon plain>
							<VegakeyWorldMark size={32} aria-hidden="true" />
						</FeatureIcon>
						<h1 {...stylex.props(styles.title)}>Connection Requested</h1>
						<p {...stylex.props(styles.subtitle, styles.consentSubtitle)}>
							{client?.name ?? "This application"} has requested to connect to your account with the
							following permissions.
						</p>
						{client?.uri ? (
							<p {...stylex.props(styles.consentOrigin)} aria-label="Application origin">
								<GlobeIcon size={16} aria-hidden="true" />
								{new URL(client.uri).host}
							</p>
						) : null}
						<section {...stylex.props(styles.permissionGroup)} aria-labelledby="permission-title">
							<h2 {...stylex.props(styles.permissionTitle)} id="permission-title">
								Allowed permissions
							</h2>
							<ul {...stylex.props(styles.scopeList)}>
								{requested.map((scope, index) => (
									<li {...stylex.props(styles.scope, index > 0 && styles.scopeDivider)} key={scope}>
										<span {...stylex.props(styles.scopeIcon)} aria-hidden="true">
											<CheckIcon size={16} />
										</span>
										<span>{scopeLabel(scope)}</span>
									</li>
								))}
							</ul>
						</section>
					</div>
					<div {...stylex.props(styles.consentActions)} data-consent-actions>
						{error ? (
							<p {...stylex.props(styles.error)} role="alert">
								{error}
							</p>
						) : null}
						<button
							{...stylex.props(styles.button, styles.consentButton)}
							aria-busy={pending}
							disabled={pending || !account}
							type="submit"
						>
							Allow
						</button>
					</div>
				</form>
			</div>
		</AccountShell>
	);
}

function OAuthCallback() {
	const [message, setMessage] = useState("Finishing sign-in…");
	useEffect(() => {
		try {
			const launch = storedLaunch();
			const outcome = resolveOAuthCallback(new URLSearchParams(window.location.search), launch);
			if (outcome.type === "cancelled") {
				postLifecycle({ type: "cancelled", payload: {} });
				sessionStorage.removeItem(ACCOUNT_OAUTH_STORAGE_KEY);
				window.setTimeout(() => window.close(), 50);
				return;
			}
			postLifecycle({ type: "completed", payload: outcome.payload });
			sessionStorage.removeItem(ACCOUNT_OAUTH_STORAGE_KEY);
			window.setTimeout(() => window.close(), 50);
		} catch (cause) {
			setMessage(messageFrom(cause));
			postLifecycle({
				type: "error",
				payload: { code: "invalid_callback", message: messageFrom(cause) },
			});
		}
	}, []);
	return (
		<AccountShell onClose={() => cancelAndClose()}>
			<AccountState title="Returning to the application">{message}</AccountState>
		</AccountShell>
	);
}

function AccountShell({
	appName,
	children,
	hideFooter = false,
	onBack,
	onClose,
}: {
	appName?: string | undefined;
	children: React.ReactNode;
	hideFooter?: boolean | undefined;
	onBack?: (() => void) | undefined;
	onClose(): void;
}) {
	return (
		<main {...stylex.props(styles.page)} data-vegakey-design-system>
			<section {...stylex.props(styles.shell)} aria-label="Vegakey Account">
				<header {...stylex.props(styles.header, onBack && styles.headerWithBack)}>
					{onBack ? (
						<button
							{...stylex.props(styles.iconButton)}
							aria-label="Back"
							onClick={onBack}
							type="button"
						>
							<ArrowLeftIcon size={24} aria-hidden="true" />
						</button>
					) : null}
					<button
						{...stylex.props(styles.iconButton)}
						aria-label="Close Vegakey Account"
						onClick={onClose}
						type="button"
					>
						<XIcon size={24} aria-hidden="true" />
					</button>
				</header>
				<div {...stylex.props(styles.content)}>{children}</div>
				{hideFooter ? null : (
					<footer {...stylex.props(styles.footer)}>
						Your Vegakey account connects only to applications you approve
						{appName ? `, including ${appName}` : ""}.
					</footer>
				)}
			</section>
		</main>
	);
}

function Step({
	children,
	direction,
	identifier = false,
}: {
	children: React.ReactNode;
	direction: number;
	identifier?: boolean | undefined;
}) {
	const distance = Number.parseInt(VEGAKEY_MOTION.distance.small, 10);
	return (
		<m.div
			{...stylex.props(styles.step, identifier && styles.identifierStep)}
			animate={{ filter: "blur(0px)", opacity: 1, x: 0 }}
			exit={{
				filter: `blur(${VEGAKEY_MOTION.blur.medium})`,
				opacity: 0,
				x: direction * -distance,
			}}
			initial={{
				filter: `blur(${VEGAKEY_MOTION.blur.medium})`,
				opacity: 0,
				x: direction * distance,
			}}
			transition={{
				duration: Number.parseInt(VEGAKEY_MOTION.duration.fast, 10) / 1_000,
				ease: [0.22, 1, 0.36, 1],
			}}
		>
			{children}
		</m.div>
	);
}

function FeatureIcon({
	children,
	plain = false,
}: {
	children: React.ReactNode;
	plain?: boolean | undefined;
}) {
	return <div {...stylex.props(styles.iconWell, plain && styles.iconWellPlain)}>{children}</div>;
}

function AccountState({ children, title }: { children: React.ReactNode; title: string }) {
	return (
		<div {...stylex.props(styles.step)}>
			<FeatureIcon plain>
				<VegakeyWorldMark size={32} aria-hidden="true" />
			</FeatureIcon>
			<h1 {...stylex.props(styles.title)}>{title}</h1>
			<p {...stylex.props(styles.subtitle)}>{children}</p>
		</div>
	);
}
