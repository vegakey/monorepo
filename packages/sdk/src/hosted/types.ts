import type {
	VegakeyApprovalSession,
	VegakeyApprovalReceipt,
	VegakeyApprovalGrant,
} from "../approvals/protocol";
export type { VegakeyApprovalSession } from "../approvals/protocol";
/** Shared wire types use type-only imports so browser bundles contain no verifier. */
export type VegakeyHostedReceipt = VegakeyApprovalReceipt;
export type VegakeyHostedGrant = VegakeyApprovalGrant;
export interface VegakeyHostedCapabilities {
	messages: boolean;
	actionSchemas: readonly string[];
	grants: boolean;
	wallet: boolean;
}
export type VegakeyHostedOperationKind =
	| "signIn"
	| "createAccount"
	| "signMessage"
	| "approveAction"
	| "createGrant"
	| "revokeGrant";
export interface VegakeyHostedOperation {
	id: string;
	kind: VegakeyHostedOperationKind;
	requestId?: string;
	grantId?: string;
}
export interface VegakeyHostedState {
	session: Readonly<VegakeyApprovalSession> | null;
	operation: Readonly<VegakeyHostedOperation> | null;
	closed: boolean;
	/** True during silent restoration; omitted while idle. */
	isRestoring?: boolean;
}
export interface VegakeyHostedExchange {
	error?: { code: string };
	session?: VegakeyApprovalSession | null;
	receipt?: VegakeyHostedReceipt;
	grant?: VegakeyHostedGrant;
}
export interface VegakeyHostedRedirect {
	status: "redirecting";
	operationId: string;
}
export type VegakeyHostedResult<T> = T | VegakeyHostedRedirect;
export interface VegakeyHostedInput {
	requestId: string;
	signal?: AbortSignal;
}
export interface VegakeyHostedInteraction extends VegakeyHostedOperation {
	signal: AbortSignal;
}
export interface VegakeyHostedTransport {
	interactive(
		input: VegakeyHostedInteraction,
	): Promise<VegakeyHostedExchange | VegakeyHostedRedirect>;
	restore(signal?: AbortSignal): Promise<VegakeyApprovalSession | null>;
	signOut(): Promise<void>;
	getCapabilities(): Promise<VegakeyHostedCapabilities>;
	getRequest(requestId: string): Promise<Readonly<Record<string, unknown>>>;
	listGrants(): Promise<readonly VegakeyHostedGrant[]>;
}
export interface VegakeyHostedActions {
	perform(
		kind: VegakeyHostedOperationKind,
		input?: { requestId?: string; grantId?: string; signal?: AbortSignal },
	): Promise<VegakeyHostedExchange | VegakeyHostedRedirect>;
}
export interface VegakeyHostedOptions {
	appId: string;
	accountOrigin: string;
	backendUrl: string;
	/** Call interactive methods directly from a user gesture when using popup. */
	presentation: "popup" | "redirect";
	transport?: VegakeyHostedTransport;
	/** Local wait limit for interactive operations and restore, default 120 seconds. Timeout does not undo remote approval. */
	timeoutMs?: number;
	returnUri?: string;
}
