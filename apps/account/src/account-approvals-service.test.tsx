import { describe, expect, it, vi } from "vitest";
import { createAccountApprovalsService } from "./account-approvals-service";
import type { AccountService } from "./account-service";

const user = { id: "account/one", email: "person@example.test", name: "Person" };
const now = Date.UTC(2026, 10, 1, 12);
const connection = {
	id: "connection",
	kind: "wallet-connection",
	origin: "https://app.example.test",
	approvedAt: now - 2000,
	status: "confirmed",
	walletAddress: "11111111111111111111111111111111",
	network: "devnet",
};
const transfer = {
	...connection,
	id: "transfer",
	kind: "sol-transfer",
	approvedAt: now - 1000,
	status: "pending",
	recipient: "So11111111111111111111111111111111111111112",
	amountLamports: "1",
};
const snapshot = { accountId: user.id, checkedAt: now, approvals: [connection, transfer] };
function setup(value: unknown = snapshot, status = 200) {
	const fetcher = vi
		.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
		.mockResolvedValue(new Response(JSON.stringify(value), { status }));
	const getSession = vi.fn<AccountService["getSession"]>().mockResolvedValue(user);
	const service = createAccountApprovalsService(fetcher, { getSession });
	const input = { expectedIdentity: user, signal: new AbortController().signal };
	return { fetcher, getSession, service, input };
}

describe("account wallet approval history", () => {
	it("loads the cookie account's exact history and checks stable identity on both sides", async () => {
		const { service, input, fetcher, getSession } = setup();
		getSession.mockResolvedValue({ ...user, email: null, name: "Updated name" });
		expect(await service.load(input)).toEqual({ ...snapshot, approvals: [transfer, connection] });
		expect(getSession).toHaveBeenCalledTimes(2);
		expect(fetcher).toHaveBeenCalledExactlyOnceWith(
			"/api/v1/account/wallet/approvals?expectedAccountId=account%2Fone",
			{
				credentials: "include",
				cache: "no-store",
				referrerPolicy: "same-origin",
				signal: input.signal,
			},
		);
	});
	it("accepts an authoritative empty history", async () => {
		const { service, input } = setup({ ...snapshot, approvals: [] });
		expect(await service.load(input)).toEqual({ ...snapshot, approvals: [] });
	});
	it("rejects history owned by another account", async () => {
		const { service, input } = setup({ ...snapshot, accountId: "another-account" });
		await expect(service.load(input)).rejects.toThrow("could not be verified");
	});
	it.each([null, { ...user, id: "another-account" }, { email: user.email, name: user.name }])(
		"rejects a missing or switched cookie session before requesting history: %j",
		async (session) => {
			const { service, input, getSession, fetcher } = setup();
			getSession.mockResolvedValueOnce(session);
			await expect(service.load(input)).rejects.toThrow("could not be verified");
			expect(fetcher).not.toHaveBeenCalled();
		},
	);
	it.each([null, { ...user, id: "another-account" }, { email: user.email, name: user.name }])(
		"rejects a missing or switched cookie session after fetching history: %j",
		async (session) => {
			const { service, input, getSession } = setup();
			getSession.mockResolvedValueOnce(user).mockResolvedValueOnce(session);
			await expect(service.load(input)).rejects.toThrow("could not be verified");
		},
	);
	it("requires a stable expected account ID", async () => {
		const { service, input, fetcher } = setup();
		await expect(
			service.load({ ...input, expectedIdentity: { email: user.email, name: user.name } }),
		).rejects.toThrow("could not be verified");
		expect(fetcher).not.toHaveBeenCalled();
	});
	it.each([401, 404, 503])("rejects HTTP %s instead of claiming empty history", async (status) => {
		const { service, input } = setup({ ...snapshot, approvals: [] }, status);
		await expect(service.load(input)).rejects.toThrow("history is unavailable");
	});
	it.each([
		{ ...transfer, kind: "sign-message" },
		{ ...transfer, status: "approved" },
		{ ...transfer, network: "unknown" },
		{ ...transfer, approvedAt: -1 },
		{ ...transfer, approvedAt: now + 1 },
		{ ...transfer, approvedAt: 1.5 },
		{ ...transfer, approvedAt: "2026-11-01" },
		{ ...transfer, origin: "https://app.example.test/path" },
		{ ...transfer, amountLamports: "0" },
		{ ...transfer, amountLamports: "-1" },
		{ ...transfer, amountLamports: "1.5" },
		{ ...transfer, amountLamports: 1 },
		{ ...transfer, amountLamports: "01" },
		{ ...transfer, recipient: "" },
		{ ...transfer, walletAddress: "" },
	])("rejects malformed action details: %j", async (approval) => {
		const { service, input } = setup({ ...snapshot, approvals: [approval] });
		await expect(service.load(input)).rejects.toThrow();
	});
	it.each([-1, 1.5, 8.64e15 + 1, "2026-11-01"])(
		"rejects invalid checkedAt %s",
		async (checkedAt) => {
			const { service, input } = setup({ ...snapshot, checkedAt });
			await expect(service.load(input)).rejects.toThrow("could not be verified");
		},
	);
	it("rejects duplicate approvals", async () => {
		const { service, input } = setup({ ...snapshot, approvals: [transfer, transfer] });
		await expect(service.load(input)).rejects.toThrow("could not be verified");
	});
	it("stops an aborted request before fetching history", async () => {
		const { service, input, fetcher } = setup();
		const controller = new AbortController();
		controller.abort();
		await expect(service.load({ ...input, signal: controller.signal })).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("discards history when aborted during the final identity check", async () => {
		const { service, input, getSession } = setup();
		const controller = new AbortController();
		getSession.mockResolvedValueOnce(user).mockImplementationOnce(async () => {
			controller.abort();
			return user;
		});
		await expect(service.load({ ...input, signal: controller.signal })).rejects.toMatchObject({
			name: "AbortError",
		});
	});
});
