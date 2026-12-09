import { createPublicTestWalletGetter } from "./public-test-wallet";
import type { PlaygroundPublicTestWallet } from "./public-test-wallet";

export { PLAYGROUND_DEVNET_WALLET_STORAGE } from "./public-test-wallet";

/** A browser-local Devnet wallet. It does not establish an account session. */
export interface PlaygroundDevnetWallet extends PlaygroundPublicTestWallet {}

/** Popup documents and reloads read the same committed, origin-local keypair. */
export const getPlaygroundDevnetWallet: () => Promise<PlaygroundDevnetWallet> =
	createPublicTestWalletGetter("devnet");
