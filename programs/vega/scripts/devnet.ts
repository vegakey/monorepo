import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
	PublicKey as RuntimePublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "../../../packages/sdk/src/solana-runtime";

export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const DEVNET_RPC = "https://api.devnet.solana.com";
export const FEATURES = {
	txv1: "txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL",
	sbpfV3: "5cC3foj77CWun58pC51ebHFUWavHWKarWyR5UUik7dnC",
};
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const FEATURE_OWNER = "Feature111111111111111111111111111111111111";
const BINARY = "vegakey_passkey_wallet.so";
const USAGE = `Usage: just program-deploy-devnet --payer /absolute/path/to/funded-keypair.json [--rpc HTTPS_URL]
  Default: build and write a plan; no transactions are sent.
  --check             Only check payer, Devnet genesis, features and v1 simulation.
  --resume RECEIPT    Plan recovery from a pending/uncertain receipt; never rebuild.
  --transport MODE    Send upload writes via tpu (default) or rpc.
  --max-sign-attempts N Upload signing attempts, integer 1..50 (default 10).
  --execute           Spend caller funds to deploy the reviewed artifact.
  --expect-program ID Required with --execute; copy from the plan.
  --expect-sha256 HEX Required with --execute; copy from the plan.
  --help              Show this help.
Identity: shared with Localnet from programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json.
State: .vegakey/devnet (retained identity copy, separate build output, buffer keys and receipts).`;

export type Options = {
	payer: string;
	rpc: string;
	check: boolean;
	execute: boolean;
	maxSignAttempts: number;
	transport: "tpu" | "rpc";
	resume?: string | undefined;
	expectProgram?: string | undefined;
	expectSha256?: string | undefined;
};

export function parseArgs(args: string[]): Options | null {
	if (args.length === 1 && args[0] === "--help") return null;
	const values = new Map<string, string>();
	const flags = new Set<string>();
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (values.has(arg) || flags.has(arg)) throw new Error(`Duplicate option: ${arg}`);
		if (["--execute", "--check"].includes(arg)) flags.add(arg);
		else if (
			[
				"--payer",
				"--rpc",
				"--expect-program",
				"--expect-sha256",
				"--resume",
				"--max-sign-attempts",
				"--transport",
			].includes(arg)
		) {
			const value = args[++i];
			if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
			values.set(arg, value);
		} else throw new Error(`Unknown option: ${arg}\n${USAGE}`);
	}
	const payer = values.get("--payer");
	if (!payer) throw new Error(`An explicit caller-funded --payer keypair is required.\n${USAGE}`);
	const rpc = values.get("--rpc") ?? DEVNET_RPC;
	let url: URL;
	try {
		url = new URL(rpc);
	} catch {
		throw new Error("--rpc must be an absolute HTTPS URL");
	}
	if (url.protocol !== "https:" || url.username || url.password || url.hash)
		throw new Error("--rpc must use HTTPS without userinfo or a fragment");
	const execute = flags.has("--execute");
	const check = flags.has("--check");
	const expectProgram = values.get("--expect-program");
	const expectSha256 = values.get("--expect-sha256");
	const resume = values.get("--resume");
	const attempts = values.get("--max-sign-attempts") ?? "10";
	const transport = values.get("--transport") ?? "tpu";
	if (transport !== "tpu" && transport !== "rpc") throw new Error("--transport must be tpu or rpc");
	if (!/^\d+$/.test(attempts) || Number(attempts) < 1 || Number(attempts) > 50)
		throw new Error("--max-sign-attempts must be an integer from 1 to 50");
	if (check && resume) throw new Error("--check and --resume cannot be combined");
	if (check && execute) throw new Error("--check and --execute cannot be combined");
	if (execute && (!expectProgram || !expectSha256))
		throw new Error("--execute requires --expect-program and --expect-sha256 from a reviewed plan");
	if (!execute && (expectProgram || expectSha256))
		throw new Error("--expect-program and --expect-sha256 require --execute");
	if (expectProgram) {
		try {
			if (new PublicKey(expectProgram).toBase58() !== expectProgram)
				throw new Error("noncanonical public key");
		} catch {
			throw new Error("--expect-program must be a Solana public key");
		}
	}
	if (expectSha256 && !/^[a-f0-9]{64}$/.test(expectSha256))
		throw new Error("--expect-sha256 must be 64 lowercase hex characters");
	return {
		payer: resolve(payer),
		rpc,
		check,
		execute,
		expectProgram,
		expectSha256,
		maxSignAttempts: Number(attempts),
		transport,
		resume: resume ? resolve(resume) : undefined,
	};
}

type Rpc = (method: string, params?: unknown[]) => Promise<unknown>;
type Account = { executable: boolean; owner: string; data: [string, string]; lamports?: number };
type Runner = (command: string[], env?: Record<string, string>) => Promise<string>;
export type Dependencies = {
	root: string;
	rpc: Rpc;
	run: Runner;
	available: (tool: string) => boolean;
	log: (message: string) => void;
};

function failureMessage(error: unknown, rpcUrl: string): string {
	let message = error instanceof Error ? error.message : "Unknown deployment failure";
	message = message.replaceAll(rpcUrl, "[redacted RPC URL]");
	const url = new URL(rpcUrl);
	// Providers may print a query value separately from the URL.
	for (const value of url.searchParams.values()) {
		if (value) {
			message = message.replaceAll(value, "[redacted RPC value]");
			message = message.replaceAll(encodeURIComponent(value), "[redacted RPC value]");
		}
	}
	return message.replace(/https?:\/\/[^\s<>"']+/gi, "[redacted URL]").slice(-16_384);
}

export function commandRunner(root: string, rpcUrl: string): Runner {
	return async (command, env) => {
		// Capture CLI diagnostics without printing provider URLs or credentials.
		const output = command[0] === "solana" ? "pipe" : "inherit";
		const child = Bun.spawn(command, {
			cwd: root,
			env: { ...process.env, ...env },
			stdin: "ignore",
			stdout: output,
			stderr: output,
		});
		const stop = () => child.kill("SIGTERM");
		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
		try {
			const [exitCode, stdout, stderr] = await Promise.all([
				child.exited,
				child.stdout instanceof ReadableStream ? new Response(child.stdout).text() : "",
				child.stderr instanceof ReadableStream ? new Response(child.stderr).text() : "",
			]);
			if (exitCode !== 0)
				throw new Error(
					failureMessage(
						new Error(`${command[0]} exited with code ${exitCode}:\n${stdout}\n${stderr}`),
						rpcUrl,
					),
				);
		} finally {
			process.removeListener("SIGINT", stop);
			process.removeListener("SIGTERM", stop);
		}
		return "";
	};
}

export function rpcClient(url: string): Rpc {
	return async (method, params = []) => {
		let response: Response;
		try {
			response = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
				signal: AbortSignal.timeout(20_000),
				redirect: "error",
			});
		} catch {
			throw new Error(`Devnet RPC transport failed: ${method}`);
		}
		if (!response.ok) throw new Error(`Devnet RPC HTTP ${response.status}: ${method}`);
		const result = (await response.json()) as { result?: unknown; error?: { code?: number } };
		// Avoid echoing provider URLs, credentials or arbitrary server error strings.
		if (result.error || !("result" in result))
			throw new Error(`Devnet RPC rejected ${method} (code ${result.error?.code ?? "unknown"})`);
		return result.result;
	};
}

async function account(rpc: Rpc, address: string): Promise<Account | null> {
	const result = (await rpc("getAccountInfo", [
		address,
		{ encoding: "base64", commitment: "confirmed" },
	])) as { value?: Account | null };
	if (!result || !("value" in result)) throw new Error("Invalid getAccountInfo response");
	return result.value ?? null;
}

function bytes(value: Account): Buffer {
	if (value.data?.[1] !== "base64") throw new Error("Expected base64 account data");
	return Buffer.from(value.data[0], "base64");
}

async function genesis(rpc: Rpc): Promise<void> {
	if ((await rpc("getGenesisHash")) !== DEVNET_GENESIS)
		throw new Error("RPC genesis is not real Solana Devnet; refusing localnet, testnet or mainnet");
}

export async function checkRuntime(rpc: Rpc, payerAddress: string): Promise<void> {
	await genesis(rpc);
	const slot = (await rpc("getSlot", [{ commitment: "confirmed" }])) as number;
	if (!Number.isSafeInteger(slot) || slot < 0) throw new Error("Invalid Devnet slot");
	for (const [name, address] of Object.entries(FEATURES)) {
		const value = await account(rpc, address);
		const data = value && bytes(value);
		if (
			!value ||
			value.owner !== FEATURE_OWNER ||
			value.executable ||
			!data ||
			data.length !== 9 ||
			data[0] !== 1 ||
			data.readBigUInt64LE(1) > BigInt(slot)
		)
			throw new Error(`Devnet runtime feature ${name} is not active; deployment is unsupported`);
	}
	const latest = (await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])) as {
		value: { blockhash: ConstructorParameters<typeof TransactionMessage>[0]["recentBlockhash"] };
	};
	// Use the same v1 implementation and resource profile as the wallet client.
	// A >1232-byte Memo proves that the RPC accepts the larger v1 wire format.
	const transaction = new VersionedTransaction(
		new TransactionMessage({
			payerKey: new RuntimePublicKey(payerAddress),
			recentBlockhash: latest.value.blockhash,
			instructions: [
				new TransactionInstruction({
					programId: new RuntimePublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
					keys: [],
					data: Buffer.from("v".repeat(1300)),
				}),
			],
		}).compileToV1Message({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
			priorityFeeLamports: 0n,
		}),
	);
	const wire = transaction.serialize();
	if (wire[0] !== 0x81 || wire.length <= 1232 || wire.length > 4096)
		throw new Error("Installed SDK cannot build the required Solana v1 probe");
	const simulation = (await rpc("simulateTransaction", [
		Buffer.from(wire).toString("base64"),
		{
			encoding: "base64",
			commitment: "confirmed",
			sigVerify: false,
			replaceRecentBlockhash: true,
		},
	])) as { value?: { err?: unknown; unitsConsumed?: number } };
	if (
		!simulation.value ||
		simulation.value.err !== null ||
		!Number.isSafeInteger(simulation.value.unitsConsumed) ||
		simulation.value.unitsConsumed! <= 0
	)
		throw new Error(
			"Devnet v1 resource/large-transaction simulation failed; use a funded payer and compatible RPC",
		);
}

async function keypair(path: string): Promise<Keypair> {
	try {
		const raw: unknown = JSON.parse(await readFile(path, "utf8"));
		if (
			!Array.isArray(raw) ||
			raw.length !== 64 ||
			!raw.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
		)
			throw new Error("invalid");
		return Keypair.fromSecretKey(Uint8Array.from(raw));
	} catch {
		throw new Error(
			`Cannot read a valid 64-byte JSON keypair at ${path}; secrets are never printed`,
		);
	}
}

async function exists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

async function privateDirectory(path: string): Promise<void> {
	await mkdir(path, { recursive: true, mode: 0o700 });
	if ((await realpath(path)) !== path)
		throw new Error(`Deployment directory must not use symlinks: ${path}`);
}

async function verifyProgram(
	rpc: Rpc,
	address: PublicKey,
	payer: PublicKey,
	binary?: Buffer,
): Promise<boolean> {
	const program = await account(rpc, address.toBase58());
	if (!program) return false;
	const [dataAddress] = PublicKey.findProgramAddressSync([address.toBuffer()], LOADER);
	const state = bytes(program);
	if (
		!program.executable ||
		program.owner !== LOADER.toBase58() ||
		state.length !== 36 ||
		state.readUInt32LE(0) !== 2 ||
		!state.subarray(4).equals(dataAddress.toBuffer())
	)
		throw new Error("Existing program has unexpected loader state; refusing to overwrite");
	const data = await account(rpc, dataAddress.toBase58());
	const stored = data && bytes(data);
	if (
		!data ||
		data.owner !== LOADER.toBase58() ||
		data.executable ||
		!stored ||
		stored.length < 45 ||
		stored.readUInt32LE(0) !== 3 ||
		stored[12] !== 1 ||
		!stored.subarray(13, 45).equals(payer.toBuffer())
	)
		throw new Error("ProgramData or upgrade authority differs from the explicit payer");
	if (
		binary &&
		(!stored.subarray(45, 45 + binary.length).equals(binary) ||
			!stored.subarray(45 + binary.length).every((n) => n === 0))
	)
		throw new Error(
			"Existing program differs from the current artifact; automatic upgrades are disabled",
		);
	return true;
}

// Recovery inputs must be retained regular files, with no symlink in the path.
async function retainedFile(path: unknown, runs: string, secret = false): Promise<string> {
	if (typeof path !== "string" || !isAbsolute(path))
		throw new Error("Recovery paths must be absolute paths within the real runs directory");
	const resolved = resolve(path);
	const inside = relative(runs, resolved);
	if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
		throw new Error("Recovery path escapes the real runs directory");
	const stat = await lstat(resolved);
	if (!stat.isFile() || (await realpath(resolved)) !== resolved)
		throw new Error("Recovery files must be regular non-symlink files within runs");
	if (secret && (stat.mode & 0o777) !== 0o600)
		throw new Error("Recovery buffer keypair must be private (chmod 600)");
	return resolved;
}

type Recovery = {
	binaryPath: string;
	sha256: string;
	bufferAddress: string;
	bufferKeypairPath: string;
};

async function recovery(
	path: string,
	runs: string,
	program: PublicKey,
	payer: PublicKey,
	programPath: string,
): Promise<Recovery> {
	await retainedFile(path, runs);
	const value: unknown = JSON.parse(await readFile(path, "utf8"));
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Invalid recovery receipt");
	const receipt = value as Record<string, unknown>;
	const [dataAddress] = PublicKey.findProgramAddressSync([program.toBuffer()], LOADER);
	if (
		receipt.version !== 1 ||
		receipt.cluster !== "devnet" ||
		receipt.genesisHash !== DEVNET_GENESIS ||
		!["pending", "uncertain"].includes(receipt.status as string) ||
		receipt.programAddress !== program.toBase58() ||
		receipt.programDataAddress !== dataAddress.toBase58() ||
		receipt.payerAddress !== payer.toBase58() ||
		receipt.upgradeAuthority !== payer.toBase58() ||
		receipt.programKeypairPath !== programPath ||
		typeof receipt.sha256 !== "string" ||
		!/^[a-f0-9]{64}$/.test(receipt.sha256) ||
		typeof receipt.bufferAddress !== "string"
	)
		throw new Error(
			"Recovery receipt must be pending/uncertain Devnet state for the current shared program and explicit payer/authority",
		);
	const binaryPath = await retainedFile(receipt.binaryPath, runs);
	const bufferKeypairPath = await retainedFile(receipt.bufferKeypairPath, runs, true);
	const buffer = await keypair(bufferKeypairPath);
	if (
		buffer.publicKey.toBase58() !== receipt.bufferAddress ||
		buffer.publicKey.equals(program) ||
		buffer.publicKey.equals(payer)
	)
		throw new Error(
			"Recovery buffer keypair differs from receipt bufferAddress or aliases program/payer",
		);
	return {
		binaryPath,
		sha256: receipt.sha256,
		bufferAddress: receipt.bufferAddress,
		bufferKeypairPath,
	};
}

async function verifyBuffer(
	rpc: Rpc,
	recovered: Recovery,
	payer: PublicKey,
	size: number,
	rent: number,
): Promise<void> {
	const buffer = await account(rpc, recovered.bufferAddress);
	const data = buffer && bytes(buffer);
	if (
		!buffer ||
		buffer.executable ||
		buffer.owner !== LOADER.toBase58() ||
		!data ||
		data.length !== size + 37 ||
		data.readUInt32LE(0) !== 1 ||
		data[4] !== 1 ||
		!data.subarray(5, 37).equals(payer.toBuffer())
	)
		throw new Error(
			"Recovery buffer is missing or has wrong loader state, owner, authority or payload size; refusing replacement",
		);
	if (!Number.isSafeInteger(buffer.lamports) || buffer.lamports! < rent)
		throw new Error("Recovery buffer is not adequately rent funded; refusing replacement");
}

export async function deployDevnet(options: Options, deps: Dependencies): Promise<void> {
	const { rpc, run, log } = deps;
	const root = await realpath(deps.root);
	if (options.transport !== "tpu" && options.transport !== "rpc")
		throw new Error("--transport must be tpu or rpc");
	if (options.check && options.resume) throw new Error("--check and --resume cannot be combined");
	if (
		!Number.isInteger(options.maxSignAttempts) ||
		options.maxSignAttempts < 1 ||
		options.maxSignAttempts > 50
	)
		throw new Error("--max-sign-attempts must be an integer from 1 to 50");
	if (options.execute && (!options.expectProgram || !options.expectSha256))
		throw new Error("--execute requires --expect-program and --expect-sha256 from a reviewed plan");
	for (const tool of options.resume ? ["solana"] : ["just", "cargo", "cargo-build-sbf", "solana"])
		if (!deps.available(tool))
			throw new Error(`Missing ${tool}; install Just, Rust and Solana CLI with cargo-build-sbf`);
	const payer = await keypair(options.payer);
	await checkRuntime(rpc, payer.publicKey.toBase58());
	log(
		"Verified real Solana Devnet, active SBPF v3/v1 features and unsigned large v1 simulation (no spend).",
	);
	if (options.check) return;
	const state = join(root, ".vegakey/devnet");
	await privateDirectory(state);
	const lockPath = join(state, "deployment.lock");
	const lock = await open(lockPath, "wx", 0o600).catch(() => {
		throw new Error(
			`Devnet deployment lock exists: ${lockPath}. Check for an active or interrupted run before removing it.`,
		);
	});
	try {
		const localKey = join(root, "programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json");
		if (!(await exists(localKey)))
			throw new Error(
				"Missing shared Localnet program keypair. Restore the existing keypair, or run just program-build for a new identity, then run a Devnet plan.",
			);
		if (!(await lstat(localKey)).isFile())
			throw new Error("Shared Localnet program keypair must be a regular file");
		const localProgram = await keypair(localKey);
		// Preserve legacy separate-identity keys and receipts for interrupted-run recovery.
		const programPath = join(state, "shared-program-keypair.json");
		if (!(await exists(programPath))) {
			if (options.execute || options.resume)
				throw new Error("No retained shared program identity. Run a plan before --execute.");
			await writeFile(programPath, JSON.stringify(Array.from(localProgram.secretKey)), {
				flag: "wx",
				mode: 0o600,
			});
		}
		const programStat = await lstat(programPath);
		if (!programStat.isFile() || (programStat.mode & 0o077) !== 0)
			throw new Error("Devnet program keypair must be a private regular file (chmod 600)");
		const program = await keypair(programPath);
		if (!program.publicKey.equals(localProgram.publicKey))
			throw new Error(
				"Retained shared program identity differs from Localnet. Restore the original Localnet keypair; no identity was replaced.",
			);
		if (program.publicKey.equals(payer.publicKey))
			throw new Error("Payer and Devnet program identity must differ");
		if (options.execute && program.publicKey.toBase58() !== options.expectProgram)
			throw new Error("Retained Devnet program identity differs from --expect-program");
		const runs = join(state, "runs");
		await privateDirectory(runs);
		const sourceReceiptPath = options.resume ? resolve(options.resume) : undefined;
		const recovered = sourceReceiptPath
			? await recovery(sourceReceiptPath, runs, program.publicKey, payer.publicKey, programPath)
			: undefined;
		const directory = join(runs, randomUUID());
		const artifacts = join(directory, "build");
		let binaryPath: string;
		if (recovered) binaryPath = recovered.binaryPath;
		else {
			await privateDirectory(artifacts);
			// Existing build recipe, with separate Cargo and SBF outputs. Localnet artifacts stay intact.
			await run(["just", "program-build"], {
				SBF_OUT_PATH: artifacts,
				CARGO_TARGET_DIR: join(state, "cargo"),
			});
			binaryPath = join(artifacts, BINARY);
		}
		const binary = await readFile(binaryPath);
		if (
			binary.length < 64 ||
			!binary.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) ||
			binary.readUInt32LE(48) !== 3
		)
			throw new Error("Build did not produce the expected SBPF v3 ELF artifact");
		const sha256 = createHash("sha256").update(binary).digest("hex");
		if (recovered && sha256 !== recovered.sha256)
			throw new Error("Recovery artifact differs from receipt SHA-256");
		if (options.execute && sha256 !== options.expectSha256)
			throw new Error("Current artifact differs from --expect-sha256; review a new plan");
		let alreadyDeployed = await verifyProgram(rpc, program.publicKey, payer.publicKey, binary);
		const [dataAddress] = PublicKey.findProgramAddressSync([program.publicKey.toBuffer()], LOADER);
		if (!alreadyDeployed && (await account(rpc, dataAddress.toBase58())))
			throw new Error("ProgramData address is occupied without its program; refusing deployment");
		const balance = (await rpc("getBalance", [
			payer.publicKey.toBase58(),
			{ commitment: "confirmed" },
		])) as { value: number };
		const rent = async (size: number) => {
			const value = await rpc("getMinimumBalanceForRentExemption", [
				size,
				{ commitment: "confirmed" },
			]);
			if (!Number.isSafeInteger(value) || (value as number) < 0)
				throw new Error("Invalid rent response");
			return value as number;
		};
		const bufferRent = !alreadyDeployed ? await rent(binary.length + 37) : 0;
		if (recovered && !alreadyDeployed)
			await verifyBuffer(rpc, recovered, payer.publicKey, binary.length, bufferRent);
		const requiredLamports = alreadyDeployed
			? 0
			: (await rent(binary.length + 45)) +
				(recovered ? 0 : bufferRent) +
				(await rent(36)) +
				1_000_000;
		if (!Number.isSafeInteger(balance.value) || balance.value < requiredLamports)
			throw new Error(
				`Payer needs at least ${requiredLamports} lamports for program/buffer rent plus fee reserve; fund it explicitly and rerun. No airdrop was requested.`,
			);
		await privateDirectory(directory);
		const receiptPath = join(directory, "receipt.json");
		const receipt = {
			version: 1,
			cluster: "devnet",
			genesisHash: DEVNET_GENESIS,
			programAddress: program.publicKey.toBase58(),
			programDataAddress: dataAddress.toBase58(),
			payerAddress: payer.publicKey.toBase58(),
			upgradeAuthority: payer.publicKey.toBase58(),
			sha256,
			binaryPath,
			programKeypairPath: programPath,
			rpcOrigin: new URL(options.rpc).origin,
			maxSignAttempts: options.maxSignAttempts,
			transport: options.transport,
			sourceReceiptPath,
			requiredLamports,
			payerBalanceLamports: balance.value,
			features: FEATURES,
			runtimeCheck: "unsigned >1232-byte v1 memo simulation; wallet lifecycle not tested",
			createdAt: new Date().toISOString(),
			status: options.execute ? "pending" : "planned",
			bufferAddress: recovered?.bufferAddress ?? "",
			bufferKeypairPath: recovered?.bufferKeypairPath ?? "",
			failureReason: "",
		};
		const save = () =>
			writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
		await save();
		log(
			`Program: ${receipt.programAddress}\nGenesis: ${DEVNET_GENESIS}\nSHA-256: ${sha256}\nUpload transport: ${options.transport}; signing rounds: ${options.maxSignAttempts}\nRent + fee reserve: ${requiredLamports} lamports (estimate, not a spending cap)\nReceipt: ${receiptPath}`,
		);
		if (!options.execute) {
			log(
				`Plan only; no transactions sent. After review, repeat with ${sourceReceiptPath ? `--resume ${sourceReceiptPath} ` : ""}--transport ${options.transport} --max-sign-attempts ${options.maxSignAttempts} --execute --expect-program ${receipt.programAddress} --expect-sha256 ${sha256}`,
			);
			return;
		}
		if (!alreadyDeployed && !recovered) {
			const buffer = Keypair.generate();
			receipt.bufferKeypairPath = join(directory, "buffer-keypair.json");
			receipt.bufferAddress = buffer.publicKey.toBase58();
			await writeFile(receipt.bufferKeypairPath, JSON.stringify(Array.from(buffer.secretKey)), {
				flag: "wx",
				mode: 0o600,
			});
			await save();
		}
		try {
			if (recovered && !alreadyDeployed) {
				// A concurrent deployment may have consumed the buffer since the plan/read.
				alreadyDeployed = await verifyProgram(rpc, program.publicKey, payer.publicKey, binary);
				if (!alreadyDeployed) {
					if (await account(rpc, dataAddress.toBase58()))
						throw new Error(
							"ProgramData address is occupied without its program; refusing deployment",
						);
					await verifyBuffer(rpc, recovered, payer.publicKey, binary.length, bufferRent);
				}
			}
			// Repeat network/runtime checks immediately before the only transaction-sending command.
			await checkRuntime(rpc, payer.publicKey.toBase58());
			if (!alreadyDeployed) {
				log(
					`${recovered ? "Resuming upload to" : "Uploading to"} buffer ${receipt.bufferAddress} with up to ${options.maxSignAttempts} signing rounds; this may take several minutes.`,
				);
				await run([
					"solana",
					"--url",
					options.rpc,
					"--commitment",
					"confirmed",
					"--keypair",
					options.payer,
					"program",
					"deploy",
					binaryPath,
					"--fee-payer",
					options.payer,
					"--program-id",
					programPath,
					"--upgrade-authority",
					options.payer,
					"--buffer",
					receipt.bufferKeypairPath,
					"--max-len",
					String(binary.length),
					...(options.transport === "rpc" ? ["--use-rpc"] : []),
					"--max-sign-attempts",
					String(options.maxSignAttempts),
					"--with-compute-unit-price",
					"0",
				]);
			}
			await genesis(rpc);
			if (!(await verifyProgram(rpc, program.publicKey, payer.publicKey, binary)))
				throw new Error("Program was not found after deployment");
			receipt.status = "deployed-and-verified";
			await save();
			log(
				`Verified executable bytes and upgrade authority. Receipt: ${receiptPath}\nThis does not verify hosted API, sponsorship, browser or iOS wallet flows on Devnet.`,
			);
		} catch (error) {
			receipt.status = "uncertain";
			receipt.failureReason = failureMessage(error, options.rpc);
			await save();
			throw new Error(
				`Deployment or verification failed: ${receipt.failureReason}\nOn-chain changes may exist. Inspect ${receiptPath} and retained buffer before retrying. No automatic cleanup or retry was performed.`,
			);
		}
	} finally {
		await lock.close();
		await unlink(lockPath);
	}
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	if (!options) {
		console.log(USAGE);
		return;
	}
	const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
	await deployDevnet(options, {
		root,
		rpc: rpcClient(options.rpc),
		run: commandRunner(root, options.rpc),
		available: (tool) => Boolean(Bun.which(tool)),
		log: console.log,
	});
}

if (import.meta.main)
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : "Devnet deployment failed");
		process.exitCode = 1;
	});
