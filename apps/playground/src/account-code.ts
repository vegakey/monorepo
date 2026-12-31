import type {
	VegakeyAccountSecurityOptions,
	VegakeyAccountLauncherAppearance,
	VegakeyAccountLauncherProps,
} from "@vegakey/widget";
import { isAccountExperience, type AccountMode } from "./account-pages";
import { accountButtonColor } from "./account-colors";

export type AccountPresentation = "popup" | "inline";

function isPayment(mode: AccountMode): boolean {
	return mode === "payment-request" || mode === "payment-ready";
}

function isReview(mode: AccountMode): boolean {
	return mode === "sign-in-review" || mode === "email-review";
}

function paymentSetup(mode: AccountMode): string {
	return `import { ${mode === "payment-ready" ? "fundedPaymentRequest as paymentRequest" : "paymentRequest"}, approvePayment, openDeposit } from "./payment-provider";`;
}

function accountAction(mode: AccountMode): string {
	if (isPayment(mode)) {
		return `if (paymentRequest.funding.status === "required") return openDeposit();
return approvePayment(paymentRequest, signal);`;
	}
	if (mode === "deposit" || mode === "receive") {
		return `await accounts.signIn();
const { session } = accounts.getState();
if (!session) throw new Error("A provider-issued wallet session is required.");
return { address: session.account.address, chain: session.account.chain, asset: "SOL" };`;
	}
	if (mode === "account") {
		return `await accounts.signIn();
const { session } = accounts.getState();
const grants = await accounts.listAgentGrants();`;
	}
	return "const session = await accounts.signIn();";
}

function clientSetup(includeEmail = false, review = false): string {
	return `import {
  createBrowserPasskeyAdapter,
  createVegakeyAccountClient,
} from "@vegakey/sdk";
import { accountProvider${includeEmail ? `, emailAuth${review ? ", signInExpiresAt, approveSignIn" : ""}` : ""} } from "./account-provider";

const accounts = createVegakeyAccountClient({
  provider: accountProvider,
  passkeys: createBrowserPasskeyAdapter(),
});`;
}

function popupLifecycle(agentConnection = false): string {
	return `function watchAccountPopup(onError: (error: unknown) => void) {
  let popup: Window | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  const stop = () => { stopped = true; clearInterval(timer); window.removeEventListener("message", message); };
  const refresh = () => {
    if (stopped) return;
    stop();
    ${agentConnection ? "" : "void accounts.restore().catch(onError);"}
  };
  const message = (event: MessageEvent) => {
    if (event.origin === window.location.origin && event.source === popup && event.data === "vegakey-account-updated") refresh();
  };
  const open = () => {
    stop();
    stopped = false;
    popup = window.open("/account", "vegakey-account", "popup,width=416,height=704");
    if (!popup) { stop(); throw new Error("Allow popups to sign in."); }
    window.addEventListener("message", message);
    const deadline = Date.now() + 120_000;
    timer = setInterval(() => {
      if (popup?.closed) refresh();
      else if (Date.now() >= deadline) { stop(); onError(new Error("Sign-in timed out. Close the popup and retry.")); }
    }, 250);
  };
  return { open, stop };
}`;
}

/** Framework-neutral account action. */
export function createAccountExample(mode: AccountMode): string {
	if (mode === "agent-access") {
		return `export const accountUrl = "https://account.vegakey.org";
export const installCommand = "curl -fsSL https://vegakey.org/install.sh | sh";
export const loginCommand = "vega agent login --agent claude --account-url " + accountUrl;
export const approval = "Run the CLI command, then enter its device code at the account portal. Review permissions and approve with your main passkey. The private key stays on the agent device.";`;
	}
	if (isPayment(mode) || mode === "deposit" || mode === "receive") return sdkExample(mode);
	return `${clientSetup()}

${accountAction(mode)}`;
}

function sdkExample(mode: AccountMode): string {
	return `${clientSetup()}${isPayment(mode) ? `\n${paymentSetup(mode)}` : ""}
export async function runAccountAction(${isPayment(mode) ? "signal: AbortSignal" : ""}) {
${accountAction(mode)
	.split("\n")
	.map((line) => (line ? `  ${line}` : ""))
	.join("\n")}
}`;
}

function solanaExample(): string {
	return `import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { createVegakeySolanaClient } from "@vegakey/sdk/solana";
${clientSetup()}

export async function previewSolanaTransaction(
  connection: Connection,
  feePayer: PublicKey,
  instructions: readonly TransactionInstruction[],
) {
  const session = await accounts.signIn();
  const solana = createVegakeySolanaClient({
    accounts,
    chain: session.account.chain,
    connection,
  });
  try {
    const address = solana.getPublicKey();
    const balance = await solana.getBalance();
    const prepared = await solana.prepareTransaction({ feePayer, instructions });
    const simulation = await solana.simulateTransaction(prepared.transaction);
    return { address, balance, prepared, simulation };
  } finally {
    solana.close();
  }
}`;
}

function localnetExample(): string {
	return `import { createPasskeyWalletClient, type PasskeyWalletClient, type PasskeyWalletClientOptions } from "@vegakey/sdk/passkey-wallet/client";

export async function connectLocalWallet(options: PasskeyWalletClientOptions) {
  const wallet = await createPasskeyWalletClient(options);
  await wallet.initialize();
  return wallet;
}

export async function sendLocalSol(wallet: PasskeyWalletClient, recipient: string, signal: AbortSignal) {
  return wallet.sendSol({ recipient, amount: "0.1", signal });
}`;
}

function cookieSignInExamples(options: {
	surface: AccountPresentation;
	buttonTheme: string;
	buttonContentProps: string;
	showMark: boolean;
	iconOnly: boolean;
	network: string;
	showSubdomains: boolean;
	emailEnabled: boolean;
	appearance: string;
}): { react: string; sdk: string } {
	const {
		surface,
		buttonTheme,
		buttonContentProps,
		showMark,
		iconOnly,
		network,
		showSubdomains,
		emailEnabled,
		appearance,
	} = options;
	const popup = surface === "popup";
	const setup = `import type { VegakeyEmailUser } from "@vegakey/widget";
import { emailAuth, signOutCookieAccount } from "./account-provider";`;
	const watcher = popupLifecycle()
		.replace(
			"onError: (error: unknown) => void)",
			"onError: (error: unknown) => void, onRefresh: () => Promise<void>)",
		)
		.replace("accounts.restore()", "onRefresh()");
	return {
		react: `"use client";
import "@vegakey/design-system/styles.css";
import "@vegakey/widget/styles.css";
import { getVegakeyAccountRounding, VegakeyAccountButton, VegakeyAccountPermission, VegakeyAccountSurface } from "@vegakey/widget";
import { useCallback, useEffect, useRef, useState } from "react";
${setup}
${buttonTheme}
${popup ? watcher : ""}

function BrowserApp() {
  const [user, setUser] = useState<VegakeyEmailUser | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const active = useRef(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const acceptUser = useCallback((next: VegakeyEmailUser | null) => { revision.current++; if (active.current) { setUser(next); setPending(false); } }, []);
  const refresh = async () => {
    const current = ++revision.current;
    try {
      const next = await emailAuth.getSession();
      if (active.current && current === revision.current) setUser(next);
    } catch (cause) { if (active.current && current === revision.current) setError(String(cause)); }
    finally { if (active.current && current === revision.current) setPending(false); }
  };
  ${popup ? `const [watcher] = useState(() => watchAccountPopup((cause) => setError(String(cause)), refresh));` : ""}
  useEffect(() => {
    active.current = true;
    void refresh();
    return () => { active.current = false; revision.current++; ${popup ? "watcher.stop();" : ""} };
  }, []);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  const close = useCallback(() => {
    ${
			popup
				? `window.opener?.postMessage("vegakey-account-updated", window.location.origin);
    window.close();`
				: `if (dialog.current?.open) dialog.current.close();
    setOpen(false);
    launcher.current?.focus();`
		}
  }, []);
  const authenticated = useCallback((next: VegakeyEmailUser) => { acceptUser(next); close(); }, [acceptUser, close]);
  const panel = <VegakeyAccountSurface mode="sign-in" emailAuth={emailAuth}
    appearance="${appearance}" buttonStyle={buttonAppearance} network="${network}"
    requestingOrigin={window.location.origin} requestingAppName="Your app"
    security={{ showSubdomains: ${showSubdomains} }} emailEnabled={${emailEnabled}}
    requestedPermissions={[VegakeyAccountPermission.UserId, VegakeyAccountPermission.Email, VegakeyAccountPermission.Name]}
    onAuthenticated={authenticated} onClose={close} onDeny={close} />;
  ${popup ? `if (window.location.pathname === "/account") return <main data-vegakey-design-system data-vegakey-theme="${appearance}" style={accountRounding.style}>{panel}</main>;` : ""}
  return (
    <main data-vegakey-design-system data-vegakey-theme="${appearance}">
      <VegakeyAccountButton label={user ? "Sign out" : "Sign in"} disabled={pending}
        ${buttonContentProps} appearance={buttonAppearance}
        onClick={() => {
          if (pending) return;
          setError("");
          if (user) {
            setPending(true);
            revision.current++;
            void Promise.resolve().then(() => signOutCookieAccount()).then(() => acceptUser(null))
              .catch((cause) => { if (active.current) { setError(String(cause)); setPending(false); } });
          } else {
            try { ${popup ? "watcher.open();" : "launcher.current = document.activeElement as HTMLElement; setOpen(true);"} }
            catch (cause) { setError(String(cause)); }
          }
        }} />
      {error && <p role="alert">{error}</p>}
      ${
				popup
					? ""
					: `<dialog ref={dialog} aria-label="Account" style={accountRounding.style}
        onCancel={(event) => { event.preventDefault(); close(); }} onClose={close}
        onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
        {open && panel}
      </dialog>`
			}
    </main>
  );
}
export function App() {
  const [browser, setBrowser] = useState(false);
  useEffect(() => { setBrowser(true); }, []);
  return browser ? <BrowserApp /> : null;
}`,
		sdk: `import "@vegakey/design-system/styles.css";
import "@vegakey/widget/styles.css";
import { getVegakeyAccountRounding, VegakeyAccountPermission } from "@vegakey/widget";
import { mountVegakeyAccountButton, mountVegakeyAccountSurface } from "@vegakey/widget/vanilla";
${setup}
${buttonTheme}
${popup ? watcher : ""}

export function mountAccount(target: HTMLElement) {
  target.setAttribute("data-vegakey-design-system", "");
  target.setAttribute("data-vegakey-theme", "${appearance}");
  let user: VegakeyEmailUser | null = null;
  let pending = true;
  let active = true;
  let revision = 0;
  let updateButton = () => {};
  const mountPanel = (element: HTMLElement, onClose: () => void) => mountVegakeyAccountSurface(element, {
    mode: "sign-in", emailAuth, appearance: "${appearance}", buttonStyle: buttonAppearance, network: "${network}",
    requestingOrigin: window.location.origin, requestingAppName: "Your app",
    security: { showSubdomains: ${showSubdomains} }, emailEnabled: ${emailEnabled},
    requestedPermissions: [VegakeyAccountPermission.UserId, VegakeyAccountPermission.Email, VegakeyAccountPermission.Name],
    onAuthenticated: (next) => { revision++; user = next; pending = false; updateButton(); onClose(); },
    onClose, onDeny: onClose,
  });
  ${
		popup
			? `if (window.location.pathname === "/account") {
    const panel = mountPanel(target, () => {
      window.opener?.postMessage("vegakey-account-updated", window.location.origin);
      window.close();
    });
    return { destroy() { active = false; revision++; panel.destroy(); } };
  }`
			: ""
	}
  const error = document.createElement("p");
  error.setAttribute("role", "alert");
  const showError = (cause: unknown) => { if (active) error.textContent = String(cause); };
  const refresh = async () => {
    const current = ++revision;
    try { const next = await emailAuth.getSession(); if (active && current === revision) user = next; }
    catch (cause) { if (active && current === revision) showError(cause); }
    finally { if (active && current === revision) { pending = false; updateButton(); } }
  };
  ${
		popup
			? `const watcher = watchAccountPopup(showError, refresh);
  const open = watcher.open;`
			: `const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", "Account");
  dialog.style.borderRadius = accountRounding.shellRadius + "px";
  target.append(dialog);
  let panel: ReturnType<typeof mountPanel> | undefined;
  let launcher: HTMLElement | null = null;
  const clearPanel = () => { panel?.destroy(); panel = undefined; };
  const close = () => { if (dialog.open) dialog.close(); clearPanel(); launcher?.focus(); };
  const cancel = (event: Event) => { event.preventDefault(); close(); };
  const dismiss = (event: MouseEvent) => { if (event.target === dialog) close(); };
  dialog.addEventListener("close", clearPanel);
  dialog.addEventListener("cancel", cancel);
  dialog.addEventListener("click", dismiss);
  const open = () => {
    if (dialog.open) return;
    launcher = document.activeElement as HTMLElement;
    panel = mountPanel(dialog, close);
    dialog.showModal();
  };`
	}
  const entry = document.createElement("span");
  target.append(error, entry);
  const buttonOptions = () => ({
    label: user ? "Sign out" : "Sign in", disabled: pending,
    showMark: ${showMark}, iconOnly: ${iconOnly}, appearance: buttonAppearance,
    onClick: () => {
      if (pending) return;
      error.textContent = "";
      if (user) {
        pending = true; revision++; updateButton();
        void Promise.resolve().then(() => signOutCookieAccount()).then(() => { if (active) { revision++; user = null; } })
          .catch(showError).finally(() => { if (active) { pending = false; updateButton(); } });
      } else { try { open(); } catch (cause) { showError(cause); } }
    },
  });
  const button = mountVegakeyAccountButton(entry, buttonOptions());
  updateButton = () => { if (active) button.update(buttonOptions()); };
  void refresh();
  return { destroy() {
    active = false; revision++;
    button.destroy(); entry.remove(); error.remove();
    ${
			popup
				? "watcher.stop();"
				: `dialog.removeEventListener("close", clearPanel);
    dialog.removeEventListener("cancel", cancel);
    dialog.removeEventListener("click", dismiss);
    if (dialog.open) dialog.close(); clearPanel(); dialog.remove();`
		}
  } };
}`,
	};
}

/** The page content, with presentation and session lifecycle owned by the host. */
function pageExamples(options: {
	mode: AccountMode;
	widgetMode: string;
	buttonTheme: string;
	network: string;
	security: VegakeyAccountSecurityOptions;
	emailEnabled: boolean;
	appearance: "light" | "dark";
}): { react: string; sdk: string } {
	const { mode, widgetMode, buttonTheme, network, security, emailEnabled, appearance } = options;
	const signIn = mode === "sign-in";
	const review = isReview(mode);
	const agent = mode === "agent-access";
	const permissions = signIn || review;
	const setup = signIn
		? 'import { emailAuth } from "./account-provider";'
		: agent
			? ""
			: clientSetup(review, review);
	const imports = `import "@vegakey/design-system/styles.css";
import "@vegakey/widget/styles.css";`;
	// Keep the two frameworks on the same page contract.
	const props: [string, string][] = [["mode", JSON.stringify(widgetMode)]];
	if (agent) props.push(["agentConnection", '{ accountUrl: "https://account.vegakey.org" }']);
	else if (!signIn) props.push(["client", "accounts"]);
	props.push(
		["appearance", JSON.stringify(appearance)],
		["buttonStyle", "buttonAppearance"],
		["network", JSON.stringify(network)],
		["requestingOrigin", "requestingOrigin"],
		["requestingAppName", '"Your app"'],
	);
	props.push(["security", `{ showSubdomains: ${security.showSubdomains === true} }`]);
	if (permissions) {
		props.push(["emailAuth", "emailAuth"]);
		props.push(["emailEnabled", String(emailEnabled)]);
		props.push([
			"requestedPermissions",
			`[VegakeyAccountPermission.UserId, VegakeyAccountPermission.Email, VegakeyAccountPermission.${signIn ? "Name" : "WalletAddress"}]`,
		]);
	}
	if (review) {
		props.push(
			["signInRequestKind", '"grant"'],
			["signInExpiresAt", "signInExpiresAt"],
			["onApproveSignIn", "approveSignIn"],
		);
	}
	if (isPayment(mode)) {
		props.push(
			["paymentRequest", "paymentRequest"],
			["onApprovePayment", "approvePayment"],
			["onDeposit", "openDeposit"],
		);
	}
	if (signIn) props.push(["onAuthenticated", "onAuthenticated"]);
	props.push(["onClose", "onClose"], ["onDeny", "onClose"]);
	const providerSetup = `${setup}${isPayment(mode) ? `\n${paymentSetup(mode)}` : ""}`;
	const widgetImports = permissions ? ", VegakeyAccountPermission" : "";
	const callbackType = signIn ? "\n  onAuthenticated: (user: VegakeyEmailUser) => void;" : "";
	return {
		react: `"use client";
${imports}
import { VegakeyAccountSurface${widgetImports}${signIn ? ", type VegakeyEmailUser" : ""} } from "@vegakey/widget";
${providerSetup}

${buttonTheme}

export function AccountPage({ requestingOrigin, onClose${signIn ? ", onAuthenticated" : ""} }: {
  requestingOrigin: string;
  onClose: () => void;${callbackType}
}) {
  return (
    <main data-vegakey-design-system data-vegakey-theme="${appearance}">
      <VegakeyAccountSurface
${props.map(([name, value]) => `        ${name}=${value.startsWith('"') ? value : `{${value}}`}`).join("\n")}
      />
    </main>
  );
}`,
		sdk: `${imports}
${permissions ? `import { VegakeyAccountPermission${signIn ? ", type VegakeyEmailUser" : ""} } from "@vegakey/widget";\n` : ""}import { mountVegakeyAccountSurface } from "@vegakey/widget/vanilla";
${providerSetup}

${buttonTheme}

export function mountAccount(target: HTMLElement, requestingOrigin: string, onClose: () => void${signIn ? ", onAuthenticated: (user: VegakeyEmailUser) => void" : ""}) {
  target.setAttribute("data-vegakey-design-system", "");
  target.setAttribute("data-vegakey-theme", "${appearance}");
  return mountVegakeyAccountSurface(target, {
${props.map(([name, value]) => `    ${name}: ${value},`).join("\n")}
  });
}`,
	};
}

export function createAccountExamples(
	mode: AccountMode,
	surface: AccountPresentation = "inline",
	buttonColor = accountButtonColor(null),
	buttonAppearance: Pick<
		VegakeyAccountLauncherAppearance,
		"radius" | "size" | "variant" | "fontWeight"
	> = {
		radius: "pill",
		size: "md",
		variant: "solid",
	},
	buttonContent: Pick<VegakeyAccountLauncherProps, "showMark" | "iconOnly"> = {},
	network: "devnet" | "localnet" | "testnet" | "mainnet" = "devnet",
	security: VegakeyAccountSecurityOptions = {},
	emailEnabled = true,
	appearance: "light" | "dark" = "light",
	detail: "page" | "app" = "app",
): {
	react: string;
	sdk: string;
	solana: string;
} {
	const signIn = isAccountExperience(mode) || isReview(mode);
	const widgetMode = signIn
		? "sign-in"
		: mode === "deposit" || mode === "receive"
			? "account"
			: isPayment(mode)
				? "payment-request"
				: mode;
	const agentConnection = mode === "agent-access";
	const showMark = buttonContent.showMark ?? true;
	const iconOnly = showMark ? (buttonContent.iconOnly ?? false) : false;
	const buttonContentProps = `showMark={${showMark}} iconOnly={${iconOnly}}`;
	const pageButtonTheme = `const buttonAppearance = {
  radius: "${buttonAppearance.radius}", size: "${buttonAppearance.size}", variant: "solid",
  fontWeight: ${buttonAppearance.fontWeight ?? 500},
  material: "${buttonColor.material}",
  theme: {
    ctaColor: "${buttonColor.color}",
    ctaForegroundColor: "${buttonColor.foreground}",
  },
} as const;`;
	const buttonTheme = `${pageButtonTheme}
const accountRounding = getVegakeyAccountRounding(buttonAppearance);`;
	if (detail === "page") {
		return {
			...pageExamples({
				mode,
				widgetMode,
				buttonTheme: pageButtonTheme,
				network,
				security,
				emailEnabled,
				appearance,
			}),
			solana: network === "localnet" ? localnetExample() : solanaExample(),
		};
	}
	if (mode === "sign-in") {
		return {
			...cookieSignInExamples({
				surface,
				buttonTheme,
				buttonContentProps,
				showMark,
				iconOnly,
				network,
				showSubdomains: security.showSubdomains === true,
				emailEnabled,
				appearance,
			}),
			solana: network === "localnet" ? localnetExample() : solanaExample(),
		};
	}
	const review = isReview(mode);
	const plainSignIn = signIn && !review;
	const setup = agentConnection ? "" : clientSetup(signIn, review);
	const presentation =
		surface === "inline"
			? `function BrowserApp() {
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const close = () => { if (dialog.current?.open) dialog.current.close(); setOpen(false); launcher.current?.focus(); };
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  return (
    <main data-vegakey-design-system data-vegakey-theme="${appearance}">
      ${agentConnection ? "" : "<VegakeyAccountsProvider client={accounts}>"}
        <AccountEntry onOpen={() => { launcher.current = document.activeElement as HTMLElement; setOpen(true); }} />
        <dialog ref={dialog} aria-label="Account" style={accountRounding.style}
          onCancel={(event) => { event.preventDefault(); close(); }} onClose={close}
          onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
          {open && <AccountPanel onClose={close} />}
        </dialog>
      ${agentConnection ? "" : "</VegakeyAccountsProvider>"}
    </main>
  );
}`
			: `function BrowserApp() {
  const [error, setError] = useState("");
  const watcher = useMemo(() => watchAccountPopup((error) => setError(String(error))), []);
  useEffect(() => () => watcher.stop(), [watcher]);
  const close = () => {
    window.opener?.postMessage("vegakey-account-updated", window.location.origin);
    window.close();
  };
  if (window.location.pathname === "/account") {
    return (
      <main data-vegakey-design-system data-vegakey-theme="${appearance}" style={accountRounding.style}>
        ${agentConnection ? "" : "<VegakeyAccountsProvider client={accounts}>"}
          <AccountPanel onClose={close} />
        ${agentConnection ? "" : "</VegakeyAccountsProvider>"}
      </main>
    );
  }
  return (
    <main data-vegakey-design-system data-vegakey-theme="${appearance}">
      ${agentConnection ? "" : "<VegakeyAccountsProvider client={accounts}>"}
        <AccountEntry onOpen={watcher.open} />
        {error && <p role="alert">{error}</p>}
      ${agentConnection ? "" : "</VegakeyAccountsProvider>"}
    </main>
  );
}`;
	return {
		sdk: `import "@vegakey/design-system/styles.css";
import "@vegakey/widget/styles.css";
import { getVegakeyAccountRounding${review ? ", VegakeyAccountPermission" : ""} } from "@vegakey/widget";
import { mountVegakeyAccountButton, mountVegakeyAccountSurface, type VegakeyAccountSurfaceMountOptions } from "@vegakey/widget/vanilla";
${setup}${isPayment(mode) ? `\n${paymentSetup(mode)}` : ""}

${buttonTheme}
${surface === "popup" ? popupLifecycle(agentConnection) : ""}

export function mountAccount(target: HTMLElement) {
  target.setAttribute("data-vegakey-design-system", "");
  target.setAttribute("data-vegakey-theme", "${appearance}");
  const mountPanel = (element: HTMLElement, onClose: () => void) => {
    const panelOptions = (): VegakeyAccountSurfaceMountOptions => {
      return {
      ${agentConnection ? 'agentConnection: { accountUrl: "https://account.vegakey.org" },' : "client: accounts,"}
      mode: "${widgetMode}",
      appearance: "${appearance}",
      buttonStyle: buttonAppearance,${network === "localnet" ? "" : `\n      network: "${network}",`}
      requestingOrigin: window.location.origin,
      requestingAppName: "Your app",
      security: { showSubdomains: ${security.showSubdomains === true} },
      emailEnabled: ${emailEnabled},${
				signIn
					? `
      emailAuth,${
				review
					? `
      signInExpiresAt,
      signInRequestKind: "grant",
      onApproveSignIn: approveSignIn,
      requestedPermissions: [
        VegakeyAccountPermission.UserId,
        VegakeyAccountPermission.Email,
        VegakeyAccountPermission.WalletAddress,
      ],`
					: "\n      onAuthenticated: onClose,"
			}`
					: ""
			}${
				isPayment(mode)
					? `
      paymentRequest,
      onApprovePayment: approvePayment,
      onDeposit: openDeposit,`
					: ""
			}
      onClose,
      onDeny: onClose,
      };
    };
    const panel = mountVegakeyAccountSurface(element, panelOptions());
    ${agentConnection ? "return panel;" : "const unsubscribe = accounts.subscribe(() => panel.update(panelOptions()));\n    return { destroy() { unsubscribe(); panel.destroy(); } };"}
  };
${
	surface === "popup"
		? `
  if (window.location.pathname === "/account") {
    const panel = mountPanel(target, () => {
      window.opener?.postMessage("vegakey-account-updated", window.location.origin);
      window.close();
    });
    return { destroy: () => panel.destroy() };
  }
  const watcher = watchAccountPopup((cause) => showError(cause));
  const open = watcher.open;`
		: `
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", "Account");
  dialog.style.borderRadius = accountRounding.shellRadius + "px";
  target.append(dialog);
  let panel: ReturnType<typeof mountPanel> | undefined;
  let launcher: HTMLElement | null = null;
  const close = () => { dialog.close(); clearPanel(); launcher?.focus(); };
  const clearPanel = () => { panel?.destroy(); panel = undefined; };
  dialog.addEventListener("close", clearPanel);
  const cancel = (event: Event) => { event.preventDefault(); close(); };
  const dismiss = (event: MouseEvent) => { if (event.target === dialog) close(); };
  dialog.addEventListener("cancel", cancel);
  dialog.addEventListener("click", dismiss);
  const open = () => {
    if (dialog.open) return;
    launcher = document.activeElement as HTMLElement;
    panel = mountPanel(dialog, close);
    dialog.showModal();
  };`
}
  const error = document.createElement("p");
  error.setAttribute("role", "alert");
  const showError = (cause: unknown) => { error.textContent = String(cause); };
  target.append(error);
  let pending = false;
  const entry = document.createElement("span");
  target.append(entry);
  const buttonOptions = () => ({
    label: ${agentConnection ? '"Connect agent"' : 'accounts.getState().session ? "Sign out" : "Sign in"'},
    showMark: ${showMark}, iconOnly: ${iconOnly},
    appearance: buttonAppearance,
    onClick: () => {
      if (pending) return;
      error.textContent = "";
      ${
				agentConnection
					? "try { open(); } catch (cause) { showError(cause); }"
					: `if (accounts.getState().session) {
        pending = true;
        try { void Promise.resolve(accounts.signOut()).catch(showError).finally(() => { pending = false; }); } catch (cause) { pending = false; showError(cause); }
      } else { try { open(); } catch (cause) { showError(cause); } }`
			}
    },
  });
  const button = mountVegakeyAccountButton(entry, buttonOptions());
  ${agentConnection ? "" : "const unsubscribe = accounts.subscribe(() => button.update(buttonOptions()));"}
  return {
    destroy() {
      ${agentConnection ? "" : "unsubscribe();"}
      button.destroy();
      entry.remove();
      error.remove();${
				surface === "inline"
					? `
      dialog.removeEventListener("close", clearPanel);
      dialog.removeEventListener("cancel", cancel);
      dialog.removeEventListener("click", dismiss);
      dialog.close();
      clearPanel();
      dialog.remove();`
					: "\n      watcher.stop();"
			}
    },
  };
}

${
	agentConnection
		? createAccountExample(mode)
		: `export async function runAccountAction(${isPayment(mode) ? "signal: AbortSignal" : ""}) {
${accountAction(mode)
	.split("\n")
	.map((line) => (line ? `  ${line}` : ""))
	.join("\n")}
}`
}`,
		solana: network === "localnet" ? localnetExample() : solanaExample(),
		react: `"use client";

import "@vegakey/design-system/styles.css";
import "@vegakey/widget/styles.css";
${agentConnection ? "" : 'import { VegakeyAccountsProvider, useVegakeyAccounts } from "@vegakey/react";'}
import { getVegakeyAccountRounding, VegakeyAccountButton, VegakeyAccountSurface${review ? ", VegakeyAccountPermission" : ""} } from "@vegakey/widget";
import { useEffect, useMemo, useRef, useState } from "react";
${setup}${isPayment(mode) ? `\n${paymentSetup(mode)}` : ""}

${buttonTheme}
${surface === "popup" ? popupLifecycle(agentConnection) : ""}

function AccountPanel({ onClose }: { onClose: () => void }) {
  ${agentConnection ? "" : "const { client } = useVegakeyAccounts();"}
  return (
    <VegakeyAccountSurface
      ${agentConnection ? 'agentConnection={{ accountUrl: "https://account.vegakey.org" }}' : "client={client}"}
      appearance="${appearance}"
      buttonStyle={buttonAppearance}${network === "localnet" ? "" : `\n      network="${network}"`}
      requestingOrigin={window.location.origin}
      security={{ showSubdomains: ${security.showSubdomains === true} }}
      emailEnabled={${emailEnabled}}
      requestingAppName="Your app"${
				review
					? `
      signInRequestKind="grant"
      onApproveSignIn={approveSignIn}
      signInExpiresAt={signInExpiresAt}
      requestedPermissions={[
        VegakeyAccountPermission.UserId,
        VegakeyAccountPermission.Email,
        VegakeyAccountPermission.WalletAddress,
      ]}`
					: ""
			}
      mode="${widgetMode}"${signIn ? `\n      emailAuth={emailAuth}` : ""}${
				isPayment(mode)
					? `
      paymentRequest={paymentRequest}
      onApprovePayment={approvePayment}
      onDeposit={openDeposit}`
					: ""
			}
${plainSignIn ? "      onAuthenticated={onClose}\n" : ""}      onClose={onClose}
      onDeny={onClose}
    />
  );
}

${
	agentConnection
		? `function AccountEntry({ onOpen }: { onOpen: () => void }) {
  return <VegakeyAccountButton label="Connect agent" ${buttonContentProps} appearance={buttonAppearance} onClick={onOpen} />;
}`
		: `function AccountEntry({ onOpen }: { onOpen: () => void }) {
  const { client, session } = useVegakeyAccounts();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
    <VegakeyAccountButton label={session ? "Sign out" : "Sign in"}
      ${buttonContentProps} appearance={buttonAppearance}
      onClick={() => {
        if (pending) return;
        setError("");
        if (session) {
          setPending(true);
          void Promise.resolve().then(() => client.signOut()).catch((cause) => setError(String(cause))).finally(() => setPending(false));
        } else { try { onOpen(); } catch (cause) { setError(String(cause)); } }
      }} />
    {error && <p role="alert">{error}</p>}
    </>
  );
}
`
}

${presentation}

export function App() {
  const [browser, setBrowser] = useState(false);
  useEffect(() => { setBrowser(true); }, []);
  return browser ? <BrowserApp /> : null;
}`,
	};
}
