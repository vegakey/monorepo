import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountNetwork } from "./account-network";
import { accountService } from "./account-service";
import { agentDeviceService } from "./agent-device-service";
import { agentGrantService } from "./agent-grant-service";
import { agentListService } from "./agent-list-service";
import { portalAccountWalletService } from "./portal-wallet-service";
import { portalPasskeyService } from "./portal-passkey-service";
import { programGrantsService } from "./program-grants-service";

const user = { id: "account/one", email: "person@example.test", name: "Person" };
const context = () => ({ expectedIdentity: user, signal: new AbortController().signal });
const unbound = { accountId: user.id, checkedAt: 1_800_000_000_000, state: "unbound" };
const publicKey = btoa(
	String.fromCharCode(
		...Uint8Array.from(
			"036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296".match(/../g)!,
			(byte) => parseInt(byte, 16),
		),
	),
);
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
	fetcher.mockReset();
	vi.stubGlobal("fetch", fetcher);
	vi.spyOn(accountService, "getSession").mockResolvedValue(user);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("routes the portal wallet reader through the document's network", async () => {
	fetcher.mockResolvedValue(Response.json({ status: "unbound" }));
	await expect(portalAccountWalletService.getWallet(context())).resolves.toBeNull();
	expect(fetcher).toHaveBeenCalledExactlyOnceWith(
		`/api/v1/account/wallet?expectedAccountId=account%2Fone&network=${accountNetwork}`,
		expect.objectContaining({ credentials: "include" }),
	);
});

it.each([
	["grants", programGrantsService],
	["agents", agentListService],
] as const)(
	"routes the default %s reader through the document's network",
	async (path, service) => {
		fetcher.mockResolvedValue(Response.json(unbound));
		await expect(service.load(context())).resolves.toEqual(unbound);
		expect(fetcher).toHaveBeenCalledExactlyOnceWith(
			`/api/v1/account/wallet/${path}?expectedAccountId=account%2Fone&network=${accountNetwork}`,
			expect.objectContaining({ credentials: "include" }),
		);
	},
);

it("routes default device approval reads and denial through the document's network", async () => {
	fetcher
		.mockResolvedValueOnce(
			Response.json({
				request: { version: 1, name: "Agent", publicKey },
				userCode: "ABCD-EFGH",
				sourceOrigin: null,
				expiresAt: Date.now() + 60_000,
				status: "awaiting",
			}),
		)
		.mockResolvedValueOnce(Response.json({ status: "denied" }));
	await agentDeviceService.load("ABCD-EFGH", context());
	await agentDeviceService.deny("ABCD-EFGH", context());
	expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
		`/api/v1/account/wallet/device?userCode=ABCD-EFGH&expectedAccountId=account%2Fone&network=${accountNetwork}`,
		`/api/v1/account/wallet/device/deny?network=${accountNetwork}`,
	]);
});

it("routes default agent grant recovery through the document's network", async () => {
	fetcher.mockResolvedValue(Response.json({ status: "none" }));
	await expect(agentGrantService.resume(context())).rejects.toThrow("no approved agent grant");
	expect(fetcher).toHaveBeenCalledExactlyOnceWith(
		`/api/v1/account/wallet/grants/create?expectedAccountId=account%2Fone&network=${accountNetwork}`,
		expect.objectContaining({ credentials: "include" }),
	);
});

it("keeps default passkey identity and metadata requests on their existing routes", async () => {
	const session = { user, expiresAt: Date.UTC(2099, 0, 1) };
	fetcher
		.mockResolvedValueOnce(Response.json(session))
		.mockResolvedValueOnce(Response.json([]))
		.mockResolvedValueOnce(Response.json(session));
	await expect(portalPasskeyService.list()).resolves.toEqual([]);
	expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
		"/api/v1/account/session",
		"/api/v1/account/passkeys",
		"/api/v1/account/session",
	]);
});
