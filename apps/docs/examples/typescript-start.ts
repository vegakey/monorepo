import {
  createVegakeyWalletSessionClient,
  type NativeWalletSessionOptions,
} from "@vegakey/sdk/wallet-session";

export function attachWalletConnect(
  button: HTMLButtonElement,
  deployment: Required<Pick<NativeWalletSessionOptions,
    "accountOrigin" | "origin" | "rpcUrl" | "genesisHash" | "programAddress">>,
  sponsor: NonNullable<NativeWalletSessionOptions["sponsor"]>,
  onApproved: () => void,
  onError: (error: unknown) => void,
): ReturnType<typeof createVegakeyWalletSessionClient> {
  const wallet = createVegakeyWalletSessionClient({
    ...deployment,
    scope: "my-app-wallet",
    name: "My app",
    sponsor,
  });
  button.addEventListener("click", () => {
    try {
      // Call directly in the gesture so the popup can open synchronously.
      void wallet.authorize().then(onApproved, onError);
    } catch (error) {
      onError(error);
    }
  });
  return wallet;
}
