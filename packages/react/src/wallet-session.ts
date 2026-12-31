import type {
	createVegakeyWalletSessionClient,
	NativeWalletSessionState,
} from "@vegakey/sdk/wallet-session";
import {
	createContext,
	createElement,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useSyncExternalStore,
} from "react";
import { useAction, type VegakeyAction } from "./action";

export type VegakeyWalletSessionClient = ReturnType<typeof createVegakeyWalletSessionClient>;
type RestoreData = Awaited<ReturnType<VegakeyWalletSessionClient["restore"]>>;
const Context = createContext<{
	client: VegakeyWalletSessionClient;
	restoration: VegakeyAction<[], RestoreData>;
} | null>(null);
const SERVER_STATE: NativeWalletSessionState = Object.freeze({
	status: "disconnected",
	closed: false,
});
const restorations = new WeakMap<VegakeyWalletSessionClient, Promise<unknown>>();
export interface VegakeyWalletSessionProviderProps {
	client: VegakeyWalletSessionClient;
	children: ReactNode;
	/** Optional read-only restoration. Never authorizes, activates or transfers. */
	restoreOnMount?: boolean;
}
/** The caller owns client lifetime. Unmounting never disconnects or closes it. */
export function VegakeyWalletSessionProvider({
	client,
	children,
	restoreOnMount = false,
}: VegakeyWalletSessionProviderProps) {
	const run = useCallback(() => {
		let pending = restorations.get(client) as Promise<RestoreData> | undefined;
		if (!pending) {
			pending = client.restore({ readOnly: true });
			restorations.set(client, pending);
			void pending.finally(() => restorations.delete(client)).catch(() => {});
		}
		return pending;
	}, [client]);
	const restoration = useAction(client, run);
	useEffect(() => {
		if (restoreOnMount && !client.getState().closed) void restoration.execute().catch(() => {});
	}, [client, restoreOnMount, restoration.execute]);
	return createElement(Context.Provider, { value: { client, restoration } }, children);
}
function useClient() {
	const context = useContext(Context);
	if (!context) throw new Error("Wallet session hooks require a VegakeyWalletSessionProvider.");
	return context.client;
}
export type VegakeyWalletSessionValue = NativeWalletSessionState &
	VegakeyAction<[], RestoreData> & {
		client: VegakeyWalletSessionClient;
		restore: () => Promise<RestoreData>;
	};
export function useWalletSession(): VegakeyWalletSessionValue {
	const client = useClient();
	// Native getState returns defensive copies. Cache only between notifications.
	const store = useMemo(() => {
		let state = client.getState();
		return {
			getSnapshot: () => state,
			subscribe: (notify: () => void) => {
				const update = () => {
					state = client.getState();
					notify();
				};
				const unsubscribe = client.subscribe(update);
				update();
				return unsubscribe;
			},
		};
	}, [client]);
	const state = useSyncExternalStore(store.subscribe, store.getSnapshot, () => SERVER_STATE);
	const context = useContext(Context)!;
	return { ...state, ...context.restoration, client, restore: context.restoration.execute };
}
export function useAuthorize() {
	const client = useClient();
	const run = useCallback(
		(...input: Parameters<VegakeyWalletSessionClient["authorize"]>) => client.authorize(...input),
		[client],
	);
	const action = useAction(client, run);
	return { ...action, authorize: action.execute };
}
export function useActivate() {
	const client = useClient();
	const run = useCallback(
		(...input: Parameters<VegakeyWalletSessionClient["operations"]["activate"]>) =>
			client.operations.activate(...input),
		[client],
	);
	const action = useAction(client, run);
	return { ...action, activate: action.execute };
}
export function useTransfer() {
	const client = useClient();
	const run = useCallback(
		(...input: Parameters<VegakeyWalletSessionClient["operations"]["transfer"]>) =>
			client.operations.transfer(...input),
		[client],
	);
	const action = useAction(client, run);
	return { ...action, transfer: action.execute };
}
/** Observes retained durable state. Mounting only reads; reconciliation is explicit. */
export function useWalletOperation(operationId: string) {
	const client = useClient();
	const owner = useMemo(() => ({ client, operationId }), [client, operationId]);
	const run = useCallback(
		async (input: { reconcile?: boolean; signal?: AbortSignal } = {}) => {
			const handle = await client.operations.get(operationId);
			if (!handle) return null;
			return input.reconcile ? handle.reconcile(input) : handle.getState();
		},
		[client, operationId],
	);
	const action = useAction(owner, run);
	useEffect(() => {
		let active = true;
		let previous = "";
		const update = () => {
			const operation = client.getState().operation;
			if (!operation || operation.operationId !== operationId) return;
			const key = JSON.stringify(operation);
			if (key === previous) return;
			previous = key;
			if (active) void action.execute().catch(() => {});
		};
		const unsubscribe = client.subscribe(update);
		void action.execute().catch(() => {});
		update();
		return () => {
			active = false;
			unsubscribe();
		};
	}, [client, operationId, action.execute]);
	const reconcile = useCallback(
		(input: { signal?: AbortSignal } = {}) => action.execute({ ...input, reconcile: true }),
		[action.execute],
	);
	return {
		...action,
		read: action.execute,
		reconcile,
		isOperationPending: action.data?.outcome === "pending",
	};
}

export type { VegakeyAction } from "./action";
