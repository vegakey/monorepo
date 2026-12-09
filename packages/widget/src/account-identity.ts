import type { VegakeyEmailUser } from "./accounts-email";

/** Legacy email adapters may omit id. Cookie service responses must include it. */
export function isVegakeyEmailUser(value: unknown, requireId = false): value is VegakeyEmailUser {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const user = value as Record<string, unknown>;
	const hasId = typeof user.id === "string" && Boolean(user.id.trim());
	return (
		typeof user.name === "string" &&
		(user.sessionExpiresAt === undefined || validSessionExpiry(user.sessionExpiresAt)) &&
		(!requireId || hasId) &&
		(user.id === undefined || hasId) &&
		((typeof user.email === "string" && Boolean(user.email.trim())) ||
			(user.email === null && hasId))
	);
}

function validSessionExpiry(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value > 0 &&
		value <= 8_640_000_000_000_000
	);
}

/** Custom identity adapters may omit the deadline. Built-in services always supply it. */
export function isActiveVegakeyEmailUser(
	value: unknown,
	now = Date.now(),
): value is VegakeyEmailUser {
	return (
		isVegakeyEmailUser(value) &&
		(value.sessionExpiresAt === undefined || value.sessionExpiresAt > now)
	);
}

/** Read the server's exact identity deadline rather than deriving one in the browser. */
export function readAccountIdentitySession(value: unknown): VegakeyEmailUser | null {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new Error("Your signed-in account could not be confirmed. Try again.");
	const session = value as Record<string, unknown>;
	if (session.user === null) return null;
	if (!isVegakeyEmailUser(session.user, true) || !validSessionExpiry(session.expiresAt))
		throw new Error("Your signed-in account expiry could not be confirmed. Sign in again.");
	if (session.expiresAt <= Date.now()) return null;
	return { ...session.user, sessionExpiresAt: session.expiresAt };
}

/** Expire display identity locally without revoking another cookie or an on-chain grant. */
export function watchAccountSessionExpiry(
	user: VegakeyEmailUser | null | undefined,
	onExpire: () => void,
): () => void {
	const expiresAt = user?.sessionExpiresAt;
	if (expiresAt === undefined) return () => {};
	// A backward wall-clock adjustment must not extend an already observed lifetime.
	const initialRemaining = expiresAt - Date.now();
	const monotonicStart = typeof performance !== "undefined" ? performance.now() : undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let active = true;
	function check() {
		if (!active) return;
		clearTimeout(timer);
		const remaining = Math.min(
			expiresAt! - Date.now(),
			monotonicStart === undefined
				? initialRemaining
				: initialRemaining - Math.max(0, performance.now() - monotonicStart),
		);
		if (!validSessionExpiry(expiresAt) || remaining <= 0) {
			active = false;
			onExpire();
		} else timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
	}
	check();
	if (typeof window !== "undefined") {
		window.addEventListener("focus", check);
		window.addEventListener("pageshow", check);
		document.addEventListener("visibilitychange", check);
	}
	return () => {
		active = false;
		clearTimeout(timer);
		if (typeof window !== "undefined") {
			window.removeEventListener("focus", check);
			window.removeEventListener("pageshow", check);
			document.removeEventListener("visibilitychange", check);
		}
	};
}

/** Once either identity has an id, both must carry the same stable id. */
export function sameVegakeyAccount(first: VegakeyEmailUser, second: VegakeyEmailUser): boolean {
	if (first.id !== undefined || second.id !== undefined)
		return Boolean(first.id) && first.id === second.id;
	return (
		typeof first.email === "string" &&
		typeof second.email === "string" &&
		first.email.trim().toLowerCase() === second.email.trim().toLowerCase()
	);
}
