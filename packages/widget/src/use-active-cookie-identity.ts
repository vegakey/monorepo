import { useMemo, useSyncExternalStore } from "react";
import type { VegakeyEmailUser } from "./accounts-email";
import { isActiveVegakeyEmailUser, watchAccountSessionExpiry } from "./account-identity";

const serverSnapshot = () => undefined;

/** Each identity snapshot owns its expiry subscription, including replacement cleanup. */
export function useActiveCookieIdentity(user: VegakeyEmailUser | null | undefined) {
	const store = useMemo(() => {
		let expired = !isActiveVegakeyEmailUser(user);
		return {
			getSnapshot() {
				if (!isActiveVegakeyEmailUser(user)) expired = true;
				return expired ? undefined : (user ?? undefined);
			},
			subscribe(listener: () => void) {
				return watchAccountSessionExpiry(user, () => {
					expired = true;
					listener();
				});
			},
		};
	}, [user]);
	return useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
}
