import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EmailAuthAdapter, VegakeyEmailUser } from "./accounts-email";
import { isActiveVegakeyEmailUser } from "./account-identity";
import { useActiveCookieIdentity } from "./use-active-cookie-identity";
import { rememberAccount, restoreRememberedAccount } from "./account-hint";

/** Restores review identity only. Explicit approval still reconfirms the cookie. */
export function useCookieAccountSession(adapter: EmailAuthAdapter | undefined, enabled: boolean) {
	const owner = useMemo(
		() => ({}),
		[adapter, adapter?.getSession, adapter?.getSessionSnapshot, adapter?.restoreSession, enabled],
	);
	const snapshot = useMemo(() => {
		if (!enabled) return undefined;
		try {
			const user = adapter?.getSessionSnapshot?.();
			return user === null || isActiveVegakeyEmailUser(user) ? user : undefined;
		} catch {
			return undefined;
		}
	}, [adapter, enabled, owner]);
	const [result, setResult] = useState<{
		owner: object;
		status: "empty" | "restored" | "claimed";
		user?: VegakeyEmailUser;
	} | null>(null);
	const pending = useRef<AbortController | null>(null);
	useEffect(() => {
		if (!enabled || !adapter) return;
		const controller = new AbortController();
		pending.current = controller;
		void Promise.resolve()
			.then(() => {
				void restoreRememberedAccount();
				if (!controller.signal.aborted)
					return adapter.restoreSession ? adapter.restoreSession() : adapter.getSession();
				return undefined;
			})
			.then((user) => {
				if (controller.signal.aborted) return;
				if (isActiveVegakeyEmailUser(user)) {
					rememberAccount();
					setResult({ owner, status: "restored", user });
				} else setResult({ owner, status: "empty" });
			})
			.catch(() => {
				if (!controller.signal.aborted) setResult({ owner, status: "empty" });
			});
		return () => {
			controller.abort();
			if (pending.current === controller) pending.current = null;
		};
	}, [adapter, enabled, owner]);
	const claim = useCallback(() => {
		pending.current?.abort();
		setResult({ owner, status: "claimed" });
	}, [owner]);
	const current = result?.owner === owner ? result : null;
	const user = useActiveCookieIdentity(enabled ? (current ? current.user : snapshot) : undefined);
	return {
		claim,
		user,
		checking: Boolean(enabled && adapter && !current && snapshot === undefined),
		allowImmediateSignIn:
			!enabled || current?.status === "empty" || (current?.status === "restored" && !user),
	};
}
