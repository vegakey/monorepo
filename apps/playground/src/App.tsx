import {
	AgentAntennaIcon,
	CheckIcon,
	ChevronDownIcon,
	KeyIcon,
	UserIcon,
	FingerprintIcon,
	MailIcon,
	DepositIcon,
	QrCodeIcon,
	CreditCardIcon,
	MenuIcon,
} from "@vegakey/design-system/icons";
import {
	VegakeyButton,
	VegakeyPillSwitcher,
	VegakeyToaster,
	vegakeyToast,
} from "@vegakey/design-system/react";
import { Collapsible } from "@vegakey/react/primitives";
import { VegakeyAccountButton } from "@vegakey/widget";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { MobileWorkbenchMenu, useCompactWorkbench } from "./mobile-workbench-menu";
import type { AccountMode } from "./account-pages";
import { accountButtonColor, accountButtonColors } from "./account-colors";
import { colorStyles } from "./account-colors.stylex";
import { createAccountExamples, type AccountPresentation } from "./account-code";
import { AccountPreviewDialog } from "./account-preview-dialog";
import { accountStyles as s } from "./accounts.stylex";
import { PortalHeader } from "./components/portal-header";
import { PlaygroundNetworkSelect } from "./components/playground-network-select";
import { HelpTooltip } from "./components/help-tooltip";
import { helpTooltipStyles as helpStyles } from "./components/help-tooltip.stylex";
import { configurationStyles } from "./configuration.stylex";
import { WorkbenchPreview } from "./workbench-preview";
import { AccountIntegration } from "./account-integration";
import { useWorkbenchResize } from "./use-workbench-resize";
import { useAccountPopup } from "./use-account-popup";
import { WorkbenchSeparator } from "./workbench-resize";
import { resetPlaygroundPasskeyDemo } from "./passkey-demo";
import { playgroundNetwork } from "./localnet-config";
import type { PlaygroundNetwork } from "../network-environment";
import { setPlaygroundSignIn, usePlaygroundSignIn } from "./playground-sign-in";
import { playgroundEmailAuth } from "./account-email-auth";
import { revokeLocalnetSession, useLocalnetSession } from "./localnet-session";
import { LocalnetTransactionRecoveryError } from "./localnet-transaction-journal";
import {
	createGrantExample,
	readGrantOptions,
	grantOptionsParams,
	type PlaygroundGrantOptions,
} from "./grant-examples";
import { PermissionConfiguration, SigningConfiguration } from "./grant-configuration";
import { GrantTransactionDialog } from "./grant-transaction-dialog";
import { PrfRootWalletPanel } from "./prf-root-wallet-panel";
import { showsGrantPreview } from "./grant-preview-mode";

const experienceModes = [{ id: "sign-in", label: "Sign in", icon: KeyIcon }] as const;
const pageModes = [
	{ id: "sign-in-review", label: "Passkey approval", icon: FingerprintIcon },
	{ id: "email-review", label: "Email approval", icon: MailIcon },
	{ id: "payment-request", label: "Payment request", icon: CreditCardIcon },
	{ id: "payment-ready", label: "Payment ready", icon: CreditCardIcon },
	{ id: "deposit", label: "Deposit", icon: DepositIcon },
	{ id: "receive", label: "Receive funds", icon: QrCodeIcon },
	{
		id: "account",
		label: "Manage account",
		icon: UserIcon,
	},
	{
		id: "agent-access",
		label: "Connect agent",
		icon: AgentAntennaIcon,
	},
] as const;
const modes = [...experienceModes, ...pageModes] as const;
const sizes = ["xs", "sm", "md", "lg"] as const;
const radii = ["none", "sm", "md", "lg", "xl", "pill"] as const;
const textWeights = [
	{ value: 400, label: "Regular" },
	{ value: 500, label: "Medium" },
	{ value: 600, label: "Semibold" },
	{ value: 700, label: "Bold" },
] as const;
type TextWeight = (typeof textWeights)[number]["value"];
type IconChoice = "with" | "without" | "only";
type VisualState = PlaygroundGrantOptions & {
	experience: AccountMode;
	device: "desktop" | "mobile";
	appearance: "light" | "dark";
	surface: AccountPresentation;
	size: (typeof sizes)[number];
	radius: (typeof radii)[number];
	fontWeight: TextWeight;
	showMark: boolean;
	iconOnly: boolean;
	color: string;
	showSubdomains: boolean;
	emailEnabled: boolean;
};

function allowed<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
	return options.find((option) => option === value) ?? fallback;
}

function readTextWeight(value: string | null): TextWeight {
	return textWeights.find((option) => String(option.value) === value)?.value ?? 500;
}

/** The URL can restore visual settings only. Account and authorization state never enter it. */
function readVisualState(): VisualState {
	const query = new URLSearchParams(window.location.search);
	return {
		...readGrantOptions(query),
		experience: allowed(
			query.get("experience"),
			modes.map(({ id }) => id),
			"sign-in",
		),
		device: allowed(query.get("device"), ["desktop", "mobile"], "desktop"),
		appearance: allowed(query.get("appearance"), ["light", "dark"], "light"),
		surface: allowed(query.get("surface"), ["popup", "inline"], "inline"),
		size: allowed(query.get("size"), sizes, "md"),
		radius: allowed(query.get("radius"), radii, "pill"),
		fontWeight: readTextWeight(query.get("fontWeight")),
		showMark: query.get("showMark") !== "false",
		iconOnly: query.get("iconOnly") === "true" && query.get("showMark") !== "false",
		color: accountButtonColor(query.get("color")).id,
		showSubdomains: query.get("showSubdomains") === "true",
		emailEnabled: query.get("emailEnabled") !== "false",
	};
}

function Setting({
	title,
	description,
	children,
	defaultOpen = false,
}: {
	title: string;
	description?: string;
	children: ReactNode;
	defaultOpen?: boolean;
}) {
	const [instant, setInstant] = useState(false);
	const [open, setOpen] = useState(defaultOpen);
	return (
		<Collapsible.Root
			open={open}
			onOpenChange={(next, details) => {
				const event = details.event;
				setInstant(event.type.startsWith("key") || ("detail" in event && event.detail === 0));
				setOpen(next);
			}}
			{...stylex.props(s.setting)}
		>
			<Collapsible.Trigger {...stylex.props(s.settingTrigger, s.settingHeading, s.focus)}>
				{title}
				<ChevronDownIcon
					size={16}
					{...stylex.props(s.chevron, open && s.chevronOpen, instant && s.instant)}
				/>
			</Collapsible.Trigger>
			<Collapsible.Panel keepMounted {...stylex.props(s.settingPanel, instant && s.instant)}>
				<div {...stylex.props(s.settingContent)}>
					{description && <p {...stylex.props(s.muted)}>{description}</p>}
					{children}
				</div>
			</Collapsible.Panel>
		</Collapsible.Root>
	);
}

export function App() {
	const compact = useCompactWorkbench();
	const [menuOpen, setMenuOpen] = useState(false);
	const menuTrigger = useRef<HTMLButtonElement>(null);
	const workbench = useRef<HTMLElement>(null);
	const previewReturnFocus = useRef<HTMLElement | null>(null);
	useEffect(() => {
		if (!compact) setMenuOpen(false);
	}, [compact]);
	const restoringSession = useLocalnetSession();
	const resizing = useWorkbenchResize();
	const popup = useAccountPopup();
	const signedIn = usePlaygroundSignIn();
	const [signingOut, setSigningOut] = useState(false);
	const canOpenPages = Boolean(signedIn) && !restoringSession && !signingOut;
	const [previewMode, setPreviewMode] = useState<AccountMode>("sign-in");
	const [visual, setVisual] = useState(readVisualState);
	const [accountOpen, setAccountOpen] = useState(false);
	const closeAccount = useCallback(() => {
		setAccountOpen(false);
		requestAnimationFrame(() => {
			if (previewReturnFocus.current?.isConnected)
				previewReturnFocus.current.focus({ preventScroll: true });
			else menuTrigger.current?.focus({ preventScroll: true });
		});
	}, []);
	const previewRef = useRef<HTMLDivElement | null>(null);
	const { experience: mode, device, appearance } = visual;
	const activeMode = modes.find((item) => item.id === mode) ?? modes[0];
	useEffect(() => {
		const url = new URL(window.location.href);
		const saved = url.searchParams.get("experience");
		if (saved === mode || (!saved && mode === "sign-in")) return;
		url.searchParams.set("experience", mode);
		window.history.replaceState(window.history.state, "", url);
	}, [mode]);
	const exampleOptions = [
		mode,
		visual.surface,
		accountButtonColor(visual.color),
		{
			...visual,
			variant: "solid" as const,
		},
		visual,
		playgroundNetwork,
		{ showSubdomains: visual.showSubdomains },
		visual.emailEnabled,
		visual.appearance,
	] as const;
	const examples = createAccountExamples(...exampleOptions, "page");
	const fullExamples = createAccountExamples(...exampleOptions);
	const grantNow = Date.now();
	const grantExample = showsGrantPreview(mode, visual)
		? createGrantExample(visual, grantNow, undefined, playgroundNetwork, [], "page")
		: null;
	const fullGrantExample = grantExample
		? createGrantExample(visual, grantNow, undefined, playgroundNetwork)
		: null;
	function update<Key extends keyof VisualState>(key: Key, value: VisualState[Key]) {
		setVisual((current) => {
			const next = { ...current, [key]: value };
			if (!next.showMark) next.iconOnly = false;
			return next;
		});
	}
	function selectMode(next: AccountMode) {
		if (compact) setMenuOpen(false);
		update("experience", next);
		if (accountOpen) setPreviewMode(next);
		if (visual.surface === "popup" && popup.isOpen) openAccount(next, true);
	}
	function selectIcon(value: IconChoice) {
		setVisual((current) => ({
			...current,
			showMark: value !== "without",
			iconOnly: value === "only",
		}));
	}
	function selectNetwork(network: PlaygroundNetwork) {
		if (network === playgroundNetwork) return;
		popup.close();
		const url = new URL(window.location.href);
		url.searchParams.set("network", network);
		// Reload every wallet client and pending flow against the selected network.
		window.location.assign(url);
	}
	function openAccount(next: AccountMode = "sign-in", navigate = false) {
		if (next !== "sign-in" && !canOpenPages) return;
		if (visual.surface === "inline") {
			previewReturnFocus.current =
				document.activeElement instanceof HTMLElement ? document.activeElement : null;
			setPreviewMode(next);
			setAccountOpen(true);
			return;
		}
		if (!popup.isOpen || navigate) setPreviewMode(next);
		const query = new URLSearchParams({
			mode: next,
			network: playgroundNetwork,
			appearance,
			radius: visual.radius,
			size: visual.size,
			showSubdomains: String(visual.showSubdomains),
			emailEnabled: String(visual.emailEnabled),
			...grantOptionsParams(visual),
		});
		popup.open(
			`/popup?${query}&device=${device}`,
			device === "mobile" ? "popup,width=375,height=704" : "popup,width=416,height=704",
			navigate,
		);
	}
	function selectPage(next: AccountMode) {
		if (!canOpenPages) return;
		const returnToMenu = compact && menuOpen;
		if (returnToMenu) setMenuOpen(false);
		update("experience", next);
		openAccount(next, true);
		if (returnToMenu) previewReturnFocus.current = menuTrigger.current;
	}
	async function activateLauncher() {
		if (visual.surface === "popup" && popup.isOpen) {
			openAccount();
			return;
		}
		if (!signedIn) {
			openAccount();
			return;
		}
		if (signingOut) return;
		setSigningOut(true);
		try {
			if (signedIn === "email") await playgroundEmailAuth.signOut();
			else await revokeLocalnetSession();
			vegakeyToast.dismiss("playground-sign-out");
			setPlaygroundSignIn(null);
		} catch (error) {
			const needsRecovery = error instanceof LocalnetTransactionRecoveryError;
			vegakeyToast.error("Couldn't sign out.", {
				id: "playground-sign-out",
				description: error instanceof Error ? error.message : "Try again.",
				...(needsRecovery
					? {
							duration: Infinity,
							action: { label: "Manage account", onClick: () => openAccount("account", true) },
						}
					: {}),
			});
		} finally {
			setSigningOut(false);
		}
	}
	async function resetPasskeyDemo() {
		if (signingOut) return;
		setSigningOut(true);
		setAccountOpen(false);
		popup.close();
		try {
			// Revoke the cookie even while identity restoration or sign-in is still pending.
			await playgroundEmailAuth.signOut();
			await revokeLocalnetSession();
			setPlaygroundSignIn(null);
			resetPlaygroundPasskeyDemo();
			vegakeyToast.success("Demo reset.", {
				id: "playground-passkey-reset",
				description:
					"You're signed out. Your saved passkey stays in your device’s passkey manager.",
			});
		} catch (error) {
			const needsRecovery = error instanceof LocalnetTransactionRecoveryError;
			vegakeyToast.error("Couldn't reset the demo.", {
				id: "playground-passkey-reset",
				description: error instanceof Error ? error.message : "Try again.",
				...(needsRecovery
					? {
							duration: Infinity,
							action: { label: "Manage account", onClick: () => openAccount("account", true) },
						}
					: {}),
			});
		} finally {
			setSigningOut(false);
		}
	}
	const configuration = (
		<ConfigurationPane
			visual={visual}
			onNetworkChange={selectNetwork}
			selectedMode={canOpenPages && (accountOpen || popup.isOpen) ? previewMode : "sign-in"}
			canOpenPages={canOpenPages}
			canCreateGrant={Boolean(signedIn) && !restoringSession && !signingOut}
			resetting={signingOut}
			onResetPasskeyDemo={() => void resetPasskeyDemo()}
			containerRef={workbench}
			update={update}
			selectMode={selectMode}
			selectPage={selectPage}
			selectIcon={selectIcon}
			updateGrant={(options) => {
				setVisual((current) => {
					const next: VisualState = {
						...current,
						...options,
						experience:
							options.permission !== current.permission && options.permission !== "identity"
								? "sign-in-review"
								: current.experience,
					};
					if (!options.authority) delete next.authority;
					if (!options.keySource) delete next.keySource;
					return next;
				});
			}}
		/>
	);
	const integration = (
		<AccountIntegration
			examples={grantExample ?? examples}
			fullExamples={fullGrantExample ?? fullExamples}
			mode={mode}
			pageLabel={activeMode.label}
			surface={visual.surface}
			signing={visual.signing}
			authority={visual.authority}
			grantPreview={Boolean(grantExample)}
		/>
	);
	const launcher = (
		<AccountLauncher
			visual={visual}
			popupOpen={visual.surface === "popup" && popup.isOpen}
			signedIn={Boolean(signedIn)}
			checkingSession={restoringSession && !signedIn}
			disabled={signingOut}
			onClick={() => void activateLauncher()}
		/>
	);
	return (
		<main
			ref={workbench}
			id="renderer"
			data-vegakey-design-system=""
			data-vegakey-theme="dark"
			{...stylex.props(s.workbench)}
		>
			<a href="#account-preview" {...stylex.props(s.skipLink, s.focus)}>
				Skip to preview
			</a>
			<PortalHeader
				onNetworkChange={selectNetwork}
				menuButton={
					compact && (
						<VegakeyButton
							ref={menuTrigger}
							variant="quiet"
							aria-label="Open playground menu"
							aria-haspopup="dialog"
							aria-expanded={menuOpen}
							onClick={() => setMenuOpen(true)}
							xstyle={s.menuButton}
						>
							<MenuIcon size={24} />
						</VegakeyButton>
					)
				}
			/>
			{compact && (
				<MobileWorkbenchMenu
					open={menuOpen}
					onOpenChange={setMenuOpen}
					triggerRef={menuTrigger}
					containerRef={workbench}
					configuration={configuration}
					integration={integration}
					notifications={menuOpen ? <VegakeyToaster theme="dark" position="bottom-center" /> : null}
				/>
			)}
			{accountOpen && (
				<AccountPreviewDialog
					mode={previewMode}
					appearance={appearance}
					device={device}
					previewRef={previewRef}
					buttonStyle={visual}
					security={{ showSubdomains: visual.showSubdomains }}
					emailEnabled={visual.emailEnabled}
					grantOptions={visual}
					onClose={closeAccount}
				/>
			)}
			<div
				ref={resizing.containerRef}
				style={resizing.widthVariables}
				data-resizing={resizing.dragSide ?? undefined}
				{...stylex.props(s.rails, resizing.dragSide !== null && s.resizing)}
			>
				{!compact && configuration}
				<WorkbenchSeparator side="configuration" resizing={resizing} />
				<WorkbenchPreview
					device={device}
					appearance={appearance}
					surface={visual.surface}
					previewRef={previewRef}
					onDeviceChange={(value) => update("device", value)}
				>
					{launcher}
				</WorkbenchPreview>
				<WorkbenchSeparator side="integration" resizing={resizing} />
				{!compact && integration}
			</div>
			{!(compact && menuOpen) && <VegakeyToaster theme="dark" position="bottom-center" />}
		</main>
	);
}

function AccountLauncher({
	visual,
	popupOpen,
	signedIn,
	checkingSession,
	disabled,
	onClick,
}: {
	visual: VisualState;
	popupOpen: boolean;
	signedIn: boolean;
	checkingSession: boolean;
	disabled: boolean;
	onClick(): void;
}) {
	const color = accountButtonColor(visual.color);
	return (
		<VegakeyAccountButton
			label={popupOpen ? "Press to find window" : signedIn ? "Sign out" : "Sign in"}
			disabled={disabled}
			pending={checkingSession}
			animateLabel
			popupOpen={popupOpen}
			className={stylex.props(s.accountLauncher).className}
			iconOnly={visual.iconOnly}
			showMark={visual.showMark}
			aria-label={
				checkingSession
					? "Checking your account…"
					: popupOpen
						? "Press to find window"
						: signedIn
							? "Sign out"
							: `Open sign in ${visual.surface === "popup" ? "in popup" : "in this page"}`
			}
			onClick={onClick}
			appearance={{
				radius: visual.radius,
				size: visual.size,
				variant: "solid",
				fontWeight: visual.fontWeight,
				material: color.material,
				theme: { ctaColor: color.color, ctaForegroundColor: color.foreground },
			}}
		/>
	);
}

function ModeOptions({
	options,
	mode,
	onSelect,
	disabled = false,
}: {
	options: readonly (typeof modes)[number][];
	mode: AccountMode;
	onSelect(mode: AccountMode): void;
	disabled?: boolean;
}) {
	return (
		<div {...stylex.props(s.optionStack)}>
			{options.map(({ id, label, icon: Icon }) => (
				<VegakeyButton
					key={id}
					variant="quiet"
					aria-disabled={disabled || undefined}
					aria-pressed={mode === id}
					xstyle={[
						s.modeButton,
						mode === id && s.modeSelected,
						disabled && s.modeUnavailable,
						s.focus,
					]}
					onClick={() => {
						if (disabled) {
							vegakeyToast("You need to be signed in.", { id: "playground-sign-in-required" });
							return;
						}
						onSelect(id);
					}}
				>
					<Icon size={16} />
					<span {...stylex.props(s.modeCopy)}>{label}</span>
				</VegakeyButton>
			))}
		</div>
	);
}

function ConfigurationPane({
	visual,
	onNetworkChange,
	selectedMode: mode,
	canOpenPages,
	canCreateGrant,
	resetting,
	onResetPasskeyDemo,
	containerRef,
	update,
	selectMode,
	selectPage,
	selectIcon,
	updateGrant,
}: {
	visual: VisualState;
	onNetworkChange(network: PlaygroundNetwork): void;
	selectedMode: AccountMode;
	canOpenPages: boolean;
	canCreateGrant: boolean;
	resetting: boolean;
	onResetPasskeyDemo(): void;
	containerRef: RefObject<HTMLElement | null>;
	update: <Key extends keyof VisualState>(key: Key, value: VisualState[Key]) => void;
	selectMode(next: AccountMode): void;
	selectPage(next: AccountMode): void;
	selectIcon(value: IconChoice): void;
	updateGrant(options: PlaygroundGrantOptions): void;
}) {
	const { appearance, iconOnly } = visual;

	return (
		<aside id="configuration-panel" aria-label="Account configuration" {...stylex.props(s.sidebar)}>
			<header {...stylex.props(s.paneHeading, s.configurationHeading)}>
				<h1 {...stylex.props(s.title)}>Configure your account</h1>
				<p {...stylex.props(s.description)}>Customize your button, try a flow or open a page.</p>
				<PlaygroundNetworkSelect placement="sidebar" onNetworkChange={onNetworkChange} />
			</header>
			<Setting title="Experiences" defaultOpen>
				<ModeOptions options={experienceModes} mode={mode} onSelect={selectMode} />
				<span {...stylex.props(s.fieldLabel)}>Email sign-in</span>
				<VegakeyPillSwitcher
					ariaLabel="Email sign-in"
					value={visual.emailEnabled ? "enabled" : "disabled"}
					onValueChange={(value) => update("emailEnabled", value === "enabled")}
					options={[
						{ value: "enabled", label: "Enabled" },
						{ value: "disabled", label: "Disabled" },
					]}
					xstyle={s.fullPill}
					optionXstyle={s.pillOption}
				/>

				<VegakeyButton variant="secondary" onClick={onResetPasskeyDemo} disabled={resetting}>
					Reset passkey demo
				</VegakeyButton>
			</Setting>

			<Setting title="Wallet root">
				<PrfRootWalletPanel />
			</Setting>

			<Setting
				title="Pages"
				description={canOpenPages ? "Open an individual SDK page." : "Sign in to open SDK pages."}
				defaultOpen
			>
				<ModeOptions
					options={pageModes}
					mode={mode}
					onSelect={selectPage}
					disabled={!canOpenPages}
				/>
			</Setting>

			<Setting title="Surface" description="Choose where the preview opens." defaultOpen>
				<VegakeyPillSwitcher
					ariaLabel="Account opening mode"
					value={visual.surface}
					onValueChange={(value) => update("surface", value)}
					options={[
						{ value: "popup", label: "Popup" },
						{ value: "inline", label: "Modal" },
					]}
					xstyle={s.fullPill}
					optionXstyle={s.pillOption}
				/>
			</Setting>
			<Setting title="Security" description="Configure the account review.">
				<span {...stylex.props(s.fieldLabel)}>Show subdomains</span>
				<VegakeyPillSwitcher
					ariaLabel="Show subdomains"
					value={visual.showSubdomains ? "show" : "hide"}
					onValueChange={(value) => update("showSubdomains", value === "show")}
					options={[
						{ value: "hide", label: "Hide" },
						{ value: "show", label: "Show" },
					]}
					xstyle={s.fullPill}
					optionXstyle={s.pillOption}
				/>
			</Setting>
			<Setting title="Permissions">
				<SigningConfiguration options={visual} onChange={updateGrant} />
				<PermissionConfiguration
					options={visual}
					canCreateGrant={canCreateGrant}
					onChange={updateGrant}
					onPreview={() => selectPage("sign-in-review")}
				/>
				<div {...stylex.props(helpStyles.row)}>
					<h3 {...stylex.props(s.settingHeading)}>Test transaction</h3>
					<HelpTooltip label="About test transactions">
						Test owner approval or a delegate’s permissions.
					</HelpTooltip>
				</div>
				<GrantTransactionDialog
					options={visual}
					signedIn={canOpenPages}
					canCreateGrant={canCreateGrant}
					containerRef={containerRef}
				/>
			</Setting>
			<Setting
				title="Button"
				description="Adjust the account button’s size, corners, text weight and icon."
			>
				<div data-vegakey-button-settings="" {...stylex.props(s.buttonSettings)}>
					<span {...stylex.props(s.fieldLabel)}>Size</span>
					<VegakeyPillSwitcher
						xstyle={[s.fullPill, s.choiceGrid]}
						optionXstyle={[s.pillOption, s.choiceGridOption]}
						ariaLabel="Button size"
						value={visual.size}
						options={sizes.map((value) => ({ value, label: value.toUpperCase() }))}
						onValueChange={(value) => update("size", value)}
					/>
					<span {...stylex.props(s.fieldLabel)}>Corners</span>
					<VegakeyPillSwitcher
						xstyle={[s.fullPill, s.choiceGrid]}
						optionXstyle={[s.pillOption, s.choiceGridOption]}
						ariaLabel="Button corners"
						value={visual.radius}
						options={radii.map((value) => ({
							value,
							label: value === "none" ? "None" : value === "pill" ? "XXL" : value.toUpperCase(),
						}))}
						onValueChange={(value) => update("radius", value)}
					/>
					<span {...stylex.props(s.fieldLabel)}>Text weight</span>
					<VegakeyPillSwitcher
						xstyle={[s.fullPill, s.choiceGrid]}
						optionXstyle={[s.pillOption, s.choiceGridOption]}
						ariaLabel="Text weight"
						value={String(visual.fontWeight)}
						options={textWeights.map(({ value, label }) => ({ value: String(value), label }))}
						onValueChange={(value) => update("fontWeight", readTextWeight(value))}
					/>
					<span {...stylex.props(s.fieldLabel)}>Icon</span>
					<VegakeyPillSwitcher
						xstyle={[s.fullPill, s.choiceGrid]}
						optionXstyle={[s.pillOption, s.choiceGridOption]}
						ariaLabel="Button icon"
						value={visual.showMark ? (iconOnly ? "only" : "with") : "without"}
						options={[
							{ value: "with", label: "With icon" },
							{ value: "without", label: "No icon" },
							{ value: "only", label: "Icon only" },
						]}
						onValueChange={selectIcon}
					/>
				</div>
			</Setting>
			<Setting title="Appearance" description="Adjust the account theme and button color.">
				<VegakeyPillSwitcher
					ariaLabel="Preview appearance"
					value={appearance}
					onValueChange={(value) => update("appearance", value)}
					options={[
						{ value: "light", label: "Light" },
						{ value: "dark", label: "Dark" },
					]}
					xstyle={s.fullPill}
					optionXstyle={s.pillOption}
				/>
				<fieldset {...stylex.props(configurationStyles.accentControl)}>
					<legend {...stylex.props(configurationStyles.accentLegend)}>
						Button color · {accountButtonColor(visual.color).label}
					</legend>
					<div {...stylex.props(colorStyles.choices)}>
						{accountButtonColors.map((option) => (
							<label key={option.id} title={option.label} {...stylex.props(colorStyles.choice)}>
								<input
									type="radio"
									name="button-color"
									value={option.id}
									aria-label={option.label}
									checked={visual.color === option.id}
									onChange={() => update("color", option.id)}
									{...stylex.props(colorStyles.input)}
								/>
								<span
									aria-hidden="true"
									{...stylex.props(
										colorStyles.swatch(option.color, option.foreground),
										option.material === "glass" && colorStyles.glass,
										visual.color === option.id && colorStyles.selected,
									)}
								>
									{visual.color === option.id && <CheckIcon size={16} />}
								</span>
							</label>
						))}
					</div>
				</fieldset>
			</Setting>
		</aside>
	);
}
