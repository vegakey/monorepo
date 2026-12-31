import { Tooltip } from "@vegakey/react/primitives";
import { SidebarTooltip } from "./SidebarTooltip";
import * as stylex from "@stylexjs/stylex";
import {
	AgentBotIcon,
	ExternalLinkIcon,
	FingerprintIcon,
	GrantsIcon,
	KeyIcon,
	LogOutIcon,
	PlusIcon,
	SmartphoneIcon,
	UserIcon,
	WalletsIcon,
} from "@vegakey/design-system/icons";
import {
	VegakeyButton,
	VegakeySelect,
	VegakeyThemeProvider,
	VegakeySkeletonRow,
	VegakeyToaster,
	vegakeyToast,
} from "@vegakey/design-system/react";
import {
	AccountPasskeyWalletPendingError,
	VegakeyWorldMark,
	VegakeySignOutDialog,
	sameVegakeyAccount,
	isActiveVegakeyEmailUser,
	watchAccountSessionExpiry,
	type VegakeyEmailUser,
	type ImmediatePasskeySignInResult,
} from "@vegakey/widget";
import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { accountService, type AccountService } from "./account-service";
import { PortalSignIn } from "./PortalSignIn";
import { AgentsPage } from "./AgentsPage";
import { AccountGrants } from "./AccountGrants";
import { clearProgramGrantsSnapshots } from "./program-grants-cache";
import { clearAgentListSnapshots } from "./agent-list-cache";
import { clearAccountWalletSnapshots } from "./account-wallet-cache";
import { AccountWallet } from "./AccountWallet";
import { ProfileSettings, PasswordSettings, EmailSettings } from "./AccountSettings";
import { portalStyles as s } from "./account-portal.stylex";
import { passkeyStyles as p } from "./account-passkeys.stylex";
import { useSidebarResize } from "./use-sidebar-resize";
import { accountNetwork, accountNetworkHref, changeAccountNetwork } from "./account-network";

export interface PortalPasskey {
	readonly id: string;
	readonly name: string;
	readonly createdAt: number;
	readonly lastUsedAt?: number | null;
	/** Display hint from the authenticator AAGUID, not a device hostname. */
	readonly authenticatorName?: string | null;
	readonly aaguid?: string | null;
	readonly deviceType?: "singleDevice" | "multiDevice" | null;
	readonly backedUp?: boolean | null;
	readonly transports?: readonly string[];
	/** Server-confirmed role and session capabilities. */
	readonly isMain?: boolean;
	readonly isCurrent?: boolean;
	readonly canManage?: boolean;
	readonly lastVerifiedAt?: number | null;
	/** Only true when the service can safely remove this credential. */
	readonly removable?: boolean;
}

/** Sign-in establishes the account cookie. The service verifies credential roles
 * and management capabilities. Verification targets one enrolled credential and
 * preserves the cookie identity. Removal requires fresh approval from the main
 * key or confirmed revocation through the linked program integration. */
export interface PortalPasskeyService {
	signIn(input?: { signal?: AbortSignal }): Promise<VegakeyEmailUser | void>;
	tryImmediateSignIn?(input?: { signal?: AbortSignal }): Promise<ImmediatePasskeySignInResult>;
	createAccount?(input?: { signal?: AbortSignal }): Promise<VegakeyEmailUser | void>;
	signInWithPhone?(input?: { signal?: AbortSignal }): Promise<VegakeyEmailUser | void>;
	list(input?: {
		signal?: AbortSignal;
		expectedEmail?: string;
		expectedIdentity?: VegakeyEmailUser;
	}): Promise<readonly PortalPasskey[]>;
	create(input?: {
		authenticator?: "hybrid";
		signal?: AbortSignal;
		expectedEmail?: string;
		expectedIdentity?: VegakeyEmailUser;
	}): Promise<void>;
	verify?(
		id: string,
		input?: { signal?: AbortSignal; expectedEmail?: string; expectedIdentity?: VegakeyEmailUser },
	): Promise<void>;
	remove(
		id: string,
		input?: { signal?: AbortSignal; expectedEmail?: string; expectedIdentity?: VegakeyEmailUser },
	): Promise<void>;
}

export interface AccountPortalProps {
	service?: AccountService;
	passkeys?: PortalPasskeyService;
	/** Enable email sign-in. Defaults to true. */
	emailEnabled?: boolean;
}

type SessionState =
	| { status: "loading" }
	| { status: "ready"; user: VegakeyEmailUser | null }
	| { status: "error"; message: string };
type Section = "account" | "passkeys" | "grants" | "agents";
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const message = (cause: unknown) =>
	cause instanceof Error ? cause.message : "The request failed. Try again.";

function currentSection(): Section {
	if (window.location.pathname === "/agents") return "agents";
	return window.location.pathname === "/grants"
		? "grants"
		: window.location.pathname === "/wallets" || window.location.pathname === "/passkeys"
			? "passkeys"
			: "account";
}

function currentDeviceCode(): string {
	if (currentSection() !== "agents") return "";
	const code = new URLSearchParams(window.location.hash.slice(1)).get("device") ?? "";
	return code.length <= 16 ? code : "invalid";
}

function usePortalHistory(
	setSection: (section: Section) => void,
	setAgentRequest: (request: string) => void,
	setAgentDeviceCode: (code: string) => void,
	setPasskeysVisited: (visited: boolean) => void,
) {
	useEffect(() => {
		const changed = () => {
			const next = currentSection();
			if (next !== "agents") {
				setAgentRequest("");
				setAgentDeviceCode("");
			} else {
				setAgentDeviceCode(currentDeviceCode());
			}
			setSection(next);
			if (next === "passkeys") setPasskeysVisited(true);
		};
		window.addEventListener("popstate", changed);
		window.addEventListener("hashchange", changed);
		return () => {
			window.removeEventListener("popstate", changed);
			window.removeEventListener("hashchange", changed);
		};
	}, [setSection, setAgentRequest, setAgentDeviceCode, setPasskeysVisited]);
}

function clearAccountCaches() {
	clearProgramGrantsSnapshots();
	clearAgentListSnapshots();
	clearAccountWalletSnapshots();
}

export function AccountPortal({
	service = accountService,
	passkeys,
	emailEnabled = true,
}: AccountPortalProps) {
	const [session, setSession] = useState<SessionState>({ status: "loading" });
	const [section, setSection] = useState(currentSection);
	const [agentDeviceCode, setAgentDeviceCode] = useState(currentDeviceCode);
	const [agentRequest, setAgentRequest] = useState(() => {
		if (currentSection() !== "agents") return "";
		const request = new URLSearchParams(window.location.hash.slice(1)).get("request") ?? "";
		return request.length <= 4096 ? request : "";
	});
	useEffect(() => {
		if (new URLSearchParams(window.location.hash.slice(1)).has("request"))
			window.history.replaceState(null, "", window.location.pathname + window.location.search);
	}, []);
	const [passkeysVisited, setPasskeysVisited] = useState(() => currentSection() === "passkeys");
	const [attempt, setAttempt] = useState(0);
	const [signOutOwner, setSignOutOwner] = useState<VegakeyEmailUser | null>(null);
	const [signOutOpen, setSignOutOpen] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const sessionRef = useRef(session);
	const sessionEpoch = useRef(0);
	const publishSession = useCallback((next: SessionState) => {
		sessionRef.current = next;
		setSession(next);
	}, []);
	const expireIdentity = useCallback(
		(expected: VegakeyEmailUser) => {
			const current = sessionRef.current;
			if (current.status !== "ready" || current.user !== expected) return;
			sessionEpoch.current++;
			clearAccountCaches();
			setSignOutOpen(false);
			publishSession({ status: "ready", user: null });
		},
		[publishSession],
	);
	const knownUser = session.status === "ready" ? session.user : null;
	const user = knownUser && isActiveVegakeyEmailUser(knownUser) ? knownUser : null;
	const pending = Boolean(user && signOutOwner === user);
	const embedded = window.self !== window.top;
	const sidebarResize = useSidebarResize();
	const cancelResize = sidebarResize.cancelDrag;
	useEffect(() => {
		if (!user || embedded) cancelResize();
	}, [user, embedded, cancelResize]);

	useEffect(() => {
		if (embedded) return;
		let active = true;
		let readRevision = 0;
		sessionEpoch.current++;
		async function refresh(initial = false) {
			const epoch = sessionEpoch.current;
			const read = ++readRevision;
			const current = () => active && epoch === sessionEpoch.current && read === readRevision;
			try {
				const value = await service.getSession();
				if (!current()) return;
				const next = value && isActiveVegakeyEmailUser(value) ? value : null;
				if (!next) clearAccountCaches();
				publishSession({ status: "ready", user: next });
			} catch (cause) {
				if (current() && initial) publishSession({ status: "error", message: message(cause) });
			}
		}
		void refresh(true);
		const wake = () => {
			const current = sessionRef.current;
			if (current.status === "ready" && current.user && !isActiveVegakeyEmailUser(current.user)) {
				expireIdentity(current.user);
			}
			void refresh();
		};
		const visible = () => {
			if (document.visibilityState === "visible") wake();
		};
		window.addEventListener("focus", wake);
		window.addEventListener("pageshow", wake);
		document.addEventListener("visibilitychange", visible);
		return () => {
			active = false;
			window.removeEventListener("focus", wake);
			window.removeEventListener("pageshow", wake);
			document.removeEventListener("visibilitychange", visible);
		};
	}, [service, attempt, embedded, publishSession, expireIdentity]);

	useEffect(() => {
		if (!knownUser || embedded) return;
		return watchAccountSessionExpiry(knownUser, () => expireIdentity(knownUser));
	}, [knownUser, embedded, expireIdentity]);

	usePortalHistory(setSection, setAgentRequest, setAgentDeviceCode, setPasskeysVisited);

	function navigate(next: Section) {
		if (next !== "agents") {
			setAgentRequest("");
			setAgentDeviceCode("");
		}
		window.history.pushState(
			null,
			"",
			accountNetworkHref(next === "account" ? "/" : next === "passkeys" ? "/wallets" : `/${next}`),
		);
		setSection(next);
		if (next === "passkeys") setPasskeysVisited(true);
		requestAnimationFrame(() => heading.current?.focus());
	}

	function updateCurrentUser(value: VegakeyEmailUser) {
		const current = sessionRef.current;
		if (
			current.status !== "ready" ||
			current.user !== user ||
			!current.user ||
			!isActiveVegakeyEmailUser(current.user) ||
			!isActiveVegakeyEmailUser(value) ||
			!sameVegakeyAccount(current.user, value)
		)
			return;
		sessionEpoch.current++;
		const next = { status: "ready" as const, user: value };
		publishSession(next);
	}

	async function signOut() {
		if (pending) return;
		sidebarResize.cancelDrag();
		setSignOutOwner(user);
		const epoch = ++sessionEpoch.current;
		try {
			await service.signOut();
			if (epoch !== sessionEpoch.current) return;
			clearAccountCaches();
			setAgentRequest("");
			setSignOutOpen(false);
			publishSession({ status: "ready", user: null });
		} finally {
			setSignOutOwner((owner) => (owner === user ? null : owner));
		}
	}

	const playgroundUrl = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)
		? "http://localhost:5173/"
		: "https://playground.vegakey.org/";

	return (
		<VegakeyThemeProvider theme="dark">
			<div data-vegakey-design-system="" data-vegakey-theme="dark" {...stylex.props(s.page)}>
				<VegakeyToaster theme="dark" position="bottom-center" />
				{user && !embedded && (
					<VegakeySignOutDialog
						open={signOutOpen}
						onOpenChange={setSignOutOpen}
						onSignOut={signOut}
						appearance="dark"
					/>
				)}
				<a href="#account-content" {...stylex.props(s.skip)}>
					Skip to content
				</a>
				<header {...stylex.props(s.header)}>
					<a
						href={accountNetworkHref("/")}
						aria-label="Vega account home"
						{...stylex.props(s.brand)}
						onClick={(event) => {
							if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
								return;
							event.preventDefault();
							navigate("account");
						}}
					>
						<VegakeyWorldMark hoverSpin aria-hidden="true" size={24} />
						<span {...stylex.props(s.brandText)}>
							<span {...stylex.props(s.wordmark)}>Vega</span>
							<span {...stylex.props(s.product)}>Account</span>
						</span>
					</a>
					<div {...stylex.props(s.headerLinks)}>
						<VegakeySelect
							id="account-network"
							aria-label="Account network"
							size="compact"
							chevronSize={14}
							xstyle={s.networkSelect}
							value={accountNetwork}
							options={[
								{ value: "devnet", label: "Devnet" },
								{ value: "localnet", label: "Localnet" },
							]}
							onValueChange={changeAccountNetwork}
						/>
						<a href="https://docs.vegakey.org/" {...stylex.props(s.link, s.docsLink)}>
							Documentation
						</a>
						<a href={playgroundUrl} {...stylex.props(s.link)}>
							Playground <ExternalLinkIcon size={16} />
						</a>
					</div>
				</header>
				<div
					ref={sidebarResize.containerRef}
					style={sidebarResize.widthVariables}
					{...stylex.props(s.frame, sidebarResize.dragging && s.resizing)}
				>
					{user && !embedded && (
						<PortalNavigation
							section={section}
							navigate={navigate}
							pending={pending}
							onSignOut={() => {
								sidebarResize.cancelDrag();
								setSignOutOpen(true);
							}}
							resizing={sidebarResize}
						/>
					)}
					<main
						id="account-content"
						tabIndex={-1}
						{...stylex.props(s.stage, !user && s.loginStage)}
					>
						{embedded ? (
							<p {...stylex.props(s.status)}>
								Open Vegakey in a separate window to access your account.
							</p>
						) : session.status === "error" ? (
							<section {...stylex.props(s.card, s.login)}>
								<h1 {...stylex.props(s.title)}>Account unavailable</h1>
								<p role="alert" {...stylex.props(s.error)}>
									{session.message}
								</p>
								<VegakeyButton
									xstyle={[s.primary, s.button]}
									onClick={() => {
										publishSession({ status: "loading" });
										setAttempt((value) => value + 1);
									}}
								>
									Try again
								</VegakeyButton>
							</section>
						) : !user ? (
							<PortalSignIn
								disabled={session.status === "loading"}
								service={service}
								passkeys={passkeys}
								emailEnabled={emailEnabled}
								onAuthenticated={(value) => {
									if (!isActiveVegakeyEmailUser(value)) return;
									sessionEpoch.current++;
									publishSession({ status: "ready", user: value });
									requestAnimationFrame(() => heading.current?.focus());
								}}
							/>
						) : (
							<div {...stylex.props(s.content)}>
								{section !== "grants" && section !== "agents" && (
									<PortalIntro section={section} headingRef={heading} />
								)}
								{section === "account" ? (
									<>
										<ProfileSettings
											key={user.id ?? user.email}
											service={service}
											user={user}
											onUpdated={updateCurrentUser}
										/>
										<AccountWallet key={`wallet:${user.id}`} user={user} passkeys={passkeys} />
										<section {...stylex.props(s.card)} aria-labelledby="signin-title">
											<h2 id="signin-title" {...stylex.props(s.cardHeading)}>
												Sign-in methods
											</h2>
											<div {...stylex.props(s.row)}>
												<div {...stylex.props(s.identity)}>
													<span {...stylex.props(s.avatar)}>
														<FingerprintIcon size={24} />
													</span>
													<div {...stylex.props(s.stack)}>
														<span>Passkeys</span>
														<p {...stylex.props(s.caption)}>
															Use your fingerprint, face or device lock.
														</p>
													</div>
												</div>
												<VegakeyButton
													variant="secondary"
													xstyle={[s.button, s.secondary]}
													onClick={() => navigate("passkeys")}
												>
													Manage passkeys
												</VegakeyButton>
											</div>
											<EmailSettings service={service} user={user} onUpdated={updateCurrentUser} />
											{user.email && (
												<PasswordSettings
													key={user.id ?? user.email}
													service={service}
													email={user.email}
													onUpdated={updateCurrentUser}
												/>
											)}
										</section>
									</>
								) : null}
								{section === "agents" && (
									<AgentsPage
										user={user}
										heading={(actions) => (
											<PortalIntro section={section} headingRef={heading} actions={actions} />
										)}
										initialRequest={agentRequest}
										deviceCode={agentDeviceCode}
									/>
								)}
								{section === "grants" && (
									<AccountGrants user={user}>
										<PortalIntro section={section} headingRef={heading} />
									</AccountGrants>
								)}
								{passkeysVisited && (
									<div hidden={section !== "passkeys"}>
										<PasskeySettings key={user.id ?? user.email} service={passkeys} user={user} />
									</div>
								)}
							</div>
						)}
					</main>
				</div>
			</div>
		</VegakeyThemeProvider>
	);
}

function PortalIntro({
	section,
	headingRef,
	actions,
}: {
	section: Section;
	headingRef?: Ref<HTMLHeadingElement>;
	actions?: ReactNode;
}) {
	return (
		<div {...stylex.props(s.pageIntro)}>
			<div {...stylex.props(s.intro)}>
				<h1 tabIndex={-1} ref={headingRef} {...stylex.props(s.title)}>
					{section === "account"
						? "Your account"
						: section === "grants"
							? "Grants"
							: section === "agents"
								? "Agents"
								: "Wallets"}
				</h1>
				<p {...stylex.props(s.muted)}>
					{section === "account"
						? "Manage your wallet, identity and how you sign in."
						: section === "grants"
							? "Review and revoke wallet access."
							: section === "agents"
								? "Connect agents to your wallet."
								: "Manage the passkeys that secure your wallet."}
				</p>
			</div>
			{actions && <div {...stylex.props(s.pageIntroActions)}>{actions}</div>}
		</div>
	);
}

function PasskeyLoadingRows() {
	return (
		<div role="status" aria-label="Loading passkeys" {...stylex.props(s.skeletonList)}>
			{[0, 1].map((row) => (
				<VegakeySkeletonRow key={row} style={s.skeletonRow} />
			))}
		</div>
	);
}

function PortalNavigation({
	section,
	navigate,
	pending,
	onSignOut,
	resizing,
}: {
	section: Section;
	navigate: (section: Section) => void;
	pending: boolean;
	onSignOut: () => void;
	resizing: ReturnType<typeof useSidebarResize>;
}) {
	const { collapsed } = resizing;
	const tooltipsEnabled = collapsed && resizing.desktop;
	return (
		<Tooltip.Provider delay={450} closeDelay={80} timeout={300}>
			<aside
				id="account-sidebar"
				data-collapsed={collapsed}
				{...stylex.props(s.sidebar)}
				aria-label="Account navigation"
			>
				<nav id="account-sidebar-navigation" {...stylex.props(s.nav)} aria-label="Account">
					{(
						[
							{ id: "account", label: "Account", icon: UserIcon },
							{ id: "passkeys", label: "Wallets", icon: WalletsIcon },
							{ id: "grants", label: "Grants", icon: GrantsIcon },
							{ id: "agents", label: "Agents", icon: AgentBotIcon },
						] as const
					).map(({ id, label, icon: Icon }) => (
						<SidebarTooltip key={id} label={label} enabled={tooltipsEnabled}>
							<a
								href={accountNetworkHref(
									id === "account" ? "/" : id === "passkeys" ? "/wallets" : `/${id}`,
								)}
								aria-current={section === id ? "page" : undefined}
								aria-label={label}
								{...stylex.props(
									s.navItem,
									collapsed && s.navItemCollapsed,
									section === id && s.selected,
								)}
								onClick={(event) => {
									if (
										event.button ||
										event.metaKey ||
										event.ctrlKey ||
										event.shiftKey ||
										event.altKey
									)
										return;
									event.preventDefault();
									navigate(id);
								}}
							>
								<Icon size={16} />
								<span {...stylex.props(collapsed && s.collapsedLabel)}>{label}</span>
							</a>
						</SidebarTooltip>
					))}
				</nav>
				<div {...stylex.props(s.sidebarFooter)}>
					<SidebarTooltip label="Sign out" enabled={tooltipsEnabled && !pending}>
						<VegakeyButton
							variant="text"
							aria-haspopup="dialog"
							disabled={pending}
							aria-busy={pending}
							aria-label={pending ? "Signing out…" : "Sign out"}
							xstyle={[s.button, s.sidebarSignOut, collapsed && s.navItemCollapsed]}
							onClick={onSignOut}
						>
							<LogOutIcon size={16} />
							<span {...stylex.props(collapsed && s.collapsedLabel)}>
								{pending ? "Signing out…" : "Sign out"}
							</span>
						</VegakeyButton>
					</SidebarTooltip>
				</div>
				<div
					title="Drag to resize or collapse. Press Enter to collapse or expand. Double-click to reset."
					aria-controls="account-sidebar"
					{...resizing.separatorProps}
					{...stylex.props(s.resizeHandle, resizing.dragging && s.resizeActive)}
				>
					<span aria-hidden="true" {...stylex.props(s.resizeGrip)} />
				</div>
			</aside>
		</Tooltip.Provider>
	);
}

function PasskeyHeader({
	disabled,
	pending = false,
	count,
	onAdd,
}: {
	disabled: boolean;
	pending?: boolean;
	count?: number | undefined;
	onAdd?: (authenticator?: "hybrid") => void;
}) {
	return (
		<div {...stylex.props(s.sectionHeader, p.header)}>
			<div {...stylex.props(p.heading)}>
				<h2 id="passkeys-title" {...stylex.props(s.cardHeading)}>
					Your passkeys
					{count !== undefined && (
						<span aria-hidden="true" {...stylex.props(p.count)}>
							{count}
						</span>
					)}
				</h2>
			</div>
			<div {...stylex.props(s.actionRow, p.actions)}>
				<VegakeyButton
					variant="secondary"
					disabled={disabled}
					xstyle={[s.button, s.secondary, p.addButton]}
					onClick={() => onAdd?.()}
				>
					<PlusIcon size={16} />
					{pending ? "Updating…" : "Add passkey"}
				</VegakeyButton>
				<VegakeyButton
					variant="secondary"
					disabled={disabled}
					xstyle={[s.button, s.secondary, p.addButton]}
					onClick={() => onAdd?.("hybrid")}
				>
					<SmartphoneIcon size={16} />
					Add phone passkey
				</VegakeyButton>
			</div>
		</div>
	);
}

function PasskeyProvider({ passkey }: { passkey: PortalPasskey }) {
	const metadata = [
		passkey.authenticatorName,
		passkey.deviceType === "multiDevice" && "Can sync across devices",
		passkey.backedUp === true && "Backed up",
	]
		.filter(Boolean)
		.join(" · ");
	return metadata ? <p {...stylex.props(s.caption, p.metadata)}>{metadata}</p> : null;
}

function PasskeySettings({
	service,
	user,
}: {
	service: PortalPasskeyService | undefined;
	user: VegakeyEmailUser;
}) {
	const [keys, setKeys] = useState<readonly PortalPasskey[] | null>(null);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const [walletRecovery, setWalletRecovery] = useState<{
		service: PortalPasskeyService;
		error: AccountPasskeyWalletPendingError;
	} | null>(null);
	const walletSetup =
		walletRecovery && walletRecovery.service === service ? walletRecovery.error : null;
	const [attempt, setAttempt] = useState(0);
	const [removeId, setRemoveId] = useState<string | null>(null);
	const canManage =
		keys?.length === 0 ||
		keys?.some((key) => key.canManage === true) ||
		keys?.every((key) => key.canManage === undefined);
	const operation = useRef<AbortController | null>(null);
	useEffect(() => () => operation.current?.abort(), [service]);

	useEffect(() => {
		if (!service) return;
		let active = true;
		const controller = new AbortController();
		void service
			.list({
				signal: controller.signal,
				expectedIdentity: user,
				...(user.email ? { expectedEmail: user.email } : {}),
			})
			.then(
				(value) => {
					if (active) setKeys(value);
				},
				(cause) => {
					if (active) setError(message(cause));
				},
			);
		return () => {
			active = false;
			controller.abort();
		};
	}, [service, attempt, user]);

	async function mutate(
		action: (signal: AbortSignal) => Promise<void>,
		success: string,
		finishingWallet = false,
	) {
		if (pending || !service || operation.current || (walletSetup && !finishingWallet)) return;
		const controller = new AbortController();
		operation.current = controller;
		setPending(true);
		if (!walletSetup) setError("");
		vegakeyToast.dismiss("account-passkey-action");
		try {
			await action(controller.signal);
			if (controller.signal.aborted) return;
			setRemoveId(null);
			setWalletRecovery(null);
			setError("");
			vegakeyToast.success(success, { id: "account-passkey-action" });
			setAttempt((value) => value + 1);
		} catch (cause) {
			if (!controller.signal.aborted) {
				if (cause instanceof AccountPasskeyWalletPendingError) {
					setWalletRecovery({ service, error: cause });
					setError(cause.message);
				} else if (walletSetup) setError(message(cause));
				else vegakeyToast.error(message(cause), { id: "account-passkey-action" });
			}
		} finally {
			if (operation.current === controller) {
				operation.current = null;
			}
			setPending(false);
		}
	}

	return (
		<div {...stylex.props(s.sectionContent)}>
			<section
				{...stylex.props(s.card, p.card)}
				aria-labelledby="passkeys-title"
				aria-busy={pending}
			>
				<PasskeyHeader
					disabled={!service || pending || keys === null || !canManage || Boolean(walletSetup)}
					pending={pending}
					count={keys?.length}
					onAdd={(authenticator) => {
						if (service)
							void mutate(
								(signal) =>
									service.create({
										signal,
										expectedIdentity: user,
										...(authenticator ? { authenticator } : {}),
										...(!authenticator && user.email ? { expectedEmail: user.email } : {}),
									}),
								authenticator ? "Phone passkey added." : "Passkey added.",
							);
					}}
				/>
				{keys?.some((key) => key.isMain) && !canManage && (
					<div {...stylex.props(p.notice)}>
						<FingerprintIcon size={16} {...stylex.props(p.noticeIcon)} />
						<p {...stylex.props(s.caption)}>Verify your main passkey to add or remove passkeys.</p>
					</div>
				)}
				{error && (
					<div {...stylex.props(s.stack, p.inset)}>
						<p role="alert" {...stylex.props(s.error)}>
							{error}
						</p>
						<VegakeyButton
							disabled={pending}
							variant="secondary"
							xstyle={[s.button, s.secondary]}
							onClick={() => {
								if (walletSetup)
									void mutate(
										async (signal) => {
											const resumed = await walletSetup.resume({ signal });
											if (!sameVegakeyAccount(user, resumed))
												throw new Error(
													"Your signed-in account could not be confirmed. Try again.",
												);
										},
										"Wallet setup complete.",
										true,
									);
								else {
									setError("");
									setAttempt((value) => value + 1);
								}
							}}
						>
							{walletSetup
								? pending
									? "Finishing wallet setup…"
									: "Finish wallet setup"
								: keys === null
									? "Try again"
									: "Refresh passkeys"}
						</VegakeyButton>
					</div>
				)}
				{!service ? (
					<div {...stylex.props(s.empty, p.inset)}>
						<span {...stylex.props(s.iconWell)}>
							<FingerprintIcon size={32} />
						</span>
						<h3 {...stylex.props(s.cardHeading)}>Passkeys aren’t available yet</h3>
						<p {...stylex.props(s.muted)}>Passkey setup will appear here when it’s available.</p>
					</div>
				) : keys === null ? (
					!error && (
						<div {...stylex.props(p.inset)}>
							<PasskeyLoadingRows />
						</div>
					)
				) : keys.length === 0 ? (
					<div {...stylex.props(s.empty, p.inset)}>
						<span {...stylex.props(s.iconWell)}>
							<FingerprintIcon size={32} />
						</span>
						<h3 {...stylex.props(s.cardHeading)}>No passkeys yet</h3>
						<p {...stylex.props(s.muted)}>Add a passkey to sign in with your device.</p>
					</div>
				) : (
					<>
						<div aria-hidden="true" {...stylex.props(p.columns)}>
							<span>Passkey</span>
							<span>Last used</span>
							<span {...stylex.props(p.actionsLabel)}>Actions</span>
						</div>
						<ul {...stylex.props(s.list, p.list)}>
							{keys.map((key) => (
								<li key={key.id} {...stylex.props(p.row)}>
									<div {...stylex.props(p.credential)}>
										<span {...stylex.props(s.avatar, p.icon)} aria-hidden="true">
											<KeyIcon size={24} />
										</span>
										<div {...stylex.props(p.copy)}>
											<div {...stylex.props(p.name)}>
												<span>{key.name}</span>
												{(key.isMain || key.isCurrent) && (
													<p {...stylex.props(p.role)}>
														{[key.isMain && "Main passkey", key.isCurrent && "Current passkey"]
															.filter(Boolean)
															.join(" · ")}
													</p>
												)}
											</div>
											<PasskeyProvider passkey={key} />
										</div>
									</div>
									<div {...stylex.props(p.dates)}>
										<p {...stylex.props(s.caption)}>
											{key.lastUsedAt == null ? (
												"Last use not recorded"
											) : (
												<time
													dateTime={new Date(key.lastUsedAt).toISOString()}
													aria-label={`Last used ${dateTime.format(key.lastUsedAt)}`}
												>
													{dateTime.format(key.lastUsedAt)}
												</time>
											)}
										</p>
									</div>
									<div
										{...stylex.props(
											s.actionRow,
											p.rowActions,
											removeId === key.id && p.confirming,
										)}
									>
										{service.verify && (
											<VegakeyButton
												disabled={pending || Boolean(walletSetup)}
												variant="secondary"
												xstyle={[s.button, s.secondary]}
												aria-label={`Verify ${key.name}`}
												onClick={() =>
													void mutate(
														(signal) => service.verify!(key.id, { signal, expectedIdentity: user }),
														"Passkey verified.",
													)
												}
											>
												Verify
											</VegakeyButton>
										)}
										{key.removable === true &&
											key.isMain !== true &&
											canManage &&
											(removeId === key.id ? (
												<div {...stylex.props(s.row)}>
													<span>Remove this passkey?</span>
													<VegakeyButton
														disabled={pending || Boolean(walletSetup)}
														variant="secondary"
														xstyle={[s.button, s.secondary]}
														onClick={() => setRemoveId(null)}
													>
														Cancel
													</VegakeyButton>
													<VegakeyButton
														disabled={pending || Boolean(walletSetup)}
														xstyle={[s.button, s.primary]}
														onClick={() =>
															void mutate(
																(signal) =>
																	service.remove(key.id, {
																		signal,
																		expectedIdentity: user,
																		...(user.email ? { expectedEmail: user.email } : {}),
																	}),
																"Passkey removed.",
															)
														}
													>
														Use passkey to remove
													</VegakeyButton>
												</div>
											) : (
												<VegakeyButton
													disabled={pending}
													variant="secondary"
													xstyle={[s.button, s.secondary]}
													onClick={() => setRemoveId(key.id)}
													aria-label={`Remove ${key.name}`}
												>
													Remove
												</VegakeyButton>
											))}
									</div>
								</li>
							))}
						</ul>
					</>
				)}
			</section>
		</div>
	);
}
