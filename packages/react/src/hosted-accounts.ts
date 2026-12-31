import type { VegakeyHostedSession, VegakeyHostedState } from "@vegakey/sdk/hosted";
import {
	createContext,
	createElement,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useSyncExternalStore,
} from "react";

type HostedClient = VegakeyHostedSession;
const HostedAccountsContext = createContext<HostedClient | null>(null);
const SERVER_STATE: VegakeyHostedState = Object.freeze({
	session: null,
	operation: null,
	closed: false,
});

export interface VegakeyHostedAccountsProviderProps {
	client: HostedClient;
	children: ReactNode;
	/** Restore the backend session without opening a passkey prompt. */
	restoreOnMount?: boolean | undefined;
}

/** The application owns the client. Unmounting never revokes the provider session. */
export function VegakeyHostedAccountsProvider({
	client,
	children,
	restoreOnMount = true,
}: VegakeyHostedAccountsProviderProps) {
	useEffect(() => {
		const state = client.getState();
		if (!restoreOnMount || state.session || state.operation || state.closed || state.isRestoring)
			return;
		// The caller owns the client. Failed restoration leaves sign-in available.
		void client.restore().catch(() => {});
	}, [client, restoreOnMount]);
	return createElement(HostedAccountsContext.Provider, { value: client }, children);
}

export function useVegakeyHostedAccounts(): VegakeyHostedState & { client: HostedClient } {
	const client = useContext(HostedAccountsContext);
	if (!client) {
		throw new Error("useVegakeyHostedAccounts requires VegakeyHostedAccountsProvider.");
	}
	const subscribe = useCallback(
		(listener: () => void) =>
			client.getState().closed ? () => undefined : client.subscribe(listener),
		[client],
	);
	const snapshot = useCallback(() => client.getState(), [client]);
	const state = useSyncExternalStore(subscribe, snapshot, () => SERVER_STATE);
	return { ...state, client };
}
