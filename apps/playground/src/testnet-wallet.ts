import { createPublicTestWalletGetter } from "./public-test-wallet";
import type { PlaygroundPublicTestWallet } from "./public-test-wallet";

export { PLAYGROUND_TESTNET_WALLET_STORAGE } from "./public-test-wallet";

/** A browser-local Testnet wallet. It does not establish an account session. */
export interface PlaygroundTestnetWallet extends PlaygroundPublicTestWallet {}

/** Popup documents and reloads read the same committed, origin-local keypair. */
export const getPlaygroundTestnetWallet: () => Promise<PlaygroundTestnetWallet> =
	createPublicTestWalletGetter("testnet");
