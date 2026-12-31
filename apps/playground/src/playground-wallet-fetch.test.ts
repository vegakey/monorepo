import { expect, it, vi } from "vitest";
import { createPlaygroundWalletFetch } from "./playground-wallet-fetch";

it.each(["localnet", "devnet"] as const)(
	"scopes every wallet route to %s and preserves request options",
	async (network) => {
		const fetcher = vi.fn(async (_url: string, _init?: RequestInit) =>
			Response.json({ status: "unbound" }),
		);
		const scoped = createPlaygroundWalletFetch(fetcher, network);
		const init = {
			method: "POST",
			body: JSON.stringify({ expectedAccountId: "account/a", operationId: "approval" }),
			credentials: "include" as const,
			signal: new AbortController().signal,
		};
		for (const path of [
			"",
			"/connect-options",
			"/connect",
			"/balance",
			"/send-options",
			"/send",
			"/send/reconcile",
			"/send/acknowledge",
			"/grants",
			"/grants/create-options",
			"/grants/revoke",
		]) {
			await scoped(
				`/api/v1/account/wallet${path}?expectedAccountId=account%2Fa&network=wrong`,
				init,
			);
			const [url, options] = fetcher.mock.lastCall!;
			expect(url).toBe(
				`/api/v1/account/wallet${path}?expectedAccountId=account%2Fa&network=${network}`,
			);
			expect(options).toBe(init);
		}
	},
);

it("leaves identity, passkey, RPC, and unrelated wallet paths unchanged", async () => {
	const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
	const scoped = createPlaygroundWalletFetch(fetcher, "devnet");
	for (const url of [
		"/api/v1/account/session",
		"/api/v1/account/passkey/registration-verify",
		"/api/v1/account/wallets",
		"/__vegakey/localnet/rpc",
		"https://api.devnet.solana.com",
	]) {
		await scoped(url);
		expect(fetcher.mock.lastCall![0]).toBe(url);
	}
});

it.each([{ network: "localnet" }, { wallet: { network: "localnet" } }])(
	"rejects mismatched setup metadata and wallet bindings before completion: %j",
	async (value) => {
		const fetcher = vi.fn(async (_url: string) => Response.json(value));
		await expect(
			createPlaygroundWalletFetch(fetcher, "devnet")("/api/v1/account/wallet/connect"),
		).rejects.toThrow("selected network");
		expect(fetcher).toHaveBeenCalledOnce();
	},
);

it("returns the original response with an unread body", async () => {
	const value = { status: "ready", wallet: { network: "devnet" } };
	const response = Response.json(value);
	const fetcher = vi.fn(async (_url: string) => response);
	const actual = await createPlaygroundWalletFetch(fetcher, "devnet")("/api/v1/account/wallet");
	expect(actual).toBe(response);
	expect(actual.bodyUsed).toBe(false);
	await expect(actual.json()).resolves.toEqual(value);
});
