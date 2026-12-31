// Public widget exports, imported from their source modules to avoid pulling the
// entire UI renderer into this small contract example.
import { registerPasskeyAccount } from "../../../packages/widget/src/passkey-account";
import { createAccountWalletService } from "../../../packages/widget/src/account-wallet";

type Registration = Awaited<ReturnType<typeof registerPasskeyAccount>>;
type WalletService = ReturnType<typeof createAccountWalletService>;

/** Call from an explicit registration gesture. This establishes cookie identity. */
export function registerIdentity(
	signal: AbortSignal,
	fetcher: Parameters<typeof registerPasskeyAccount>[1],
): Promise<Registration> {
	return registerPasskeyAccount({ signal }, fetcher);
}

/** Call after the person explicitly chooses wallet connection, using the retained enrollment. */
export function connectRegisteredWallet(
	service: WalletService,
	registration: Registration,
	signal: AbortSignal,
) {
	return service.connect({
		expectedIdentity: registration.user,
		credentialId: registration.credentialId,
		signal,
	});
}
