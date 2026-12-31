import { createPasskeyWalletSponsorshipProxy } from "@vegakey/sdk/passkey-wallet/sponsorship";
import type { FetchTransport } from "./fetch-transport";

export const ACCOUNT_SPONSORSHIP_PATH = "/api/v1/account/wallet/sponsorship";

export interface AccountSponsorshipInput {
	url: string | undefined;
	expectedAccountId: string;
	walletAddress: string;
	signal: AbortSignal;
}

/** Only Devnet uses the authenticated account API; other deployments keep their own sponsor. */
export function accountSponsorshipUrl(
	network: string,
	origin: string,
	localnetUrl?: string,
): string | undefined {
	return network === "devnet"
		? new URL(ACCOUNT_SPONSORSHIP_PATH, origin).href
		: network === "localnet"
			? localnetUrl
			: undefined;
}

/** Keep account routing outside the SDK's unmodified Kora method parameters. */
export async function createAccountSponsorshipProxy(
	input: AccountSponsorshipInput,
	deployment: { network: string; origin: string; fetch: FetchTransport },
) {
	const { url, signal, expectedAccountId, walletAddress } = input;
	signal.throwIfAborted();
	if (!url) throw new Error("Configure the deployment’s funded fee payer before creating a grant.");
	if (deployment.network !== "localnet" && deployment.network !== "devnet")
		throw new Error("Sponsorship network must be localnet or devnet");
	const endpoint = new URL(ACCOUNT_SPONSORSHIP_PATH, deployment.origin).href;
	if (deployment.network === "devnet" && url !== endpoint)
		throw new Error("The Devnet fee sponsor must use this account’s application server.");
	const fetcher: FetchTransport =
		deployment.network === "devnet"
			? (url, init) => {
					if (String(url) !== endpoint || !expectedAccountId || !walletAddress)
						throw new Error("The fee sponsorship account binding is unavailable.");
					const envelope = JSON.parse(String(init?.body));
					return deployment.fetch(ACCOUNT_SPONSORSHIP_PATH, {
						...init,
						body: JSON.stringify({
							...envelope,
							expectedAccountId,
							walletAddress,
						}),
					});
				}
			: deployment.fetch;
	return createPasskeyWalletSponsorshipProxy({
		network: deployment.network,
		url,
		signal,
		fetch: fetcher,
	});
}
