import { describe, expect, test } from "bun:test";
import { PublicKey } from "@solana/web3.js";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { developmentWalletConfig } from "../deployment/wallet-deployment";
import {
	artifactIdentity,
	base58,
	bootstrapDeployment,
	loadIdentity,
	LOADER,
	programDataAddress,
	privateRpcPort,
	surfpoolStartArgs,
	verifyDeployment,
	trustedSponsorshipSettings,
	trustedSponsorshipProgramAddress,
	superviseKoraBackend,
	type Identity,
	type Rpc,
} from "./runtime";

const fixtureBinary = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1]);
const differentBinary = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2]);
test("trusted sponsorship requires paired persistent credentials and preserves the managed seed identity", async () => {
	expect(trustedSponsorshipSettings({})).toBeUndefined();
	for (const env of [
		{ VEGAKEY_SPONSORSHIP_API_KEY: "key" },
		{ VEGAKEY_SPONSORSHIP_PAYER_SEED: "ab".repeat(32) },
	])
		expect(() => trustedSponsorshipSettings(env)).toThrow("persistent API key and payer seed");
	const settings = trustedSponsorshipSettings({
		VEGAKEY_SPONSORSHIP_API_KEY: "stable",
		VEGAKEY_SPONSORSHIP_PAYER_SEED: "ab".repeat(32),
	})!;
	expect(settings.devnetRpcUrl).toBe("https://api.devnet.solana.com");
	expect(settings.apiKey).toBe("stable");
	const { Keypair } = await import("@solana/web3.js");
	expect(settings.signer.address).toBe(
		(await Keypair.fromSeed(Buffer.alloc(32, 0xab))).publicKey.toBase58(),
	);
	expect(() =>
		trustedSponsorshipSettings({
			VEGAKEY_SPONSORSHIP_API_KEY: "stable",
			VEGAKEY_SPONSORSHIP_PAYER_SEED: "ab".repeat(32),
			VEGAKEY_SPONSORSHIP_DEVNET_RPC_URL: "http://localhost",
		}),
	).toThrow("HTTPS");
});

test("trusted sponsorship selects the Devnet override while retaining Localnet and default programs", () => {
	const identity = artifactIdentity(fixtureBinary);
	const credentials = {
		VEGAKEY_SPONSORSHIP_API_KEY: "stable",
		VEGAKEY_SPONSORSHIP_PAYER_SEED: "ab".repeat(32),
	};
	const defaults = trustedSponsorshipSettings(credentials)!;
	const devnetProgramAddress = artifactIdentity(differentBinary).programAddress;
	const configured = trustedSponsorshipSettings({
		...credentials,
		VEGAKEY_SPONSORSHIP_DEVNET_PROGRAM_ADDRESS: devnetProgramAddress,
	})!;
	expect(configured.devnetProgramAddress).toBe(devnetProgramAddress);
	expect(configured.signer.address).toBe(defaults.signer.address);
	expect(trustedSponsorshipProgramAddress("devnet", identity, configured)).toBe(
		devnetProgramAddress,
	);
	expect(trustedSponsorshipProgramAddress("localnet", identity, configured)).toBe(
		identity.programAddress,
	);
	expect(trustedSponsorshipProgramAddress("devnet", identity, defaults)).toBe(
		identity.programAddress,
	);
	expect(trustedSponsorshipProgramAddress("localnet", identity, defaults)).toBe(
		identity.programAddress,
	);
});

test("trusted sponsorship rejects malformed Devnet pins before startup even without credentials", () => {
	for (const value of [
		"",
		"0".repeat(32),
		"1".repeat(31),
		"1".repeat(33),
		"z".repeat(44),
		` ${artifactIdentity(fixtureBinary).programAddress}`,
		`${artifactIdentity(fixtureBinary).programAddress}\n`,
	])
		expect(() =>
			trustedSponsorshipSettings({
				VEGAKEY_SPONSORSHIP_DEVNET_PROGRAM_ADDRESS: value,
			}),
		).toThrow("VEGAKEY_SPONSORSHIP_DEVNET_PROGRAM_ADDRESS");
});

test("remote sponsor retries startup failure and child exit, and stops publishing on cancellation", async () => {
	const shutdown = new AbortController();
	let attempts = 0;
	let stops = 0;
	const published: (number | undefined)[] = [];
	const task = superviseKoraBackend({
		signal: shutdown.signal,
		retryMs: 1,
		start: async () => {
			const id = ++attempts;
			if (id === 1) throw new Error("temporary RPC outage");
			return {
				id,
				child: { exited: id === 2 ? Promise.resolve(1) : new Promise<number>(() => {}) },
				stop: async () => {
					stops++;
				},
			};
		},
		publish: (backend) => {
			published.push(backend?.id);
			if (backend?.id === 3) shutdown.abort();
		},
	});
	await task;
	expect(attempts).toBe(3);
	expect(stops).toBe(2);
	expect(published).toEqual([undefined, 2, undefined, 3, undefined]);
});

test("remote sponsor cancellation waits for in-flight startup and stops the late child without publishing it", async () => {
	const shutdown = new AbortController();
	let complete!: (backend: {
		child: { exited: Promise<number> };
		stop: () => Promise<void>;
	}) => void;
	let stopped = 0;
	let finished = false;
	const published: unknown[] = [];
	const task = superviseKoraBackend({
		signal: shutdown.signal,
		start: () =>
			new Promise<Parameters<typeof complete>[0]>((resolve) => {
				complete = resolve;
			}),
		publish: (backend) => published.push(backend),
	}).then(() => {
		finished = true;
	});
	shutdown.abort();
	await Promise.resolve();
	expect(finished).toBe(false);
	complete({
		child: { exited: new Promise(() => {}) },
		stop: async () => {
			stopped++;
		},
	});
	await task;
	expect(stopped).toBe(1);
	expect(published).toEqual([undefined]);
	expect(finished).toBe(true);
});
test("hosted Surfpool uses 50ms slots", () => {
	const args = surfpoolStartArgs("/data", {
		version: 1,
		sha256: "a".repeat(64),
		programAddress: "11111111111111111111111111111111",
		genesisHash: "11111111111111111111111111111111",
		initialized: false,
	});
	expect(args.slice(args.indexOf("--slot-time"), args.indexOf("--slot-time") + 2)).toEqual([
		"--slot-time",
		"50",
	]);
});

test("private RPC is optional and cannot replace the public gateway or validator listener", () => {
	expect(privateRpcPort(undefined, 8080)).toBeUndefined();
	expect(privateRpcPort("8898", 8080)).toBe(8898);
	for (const value of ["", "0", "8080", "8899", "65536", "1.5", "Infinity"])
		expect(() => privateRpcPort(value, 8080)).toThrow();
});
type TestAccount = { owner: string; executable: boolean; data: Buffer; lamports?: number };
function ledger(genesisHash: string) {
	const accounts = new Map<string, TestAccount>();
	const writes: unknown[][] = [];
	const freezes: unknown[][] = [];
	function install(binary: Uint8Array) {
		const { programAddress } = artifactIdentity(binary);
		const address = programDataAddress(programAddress);
		const state = Buffer.alloc(36);
		state.writeUInt32LE(2);
		state.set(new PublicKey(address).toBytes(), 4);
		const data = Buffer.alloc(45 + binary.length);
		data.writeUInt32LE(3);
		data.set(binary, 45);
		accounts.set(programAddress, { owner: LOADER, executable: true, data: state });
		accounts.set(address, { owner: LOADER, executable: false, data });
	}
	const rpc: Rpc = async (method, params = []) => {
		if (method === "getHealth") return "ok";
		if (method === "getGenesisHash") return genesisHash;
		if (method === "surfnet_writeProgram") {
			writes.push(params);
			expect(params[3]).toBeNull();
			expect(params[2]).toBe(0);
			expect(accounts.has(String(params[0]))).toBe(false);
			expect(accounts.has(programDataAddress(String(params[0])))).toBe(false);
			install(Buffer.from(String(params[1]), "hex"));
			accounts.get(programDataAddress(String(params[0])))!.data[12] = 1;
			return null;
		}
		if (method === "surfnet_setProgramAuthority") {
			freezes.push(params);
			expect(params[1]).toBeNull();
			expect(writes.some(([address]) => address === params[0])).toBe(true);
			accounts.get(programDataAddress(String(params[0])))!.data[12] = 0;
			return null;
		}
		if (method !== "getAccountInfo") throw new Error(`Unexpected RPC ${method}`);
		const account = accounts.get(String(params[0]));
		return {
			value: account ? { ...account, data: [account.data.toString("base64"), "base64"] } : null,
		};
	};
	return { accounts, writes, freezes, install, rpc };
}

async function withVolume(run: (directory: string) => Promise<void>) {
	const root = process.env.VEGAKEY_TEST_SCRATCH ?? tmpdir();
	await mkdir(root, { recursive: true });
	const directory = await mkdtemp(join(root, "surfpool-test-"));
	try {
		await run(directory);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

describe("current artifact deployment", () => {
	test("keeps artifact identity stable without a private key", () => {
		expect(artifactIdentity(new Uint8Array([1, 2, 3]))).toEqual(
			artifactIdentity(new Uint8Array([1, 2, 3])),
		);
		expect(artifactIdentity(new Uint8Array([1, 2, 3])).programAddress).not.toBe(
			artifactIdentity(new Uint8Array([1, 2, 4])).programAddress,
		);
		expect(base58(new Uint8Array(32))).toBe("11111111111111111111111111111111");
	});
	test("derives the loader PDA with the Solana SDK contract", () => {
		for (const binary of [
			fixtureBinary,
			differentBinary,
			...Array.from({ length: 256 }, (_, i) => new Uint8Array([i])),
		]) {
			const address = artifactIdentity(binary).programAddress;
			const [expected] = PublicKey.findProgramAddressSync(
				[new PublicKey(address).toBuffer()],
				new PublicKey(LOADER),
			);
			expect(programDataAddress(address)).toBe(expected.toBase58());
		}
	});
	test("preserves genesis on restart and refuses changed artifacts or missing ledgers", async () => {
		const root = process.env.VEGAKEY_TEST_SCRATCH ?? tmpdir();
		await mkdir(root, { recursive: true });
		const directory = await mkdtemp(join(root, "surfpool-test-"));
		try {
			const binary = new Uint8Array([1, 2, 3]);
			const identity = await loadIdentity(directory, binary);
			expect(await loadIdentity(directory, binary)).toEqual(identity);
			await expect(loadIdentity(directory, new Uint8Array([9]))).rejects.toThrow("differs");
			await writeFile(
				join(directory, "identity.json"),
				JSON.stringify({ ...identity, initialized: true }),
			);
			await expect(loadIdentity(directory, binary)).rejects.toThrow("Ledger is missing");
			await writeFile(join(directory, "surfnet.sqlite"), "placeholder");
			expect((await loadIdentity(directory, binary)).genesisHash).toBe(identity.genesisHash);
			await rm(join(directory, "identity.json"));
			await expect(loadIdentity(directory, binary)).rejects.toThrow("no identity");
			await rm(join(directory, "surfnet.sqlite"));
			const reset = await loadIdentity(directory, binary);
			expect(reset.genesisHash).not.toBe(identity.genesisHash);
			expect(reset.programAddress).toBe(identity.programAddress);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
	test("uses the configured genesis through pending and initialized restarts", async () => {
		await withVolume(async (directory) => {
			const genesis = base58(new Uint8Array(32).fill(7));
			const pending = await loadIdentity(directory, fixtureBinary, genesis);
			expect(pending.genesisHash).toBe(genesis);
			const pendingBytes = await readFile(join(directory, "identity.json"), "utf8");
			expect(await loadIdentity(directory, fixtureBinary, genesis)).toEqual(pending);
			expect(await readFile(join(directory, "identity.json"), "utf8")).toBe(pendingBytes);
			const args = surfpoolStartArgs(directory, pending);
			expect(args[args.indexOf("--genesis-hash") + 1]).toBe(genesis);
			await writeFile(join(directory, "surfnet.sqlite"), "ledger-preserved");
			const chain = ledger(genesis);
			const ready = await bootstrapDeployment(directory, chain.rpc, pending, fixtureBinary);
			const readyBytes = await readFile(join(directory, "identity.json"), "utf8");
			expect(await loadIdentity(directory, fixtureBinary, genesis)).toEqual(ready);
			expect(await loadIdentity(directory, fixtureBinary)).toEqual(ready);
			await bootstrapDeployment(directory, chain.rpc, ready, fixtureBinary);
			expect(await readFile(join(directory, "identity.json"), "utf8")).toBe(readyBytes);
			expect(await readFile(join(directory, "surfnet.sqlite"), "utf8")).toBe("ledger-preserved");
			expect(chain.writes).toHaveLength(1);
			expect(chain.freezes).toHaveLength(1);
		});
	});
	test("rejects a configured genesis mismatch without changing pending or initialized volumes", async () => {
		for (const initialized of [false, true]) {
			await withVolume(async (directory) => {
				const genesis = base58(new Uint8Array(32).fill(7));
				const identity = await loadIdentity(directory, fixtureBinary, genesis);
				await writeFile(join(directory, "surfnet.sqlite"), "ledger-preserved");
				await writeFile(
					join(directory, "identity.json"),
					JSON.stringify({ ...identity, initialized }),
				);
				const before = await readFile(join(directory, "identity.json"), "utf8");
				const files = await readdir(directory);
				await expect(
					loadIdentity(directory, fixtureBinary, base58(new Uint8Array(32).fill(8))),
				).rejects.toThrow("Configured genesis differs");
				expect(await readFile(join(directory, "identity.json"), "utf8")).toBe(before);
				expect(await readFile(join(directory, "surfnet.sqlite"), "utf8")).toBe("ledger-preserved");
				expect(await readdir(directory)).toEqual(files);
			});
		}
	});
	test("validates configured genesis before creating directories or changing existing identities", async () => {
		await withVolume(async (directory) => {
			const genesis = base58(new Uint8Array(32).fill(7));
			const identity = await loadIdentity(directory, fixtureBinary, genesis);
			await writeFile(join(directory, "surfnet.sqlite"), "ledger-preserved");
			for (const initialized of [false, true]) {
				await writeFile(
					join(directory, "identity.json"),
					JSON.stringify({ ...identity, initialized }),
				);
				const before = await readFile(join(directory, "identity.json"), "utf8");
				const files = await readdir(directory);
				for (const invalid of [
					"",
					"invalid",
					"1".repeat(31),
					"1".repeat(33),
					"z".repeat(44),
					`${genesis} `,
				]) {
					const fresh = join(directory, "not-created");
					await expect(loadIdentity(fresh, fixtureBinary, invalid)).rejects.toThrow(
						"canonical 32-byte base58",
					);
					await expect(stat(fresh)).rejects.toThrow("ENOENT");
					await expect(loadIdentity(directory, fixtureBinary, invalid)).rejects.toThrow(
						"canonical 32-byte base58",
					);
					expect(await readFile(join(directory, "identity.json"), "utf8")).toBe(before);
					expect(await readFile(join(directory, "surfnet.sqlite"), "utf8")).toBe(
						"ledger-preserved",
					);
					expect(await readdir(directory)).toEqual(files);
				}
			}
		});
	});
	test("configured genesis cannot permit another artifact or a historical identity", async () => {
		await withVolume(async (directory) => {
			const genesis = base58(new Uint8Array(32).fill(7));
			const identity = await loadIdentity(directory, fixtureBinary, genesis);
			const original = await readFile(join(directory, "identity.json"), "utf8");
			await expect(loadIdentity(directory, differentBinary, genesis)).rejects.toThrow("differs");
			expect(await readFile(join(directory, "identity.json"), "utf8")).toBe(original);
			const historical = JSON.stringify({ ...identity, version: 7, retainedPrograms: [] });
			await writeFile(join(directory, "identity.json"), historical);
			await expect(loadIdentity(directory, fixtureBinary, genesis)).rejects.toThrow("differs");
			expect(await readFile(join(directory, "identity.json"), "utf8")).toBe(historical);
		});
	});
	test("checks live genesis, executable owner, authority and every program byte", async () => {
		const binary = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1]);
		const identity = { ...artifactIdentity(binary), genesisHash: "expected-genesis" };
		const state = Buffer.alloc(36);
		state.writeUInt32LE(2);
		state.set(new PublicKey(programDataAddress(identity.programAddress)).toBytes(), 4);
		const programData = Buffer.alloc(45 + binary.length);
		programData.writeUInt32LE(3);
		programData.set(binary, 45);
		let genesis = identity.genesisHash;
		let executable = true;
		let owner = LOADER;
		const rpc: Rpc = async (method, params = []) => {
			if (method === "getHealth") return "ok";
			if (method === "getGenesisHash") return genesis;
			const isProgram = params[0] === identity.programAddress;
			return {
				value: {
					owner,
					executable: isProgram && executable,
					data: [(isProgram ? state : programData).toString("base64"), "base64"],
				},
			};
		};
		expect((await verifyDeployment(rpc, identity, binary)).genesisHash).toBe(identity.genesisHash);
		genesis = "another-ledger";
		await expect(verifyDeployment(rpc, identity, binary)).rejects.toThrow("mismatched");
		genesis = identity.genesisHash;
		executable = false;
		await expect(verifyDeployment(rpc, identity, binary)).rejects.toThrow("executable");
		executable = true;
		owner = "wrong-loader";
		await expect(verifyDeployment(rpc, identity, binary)).rejects.toThrow("executable");
		owner = LOADER;
		programData[12] = 1;
		await expect(verifyDeployment(rpc, identity, binary)).rejects.toThrow("immutable");
		programData[12] = 0;
		programData[45] ^= 1;
		await expect(verifyDeployment(rpc, identity, binary)).rejects.toThrow("immutable");
	});

	test("uses the configured chain and permission pins", () => {
		const programAddress = base58(new Uint8Array(32).fill(6));
		const genesisHash = base58(new Uint8Array(32).fill(7));
		const wallet = developmentWalletConfig({
			VEGAKEY_DEPLOY_PROGRAM_ADDRESS: programAddress,
			VEGAKEY_DEPLOY_GENESIS_HASH: genesisHash,
			VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: "/data/test-ledger",
		});
		expect(wallet.programAddress).toBe(programAddress);
		expect(wallet.genesisHash).toBe(genesisHash);
		expect(wallet.permissionVersion).toBe(3);
	});

	test("rejects historical versions, extra fields and malformed identities without rewriting metadata or ledger", async () => {
		await withVolume(async (directory) => {
			const identity = await loadIdentity(directory, fixtureBinary);
			await writeFile(join(directory, "surfnet.sqlite"), "ledger-preserved");
			const withoutHash: Partial<Identity> = { ...identity };
			delete withoutHash.sha256;
			const invalid = [
				null,
				[],
				"identity",
				withoutHash,
				...[2, 3, 4, 5, 6, 7].map((version) => ({ ...identity, version })),
				{ ...identity, retainedPrograms: [] },
				{ ...identity, migrationSource: artifactIdentity(differentBinary) },
				{ ...identity, unknown: true },
				{ ...identity, initialized: "false" },
				{ ...identity, sha256: "A".repeat(64) },
				{ ...identity, programAddress: "1".repeat(33) },
				{ ...identity, genesisHash: "z".repeat(44) },
			];
			const chain = ledger(identity.genesisHash);
			for (const value of invalid) {
				const bytes = JSON.stringify(value);
				await writeFile(join(directory, "identity.json"), bytes);
				await expect(loadIdentity(directory, fixtureBinary)).rejects.toThrow("differs");
				await expect(
					bootstrapDeployment(directory, chain.rpc, value as Identity, fixtureBinary),
				).rejects.toThrow("differs");
				expect(await readFile(join(directory, "identity.json"), "utf8")).toBe(bytes);
				expect(await readFile(join(directory, "surfnet.sqlite"), "utf8")).toBe("ledger-preserved");
			}
			expect(chain.writes).toHaveLength(0);
			expect(chain.freezes).toHaveLength(0);
		});
	});

	test("bootstraps exactly once and preserves initialized state and unrelated accounts on restart", async () => {
		await withVolume(async (directory) => {
			const pending = await loadIdentity(directory, fixtureBinary);
			await writeFile(join(directory, "surfnet.sqlite"), "ledger-preserved");
			const chain = ledger(pending.genesisHash);
			const unrelated = { owner: "unrelated", executable: false, data: Buffer.from([1, 2, 3]) };
			chain.accounts.set("unrelated", structuredClone(unrelated));
			const ready = await bootstrapDeployment(directory, chain.rpc, pending, fixtureBinary);
			expect(ready).toEqual({ ...pending, initialized: true });
			expect(await loadIdentity(directory, fixtureBinary)).toEqual(ready);
			await bootstrapDeployment(directory, chain.rpc, ready, fixtureBinary);
			expect(chain.writes).toEqual([
				[pending.programAddress, Buffer.from(fixtureBinary).toString("hex"), 0, null],
			]);
			expect(chain.freezes).toEqual([[pending.programAddress, null]]);
			expect(chain.accounts.get("unrelated")).toEqual(unrelated);
			expect(await readFile(join(directory, "surfnet.sqlite"), "utf8")).toBe("ledger-preserved");
			chain.accounts.get(programDataAddress(ready.programAddress))!.data[45] ^= 1;
			await expect(verifyDeployment(chain.rpc, ready, fixtureBinary)).rejects.toThrow("immutable");
		});
	});

	test("rejects stale caller identity, changed artifacts and wrong genesis before any bootstrap write", async () => {
		for (const damage of [
			"caller",
			"disk",
			"artifact",
			"genesis",
			"missing-ledger",
			"missing-program",
		] as const) {
			await withVolume(async (directory) => {
				const pending = await loadIdentity(directory, fixtureBinary);
				await writeFile(join(directory, "surfnet.sqlite"), "ledger-preserved");
				const chain = ledger(damage === "genesis" ? "another-chain" : pending.genesisHash);
				if (damage === "caller")
					pending.genesisHash = artifactIdentity(differentBinary).programAddress;
				if (damage === "disk" || damage === "missing-ledger" || damage === "missing-program") {
					await writeFile(
						join(directory, "identity.json"),
						JSON.stringify({ ...pending, initialized: true }),
					);
					if (damage !== "disk") pending.initialized = true;
				}
				if (damage === "missing-ledger") await rm(join(directory, "surfnet.sqlite"));
				await expect(
					bootstrapDeployment(
						directory,
						chain.rpc,
						pending,
						damage === "artifact" ? differentBinary : fixtureBinary,
					),
				).rejects.toThrow();
				expect(chain.writes).toHaveLength(0);
				expect(chain.freezes).toHaveLength(0);
			});
		}
	});

	test("rejects occupied or altered program accounts without repair", async () => {
		for (const damage of [
			"occupied-data",
			"owner",
			"executable",
			"pointer",
			"state",
			"authority",
			"hash",
			"truncated",
			"extra-bytes",
			"data-owner",
			"data-executable",
			"data-state",
			"missing-data",
		] as const) {
			await withVolume(async (directory) => {
				const pending = await loadIdentity(directory, fixtureBinary);
				const chain = ledger(pending.genesisHash);
				chain.install(fixtureBinary);
				const program = chain.accounts.get(pending.programAddress)!;
				const dataAddress = programDataAddress(pending.programAddress);
				const data = chain.accounts.get(dataAddress)!;
				if (damage === "occupied-data") chain.accounts.delete(pending.programAddress);
				if (damage === "owner") program.owner = "unrelated";
				if (damage === "executable") program.executable = false;
				if (damage === "pointer") program.data[4] ^= 1;
				if (damage === "state") program.data.writeUInt32LE(3);
				if (damage === "authority") data.data[12] = 1;
				if (damage === "hash") data.data[45] ^= 1;
				if (damage === "truncated") data.data = data.data.subarray(0, 12);
				if (damage === "extra-bytes") data.data = Buffer.concat([data.data, Buffer.from([0])]);
				if (damage === "data-owner") data.owner = "unrelated";
				if (damage === "data-executable") data.executable = true;
				if (damage === "data-state") data.data.writeUInt32LE(2);
				if (damage === "missing-data") chain.accounts.delete(dataAddress);
				const snapshot = structuredClone(chain.accounts);
				await expect(
					bootstrapDeployment(directory, chain.rpc, pending, fixtureBinary),
				).rejects.toThrow();
				expect(chain.writes).toHaveLength(0);
				expect(chain.freezes).toHaveLength(0);
				expect(chain.accounts).toEqual(snapshot);
				expect(await loadIdentity(directory, fixtureBinary)).toEqual(pending);
			});
		}
	});

	test("verifies creation before freezing and verifies immutability before publishing readiness", async () => {
		for (const phase of ["write", "freeze"] as const) {
			await withVolume(async (directory) => {
				const pending = await loadIdentity(directory, fixtureBinary);
				const chain = ledger(pending.genesisHash);
				const corrupt: Rpc = async (method, params) => {
					const result = await chain.rpc(method, params);
					if (
						method === (phase === "write" ? "surfnet_writeProgram" : "surfnet_setProgramAuthority")
					)
						chain.accounts.get(programDataAddress(pending.programAddress))!.data[45] ^= 1;
					return result;
				};
				await expect(
					bootstrapDeployment(directory, corrupt, pending, fixtureBinary),
				).rejects.toThrow("artifact");
				expect(chain.writes).toHaveLength(1);
				expect(chain.freezes).toHaveLength(phase === "write" ? 0 : 1);
				expect(await loadIdentity(directory, fixtureBinary)).toEqual(pending);
			});
		}
	});

	test("resumes a crash after freezing without rewriting the immutable program", async () => {
		await withVolume(async (directory) => {
			const pending = await loadIdentity(directory, fixtureBinary);
			await writeFile(join(directory, "surfnet.sqlite"), "ledger-preserved");
			const chain = ledger(pending.genesisHash);
			const crash: Rpc = async (method, params) => {
				const result = await chain.rpc(method, params);
				if (method === "surfnet_setProgramAuthority") throw new Error("crash after freeze");
				return result;
			};
			await expect(bootstrapDeployment(directory, crash, pending, fixtureBinary)).rejects.toThrow(
				"crash",
			);
			expect(await loadIdentity(directory, fixtureBinary)).toEqual(pending);
			const ready = await bootstrapDeployment(
				directory,
				chain.rpc,
				await loadIdentity(directory, fixtureBinary),
				fixtureBinary,
			);
			expect(ready.initialized).toBe(true);
			expect(chain.writes).toHaveLength(1);
			expect(chain.freezes).toHaveLength(1);
		});
	});

	test("retries repeated identity publication failures without rewriting or refreezing", async () => {
		await withVolume(async (directory) => {
			const pending = await loadIdentity(directory, fixtureBinary);
			await writeFile(join(directory, "surfnet.sqlite"), "ledger-preserved");
			const chain = ledger(pending.genesisHash);
			await mkdir(join(directory, "identity.json.tmp"));
			for (let attempt = 0; attempt < 2; attempt++) {
				await expect(
					bootstrapDeployment(
						directory,
						chain.rpc,
						await loadIdentity(directory, fixtureBinary),
						fixtureBinary,
					),
				).rejects.toThrow();
				expect(await loadIdentity(directory, fixtureBinary)).toEqual(pending);
			}
			await rm(join(directory, "identity.json.tmp"), { recursive: true });
			expect(
				(await bootstrapDeployment(directory, chain.rpc, pending, fixtureBinary)).initialized,
			).toBe(true);
			expect(chain.writes).toHaveLength(1);
			expect(chain.freezes).toHaveLength(1);
		});
	});

	test("refuses a crash before freeze without mutating the existing mutable program", async () => {
		await withVolume(async (directory) => {
			const pending = await loadIdentity(directory, fixtureBinary);
			const chain = ledger(pending.genesisHash);
			const crash: Rpc = async (method, params) => {
				const result = await chain.rpc(method, params);
				if (method === "surfnet_writeProgram") throw new Error("crash before freeze");
				return result;
			};
			await expect(bootstrapDeployment(directory, crash, pending, fixtureBinary)).rejects.toThrow(
				"crash",
			);
			const snapshot = structuredClone(chain.accounts);
			await expect(
				bootstrapDeployment(
					directory,
					chain.rpc,
					await loadIdentity(directory, fixtureBinary),
					fixtureBinary,
				),
			).rejects.toThrow("immutable");
			expect(chain.writes).toHaveLength(1);
			expect(chain.freezes).toHaveLength(0);
			expect(chain.accounts).toEqual(snapshot);
			expect(await loadIdentity(directory, fixtureBinary)).toEqual(pending);
		});
	});
});
