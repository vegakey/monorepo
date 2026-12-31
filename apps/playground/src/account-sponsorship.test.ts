// @vitest-environment node
import {
	PublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import { expect, it, vi } from "vitest";
import {
	ACCOUNT_SPONSORSHIP_PATH,
	accountSponsorshipUrl,
	createAccountSponsorshipProxy,
} from "./account-sponsorship";
import { createPlaygroundWalletFetch } from "./playground-wallet-fetch";

const origin = "https://playground.vegakey.localhost";
const address = "11111111111111111111111111111111";
const walletAddress = "So11111111111111111111111111111111111111112";
const input = () => ({
	url: accountSponsorshipUrl("devnet", origin),
	expectedAccountId: "account-a",
	walletAddress,
	signal: new AbortController().signal,
});
const payer = { signer_address: address, payment_address: address };
function wire() {
	return new VersionedTransaction(
		new TransactionMessage({
			payerKey: new PublicKey(address),
			recentBlockhash: address as TransactionMessage["recentBlockhash"],
			instructions: [
				new TransactionInstruction({
					programId: new PublicKey(walletAddress),
					keys: [],
					data: new Uint8Array(),
				}),
			],
		}).compileToV1Message({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 67_108_864,
			priorityFeeLamports: 0n,
		}),
	).serialize();
}

it("uses the production SDK proxy for scoped Devnet discovery and signing without changing Kora parameters", async () => {
	const transaction = wire();
	const encoded = Buffer.from(transaction).toString("base64");
	const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		return Response.json({
			jsonrpc: "2.0",
			id: body.id,
			result:
				body.method === "getPayerSigner"
					? payer
					: { signer_pubkey: address, signed_transaction: encoded },
		});
	});
	const scope = input();
	const sponsor = await createAccountSponsorshipProxy(scope, {
		network: "devnet",
		origin,
		fetch: createPlaygroundWalletFetch(fetcher, "devnet"),
	});
	// Discovery pins the account even if the caller later reuses its input object.
	scope.expectedAccountId = "other-account";
	scope.walletAddress = address;
	expect(await sponsor.signTransaction(transaction)).toEqual(transaction);
	expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
		`${ACCOUNT_SPONSORSHIP_PATH}?network=devnet`,
		`${ACCOUNT_SPONSORSHIP_PATH}?network=devnet`,
	]);
	expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
		{
			jsonrpc: "2.0",
			id: 1,
			method: "getPayerSigner",
			params: [],
			expectedAccountId: "account-a",
			walletAddress,
		},
		{
			jsonrpc: "2.0",
			id: 2,
			method: "signTransaction",
			params: { transaction: encoded, signer_key: address, sig_verify: false },
			expectedAccountId: "account-a",
			walletAddress,
		},
	]);
	for (const [, init] of fetcher.mock.calls) {
		expect(init).toMatchObject({ method: "POST", credentials: "same-origin", redirect: "error" });
		expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
			"content-type": "application/json",
			"x-vegakey-network": "devnet",
		});
	}
});

it("leaves the Localnet sponsor transport and envelope unchanged", async () => {
	const url = `${origin}/__vegakey/localnet/sponsorship`;
	const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
		Response.json({ jsonrpc: "2.0", id: 1, result: payer }),
	);
	await createAccountSponsorshipProxy(
		{ ...input(), url },
		{ network: "localnet", origin, fetch: createPlaygroundWalletFetch(fetcher, "localnet") },
	);
	expect(fetcher.mock.calls[0]![0]).toBe(url);
	expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get("x-vegakey-network")).toBe("localnet");
	expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({
		jsonrpc: "2.0",
		id: 1,
		method: "getPayerSigner",
		params: [],
	});
});

it.each(["testnet", "mainnet"])(
	"keeps %s unconfigured without using the Devnet endpoint",
	async (network) => {
		const fetcher = vi.fn();
		const url = accountSponsorshipUrl(network, origin, `${origin}/__vegakey/localnet/sponsorship`);
		expect(url).toBeUndefined();
		await expect(
			createAccountSponsorshipProxy({ ...input(), url }, { network, origin, fetch: fetcher }),
		).rejects.toThrow("funded fee payer");
		expect(fetcher).not.toHaveBeenCalled();
	},
);

it("rejects a Devnet endpoint outside the fixed application route before fetching", async () => {
	const fetcher = vi.fn();
	await expect(
		createAccountSponsorshipProxy(
			{ ...input(), url: "https://other.example/sponsor" },
			{ network: "devnet", origin, fetch: fetcher },
		),
	).rejects.toThrow("application server");
	expect(fetcher).not.toHaveBeenCalled();
});

it("does not retry a rejected discovery POST", async () => {
	const fetcher = vi.fn(async () => new Response(null, { status: 429 }));
	await expect(
		createAccountSponsorshipProxy(input(), { network: "devnet", origin, fetch: fetcher }),
	).rejects.toThrow("429");
	expect(fetcher).toHaveBeenCalledOnce();
});

it("honors cancellation before discovery and before signing without another POST", async () => {
	const controller = new AbortController();
	const fetcher = vi.fn(async () => Response.json({ jsonrpc: "2.0", id: 1, result: payer }));
	controller.abort(new Error("Cancelled"));
	await expect(
		createAccountSponsorshipProxy(
			{ ...input(), signal: controller.signal },
			{ network: "devnet", origin, fetch: fetcher },
		),
	).rejects.toThrow("Cancelled");
	expect(fetcher).not.toHaveBeenCalled();
	const sponsor = await createAccountSponsorshipProxy(input(), {
		network: "devnet",
		origin,
		fetch: fetcher,
	});
	await expect(sponsor.signTransaction(wire(), controller.signal)).rejects.toThrow("Cancelled");
	expect(fetcher).toHaveBeenCalledOnce();
});
