import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
	permissions,
	exactMints,
	owners,
	unlimited,
	decodePasskeyWalletPermissionPolicy,
	PASSKEY_WALLET_PERMISSION_POLICY_DOMAIN,
} from "@vegakey/sdk/passkey-wallet";
import { createProgramGrantsService, programAddressText } from "./program-grants-service";
import type { AccountService } from "./account-service";
import {
	programGrant,
	nativeProgramGrant,
	programUser as user,
	wireSnapshot,
} from "./program-grants.test-fixtures";

function setup(value: unknown = wireSnapshot(), status = 200) {
	const fetcher = vi
		.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
		.mockResolvedValue(new Response(JSON.stringify(value), { status }));
	const getSession = vi.fn<AccountService["getSession"]>().mockResolvedValue(user);
	return {
		fetcher,
		getSession,
		service: createProgramGrantsService(fetcher, { getSession }),
		input: { expectedIdentity: user, signal: new AbortController().signal },
	};
}
describe("program permission reader", () => {
	it("retains the exact native authority alongside cryptographic grants without an algorithm", async () => {
		const native = await nativeProgramGrant();
		const crypto = await programGrant(undefined, {
			policyAddress: programAddressText(new Uint8Array(32).fill(10)),
		});
		const f = setup(wireSnapshot([native, crypto]));
		const result = await f.service.load(f.input);
		expect(result).toEqual({ ...wireSnapshot(), grants: [native, crypto] });
		if (result.state !== "available") throw new Error("Missing snapshot");
		expect(result.grants[0]).not.toHaveProperty("algorithm");
		expect(result.grants[0]!.authorityAddress).not.toBe(native.signerAddress);
	});
	it.each([
		{ algorithm: "es256" },
		{ authorityAddress: undefined },
		{ authorityAddress: "not-an-address" },
		{ authorityAddress: "1".repeat(32) },
		{ authorityKind: "unknown" },
		{ signerStatus: "pending", status: "pending" },
		{ signerStatus: "prepared", status: "pending" },
	])("rejects ambiguous or invalid native authority fields: %j", async (fields) => {
		const f = setup(wireSnapshot([{ ...(await nativeProgramGrant()), ...fields } as never]));
		await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
	});
	it("rejects native authority fields on a cryptographic grant", async () => {
		const grant = await programGrant();
		const f = setup(wireSnapshot([{ ...grant, authorityAddress: grant.signerAddress } as never]));
		await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
	});
	it.each(["wallet", "vault", "program", "record", "policy", "control"])(
		"rejects a native authority alias of its %s account",
		async (kind) => {
			const grant = await nativeProgramGrant();
			const wire = wireSnapshot([grant]);
			const addresses = {
				wallet: wire.wallet.walletAddress,
				vault: wire.wallet.vaultAddress,
				program: wire.wallet.programAddress,
				record: grant.signerAddress,
				policy: grant.policyAddress,
				control: grant.controlAddress,
			};
			const f = setup({
				...wire,
				grants: [
					{ ...wire.grants[0], authorityAddress: addresses[kind as keyof typeof addresses] },
				],
			});
			await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
		},
	);
	it.each([
		{ remainingNative: "0", status: "exhausted" },
		{ remainingTransactions: "0", status: "exhausted" },
		{ controlEpoch: "1", status: "revoked" },
		{ signerStatus: "revoked", grantStatus: "revoked", status: "revoked" },
		{ walletNonce: "18446744073709551615", status: "unavailable" },
		{ sequence: "18446744073709551615", status: "unavailable" },
	] as const)("shares native status and budget validation: %j", async (fields) => {
		const policy = permissions.transfers({
			validUntil: 2_000_000_000n,
			maxTransactions: 2,
			nativeSol: { total: 99n },
		});
		const grant = await nativeProgramGrant(policy, fields);
		const f = setup(wireSnapshot([grant]));
		expect(await f.service.load(f.input)).toMatchObject({ grants: [{ status: fields.status }] });
		const bad = setup(wireSnapshot([{ ...grant, status: "active" }]));
		await expect(bad.service.load(bad.input)).rejects.toThrow("could not be verified");
	});
	it.each([1, 2])("rejects unsupported raw policy version %s", async (version) => {
		const grant = await programGrant();
		const bytes = Uint8Array.from(atob(grant.policyBase64), (char) => char.charCodeAt(0));
		bytes[0] = version;
		const policyHash = createHash("sha256")
			.update(PASSKEY_WALLET_PERMISSION_POLICY_DOMAIN)
			.update(bytes)
			.digest("hex");
		const f = setup(
			wireSnapshot([{ ...grant, policyBase64: btoa(String.fromCharCode(...bytes)), policyHash }]),
		);
		await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
	});
	it.each(["0", "1"])(
		"rejects instruction counter %s while retaining finite transactions",
		async (remainingInstructions) => {
			const grant = await programGrant(
				permissions.transfers({
					validUntil: 2_000_000_000n,
					maxTransactions: 7,
					nativeSol: { total: 100n },
				}),
			);
			const f = setup(wireSnapshot([grant]));
			expect(await f.service.load(f.input)).toMatchObject({
				grants: [
					{ policy: { version: 3 }, remainingTransactions: "7", remainingInstructions: null },
				],
			});
			const wire = wireSnapshot([grant]);
			const bad = setup({ ...wire, grants: [{ ...wire.grants[0], remainingInstructions }] });
			await expect(bad.service.load(bad.input)).rejects.toThrow();
		},
	);
	it.each([1, 2])("rejects unsupported deployment capability %s", async (permissionVersion) => {
		const f = setup({
			...wireSnapshot(),
			capabilities: { permissionVersion, policyEnrollment: false },
		});
		await expect(f.service.load(f.input)).rejects.toThrow("could not be verified");
	});
	it("fails closed when deployment capability is absent", async () => {
		const { capabilities: _capabilities, ...wire } = wireSnapshot();
		const f = setup(wire);
		expect(await f.service.load(f.input)).toMatchObject({
			capabilities: { permissionVersion: 0, policyEnrollment: false },
		});
	});

	it.each([1796392800000, null, undefined])(
		"reads optional creation metadata: %s",
		async (createdAt) => {
			const grant = await programGrant();
			const wire = wireSnapshot([grant]);
			const { service, input } = setup({ ...wire, grants: [{ ...wire.grants[0], createdAt }] });
			expect(await service.load(input)).toMatchObject({
				grants: [{ createdAt: createdAt ?? null }],
			});
		},
	);
	it.each([-1, 1.5, 8640000000000001, "1796392800000"])(
		"rejects malformed creation metadata: %s",
		async (createdAt) => {
			const wire = wireSnapshot([await programGrant()]);
			const { service, input } = setup({ ...wire, grants: [{ ...wire.grants[0], createdAt }] });
			await expect(service.load(input)).rejects.toThrow("could not be verified");
		},
	);
	it("reads with the account cookie and confirms the identity before and after GET", async () => {
		const grant = await programGrant();
		const { service, input, fetcher, getSession } = setup(wireSnapshot([grant]));
		expect(await service.load(input)).toEqual({ ...wireSnapshot(), grants: [grant] });
		expect(getSession).toHaveBeenCalledTimes(2);
		expect(fetcher).toHaveBeenCalledExactlyOnceWith(
			"/api/v1/account/wallet/grants?expectedAccountId=account%2Fone",
			{
				credentials: "include",
				cache: "no-store",
				referrerPolicy: "same-origin",
				signal: input.signal,
			},
		);
	});
	it.each(["unbound", "pending", "available"])("keeps %s distinct from failure", async (state) => {
		const { service, input } = setup({ ...wireSnapshot(), state });
		expect(await service.load(input)).toMatchObject({ state });
	});
	it.each(["before", "after"])("rejects a switched identity %s the read", async (when) => {
		const { service, input, getSession, fetcher } = setup();
		if (when === "after") getSession.mockResolvedValueOnce(user);
		getSession.mockResolvedValueOnce({ ...user, id: "other-account" });
		await expect(service.load(input)).rejects.toThrow("could not be verified");
		if (when === "before") expect(fetcher).not.toHaveBeenCalled();
	});
	it("rejects an API response for another account", async () => {
		const { service, input } = setup({ ...wireSnapshot(), accountId: "other-account" });
		await expect(service.load(input)).rejects.toThrow("could not be verified");
	});
	it("requires a stable expected account ID", async () => {
		const { service, input, fetcher } = setup();
		await expect(
			service.load({ ...input, expectedIdentity: { name: "Person", email: user.email } }),
		).rejects.toThrow("could not be verified");
		expect(fetcher).not.toHaveBeenCalled();
	});
	it.each([401, 404, 503])(
		"rejects HTTP %s without returning an empty snapshot",
		async (status) => {
			const { service, input } = setup(wireSnapshot(), status);
			await expect(service.load(input)).rejects.toThrow("are unavailable");
		},
	);
	it("rejects cancellation even when the final identity check completes", async () => {
		const { service, getSession } = setup();
		const controller = new AbortController();
		getSession.mockResolvedValueOnce(user).mockImplementationOnce(async () => {
			controller.abort();
			return user;
		});
		await expect(
			service.load({ expectedIdentity: user, signal: controller.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
	});
	it.each(["es256", "ml-dsa-44", "falcon-512", "winternitz"] as const)(
		"decodes %s policies without a signer",
		async (algorithm) => {
			const grant = await programGrant(undefined, { algorithm });
			const { service, input } = setup(wireSnapshot([grant]));
			expect(await service.load(input)).toMatchObject({
				grants: [{ algorithm, policy: { mode: "full-execution" } }],
			});
		},
	);
	it("retains the complete list when supported signer algorithms are mixed", async () => {
		const algorithms = ["es256", "ml-dsa-44", "falcon-512", "winternitz"] as const;
		const grants = await Promise.all(
			algorithms.map((algorithm, index) =>
				programGrant(undefined, {
					algorithm,
					grantId: String(index + 1),
					policyAddress: programAddressText(new Uint8Array(32).fill(index + 10)),
				}),
			),
		);
		const { service, input } = setup(wireSnapshot(grants));
		expect(await service.load(input)).toEqual({ ...wireSnapshot(), grants });
	});
	it("accepts the reported mixed policies with unlimited and capped counters", async () => {
		const reported = [
			[
				"ml-dsa-44",
				"AwBfpxVrAAAAAF/WImsAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAABAQAzkHKNNBFgeb3JEb//ANvUTS7NzPecpuEAOOEAAAAAAA==",
				"d1675c0a6875427ce84797043f5ddf1df4fa9dd589c8b1281355d167ec993094",
			],
			[
				"ml-dsa-44",
				"AwBIpxVrAAAAAFi1FWsAAAAACgAAAAAAAAACAMqaOwAAAAAAAAAAAAA=",
				"a0e8eee2146e81fe1de8595410dba6a62d78399d06fe125d2ce0c3f62a31c6a1",
			],
			[
				"ml-dsa-44",
				"AwAupxVrAAAAAD61FWsAAAAACgAAAAAAAAACAMqaOwAAAAAAAAAAAAA=",
				"9760ff198e584ea403634b0e90d18475f93d6138fbbb538c3f0ceb149695e4ff",
			],
			[
				"falcon-512",
				"AwCRpxVrAAAAAKG1FWsAAAAACgAAAAAAAAAAAAAAAAAAAAABAQEAxvp6877brTo9ZfNqq8l0MbG75MLS9uDkfKYCA0UvXWECAOH1BQAAAAAAAAA=",
				"81b8151c6cca9ce81194d8835ed8cd43577d240259d58ed892db0628a20c909d",
			],
			[
				"winternitz",
				"AwCnpxVrAAAAAKfWImsAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAABAQAzkHKNNBFgeb3JEb//ANvUTS7NzPecpuEAOOEAAAAAAA==",
				"439a7442432f8d802d58250488cf2603edbc04bf56b1b59f907b6e9ce7cfb9c9",
			],
		] as const;
		const grants = await Promise.all(
			reported.map(async ([algorithm, policyBase64, policyHash], index) => {
				const policy = decodePasskeyWalletPermissionPolicy(
					Uint8Array.from(atob(policyBase64), (char) => char.charCodeAt(0)),
				);
				const grant = await programGrant(policy, {
					algorithm,
					grantId: String(index * 2 + 1),
					policyAddress: programAddressText(new Uint8Array(32).fill(index + 10)),
				});
				expect(grant).toMatchObject({ policyBase64, policyHash });
				return grant;
			}),
		);
		const { service, input } = setup({ ...wireSnapshot(grants), chainTime: "1796581315" });
		expect(await service.load(input)).toMatchObject({ grants });
	});
	it.each([
		{ signerStatus: "pending", status: "pending" },
		{ signerStatus: "prepared", status: "pending" },
		{ controlEpoch: "1", status: "revoked" },
		{ grantStatus: "revoked", signerStatus: "pending", status: "revoked" },
		{ signerStatus: "revoked", status: "revoked" },
		{ walletNonce: "18446744073709551615", status: "unavailable" },
	] as const)("accepts snapshot status from chain fields: %j", async (fields) => {
		const grant = await programGrant(undefined, fields);
		const { service, input } = setup(wireSnapshot([grant]));
		expect(await service.load(input)).toMatchObject({ grants: [{ status: fields.status }] });
	});
	it.each([
		{
			policy: permissions.fullExecution({ validUntil: 999999999n }),
			fields: { status: "expired" as const },
		},
		{
			policy: permissions.fullExecution({ validFrom: 1000000001n, validUntil: 2000000000n }),
			fields: { status: "not-started" as const },
		},
		{
			policy: permissions.fullExecution({ validUntil: 2000000000n, maxTransactions: 4 }),
			fields: { remainingTransactions: "0", status: "exhausted" as const },
		},
		{
			policy: permissions.transfers({ validUntil: 2000000000n, nativeSol: { total: 1n } }),
			fields: { remainingNative: "0", status: "exhausted" as const },
		},
	])("checks time and exhausted budgets against the snapshot", async ({ policy, fields }) => {
		const grant = await programGrant(policy, fields);
		const { service, input } = setup(wireSnapshot([grant]));
		expect(await service.load(input)).toMatchObject({ grants: [{ status: fields.status }] });
	});
	it("retains null unlimited counters and exact raw token budgets", async () => {
		const policy = permissions.transfers({
			validUntil: 2000000000n,
			nativeSol: unlimited(),
			tokens: exactMints([
				{
					program: "spl-token",
					mint: new Uint8Array(32).fill(1),
					totalRawAmount: 999999999999999999n,
				},
			]),
			recipients: owners([new Uint8Array(32).fill(2)]),
		});
		const grant = await programGrant(policy);
		const { service, input } = setup(wireSnapshot([grant]));
		expect(await service.load(input)).toMatchObject({
			grants: [
				{
					remainingTransactions: null,
					remainingTokens: ["999999999999999999", ...Array(7).fill("0")],
				},
			],
		});
	});
	it("retains display decimals in canonical token rule order", async () => {
		const grant = await programGrant(
			permissions.transfers({
				validUntil: 2000000000n,
				tokens: exactMints([
					{ program: "spl-token", mint: new Uint8Array(32).fill(1), totalRawAmount: 100_000_000n },
				]),
			}),
			{ tokenDecimals: [6, ...Array(7).fill(null)] },
		);
		const { service, input } = setup(wireSnapshot([grant]));
		expect(await service.load(input)).toMatchObject({
			grants: [
				{
					tokenDecimals: [6, ...Array(7).fill(null)],
					remainingTokens: ["100000000", ...Array(7).fill("0")],
				},
			],
		});
	});
	it.each([
		[6],
		[256, ...Array(7).fill(null)],
		[-1, ...Array(7).fill(null)],
		[1.5, ...Array(7).fill(null)],
		["6", ...Array(7).fill(null)],
		[6, 6, ...Array(6).fill(null)],
	])("rejects invalid or unbound display decimals %j", async (...tokenDecimals) => {
		const grant = await programGrant(
			permissions.transfers({
				validUntil: 2000000000n,
				tokens: exactMints([
					{ program: "spl-token", mint: new Uint8Array(32).fill(1), totalRawAmount: 100_000_000n },
				]),
			}),
		);
		const response = wireSnapshot([grant]);
		const { service, input } = setup({
			...response,
			grants: [{ ...response.grants[0], tokenDecimals }],
		});
		await expect(service.load(input)).rejects.toThrow("could not be verified");
	});
	it.each([
		{ sequence: "01" },
		{ grantId: "18446744073709551616" },
		{ remainingTransactions: "0" },
		{ remainingNative: "1" },
		{ remainingTokens: ["0"] },
		{ remainingTokens: ["1", ...Array(7).fill("0")] },
		{ policyBase64: "AA==" },
		{ policyHash: "0".repeat(64) },
		{ status: "expired" },
		{ algorithm: "unknown" },
		{ signerAddress: "not-an-address" },
		{ signerAddress: "z".repeat(44) },
		{ enrollmentEpoch: "1" },
	])("rejects inconsistent or malformed grant fields: %j", async (fields) => {
		const grant = await programGrant();
		const { service, input } = setup({
			...wireSnapshot(),
			grants: [{ ...wireSnapshot([grant]).grants[0], ...fields }],
		});
		await expect(service.load(input)).rejects.toThrow("could not be verified");
	});
	it("uses chain time even when the policy has expired by the browser clock", async () => {
		const policy = permissions.fullExecution({ validUntil: 1000000001n });
		const grant = await programGrant(policy);
		const { service, input } = setup(wireSnapshot([grant]));
		expect(await service.load(input)).toMatchObject({ grants: [{ status: "active" }] });
	});
	it.each([
		{ checkedAt: -1 },
		{ checkedAt: "1800000000000" },
		{ observedSlot: "18446744073709551616" },
		{ observedSlot: "01" },
		{ chainTime: "-1" },
		{ state: "unknown" },
		{ wallet: { network: "mainnet" } },
	])("rejects malformed snapshot fields: %j", async (fields) => {
		const { service, input } = setup({ ...wireSnapshot(), ...fields });
		await expect(service.load(input)).rejects.toThrow("could not be verified");
	});

	it("rejects noncanonical base64 padding bits", async () => {
		const grant = await programGrant();
		// Change unused padding bits without changing decoded policy bytes.
		const canonical = grant.policyBase64;
		const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
		const position = canonical.indexOf("=") - 1;
		const changed =
			canonical.slice(0, position) +
			alphabet[alphabet.indexOf(canonical[position]!) + 1] +
			canonical.slice(position + 1);
		expect(atob(changed)).toBe(atob(canonical));
		const { service, input } = setup({
			...wireSnapshot(),
			grants: [{ ...wireSnapshot([grant]).grants[0], policyBase64: changed }],
		});
		await expect(service.load(input)).rejects.toThrow("could not be verified");
	});
});
