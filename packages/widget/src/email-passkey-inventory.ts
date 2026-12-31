import type { VegakeyEmailUser } from "./accounts-email";
import {
	isVegakeyEmailUser,
	readAccountIdentitySession,
	sameVegakeyAccount,
} from "./account-identity";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Checks server enrollment for the exact cookie account, independently of device availability. */
export async function hasEmailAccountPasskey(
	{ signal, expectedIdentity }: { signal: AbortSignal; expectedIdentity: VegakeyEmailUser },
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<boolean> {
	const accountChanged = "Your account changed. Sign in again before checking your passkeys.";
	const unavailable = "Your saved passkeys could not be checked. Try again or choose Not now.";
	signal.throwIfAborted();
	if (!isVegakeyEmailUser(expectedIdentity, true)) throw new Error(accountChanged);

	async function request(path: string): Promise<unknown> {
		signal.throwIfAborted();
		let response: Response;
		try {
			response = await fetcher(`/api/v1/account/${path}`, {
				credentials: "include",
				referrerPolicy: "same-origin",
				cache: "no-store",
				method: "GET",
				headers: { accept: "application/json" },
				signal,
			});
		} catch {
			signal.throwIfAborted();
			throw new Error(unavailable);
		}
		signal.throwIfAborted();
		if (!response.ok) throw new Error(unavailable);
		const value: unknown = await response.json().catch(() => null);
		signal.throwIfAborted();
		return value;
	}

	async function confirmAccount() {
		const value = await request("session");
		const user = readAccountIdentitySession(value);
		if (!user || !sameVegakeyAccount(user, expectedIdentity)) throw new Error(accountChanged);
	}

	await confirmAccount();
	const value = await request("passkeys");
	if (
		!Array.isArray(value) ||
		!value.every((key) => record(key) && typeof key.id === "string" && Boolean(key.id.trim())) ||
		new Set(value.map((key) => key.id)).size !== value.length
	)
		throw new Error(unavailable);
	await confirmAccount();
	return value.length > 0;
}
