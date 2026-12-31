import { createVegakeyAccounts, createHostedTransport } from "@vegakey/sdk/hosted";

export async function attachHostedBrowser(
	deployment: {
		appId: string;
		accountOrigin: string;
		appOrigin: string;
		presentation: "popup" | "redirect";
	},
	ui: {
		signIn: HTMLButtonElement;
		prepare: HTMLButtonElement;
		approve: HTMLButtonElement;
		finish: HTMLButtonElement;
		signOut: HTMLButtonElement;
		status: HTMLElement;
	},
) {
	const boot = await fetch("/api/bootstrap", {
		method: "POST",
		credentials: "same-origin",
		headers: { "X-App-Requested-With": "app" },
	});
	if (!boot.ok) throw new Error("Browser session could not be created");
	const { csrfToken } = (await boot.json()) as { csrfToken: string };
	const csrfFetch: typeof fetch = (input, init) => {
		const headers = new Headers(init?.headers);
		if (!["GET", "HEAD"].includes(init?.method ?? "GET")) headers.set("X-CSRF-Token", csrfToken);
		return fetch(input, { ...init, headers, credentials: "same-origin" });
	};
	const options = {
		appId: deployment.appId,
		accountOrigin: deployment.accountOrigin,
		backendUrl: "/api/vegakey",
		presentation: deployment.presentation,
		returnUri: `${deployment.appOrigin}/vegakey/callback`,
	};
	const accounts = createVegakeyAccounts({
		...options,
		transport: createHostedTransport({ ...options, fetch: csrfFetch }),
	});
	const lifecycle = new AbortController();
	let active = true;
	let epoch = 0;
	let signingOut = false;
	const live = (at: number) => active && at === epoch;
	const dispose = () => {
		active = false;
		epoch++;
		lifecycle.abort();
		accounts.close();
	};
	async function post(path: string) {
		const response = await csrfFetch(path, { method: "POST", signal: lifecycle.signal });
		if (!response.ok)
			throw new Error(`Request failed (${response.status}); retry or sign in again`);
		return response.json();
	}
	const showError = (at: number) => (error: unknown) => {
		if (live(at)) ui.status.textContent = error instanceof Error ? error.message : "Request failed";
	};
	let requestId: string | undefined;
	ui.approve.disabled = true;
	// Run this on the ordinary page AND /vegakey/callback before accepting clicks.
	try {
		const restored = await accounts.restore();
		ui.status.textContent = restored ? `Signed in as ${restored.subject}` : "Sign in to continue";
	} catch (error) {
		dispose();
		throw error;
	}
	ui.signIn.addEventListener(
		"click",
		() => {
			if (signingOut) return;
			const at = epoch;
			// No await before this call: popup creation needs the click's activation.
			void accounts
				.signIn()
				.then((result) => {
					if (live(at) && !("status" in result))
						ui.status.textContent = `Signed in as ${result.subject}`;
				})
				.catch(showError(at));
		},
		{ signal: lifecycle.signal },
	);
	ui.prepare.addEventListener(
		"click",
		() => {
			if (signingOut) return;
			const at = epoch;
			void post("/api/terms/request")
				.then((request: { id: string }) => {
					if (!live(at)) return;
					requestId = request.id;
					ui.approve.disabled = false;
					ui.status.textContent = "Ready to approve terms version 3";
				})
				.catch(showError(at));
		},
		{ signal: lifecycle.signal },
	);
	ui.approve.addEventListener(
		"click",
		() => {
			if (signingOut || !requestId) return;
			const at = epoch;
			void accounts.messages
				.sign({ requestId })
				.then(async (result) => {
					if (!live(at) || "status" in result) return;
					await post("/api/terms/consume");
					if (live(at)) ui.status.textContent = "Terms accepted";
				})
				.catch(showError(at));
		},
		{ signal: lifecycle.signal },
	);
	// Also usable after redirect restoration or a lost consume response.
	ui.finish.addEventListener(
		"click",
		() => {
			if (signingOut) return;
			const at = epoch;
			void post("/api/terms/consume")
				.then(() => {
					if (live(at)) ui.status.textContent = "Terms accepted";
				})
				.catch(showError(at));
		},
		{ signal: lifecycle.signal },
	);
	ui.signOut.addEventListener(
		"click",
		() => {
			if (signingOut) return;
			signingOut = true;
			const at = ++epoch;
			requestId = undefined;
			ui.approve.disabled = true;
			ui.signIn.disabled = true;
			accounts.close();
			void post("/api/logout")
				.then((result: { remoteRevoked: boolean }) => {
					if (!live(at)) return;
					ui.status.textContent = result.remoteRevoked
						? "Signed out"
						: "Signed out locally; remote revocation unconfirmed";
					// The browser cookie and CSRF token were retired. Bootstrap again on reload.
				})
				.catch(showError(at));
		},
		{ signal: lifecycle.signal },
	);
	return dispose;
}
