export type VegakeyHostedErrorCode =
	| "USER_DENIED"
	| "USER_CANCELED"
	| "PASSKEY_UNAVAILABLE"
	| "REQUEST_EXPIRED"
	| "SESSION_EXPIRED"
	| "ORIGIN_MISMATCH"
	| "INVALID_PROOF"
	| "POLICY_DENIED"
	| "UNSUPPORTED_CAPABILITY"
	| "OPERATION_IN_PROGRESS"
	| "OUTCOME_UNKNOWN"
	| "CLIENT_CLOSED"
	| "INVALID_CONFIGURATION"
	| "INVALID_RESPONSE"
	| "POPUP_BLOCKED";
export class VegakeyHostedError extends Error {
	override readonly name = "VegakeyHostedError";
	constructor(
		readonly code: VegakeyHostedErrorCode,
		readonly operationId?: string,
	) {
		super(code.replaceAll("_", " ").toLowerCase());
	}
	get retryable() {
		return ["OUTCOME_UNKNOWN", "USER_CANCELED", "POPUP_BLOCKED"].includes(this.code);
	}
}
export function safeHostedError(error: unknown, operationId?: string): VegakeyHostedError {
	return error instanceof VegakeyHostedError
		? error
		: new VegakeyHostedError("OUTCOME_UNKNOWN", operationId);
}
