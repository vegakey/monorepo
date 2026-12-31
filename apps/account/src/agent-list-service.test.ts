import { describe, expect, it, vi } from "vitest";
import { permissions } from "@vegakey/sdk/passkey-wallet";
import { createAgentListService } from "./agent-list-service";
import { programGrant, programUser, wireSnapshot } from "./program-grants.test-fixtures";

const publicKey = btoa(
	String.fromCharCode(
		...Uint8Array.from(
			"036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296".match(/../g)!,
			(byte) => parseInt(byte, 16),
		),
	),
);
async function wire() {
	const grant = await programGrant(
		permissions.transfers({
			validUntil: 2_000_000_000n,
			maxTransactions: 10,
			nativeSol: { total: 100n },
		}),
	);
	return {
		...wireSnapshot([grant]),
		agents: [
			{
				name: null,
				publicKey,
				signerAddress: grant.signerAddress,
				policyAddress: grant.policyAddress,
			},
		],
	};
}
function setup(value: unknown, status = 200) {
	const fetcher = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
		async () => new Response(JSON.stringify(value), { status }),
	);
	const getSession = vi.fn(async () => programUser);
	return {
		fetcher,
		getSession,
		service: createAgentListService(fetcher, { getSession }),
		input: { expectedIdentity: programUser, signal: new AbortController().signal },
	};
}
describe("connected agent reader", () => {
	it("reads the authenticated agent endpoint and decodes permissions for the table", async () => {
		const value = await wire();
		const f = setup(value);
		expect(await f.service.load(f.input)).toMatchObject({
			state: "available",
			agents: [
				{
					name: null,
					publicKey,
					grant: {
						signerAddress: value.agents[0]!.signerAddress,
						status: "active",
						policy: { mode: "direct-transfers" },
					},
				},
			],
		});
		expect(f.fetcher).toHaveBeenCalledExactlyOnceWith(
			"/api/v1/account/wallet/agents?expectedAccountId=account%2Fone",
			{
				credentials: "include",
				cache: "no-store",
				referrerPolicy: "same-origin",
				signal: f.input.signal,
			},
		);
		expect(f.getSession).toHaveBeenCalledTimes(2);
	});
	it("preserves a verified empty list", async () => {
		const f = setup({ ...wireSnapshot(), agents: [] });
		expect(await f.service.load(f.input)).toMatchObject({ state: "available", agents: [] });
	});
	it.each(["pending", "unbound"])("keeps %s distinct", async (state) => {
		const f = setup({ accountId: programUser.id, checkedAt: 10, state });
		expect(await f.service.load(f.input)).toEqual({
			accountId: programUser.id,
			checkedAt: 10,
			state,
		});
	});
	it.each(["name", "publicKey", "signerAddress", "policyAddress"])(
		"rejects invalid %s metadata",
		async (field) => {
			const value = await wire();
			Object.assign(value.agents[0]!, { [field]: "unverified" });
			const f = setup(value);
			await expect(f.service.load(f.input)).rejects.toThrow();
		},
	);
	it("does not accept generic ES256 authority as an agent", async () => {
		const value = await wire();
		const f = setup({ ...value, grants: wireSnapshot([await programGrant()]).grants });
		await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
	});
	it("rejects missing metadata rather than returning partial rows", async () => {
		const f = setup({ ...(await wire()), agents: [] });
		await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
	});
	it("rejects another account's response", async () => {
		const f = setup({ ...(await wire()), accountId: "other" });
		await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
	});
	it.each(["before", "after"])("rejects identity changes %s the read", async (when) => {
		const f = setup(await wire());
		if (when === "after") f.getSession.mockResolvedValueOnce(programUser);
		f.getSession.mockResolvedValueOnce({ ...programUser, id: "other" });
		await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
		if (when === "before") expect(f.fetcher).not.toHaveBeenCalled();
	});
	it("rejects unavailable authority instead of returning an empty list", async () => {
		const f = setup({}, 503);
		await expect(f.service.load(f.input)).rejects.toThrow("unavailable");
	});
	it("honors cancellation", async () => {
		const f = setup(await wire());
		const controller = new AbortController();
		controller.abort();
		await expect(f.service.load({ ...f.input, signal: controller.signal })).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(f.fetcher).not.toHaveBeenCalled();
	});
});
