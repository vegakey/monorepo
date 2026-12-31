import { expect, it, vi } from "vitest";
import {
	accountNetworkHref,
	createAccountWalletFetch,
	resolveAccountNetwork,
} from "./account-network";

it("resolves URL selection before saved preference and deployment default", () => {
	expect(resolveAccountNetwork("?network=devnet", "localnet", "localhost")).toBe("devnet");
	expect(resolveAccountNetwork("?network=localnet", "devnet", "account.vegakey.org")).toBe(
		"localnet",
	);
	expect(resolveAccountNetwork("", "devnet", "account.vegakey.localhost")).toBe("devnet");
	expect(resolveAccountNetwork("?network=invalid", "invalid", "account.vegakey.localhost")).toBe(
		"localnet",
	);
	expect(resolveAccountNetwork("", null, "account.vegakey.org")).toBe("devnet");
});

it("keeps the current page, query, and agent request when selecting a network", () => {
	expect(
		accountNetworkHref(
			"https://account.vegakey.org/agents?device=ABCD&network=localnet#request",
			"devnet",
		),
	).toBe("/agents?device=ABCD&network=devnet#request");
});

it.each(["localnet", "devnet"] as const)(
	"routes every wallet operation to %s without changing identity requests",
	async (network) => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockImplementation(async () => Response.json({ wallet: { network } }));
		const scoped = createAccountWalletFetch(fetcher, network);
		const init = { method: "POST", body: "approval", signal: new AbortController().signal };
		await scoped(
			"/api/v1/account/wallet/grants/create?expectedAccountId=person&network=invalid",
			init,
		);
		expect(fetcher).toHaveBeenLastCalledWith(
			`/api/v1/account/wallet/grants/create?expectedAccountId=person&network=${network}`,
			init,
		);
		await scoped("/api/v1/account/wallet", { cache: "no-store" });
		expect(fetcher).toHaveBeenLastCalledWith(`/api/v1/account/wallet?network=${network}`, {
			cache: "no-store",
		});
		await scoped("/api/v1/account/session", init);
		expect(fetcher).toHaveBeenLastCalledWith("/api/v1/account/session", init);
		await scoped("/api/v1/account/passkeys", init);
		expect(fetcher).toHaveBeenLastCalledWith("/api/v1/account/passkeys", init);
	},
);

it.each([{ network: "localnet" }, { wallet: { network: "localnet" } }])(
	"rejects wallet metadata from the other network: %j",
	async (value) => {
		const scoped = createAccountWalletFetch(async () => Response.json(value), "devnet");
		await expect(scoped("/api/v1/account/wallet")).rejects.toThrow("selected network");
	},
);

it("preserves service errors and responses without wallet metadata", async () => {
	const failure = Response.json({ error: { code: "wallet_unavailable" } }, { status: 503 });
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(failure)
		.mockResolvedValueOnce(Response.json({ status: "unbound" }));
	const scoped = createAccountWalletFetch(fetcher, "devnet");
	expect(await scoped("/api/v1/account/wallet")).toBe(failure);
	expect(await (await scoped("/api/v1/account/wallet")).json()).toEqual({ status: "unbound" });
});
