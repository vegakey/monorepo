import { VEGAKEY_WORLD_MARK } from "@vegakey/design-system";

const DEFAULT_STYLESHEET = "/assets/vegakey-design-system.css";

const VEGAKEY_WORLD_MARK_HTML = `<svg aria-hidden="true" class="vegakey-mark" data-vegakey-world-mark="" fill="none" focusable="false" height="24" viewBox="${VEGAKEY_WORLD_MARK.viewBox}" width="24" xmlns="http://www.w3.org/2000/svg">
${VEGAKEY_WORLD_MARK.paths.map((path) => `        <path d="${path}" fill="currentColor"></path>`).join("\n")}
      </svg>`;

export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => {
		switch (character) {
			case "&":
				return "&amp;";
			case "<":
				return "&lt;";
			case ">":
				return "&gt;";
			case '"':
				return "&quot;";
			case "'":
				return "&#39;";
			default:
				return character;
		}
	});
}

function safeApplicationPath(value: string, label: string): string {
	if (!value.startsWith("/") || value.startsWith("//") || /[\r\n]/.test(value)) {
		throw new TypeError(`${label} must be a same-origin application path`);
	}
	return value;
}

function hiddenInput(name: string, value: string | undefined): string {
	if (value === undefined) return "";
	return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

function pageShell(options: {
	title: string;
	eyebrow: string;
	body: string;
	stylesheetHref?: string;
}): string {
	const stylesheetHref = safeApplicationPath(
		options.stylesheetHref ?? DEFAULT_STYLESHEET,
		"stylesheetHref",
	);
	const brand = `<div class="vegakey-brand">${VEGAKEY_WORLD_MARK_HTML}<span>Vegakey</span></div>`;

	return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'">
    <title>${escapeHtml(options.title)} · Vegakey</title>
    <link rel="stylesheet" href="${escapeHtml(stylesheetHref)}">
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: var(--vegakey-space-2, 16px);
        color: var(--vegakey-neutral-1000, #111114);
        background: var(--vegakey-neutral-0, #f8fafa);
        font: 15px/24px "Inter Variable", Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .vegakey-shell {
        width: min(100%, 448px);
        padding: var(--vegakey-space-4, 32px);
        border: var(--vegakey-border-width, .5px) solid var(--vegakey-border-subtle-on-light, rgb(17 17 20 / 8%));
        border-radius: var(--vegakey-radius-xxl, 32px);
        background: #fff;
        box-shadow: 0 1px 2px rgb(17 17 20 / 4%), 0 16px 48px -16px rgb(17 17 20 / 24%);
      }
      .vegakey-brand { display: flex; align-items: center; gap: var(--vegakey-space-1, 8px); margin-bottom: var(--vegakey-space-4, 32px); font-weight: 700; }
      .vegakey-mark { width: 24px; height: 24px; flex: none; color: var(--vegakey-neutral-1000, #111114); }
      .vegakey-eyebrow { margin: 0 0 var(--vegakey-space-1, 8px); color: var(--vegakey-neutral-600, #4f5052); font-family: "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif; font-size: 13px; font-weight: 500; line-height: 16px; letter-spacing: normal; text-transform: none; }
      h1 { margin: 0 0 var(--vegakey-space-2, 16px); font-size: 28px; line-height: 32px; letter-spacing: -.025em; }
      .vegakey-intro { margin: 0 0 var(--vegakey-space-3, 24px); color: var(--vegakey-neutral-600, #4f5052); }
      .vegakey-form, .vegakey-stack { display: grid; gap: var(--vegakey-space-2, 16px); }
      .vegakey-field { display: grid; gap: var(--vegakey-space-1, 8px); font-weight: 600; }
      input, select {
        width: 100%; min-height: 48px; padding: 0 var(--vegakey-space-2, 16px);
        border: var(--vegakey-control-border-width, 1px) solid var(--vegakey-border-strong-on-light, rgb(17 17 20 / 14%));
        border-radius: var(--vegakey-radius-sm, 8px); background: #fff; color: inherit; font: inherit;
      }
      input:focus-visible, select:focus-visible, button:focus-visible { outline: 2px solid var(--vegakey-neutral-1000, #111114); outline-offset: 2px; }
      button {
        min-height: 48px; padding: 0 var(--vegakey-space-3, 24px); border: 1px solid var(--vegakey-neutral-1000, #111114);
        border-radius: var(--vegakey-radius-sm, 8px); background: var(--vegakey-neutral-1000, #111114); color: #fff; font: inherit; font-weight: 700; cursor: pointer;
      }
      button.secondary { background: #fff; color: var(--vegakey-neutral-1000, #111114); }
      .vegakey-actions { display: grid; grid-template-columns: 1fr 1fr; gap: var(--vegakey-space-2, 16px); }
      .vegakey-card { padding: var(--vegakey-space-2, 16px); border: var(--vegakey-border-width, .5px) solid var(--vegakey-border-subtle-on-light, rgb(17 17 20 / 8%)); border-radius: var(--vegakey-radius-md, 16px); background: var(--vegakey-neutral-0, #f8fafa); }
      .vegakey-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--vegakey-space-2, 16px); }
      .vegakey-row { display: flex; justify-content: space-between; gap: var(--vegakey-space-2, 16px); }
      .vegakey-muted { margin: 0; color: var(--vegakey-neutral-600, #4f5052); font-size: 13px; line-height: 20px; }
      .vegakey-amount { font-variant-numeric: tabular-nums; font-weight: 700; }
      .vegakey-alert { margin: 0 0 var(--vegakey-space-2, 16px); padding: var(--vegakey-space-2, 16px); border-radius: var(--vegakey-radius-sm, 8px); background: #fff4f2; color: #8f241c; line-height: 20px; }
      @media (prefers-reduced-motion: reduce) { *, *::before, *::after { scroll-behavior: auto !important; } }
      @media (forced-colors: active) { .vegakey-shell, .vegakey-card { border: 1px solid CanvasText; } }
    </style>
  </head>
  <body>
    <main class="vegakey-shell" data-vegakey-design-system>
      ${brand}
      <p class="vegakey-eyebrow">${escapeHtml(options.eyebrow)}</p>
      ${options.body}
    </main>
  </body>
</html>`;
}

export interface SignInPageOptions {
	formAction?: string;
	email?: string;
	returnTo?: string;
	csrfToken?: string;
	error?: string;
	stylesheetHref?: string;
}

export function renderSignInPage(options: SignInPageOptions = {}): string {
	const formAction = safeApplicationPath(options.formAction ?? "/auth/sign-in", "formAction");
	const alert = options.error
		? `<p class="vegakey-alert" role="alert">${escapeHtml(options.error)}</p>`
		: "";
	const body = `<h1>Sign in to continue</h1>
      <p class="vegakey-intro">Sign in to review the access requested by this application.</p>
      ${alert}
      <form class="vegakey-form" method="post" action="${escapeHtml(formAction)}">
        ${hiddenInput("returnTo", options.returnTo)}
        ${hiddenInput("csrfToken", options.csrfToken)}
        <label class="vegakey-field">Email
          <input name="email" type="email" value="${escapeHtml(options.email ?? "")}" autocomplete="email" required>
        </label>
        <label class="vegakey-field">Password
          <input name="password" type="password" autocomplete="current-password" required>
        </label>
        <button type="submit">Sign in</button>
      </form>`;

	return pageShell({
		title: "Sign in",
		eyebrow: "Your account",
		body,
		...(options.stylesheetHref ? { stylesheetHref: options.stylesheetHref } : {}),
	});
}

const SCOPE_LABELS: Readonly<Record<string, string>> = {
	openid: "Identify your Vegakey account",
	profile: "Read your account name",
	email: "Read your account email",
	offline_access: "Continue while you are away",
};

export interface ConsentPageOptions {
	/** Signed OAuth query passed to the consent page by Better Auth 1.6.23. */
	oauthQuery: string;
	clientName: string;
	scopes: readonly string[];
	formAction?: string;
	csrfToken?: string;
	stylesheetHref?: string;
}

export function renderConsentPage(options: ConsentPageOptions): string {
	const formAction = safeApplicationPath(options.formAction ?? "/auth/consent", "formAction");
	const scopes = options.scopes
		.map((scope) => `<li>${escapeHtml(SCOPE_LABELS[scope] ?? scope)}</li>`)
		.join("");
	const body = `<h1>Allow ${escapeHtml(options.clientName)}?</h1>
      <p class="vegakey-intro">This application is asking to access your Vegakey account. Review the requested permissions.</p>
      <div class="vegakey-card"><ul class="vegakey-list">${scopes}</ul></div>
      <form class="vegakey-form" method="post" action="${escapeHtml(formAction)}">
        ${hiddenInput("oauth_query", options.oauthQuery)}
        ${hiddenInput("csrfToken", options.csrfToken)}
        <div class="vegakey-actions">
          <button class="secondary" type="submit" name="accept" value="false">Cancel</button>
          <button type="submit" name="accept" value="true">Allow</button>
        </div>
      </form>`;

	return pageShell({
		title: "Authorize agent",
		eyebrow: "Agent access",
		body,
		...(options.stylesheetHref ? { stylesheetHref: options.stylesheetHref } : {}),
	});
}
