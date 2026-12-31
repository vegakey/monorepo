import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
	hashPasskeyWalletPermissionPolicy,
	permissions,
	PASSKEY_WALLET_PERMISSION_POLICY_DOMAIN,
} from "@vegakey/sdk/passkey-wallet";
import { agentPolicyBase64, createAgentGrantPolicy } from "./agent-grant-policy";
import {
	createAgentGrantService,
	grantBytes,
	parseAgentKeyRequest,
	type AgentGrantFetch,
} from "./agent-grant-service";
import { programAddressText } from "./program-grants-service";
import { programUser } from "./program-grants.test-fixtures";

// SEC1 compressed P-256 generator. The opposite parity is another real curve point.
const key = (parity = "03") =>
	btoa(
		String.fromCharCode(
			...Uint8Array.from(
				(parity + "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296").match(/../g)!,
				(s) => parseInt(s, 16),
			),
		),
	);
const addr = (n: number) => programAddressText(new Uint8Array(32).fill(n));
const policy = (amount = "0.1") =>
	agentPolicyBase64(
		createAgentGrantPolicy(
			{
				mode: "transfers",
				amount,
				recipient: addr(2),
				program: "",
				prefix: "",
				duration: "3600",
				transactions: "10",
			},
			1_800_000_000n,
		),
	);
async function grant(policyBase64 = policy(), publicKey = key()) {
	return {
		publicKey,
		policyBase64,
		policyHash: Array.from(
			await hashPasskeyWalletPermissionPolicy(grantBytes(policyBase64)),
			(byte) => byte.toString(16).padStart(2, "0"),
		).join(""),
		signerAddress: addr(5),
		policyAddress: addr(6),
	};
}
async function setup() {
	const reviewed = await grant();
	const complete = {
		status: "confirmed",
		operationId: "operation",
		grant: { ...reviewed },
		signature: "1".repeat(64),
		wallet: {
			walletAddress: addr(1),
			address: addr(2),
			programAddress: addr(3),
			genesisHash: addr(4),
			domain: btoa(String.fromCharCode(...new Uint8Array(32))),
			publicKey: key(),
			algorithm: "es256",
			rpId: "example.test",
			origins: ["https://example.test"],
			network: "localnet",
		},
	};
	const options = {
		operationId: "operation",
		publicKey: { challenge: "challenge" },
		grant: { ...reviewed },
	};
	const queue: unknown[] = [{ status: "none" }, options, complete];
	const fetcher = vi.fn<AgentGrantFetch>(async () => new Response(JSON.stringify(queue.shift())));
	const getSession = vi.fn(async () => programUser);
	const response = {
		id: "root",
		rawId: "root",
		type: "public-key" as const,
		clientExtensionResults: {},
		response: { authenticatorData: "auth", clientDataJSON: "client", signature: "sig" },
	};
	const assertion = vi.fn(async () => response);
	const wait = vi.fn(async () => {});
	const service = createAgentGrantService(
		fetcher,
		{ getSession },
		{ assertion, wait, attempts: 3 },
	);
	return {
		reviewed,
		options,
		complete,
		queue,
		fetcher,
		getSession,
		assertion,
		wait,
		service,
		input: {
			agent: { version: 1 as const, name: "CLI agent", publicKey: key() },
			policyBase64: reviewed.policyBase64,
			expectedIdentity: programUser,
			signal: new AbortController().signal,
		},
	};
}
describe("agent public requests", () => {
	it("accepts only a real compressed public key and trims the display name", () => {
		expect(
			parseAgentKeyRequest(JSON.stringify({ version: 1, name: " Agent ", publicKey: key() })),
		).toEqual({ version: 1, name: "Agent", publicKey: key() });
	});
	it.each(["privateKey", "secretKey", "policy", "unknown"])("rejects request field %s", (field) => {
		expect(() =>
			parseAgentKeyRequest(
				JSON.stringify({ version: 1, name: "Agent", publicKey: key(), [field]: "secret" }),
			),
		).toThrow("Invalid public request");
	});
});
describe("root-approved agent grant service", () => {
	it("exports the CLI binding while omitting account-service wallet metadata", async () => {
		const f = await setup();
		Object.assign(f.complete.wallet, {
			accountId: programUser.id,
			passkeyId: "main-passkey",
			credentialId: "root-credential",
		});
		const result = await f.service.create(f.input);
		expect(Object.keys(result).toSorted()).toEqual(
			[
				"version",
				"name",
				"publicKey",
				"signerAddress",
				"policyAddress",
				"policyBase64",
				"policyHash",
				"wallet",
			].toSorted(),
		);
		expect(Object.keys(result.wallet).toSorted()).toEqual(
			[
				"walletAddress",
				"address",
				"programAddress",
				"genesisHash",
				"domain",
				"publicKey",
				"algorithm",
				"rpId",
				"origins",
				"network",
			].toSorted(),
		);
		expect(result.publicKey).toBe(f.input.agent.publicKey);
	});
	it("binds options and approval to the exact reviewed key, policy and account", async () => {
		const f = await setup();
		await expect(f.service.create(f.input)).resolves.toMatchObject({
			name: "CLI agent",
			...f.reviewed,
		});
		expect(f.assertion).toHaveBeenCalledExactlyOnceWith(f.options.publicKey, {
			signal: f.input.signal,
		});
		expect(JSON.parse(f.fetcher.mock.calls[1]![1]!.body as string)).toEqual({
			publicKey: f.input.agent.publicKey,
			policyBase64: f.input.policyBase64,
			expectedAccountId: programUser.id,
		});
		expect(f.fetcher.mock.calls[0]![1]).toMatchObject({
			credentials: "include",
			cache: "no-store",
			signal: f.input.signal,
		});
	});
	it.each(["key", "policy"])(
		"rejects options %s mutation before opening native approval",
		async (field) => {
			const f = await setup();
			f.options.grant =
				field === "key" ? await grant(policy(), key("02")) : await grant(policy("0.2"));
			await expect(f.service.create(f.input)).rejects.toThrow("could not be verified");
			expect(f.assertion).not.toHaveBeenCalled();
			expect(f.fetcher).toHaveBeenCalledTimes(2);
		},
	);
	it.each(["signer", "key", "policy"])("rejects final response %s mutation", async (field) => {
		const f = await setup();
		f.complete.grant =
			field === "signer"
				? { ...f.reviewed, signerAddress: addr(9) }
				: field === "key"
					? await grant(policy(), key("02"))
					: await grant(policy("0.2"));
		await expect(f.service.create(f.input)).rejects.toThrow("could not be verified");
	});
	it("rejects an account change during native approval before posting proof", async () => {
		const f = await setup();
		f.assertion.mockImplementation(async () => {
			f.getSession.mockResolvedValue({ ...programUser, id: "other" });
			return {
				id: "root",
				rawId: "root",
				type: "public-key",
				clientExtensionResults: {},
				response: { authenticatorData: "auth", clientDataJSON: "client", signature: "sig" },
			};
		});
		await expect(f.service.create(f.input)).rejects.toThrow("account changed");
		expect(f.fetcher).toHaveBeenCalledTimes(2);
	});
	it("suppresses a confirmed response when the identity changes after the POST", async () => {
		const f = await setup();
		f.fetcher.mockImplementation(async () => {
			const result = f.queue.shift();
			if (result === f.complete) f.getSession.mockResolvedValue({ ...programUser, id: "other" });
			return new Response(JSON.stringify(result));
		});
		await expect(f.service.create(f.input)).rejects.toThrow("account changed");
	});
	it("resumes a confirmed grant with no native prompt or create-options", async () => {
		const f = await setup();
		f.queue.splice(0, f.queue.length, f.complete);
		await expect(
			f.service.resume({ expectedIdentity: programUser, signal: f.input.signal }),
		).resolves.toMatchObject(f.reviewed);
		expect(f.assertion).not.toHaveBeenCalled();
		expect(f.fetcher).toHaveBeenCalledTimes(1);
	});
	it.each([1, 2])("rejects unsupported raw policy version %s during recovery", async (version) => {
		const f = await setup();
		const policyBase64 = btoa(
			String.fromCharCode(version) + atob(f.reviewed.policyBase64).slice(1),
		);
		const policyHash = createHash("sha256")
			.update(PASSKEY_WALLET_PERMISSION_POLICY_DOMAIN)
			.update(grantBytes(policyBase64))
			.digest("hex");
		f.queue.splice(0, f.queue.length, {
			...f.complete,
			grant: { ...f.reviewed, policyBase64, policyHash },
		});
		await expect(
			f.service.resume({ expectedIdentity: programUser, signal: f.input.signal }),
		).rejects.toThrow();
		expect(f.assertion).not.toHaveBeenCalled();
	});
	it("rejects unlimited transactions during recovery", async () => {
		const f = await setup();
		const policyBase64 = agentPolicyBase64(
			permissions.transfers({
				validUntil: 2_000_000_000n,
				nativeSol: { total: 1n },
			}),
		);
		f.queue.splice(0, f.queue.length, { ...f.complete, grant: await grant(policyBase64) });
		await expect(
			f.service.resume({ expectedIdentity: programUser, signal: f.input.signal }),
		).rejects.toThrow("could not be verified");
		expect(f.assertion).not.toHaveBeenCalled();
	});
	it("recovers pending creation without another native approval or duplicate submission", async () => {
		const f = await setup();
		const pending = { ...f.complete, status: "pending" };
		f.queue.splice(0, f.queue.length, pending, pending, f.complete);
		await expect(f.service.create(f.input)).resolves.toMatchObject(f.reviewed);
		expect(f.assertion).not.toHaveBeenCalled();
		expect(f.wait).toHaveBeenCalledTimes(1);
		expect(f.fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/wallet/grants/create?expectedAccountId=account%2Fone",
			"/api/v1/account/wallet/grants/create/reconcile",
			"/api/v1/account/wallet/grants/create?operationId=operation&expectedAccountId=account%2Fone",
		]);
	});
	it("blocks a different pending policy before any prompt or submission", async () => {
		const f = await setup();
		f.queue.splice(0, f.queue.length, {
			...f.complete,
			status: "pending",
			grant: await grant(policy("0.2")),
		});
		await expect(f.service.create(f.input)).rejects.toThrow("previous grant is pending");
		expect(f.assertion).not.toHaveBeenCalled();
		expect(f.fetcher).toHaveBeenCalledTimes(1);
	});
});
