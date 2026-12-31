import {
	createVegakeyAccountClient,
	type VegakeyAccountProvider,
	type VegakeyPasskeyAdapter,
} from "@vegakey/sdk";

// This preview intentionally cannot authenticate. A production integration must supply
// its own trusted provider and WebAuthn adapter. The separate test-network wallets
// receive and send test SOL without manufacturing an account session.
async function unavailable(): Promise<never> {
	throw new Error("Connect an account provider to use this operation.");
}
const provider: VegakeyAccountProvider = {
	beginPasskey: unavailable,
	completePasskey: unavailable,
	signOut: unavailable,
	grantAgentAccess: unavailable,
	listAgentGrants: unavailable,
	revokeAgentAccess: unavailable,
};
const passkeys: VegakeyPasskeyAdapter = { create: unavailable, get: unavailable };
export const demonstratorAccountClient = createVegakeyAccountClient({ provider, passkeys });
