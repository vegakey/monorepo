import {
	VEGAKEY_LIGHT_COLORS,
	VEGAKEY_TOKEN_DECLARATIONS,
	VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES,
} from "@vegakey/design-system";
import { VegakeyThemeProvider } from "@vegakey/design-system/react";
import type {
	VegakeyAccountClient,
	VegakeyAccountSession,
	VegakeyAccountState,
	VegakeyAgentAccessInput,
	VegakeyAgentGrant,
} from "@vegakey/sdk";
import * as stylex from "@stylexjs/stylex";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from "react";
import { Skeleton, SkulletProvider } from "skullet/react";
import { accountDarkTheme, accountStyles as s } from "./accounts.stylex";
import { AccountButton } from "./accounts-button";
import { AccountCompactLayoutContext, useAccountLayoutSize } from "./accounts-layout";
import { useAccountPageTransition } from "./accounts-page-transition";
import { AccountAgentAccess } from "./accounts-agent-access";
import { AccountAgentConnect } from "./accounts-agent-connect";
import type { VegakeyAgentConnectionOptions } from "./agent-connection";
import { AccountRequestSummary } from "./accounts-request-summary";
import {
	resolveAccountPermissions,
	accountGrantDetailsKey,
	type AccountPermissionDisplayRow,
	type VegakeyAccountPermission,
	type VegakeyGrantDetail,
} from "./accounts-permissions";
import { AccountDeposit } from "./accounts-deposit";
import { AccountDepositIcon } from "./account-deposit-icon";
import { AccountDevnetWallet, type VegakeyDevnetWallet } from "./accounts-devnet-wallet";
import { AccountConnections } from "./accounts-connections";
import { AccountWalletLoading } from "./accounts-wallet-loading";
import { AccountPaymentRequest, type VegakeyPaymentRequestDetails } from "./accounts-payment";
import { AccountNetworkBanner } from "./accounts-network";
import {
	AccountSignInApproval,
	type VegakeySignInApprovalHandler,
} from "./accounts-sign-in-approval";
import {
	AccountRoundingContext,
	getVegakeyAccountRounding,
	type VegakeyAccountButtonStyle,
} from "./accounts-rounding";
import {
	VegakeyEmailSignIn,
	type EmailAuthAdapter,
	type EmailSignInStep,
	type VegakeyEmailUser,
} from "./accounts-email";
import { isActiveVegakeyEmailUser, sameVegakeyAccount } from "./account-identity";
import { useActiveCookieIdentity } from "./use-active-cookie-identity";
import { rememberAccount } from "./account-hint";
import { useCookiePasskeySignIn } from "./use-cookie-passkey-sign-in";
import { useCookieAccountSession } from "./use-cookie-account-session";
import { useAccountCompletion } from "./use-account-completion";
import { AccountCompletion } from "./accounts-completion";
import { emailStyles } from "./accounts-email.stylex";
import {
	VegakeyAccountLauncher,
	type VegakeyAccountLauncherProps,
} from "./components/button/account-launcher";
import { VEGAKEY_WIDGET_STYLEX_STYLES } from "./stylex-styles.generated";
import { requestingWebsite } from "./requesting-website";
import {
	AccountSurfaceHeader,
	AccountSignInFooter,
	VegakeyPasskeySignInButton,
} from "./accounts-sign-in-surface";

export type VegakeyAccountMode = "sign-in" | "agent-access" | "account" | "payment-request";
export interface VegakeyAccountSecurityOptions {
	/** Show the full hostname. Otherwise press the registrable-domain badge to expand it. Display only. */
	readonly showSubdomains?: boolean | undefined;
}

export interface VegakeyAccountSurfaceProps {
	/** Optional for cookie-only sign-in through emailAuth. */
	client?: VegakeyAccountClient | undefined;
	mode?: VegakeyAccountMode;
	appearance?: "light" | "dark";
	/** Display network before sign-in. An authenticated provider session takes precedence. */
	network?: "mainnet" | "testnet" | "devnet" | "localnet" | undefined;
	/** Radius and launcher size shared by the account shell and its controls. */
	buttonStyle?: VegakeyAccountButtonStyle | undefined;
	/** Optional email identity service. It does not issue a smart-wallet session. */
	emailAuth?: EmailAuthAdapter | undefined;
	/** Enable email sign-in when an adapter is supplied. Defaults to true. */
	emailEnabled?: boolean | undefined;
	/** Completes cookie identity sign-in after authentication, including requested identity permissions. */
	onAuthenticated?: ((user: VegakeyEmailUser) => void) | undefined;
	/** Requesting origin from the trusted host. Never read this from URL parameters. */
	requestingOrigin?: string | undefined;
	/** Display policy for the requesting website. Does not change provider security checks. */
	security?: VegakeyAccountSecurityOptions | undefined;
	/** App identity supplied by the trusted host, never by URL parameters. */
	requestingAppName?: string | undefined;
	/** Identity permissions shown before sign-in. The widget owns labels and purposes. */
	requestedPermissions?: readonly VegakeyAccountPermission[] | undefined;
	/** Dynamic grant values with widget-owned labels and presentation. */
	grantDetails?: readonly VegakeyGrantDetail[] | undefined;
	/** Grant requests require a separate review and show expiry in grantDetails. */
	signInRequestKind?: "sign-in" | "grant" | undefined;
	/**
	 * Epoch-ms sign-in expiry for display. Defaults to seven days after this surface
	 * opens; confirmed session expiry takes precedence. This metadata never extends
	 * or establishes a provider session. Enforce session expiry in the trusted service.
	 */
	signInExpiresAt?: number | undefined;
	/** Host review update that stays visible when changed permissions replace the pending review. */
	signInReviewNotice?: string | undefined;
	/** Explicit sample-data mode never authenticates or authorizes. */
	demonstrator?: boolean;
	/** Host initialization hint for an explicit test-network demo wallet. Never establishes identity. */
	demoWalletLoading?: boolean | undefined;
	/** Explicit browser wallet for Devnet demos. Does not establish an account session. */
	devnetWallet?: VegakeyDevnetWallet | undefined;
	/** Initialization failure for the host's Devnet demo wallet. */
	devnetWalletError?: string | undefined;
	/** Explicit local test wallet. Ignored outside a Localnet demonstrator or with a provider session. */
	localnetWallet?: VegakeyDevnetWallet | undefined;
	/** Initialization failure for the host's Localnet demo wallet. */
	localnetWalletError?: string | undefined;
	/** Explicit browser wallet for Testnet demos. Ignored with a provider session. */
	testnetWallet?: VegakeyDevnetWallet | undefined;
	/** Initialization failure for the host's Testnet demo wallet. */
	testnetWalletError?: string | undefined;
	/** Trusted public deposit destination. Does not create a wallet adapter, session or spending authority. */
	receiveAddress?: string | undefined;
	/** Explicit recipient for demonstrator transfers. When supplied, the address field is read-only. */
	sendRecipient?: string | undefined;
	/** Selects a sample page only when demonstrator is true. Never establishes identity. */
	demonstratorPage?: "sign-in-review" | "email-review" | "deposit" | "receive" | undefined;
	/** Immutable display details supplied by the trusted payment host. */
	paymentRequest?: VegakeyPaymentRequestDetails | undefined;
	/** Executes payments even in a demonstrator. The trusted host validates the exact transfer, calls onApproved after passkey approval, resolves only after confirmation, and gates retries on recovery. */
	onApprovePayment?:
		| ((
				request: VegakeyPaymentRequestDetails,
				signal: AbortSignal,
				onApproved: () => void,
		  ) => Promise<void>)
		| undefined;
	/** Optional host funding flow. Without it, opens the account's SOL deposit page. */
	onDeposit?: (() => void) | undefined;
	/** Optional browser ceremony for a demonstrator. Never creates a provider session. */
	onPasskeyDemo?: ((signal: AbortSignal) => Promise<"created" | "verified">) | undefined;
	/** Verify an existing passkey without changing account or wallet authority. */
	onVerifyPasskey?: ((signal: AbortSignal) => Promise<void>) | undefined;
	/** Host-supplied device display name. The fallback identifies the current browser device. */
	passkeyDeviceName?: string | undefined;
	/** Called on explicit approval. The trusted host verifies a fresh request-bound passkey signature and enforces app access. */
	onApproveSignIn?: VegakeySignInApprovalHandler | undefined;
	/** Required passkey ceremony for demonstrator approval. Never grants production access. */
	onApproveDemoSignIn?: ((signal: AbortSignal) => Promise<void>) | undefined;
	/** Shows measured skeletons without starting a provider request. */
	loading?: boolean;
	agentAccess?: VegakeyAgentAccessInput;
	/** CLI setup and device-code handoff to the trusted account portal. No provider client required. */
	agentConnection?: VegakeyAgentConnectionOptions | undefined;
	onClose?: (() => void) | undefined;
	/** Denying never calls the account provider. The host can close its popup here. */
	onDeny?: (() => void) | undefined;
	titleId?: string;
	descriptionId?: string;
}
const headings = {
	"payment-request": "Payment request",
	"sign-in": "Sign in",
	"agent-access": "Connect an agent",
	account: "Your account",
};
const scopeDetails: Record<string, { title: string; description: string }> = {
	"account:read": {
		title: "View your account and balance",
		description: "Read the account information your provider makes available.",
	},
	"transactions:prepare": {
		title: "Prepare transactions for review",
		description: "Build transaction requests for your review.",
	},
	"transactions:sign": {
		title: "Sign transactions on your behalf",
		description: "Ask your account provider to sign transactions using your account.",
	},
	"transactions:send": {
		title: "Submit transactions on your behalf",
		description: "Ask your account provider to submit transactions from your account.",
	},
};
const expiryFormatter = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeStyle: "short",
});
const immediateReveal = { duration: 0, hold: 0 };

function AccountContent({
	signIn,
	loading,
	fill,
	children,
}: {
	signIn: boolean;
	loading: boolean;
	fill: boolean;
	children: ReactNode;
}) {
	// Measured skeleton panes capture the modal's entrance scale as a layout width.
	// Sign-in controls already own pending feedback and must keep their live form mounted.
	if (signIn) return children;
	return (
		<SkulletProvider reveal={immediateReveal}>
			<Skeleton loading={loading} label="Loading account" {...stylex.props(fill && s.fillContent)}>
				{children}
			</Skeleton>
		</SkulletProvider>
	);
}

// Session IDs belong to their provider. Keep review decisions scoped to the
// actual owners even when a replacement provider uses the same session ID.
const reviewOwnerIds = new WeakMap<object, number>();
let nextReviewOwnerId = 0;
function reviewOwnerId(owner: object | undefined): number {
	if (!owner) return 0;
	let id = reviewOwnerIds.get(owner);
	if (id === undefined) {
		id = ++nextReviewOwnerId;
		reviewOwnerIds.set(owner, id);
	}
	return id;
}

function signInExpiryLabel(expiresAt: number): string {
	if (!Number.isFinite(expiresAt) || Math.abs(expiresAt) > 8_640_000_000_000_000) {
		return "Invalid expiry";
	}
	return expiryFormatter.format(expiresAt);
}

function useAccountSurface(
	client: VegakeyAccountClient,
	demonstrator: boolean,
	onPasskeyDemo: VegakeyAccountSurfaceProps["onPasskeyDemo"],
) {
	const subscribe = useCallback(
		(listener: () => void) =>
			client.getState().status === "closed" ? () => {} : client.subscribe(listener),
		[client],
	);
	const snapshot = useCallback(() => client.getState(), [client]);
	const state = useSyncExternalStore(subscribe, snapshot, snapshot);
	const [message, setMessage] = useState("");
	const [busy, setBusy] = useState(false);
	const [demoPasskeyState, setDemoPasskeyState] = useState<"created" | "verified" | null>(null);
	const demoRequest = useRef<AbortController | null>(null);
	useEffect(
		() => () => {
			demoRequest.current?.abort();
		},
		[client, demonstrator, onPasskeyDemo],
	);
	const [grantView, setGrantView] = useState<{
		sessionId: string;
		grants: readonly VegakeyAgentGrant[];
	} | null>(null);
	const grants = grantView?.sessionId === state.session?.id ? grantView?.grants : null;
	async function request<T>(
		operation: () => Promise<T>,
		success: string,
	): Promise<{ ok: true; value: T } | { ok: false }> {
		setBusy(true);
		setMessage("");
		try {
			const value = await operation();
			setMessage(success);
			return { ok: true, value };
		} catch (error) {
			setMessage(error instanceof Error ? error.message : "The account request failed. Try again.");
			return { ok: false };
		} finally {
			setBusy(false);
		}
	}
	async function signIn() {
		if (demonstrator) {
			if (onPasskeyDemo) {
				if (demoRequest.current) return;
				const controller = new AbortController();
				demoRequest.current = controller;
				setBusy(true);
				setMessage("");
				try {
					const result = await onPasskeyDemo(controller.signal);
					if (!controller.signal.aborted) {
						setDemoPasskeyState(result);
						setMessage(result === "created" ? "Passkey created." : "Passkey verified.");
					}
				} catch (error) {
					if (!controller.signal.aborted) {
						setMessage(
							error instanceof Error ? error.message : "The passkey demo failed. Try again.",
						);
					}
				} finally {
					demoRequest.current = null;
					setBusy(false);
				}
				return;
			}
			setMessage(
				"Passkey sign-in needs a configured account provider. This preview has not created a credential or signed you in.",
			);
			return;
		}
		const result = await request(() => client.signIn(), "Signed in.");
		return result.ok ? result.value : undefined;
	}
	async function loadGrants() {
		const sessionId = client.getState().session?.id;
		const result = await request(() => client.listAgentGrants(), "Agent access loaded.");
		if (result.ok && sessionId) setGrantView({ sessionId, grants: result.value });
	}
	async function revokeGrant(id: string) {
		const result = await request(() => client.revokeAgentAccess(id), "Agent access revoked.");
		if (!result.ok) return;
		const revoked = result.value;
		setGrantView((current) =>
			current?.sessionId === revoked.sessionId
				? {
						...current,
						grants: current.grants.map((item) => (item.id === revoked.id ? revoked : item)),
					}
				: current,
		);
	}
	async function signOut() {
		setGrantView(null);
		await request(() => client.signOut(), "Signed out.");
	}
	async function grantAccess(input: VegakeyAgentAccessInput | undefined) {
		if (demonstrator) {
			setMessage(
				"Request preview complete. No authorization was issued. Connect an account provider to review and approve a real request.",
			);
			return;
		}
		if (!input) {
			setMessage("This app has not supplied an agent access request.");
			return;
		}
		await request(
			() => client.grantAgentAccess(input),
			"Agent access granted by your account provider.",
		);
	}
	return {
		state,
		message,
		clearMessage: () => setMessage(""),
		busy,
		demoPasskeyState,
		grants,
		signIn,
		loadGrants,
		revokeGrant,
		signOut,
		grantAccess,
		deny: () => setMessage("Access request denied."),
		previewAccount: () =>
			setMessage(
				"There is no active session to manage. Configure your account provider to load a real account.",
			),
	};
}
type AccountActions = ReturnType<typeof useAccountSurface>;

function AccountManagement({
	actions,
	demoWalletLoading,
	demoWalletUnavailable,
	demonstrator,
	devnetWallet,
	localnetWallet,
	testnetWallet,
	sendRecipient,
	onDeposit,
	onVerifyPasskey,
	onTransferConfirmed,
	depositButtonRef,
	titleId,
}: {
	actions: AccountActions;
	demoWalletLoading: boolean;
	demoWalletUnavailable: boolean;
	demonstrator: boolean;
	devnetWallet?: VegakeyDevnetWallet | undefined;
	localnetWallet?: VegakeyDevnetWallet | undefined;
	testnetWallet?: VegakeyDevnetWallet | undefined;
	sendRecipient?: string | undefined;
	onDeposit: () => void;
	onVerifyPasskey?: VegakeyAccountSurfaceProps["onVerifyPasskey"];
	onTransferConfirmed?: (() => void) | undefined;
	depositButtonRef: (node: HTMLDivElement | null) => void;
	titleId?: string | undefined;
}) {
	const wallet = localnetWallet ?? testnetWallet ?? devnetWallet;
	const { state, busy, grants } = actions;
	const hasSession = state.status === "signed-in" && !demonstrator;
	const disabled = busy || state.status === "closed";
	if (demoWalletLoading) return <AccountWalletLoading />;
	if (!wallet && demoWalletUnavailable)
		return <p {...stylex.props(s.description)}>Your wallet is unavailable.</p>;
	return (
		<>
			{!wallet && (hasSession || demonstrator) && (
				<div ref={depositButtonRef}>
					<AccountButton
						fullWidth
						type="button"
						disabled={disabled}
						xstyle={[s.action, s.primary]}
						onClick={onDeposit}
					>
						<AccountDepositIcon />
						Deposit
					</AccountButton>
				</div>
			)}
			{!wallet && (
				<div {...stylex.props(s.panel)}>
					<strong>Account</strong>
					{demonstrator ? (
						<div {...stylex.props(s.row)}>
							<span>Identity</span>
							<span>alex@example.test</span>
						</div>
					) : state.session ? (
						<AccountIdentity state={state} />
					) : null}
					<div {...stylex.props(s.row)}>
						<span>Session</span>
						<strong>{hasSession ? "Signed in" : "Not signed in"}</strong>
					</div>
					{demonstrator && (
						<div {...stylex.props(s.row)}>
							<span>Connected agents</span>
							<strong>None</strong>
						</div>
					)}
				</div>
			)}
			{hasSession && (
				<AccountConnections providerSession onVerifyPasskey={onVerifyPasskey} disabled={disabled} />
			)}
			{wallet ? (
				<>
					<AccountDevnetWallet
						key={`${localnetWallet ? "localnet" : testnetWallet ? "testnet" : "devnet"}:${wallet.address}`}
						wallet={wallet}
						network={localnetWallet ? "localnet" : testnetWallet ? "testnet" : "devnet"}
						onDeposit={onDeposit}
						depositButtonRef={depositButtonRef}
						disabled={disabled}
						onVerifyPasskey={onVerifyPasskey}
						onTransferConfirmed={onTransferConfirmed}
						sendRecipient={sendRecipient}
						titleId={titleId}
					/>
				</>
			) : demonstrator ? (
				<>
					<p {...stylex.props(s.muted)}>
						Connect your account provider to show your wallet address and permissions.
					</p>
					<AccountButton
						type="button"
						xstyle={[s.action, s.primary]}
						onClick={actions.previewAccount}
					>
						Preview account management
					</AccountButton>
				</>
			) : hasSession ? (
				<>
					<AccountButton
						type="button"
						disabled={disabled}
						xstyle={[s.action, s.primary]}
						onClick={() => void actions.loadGrants()}
					>
						Load agent access
					</AccountButton>
					{grants?.map((grant) => (
						<div key={grant.id} {...stylex.props(s.panel)}>
							<strong>{grant.agentId}</strong>
							<span>{grant.scopes.join(", ")}</span>
							<AccountButton
								type="button"
								disabled={disabled || grant.revokedAt !== undefined}
								variant="secondary"
								xstyle={s.action}
								onClick={() => void actions.revokeGrant(grant.id)}
							>
								{grant.revokedAt ? "Revoked" : "Revoke access"}
							</AccountButton>
						</div>
					))}
					{grants?.length === 0 && <p {...stylex.props(s.muted)}>No agent access grants.</p>}
					<AccountButton
						type="button"
						disabled={disabled}
						variant="secondary"
						xstyle={s.action}
						onClick={() => void actions.signOut()}
					>
						Sign out
					</AccountButton>
				</>
			) : (
				<AccountButton
					type="button"
					disabled={disabled}
					xstyle={[s.action, s.primary]}
					onClick={() => void actions.signIn()}
				>
					Sign in with a passkey
				</AccountButton>
			)}
		</>
	);
}
function AccountIdentity({ state }: { state: VegakeyAccountState }) {
	return (
		<>
			<div {...stylex.props(s.row)}>
				<span>Address</span>
				<span>{state.session?.account.address}</span>
			</div>
			<div {...stylex.props(s.row)}>
				<span>Network</span>
				<span>{state.session?.account.chain}</span>
			</div>
		</>
	);
}

function AccountPasskeyMethod({
	actions,
	hasEmail,
	onStart,
	onAuthenticated,
}: {
	actions: AccountActions;
	hasEmail: boolean;
	onStart?: () => void;
	onAuthenticated?: ((session: VegakeyAccountSession) => void) | undefined;
}) {
	const pending = useRef<AbortController | null>(null);
	useEffect(() => () => pending.current?.abort(), [onAuthenticated]);
	const disabled = actions.busy || actions.state.status === "closed";
	return (
		<VegakeyPasskeySignInButton
			hasEmail={hasEmail}
			disabled={disabled}
			pending={actions.busy}
			onClick={() => {
				if (pending.current) return;
				onStart?.();
				const controller = new AbortController();
				pending.current = controller;
				void actions
					.signIn()
					.then((session) => {
						if (!controller.signal.aborted && session) onAuthenticated?.(session);
					})
					.finally(() => {
						if (pending.current === controller) pending.current = null;
					});
			}}
		/>
	);
}

const cookieOnlyState: VegakeyAccountState = { status: "signed-out", session: null };
async function rejectCookieOnlyProviderOperation(): Promise<never> {
	throw new Error("This surface has no account provider.");
}
const cookieOnlyClient: VegakeyAccountClient = {
	getState: () => cookieOnlyState,
	resetError: () => {},
	restore: async () => null,
	subscribe: () => () => {},
	close: () => {},
	createAccount: rejectCookieOnlyProviderOperation,
	signIn: rejectCookieOnlyProviderOperation,
	signOut: rejectCookieOnlyProviderOperation,
	grantAgentAccess: rejectCookieOnlyProviderOperation,
	listAgentGrants: rejectCookieOnlyProviderOperation,
	revokeAgentAccess: rejectCookieOnlyProviderOperation,
};

/** Shared provider or cookie-backed authentication content. */
export function VegakeyAccountSurface(props: VegakeyAccountSurfaceProps) {
	const permissionRows = resolveAccountPermissions(props.requestedPermissions, props.grantDetails);
	const {
		client = cookieOnlyClient,
		demonstrator = false,
		mode = "sign-in",
		onPasskeyDemo,
	} = props;
	const effectiveEmailAuth = props.emailEnabled === false ? undefined : props.emailAuth;
	const passkeyAuth = props.emailAuth?.signInWithPasskey ? props.emailAuth : undefined;
	// Keep provider actions alive while replacing the sign-in UI's email lifetime.
	// Account and payment views retain their mounted controls when email availability changes.
	const actions = useAccountSurface(
		client,
		demonstrator,
		mode === "sign-in" ? onPasskeyDemo : undefined,
	);
	return (
		<AccountSurfaceContent
			key={
				mode === "sign-in"
					? `${reviewOwnerId(client)}:${actions.state.status === "closed"}:${reviewOwnerId(effectiveEmailAuth)}:${reviewOwnerId(passkeyAuth)}:${reviewOwnerId((effectiveEmailAuth ?? passkeyAuth)?.getSession)}:${reviewOwnerId(passkeyAuth?.signInWithPasskey)}:${reviewOwnerId(passkeyAuth?.signInWithPhone)}:${reviewOwnerId(passkeyAuth?.createAccountWithPasskey)}:${reviewOwnerId(passkeyAuth?.tryImmediateSignIn)}:${reviewOwnerId(passkeyAuth?.hasRememberedPasskey)}`
					: 0
			}
			{...props}
			client={client}
			permissionRows={permissionRows}
			providerEnabled={props.client !== undefined}
			emailAuth={effectiveEmailAuth}
			passkeyAuth={passkeyAuth}
			actions={actions}
		/>
	);
}

function AccountSurfaceContent({
	client,
	mode = "sign-in",
	appearance = "light",
	network: requestedNetwork,
	buttonStyle,
	emailAuth,
	requestingOrigin,
	security,
	requestingAppName,
	grantDetails,
	permissionRows,
	signInRequestKind = "sign-in",
	signInExpiresAt,
	signInReviewNotice,
	demonstrator = false,
	devnetWallet: requestedDevnetWallet,
	localnetWallet: requestedLocalnetWallet,
	testnetWallet: requestedTestnetWallet,
	receiveAddress,
	sendRecipient,
	testnetWalletError,
	localnetWalletError,
	devnetWalletError,
	demoWalletLoading = false,
	demonstratorPage,
	paymentRequest,
	onApprovePayment,
	onDeposit,
	onVerifyPasskey,
	passkeyDeviceName,
	onApproveSignIn,
	onAuthenticated,
	onApproveDemoSignIn,
	loading = false,
	agentAccess,
	agentConnection,
	onClose,
	onDeny,
	titleId,
	descriptionId,
	actions,
	passkeyAuth,
	providerEnabled,
}: Omit<VegakeyAccountSurfaceProps, "client"> & {
	client: VegakeyAccountClient;
	providerEnabled: boolean;
	permissionRows: readonly AccountPermissionDisplayRow[];
	actions: AccountActions;
	passkeyAuth?: EmailAuthAdapter | undefined;
}) {
	const requiresGrantReview = signInRequestKind === "grant" || Boolean(grantDetails?.length);
	const [defaultSignInExpiresAt] = useState(() => Date.now() + 7 * 24 * 60 * 60 * 1000);
	const requestedSignInExpiresAt =
		signInExpiresAt === undefined ? defaultSignInExpiresAt : signInExpiresAt;
	const [emailPending, setEmailPending] = useState(false);
	const [emailSubmitting, setEmailSubmitting] = useState(false);
	const onEmailPendingChange = useCallback((pending: boolean, feedback?: "inline" | "surface") => {
		setEmailSubmitting(pending && feedback !== "inline");
	}, []);
	const [approvalPending, setApprovalPending] = useState<{ key: string; pending: boolean } | null>(
		null,
	);
	const [paymentPending, setPaymentPending] = useState<{
		owner: object;
		pending: boolean;
	} | null>(null);
	const emailRequest = useRef(false);
	const effectiveEmailAuth = emailAuth;

	const identityAdapter = effectiveEmailAuth ?? passkeyAuth;
	const rounding = getVegakeyAccountRounding(buttonStyle);
	const website = requestingWebsite(requestingOrigin, security?.showSubdomains === true);
	const [emailIdentity, setEmailIdentity] = useState<{
		adapter: EmailAuthAdapter;
		user: VegakeyEmailUser;
	} | null>(null);
	const cookieSession = useCookieAccountSession(
		identityAdapter,
		mode === "sign-in" &&
			requiresGrantReview &&
			actions.state.status !== "closed" &&
			!actions.state.session &&
			(!demonstrator ||
				!!identityAdapter?.hasRememberedAccount ||
				!!identityAdapter?.hasRememberedPasskey),
	);
	const emailUser = useActiveCookieIdentity(
		(emailIdentity?.adapter === identityAdapter ? emailIdentity?.user : undefined) ??
			cookieSession.user,
	);
	const checkingSession =
		(cookieSession.checking && !emailUser) ||
		(mode === "sign-in" && actions.state.isRestoring === true);
	function completeCookieSignIn(adapter: EmailAuthAdapter, user: VegakeyEmailUser) {
		if (!isActiveVegakeyEmailUser(user)) return;
		rememberAccount();
		setEmailIdentity({ adapter, user });
		actions.clearMessage();
		if (mode === "sign-in" && !requiresGrantReview)
			completion.complete(
				onAuthenticated
					? () => {
							if (isActiveVegakeyEmailUser(user)) onAuthenticated(user);
						}
					: undefined,
			);
	}
	const cookiePasskey = useCookiePasskeySignIn(
		passkeyAuth,
		completeCookieSignIn,
		mode === "sign-in" && actions.state.status !== "closed" && !actions.state.isRestoring,
		cookieSession.claim,
	);
	const emailFormAdapter = useMemo<EmailAuthAdapter | undefined>(
		() =>
			emailAuth
				? {
						...emailAuth,
						verify: (input) => emailAuth.verify(input),
						password: (input) => emailAuth.password(input),
						getSession: () => emailAuth.getSession(),
						...(emailAuth.hasPasskey
							? {
									hasPasskey: (input: Parameters<NonNullable<EmailAuthAdapter["hasPasskey"]>>[0]) =>
										emailAuth.hasPasskey!(input),
								}
							: {}),
						...(emailAuth.createPasskey
							? {
									createPasskey: (input: {
										signal: AbortSignal;
										expectedIdentity?: VegakeyEmailUser;
									}) => emailAuth.createPasskey!(input),
								}
							: {}),
						async start(input) {
							cookieSession.claim();
							cookiePasskey.clearError();
							emailRequest.current = true;
							setEmailPending(true);
							try {
								return await emailAuth.start(input);
							} finally {
								emailRequest.current = false;
								setEmailPending(false);
							}
						},
					}
				: undefined,
		[emailAuth, cookiePasskey.clearError, cookieSession.claim],
	);
	const [emailView, setEmailView] = useState<{
		adapter: EmailAuthAdapter;
		step: EmailSignInStep;
		email: string;
	} | null>(null);
	const emailStep = emailView?.adapter === effectiveEmailAuth ? emailView : null;
	const emailInProgress =
		mode === "sign-in" &&
		!!emailStep &&
		emailStep.step !== "identifier" &&
		emailStep.step !== "complete" &&
		!emailUser;
	const emailHeading =
		emailStep?.step === "verification"
			? "Check your email"
			: emailStep?.step === "wallet-setup"
				? "Setting up your wallet"
				: emailStep?.step === "create-passkey"
					? "Create a passkey"
					: emailStep?.step === "create-password"
						? "Create a password"
						: "Enter your password";

	const layoutRef = useRef<HTMLElement>(null);
	const compactLayout = useAccountLayoutSize(layoutRef);
	const { state, message } = actions;
	const busy = actions.busy || cookiePasskey.busy;
	const closed = state.status === "closed";
	const hasSession = state.status === "signed-in" && !demonstrator;
	const devnetWallet =
		demonstrator && !state.session && requestedNetwork === "devnet"
			? requestedDevnetWallet
			: undefined;
	const localnetWallet =
		demonstrator && !state.session && requestedNetwork === "localnet"
			? requestedLocalnetWallet
			: undefined;
	const testnetWallet =
		demonstrator && !state.session && requestedNetwork === "testnet"
			? requestedTestnetWallet
			: undefined;
	const demoWallet = localnetWallet ?? testnetWallet ?? devnetWallet;
	const depositAddress = hasSession
		? state.session!.account.address
		: (demoWallet?.address ?? receiveAddress);
	const demoWalletError =
		demonstrator && !state.session
			? requestedNetwork === "devnet"
				? devnetWalletError
				: requestedNetwork === "localnet"
					? localnetWalletError
					: requestedNetwork === "testnet"
						? testnetWalletError
						: undefined
			: undefined;
	const demoWalletUnavailable = !demoWallet && Boolean(demoWalletError);
	const demoWalletInitializing =
		demoWalletLoading &&
		demonstrator &&
		!state.session &&
		!closed &&
		mode === "account" &&
		!demoWallet &&
		((requestedNetwork === "devnet" && !devnetWalletError) ||
			(requestedNetwork === "localnet" && !localnetWalletError) ||
			(requestedNetwork === "testnet" && !testnetWalletError));
	const demoPage = demonstrator ? demonstratorPage : undefined;
	const demoReview = demoPage === "sign-in-review" || demoPage === "email-review";
	const [demoDepositDismissed, setDemoDepositDismissed] = useState(false);
	const [depositSession, setDepositSession] = useState<{
		client: VegakeyAccountClient;
		sessionId: string | undefined;
		demonstrator: boolean;
	} | null>(null);
	const showDeposit =
		(mode === "account" || mode === "payment-request") &&
		!closed &&
		((!demoDepositDismissed && (demoPage === "deposit" || demoPage === "receive")) ||
			(depositSession?.client === client &&
				depositSession.sessionId === state.session?.id &&
				depositSession.demonstrator === demonstrator));
	const restoreDepositFocus = useRef(false);
	const paymentDepositButtonRef = useCallback((button: HTMLButtonElement | null) => {
		if (button && restoreDepositFocus.current) {
			restoreDepositFocus.current = false;
			button.focus();
		}
	}, []);
	const depositButtonRef = useCallback((node: HTMLDivElement | null) => {
		if (node && restoreDepositFocus.current) {
			restoreDepositFocus.current = false;
			node.querySelector("button")?.focus();
		}
	}, []);
	const validExpiry =
		agentAccess !== undefined &&
		Number.isSafeInteger(agentAccess.expiresAt) &&
		agentAccess.expiresAt > Date.now() &&
		agentAccess.expiresAt <= 8_640_000_000_000_000;
	const expiryLabel = validExpiry
		? expiryFormatter.format(agentAccess!.expiresAt)
		: "Invalid expiry";
	const agentName = agentAccess?.agentId ?? (demonstrator ? "Research agent" : "This app");
	const scopes = agentAccess?.scopes ?? [];
	const appName =
		requestingAppName?.trim() ||
		website?.host ||
		(mode === "agent-access" ? agentName : "This app");
	const showSignInReview =
		mode === "sign-in" &&
		requiresGrantReview &&
		!closed &&
		!!(
			emailUser ||
			hasSession ||
			demoReview ||
			(demonstrator && actions.demoPasskeyState !== null)
		);
	const showAccountManagement = mode === "account" && !showDeposit;
	const showSignInRequest =
		mode === "sign-in" &&
		!checkingSession &&
		permissionRows.length > 0 &&
		!showSignInReview &&
		!emailUser &&
		!emailInProgress;
	const pageRef = useAccountPageTransition(
		`${mode}:${checkingSession ? "checking" : showDeposit ? "deposit" : showSignInReview ? "review" : emailInProgress ? emailStep?.step : emailUser ? "signed-in" : "initial"}`,
	);
	const heading = emailInProgress
		? emailHeading
		: showSignInReview
			? "Authorize this app"
			: mode === "sign-in" && emailUser
				? "You’re signed in"
				: showSignInRequest
					? `Sign in to ${appName}`
					: mode === "agent-access"
						? agentConnection
							? "Connect an agent"
							: `${appName} requests access`
						: headings[mode];
	const chain = state.session?.account.chain;
	const network = chain?.slice("solana:".length) ?? requestedNetwork;
	const networkLabel =
		network === "mainnet"
			? "Solana Mainnet"
			: network === "testnet"
				? "Solana Testnet"
				: network === "devnet"
					? "Solana Devnet"
					: network === "localnet"
						? "Solana Localnet"
						: "Solana · Network unavailable";
	const description = emailInProgress ? (
		emailStep?.step === "verification" ? (
			<>
				Enter the six-digit code sent to
				<br />
				<strong {...stylex.props(emailStyles.email)}>{emailStep.email}</strong>
			</>
		) : emailStep?.step === "wallet-setup" ? (
			"Your wallet is being set up automatically."
		) : emailStep?.step === "create-passkey" ? (
			<>
				Use your device to sign in as{" "}
				<strong {...stylex.props(emailStyles.email)}>{emailStep.email}</strong> next time.
			</>
		) : emailStep?.step === "create-password" ? (
			"Create a password to finish setting up your email account."
		) : (
			`Enter your password for ${emailStep?.email}.`
		)
	) : showSignInReview ? (
		`Approve to let ${appName} use the access listed below.`
	) : mode === "payment-request" ? (
		`${website?.host ?? appName} is requesting a payment.`
	) : mode === "sign-in" ? (
		emailUser ? (
			"Your account is ready."
		) : showSignInRequest ? (
			"Review the requested access before signing in."
		) : effectiveEmailAuth ? (
			"Use your email or a passkey to continue."
		) : (
			"Continue with your passkey."
		)
	) : mode === "agent-access" ? (
		agentConnection ? (
			"Connect your agent to your Vegakey wallet."
		) : (
			`Review access for ${agentName}.`
		)
	) : null;
	const disabled = busy || closed;
	const reviewExpiresAt = hasSession
		? state.session!.expiresAt
		: signInRequestKind === "grant"
			? requestedSignInExpiresAt
			: (emailUser?.sessionExpiresAt ?? requestedSignInExpiresAt);
	const reviewExpiry = signInExpiryLabel(reviewExpiresAt);
	const reviewIdentity =
		demoPage === "email-review"
			? { method: "email" as const, label: "alex@example.com" }
			: emailUser
				? {
						method: emailUser.email === null ? ("account" as const) : ("email" as const),
						label: emailUser.email ?? (emailUser.name || "Your passkey account"),
					}
				: { method: "passkey" as const, label: passkeyDeviceName?.trim() || "This device" };
	const reviewKey = JSON.stringify([
		reviewOwnerId(client),
		reviewOwnerId(identityAdapter),
		reviewOwnerId(onApproveSignIn),
		reviewOwnerId(onApproveDemoSignIn),
		requestingOrigin,
		appName,
		permissionRows,
		accountGrantDetailsKey(grantDetails),
		signInRequestKind,
		reviewExpiresAt,
		reviewExpiry,
		reviewIdentity,
		emailUser?.id,
		state.session?.id,
		demonstrator,
	]);
	// Execution and feedback share an owner; pending presentation updates do not replace it.
	const paymentKey = JSON.stringify([
		mode,
		reviewOwnerId(client),
		reviewOwnerId(identityAdapter),
		reviewOwnerId(onApprovePayment),
		reviewOwnerId(onClose),
		requestingOrigin,
		appName,
		paymentRequest,
		networkLabel,
		state.session?.id,
		state.session?.account,
		emailUser?.id,
		emailUser?.email,
		demonstrator,
		closed,
		loading,
		showDeposit,
	]);
	// A distinct lifetime also rejects events when a retired key later becomes current again.
	const paymentOwner = useMemo(() => ({}), [paymentKey]);
	const activePaymentOwner = useRef<object | null>(null);
	useLayoutEffect(() => {
		activePaymentOwner.current = paymentOwner;
		return () => {
			activePaymentOwner.current = null;
		};
	}, [paymentOwner]);
	const completion = useAccountCompletion(
		mode === "payment-request"
			? paymentKey
			: JSON.stringify([
					reviewOwnerId(client),
					reviewOwnerId(identityAdapter),
					reviewOwnerId(onApproveSignIn),
					reviewOwnerId(onApproveDemoSignIn),
					reviewOwnerId(onAuthenticated),
					reviewOwnerId(onClose),
					mode,
					requestingOrigin,
					appName,
					permissionRows,
					accountGrantDetailsKey(grantDetails),
					signInRequestKind,
					signInExpiresAt,
					requiresGrantReview ? reviewKey : state.status === "closed",
				]),
	);
	const resetCompletion = completion.reset;
	useEffect(() => {
		if (emailIdentity?.adapter === identityAdapter && !emailUser) resetCompletion();
	}, [emailIdentity, identityAdapter, emailUser, resetCompletion]);
	const completeProviderSignIn = useCallback(
		(session: VegakeyAccountSession) => {
			if (requiresGrantReview) return;
			const isCurrent = () => {
				const current = client.getState();
				return (
					current.status === "signed-in" &&
					current.session === session &&
					current.session.expiresAt > Date.now()
				);
			};
			if (!isCurrent()) return;
			completion.complete(
				onClose
					? () => {
							if (isCurrent()) onClose();
						}
					: undefined,
			);
		},
		[client, requiresGrantReview, onClose, completion.complete],
	);
	const onApprovalPendingChange = useCallback(
		(pending: boolean) => {
			setApprovalPending({ key: reviewKey, pending });
		},
		[reviewKey],
	);
	const onPaymentPendingChange = useCallback(
		(pending: boolean) => {
			if (activePaymentOwner.current === paymentOwner)
				setPaymentPending({ owner: paymentOwner, pending });
		},
		[paymentOwner],
	);
	const onPaymentComplete = useCallback(() => {
		if (activePaymentOwner.current === paymentOwner) completion.complete(onClose);
	}, [paymentOwner, completion.complete, onClose]);
	const completionPhase =
		mode === "sign-in"
			? (completion.phase ??
				(checkingSession ||
				loading ||
				cookiePasskey.busy ||
				emailSubmitting ||
				(approvalPending?.key === reviewKey && approvalPending.pending)
					? "loading"
					: null))
			: mode === "payment-request"
				? (completion.phase ??
					(paymentPending?.owner === paymentOwner && paymentPending.pending ? "loading" : null))
				: null;
	async function approveSignIn(signal: AbortSignal) {
		if (!onApproveSignIn) throw new Error("This app has not configured request approval.");
		if (emailUser && identityAdapter) {
			const confirmed = await identityAdapter.getSession();
			if (!isActiveVegakeyEmailUser(confirmed) || !sameVegakeyAccount(confirmed, emailUser)) {
				throw new Error("Your account session changed. Close this request and sign in again.");
			}
			if (signal.aborted) return;
			await onApproveSignIn(
				{ method: confirmed.email === null ? "account" : "email", user: confirmed },
				signal,
			);
		} else {
			const current = client.getState();
			if (
				current.status !== "signed-in" ||
				!current.session ||
				current.session.id !== state.session?.id ||
				current.session.expiresAt <= Date.now()
			) {
				throw new Error(
					"Your passkey session changed or expired. Close this request and sign in again.",
				);
			}
			if (signal.aborted) return;
			await onApproveSignIn({ method: "passkey", session: current.session }, signal);
		}
	}
	const passkeyMethods =
		!emailUser &&
		!emailInProgress &&
		(cookiePasskey.walletSetup ? (
			<AccountButton
				xstyle={[s.action, s.primary]}
				disabled={disabled || loading || emailPending}
				onClick={() => {
					if (!emailRequest.current) void cookiePasskey.retryWalletSetup();
				}}
				fullWidth
			>
				{cookiePasskey.busy ? "Setting up your wallet…" : "Try again"}
			</AccountButton>
		) : passkeyAuth ? (
			<VegakeyPasskeySignInButton
				hasEmail={!!effectiveEmailAuth}
				disabled={disabled || loading || emailPending}
				pending={cookiePasskey.busy}
				onClick={() => {
					if (!emailRequest.current) void cookiePasskey.signIn();
				}}
				onPhoneSignIn={
					passkeyAuth.signInWithPhone
						? () => {
								if (!emailRequest.current) void cookiePasskey.signIn(true);
							}
						: undefined
				}
			/>
		) : providerEnabled ? (
			<AccountPasskeyMethod
				actions={actions}
				hasEmail={!!effectiveEmailAuth}
				onStart={cookieSession.claim}
				onAuthenticated={completeProviderSignIn}
			/>
		) : (
			<>
				<VegakeyPasskeySignInButton hasEmail={!!effectiveEmailAuth} disabled onClick={() => {}} />
				<p {...stylex.props(s.description)}>
					{effectiveEmailAuth
						? "Passkey sign-in isn’t available yet. Continue with email."
						: "Passkey sign-in isn’t available yet."}
				</p>
			</>
		));
	return (
		<VegakeyThemeProvider theme={appearance}>
			<AccountRoundingContext.Provider value={rounding}>
				<AccountCompactLayoutContext.Provider value={compactLayout}>
					<section
						ref={layoutRef}
						data-vegakey-design-system=""
						data-vegakey-theme={appearance}
						data-vegakey-account-surface=""
						data-vegakey-completion-phase={completionPhase ?? undefined}
						data-vegakey-account-management={showAccountManagement ? "" : undefined}
						data-appearance={appearance}
						{...stylex.props(
							s.root,
							mode === "sign-in" && s.signIn,
							appearance === "dark" && accountDarkTheme,
						)}
						style={{
							...rounding.style,
							borderBottomLeftRadius: `var(--vegakey-account-shell-bottom-radius, ${rounding.shellRadius}px)`,
							borderBottomRightRadius: `var(--vegakey-account-shell-bottom-radius, ${rounding.shellRadius}px)`,
						}}
					>
						<div
							{...stylex.props(s.presentation, completionPhase !== null && s.presentationHidden)}
							inert={completionPhase !== null}
							aria-hidden={completionPhase !== null || undefined}
						>
							<div {...stylex.props(s.scrollContent)} data-vegakey-account-content="">
								<style>{`[data-vegakey-account-surface]{${VEGAKEY_TOKEN_DECLARATIONS}}${VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES}${VEGAKEY_WIDGET_STYLEX_STYLES}[data-vegakey-account-management] [skullet-pane]{display:flex;flex-direction:column;flex:1 0 auto}`}</style>
								{!showDeposit && <AccountSurfaceHeader onClose={onClose} website={website} />}
								<div
									ref={pageRef}
									data-vegakey-account-page=""
									{...stylex.props(
										s.body,
										(showSignInReview || mode === "agent-access") && s.reviewBody,
										(showAccountManagement || showDeposit || mode === "payment-request") &&
											s.fillContent,
									)}
								>
									{!checkingSession && !showDeposit && !(showAccountManagement && demoWallet) && (
										<div
											{...stylex.props(
												s.intro,
												mode === "sign-in" && s.signInIntro,
												showSignInRequest && s.signInRequestIntro,
												mode === "payment-request" && s.paymentIntro,
											)}
										>
											<h2 id={titleId} tabIndex={-1} {...stylex.props(s.heading)}>
												{showSignInRequest && compactLayout ? "Sign in" : heading}
											</h2>
											{description && (
												<p
													id={descriptionId}
													{...stylex.props(
														s.description,
														(showSignInRequest || showSignInReview) && s.compactDescription,
													)}
												>
													{description}
												</p>
											)}
										</div>
									)}
									{showSignInRequest && (
										<AccountRequestSummary
											signIn
											items={permissionRows}
											expiresHeading="Sign-in expires"
											expiresLabel={signInRequestKind === "grant" ? undefined : reviewExpiry}
										/>
									)}
									{checkingSession ? (
										<p role="status" aria-live="polite" {...stylex.props(s.description)}>
											Checking your account…
										</p>
									) : showDeposit ? (
										<AccountDeposit
											key={`${state.session?.account.address ?? "preview"}:${demoPage ?? "deposit"}`}
											onClose={onClose}
											website={website}
											initialStep={demoPage === "receive" ? "receive" : "deposit"}
											address={depositAddress}
											walletUnavailable={demoWalletUnavailable}
											networkLabel={networkLabel}
											titleId={titleId}
											descriptionId={descriptionId}
											onDone={() => {
												if (receiveAddress && !hasSession && !demoWallet) {
													onClose?.();
													return;
												}
												restoreDepositFocus.current = true;
												setDepositSession(null);
												setDemoDepositDismissed(true);
											}}
										/>
									) : mode === "payment-request" ? (
										paymentRequest ? (
											<AccountPaymentRequest
												key={paymentKey}
												request={{ ...paymentRequest, networkLabel }}
												demonstrator={demonstrator}
												disabled={closed || loading}
												onApprove={onApprovePayment}
												onPendingChange={onPaymentPendingChange}
												onComplete={onPaymentComplete}
												onReject={onDeny}
												onDepositButton={paymentDepositButtonRef}
												onDeposit={
													closed || loading
														? undefined
														: (onDeposit ??
															(paymentRequest.currency === "SOL"
																? () =>
																		setDepositSession({
																			client,
																			sessionId: state.session?.id,
																			demonstrator,
																		})
																: undefined))
												}
											/>
										) : (
											<p role="alert" {...stylex.props(s.description)}>
												No payment request supplied. Ask the requesting app to try again.
											</p>
										)
									) : showSignInReview ? (
										<AccountSignInApproval
											key={reviewKey}
											items={permissionRows}
											expiresLabel={reviewExpiry}
											signInRequestKind={signInRequestKind}
											notice={signInReviewNotice}
											identity={reviewIdentity}
											demonstrator={demonstrator && (demoReview || !onApproveSignIn || !emailUser)}
											disabled={disabled || loading}
											approve={approveSignIn}
											approveDemo={onApproveDemoSignIn}
											onComplete={onClose ? () => completion.complete(onClose) : undefined}
											onPendingChange={onApprovalPendingChange}
											onDeny={() => onDeny?.()}
										/>
									) : mode === "agent-access" && agentConnection ? (
										<AccountAgentConnect key={agentConnection.accountUrl} {...agentConnection} />
									) : mode === "agent-access" ? (
										<AccountAgentAccess
											accountLabel={
												hasSession
													? state.session!.account.address
													: demonstrator
														? "Sample Vegakey account"
														: "Sign in with your passkey"
											}
											items={scopes.map((scope) => ({
												...(scopeDetails[scope] ?? { title: scope }),
												scope,
											}))}
											expiresLabel={agentAccess ? expiryLabel : undefined}
											busy={busy || loading}
											disabled={disabled || loading}
											approvalDisabled={
												disabled ||
												loading ||
												(!demonstrator &&
													hasSession &&
													(!agentAccess || !validExpiry || scopes.length === 0))
											}
											approvalLabel={
												busy
													? "Requesting access…"
													: demonstrator
														? "Preview approval"
														: hasSession
															? "Approve"
															: "Continue with passkey"
											}
											onDeny={() => {
												actions.deny();
												onDeny?.();
											}}
											onApprove={() =>
												void (demonstrator || hasSession
													? actions.grantAccess(agentAccess)
													: actions.signIn())
											}
										/>
									) : (
										<div {...stylex.props(s.loginSection, showAccountManagement && s.fillContent)}>
											{showSignInRequest && (
												<div>
													<h3 {...stylex.props(s.panelHeader, s.roomyOnly, s.sectionHeading)}>
														Log in
													</h3>
												</div>
											)}
											<AccountContent
												signIn={mode === "sign-in"}
												loading={loading}
												fill={showAccountManagement}
											>
												<div
													{...stylex.props(
														s.content,
														mode === "sign-in" && s.signInMethods,
														showAccountManagement && s.fillContent,
													)}
												>
													{mode === "sign-in" ? (
														<>
															{emailUser ? (
																<p role="status" {...stylex.props(s.description)}>
																	Signed in as{" "}
																	{emailUser.email ?? (emailUser.name || "your passkey account")}.
																</p>
															) : (
																effectiveEmailAuth &&
																!cookiePasskey.walletSetup && (
																	<VegakeyEmailSignIn
																		adapter={emailFormAdapter!}
																		onPendingChange={onEmailPendingChange}
																		showStepHeading={false}
																		onStepChange={(step, email) =>
																			setEmailView({ adapter: effectiveEmailAuth, step, email })
																		}
																		disabled={disabled || loading}
																		onAuthenticated={(user) => {
																			completeCookieSignIn(effectiveEmailAuth, user);
																		}}
																	/>
																)
															)}
															{passkeyMethods}
														</>
													) : (
														<AccountManagement
															key={`${reviewOwnerId(client)}:${state.session?.id ?? "no-session"}`}
															actions={actions}
															demoWalletLoading={demoWalletInitializing}
															demoWalletUnavailable={demoWalletUnavailable}
															demonstrator={demonstrator}
															depositButtonRef={depositButtonRef}
															devnetWallet={devnetWallet}
															localnetWallet={localnetWallet}
															testnetWallet={testnetWallet}
															sendRecipient={sendRecipient}
															onVerifyPasskey={onVerifyPasskey}
															onTransferConfirmed={onClose}
															titleId={titleId}
															onDeposit={() =>
																setDepositSession({
																	client,
																	sessionId: state.session?.id,
																	demonstrator,
																})
															}
														/>
													)}
												</div>
											</AccountContent>
										</div>
									)}
								</div>
								{demoWalletError && (!showDeposit || !depositAddress) && (
									<p role="alert" {...stylex.props(s.status)}>
										{demoWalletError}
									</p>
								)}
								{closed && (
									<p role="status" {...stylex.props(s.status)}>
										This account client is closed. Reload your app to reconnect.
									</p>
								)}
								{message && !showSignInReview && (
									<p role="status" {...stylex.props(s.status)}>
										{message}
									</p>
								)}
								{cookiePasskey.error && !showSignInReview && (
									<p role="alert" {...stylex.props(s.status, s.signInStatus)}>
										{cookiePasskey.error}
									</p>
								)}
							</div>
							<AccountSignInFooter />
							<AccountNetworkBanner label={networkLabel} />
						</div>
						{completionPhase && (
							<AccountCompletion
								phase={completionPhase}
								loadingLabel={
									mode === "payment-request"
										? "Sending payment…"
										: checkingSession
											? "Checking your account…"
											: approvalPending?.pending
												? "Approving…"
												: emailStep?.step === "wallet-setup" || cookiePasskey.walletSetup
													? "Setting up your wallet…"
													: "Signing in…"
								}
								onClose={onClose}
							/>
						)}
					</section>
				</AccountCompactLayoutContext.Provider>
			</AccountRoundingContext.Provider>
		</VegakeyThemeProvider>
	);
}

export function VegakeyAccountButton(props: VegakeyAccountLauncherProps) {
	const appearance =
		props.appearance ??
		({
			radius: "md",
			size: "md",
			variant: "solid",
			theme: { ctaColor: VEGAKEY_LIGHT_COLORS.primary.background, ctaForegroundColor: "#ffffff" },
		} as const);
	const rounding = getVegakeyAccountRounding(appearance);
	const launcherStyle = {
		...rounding.style,
		borderRadius: rounding.radius,
		cornerShape: "var(--vegakey-account-control-corner-shape)",
		...props.style,
	};
	return <VegakeyAccountLauncher {...props} appearance={appearance} style={launcherStyle} />;
}
