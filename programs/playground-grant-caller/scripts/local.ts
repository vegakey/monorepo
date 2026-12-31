import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
	PLAYGROUND_GRANT_GENESIS_HASH,
	PLAYGROUND_GRANT_RPC_URL,
	PLAYGROUND_GRANT_WALLET_PROGRAM,
} from "../client";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const local = resolve(project, ".surfpool");
const programPath = resolve(local, "caller-keypair.json");
const bufferPath = resolve(local, "buffer-keypair.json");
const configPath = resolve(local, "public-config.json");
const payerPath = resolve(project, "../vega/.surfpool/payer.json");
const binaryPath = resolve(project, "target/deploy/vegakey_playground_grant_caller.so");
const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

export interface PlaygroundGrantCallerConfig {
	version: 1;
	rpcUrl: string;
	genesisHash: string;
	walletProgramAddress: string;
	callerProgramAddress: string;
	binarySha256: string;
	permissionless: true;
}

function connection(): Connection {
	return new Connection(PLAYGROUND_GRANT_RPC_URL, {
		commitment: "finalized",
		disableRetryOnRateLimit: true,
		fetch: ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
			fetch(input, { ...init, signal: AbortSignal.timeout(5_000) })) as typeof fetch,
	});
}

async function checkLocalChain(rpc: Connection): Promise<void> {
	assert.equal(
		await rpc.getGenesisHash(),
		PLAYGROUND_GRANT_GENESIS_HASH,
		"Local genesis changed; refusing to provision",
	);
	const wallet = await rpc.getAccountInfo(PLAYGROUND_GRANT_WALLET_PROGRAM);
	assert(wallet?.executable, "Pinned local wallet program is not executable");
}

async function keypair(path: string): Promise<Keypair> {
	return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(path, "utf8"))));
}

async function verify(
	rpc: Connection,
	program: PublicKey,
	payer: PublicKey,
	binary: Buffer,
): Promise<void> {
	const executable = await rpc.getAccountInfo(program);
	assert(
		executable?.executable && executable.owner.equals(loader),
		"Caller is not an upgradeable executable",
	);
	assert.equal(executable.data.length, 36);
	assert.equal(executable.data.readUInt32LE(0), 2);
	const [address] = PublicKey.findProgramAddressSync([program.toBuffer()], loader);
	assert(new PublicKey(executable.data.subarray(4)).equals(address));
	const data = await rpc.getAccountInfo(address);
	assert(data, "Caller ProgramData is missing");
	assert(data.owner.equals(loader), "Caller ProgramData has the wrong owner");
	assert.equal(data.data.readUInt32LE(0), 3);
	assert.equal(data.data[12], 1);
	assert(
		new PublicKey(data.data.subarray(13, 45)).equals(payer),
		"Caller upgrade authority changed",
	);
	assert(
		data.data.subarray(45, 45 + binary.length).equals(binary),
		"Caller binary differs from build",
	);
	assert(
		data.data.subarray(45 + binary.length).every((byte) => byte === 0),
		"Unexpected caller padding",
	);
}

async function run(command: string, args: string[]): Promise<void> {
	await new Promise<void>((done, reject) => {
		// Keep CLI output private: failed deploys can print recovery key material.
		const child = spawn(command, args, { cwd: project, stdio: "ignore" });
		const timer = setTimeout(() => child.kill("SIGKILL"), 240_000);
		child.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			if (code === 0) done();
			else reject(new Error(`${command} failed (${code}); no private CLI output was emitted`));
		});
	});
}

/** Read-only Vite endpoint helper. Never provisions or returns signing material. */
export async function readLocalPlaygroundGrantCallerConfig(): Promise<PlaygroundGrantCallerConfig> {
	const rpc = connection();
	await checkLocalChain(rpc);
	const config = JSON.parse(await readFile(configPath, "utf8")) as PlaygroundGrantCallerConfig;
	assert.equal(config.version, 1);
	assert.equal(config.rpcUrl, PLAYGROUND_GRANT_RPC_URL);
	assert.equal(config.genesisHash, PLAYGROUND_GRANT_GENESIS_HASH);
	assert.equal(config.walletProgramAddress, PLAYGROUND_GRANT_WALLET_PROGRAM.toBase58());
	assert.equal(config.permissionless, true);
	const binary = await readFile(binaryPath);
	assert.equal(config.binarySha256, createHash("sha256").update(binary).digest("hex"));
	await verify(
		rpc,
		new PublicKey(config.callerProgramAddress),
		(await keypair(payerPath)).publicKey,
		binary,
	);
	// Return an allowlist so an edited config cannot leak extra fields.
	return {
		version: 1,
		rpcUrl: PLAYGROUND_GRANT_RPC_URL,
		genesisHash: PLAYGROUND_GRANT_GENESIS_HASH,
		walletProgramAddress: PLAYGROUND_GRANT_WALLET_PROGRAM.toBase58(),
		callerProgramAddress: config.callerProgramAddress,
		binarySha256: config.binarySha256,
		permissionless: true,
	};
}

async function deploy(): Promise<void> {
	const rpc = connection();
	await checkLocalChain(rpc);
	const payer = await keypair(payerPath);
	await mkdir(local, { recursive: true, mode: 0o700 });
	for (const path of [programPath, bufferPath]) {
		try {
			await keypair(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			await writeFile(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), {
				mode: 0o600,
				flag: "wx",
			});
		}
	}
	await run("cargo", [
		"build-sbf",
		"--manifest-path",
		"Cargo.toml",
		"--arch",
		"v3",
		"--",
		"--locked",
	]);
	await checkLocalChain(rpc);
	const program = await keypair(programPath);
	const binary = await readFile(binaryPath);
	await run("solana", [
		"--url",
		PLAYGROUND_GRANT_RPC_URL,
		"--ws",
		"ws://127.0.0.1:8900",
		"--commitment",
		"confirmed",
		"--keypair",
		payerPath,
		"program",
		"deploy",
		binaryPath,
		"--fee-payer",
		payerPath,
		"--program-id",
		programPath,
		"--upgrade-authority",
		payerPath,
		"--buffer",
		bufferPath,
		"--use-rpc",
		"--max-sign-attempts",
		"10",
	]);
	await checkLocalChain(rpc);
	await verify(rpc, program.publicKey, payer.publicKey, binary);
	const config: PlaygroundGrantCallerConfig = {
		version: 1,
		rpcUrl: PLAYGROUND_GRANT_RPC_URL,
		genesisHash: PLAYGROUND_GRANT_GENESIS_HASH,
		walletProgramAddress: PLAYGROUND_GRANT_WALLET_PROGRAM.toBase58(),
		callerProgramAddress: program.publicKey.toBase58(),
		binarySha256: createHash("sha256").update(binary).digest("hex"),
		permissionless: true,
	};
	await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
	await writeFile(
		resolve(local, "deployment.json"),
		`${JSON.stringify(
			{
				programAddress: config.callerProgramAddress,
				walletProgramAddress: config.walletProgramAddress,
				genesisHash: config.genesisHash,
				sha256: config.binarySha256,
				upgradeAuthorityAddress: payer.publicKey.toBase58(),
			},
			null,
			2,
		)}\n`,
		{ mode: 0o600 },
	);
	console.log(JSON.stringify(config));
}

if (import.meta.main) {
	try {
		if (process.argv[2] === "deploy") await deploy();
		else if (process.argv[2] === "config")
			console.log(JSON.stringify(await readLocalPlaygroundGrantCallerConfig()));
		else
			throw new Error(
				"Usage: just playground-grant-caller-deploy or just playground-grant-caller-config",
			);
	} catch (error) {
		console.error(error instanceof Error ? error.message : "Local caller operation failed");
		process.exitCode = 1;
	}
}
