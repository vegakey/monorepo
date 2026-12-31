/**
 * React Native entrypoint. Platform UI, passkeys and authenticated provider
 * transport/storage belong to the host. No browser client defaults are created.
 */
export {
	VegakeyAccountsProvider,
	useVegakeyAccounts,
	useCreateVegakeyAccountClient,
	useSignIn,
	useCreateAccount,
	useSignOut,
} from "./accounts";
export type { VegakeyAccountsProviderProps } from "./accounts";
export type { VegakeyAction } from "./action";

export { createVegakeyAccountClient, VegakeyAccountError } from "@vegakey/sdk/accounts";
export type {
	VegakeyAccountClient,
	VegakeyAccountClientOptions,
	VegakeyAccountProvider,
	VegakeyAccountState,
	VegakeyAccountSession,
	VegakeyAccountChain,
	VegakeySolanaAccount,
	VegakeyPasskeyAdapter,
	VegakeyPasskeyChallenge,
	VegakeyPasskeyMode,
	VegakeyAccountErrorCode,
	VegakeyAccountOperation,
	VegakeyAgentAccessInput,
	VegakeyAgentGrant,
	VegakeyAgentScope,
} from "@vegakey/sdk/accounts";
