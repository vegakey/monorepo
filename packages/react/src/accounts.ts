import {
	createVegakeyAccountClient,
	type VegakeyAccountClient,
	type VegakeyAccountState,
	type VegakeyAccountClientOptions,
} from "@vegakey/sdk/accounts";
import { useAction } from "./action";
import {
	createContext,
	createElement,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useSyncExternalStore,
	useState,
} from "react";

const AccountsContext = createContext<VegakeyAccountClient | null>(null);
const SERVER_STATE: VegakeyAccountState = Object.freeze({ status: "signed-out", session: null });

export interface VegakeyAccountsProviderProps {
	children: ReactNode;
	client: VegakeyAccountClient;
	/** Restore the provider's live session without opening a passkey prompt. */
	restoreOnMount?: boolean | undefined;
}

/** The caller owns client lifetime. Unmounting never signs out or closes the client. */
export function VegakeyAccountsProvider({
	children,
	client,
	restoreOnMount = true,
}: VegakeyAccountsProviderProps) {
	useEffect(() => {
		if (!restoreOnMount || client.getState().status !== "signed-out") return;
		// The caller owns the client. A failed silent restore leaves sign-in available.
		void client.restore().catch(() => {});
	}, [client, restoreOnMount]);
	return createElement(AccountsContext.Provider, { value: client }, children);
}

export function useVegakeyAccounts(): VegakeyAccountState & { client: VegakeyAccountClient } {
	const client = useContext(AccountsContext);
	if (!client) throw new Error("useVegakeyAccounts must be used inside a VegakeyAccountsProvider.");
	const subscribe = useCallback(
		(listener: () => void) => {
			// A closed client has a final snapshot and no further updates.
			if (client.getState().status === "closed") return () => undefined;
			return client.subscribe(listener);
		},
		[client],
	);
	const snapshot = useCallback(() => client.getState(), [client]);
	const state = useSyncExternalStore(subscribe, snapshot, () => SERVER_STATE);
	return { ...state, client };
}

/** Creates clients only after commit. Memoize options to retain the same lifetime.
 * Null during SSR and the first render. Cleanup closes only this hook's client.
 */
export function useCreateVegakeyAccountClient(
	options: VegakeyAccountClientOptions,
): VegakeyAccountClient | null {
	const [owned, setOwned] = useState<{
		options: VegakeyAccountClientOptions;
		client: VegakeyAccountClient;
	} | null>(null);
	useEffect(() => {
		const client = createVegakeyAccountClient(options);
		setOwned({ options, client });
		return () => client.close();
	}, [options]);
	return owned?.options === options ? owned.client : null;
}

export function useSignIn() {
	const { client } = useVegakeyAccounts();
	const run = useCallback(() => client.signIn(), [client]);
	const action = useAction(client, run);
	return { ...action, signIn: action.execute };
}
export function useCreateAccount() {
	const { client } = useVegakeyAccounts();
	const run = useCallback(() => client.createAccount(), [client]);
	const action = useAction(client, run);
	return { ...action, createAccount: action.execute };
}
export function useSignOut() {
	const { client } = useVegakeyAccounts();
	const run = useCallback(() => client.signOut(), [client]);
	const action = useAction(client, run);
	return { ...action, signOut: action.execute };
}

export type { VegakeyAction } from "./action";
