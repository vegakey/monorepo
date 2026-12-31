export interface ApprovalHostCompletion {
	flowId: string;
	code: string;
	state: string;
	origin: string;
	returnUri: string;
	presentation: "popup" | "redirect";
}

/** Native WebAuthn runs only on this trusted account page and always requests UV. */
export async function performApprovalPasskey(
	mode: "register" | "authenticate",
	options: unknown,
): Promise<unknown> {
	if (!globalThis.isSecureContext || typeof PublicKeyCredential === "undefined") {
		throw new Error("Passkeys require a supported browser on a secure connection.");
	}
	let credential: Credential | null;
	if (mode === "register") {
		if (typeof PublicKeyCredential.parseCreationOptionsFromJSON !== "function") {
			throw new Error("This browser does not support the required passkey format.");
		}
		const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(
			options as PublicKeyCredentialCreationOptionsJSON,
		);
		publicKey.authenticatorSelection = {
			...publicKey.authenticatorSelection,
			residentKey: "required",
			userVerification: "required",
		};
		credential = await navigator.credentials.create({ publicKey });
	} else {
		if (typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function") {
			throw new Error("This browser does not support the required passkey format.");
		}
		const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
			options as PublicKeyCredentialRequestOptionsJSON,
		);
		publicKey.userVerification = "required";
		credential = await navigator.credentials.get({ publicKey });
	}
	if (!(credential instanceof PublicKeyCredential))
		throw new Error("The passkey request did not complete.");
	return credential.toJSON();
}

/** Completion facts must come from the authenticated service, never the page query. */
export function finishApprovalHost(
	completion: ApprovalHostCompletion,
	browser: Window = window,
): void {
	const target = new URL(completion.returnUri);
	if (
		target.origin !== completion.origin ||
		target.username ||
		target.password ||
		!completion.code ||
		!completion.state ||
		!completion.flowId ||
		(target.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname))
	) {
		throw new Error("The approval return address is invalid.");
	}
	if (completion.presentation === "popup") {
		if (!browser.opener)
			throw new Error(
				"The requesting window is no longer available. Return to the app to check this request.",
			);
		browser.opener.postMessage(
			{
				type: "vegakey:accounts:result",
				flowId: completion.flowId,
				code: completion.code,
				state: completion.state,
			},
			completion.origin,
		);
	} else {
		target.searchParams.set("flowId", completion.flowId);
		target.searchParams.set("code", completion.code);
		target.searchParams.set("state", completion.state);
		browser.location.replace(target.href);
	}
}
