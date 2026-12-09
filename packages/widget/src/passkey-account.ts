import type { VegakeyEmailUser } from "./accounts-email";
import {
	performAccountPasskeyCreation,
	finishAccountPasskeyWallet,
	confirmAccountPasskeyEnrollment,
} from "./email-passkey";

/** Creates cookie identity only. The host must explicitly approve and connect the wallet. */
export async function registerPasskeyAccount(
	{ signal: signupSignal }: { signal: AbortSignal },
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<{ user: VegakeyEmailUser; credentialId: string }> {
	const enrollment = await performAccountPasskeyCreation({ signal: signupSignal }, fetcher, true);
	return {
		user: await confirmAccountPasskeyEnrollment(enrollment, signupSignal, fetcher),
		credentialId: enrollment.credentialId,
	};
}

/** Explicit signup finishes the wallet with the exact newly enrolled device key. */
export async function createPasskeyAccount(
	{ signal }: { signal: AbortSignal },
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<VegakeyEmailUser> {
	const enrollment = await performAccountPasskeyCreation({ signal }, fetcher, true);
	return finishAccountPasskeyWallet(enrollment, signal, fetcher);
}
