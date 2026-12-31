import { describe, expect, test } from "bun:test";
import { createGateway, MAX_BODY_BYTES, RPC_PATH, validateRpc } from "./gateway";
import { address, blockhash, compileTransaction, getTransactionEncoder } from "@solana/kit";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import type { SponsorPolicy } from "./kora-policy";
import {
	PasskeyWalletAlgorithm,
	createPasskeyWalletCloseExpiredPolicyInstruction,
	createPasskeyWalletInlineEnrollScopedSignerInstruction,
	encodePasskeyWalletEnrollScopedSignerAction,
	permissions,
	type PasskeyWalletInstruction,
} from "../../../packages/sdk/src/passkey-wallet";

const config = {
	programAddress: "11111111111111111111111111111111",
	genesisHash: "11111111111111111111111111111111",
	rpcPath: RPC_PATH,
} as const;
const request = (method = "getGenesisHash", params: unknown[] = []) =>
	new Request("http://gateway/rpc", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
	});
const sponsoredInstruction = (instruction: PasskeyWalletInstruction) => ({
	programAddress: address(new PublicKey(instruction.programAddress).toBase58()),
	data: instruction.data,
	accounts: instruction.accounts.map((key) => ({
		address: address(new PublicKey(key.address).toBase58()),
		role: (key.isSigner ? 2 : 0) | (key.isWritable ? 1 : 0),
	})),
});
const sponsorRequest = (transaction: string) =>
	new Request("http://gateway/sponsorship", {
		method: "POST",
		headers: { "content-type": "application/json", "x-vegakey-network": "localnet" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "signTransaction",
			params: { transaction },
		}),
	});

describe("public gateway", () => {
	test("forwards canonical Winternitz enrollment and expiry cleanup for the current program", async () => {
		const sponsor = Keypair.generate().publicKey;
		const program = Keypair.generate().publicKey;
		const wallet = Keypair.generate().publicKey;
		const signer = Keypair.generate().publicKey;
		const vault = Keypair.generate().publicKey;
		const policyAddress = PublicKey.findProgramAddressSync(
			[Buffer.from("vegakey-grant-v1"), wallet.toBuffer(), signer.toBuffer()],
			program,
		)[0];
		const input = {
			programAddress: program.toBytes(),
			walletAddress: wallet.toBytes(),
			signerAddress: signer.toBytes(),
			policyAddress: policyAddress.toBytes(),
			controlAddress: PublicKey.findProgramAddressSync(
				[Buffer.from("vegakey-grants-v1"), wallet.toBuffer()],
				program,
			)[0].toBytes(),
			payerAddress: sponsor.toBytes(),
			vaultAddress: vault.toBytes(),
			rootAlgorithm: PasskeyWalletAlgorithm.Falcon512,
			algorithm: PasskeyWalletAlgorithm.Winternitz,
			publicKey: new Uint8Array(41).fill(1),
			grantId: 7n,
			policy: permissions.fullExecution({ validUntil: 2_000_000_000n }),
		};
		const action = encodePasskeyWalletEnrollScopedSignerAction(input);
		const header = Buffer.alloc(18);
		header.writeBigUInt64LE(7n);
		header.writeBigInt64LE(2_000_000_000n, 8);
		header.writeUInt16LE(action.length, 16);
		const signature = Buffer.alloc(666);
		signature[0] = 0x39;
		const enrollment = createPasskeyWalletInlineEnrollScopedSignerInstruction({
			...input,
			authorizationPayload: Buffer.concat([
				header,
				action,
				Buffer.from([37, 0]),
				Buffer.alloc(37),
				Buffer.from([1, 0, 123]),
				signature,
			]),
		});
		const rent = {
			64: 1_336_320,
			128: 1_781_760,
			416: 3_786_240,
			466: 4_134_240,
			1440: 10_913_280,
			1536: 11_581_440,
			8208: 58_018_560,
			20928: 146_549_760,
		};
		const sponsorPolicy: SponsorPolicy = {
			programAddress: program.toBase58(),
			signerAddress: sponsor.toBase58(),
			rent,
		};
		const create = SystemProgram.createAccount({
			fromPubkey: sponsor,
			newAccountPubkey: signer,
			lamports: rent[466],
			space: 466,
			programId: program,
		});
		const creation = {
			programAddress: address(create.programId.toBase58()),
			data: create.data,
			accounts: create.keys.map((key) => ({
				address: address(key.pubkey.toBase58()),
				role: (key.isSigner ? 2 : 0) | (key.isWritable ? 1 : 0),
			})),
		};
		const wire = (instructions: ReturnType<typeof sponsoredInstruction>[]) =>
			Buffer.from(
				getTransactionEncoder().encode(
					compileTransaction({
						version: 1,
						feePayer: { address: address(sponsor.toBase58()) },
						lifetimeConstraint: {
							blockhash: blockhash(config.genesisHash),
							lastValidBlockHeight: 1n,
						},
						config: { computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 },
						instructions,
					}),
				),
			).toString("base64");
		const calls: unknown[] = [];
		const gateway = (policy = sponsorPolicy) =>
			createGateway({
				rpcUrl: "http://rpc",
				ready: async () => ({ ...config, programAddress: program.toBase58() }),
				kora: { url: "http://kora", apiKey: "internal", policy },
				fetch: async (_url, init) => {
					const call = JSON.parse(init.body as string);
					if (_url === "http://rpc")
						return Response.json({
							jsonrpc: "2.0",
							id: 1,
							result: call.method === "getGenesisHash" ? config.genesisHash : { value: true },
						});
					calls.push(call);
					return Response.json({ result: {} });
				},
			});
		const encoded = wire([creation, sponsoredInstruction(enrollment)]);
		expect((await gateway()(sponsorRequest(encoded))).status).toBe(200);
		const cleanup = createPasskeyWalletCloseExpiredPolicyInstruction(input);
		expect((await gateway()(sponsorRequest(wire([sponsoredInstruction(cleanup)])))).status).toBe(
			200,
		);
		const badKey = { ...enrollment, data: Uint8Array.from(enrollment.data) };
		badKey.data.fill(0, 60, 101);
		const unsafeRefund = {
			...cleanup,
			accounts: cleanup.accounts.map((key, position) => ({
				...key,
				address: position === 3 ? sponsor.toBytes() : key.address,
			})),
		};
		for (const transaction of [
			wire([creation, sponsoredInstruction(badKey)]),
			wire([sponsoredInstruction(unsafeRefund)]),
		])
			expect((await gateway()(sponsorRequest(transaction))).status).toBe(403);
		const foreign = Keypair.generate().publicKey;
		const foreignCreation = {
			...creation,
			data: Buffer.from(creation.data!),
		};
		foreignCreation.data.set(foreign.toBytes(), 20);
		const foreignEnrollment = sponsoredInstruction({
			...enrollment,
			programAddress: foreign.toBytes(),
		});
		for (const transaction of [
			wire([foreignCreation, sponsoredInstruction(enrollment)]),
			wire([creation, foreignEnrollment]),
			wire([foreignCreation, foreignEnrollment]),
			wire([sponsoredInstruction({ ...cleanup, programAddress: foreign.toBytes() })]),
		])
			expect((await gateway()(sponsorRequest(transaction))).status).toBe(403);
		expect(calls).toHaveLength(2);
		expect(calls[0]).toMatchObject({
			params: { transaction: encoded, signer_key: sponsor.toBase58(), sig_verify: false },
		});
	});
	test("forwards bounded finalized address history for creation metadata", async () => {
		const forwarded: unknown[] = [];
		const gateway = createGateway({
			rpcUrl: "http://internal",
			ready: async () => config,
			fetch: async (_url, init) => {
				const call = JSON.parse(init.body as string);
				forwarded.push(call);
				return Response.json({ jsonrpc: "2.0", id: call.id, result: [] });
			},
		});
		const connection = new Connection("http://gateway/rpc", {
			fetch: (async (url, init) =>
				gateway(new Request(url as string, init as RequestInit))) as typeof fetch,
		});
		await expect(
			connection.getSignaturesForAddress(
				new PublicKey(config.programAddress),
				{ limit: 64, minContextSlot: 100 },
				"finalized",
			),
		).resolves.toEqual([]);
		await expect(
			connection.getSignaturesForAddress(
				new PublicKey(config.programAddress),
				{ limit: 64, before: "1".repeat(64) },
				"finalized",
			),
		).resolves.toEqual([]);
		expect(forwarded).toHaveLength(2);
		for (const options of [
			undefined,
			{},
			{ limit: 64 },
			{ limit: 65, commitment: "finalized" },
			{ limit: 0, commitment: "finalized" },
			{ limit: 1.5, commitment: "finalized" },
			{ limit: 64, commitment: "confirmed" },
			{ limit: 64, commitment: "finalized", before: "invalid" },
			{ limit: 64, commitment: "finalized", minContextSlot: -1 },
			{ limit: 64, commitment: "finalized", until: "1".repeat(64) },
		]) {
			expect(
				(await gateway(request("getSignaturesForAddress", [config.programAddress, options])))
					.status,
			).toBe(403);
		}
		expect(
			(
				await gateway(
					request("getSignaturesForAddress", ["invalid", { limit: 64, commitment: "finalized" }]),
				)
			).status,
		).toBe(403);
		expect(forwarded).toHaveLength(2);
	});
	test("accepts the account reader's serialized web3 discovery request", async () => {
		let forwarded = 0;
		const gateway = createGateway({
			rpcUrl: "http://internal",
			ready: async () => config,
			fetch: async (_url, init) => {
				forwarded++;
				const call = JSON.parse(init.body as string);
				return Response.json({
					jsonrpc: "2.0",
					id: call.id,
					result: { context: { slot: 1 }, value: [] },
				});
			},
		});
		const connection = new Connection("http://gateway/rpc", {
			fetch: (async (url, init) =>
				gateway(new Request(url as string, init as RequestInit))) as typeof fetch,
		});
		expect(
			await connection.getProgramAccounts(new PublicKey(config.programAddress), {
				commitment: "finalized",
				withContext: true,
				filters: [
					{ dataSize: 1536 },
					{
						memcmp: {
							offset: 0,
							encoding: "base64",
							bytes: Buffer.from("VGGRT001").toString("base64"),
						},
					},
					{ memcmp: { offset: 16, bytes: config.programAddress } },
				],
			}),
		).toEqual({ context: { slot: 1 }, value: [] });
		expect(forwarded).toBe(1);
	});
	test("forwards only finalized wallet-scoped permission discovery", async () => {
		let forwarded = 0;
		const gateway = createGateway({
			rpcUrl: "http://internal",
			ready: async () => config,
			fetch: async () => {
				forwarded++;
				return Response.json({ result: { context: { slot: 1 }, value: [] } });
			},
		});
		const discovery = () => ({
			encoding: "base64",
			commitment: "finalized",
			withContext: true,
			filters: [
				{ dataSize: 1536 },
				{ memcmp: { offset: 0, encoding: "base64", bytes: "VkdHUlQwMDE=" } },
				{ memcmp: { offset: 16, bytes: config.programAddress } },
			],
		});
		for (const options of [discovery(), { ...discovery(), minContextSlot: 1 }])
			expect(
				(await gateway(request("getProgramAccounts", [config.programAddress, options]))).status,
			).toBe(200);
		for (const options of [
			{},
			{ ...discovery(), commitment: "confirmed" },
			{ ...discovery(), withContext: false },
			{ ...discovery(), encoding: "jsonParsed" },
			{ ...discovery(), filters: [] },
			{ ...discovery(), filters: discovery().filters.slice(0, 2) },
			{ ...discovery(), filters: [{ dataSize: 1537 }, ...discovery().filters.slice(1)] },
			{
				...discovery(),
				filters: [
					discovery().filters[0],
					{ memcmp: { offset: 0, encoding: "base64", bytes: "AAAA" } },
					discovery().filters[2],
				],
			},
			{
				...discovery(),
				filters: [
					...discovery().filters.slice(0, 2),
					{ memcmp: { offset: 0, bytes: config.programAddress } },
				],
			},
			{
				...discovery(),
				filters: [...discovery().filters.slice(0, 2), { memcmp: { offset: 16, bytes: "invalid" } }],
			},
			{ ...discovery(), minContextSlot: -1 },
			{ ...discovery(), minContextSlot: 1.5 },
			{ ...discovery(), dataSlice: { offset: 0, length: 1 } },
		])
			expect(
				(await gateway(request("getProgramAccounts", [config.programAddress, options]))).status,
			).toBe(403);
		expect((await gateway(request("getProgramAccounts", ["invalid", discovery()]))).status).toBe(
			403,
		);
		expect(forwarded).toBe(2);
	});
	test("accepts v1 submission/simulation and rejects other versions before forwarding", async () => {
		const transaction = compileTransaction({
			version: 1,
			feePayer: { address: address(config.programAddress) },
			lifetimeConstraint: { blockhash: blockhash(config.genesisHash), lastValidBlockHeight: 1n },
			instructions: [],
		});
		const wire = Buffer.from(getTransactionEncoder().encode(transaction));
		let forwarded = 0;
		const gateway = createGateway({
			rpcUrl: "http://internal",
			ready: async () => config,
			fetch: async () => {
				forwarded++;
				return Response.json({ result: "ok" });
			},
		});
		for (const method of ["sendTransaction", "simulateTransaction"]) {
			expect(
				(await gateway(request(method, [wire.toString("base64"), { encoding: "base64" }]))).status,
			).toBe(200);
			for (const invalid of [
				Buffer.from([1, ...wire]),
				Buffer.from([0x80, ...wire.subarray(1)]),
				Buffer.from([0x82, ...wire.subarray(1)]),
				Buffer.alloc(4097, 0x81),
			])
				expect(
					(await gateway(request(method, [invalid.toString("base64"), { encoding: "base64" }])))
						.status,
				).toBe(400);
			expect(
				(await gateway(request(method, [wire.toString("base64"), { encoding: "base58" }]))).status,
			).toBe(400);
			expect((await gateway(request(method, [wire.toString("base64")]))).status).toBe(400);
		}
		expect(forwarded).toBe(2);
		const message = Buffer.from(transaction.messageBytes).toString("base64");
		expect((await gateway(request("getFeeForMessage", [message]))).status).toBe(200);
		expect((await gateway(request("getFeeForMessage", ["AA=="]))).status).toBe(400);
	});
	test("returns only live public config and never caches it", async () => {
		const gateway = createGateway({ rpcUrl: "http://internal", ready: async () => config });
		const response = await gateway(new Request("http://gateway/config"));
		expect(await response.json()).toEqual(config);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("access-control-allow-origin")).toBeNull();
	});
	test("unavailable deployment fails config, health and RPC closed", async () => {
		let forwarded = 0;
		const gateway = createGateway({
			rpcUrl: "http://internal",
			ready: async () => {
				throw new Error("missing program");
			},
			fetch: async () => {
				forwarded++;
				return Response.json({});
			},
		});
		for (const req of [
			new Request("http://gateway/config"),
			new Request("http://gateway/health"),
			new Request("http://gateway/healthz"),
			request(),
		])
			expect((await gateway(req)).status).toBe(503);
		expect(forwarded).toBe(0);
	});
	test("rejects admin methods, batches, notifications and oversized bodies before forwarding", async () => {
		let forwarded = 0;
		const gateway = createGateway({
			rpcUrl: "http://internal",
			ready: async () => config,
			fetch: async () => {
				forwarded++;
				return Response.json({});
			},
		});
		for (const method of [
			"surfnet_writeProgram",
			"surfnet_setAccount",
			"surfnet_resetNetwork",
			"loadPlugin",
			"getProgramAccounts",
			"accountSubscribe",
		])
			expect((await gateway(request(method))).status).toBe(403);
		for (const body of ["[]", '{"jsonrpc":"2.0","method":"getHealth"}', "{"])
			expect(
				(
					await gateway(
						new Request("http://gateway/rpc", {
							method: "POST",
							headers: { "content-type": "application/json" },
							body,
						}),
					)
				).status,
			).toBe(400);
		expect(
			(
				await gateway(
					new Request("http://gateway/rpc", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: " ".repeat(MAX_BODY_BYTES + 1),
					}),
				)
			).status,
		).toBe(413);
		expect(forwarded).toBe(0);
	});
	test("passes necessary RPC and its exact result without user headers", async () => {
		let captured: Request | undefined;
		const gateway = createGateway({
			rpcUrl: "http://internal",
			ready: async () => config,
			fetch: async (url, init) => {
				captured = new Request(url, init);
				return Response.json({ jsonrpc: "2.0", id: 7, result: "genesis" });
			},
		});
		const req = request();
		req.headers.set("cookie", "secret=value");
		const response = await gateway(req);
		expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 7, result: "genesis" });
		expect(captured?.headers.get("cookie")).toBeNull();
		expect(await captured?.json()).toEqual({
			jsonrpc: "2.0",
			id: 7,
			method: "getGenesisHash",
			params: [],
		});
	});
	test("bounds faucet requests", () => {
		const rpc = (amount: unknown) => ({
			jsonrpc: "2.0",
			id: 1,
			method: "requestAirdrop",
			params: [config.programAddress, amount],
		});
		expect(() => validateRpc(rpc(1_000_000_000))).not.toThrow();
		for (const amount of [-1, 0, 0.5, 10_000_000_001, "100"])
			expect(() => validateRpc(rpc(amount))).toThrow();
	});
	test("times out a stalled body and stalled readiness", async () => {
		const gateway = createGateway({
			rpcUrl: "http://internal",
			ready: () => new Promise(() => {}),
			requestTimeoutMs: 20,
		});
		expect((await gateway(new Request("http://gateway/config"))).status).toBe(504);
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("{"));
			},
		});
		expect(
			(
				await gateway(
					new Request("http://gateway/rpc", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body,
					}),
				)
			).status,
		).toBe(504);
	});
	test("enforces route and media contracts", async () => {
		const gateway = createGateway({ rpcUrl: "http://internal", ready: async () => config });
		expect((await gateway(new Request("http://gateway/rpc"))).status).toBe(405);
		expect(
			(await gateway(new Request("http://gateway/rpc", { method: "POST", body: "{}" }))).status,
		).toBe(415);
		expect((await gateway(new Request("http://gateway/config?url=http://elsewhere"))).status).toBe(
			404,
		);
	});
});
