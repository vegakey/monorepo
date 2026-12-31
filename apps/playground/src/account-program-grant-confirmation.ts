import { encodePasskeyWalletPermissionPolicy } from "@vegakey/sdk/passkey-wallet";
import type { VegakeyEmailUser } from "@vegakey/widget";
import type { AccountProgramGrantResult } from "./account-program-grant";
import { base64 } from "./account-program-grant-credential";
import type { FetchTransport } from "./fetch-transport";
import { createPlaygroundWalletFetch } from "./playground-wallet-fetch";
import { notifyAccountProgramGrantChanged } from "./account-program-grant-notifications";

const unavailable = () =>
	new Error("Your account has not confirmed this grant. Keep this review open and try again.");
function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Dismiss a grant review only when the account's own reader can see the exact grant. */
export async function confirmAccountProgramGrant(
	grant: AccountProgramGrantResult,
	identity: VegakeyEmailUser,
	signal: AbortSignal,
	fetcher: FetchTransport = fetch,
): Promise<void> {
	signal.throwIfAborted();
	if (!identity.id || !grant || grant.status !== "active") throw unavailable();
	const authorityAddress = grant.authority?.address;
	const response = await createPlaygroundWalletFetch(fetcher)(
		`/api/v1/account/wallet/grants?displayMetadata=none&expectedAccountId=${encodeURIComponent(identity.id)}`,
		{
			credentials: "include",
			cache: "no-store",
			referrerPolicy: "same-origin",
			signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
		},
	);
	if (!response.ok) throw unavailable();
	const result: unknown = await response.json();
	signal.throwIfAborted();
	if (
		!record(result) ||
		result.accountId !== identity.id ||
		result.state !== "available" ||
		!record(result.wallet) ||
		result.wallet.walletAddress !== grant.walletAddress ||
		result.wallet.vaultAddress !== grant.address ||
		!Array.isArray(result.grants)
	)
		throw unavailable();
	const policy = base64(encodePasskeyWalletPermissionPolicy(grant.policy));
	const matches = result.grants.filter(
		(value) => record(value) && value.policyAddress === grant.policyAddress,
	);
	const confirmed: unknown = matches[0];
	if (
		matches.length !== 1 ||
		!record(confirmed) ||
		confirmed.signerAddress !== grant.signerAddress ||
		confirmed.controlAddress !== grant.controlAddress ||
		confirmed.policyBase64 !== policy ||
		confirmed.status !== "active" ||
		confirmed.signerStatus !== "active" ||
		confirmed.grantStatus !== "active" ||
		(authorityAddress !== undefined &&
			(confirmed.authorityKind !== "native" ||
				confirmed.authorityAddress !== authorityAddress ||
				"algorithm" in confirmed))
	)
		throw unavailable();
	notifyAccountProgramGrantChanged();
}
