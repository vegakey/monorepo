import { createHostedTransport } from "./hosted/transport";
import { safeHostedError, VegakeyHostedError } from "./hosted/errors";
import { createVegakeyHostedSession } from "./hosted/session";
import { immutable } from "./hosted/immutable";
import { signVegakeyMessage } from "./hosted/messages";
import { requestVegakeyApproval } from "./hosted/approvals";
import { createVegakeyGrant } from "./hosted/grants";
import type { VegakeyHostedOptions } from "./hosted/types";
export * from "./hosted/types";
export { VegakeyHostedError } from "./hosted/errors";
export type { VegakeyHostedErrorCode } from "./hosted/errors";
export { createHostedTransport } from "./hosted/transport";
export type { VegakeyHostedTransportOptions } from "./hosted/transport";
export { signVegakeyMessage } from "./hosted/messages";
export { requestVegakeyApproval } from "./hosted/approvals";
export { createVegakeyGrant } from "./hosted/grants";

export { createVegakeyHostedSession } from "./hosted/session";
export type { VegakeyHostedSession } from "./hosted/session";

export function createVegakeyAccounts(options: VegakeyHostedOptions) {
	const transport = options.transport ?? createHostedTransport(options);
	const session = createVegakeyHostedSession({ ...options, transport });
	return {
		...session,
		get messages() {
			return {
				sign: (input: Parameters<typeof signVegakeyMessage>[1]) =>
					signVegakeyMessage(session, input),
			};
		},
		get approvals() {
			return {
				request: (input: Parameters<typeof requestVegakeyApproval>[1]) =>
					requestVegakeyApproval(session, input),
			};
		},
		get grants() {
			return {
				create: (input: Parameters<typeof createVegakeyGrant>[1]) =>
					createVegakeyGrant(session, input),
				list: async () => {
					if (session.getState().closed) throw new VegakeyHostedError("CLIENT_CLOSED");
					try {
						return immutable(await transport.listGrants());
					} catch (error) {
						throw safeHostedError(error);
					}
				},
				revoke: async (input: { grantId: string; signal?: AbortSignal }) => {
					const result = await session.perform("revokeGrant", input);
					if ("status" in result) return result;
					if (!result.grant) throw new VegakeyHostedError("INVALID_RESPONSE");
					return result.grant;
				},
			};
		},
	};
}
export type VegakeyHostedAccounts = ReturnType<typeof createVegakeyAccounts>;
