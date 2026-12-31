import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	chmod,
	mkdtemp,
	mkdir,
	readFile,
	readdir,
	realpath,
	symlink,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
	DEVNET_GENESIS,
	DEVNET_RPC,
	FEATURES,
	checkRuntime,
	commandRunner,
	deployDevnet,
	parseArgs,
	type Dependencies,
	type Options,
} from "./devnet";

const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const binary = Buffer.alloc(256);
binary.set([0x7f, 0x45, 0x4c, 0x46]);
binary.writeUInt32LE(3, 48);
const sha256 = createHash("sha256").update(binary).digest("hex");
const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const encoded = (data: Buffer, owner: string, executable = false) => ({
	lamports: 1_000_000,
	data: [data.toString("base64"), "base64"],
	owner,
	executable,
});

async function fixture() {
	const root = await realpath(await mkdtemp(join(tmpdir(), "vegakey-devnet-test-")));
	roots.push(root);
	const payer = Keypair.generate();
	const payerPath = join(root, "caller.json");
	await writeFile(payerPath, JSON.stringify(Array.from(payer.secretKey)), { mode: 0o600 });
	const calls: { method: string; params: unknown[] }[] = [];
	const commands: { command: string[]; env?: Record<string, string> | undefined }[] = [];
	const logs: string[] = [];
	const state = {
		genesis: DEVNET_GENESIS,
		featureActive: true,
		simulationError: null as unknown,
		balance: 10_000_000_000,
		deployed: false,
		deployFails: false,
		wrongAuthority: false,
		wrongBytes: false,
		genesisChecks: 0,
		changeGenesisAt: Infinity,
		buffers: new Map<string, ReturnType<typeof encoded>>(),
	};
	const localKeyPath = join(
		root,
		"programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json",
	);
	const localProgram = Keypair.generate();
	await mkdir(join(root, "programs/vega/target/deploy"), { recursive: true });
	await writeFile(localKeyPath, JSON.stringify(Array.from(localProgram.secretKey)), {
		mode: 0o600,
	});
	const programPath = join(root, ".vegakey/devnet/shared-program-keypair.json");
	const deps: Dependencies = {
		root,
		available: () => true,
		log: (message) => logs.push(message),
		rpc: async (method, params = []) => {
			calls.push({ method, params });
			switch (method) {
				case "getGenesisHash":
					return ++state.genesisChecks >= state.changeGenesisAt ? "changed" : state.genesis;
				case "getSlot":
					return 10;
				case "getLatestBlockhash":
					return { value: { blockhash: DEVNET_GENESIS } };
				case "simulateTransaction": {
					const wire = Buffer.from(params[0] as string, "base64");
					expect(wire[0]).toBe(0x81);
					expect(wire.length).toBeGreaterThan(1232);
					expect(wire.length).toBeLessThanOrEqual(4096);
					expect(params[1]).toEqual({
						encoding: "base64",
						commitment: "confirmed",
						sigVerify: false,
						replaceRecentBlockhash: true,
					});
					return { value: { err: state.simulationError, unitsConsumed: 1000 } };
				}
				case "getBalance":
					return { value: state.balance };
				case "getMinimumBalanceForRentExemption":
					return 1_000_000;
				case "getAccountInfo": {
					if (Object.values(FEATURES).includes(params[0] as string)) {
						const data = Buffer.alloc(9);
						data[0] = state.featureActive ? 1 : 0;
						data.writeBigUInt64LE(5n, 1);
						return { value: encoded(data, "Feature111111111111111111111111111111111111") };
					}
					if (state.buffers.has(params[0] as string))
						return { value: state.buffers.get(params[0] as string) };
					if (!state.deployed) return { value: null };
					const key = Keypair.fromSecretKey(
						Uint8Array.from(JSON.parse(await readFile(programPath, "utf8"))),
					);
					const [dataAddress] = PublicKey.findProgramAddressSync(
						[key.publicKey.toBuffer()],
						loader,
					);
					if (params[0] === key.publicKey.toBase58()) {
						const data = Buffer.alloc(36);
						data.writeUInt32LE(2);
						data.set(dataAddress.toBuffer(), 4);
						return { value: encoded(data, loader.toBase58(), true) };
					}
					if (params[0] === dataAddress.toBase58()) {
						const data = Buffer.alloc(45 + binary.length);
						data.writeUInt32LE(3);
						data[12] = 1;
						data.set((state.wrongAuthority ? Keypair.generate() : payer).publicKey.toBuffer(), 13);
						data.set(binary, 45);
						if (state.wrongBytes) data[60] = 1;
						return { value: encoded(data, loader.toBase58()) };
					}
					throw new Error("Unexpected account");
				}
				default:
					throw new Error(`Unexpected RPC method ${method}; tests cannot send transactions`);
			}
		},
		run: async (command, env) => {
			commands.push({ command, env });
			if (command[0] === "just") {
				expect(command).toEqual(["just", "program-build"]);
				expect(env?.SBF_OUT_PATH).toStartWith(join(root, ".vegakey/devnet/runs/"));
				expect(env?.CARGO_TARGET_DIR).toBe(join(root, ".vegakey/devnet/cargo"));
				await writeFile(join(env!.SBF_OUT_PATH!, "vegakey_passkey_wallet.so"), binary);
			} else if (command[0] === "solana") {
				const bufferPath = command[command.indexOf("--buffer") + 1]!;
				const buffer = Keypair.fromSecretKey(
					Uint8Array.from(JSON.parse(await readFile(bufferPath, "utf8"))),
				);
				if (!state.buffers.has(buffer.publicKey.toBase58())) {
					const data = Buffer.alloc(binary.length + 37);
					data.writeUInt32LE(1);
					data[4] = 1;
					data.set(payer.publicKey.toBuffer(), 5);
					state.buffers.set(buffer.publicKey.toBase58(), encoded(data, loader.toBase58()));
				}
				if (state.deployFails) throw new Error("injected CLI failure");
				state.deployed = true;
			} else throw new Error("Unexpected subprocess");
			return "";
		},
	};
	const options: Options = {
		payer: payerPath,
		rpc: DEVNET_RPC,
		check: false,
		execute: false,
		maxSignAttempts: 10,
		transport: "tpu",
	};
	const receipts = async () => {
		const directory = join(root, ".vegakey/devnet/runs");
		return Promise.all(
			(await readdir(directory)).map(async (run) =>
				JSON.parse(await readFile(join(directory, run, "receipt.json"), "utf8")),
			),
		);
	};
	const execute = async () => {
		const key = Keypair.fromSecretKey(
			Uint8Array.from(JSON.parse(await readFile(programPath, "utf8"))),
		);
		return {
			...options,
			execute: true,
			expectProgram: key.publicKey.toBase58(),
			expectSha256: sha256,
		};
	};
	return {
		root,
		payer,
		payerPath,
		programPath,
		localKeyPath,
		localProgram,
		deps,
		options,
		commands,
		calls,
		logs,
		state,
		receipts,
		execute,
	};
}

test("arguments default to Devnet plan and demand an explicit payer", () => {
	expect(parseArgs(["--payer", "caller.json"])).toMatchObject({
		rpc: DEVNET_RPC,
		check: false,
		execute: false,
		transport: "tpu",
	});
	expect(parseArgs(["--help"])).toBeNull();
	expect(() => parseArgs([])).toThrow("caller-funded --payer");
	expect(
		parseArgs(["--payer", "caller.json", "--rpc", "https://provider.example/devnet?key=private"]),
	).toMatchObject({ rpc: "https://provider.example/devnet?key=private" });
});

test.skipIf(!Bun.which("solana"))(
	"installed Solana CLI supports deployment safety options (help only)",
	() => {
		const result = Bun.spawnSync(["solana", "program", "deploy", "--help"]);
		expect(result.exitCode).toBe(0);
		const help = result.stdout.toString();
		for (const flag of [
			"--with-compute-unit-price",
			"--buffer",
			"--max-len",
			"--use-rpc",
			"--max-sign-attempts",
			"--fee-payer",
			"--program-id",
			"--upgrade-authority",
		])
			expect(help).toContain(flag);
	},
);

for (const args of [
	["--rpc"],
	["--rpc", "http://localhost:8899"],
	["--rpc", "mainnet-beta"],
	["--rpc", "https://name:secret@host"],
	["--rpc", "https://host/#fragment"],
	["--payer", "another.json"],
	["--execute"],
	["--execute", "--check"],
	["--execute", "--execute"],
	["--unknown"],
	["--expect-sha256", sha256],
	["--execute", "--expect-program", "invalid", "--expect-sha256", sha256],
	["--execute", "--expect-program", DEVNET_GENESIS, "--expect-sha256", "invalid"],
])
	test(`reject unsafe or ambiguous arguments: ${args.join(" ")}`, () => {
		expect(() => parseArgs(["--payer", "caller.json", ...args])).toThrow();
	});

test("check runs only unsigned reads/simulation and writes no deployment state", async () => {
	const f = await fixture();
	await deployDevnet({ ...f.options, check: true }, f.deps);
	expect(f.commands).toHaveLength(0);
	await expect(readdir(join(f.root, ".vegakey"))).rejects.toThrow();
	expect(f.calls.map((call) => call.method)).not.toContain("sendTransaction");
});

for (const bad of ["mainnet", "localnet", "testnet"])
	test(`${bad} genesis fails before building or creating an identity`, async () => {
		const f = await fixture();
		f.state.genesis = bad;
		await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("not real Solana Devnet");
		expect(f.commands).toHaveLength(0);
		expect(f.calls).toHaveLength(1);
	});

test("inactive features and failed v1 simulations fail closed", async () => {
	const f = await fixture();
	f.state.featureActive = false;
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("not active");
	f.state.featureActive = true;
	f.state.simulationError = "AccountNotFound";
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("simulation failed");
	expect(f.commands).toHaveLength(0);
});

test("future activation slots, wrong feature owners and empty simulation responses are rejected", async () => {
	const f = await fixture();
	for (const value of [
		encoded(
			Buffer.from([1, 20, 0, 0, 0, 0, 0, 0, 0]),
			"Feature111111111111111111111111111111111111",
		),
		encoded(Buffer.from([1, 5, 0, 0, 0, 0, 0, 0, 0]), loader.toBase58()),
	])
		await expect(
			checkRuntime(
				async (method, params) =>
					method === "getAccountInfo" ? { value } : f.deps.rpc(method, params),
				f.payer.publicKey.toBase58(),
			),
		).rejects.toThrow("not active");
	await expect(
		checkRuntime(
			async (method, params) =>
				method === "simulateTransaction" ? { value: {} } : f.deps.rpc(method, params),
			f.payer.publicKey.toBase58(),
		),
	).rejects.toThrow("simulation failed");
});

test("missing tools fail before RPC or signing", async () => {
	const f = await fixture();
	f.deps.available = (tool) => tool !== "cargo-build-sbf";
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("Missing cargo-build-sbf");
	expect(f.calls).toHaveLength(0);
});

test("plan shares the Localnet identity, preserves local artifacts and never deploys", async () => {
	const f = await fixture();
	const local = join(f.root, "programs/vega/target/deploy");
	const localSecret = await readFile(f.localKeyPath, "utf8");
	await writeFile(join(local, "vegakey_passkey_wallet.so"), "retained local artifact");
	await deployDevnet(f.options, f.deps);
	expect(f.commands.map((item) => item.command[0])).toEqual(["just"]);
	const [receipt] = await f.receipts();
	expect(receipt).toMatchObject({
		status: "planned",
		genesisHash: DEVNET_GENESIS,
		sha256,
		upgradeAuthority: f.payer.publicKey.toBase58(),
		programAddress: f.localProgram.publicKey.toBase58(),
		programKeypairPath: f.programPath,
	});
	expect(await readFile(join(local, "vegakey_passkey_wallet-keypair.json"), "utf8")).toBe(
		localSecret,
	);
	expect(await readFile(join(local, "vegakey_passkey_wallet.so"), "utf8")).toBe(
		"retained local artifact",
	);
	expect(await readFile(f.programPath, "utf8")).toBe(localSecret);
	expect(f.logs.join("\n")).not.toContain(Array.from(f.payer.secretKey).join(","));
});

test("execute requires a retained planned identity and matching program/hash", async () => {
	const f = await fixture();
	await expect(
		deployDevnet(
			{ ...f.options, execute: true, expectProgram: DEVNET_GENESIS, expectSha256: sha256 },
			f.deps,
		),
	).rejects.toThrow("Run a plan");
	await deployDevnet(f.options, f.deps);
	await expect(
		deployDevnet({ ...(await f.execute()), expectProgram: DEVNET_GENESIS }, f.deps),
	).rejects.toThrow("differs from --expect-program");
	await expect(
		deployDevnet({ ...(await f.execute()), expectSha256: "0".repeat(64) }, f.deps),
	).rejects.toThrow("differs from --expect-sha256");
	expect(f.commands.some((item) => item.command[0] === "solana")).toBeFalse();
});

test("legacy separate Devnet identity and recovery files are preserved but not selected", async () => {
	const f = await fixture();
	const legacyDirectory = join(f.root, ".vegakey/devnet");
	await mkdir(join(legacyDirectory, "runs/legacy"), { recursive: true });
	const legacyPath = join(legacyDirectory, "program-keypair.json");
	const legacySecret = JSON.stringify(Array.from(Keypair.generate().secretKey));
	const recoveryPath = join(legacyDirectory, "runs/legacy/buffer-keypair.json");
	const receiptPath = join(legacyDirectory, "runs/legacy/receipt.json");
	await writeFile(legacyPath, legacySecret, { mode: 0o600 });
	await writeFile(recoveryPath, legacySecret, { mode: 0o600 });
	const legacyReceipt = JSON.stringify({ status: "uncertain", programKeypairPath: legacyPath });
	await writeFile(receiptPath, legacyReceipt, { mode: 0o600 });
	await deployDevnet(f.options, f.deps);
	expect(await readFile(legacyPath, "utf8")).toBe(legacySecret);
	expect(await readFile(recoveryPath, "utf8")).toBe(legacySecret);
	expect(await readFile(receiptPath, "utf8")).toBe(legacyReceipt);
	expect((await f.receipts()).find((receipt) => receipt.status === "planned")).toMatchObject({
		programAddress: f.localProgram.publicKey.toBase58(),
		programKeypairPath: f.programPath,
	});
	const legacyAddress = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(legacySecret))).publicKey;
	await expect(
		deployDevnet({ ...(await f.execute()), expectProgram: legacyAddress.toBase58() }, f.deps),
	).rejects.toThrow("differs from --expect-program");
	expect(f.commands.some((item) => item.command[0] === "solana")).toBeFalse();
});

test("missing or changed Localnet identity fails without generating or replacing keys", async () => {
	const f = await fixture();
	const original = await readFile(f.localKeyPath, "utf8");
	await rm(f.localKeyPath);
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("Missing shared Localnet");
	await expect(readFile(f.programPath)).rejects.toThrow();
	await writeFile(f.localKeyPath, original, { mode: 0o600 });
	await deployDevnet(f.options, f.deps);
	const reviewed = await f.execute();
	await writeFile(f.localKeyPath, JSON.stringify(Array.from(Keypair.generate().secretKey)));
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("differs from Localnet");
	await expect(deployDevnet(reviewed, f.deps)).rejects.toThrow("differs from Localnet");
	expect(await readFile(f.programPath, "utf8")).toBe(original);
	expect(f.commands.some((item) => item.command[0] === "solana")).toBeFalse();
});

test("shared program identity cannot also be the payer", async () => {
	const f = await fixture();
	await expect(deployDevnet({ ...f.options, payer: f.localKeyPath }, f.deps)).rejects.toThrow(
		"Payer and Devnet program identity must differ",
	);
	expect(f.commands).toHaveLength(0);
});

test("a retained copy of the Localnet identity supports subsequent plans", async () => {
	const f = await fixture();
	await deployDevnet(f.options, f.deps);
	await deployDevnet(f.options, f.deps);
	expect((await f.receipts()).map((receipt) => receipt.programAddress)).toEqual(
		Array(2).fill(f.localProgram.publicKey.toBase58()),
	);
});

test("insufficient funds fail before any deployment and never request an airdrop", async () => {
	const f = await fixture();
	f.state.balance = 0;
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("fund it explicitly");
	expect(f.commands.some((item) => item.command[0] === "solana")).toBeFalse();
	expect(f.calls.map((call) => call.method)).not.toContain("requestAirdrop");
});

test("execute sends one CLI deployment with explicit network, payer, program, authority and recoverable buffer", async () => {
	const f = await fixture();
	await deployDevnet(f.options, f.deps);
	await deployDevnet(await f.execute(), f.deps);
	const sends = f.commands.filter((item) => item.command[0] === "solana");
	expect(sends).toHaveLength(1);
	const command = sends[0]!.command;
	expect(command).not.toContain("--use-rpc");
	for (const [flag, value] of [
		["--url", DEVNET_RPC],
		["--keypair", f.payerPath],
		["--fee-payer", f.payerPath],
		["--upgrade-authority", f.payerPath],
		["--program-id", f.programPath],
		["--with-compute-unit-price", "0"],
		["--max-sign-attempts", "10"],
	])
		expect(command[command.indexOf(flag!) + 1]).toBe(value);
	const receipts = await f.receipts();
	const done = receipts.find((receipt) => receipt.status === "deployed-and-verified");
	expect(done).toBeDefined();
	expect(done.transport).toBe("tpu");
	expect(command[command.indexOf("--buffer") + 1]).toBe(done.bufferKeypairPath);
	expect(JSON.parse(await readFile(done.bufferKeypairPath, "utf8"))).toHaveLength(64);
});

test("network changes at the spending boundary stop sending and record uncertainty", async () => {
	const f = await fixture();
	await deployDevnet(f.options, f.deps);
	f.state.changeGenesisAt = f.state.genesisChecks + 2;
	await expect(deployDevnet(await f.execute(), f.deps)).rejects.toThrow(
		"On-chain changes may exist",
	);
	expect(f.commands.some((item) => item.command[0] === "solana")).toBeFalse();
	expect(
		(await f.receipts()).find((receipt) => receipt.status === "uncertain").failureReason,
	).toContain("RPC genesis is not real Solana Devnet");
});

test("CLI failures retain an uncertain receipt and recovery buffer", async () => {
	const f = await fixture();
	await deployDevnet(f.options, f.deps);
	f.state.deployFails = true;
	await expect(deployDevnet(await f.execute(), f.deps)).rejects.toThrow("retained buffer");
	const failed = (await f.receipts()).find((receipt) => receipt.status === "uncertain");
	expect(failed.failureReason).toBe("injected CLI failure");
	expect(JSON.parse(await readFile(failed.bufferKeypairPath, "utf8"))).toHaveLength(64);
});

test("CLI stderr and exit code reach the receipt with RPC credentials redacted", async () => {
	const f = await fixture();
	const rpcUrl = "https://provider.example/devnet?api-key=private-test-token";
	const fakeSolana = join(f.root, "solana");
	await writeFile(
		fakeSolana,
		`#!${process.execPath}\nconsole.error('Error: 17 write transactions failed: ${rpcUrl}');\nconsole.error('api-key=private-test-token');\nprocess.exit(42);\n`,
		{ mode: 0o700 },
	);
	const originalRunner = f.deps.run;
	const runner = commandRunner(f.root, rpcUrl);
	f.deps.run = (command, env) =>
		command[0] === "solana"
			? runner(command, { ...env, PATH: `${f.root}:${process.env.PATH}` })
			: originalRunner(command, env);
	const options = { ...f.options, rpc: rpcUrl };
	await deployDevnet(options, f.deps);
	let failure = "";
	try {
		await deployDevnet({ ...(await f.execute()), rpc: rpcUrl }, f.deps);
	} catch (error) {
		failure = (error as Error).message;
	}
	expect(failure).toContain("solana exited with code 42");
	expect(failure).toContain("17 write transactions failed");
	expect(failure).not.toContain("private-test-token");
	expect(failure).not.toContain("provider.example");
	const failed = (await f.receipts()).find((receipt) => receipt.status === "uncertain");
	expect(failed.failureReason).toContain("17 write transactions failed");
	expect(JSON.stringify(failed)).not.toContain("private-test-token");
	expect(failed.rpcOrigin).toBe("https://provider.example");
	expect(JSON.parse(await readFile(failed.bufferKeypairPath, "utf8"))).toHaveLength(64);
});

test("exact deployed bytes are verified without spending; upgrades and changed authorities are refused", async () => {
	const f = await fixture();
	await deployDevnet(f.options, f.deps);
	f.state.deployed = true;
	await deployDevnet(await f.execute(), f.deps);
	expect(f.commands.some((item) => item.command[0] === "solana")).toBeFalse();
	f.state.wrongBytes = true;
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("automatic upgrades are disabled");
	f.state.wrongBytes = false;
	f.state.wrongAuthority = true;
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("upgrade authority differs");
});

test("unsafe key file permissions and deployment locks fail closed", async () => {
	const f = await fixture();
	await deployDevnet(f.options, f.deps);
	await chmod(f.programPath, 0o644);
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("chmod 600");
	await chmod(f.programPath, 0o600);
	await writeFile(join(f.root, ".vegakey/devnet/deployment.lock"), "");
	await expect(deployDevnet(f.options, f.deps)).rejects.toThrow("lock exists");
});

// Prepare the same retained receipt/key/artifact that a failed CLI upload leaves.
async function interruptedUpload() {
	const f = await fixture();
	await deployDevnet(f.options, f.deps);
	f.state.deployFails = true;
	await expect(deployDevnet(await f.execute(), f.deps)).rejects.toThrow("retained buffer");
	f.state.deployFails = false;
	const receipt = (await f.receipts()).find((item) => item.status === "uncertain");
	const source = join(receipt.bufferKeypairPath, "..", "receipt.json");
	const original = await readFile(source, "utf8");
	const resume = { ...f.options, resume: source };
	f.commands.length = 0;
	return { ...f, receipt, source, original, resume };
}

test("retry policy accepts only integers 1..50 and records the effective CLI policy", async () => {
	for (const value of ["0", "51", "-1", "1.5", "1e1", "Infinity", "ten"])
		expect(() => parseArgs(["--payer", "caller.json", "--max-sign-attempts", value])).toThrow(
			"integer",
		);
	for (const value of ["1", "50"])
		expect(
			parseArgs(["--payer", "caller.json", "--max-sign-attempts", value])?.maxSignAttempts,
		).toBe(Number(value));
	expect(parseArgs(["--payer", "caller.json"])?.maxSignAttempts).toBe(10);
	const f = await fixture();
	await deployDevnet(f.options, f.deps);
	expect((await f.receipts())[0].maxSignAttempts).toBe(10);
	await deployDevnet({ ...(await f.execute()), maxSignAttempts: 23 }, f.deps);
	const command = f.commands.find((item) => item.command[0] === "solana")!.command;
	expect(command[command.indexOf("--max-sign-attempts") + 1]).toBe("23");
	expect(f.logs.join("\n")).toContain(
		"with up to 23 signing rounds; this may take several minutes.",
	);
	expect(
		(await f.receipts()).find((item) => item.status === "deployed-and-verified").maxSignAttempts,
	).toBe(23);
});

test("resume defaults to a plan, cannot combine check, and execution demands explicit bindings", () => {
	const args = ["--payer", "caller.json", "--resume", "receipt.json"];
	expect(parseArgs(args)).toMatchObject({ execute: false, check: false, maxSignAttempts: 10 });
	expect(() => parseArgs([...args, "--check"])).toThrow("cannot be combined");
	expect(() => parseArgs([...args, "--execute"])).toThrow("requires --expect-program");
});

test("upload transport defaults to TPU and RPC recovery is explicit and recorded", async () => {
	expect(parseArgs(["--payer", "caller.json"])?.transport).toBe("tpu");
	expect(parseArgs(["--payer", "caller.json", "--transport", "rpc"])?.transport).toBe("rpc");
	for (const mode of ["udp", "auto", "", "RPC"])
		expect(() => parseArgs(["--payer", "caller.json", "--transport", mode])).toThrow();
	const f = await interruptedUpload();
	await deployDevnet({ ...f.resume, transport: "rpc" }, f.deps);
	const plan = (await f.receipts()).find((item) => item.sourceReceiptPath === f.source);
	expect(plan.transport).toBe("rpc");
	expect(f.logs.join("\n")).toContain("--transport rpc --max-sign-attempts 10 --execute");
	await deployDevnet({ ...(await f.execute()), resume: f.source, transport: "rpc" }, f.deps);
	const command = f.commands.find((item) => item.command[0] === "solana")!.command;
	expect(command).toContain("--use-rpc");
	expect(command[command.indexOf("--buffer") + 1]).toBe(f.receipt.bufferKeypairPath);
	expect(
		(await f.receipts()).find((item) => item.status === "deployed-and-verified").transport,
	).toBe("rpc");
});

test("resume plans and executes the exact retained artifact and buffer, without building or creating another buffer", async () => {
	const f = await interruptedUpload();
	const key = await readFile(f.receipt.bufferKeypairPath, "utf8");
	f.deps.available = (tool) => tool === "solana";
	const runner = f.deps.run;
	f.deps.run = async (command, env) => {
		if (command[0] !== "solana") throw new Error("Resume attempted to rebuild");
		return runner(command, env);
	};
	// Buffer rent is already funded: ProgramData + program rent + fee reserve remain.
	f.state.balance = 3_000_000;
	await deployDevnet(f.resume, f.deps);
	expect(f.commands).toHaveLength(0);
	const plan = (await f.receipts()).find((item) => item.sourceReceiptPath === f.source);
	expect(plan).toMatchObject({
		status: "planned",
		binaryPath: f.receipt.binaryPath,
		sha256,
		requiredLamports: 3_000_000,
		bufferAddress: f.receipt.bufferAddress,
		bufferKeypairPath: f.receipt.bufferKeypairPath,
	});
	await deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps);
	expect(f.commands).toHaveLength(1);
	const command = f.commands[0]!.command;
	expect(command).not.toContain("--use-rpc");
	expect(command[command.indexOf("deploy") + 1]).toBe(f.receipt.binaryPath);
	expect(command[command.indexOf("--buffer") + 1]).toBe(f.receipt.bufferKeypairPath);
	expect(f.logs.join("\n")).toContain(
		`Resuming upload to buffer ${f.receipt.bufferAddress} with up to 10 signing rounds`,
	);
	const receipts = await f.receipts();
	expect(receipts.find((item) => item.status === "deployed-and-verified")).toMatchObject({
		sourceReceiptPath: f.source,
		maxSignAttempts: 10,
	});
	const runs = join(f.root, ".vegakey/devnet/runs");
	const bufferKeys = (
		await Promise.all(
			(
				await readdir(runs)
			).map(async (run) =>
				(await readdir(join(runs, run))).filter((name) => name === "buffer-keypair.json"),
			),
		)
	).flat();
	expect(bufferKeys).toHaveLength(1);
	expect(await readFile(f.source, "utf8")).toBe(f.original);
	expect(await readFile(f.receipt.bufferKeypairPath, "utf8")).toBe(key);
});

for (const field of [
	"version",
	"cluster",
	"genesisHash",
	"status",
	"programAddress",
	"programDataAddress",
	"payerAddress",
	"upgradeAuthority",
	"programKeypairPath",
	"sha256",
	"bufferAddress",
])
	test(`resume rejects a mismatched receipt ${field} without sends or builds`, async () => {
		const f = await interruptedUpload();
		const invalid = { ...f.receipt, [field]: field === "sha256" ? "0".repeat(64) : "wrong" };
		await writeFile(f.source, JSON.stringify(invalid));
		await expect(
			deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps),
		).rejects.toThrow();
		expect(f.commands).toHaveLength(0);
	});

test("resume rejects a different explicit payer, program binding and hash binding without sends", async () => {
	const f = await interruptedUpload();
	const other = join(f.root, "other-payer.json");
	await writeFile(other, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
	await expect(deployDevnet({ ...f.resume, payer: other }, f.deps)).rejects.toThrow(
		"explicit payer",
	);
	await expect(
		deployDevnet(
			{ ...(await f.execute()), resume: f.source, expectProgram: DEVNET_GENESIS },
			f.deps,
		),
	).rejects.toThrow("--expect-program");
	await expect(
		deployDevnet(
			{ ...(await f.execute()), resume: f.source, expectSha256: "0".repeat(64) },
			f.deps,
		),
	).rejects.toThrow("--expect-sha256");
	expect(f.commands).toHaveLength(0);
});

for (const field of ["binaryPath", "bufferKeypairPath", "receipt"])
	for (const kind of ["outside", "symlink", "parent symlink", "directory"])
		test(`resume rejects ${kind} ${field} without sends or builds`, async () => {
			const f = await interruptedUpload();
			const originalPath = field === "receipt" ? f.source : f.receipt[field];
			const runs = join(f.root, ".vegakey/devnet/runs");
			let invalidPath = join(runs, "invalid");
			if (kind === "outside") {
				invalidPath = join(f.root, "outside");
				await writeFile(invalidPath, await readFile(originalPath), { mode: 0o600 });
			} else if (kind === "symlink") await symlink(originalPath, invalidPath);
			else if (kind === "parent symlink") {
				await symlink(join(originalPath, ".."), invalidPath);
				invalidPath = join(invalidPath, originalPath.split("/").at(-1)!);
			} else await mkdir(invalidPath);
			if (field !== "receipt")
				await writeFile(f.source, JSON.stringify({ ...f.receipt, [field]: invalidPath }));
			await expect(
				deployDevnet(
					{ ...(await f.execute()), resume: field === "receipt" ? invalidPath : f.source },
					f.deps,
				),
			).rejects.toThrow();
			expect(f.commands).toHaveLength(0);
		});

for (const kind of ["ELF", "hash", "buffer key", "permissions"])
	test(`resume rejects changed retained ${kind} without sends or builds`, async () => {
		const f = await interruptedUpload();
		if (kind === "ELF" || kind === "hash") {
			const changed = Buffer.from(binary);
			changed[kind === "ELF" ? 0 : 100] = 1;
			await writeFile(f.receipt.binaryPath, changed);
		} else if (kind === "buffer key")
			await writeFile(
				f.receipt.bufferKeypairPath,
				JSON.stringify(Array.from(Keypair.generate().secretKey)),
			);
		else await chmod(f.receipt.bufferKeypairPath, 0o644);
		await expect(
			deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps),
		).rejects.toThrow();
		expect(f.commands).toHaveLength(0);
	});

for (const kind of [
	"missing",
	"owner",
	"executable",
	"state",
	"authority",
	"no authority",
	"size",
	"rent",
])
	test(`resume rejects ${kind} on-chain buffer without replacement or sends`, async () => {
		const f = await interruptedUpload();
		const buffer = f.state.buffers.get(f.receipt.bufferAddress)!;
		const data = Buffer.from(buffer.data[0]!, "base64");
		if (kind === "missing") f.state.buffers.clear();
		if (kind === "owner") buffer.owner = f.payer.publicKey.toBase58();
		if (kind === "executable") buffer.executable = true;
		if (kind === "state") data.writeUInt32LE(2);
		if (kind === "authority") data.set(Keypair.generate().publicKey.toBuffer(), 5);
		if (kind === "no authority") data[4] = 0;
		if (kind === "rent") buffer.lamports = 999_999;
		buffer.data[0] = (kind === "size" ? data.subarray(0, -1) : data).toString("base64");
		await expect(
			deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps),
		).rejects.toThrow("Recovery buffer");
		expect(f.commands).toHaveLength(0);
	});

test("resume requires remaining deployment funds, verifies exact deployment without a consumed on-chain buffer", async () => {
	const f = await interruptedUpload();
	f.state.balance = 2_999_999;
	await expect(deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps)).rejects.toThrow(
		"3000000 lamports",
	);
	f.state.deployed = true;
	f.state.buffers.clear();
	f.state.balance = 0;
	await deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps);
	expect(f.commands).toHaveLength(0);
	expect(
		(await f.receipts()).find((item) => item.status === "deployed-and-verified"),
	).toMatchObject({ requiredLamports: 0, sourceReceiptPath: f.source });
	expect(await readFile(f.source, "utf8")).toBe(f.original);
	f.state.wrongBytes = true;
	await expect(deployDevnet(f.resume, f.deps)).rejects.toThrow("automatic upgrades");
	f.state.wrongBytes = false;
	f.state.wrongAuthority = true;
	await expect(deployDevnet(f.resume, f.deps)).rejects.toThrow("upgrade authority");
});

test("resume rechecks buffer and genesis before the sending boundary", async () => {
	const f = await interruptedUpload();
	let bufferReads = 0;
	const rpc = f.deps.rpc;
	f.deps.rpc = async (method, params = []) => {
		if (method === "getAccountInfo" && params[0] === f.receipt.bufferAddress && ++bufferReads === 2)
			return { value: null };
		return rpc(method, params);
	};
	await expect(deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps)).rejects.toThrow(
		"Recovery buffer",
	);
	expect(f.commands).toHaveLength(0);
	f.deps.rpc = rpc;
	f.state.changeGenesisAt = f.state.genesisChecks + 2;
	await expect(deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps)).rejects.toThrow(
		"not real Solana Devnet",
	);
	expect(f.commands).toHaveLength(0);
});

test("pending receipts are recoverable; planned receipts are not upload authorization", async () => {
	const f = await interruptedUpload();
	await writeFile(f.source, JSON.stringify({ ...f.receipt, status: "pending" }));
	await deployDevnet(f.resume, f.deps);
	expect(f.commands).toHaveLength(0);
	await writeFile(f.source, JSON.stringify({ ...f.receipt, status: "planned" }));
	await expect(deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps)).rejects.toThrow(
		"pending/uncertain",
	);
	expect(f.commands).toHaveLength(0);
});

test("resume preserves the original source after another CLI upload failure", async () => {
	const f = await interruptedUpload();
	f.state.deployFails = true;
	await expect(deployDevnet({ ...(await f.execute()), resume: f.source }, f.deps)).rejects.toThrow(
		"injected CLI failure",
	);
	expect(f.commands).toHaveLength(1);
	const failed = (await f.receipts()).find((item) => item.sourceReceiptPath === f.source);
	expect(failed).toMatchObject({
		status: "uncertain",
		bufferKeypairPath: f.receipt.bufferKeypairPath,
		binaryPath: f.receipt.binaryPath,
	});
	expect(await readFile(f.source, "utf8")).toBe(f.original);
});
