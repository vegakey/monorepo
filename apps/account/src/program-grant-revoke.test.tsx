import { describe, expect, it, vi } from "vitest";
import { createProgramGrantsService, type ProgramGrant } from "./program-grants-service";
import {
	programGrant,
	nativeProgramGrant,
	programUser,
	wireSnapshot,
} from "./program-grants.test-fixtures";

async function setup(selected?: ProgramGrant) {
	const grant = selected ?? (await programGrant());
	const revoked = { ...grant, signerStatus: "revoked", grantStatus: "revoked", status: "revoked" };
	const target = {
		signerAddress: grant.signerAddress,
		policyAddress: grant.policyAddress,
		grantId: grant.grantId,
		policyHash: grant.policyHash,
	};
	const complete = {
		status: "confirmed",
		operationId: "operation",
		target,
		signature: "signature",
		finalizedSlot: "100",
		snapshot: wireSnapshot([revoked as typeof grant]),
	};
	const controller = new AbortController();
	const queue: unknown[] = [
		{ status: "none" },
		{ operationId: "operation", publicKey: { challenge: "challenge" } },
		complete,
	];
	const fetcher = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
		async () => new Response(JSON.stringify(queue.shift())),
	);
	const getSession = vi.fn(async () => programUser);
	const response = {
		id: "root",
		rawId: "root",
		type: "public-key" as const,
		clientExtensionResults: {},
		response: { authenticatorData: "auth", clientDataJSON: "client", signature: "sig" },
	};
	const assertion = vi.fn(async () => response);
	const service = createProgramGrantsService(
		fetcher,
		{ getSession },
		{ assertion, wait: async () => {}, attempts: 3 },
	);
	return {
		grant,
		target,
		complete,
		controller,
		queue,
		fetcher,
		getSession,
		assertion,
		input: { expectedIdentity: programUser, grant, signal: controller.signal },
		revoke: service.revoke!,
		response,
	};
}

describe("account program grant revocation", () => {
	it("uses main-passkey approval to revoke the native record while retaining its approved address", async () => {
		const f = await setup(await nativeProgramGrant());
		expect(await f.revoke(f.input)).toMatchObject({
			grants: [
				{ authorityKind: "native", authorityAddress: f.grant.authorityAddress, status: "revoked" },
			],
		});
		expect(f.assertion).toHaveBeenCalledExactlyOnceWith(
			{ challenge: "challenge" },
			{ signal: f.controller.signal },
		);
		expect(JSON.parse(f.fetcher.mock.calls[1]![1]!.body as string)).toEqual({
			...f.target,
			expectedAccountId: programUser.id,
		});
		expect(f.target.signerAddress).not.toBe(f.grant.authorityAddress);
	});
	it.each(["address", "kind", "policy", "grant-id", "hash"] as const)(
		"rejects a native revoke receipt with changed %s",
		async (field) => {
			const f = await setup(await nativeProgramGrant());
			const revoked = {
				...f.grant,
				signerStatus: "revoked",
				grantStatus: "revoked",
				status: "revoked",
			} as ProgramGrant;
			const replacement =
				field === "kind"
					? await programGrant(undefined, {
							signerStatus: "revoked",
							grantStatus: "revoked",
							status: "revoked",
						})
					: {
							...revoked,
							...(field === "address"
								? { authorityAddress: f.grant.policyAddress }
								: field === "policy"
									? { policyAddress: f.grant.signerAddress }
									: field === "grant-id"
										? { grantId: "999" }
										: { policyHash: "0".repeat(64) }),
						};
			f.complete.snapshot = wireSnapshot([replacement as ProgramGrant]);
			await expect(f.revoke(f.input)).rejects.toThrow();
		},
	);
	it("targets an exact grant and returns only the finalized matching revoked snapshot", async () => {
		const f = await setup();
		const result = await f.revoke(f.input);
		expect(result).toMatchObject({ grants: [{ signerStatus: "revoked", grantStatus: "revoked" }] });
		expect(f.fetcher.mock.calls.map(([url]) => url)).toEqual([
			`/api/v1/account/wallet/grants/revoke?expectedAccountId=account%2Fone&signerAddress=${f.grant.signerAddress}`,
			"/api/v1/account/wallet/grants/revoke-options",
			"/api/v1/account/wallet/grants/revoke",
		]);
		const options = f.fetcher.mock.calls[1]![1]!;
		expect(options.credentials).toBe("include");
		expect(JSON.parse(options.body as string)).toEqual({
			...f.target,
			expectedAccountId: programUser.id,
		});
		expect(f.assertion).toHaveBeenCalledExactlyOnceWith(
			{ challenge: "challenge" },
			{ signal: f.controller.signal },
		);
		expect(JSON.parse(f.fetcher.mock.calls[2]![1]!.body as string)).toEqual({
			operationId: "operation",
			response: f.response,
			expectedAccountId: programUser.id,
		});
	});
	it("cancels before assertion commit without claiming a result", async () => {
		const f = await setup();
		f.assertion.mockImplementationOnce(async () => {
			f.controller.abort();
			throw new DOMException("Cancelled", "AbortError");
		});
		await expect(f.revoke(f.input)).rejects.toThrow("Cancelled");
		expect(f.fetcher).toHaveBeenCalledTimes(2);
	});
	it("recovers an unknown operation after reconstruction without a new prompt or options", async () => {
		const f = await setup();
		const pending = {
			status: "pending",
			operationId: "operation",
			target: f.target,
			signature: "signature",
		};
		f.queue.splice(0, f.queue.length, pending, pending, f.complete);
		await expect(f.revoke(f.input)).resolves.toMatchObject({ grants: [{ status: "revoked" }] });
		expect(f.assertion).not.toHaveBeenCalled();
		expect(f.fetcher.mock.calls.map(([url]) => url)).toEqual([
			`/api/v1/account/wallet/grants/revoke?expectedAccountId=account%2Fone&signerAddress=${f.grant.signerAddress}`,
			"/api/v1/account/wallet/grants/revoke/reconcile",
			"/api/v1/account/wallet/grants/revoke?expectedAccountId=account%2Fone&operationId=operation",
		]);
	});
	it("blocks an unrelated pending revoke before any prompt", async () => {
		const f = await setup();
		f.queue[0] = {
			status: "pending",
			operationId: "other",
			target: { ...f.target, grantId: "999" },
		};
		await expect(f.revoke(f.input)).rejects.toThrow("pending grant revocation");
		expect(f.fetcher).toHaveBeenCalledTimes(1);
		expect(f.assertion).not.toHaveBeenCalled();
	});
	it.each(["target", "signature", "slot", "active", "missing", "signer-only"])(
		"rejects a false confirmed result: %s",
		async (bad) => {
			const f = await setup();
			if (bad === "target") f.complete.target = { ...f.target, grantId: "999" };
			if (bad === "signature") f.complete.signature = "";
			if (bad === "slot") f.complete.finalizedSlot = "18446744073709551616";
			if (bad === "active") f.complete.snapshot = wireSnapshot([f.grant]);
			if (bad === "missing") f.complete.snapshot = wireSnapshot([]);
			if (bad === "signer-only")
				f.complete.snapshot = wireSnapshot([
					{ ...f.grant, signerStatus: "revoked", status: "revoked" },
				]);
			await expect(f.revoke(f.input)).rejects.toThrow("could not be confirmed");
		},
	);
	it("suppresses a completed result when the identity changes at the final check", async () => {
		const f = await setup();
		let reads = 0;
		f.getSession.mockImplementation(async () =>
			++reads < 8 ? programUser : { ...programUser, id: "another" },
		);
		await expect(f.revoke(f.input)).rejects.toThrow("account changed");
	});
	it("retains server recovery after the approval POST is cancelled", async () => {
		const f = await setup();
		f.fetcher
			.mockImplementationOnce(async () => new Response(JSON.stringify(f.queue.shift())))
			.mockImplementationOnce(async () => new Response(JSON.stringify(f.queue.shift())))
			.mockImplementationOnce(async () => {
				f.controller.abort();
				throw new DOMException("Lost response", "AbortError");
			});
		await expect(f.revoke(f.input)).rejects.toThrow("Lost response");
		expect(f.fetcher).toHaveBeenCalledTimes(3);
		// A new document discovers the durable pending operation, never reuses browser proof bytes.
		const resumed = await setup();
		resumed.queue.splice(
			0,
			resumed.queue.length,
			{ status: "pending", operationId: "operation", target: resumed.target },
			resumed.complete,
		);
		await expect(resumed.revoke(resumed.input)).resolves.toMatchObject({
			grants: [{ status: "revoked" }],
		});
		expect(resumed.assertion).not.toHaveBeenCalled();
	});
});
