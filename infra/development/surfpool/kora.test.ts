/// <reference lib="es2023.array" />
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	Keypair,
	PublicKey,
	SystemProgram,
	Transaction,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
	ComputeBudgetProgram,
} from "@solana/web3.js";
import {
	address,
	blockhash as asBlockhash,
	compileTransaction,
	getCompiledTransactionMessageDecoder,
	getTransactionDecoder,
	getTransactionEncoder,
	type V1TransactionConfig,
} from "@solana/kit";
import { createGateway, DEVNET_GENESIS_HASH, RPC_PATH } from "./gateway";
import { validateSponsoredTransaction as validateExampleSponsoredTransaction } from "../../../examples/shared/sponsorship-policy";
import {
	koraConfig,
	SPONSORSHIP_PATH,
	MAX_SPONSOR_LAMPORTS,
	MAX_SPONSORED_TRANSACTION_BYTES,
	SECP256R1_PROGRAM,
	INSTRUCTIONS_SYSVAR,
	validateSponsoredTransaction,
	type SponsorPolicy,
} from "./kora-policy";
import {
	loadKoraSigner,
	startKora,
	loadLocalSigner,
	fundKoraSigner,
	SPONSOR_TARGET_LAMPORTS,
	SPONSOR_REFILL_LAMPORTS,
	koraSignerFromSeed,
	prepareKoraLedger,
	sponsorSubprocessEnvironment,
} from "./kora";
import {
	createPasskeyWalletInlineEnrollScopedSignerInstruction,
	createPasskeyWalletCloseExpiredPolicyInstruction,
	encodePasskeyWalletEnrollScopedSignerAction,
	createPasskeyWalletInlineScopedExecuteInstruction,
	createPasskeyWalletInlineScopedBatchExecuteInstruction,
	encodePasskeyWalletScopedExecuteAction,
	encodePasskeyWalletScopedBatchExecuteAction,
	permissions,
} from "../../../packages/sdk/src/passkey-wallet/permissions";
import {
	PasskeyWalletAlgorithm,
	createPasskeyWalletInlineEnrollNativeAuthorityInstruction,
	encodePasskeyWalletEnrollNativeAuthorityAction,
	createPasskeyWalletInlineActivateSignerInstruction,
	createPasskeyWalletNativeExecuteInstruction,
	createPasskeyWalletNativeBatchExecuteInstruction,
	type PasskeyWalletInstruction,
	type PasskeyWalletCpiAction,
} from "../../../packages/sdk/src/passkey-wallet";
const payer = Keypair.generate();
const account = Keypair.generate();
const program = Keypair.generate().publicKey;
const policy: SponsorPolicy = {
	programAddress: program.toBase58(),
	signerAddress: payer.publicKey.toBase58(),
	rent: {
		64: 1_336_320,
		128: 1_781_760,
		416: 3_786_240,
		466: 4_134_240,
		1440: 10_913_280,
		1536: 11_581_440,
		8208: 58_018_560,
		20928: 146_549_760,
	},
};
const blockhash = Keypair.generate().publicKey.toBase58();
function obsoleteWire(instructions: TransactionInstruction[], v0 = false) {
	const feePayer = payer.publicKey;
	if (v0)
		return Buffer.from(
			new VersionedTransaction(
				new TransactionMessage({
					payerKey: feePayer,
					recentBlockhash: blockhash,
					instructions,
				}).compileToV0Message(),
			).serialize(),
		).toString("base64");
	return new Transaction({ feePayer, recentBlockhash: blockhash })
		.add(...instructions)
		.serialize({ requireAllSignatures: false, verifySignatures: false })
		.toString("base64");
}
const defaultConfig: V1TransactionConfig = {
	computeUnitLimit: 1_400_000,
	loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
};
function wire(
	instructions: TransactionInstruction[],
	config: V1TransactionConfig = defaultConfig,
	feePayer = payer.publicKey,
) {
	const transaction = compileTransaction({
		version: 1,
		feePayer: { address: address(feePayer.toBase58()) },
		lifetimeConstraint: { blockhash: asBlockhash(blockhash), lastValidBlockHeight: 1n },
		config,
		instructions: instructions.map((ix) => ({
			programAddress: address(ix.programId.toBase58()),
			accounts: ix.keys.map((key) => ({
				address: address(key.pubkey.toBase58()),
				role: (key.isWritable ? 1 : 0) | (key.isSigner ? 2 : 0),
			})),
			data: ix.data,
		})),
	});
	return Buffer.from(getTransactionEncoder().encode(transaction)).toString("base64");
}
const create = (space = 8208, lamports = policy.rent[8208], owner = program) =>
	SystemProgram.createAccount({
		fromPubkey: payer.publicKey,
		newAccountPubkey: account.publicKey,
		space,
		lamports,
		programId: owner,
	});
const programIx = (
	tag: number,
	keys = [{ pubkey: account.publicKey, isWritable: true, isSigner: true }],
) => new TransactionInstruction({ programId: program, keys, data: Buffer.from([tag]) });
function scopedEnrollment(
	root: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.MlDsa44,
	algorithm: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.Es256,
) {
	const wallet = Keypair.generate().publicKey;
	const publicKey = new Uint8Array(
		algorithm === PasskeyWalletAlgorithm.Es256
			? 33
			: algorithm === PasskeyWalletAlgorithm.MlDsa44
				? 1312
				: algorithm === PasskeyWalletAlgorithm.Winternitz
					? 41
					: 897,
	).fill(1);
	if (algorithm === PasskeyWalletAlgorithm.Es256) publicKey[0] = 2;
	if (algorithm === PasskeyWalletAlgorithm.Falcon512) publicKey[0] = 9;
	const input = {
		programAddress: program.toBytes(),
		walletAddress: wallet.toBytes(),
		signerAddress: account.publicKey.toBytes(),
		policyAddress: PublicKey.findProgramAddressSync(
			[Buffer.from("vegakey-grant-v1"), wallet.toBuffer(), account.publicKey.toBuffer()],
			program,
		)[0].toBytes(),
		controlAddress: PublicKey.findProgramAddressSync(
			[Buffer.from("vegakey-grants-v1"), wallet.toBuffer()],
			program,
		)[0].toBytes(),
		payerAddress: payer.publicKey.toBytes(),
		vaultAddress: Keypair.generate().publicKey.toBytes(),
		rootAlgorithm: root,
		algorithm,
		publicKey,
		grantId: 7n,
		policy: permissions.fullExecution({ validUntil: 2_000_000_000n }),
	};
	const action = Buffer.from(encodePasskeyWalletEnrollScopedSignerAction(input));
	const header = Buffer.alloc(18);
	header.writeBigUInt64LE(7n);
	header.writeBigInt64LE(2_000_000_000n, 8);
	header.writeUInt16LE(action.length, 16);
	const signature = Buffer.alloc(
		root === PasskeyWalletAlgorithm.Es256
			? 64
			: root === PasskeyWalletAlgorithm.MlDsa44
				? 2420
				: 666,
	);
	if (root === PasskeyWalletAlgorithm.Falcon512) signature[0] = 0x39;
	const result = createPasskeyWalletInlineEnrollScopedSignerInstruction({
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
	return new TransactionInstruction({
		programId: program,
		keys: result.accounts.map((key) => ({
			pubkey: new PublicKey(key.address),
			isWritable: key.isWritable,
			isSigner: key.isSigner,
		})),
		data: Buffer.from(result.data),
	});
}
function es256Proof() {
	const data = Buffer.alloc(182);
	Buffer.from([1, 0, 49, 0, 255, 255, 16, 0, 255, 255, 113, 0, 69, 0, 255, 255]).copy(data);
	return new TransactionInstruction({
		programId: new PublicKey(SECP256R1_PROGRAM),
		keys: [],
		data,
	});
}
function nativeEnrollment(root: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.MlDsa44) {
	const wallet = Keypair.generate().publicKey;
	const input = {
		programAddress: program.toBytes(),
		walletAddress: wallet.toBytes(),
		signerAddress: account.publicKey.toBytes(),
		policyAddress: PublicKey.findProgramAddressSync(
			[Buffer.from("vegakey-grant-v1"), wallet.toBuffer(), account.publicKey.toBuffer()],
			program,
		)[0].toBytes(),
		controlAddress: PublicKey.findProgramAddressSync(
			[Buffer.from("vegakey-grants-v1"), wallet.toBuffer()],
			program,
		)[0].toBytes(),
		payerAddress: payer.publicKey.toBytes(),
		vaultAddress: PublicKey.findProgramAddressSync(
			[Buffer.from("vegakey-vault-v1"), wallet.toBuffer()],
			program,
		)[0].toBytes(),
		rootAlgorithm: root,
		authorityAddress: Keypair.generate().publicKey.toBytes(),
		grantId: 7n,
		policy: permissions.fullExecution({ validUntil: 2_000_000_000n }),
	};
	const action = encodePasskeyWalletEnrollNativeAuthorityAction(input);
	const authorizationPayload = delegateAuthorization(
		action,
		root === PasskeyWalletAlgorithm.Es256
			? 64
			: root === PasskeyWalletAlgorithm.Falcon512
				? 666
				: 2420,
	);
	if (root === PasskeyWalletAlgorithm.Falcon512)
		authorizationPayload[authorizationPayload.length - 666] = 0x39;
	return web3Instruction(
		createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
			...input,
			authorizationPayload,
		}),
	);
}
function web3Instruction(value: PasskeyWalletInstruction) {
	return new TransactionInstruction({
		programId: new PublicKey(value.programAddress),
		keys: value.accounts.map((key) => ({
			pubkey: new PublicKey(key.address),
			isWritable: key.isWritable,
			isSigner: key.isSigner,
		})),
		data: Buffer.from(value.data),
	});
}
function delegateAuthorization(action: Uint8Array, signatureLength = 890) {
	const header = Buffer.alloc(18);
	header.writeBigUInt64LE(7n);
	header.writeBigInt64LE(2_000_000_000n, 8);
	header.writeUInt16LE(action.length, 16);
	return Buffer.concat([
		header,
		action,
		Buffer.from([37, 0]),
		Buffer.alloc(37),
		Buffer.from([1, 0, 123]),
		Buffer.alloc(signatureLength, 1),
	]);
}
function winternitzActivation() {
	return web3Instruction(
		createPasskeyWalletInlineActivateSignerInstruction({
			programAddress: program.toBytes(),
			walletAddress: Keypair.generate().publicKey.toBytes(),
			signerAddress: account.publicKey.toBytes(),
			authorizationPayload: delegateAuthorization(account.publicKey.toBytes()),
		}),
	);
}
describe("development Kora policy", () => {
	test("trusted seed retains the managed payer identity without disclosing credentials to unrelated children", async () => {
		const seed = "ab".repeat(32);
		const expected = await Keypair.fromSeed(Buffer.from(seed, "hex"));
		expect(koraSignerFromSeed(seed).address).toBe(expected.publicKey.toBase58());
		expect(koraSignerFromSeed(seed)).toEqual(koraSignerFromSeed(seed));
		for (const invalid of ["", "A".repeat(64), "0".repeat(63)])
			expect(() => koraSignerFromSeed(invalid)).toThrow();
		expect(
			sponsorSubprocessEnvironment({
				PATH: "/bin",
				VEGAKEY_SPONSORSHIP_API_KEY: "service",
				VEGAKEY_SPONSORSHIP_PAYER_SEED: seed,
				VEGAKEY_KORA_SIGNER: "private",
				KORA_API_KEY: "internal",
			}),
		).toEqual({ PATH: "/bin" });
	});

	test("Devnet ledger preparation never reads balance or airdrops, while mismatched chains fail before funding", async () => {
		const calls: string[] = [];
		const rpc = async (method: string) => {
			calls.push(method);
			return DEVNET_GENESIS_HASH;
		};
		expect(
			await prepareKoraLedger({ network: "devnet", rpc, signerAddress: policy.signerAddress }),
		).toBe(DEVNET_GENESIS_HASH);
		expect(calls).toEqual(["getGenesisHash"]);
		await expect(
			prepareKoraLedger({ network: "localnet", rpc, signerAddress: policy.signerAddress }),
		).rejects.toThrow("offline");
		await expect(
			prepareKoraLedger({
				network: "devnet",
				rpc: async (method) => {
					calls.push(method);
					return blockhash;
				},
				signerAddress: policy.signerAddress,
			}),
		).rejects.toThrow("genesis");
		expect(calls.every((method) => method === "getGenesisHash")).toBe(true);
	});

	test("sponsor routing requires explicit network and authenticates the trusted lane without fallback", async () => {
		const trustedAddress = Keypair.generate().publicKey.toBase58();
		const trustedPolicy = { ...policy, signerAddress: trustedAddress };
		const calls: { url: string; method: string; key: string | null }[] = [];
		const gateway = createGateway({
			rpcUrl: "http://local-rpc",
			sponsorshipApiKey: "stable-key",
			kora: { url: "http://public-kora", apiKey: "public-internal", policy },
			trustedKora: {
				localnet: {
					url: "http://trusted-local",
					apiKey: "local-internal",
					policy: trustedPolicy,
					rpcUrl: "http://local-rpc",
					genesisHash: blockhash,
				},
				devnet: {
					url: "http://trusted-dev",
					apiKey: "dev-internal",
					policy: trustedPolicy,
					rpcUrl: "https://dev-rpc",
					genesisHash: DEVNET_GENESIS_HASH,
				},
			},
			ready: async () => ({
				programAddress: policy.programAddress,
				genesisHash: blockhash,
				rpcPath: RPC_PATH,
			}),
			fetch: async (url, init) => {
				const call = JSON.parse(String(init.body));
				calls.push({ url, method: call.method, key: new Headers(init.headers).get("x-api-key") });
				const result = url.endsWith("rpc")
					? url === "https://dev-rpc"
						? DEVNET_GENESIS_HASH
						: blockhash
					: {
							signer_address: url === "http://public-kora" ? policy.signerAddress : trustedAddress,
						};
				return Response.json({ jsonrpc: "2.0", id: call.id, result });
			},
		});
		const request = (network?: string, key?: string) =>
			new Request("http://gateway/sponsorship", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					...(network === undefined ? {} : { "x-vegakey-network": network }),
					...(key === undefined ? {} : { "x-api-key": key }),
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getPayerSigner", params: [] }),
			});
		for (const [network, key, status] of [
			[undefined, undefined, 400],
			["mainnet", "stable-key", 400],
			["localnet, devnet", "stable-key", 400],
			["devnet", undefined, 401],
			["devnet", "bad", 401],
			["localnet", "bad", 401],
		] as const)
			expect((await gateway(request(network, key))).status).toBe(status);
		expect(calls).toHaveLength(0);
		for (const [network, key, expectedUrl, expectedSigner] of [
			["localnet", undefined, "http://public-kora", policy.signerAddress],
			["localnet", "stable-key", "http://trusted-local", trustedAddress],
			["devnet", "stable-key", "http://trusted-dev", trustedAddress],
		] as const) {
			const response = await gateway(request(network, key));
			expect(response.status).toBe(200);
			expect((await response.json()).result.signer_address).toBe(expectedSigner);
			expect(calls.at(-1)!.url).toBe(expectedUrl);
			expect(calls.at(-1)!.key).not.toBe("stable-key");
		}
	});

	test("the public Localnet signer rejects foreign blockhashes and RPC failures before Kora signing", async () => {
		const tx = wire([create()]);
		let mode: "valid" | "foreign" | "wrong-chain" | "error" = "foreign";
		let signed = 0;
		const gateway = createGateway({
			rpcUrl: "http://local-rpc",
			kora: { url: "http://kora", apiKey: "internal", policy },
			ready: async () => ({
				programAddress: policy.programAddress,
				genesisHash: blockhash,
				rpcPath: RPC_PATH,
			}),
			fetch: async (url, init) => {
				const call = JSON.parse(String(init.body));
				if (url === "http://kora") {
					signed++;
					return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
				}
				if (mode === "error") throw new Error("RPC unavailable");
				if (call.method === "getGenesisHash")
					return Response.json({
						jsonrpc: "2.0",
						id: 1,
						result: mode === "wrong-chain" ? DEVNET_GENESIS_HASH : blockhash,
					});
				expect(call.method).toBe("isBlockhashValid");
				expect(call.params).toEqual([blockhash, { commitment: "confirmed" }]);
				return Response.json({ jsonrpc: "2.0", id: 1, result: { value: mode === "valid" } });
			},
		});
		const request = () =>
			new Request("http://gateway/sponsorship", {
				method: "POST",
				headers: { "content-type": "application/json", "x-vegakey-network": "localnet" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "signTransaction",
					params: { transaction: tx },
				}),
			});
		for (const next of ["foreign", "wrong-chain", "error"] as const) {
			mode = next;
			expect((await gateway(request())).status).toBe(next === "foreign" ? 403 : 503);
		}
		expect(signed).toBe(0);
		mode = "valid";
		expect((await gateway(request())).status).toBe(200);
		expect(signed).toBe(1);
	});
	test("trusted Devnet signing validates its own ledger and blockhash independently of Localnet readiness", async () => {
		const devnetBlockhash = Keypair.generate().publicKey;
		const localWire = wire([create()]);
		const devnetBytes = Buffer.from(localWire, "base64");
		devnetBytes.set(devnetBlockhash.toBytes(), 8);
		const devnetWire = devnetBytes.toString("base64");
		let mode: "valid" | "wrong-chain" | "error" = "valid";
		const calls: string[] = [];
		let signed = 0;
		const backend = { apiKey: "internal", policy };
		const gateway = createGateway({
			rpcUrl: "http://local-rpc",
			sponsorshipApiKey: "stable-key",
			kora: { ...backend, url: "http://public-local" },
			trustedKora: {
				localnet: {
					...backend,
					url: "http://trusted-local",
					rpcUrl: "http://local-rpc",
					genesisHash: blockhash,
				},
				devnet: {
					...backend,
					url: "http://trusted-dev",
					rpcUrl: "https://dev-rpc",
					genesisHash: DEVNET_GENESIS_HASH,
				},
			},
			ready: async () => {
				throw new Error("Localnet is offline");
			},
			fetch: async (url, init) => {
				const call = JSON.parse(String(init.body));
				calls.push(`${url}:${call.method}`);
				if (url === "http://trusted-dev") {
					signed++;
					return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
				}
				expect(url).toBe("https://dev-rpc");
				if (mode === "error") throw new Error("Devnet RPC is unavailable");
				if (call.method === "getGenesisHash")
					return Response.json({
						jsonrpc: "2.0",
						id: 1,
						result: mode === "wrong-chain" ? blockhash : DEVNET_GENESIS_HASH,
					});
				expect(call.method).toBe("isBlockhashValid");
				return Response.json({
					jsonrpc: "2.0",
					id: 1,
					result: { value: call.params[0] === devnetBlockhash.toBase58() },
				});
			},
		});
		const request = (transaction: string) =>
			new Request("http://gateway/sponsorship", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-api-key": "stable-key",
					"x-vegakey-network": "devnet",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "signTransaction",
					params: { transaction },
				}),
			});
		expect((await gateway(request(localWire))).status).toBe(403);
		for (const failure of ["wrong-chain", "error"] as const) {
			mode = failure;
			expect((await gateway(request(devnetWire))).status).toBe(503);
		}
		expect(signed).toBe(0);
		mode = "valid";
		calls.length = 0;
		expect((await gateway(request(devnetWire))).status).toBe(200);
		expect(calls).toEqual([
			"https://dev-rpc:getGenesisHash",
			"https://dev-rpc:isBlockhashValid",
			"http://trusted-dev:signTransaction",
		]);
		expect(signed).toBe(1);
	});

	test("rejects foreign wallet calls, proof targets and account owners", () => {
		for (const validate of [validateSponsoredTransaction, validateExampleSponsoredTransaction]) {
			expect(validate(wire([create(), programIx(135)]), policy)).toHaveLength(64);
			const foreign = Keypair.generate().publicKey;
			const call = programIx(135);
			call.programId = foreign;
			const proofCall = programIx(130, [
				{ pubkey: new PublicKey(INSTRUCTIONS_SYSVAR), isWritable: false, isSigner: false },
			]);
			proofCall.programId = foreign;
			for (const instructions of [
				[call],
				[create(8208, policy.rent[8208], foreign)],
				[create(8208, policy.rent[8208], foreign), programIx(135)],
				[create(), call],
				[create(8208, policy.rent[8208], foreign), call],
				[es256Proof(), proofCall],
			])
				expect(() => validate(wire(instructions), policy)).toThrow();
		}
	});
	test("rejects invalid or reserved sponsor program addresses", () => {
		for (const programAddress of [
			SystemProgram.programId.toBase58(),
			ComputeBudgetProgram.programId.toBase58(),
			SECP256R1_PROGRAM,
			INSTRUCTIONS_SYSVAR,
			"invalid",
			"2".repeat(32),
			"z".repeat(44),
		]) {
			expect(() => koraConfig(programAddress)).toThrow();
			for (const validate of [validateSponsoredTransaction, validateExampleSponsoredTransaction])
				expect(() => validate(wire([programIx(135)]), { ...policy, programAddress })).toThrow();
		}
	});
	test("generates sign-only free pricing config with restrictive payer policy", () => {
		const config = Bun.TOML.parse(koraConfig(program.toBase58())) as {
			kora: { enabled_methods: Record<string, boolean> };
			validation: {
				price: { type: string };
				max_allowed_lamports: number;
				max_priority_fee_lamports: number;
				allowed_transaction_versions: number[];
				allowed_programs: string[];
				fee_payer_policy: { system: Record<string, boolean> };
			};
		};
		expect(config.validation.price.type).toBe("free");
		expect(config.validation.max_allowed_lamports).toBe(MAX_SPONSOR_LAMPORTS);
		expect(config.validation.max_priority_fee_lamports).toBe(1400);
		expect(config.validation.allowed_transaction_versions).toEqual([1]);
		expect(config.validation.allowed_programs).toEqual([
			SystemProgram.programId.toBase58(),
			ComputeBudgetProgram.programId.toBase58(),
			SECP256R1_PROGRAM,
			program.toBase58(),
		]);
		expect(config.kora.enabled_methods.sign_transaction).toBe(true);
		expect(config.kora.enabled_methods.sign_and_send_transaction).toBe(false);
		expect(config.kora.enabled_methods.transfer_transaction).toBe(false);
		expect(config.validation.fee_payer_policy.system.allow_create_account).toBe(true);
		expect(config.validation.fee_payer_policy.system.allow_transfer).toBe(true);
		expect(config.validation.fee_payer_policy.system.allow_assign).toBe(false);
		expect(config.validation.fee_payer_policy.system.allow_allocate).toBe(false);
	});
	test("allows v1 exact rent creates and current wallet calls, rejecting retired refunds", () => {
		expect(validateSponsoredTransaction(wire([create()]), policy)).toHaveLength(64);
		expect(
			validateSponsoredTransaction(wire([create(20928, policy.rent[20928])]), policy),
		).toHaveLength(64);
		expect(validateSponsoredTransaction(wire([programIx(135)]), policy)).toHaveLength(64);
		for (const tag of [130, 135, 136, 137, 138, 139, 141, 143, 147, 148, 149, 168, 169, 170])
			expect(validateSponsoredTransaction(wire([programIx(tag)]), policy)).toHaveLength(64);
		expect(() =>
			validateSponsoredTransaction(
				wire([
					programIx(6, [
						{ pubkey: account.publicKey, isWritable: true, isSigner: true },
						{ pubkey: payer.publicKey, isWritable: true, isSigner: false },
					]),
				]),
				policy,
			),
		).toThrow();
	});
	test("allows more than sixteen wallet instructions while validating every call", () => {
		const instructions = Array.from({ length: 17 }, () => programIx(135));
		expect(validateSponsoredTransaction(wire(instructions), policy)).toHaveLength(64);
		instructions[16] = new TransactionInstruction({
			programId: Keypair.generate().publicKey,
			keys: [],
			data: Buffer.from([0]),
		});
		expect(() => validateSponsoredTransaction(wire(instructions), policy)).toThrow();
	});
	test("bounds the ES256 precompile to canonical offsets immediately before a wallet proof", () => {
		const precompile = new TransactionInstruction({
			programId: new PublicKey(SECP256R1_PROGRAM),
			keys: [],
			data: Buffer.alloc(182),
		});
		Buffer.from([1, 0, 49, 0, 255, 255, 16, 0, 255, 255, 113, 0, 69, 0, 255, 255]).copy(
			precompile.data,
		);
		const activation = programIx(137, [
			{ pubkey: account.publicKey, isWritable: true, isSigner: false },
			{ pubkey: new PublicKey(INSTRUCTIONS_SYSVAR), isWritable: false, isSigner: false },
		]);
		expect(validateSponsoredTransaction(wire([precompile, activation]), policy)).toHaveLength(64);
		for (const instructions of [
			[precompile],
			[activation, precompile],
			[precompile, programIx(137)],
			[precompile, programIx(135)],
		])
			expect(() => validateSponsoredTransaction(wire(instructions), policy)).toThrow();
		for (const field of [0, 1, 4, 8, 10, 12, 14]) {
			const malformed = new TransactionInstruction({
				...precompile,
				data: Buffer.from(precompile.data),
			});
			malformed.data[field] = malformed.data[field]! ^ 1;
			expect(() => validateSponsoredTransaction(wire([malformed, activation]), policy)).toThrow();
		}
		const withAccount = new TransactionInstruction({
			...precompile,
			keys: [{ pubkey: account.publicKey, isSigner: false, isWritable: false }],
		});
		expect(() => validateSponsoredTransaction(wire([withAccount, activation]), policy)).toThrow();
	});
	test("supports exact-rent Falcon and subaccount storage without widening the rent budget", () => {
		for (const size of [128, 1440] as const) {
			expect(
				validateSponsoredTransaction(wire([create(size, policy.rent[size])]), policy),
			).toHaveLength(64);
			expect(() =>
				validateSponsoredTransaction(wire([create(size, policy.rent[size] + 1)]), policy),
			).toThrow();
		}
	});
	test("excludes sponsor from malformed rich grants and other authority/CPI positions", () => {
		const keys = Array.from({ length: 5 }, () => ({
			pubkey: Keypair.generate().publicKey,
			isSigner: false,
			isWritable: true,
		}));
		const system = { pubkey: SystemProgram.programId, isSigner: false, isWritable: false };
		expect(
			validateSponsoredTransaction(wire([programIx(146, [...keys, system])]), policy),
		).toHaveLength(64);
		for (let position = 0; position < keys.length; position++) {
			const changed = [...keys];
			changed[position] = { pubkey: payer.publicKey, isSigner: false, isWritable: true };
			expect(() =>
				validateSponsoredTransaction(wire([programIx(146, [...changed, system])]), policy),
			).toThrow();
		}
		for (const tag of [2, 10, 16, 17, 42, 130, 138, 144, 145, 170])
			for (const isSigner of [false, true])
				expect(() =>
					validateSponsoredTransaction(
						wire([
							programIx(tag, [
								{ pubkey: account.publicKey, isWritable: true, isSigner: false },
								{ pubkey: payer.publicKey, isWritable: true, isSigner },
							]),
						]),
						policy,
					),
				).toThrow();
	});
	test("accepts canonical SDK inline enrollment with sponsor rent payer for every root", () => {
		for (const root of [
			PasskeyWalletAlgorithm.MlDsa44,
			PasskeyWalletAlgorithm.Falcon512,
			PasskeyWalletAlgorithm.Es256,
		] as const) {
			for (const algorithm of [
				PasskeyWalletAlgorithm.MlDsa44,
				PasskeyWalletAlgorithm.Falcon512,
				PasskeyWalletAlgorithm.Es256,
				PasskeyWalletAlgorithm.Winternitz,
			] as const) {
				const ix = scopedEnrollment(root, algorithm);
				const proof = root === PasskeyWalletAlgorithm.Es256 ? [es256Proof()] : [];
				// These fixtures are encoded by Kit as real v1 messages, including the
				// canonical SDK account positions, PDA addresses and action bindings.
				expect(validateSponsoredTransaction(wire([...proof, ix]), policy)).toHaveLength(64);
				const size = algorithm === PasskeyWalletAlgorithm.Winternitz ? 466 : 8208;
				expect(
					validateSponsoredTransaction(
						wire([create(size, policy.rent[size]), ...proof, ix]),
						policy,
					),
				).toHaveLength(64);
			}
		}
	});
	test("accepts canonical SDK native enrollment for every root with exactly one funded record", () => {
		for (const root of [
			PasskeyWalletAlgorithm.MlDsa44,
			PasskeyWalletAlgorithm.Falcon512,
			PasskeyWalletAlgorithm.Es256,
		]) {
			const proof = root === PasskeyWalletAlgorithm.Es256 ? [es256Proof()] : [];
			expect(
				validateSponsoredTransaction(
					wire([create(416, policy.rent[416]), ...proof, nativeEnrollment(root)]),
					policy,
				),
			).toHaveLength(64);
		}
		for (const instructions of [
			[create(416, policy.rent[416])],
			[nativeEnrollment()],
			[nativeEnrollment(), create(416, policy.rent[416])],
			[create(416, policy.rent[416]), nativeEnrollment(), nativeEnrollment()],
			[create(416, policy.rent[416]), create(128, policy.rent[128]), nativeEnrollment()],
			[create(416, policy.rent[416]), nativeEnrollment(), create(128, policy.rent[128])],
			[
				create(416, policy.rent[416]),
				nativeEnrollment(),
				SystemProgram.transfer({
					fromPubkey: payer.publicKey,
					toPubkey: account.publicKey,
					lamports: 1,
				}),
			],
		])
			expect(() => validateSponsoredTransaction(wire(instructions), policy)).toThrow();
	});
	test("native sponsorship rejects wrong storage, rent, authority and proof framing", () => {
		for (const size of [415, 417, 466, 1440, 20928])
			expect(() =>
				validateSponsoredTransaction(
					wire([
						create(size, policy.rent[size as keyof SponsorPolicy["rent"]] ?? policy.rent[416]),
						nativeEnrollment(),
					]),
					policy,
				),
			).toThrow();
		for (const lamports of [policy.rent[416] - 1, policy.rent[416] + 1])
			expect(() =>
				validateSponsoredTransaction(wire([create(416, lamports), nativeEnrollment()]), policy),
			).toThrow();
		const other = Keypair.generate().publicKey;
		expect(() =>
			validateSponsoredTransaction(
				wire([create(416, policy.rent[416], other), nativeEnrollment()]),
				policy,
			),
		).toThrow();
		for (const select of [
			(_ix: TransactionInstruction) => SystemProgram.programId,
			(_ix: TransactionInstruction) => payer.publicKey,
			(_ix: TransactionInstruction) => program,
			...Array.from({ length: 4 }, (_, i) => (ix: TransactionInstruction) => ix.keys[i]!.pubkey),
			(ix: TransactionInstruction) =>
				PublicKey.findProgramAddressSync(
					[Buffer.from("vegakey-vault-v1"), ix.keys[0]!.pubkey.toBuffer()],
					program,
				)[0],
		]) {
			const ix = nativeEnrollment();
			select(ix).toBuffer().copy(ix.data, 60);
			expect(() =>
				validateSponsoredTransaction(wire([create(416, policy.rent[416]), ix]), policy),
			).toThrow();
		}
		for (const mutate of [
			(ix: TransactionInstruction) => {
				ix.data[19] ^= 1;
			},
			(ix: TransactionInstruction) => {
				ix.data[51] ^= 1;
			},
			(ix: TransactionInstruction) => {
				ix.data[59] = 5;
			},
			(ix: TransactionInstruction) => {
				ix.data.writeUInt16LE(0, 92);
			},
			(ix: TransactionInstruction) => {
				ix.data.writeUInt16LE(1281, 92);
			},
			(ix: TransactionInstruction) => {
				ix.data[94] = 2;
			},
			(ix: TransactionInstruction) => {
				ix.data.writeUInt16LE(ix.data.readUInt16LE(17) + 1, 17);
			},
			(ix: TransactionInstruction) => {
				const end = 19 + ix.data.readUInt16LE(17);
				ix.data.writeUInt16LE(36, end);
			},
			(ix: TransactionInstruction) => {
				const end = 58 + ix.data.readUInt16LE(17);
				ix.data.writeUInt16LE(0, end);
			},
			(ix: TransactionInstruction) => {
				ix.data = ix.data.subarray(0, -1);
			},
			(ix: TransactionInstruction) => {
				ix.data = Buffer.concat([ix.data, Buffer.from([0])]);
			},
			(ix: TransactionInstruction) => {
				ix.keys[0]!.isSigner = true;
			},
			(ix: TransactionInstruction) => {
				ix.keys[0]!.isWritable = false;
			},
			(ix: TransactionInstruction) => {
				ix.keys[2]!.isWritable = false;
			},
			(ix: TransactionInstruction) => {
				ix.keys[3]!.pubkey = ix.keys[2]!.pubkey;
			},
			(ix: TransactionInstruction) => {
				ix.keys.push({ pubkey: other, isSigner: false, isWritable: false });
			},
		]) {
			const ix = nativeEnrollment();
			mutate(ix);
			expect(() =>
				validateSponsoredTransaction(wire([create(416, policy.rent[416]), ix]), policy),
			).toThrow();
		}
		for (const instructions of [
			[create(416, policy.rent[416]), nativeEnrollment(PasskeyWalletAlgorithm.Es256)],
			[
				create(416, policy.rent[416]),
				es256Proof(),
				nativeEnrollment(PasskeyWalletAlgorithm.MlDsa44),
			],
			[programIx(23)],
			[programIx(24)],
		])
			expect(() => validateSponsoredTransaction(wire(instructions), policy)).toThrow();
	});
	test("native record and PDA rents share the exact total sponsor cap with signature fees", () => {
		const exactRent = MAX_SPONSOR_LAMPORTS - policy.rent[64] - policy.rent[1536] - 10_000;
		const bounded = { ...policy, rent: { ...policy.rent, 416: exactRent } };
		expect(
			validateSponsoredTransaction(wire([create(416, exactRent), nativeEnrollment()]), bounded),
		).toHaveLength(64);
		expect(() =>
			validateSponsoredTransaction(wire([create(416, exactRent + 1), nativeEnrollment()]), {
				...bounded,
				rent: { ...bounded.rent, 416: exactRent + 1 },
			}),
		).toThrow();
		expect(() =>
			validateSponsoredTransaction(
				wire([create(416, exactRent), nativeEnrollment()], {
					...defaultConfig,
					priorityFeeLamports: 1n,
				}),
				bounded,
			),
		).toThrow();
	});
	test("rejects malformed Winternitz enrollment keys, storage, rent and root proofs", () => {
		const enrollment = () =>
			scopedEnrollment(PasskeyWalletAlgorithm.Falcon512, PasskeyWalletAlgorithm.Winternitz);
		for (const size of [465, 467, 1440, 8208]) {
			expect(() =>
				validateSponsoredTransaction(wire([create(size, policy.rent[466]), enrollment()]), policy),
			).toThrow();
		}
		for (const size of [1440, 8208] as const)
			expect(() =>
				validateSponsoredTransaction(wire([create(size, policy.rent[size]), enrollment()]), policy),
			).toThrow();
		for (const amount of [policy.rent[466] - 1, policy.rent[466] + 1])
			expect(() =>
				validateSponsoredTransaction(wire([create(466, amount), enrollment()]), policy),
			).toThrow();
		for (const mutate of [
			(ix: TransactionInstruction) => {
				ix.data[59] = 4;
			},
			(ix: TransactionInstruction) => {
				ix.data.fill(0, 60, 101);
			},
			(ix: TransactionInstruction) => {
				ix.data = Buffer.concat([ix.data.subarray(0, 60), ix.data.subarray(61)]);
				ix.data.writeUInt16LE(ix.data.readUInt16LE(17) - 1, 17);
			},
			(ix: TransactionInstruction) => {
				ix.data = Buffer.concat([ix.data.subarray(0, 60), Buffer.from([1]), ix.data.subarray(60)]);
				ix.data.writeUInt16LE(ix.data.readUInt16LE(17) + 1, 17);
			},
			(ix: TransactionInstruction) => {
				ix.data = Buffer.concat([ix.data.subarray(0, -666), Buffer.alloc(890, 1)]);
			},
		]) {
			const ix = enrollment();
			mutate(ix);
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
		const wrongOwner = create(466, policy.rent[466], Keypair.generate().publicKey);
		expect(() => validateSponsoredTransaction(wire([wrongOwner, enrollment()]), policy)).toThrow();
		const exactRent = MAX_SPONSOR_LAMPORTS - policy.rent[64] - policy.rent[1536] - 10_000;
		const bounded = { ...policy, rent: { ...policy.rent, 466: exactRent } };
		expect(
			validateSponsoredTransaction(wire([create(466, exactRent), enrollment()]), bounded),
		).toHaveLength(64);
		expect(() =>
			validateSponsoredTransaction(wire([create(466, exactRent + 1), enrollment()]), {
				...bounded,
				rent: { ...bounded.rent, 466: exactRent + 1 },
			}),
		).toThrow();
	});
	async function scopedExecution(algorithm = PasskeyWalletAlgorithm.Winternitz, useVault = false) {
		const activation = winternitzActivation();
		const wallet = activation.keys[0]!.pubkey;
		const input = {
			programAddress: program.toBytes(),
			walletAddress: wallet.toBytes(),
			signerAddress: account.publicKey.toBytes(),
			policyAddress: PublicKey.findProgramAddressSync(
				[Buffer.from("vegakey-grant-v1"), wallet.toBuffer(), account.publicKey.toBuffer()],
				program,
			)[0].toBytes(),
			controlAddress: PublicKey.findProgramAddressSync(
				[Buffer.from("vegakey-grants-v1"), wallet.toBuffer()],
				program,
			)[0].toBytes(),
			vaultAddress: PublicKey.findProgramAddressSync(
				[Buffer.from("vegakey-vault-v1"), wallet.toBuffer()],
				program,
			)[0].toBytes(),
			algorithm,
			action: {
				targetProgram: Keypair.generate().publicKey.toBytes(),
				accounts: [] as PasskeyWalletCpiAction["accounts"],
				data: new Uint8Array(),
			},
		};
		if (useVault)
			input.action.accounts = [{ address: input.vaultAddress, isWritable: true, isSigner: true }];
		const authorization = (action: Uint8Array) => {
			const length =
				algorithm === PasskeyWalletAlgorithm.Winternitz
					? 890
					: algorithm === PasskeyWalletAlgorithm.Es256
						? 64
						: algorithm === PasskeyWalletAlgorithm.Falcon512
							? 666
							: 2420;
			const payload = delegateAuthorization(action, length);
			if (algorithm === PasskeyWalletAlgorithm.Falcon512) payload[payload.length - length] = 0x39;
			return payload;
		};
		const single = web3Instruction(
			createPasskeyWalletInlineScopedExecuteInstruction({
				...input,
				authorizationPayload: authorization(encodePasskeyWalletScopedExecuteAction(input)),
			}),
		);
		const batchInput = { ...input, action: { instructions: [input.action] } };
		const batch = web3Instruction(
			await createPasskeyWalletInlineScopedBatchExecuteInstruction({
				...batchInput,
				authorizationPayload: authorization(
					await encodePasskeyWalletScopedBatchExecuteAction(batchInput),
				),
			}),
		);
		return { activation, input, single, batch };
	}
	test("accepts Winternitz activation and scoped single/batch execution without sponsor CPI access", async () => {
		const { activation, input, single, batch } = await scopedExecution();
		for (const [ix, tag] of [
			[single, 144],
			[batch, 145],
		] as const) {
			expect(ix.data[0]).toBe(tag);
			expect(ix.keys[2]).toEqual({
				pubkey: new PublicKey(input.policyAddress),
				isWritable: true,
				isSigner: false,
			});
			expect(ix.keys[3]).toEqual({
				pubkey: new PublicKey(input.controlAddress),
				isWritable: false,
				isSigner: false,
			});
		}
		for (const ix of [activation, single, batch]) {
			expect(validateSponsoredTransaction(wire([ix]), policy)).toHaveLength(64);
			// Stateless delegates retain readonly execution records and their exact
			// existing signature lengths, with the canonical ES256 precompile.
			for (const length of [64, 666, 2420]) {
				const stateless = new TransactionInstruction({
					...ix,
					keys: ix.keys.map((key, position) => ({
						...key,
						isWritable: position === 1 ? ix.data[0] === 142 : key.isWritable,
					})),
					data: Buffer.concat([ix.data.subarray(0, -890), Buffer.alloc(length, 1)]),
				});
				if (length === 64)
					stateless.keys.push({
						pubkey: new PublicKey(INSTRUCTIONS_SYSVAR),
						isSigner: false,
						isWritable: false,
					});
				expect(
					validateSponsoredTransaction(
						wire([...(length === 64 ? [es256Proof()] : []), stateless]),
						policy,
					),
				).toHaveLength(64);
			}
			const readonly = new TransactionInstruction({
				...ix,
				keys: ix.keys.map((key, position) => ({
					...key,
					isWritable: position === 1 ? false : key.isWritable,
				})),
			});
			expect(() => validateSponsoredTransaction(wire([readonly]), policy)).toThrow();
			for (let position = 0; position < ix.keys.length; position++) {
				const aliased = new TransactionInstruction({
					...ix,
					keys: ix.keys.map((key, index) => ({
						...key,
						pubkey: index === position ? payer.publicKey : key.pubkey,
					})),
				});
				expect(() => validateSponsoredTransaction(wire([aliased]), policy)).toThrow();
			}
			for (const delta of [-1, 1]) {
				const changed = new TransactionInstruction({
					...ix,
					data: delta < 0 ? ix.data.subarray(0, -1) : Buffer.concat([ix.data, Buffer.from([1])]),
				});
				expect(() => validateSponsoredTransaction(wire([changed]), policy)).toThrow();
			}
			const zeroNextKey = new TransactionInstruction({ ...ix, data: Buffer.from(ix.data) });
			zeroNextKey.data.fill(0, zeroNextKey.data.length - 890, zeroNextKey.data.length - 849);
			expect(() => validateSponsoredTransaction(wire([zeroNextKey]), policy)).toThrow();
		}
		for (const mutate of [
			(data: Buffer) => {
				data[19] = data[19]! ^ 1;
			},
			(data: Buffer) => {
				data.writeUInt16LE(31, 17);
			},
			(data: Buffer) => {
				data.writeUInt16LE(1620, 17);
			},
			(data: Buffer) => {
				data.writeUInt16LE(36, 51);
			},
			(data: Buffer) => {
				data.writeUInt16LE(0, 90);
			},
			(data: Buffer) => {
				data.writeUInt16LE(1025, 90);
			},
		]) {
			const ix = winternitzActivation();
			mutate(ix.data);
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
	});
	test("rejects obsolete unscoped single/batch execution without permission accounts", async () => {
		const { single, batch } = await scopedExecution();
		// The removed unscoped builders used the same tags and signed actions,
		// but omitted the policy and control accounts required by the program.
		for (const ix of [single, batch]) {
			const obsolete = new TransactionInstruction({
				...ix,
				keys: ix.keys.filter((_, position) => position !== 2 && position !== 3),
			});
			for (const validate of [validateSponsoredTransaction, validateExampleSponsoredTransaction])
				expect(() => validate(wire([obsolete]), policy)).toThrow();
		}
	});
	test("both sponsorship validators enforce scoped prefixes and allow global privilege promotion", async () => {
		for (const algorithm of [
			PasskeyWalletAlgorithm.Es256,
			PasskeyWalletAlgorithm.Falcon512,
			PasskeyWalletAlgorithm.MlDsa44,
		]) {
			const { single, batch } = await scopedExecution(algorithm, true);
			const proof = algorithm === PasskeyWalletAlgorithm.Es256 ? [es256Proof()] : [];
			for (const validate of [validateSponsoredTransaction, validateExampleSponsoredTransaction]) {
				for (const ix of [single, batch]) {
					expect(validate(wire([...proof, ix]), policy)).toHaveLength(64);
					// The vault may appear again in the CPI table, and the signed
					// action alone grants its CPI signer privilege.
					expect(ix.keys.filter((key) => key.pubkey.equals(ix.keys[4]!.pubkey))).toHaveLength(2);
					const promoted = new TransactionInstruction({
						...ix,
						keys: ix.keys.map((key, position) => ({
							...key,
							isWritable: position < 4 ? true : key.isWritable,
							isSigner: position < 2 ? true : key.isSigner,
						})),
					});
					expect(validate(wire([...proof, promoted]), policy)).toHaveLength(64);
					for (const position of [0, 2, 4]) {
						const readonly = new TransactionInstruction({
							...ix,
							keys: ix.keys.map((key) => ({
								...key,
								isWritable: key.pubkey.equals(ix.keys[position]!.pubkey) ? false : key.isWritable,
							})),
						});
						expect(() => validate(wire([...proof, readonly]), policy)).toThrow();
						// A second instruction can supply a required writable privilege.
						if (algorithm !== PasskeyWalletAlgorithm.MlDsa44)
							expect(validate(wire([...proof, readonly, ...proof, ix]), policy)).toHaveLength(64);
					}
					for (const position of [2, 3, 4]) {
						for (const change of ["missing", "signer", "address"] as const) {
							const keys = ix.keys.map((key) => ({ ...key }));
							if (change === "missing") keys.splice(position, 1);
							if (change === "signer") keys[position]!.isSigner = true;
							if (change === "address") keys[position]!.pubkey = Keypair.generate().publicKey;
							expect(() =>
								validate(wire([...proof, new TransactionInstruction({ ...ix, keys })]), policy),
							).toThrow();
						}
					}
					for (let position = 0; position < 5; position++) {
						for (let other = 0; other < position; other++) {
							const keys = ix.keys.map((key, i) => ({
								...key,
								pubkey: i === position ? ix.keys[other]!.pubkey : key.pubkey,
							}));
							expect(() =>
								validate(wire([...proof, new TransactionInstruction({ ...ix, keys })]), policy),
							).toThrow();
						}
					}
					for (const position of [0, 1, 2, 3]) {
						const keys = [...ix.keys, ix.keys[position]!];
						expect(() =>
							validate(wire([...proof, new TransactionInstruction({ ...ix, keys })]), policy),
						).toThrow();
					}
				}
			}
		}
		const { single, batch } = await scopedExecution();
		for (const ix of [single, batch])
			expect(() => validateExampleSponsoredTransaction(wire([ix]), policy)).toThrow();
	});
	test("rejects canonical SDK native authority execution under the sponsorship policy", async () => {
		const input = {
			programAddress: program.toBytes(),
			walletAddress: Keypair.generate().publicKey.toBytes(),
			signerAddress: account.publicKey.toBytes(),
			policyAddress: Keypair.generate().publicKey.toBytes(),
			controlAddress: Keypair.generate().publicKey.toBytes(),
			vaultAddress: Keypair.generate().publicKey.toBytes(),
			authorityAddress: Keypair.generate().publicKey.toBytes(),
			sequence: 7n,
			expiry: 2_000_000_000n,
		};
		const action = {
			targetProgram: Keypair.generate().publicKey.toBytes(),
			accounts: [],
			data: new Uint8Array(),
		};
		const single = web3Instruction(
			createPasskeyWalletNativeExecuteInstruction({ ...input, action }),
		);
		const batch = web3Instruction(
			await createPasskeyWalletNativeBatchExecuteInstruction({
				...input,
				action: { instructions: [action] },
			}),
		);
		for (const [ix, tag] of [
			[single, 23],
			[batch, 24],
		] as const) {
			expect(ix.data[0]).toBe(tag);
			expect(ix.keys[1]).toEqual({
				pubkey: new PublicKey(input.authorityAddress),
				isWritable: false,
				isSigner: true,
			});
			// Native authority is a runtime signature, not an inline crypto proof.
			for (const validate of [validateSponsoredTransaction, validateExampleSponsoredTransaction])
				expect(() => validate(wire([ix]), policy)).toThrow();
		}
	});
	test("allows only canonical permissionless expiry cleanup with the sponsor excluded", () => {
		const cleanup = () =>
			web3Instruction(
				createPasskeyWalletCloseExpiredPolicyInstruction({
					programAddress: program.toBytes(),
					walletAddress: Keypair.generate().publicKey.toBytes(),
					signerAddress: account.publicKey.toBytes(),
					policyAddress: Keypair.generate().publicKey.toBytes(),
					vaultAddress: Keypair.generate().publicKey.toBytes(),
				}),
			);
		expect(validateSponsoredTransaction(wire([cleanup()]), policy)).toHaveLength(64);
		for (let position = 0; position < 4; position++) {
			for (const change of ["sponsor", "signer", "writable", "alias"] as const) {
				const ix = cleanup();
				if (change === "sponsor") ix.keys[position]!.pubkey = payer.publicKey;
				if (change === "signer") ix.keys[position]!.isSigner = true;
				if (change === "writable") ix.keys[position]!.isWritable = !ix.keys[position]!.isWritable;
				if (change === "alias") ix.keys[position]!.pubkey = ix.keys[(position + 1) % 4]!.pubkey;
				expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
			}
		}
		for (const data of [Buffer.from([150]), Buffer.from([22, 0])]) {
			const ix = cleanup();
			ix.data = data;
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
		for (const delta of [-1, 1]) {
			const ix = cleanup();
			if (delta < 0) ix.keys.pop();
			else
				ix.keys.push({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false });
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
	});
	test("denies sponsor aliasing, changed enrollment roles and additional accounts", () => {
		for (let position = 0; position < 6; position++) {
			if (position === 4) continue;
			const ix = scopedEnrollment();
			ix.keys[position]!.pubkey = payer.publicKey;
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
		for (const position of [0, 1, 2, 3, 5]) {
			const ix = scopedEnrollment();
			ix.keys[position]!.isWritable = !ix.keys[position]!.isWritable;
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
		for (const position of [0, 1, 2, 3, 5]) {
			const ix = scopedEnrollment();
			ix.keys[position]!.isSigner = !ix.keys[position]!.isSigner;
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
		for (const mutate of [
			(ix: TransactionInstruction) => {
				ix.keys.push({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false });
			},
			(ix: TransactionInstruction) => {
				ix.keys.splice(3, 1);
			},
			(ix: TransactionInstruction) => {
				ix.keys[2]!.pubkey = ix.keys[3]!.pubkey;
			},
			(ix: TransactionInstruction) => {
				ix.keys[5]!.pubkey = Keypair.generate().publicKey;
			},
			(ix: TransactionInstruction) => {
				ix.data[0] = 18;
			},
		]) {
			const ix = scopedEnrollment();
			mutate(ix);
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
		const es = scopedEnrollment(PasskeyWalletAlgorithm.Es256);
		expect(() => validateSponsoredTransaction(wire([es]), policy)).toThrow();
		es.keys[6]!.isWritable = true;
		expect(() => validateSponsoredTransaction(wire([es256Proof(), es]), policy)).toThrow();
	});
	test("checks inline enrollment record, nonce, algorithms and bounded proof framing", () => {
		for (const mutate of [
			(data: Buffer) => {
				data[19] = data[19]! ^ 1;
			},
			(data: Buffer) => {
				payer.publicKey.toBuffer().copy(data, 19);
			},
			(data: Buffer) => {
				data[51] = data[51]! ^ 1;
			},
			(data: Buffer) => {
				data[59] = 4;
			},
			(data: Buffer) => {
				data.writeUInt16LE(0, 93);
			},
			(data: Buffer) => {
				data.writeUInt16LE(1281, 93);
			},
			(data: Buffer) => {
				data.writeUInt16LE(data.readUInt16LE(17) + 1, 17);
			},
		]) {
			const ix = scopedEnrollment();
			mutate(ix.data);
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
		for (const delta of [-1, 1]) {
			const ix = scopedEnrollment();
			ix.data = delta < 0 ? ix.data.subarray(0, -1) : Buffer.concat([ix.data, Buffer.from([0])]);
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
	});
	test("reserves PDA rent together with signer rent, fees and all other sponsor use", () => {
		const ix = scopedEnrollment(PasskeyWalletAlgorithm.Falcon512);
		expect(
			validateSponsoredTransaction(wire([create(20928, policy.rent[20928]), ix]), policy),
		).toHaveLength(64);
		for (const instructions of [
			[create(), create(20928, policy.rent[20928]), ix],
			[ix, scopedEnrollment(PasskeyWalletAlgorithm.Falcon512)],
			[
				ix,
				SystemProgram.transfer({
					fromPubkey: payer.publicKey,
					toPubkey: account.publicKey,
					lamports: 1,
				}),
			],
			[ix, programIx(138, [{ pubkey: payer.publicKey, isWritable: true, isSigner: true }])],
			[create(64, policy.rent[64]), ix],
			[create(1536, policy.rent[1536]), ix],
		])
			expect(() => validateSponsoredTransaction(wire(instructions), policy)).toThrow();
		const exactRent = MAX_SPONSOR_LAMPORTS - policy.rent[64] - policy.rent[1536] - 10_000;
		const bounded = { ...policy, rent: { ...policy.rent, 20928: exactRent } };
		expect(
			validateSponsoredTransaction(wire([create(20928, exactRent), ix]), bounded),
		).toHaveLength(64);
		expect(() =>
			validateSponsoredTransaction(wire([create(20928, exactRent + 1), ix]), {
				...bounded,
				rent: { ...bounded.rent, 20928: exactRent + 1 },
			}),
		).toThrow();
		expect(() =>
			validateSponsoredTransaction(
				wire([create(20928, exactRent), ix], { ...defaultConfig, priorityFeeLamports: 1n }),
				bounded,
			),
		).toThrow();
	});
	test("rejects all retired payload, session grant and unscoped enrollment tags", () => {
		for (const validate of [validateSponsoredTransaction, validateExampleSponsoredTransaction])
			for (const tag of [
				0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 40, 41, 42,
				43, 128, 129, 131, 132, 133, 134, 140,
			])
				expect(() => validate(wire([programIx(tag)]), policy)).toThrow();
	});
	test("rejects legacy and v0 instead of falling back", () => {
		for (const v0 of [false, true])
			expect(() => validateSponsoredTransaction(obsoleteWire([create()], v0), policy)).toThrow();
	});
	test("reads all v1 headers before payloads and trailing signatures above 1232 bytes", () => {
		const encoded = wire([create(), scopedEnrollment()]);
		const bytes = Buffer.from(encoded, "base64");
		expect(bytes.length).toBeGreaterThan(1232);
		expect(bytes.length).toBeLessThanOrEqual(MAX_SPONSORED_TRANSACTION_BYTES);
		const decoded = getTransactionDecoder().decode(bytes);
		const [message, end] = getCompiledTransactionMessageDecoder().read(decoded.messageBytes, 0);
		expect(message.version).toBe(1);
		expect(end + Object.keys(decoded.signatures).length * 64).toBe(bytes.length);
		expect(validateSponsoredTransaction(encoded, policy)).toHaveLength(64);
		const truncated = Buffer.from(bytes.subarray(0, -64)).toString("base64");
		expect(() => validateSponsoredTransaction(truncated, policy)).toThrow();
	});
	test("accepts the 4096-byte boundary and rejects larger wire transactions", () => {
		const ix = scopedEnrollment();
		const instructions = [
			create(),
			ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
			ix,
		];
		const remaining =
			MAX_SPONSORED_TRANSACTION_BYTES - Buffer.from(wire(instructions), "base64").length;
		const clientOffset = 58 + ix.data.readUInt16LE(17);
		expect(remaining).toBeGreaterThan(0);
		expect(remaining + 1).toBeLessThanOrEqual(1024);
		ix.data = Buffer.concat([
			ix.data.subarray(0, clientOffset + 3),
			Buffer.alloc(remaining),
			ix.data.subarray(clientOffset + 3),
		]);
		ix.data.writeUInt16LE(remaining + 1, clientOffset);
		const exact = wire(instructions);
		expect(Buffer.from(exact, "base64").length).toBe(4096);
		expect(validateSponsoredTransaction(exact, policy)).toHaveLength(64);
		ix.data = Buffer.concat([ix.data, Buffer.from([0])]);
		expect(() => validateSponsoredTransaction(wire(instructions), policy)).toThrow();
	});
	test("rejects unknown config bits, missing limits and excess resource requests", () => {
		for (const config of [
			{},
			{ ...defaultConfig, computeUnitLimit: undefined },
			{ ...defaultConfig, computeUnitLimit: 0 },
			{ ...defaultConfig, computeUnitLimit: 1_400_001 },
			{ ...defaultConfig, loadedAccountsDataSizeLimit: undefined },
			{ ...defaultConfig, loadedAccountsDataSizeLimit: 0 },
			{ ...defaultConfig, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 + 1 },
			{ ...defaultConfig, heapSize: 65536 },
			{ ...defaultConfig, priorityFeeLamports: 1401n },
			{ ...defaultConfig, computeUnitLimit: 200_000, priorityFeeLamports: 201n },
		])
			expect(() => validateSponsoredTransaction(wire([create()], config), policy)).toThrow();
		expect(
			validateSponsoredTransaction(
				wire([create()], {
					...defaultConfig,
					computeUnitLimit: 200_000,
					priorityFeeLamports: 200n,
					heapSize: 32768,
				}),
				policy,
			),
		).toHaveLength(64);
		for (const mask of [1, 2, 32, 0xffff_ffff]) {
			const bytes = Buffer.from(wire([create()]), "base64");
			bytes.writeUInt32LE(mask, 4);
			expect(() => validateSponsoredTransaction(bytes.toString("base64"), policy)).toThrow();
		}
	});
	test("rejects malformed v1 headers, indices, account roles and signature framing", () => {
		const valid = Buffer.from(wire([create()]), "base64");
		const headerOffset = 42 + valid[41]! * 32 + 8;
		for (const mutate of [
			(bytes: Buffer) => {
				bytes[0] = 0x82;
			},
			(bytes: Buffer) => {
				bytes[1] = 0;
			},
			(bytes: Buffer) => {
				bytes[1] = 4;
			},
			(bytes: Buffer) => {
				bytes[2] = bytes[1]!;
			},
			(bytes: Buffer) => {
				bytes[3] = bytes[41]!;
			},
			(bytes: Buffer) => {
				bytes[40] = 0;
			},
			(bytes: Buffer) => {
				bytes[40] = 17;
			},
			(bytes: Buffer) => {
				bytes[41] = 65;
			},
			(bytes: Buffer) => {
				bytes[headerOffset] = bytes[41]!;
			},
			(bytes: Buffer) => {
				bytes[headerOffset + 4] = bytes[41]!;
			},
			(bytes: Buffer) => {
				bytes.writeUInt16LE(0xffff, headerOffset + 2);
			},
			(bytes: Buffer) => {
				bytes.copy(bytes, 42 + 32, 42, 42 + 32);
			},
		]) {
			const bytes = Buffer.from(valid);
			mutate(bytes);
			expect(() => validateSponsoredTransaction(bytes.toString("base64"), policy)).toThrow();
		}
		for (const bytes of [valid.subarray(0, -1), Buffer.concat([valid, Buffer.from([0])])])
			expect(() => validateSponsoredTransaction(bytes.toString("base64"), policy)).toThrow();
	});
	test("keeps rent creation and signer budgets independent of the larger envelope", () => {
		for (const instructions of [
			[create(), create(), create()],
			[create(20928, policy.rent[20928]), create(20928, policy.rent[20928])],
			[
				programIx(
					0,
					[account, Keypair.generate(), Keypair.generate()].map((key) => ({
						pubkey: key.publicKey,
						isWritable: true,
						isSigner: true,
					})),
				),
			],
		])
			expect(() => validateSponsoredTransaction(wire(instructions), policy)).toThrow();
		for (const role of ["isSigner", "isWritable"] as const) {
			const ix = create();
			ix.keys[1]![role] = false;
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		}
	});
	test("rejects transfer, allocation, wrong rent, owner, size, signer roles, refunds and foreign programs", () => {
		for (const ix of [
			SystemProgram.transfer({
				fromPubkey: payer.publicKey,
				toPubkey: account.publicKey,
				lamports: 1,
			}),
			SystemProgram.allocate({ accountPubkey: payer.publicKey, space: 8208 }),
			create(8208, policy.rent[8208] + 1),
			create(8208, policy.rent[8208] - 1),
			create(8208, policy.rent[8208], SystemProgram.programId),
			create(1),
			programIx(0, [{ pubkey: payer.publicKey, isWritable: true, isSigner: true }]),
			programIx(5, [{ pubkey: payer.publicKey, isWritable: false, isSigner: true }]),
			programIx(130, [{ pubkey: payer.publicKey, isWritable: true, isSigner: true }]),
			programIx(22),
			programIx(128),
			programIx(133),
			programIx(134),
			programIx(6, [
				{ pubkey: account.publicKey, isWritable: true, isSigner: true },
				{ pubkey: program, isWritable: true, isSigner: false },
			]),
			new TransactionInstruction({ programId: account.publicKey, keys: [], data: Buffer.alloc(0) }),
			ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1001 }),
		])
			expect(() => validateSponsoredTransaction(wire([ix]), policy)).toThrow();
		expect(() =>
			validateSponsoredTransaction(
				wire([programIx(135)], defaultConfig, account.publicKey),
				policy,
			),
		).toThrow();
		const valid = wire([create()]);
		for (const malformed of [
			"",
			"AA==",
			valid.slice(0, -4),
			`${valid}AA==`,
			Buffer.concat([Buffer.from(valid, "base64"), Buffer.from([0])]).toString("base64"),
		])
			expect(() => validateSponsoredTransaction(malformed, policy)).toThrow();
	});
	test("startup reads native and Winternitz rent from the ledger and refuses invalid or excessive values", async () => {
		const directory = await mkdtemp(
			join(process.env.VEGAKEY_TEST_SCRATCH ?? tmpdir(), "kora-rent-test-"),
		);
		try {
			for (const target of [416, 466] as const)
				for (const invalid of [-1, NaN, Number.MAX_SAFE_INTEGER + 1, MAX_SPONSOR_LAMPORTS]) {
					const sizes: number[] = [];
					await expect(
						startKora({
							directory,
							programAddress: policy.programAddress,
							rpcUrl: "http://rpc",
							docker: true,
							rpc: async (method, params) => {
								expect(method).toBe("getMinimumBalanceForRentExemption");
								const size = Number(params![0]);
								sizes.push(size);
								return size === target ? invalid : policy.rent[size as keyof SponsorPolicy["rent"]];
							},
						}),
					).rejects.toThrow("Ledger rent exceeds development sponsor budget");
					expect(sizes).toEqual([64, 128, 416, 466, 1440, 1536, 8208, 20928]);
				}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
	test("startup refills the persistent sponsor to 1000 SOL only below 100 SOL", async () => {
		for (const initial of [
			0,
			SPONSOR_REFILL_LAMPORTS - 1,
			SPONSOR_REFILL_LAMPORTS,
			SPONSOR_TARGET_LAMPORTS,
		]) {
			let balance = initial;
			const calls: { method: string; params: unknown[] | undefined }[] = [];
			const rpc = async (method: string, params?: unknown[]) => {
				calls.push({ method, params });
				if (method === "getBalance") return { value: balance };
				if (method === "requestAirdrop") {
					balance += Number(params![1]);
					return "airdrop";
				}
				throw new Error(`Unexpected RPC ${method}`);
			};
			await fundKoraSigner(rpc, policy.signerAddress);
			const airdrops = calls.filter((call) => call.method === "requestAirdrop");
			expect(airdrops).toEqual(
				initial < SPONSOR_REFILL_LAMPORTS
					? [
							{
								method: "requestAirdrop",
								params: [policy.signerAddress, SPONSOR_TARGET_LAMPORTS - initial],
							},
						]
					: [],
			);
			expect(balance).toBe(initial < SPONSOR_REFILL_LAMPORTS ? SPONSOR_TARGET_LAMPORTS : initial);
			calls.length = 0;
			await fundKoraSigner(rpc, policy.signerAddress);
			expect(calls.map((call) => call.method)).toEqual(["getBalance"]);
		}
	});
	test("startup funding rejects invalid balances, RPC failures and cancellation", async () => {
		for (const value of [-1, NaN, Number.MAX_SAFE_INTEGER + 1, undefined])
			await expect(fundKoraSigner(async () => ({ value }), policy.signerAddress)).rejects.toThrow(
				"Invalid Surfpool sponsor balance",
			);
		await expect(
			fundKoraSigner(async (method) => {
				if (method === "getBalance") return { value: 0 };
				throw new Error("Faucet unavailable");
			}, policy.signerAddress),
		).rejects.toThrow("Faucet unavailable");
		const signal = AbortSignal.abort(new Error("Startup cancelled"));
		await expect(
			fundKoraSigner(
				async () => {
					throw new Error("RPC must not run");
				},
				policy.signerAddress,
				signal,
			),
		).rejects.toThrow("Startup cancelled");
	});
	test("startup waits until the full reserve confirms before returning", async () => {
		let reads = 0;
		let requested = false;
		await fundKoraSigner(async (method) => {
			if (method === "requestAirdrop") {
				requested = true;
				return "airdrop";
			}
			expect(method).toBe("getBalance");
			reads++;
			return { value: reads < 3 ? 0 : SPONSOR_TARGET_LAMPORTS };
		}, policy.signerAddress);
		expect(requested).toBe(true);
		expect(reads).toBe(3);
	});
	test("preserves dedicated signer privately across restarts", async () => {
		const directory = await mkdtemp(
			join(process.env.VEGAKEY_TEST_SCRATCH ?? tmpdir(), "kora-test-"),
		);
		try {
			const signer = await loadKoraSigner(directory);
			expect(await loadKoraSigner(directory)).toEqual(signer);
			expect((await stat(join(directory, "kora-signer.json"))).mode & 0o777).toBe(0o600);
			const authority = await loadLocalSigner(directory, "usdc-mint-authority.json");
			expect(authority.address).not.toBe(signer.address);
			expect(await loadLocalSigner(directory, "usdc-mint-authority.json")).toEqual(authority);
			expect((await stat(join(directory, "usdc-mint-authority.json"))).mode & 0o777).toBe(0o600);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
	test("gateway forces expected signer, bounds requests and excludes user credentials", async () => {
		let captured: Request | undefined;
		const gateway = createGateway({
			rpcUrl: "http://rpc",
			kora: { url: "http://kora", apiKey: "internal-key", policy },
			ready: async () => ({
				programAddress: program.toBase58(),
				genesisHash: blockhash,
				rpcPath: RPC_PATH,
				sponsorshipPath: SPONSORSHIP_PATH,
			}),
			fetch: async (url, init) => {
				if (url === "http://rpc") {
					const call = JSON.parse(String(init.body));
					return Response.json({
						jsonrpc: "2.0",
						id: 1,
						result: call.method === "getGenesisHash" ? blockhash : { value: true },
					});
				}
				captured = new Request(url, init);
				return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
			},
		});
		const request = (method: string, params?: unknown) =>
			new Request("http://gateway/sponsorship", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-vegakey-network": "localnet",
					cookie: "user",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			});
		const tx = wire([create()]);
		expect(
			(await gateway(request("signTransaction", { transaction: tx, sig_verify: true }))).status,
		).toBe(200);
		expect(captured!.url).toBe("http://kora/");
		expect(captured!.headers.get("x-api-key")).toBe("internal-key");
		expect(captured!.headers.get("cookie")).toBeNull();
		expect((await captured!.json()).params).toEqual({
			transaction: tx,
			signer_key: policy.signerAddress,
			sig_verify: false,
		});
		for (const [method, params] of [
			["signAndSendTransaction", {}],
			["signTransaction", { transaction: tx, signer_key: account.publicKey.toBase58() }],
			[
				"signTransaction",
				{
					transaction: wire([
						SystemProgram.transfer({
							fromPubkey: payer.publicKey,
							toPubkey: account.publicKey,
							lamports: 1,
						}),
					]),
				},
			],
		] as const)
			expect((await gateway(request(method, params))).status).toBe(403);
		expect((await gateway(request("getPayerSigner", []))).status).toBe(200);
		expect((await gateway(request("getConfig", { secret: true }))).status).toBe(400);
	});
});
