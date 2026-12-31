function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface AccountWalletAssertionJSON {
	id: string;
	rawId: string;
	type: "public-key";
	response: {
		authenticatorData: string;
		clientDataJSON: string;
		signature: string;
		userHandle?: string;
	};
	clientExtensionResults: Record<string, unknown>;
}

/** Uses an enrolled wallet credential. Wallet setup never creates a replacement key. */
export async function performAccountWalletAssertion(
	options: unknown,
	{ signal }: { signal: AbortSignal },
): Promise<AccountWalletAssertionJSON> {
	signal.throwIfAborted();
	if (
		!globalThis.isSecureContext ||
		typeof PublicKeyCredential === "undefined" ||
		typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function" ||
		typeof navigator === "undefined" ||
		typeof navigator.credentials?.get !== "function"
	) {
		throw new Error(
			"Use a browser with passkey support on HTTPS or localhost to open your wallet.",
		);
	}
	if (
		!record(options) ||
		typeof options.challenge !== "string" ||
		!options.challenge ||
		typeof options.rpId !== "string" ||
		!options.rpId ||
		!Array.isArray(options.allowCredentials) ||
		options.allowCredentials.length === 0 ||
		options.allowCredentials.some(
			(key) => !record(key) || key.type !== "public-key" || typeof key.id !== "string" || !key.id,
		)
	) {
		throw new Error("The account service returned invalid wallet passkey options. Try again.");
	}
	let publicKey: PublicKeyCredentialRequestOptions;
	try {
		publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
			options as unknown as PublicKeyCredentialRequestOptionsJSON,
		);
	} catch (cause) {
		throw new Error("The account service returned invalid wallet passkey options. Try again.", {
			cause,
		});
	}
	publicKey.userVerification = "required";
	let credential: Credential | null;
	try {
		credential = await navigator.credentials.get({ publicKey, signal });
	} catch (cause) {
		signal.throwIfAborted();
		if (record(cause) && (cause.name === "NotAllowedError" || cause.name === "AbortError")) {
			throw new Error("Wallet approval was cancelled. Try again when you are ready.", { cause });
		}
		throw new Error("Your wallet passkey could not approve this request. Try again.", { cause });
	}
	signal.throwIfAborted();
	if (!(credential instanceof PublicKeyCredential) || typeof credential.toJSON !== "function") {
		throw new Error("Your browser returned no wallet passkey approval. Try again.");
	}
	const response = credential.toJSON();
	const assertion = record(response) && record(response.response) ? response.response : null;
	if (
		!record(response) ||
		response.type !== "public-key" ||
		typeof response.id !== "string" ||
		!options.allowCredentials.some((key) => key.id === response.id) ||
		!assertion ||
		!["authenticatorData", "clientDataJSON", "signature"].every(
			(field) => typeof assertion[field] === "string" && assertion[field],
		)
	) {
		throw new Error("Your browser returned an invalid wallet passkey approval. Try again.");
	}
	return response as unknown as AccountWalletAssertionJSON;
}
