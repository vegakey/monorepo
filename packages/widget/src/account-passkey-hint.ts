import { rememberAccount } from "./account-hint";

const STORAGE_KEY = "vegakey:account-passkey-known:v1";
let remembered = false;

/** An origin-local routing hint, never proof of identity or credential availability. */
export function hasRememberedAccountPasskey(): boolean {
	if (remembered) return true;
	try {
		return globalThis.localStorage.getItem(STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

/** Called only after trusted passkey verification. Intentionally survives sign-out. */
export function rememberAccountPasskey(): void {
	rememberAccount();
	remembered = true;
	try {
		globalThis.localStorage.setItem(STORAGE_KEY, "1");
	} catch {
		// Keep the hint for this module lifetime when browser storage is unavailable.
	}
}
