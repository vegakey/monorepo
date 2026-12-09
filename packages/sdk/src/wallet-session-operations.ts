/** Public operation views never contain signed bytes, credentials or private delivery proofs. */
export interface NativeWalletOperationState {
	operationId: string;
	kind: "activateSigner" | "execute";
	stage: "prepared" | "signed" | "confirmed" | "failed";
	outcome: "pending" | "confirmed" | "failed";
	signature?: string;
}
export interface NativeWalletOperationHandle {
	readonly operationId: string;
	getState(): NativeWalletOperationState;
	/** Polls exact chain history until terminal, cancellation or the bounded timeout. Never signs or sends. */
	wait(input?: {
		signal?: AbortSignal;
		timeoutMs?: number;
		pollIntervalMs?: number;
	}): Promise<NativeWalletOperationState>;
	reconcile(input?: { signal?: AbortSignal }): Promise<NativeWalletOperationState>;
}
export class NativeWalletSessionError extends Error {
	constructor(
		readonly code: string,
		readonly stage: NativeWalletOperationState["stage"] | "awaiting" | "committed" | "terminal",
		readonly recoveryAction: "restore" | "restart" | "reconcile" | "review" | "revoke",
		readonly operationId?: string,
		cause?: unknown,
		readonly recoveryHandle?: NativeWalletOperationHandle,
	) {
		super(
			cause instanceof Error ? cause.message : code,
			cause === undefined ? undefined : { cause },
		);
		this.name = "NativeWalletSessionError";
	}
}
