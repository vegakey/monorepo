import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { openSync, closeSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { smokeWallet } from "./smoke";
import { ensureLocalnetUsdc } from "../../../infra/development/surfpool/usdc";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = join(project, "target/deploy");
const binaryName = "vegakey_passkey_wallet.so";
const keyName = "vegakey_passkey_wallet-keypair.json";
const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const children = new Set<ChildProcess>();

function signalChild(child: ChildProcess, signal: NodeJS.Signals): void {
	if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
	try {
		// All subprocesses have their own group, including cargo's compiler children.
		process.kill(-child.pid, signal);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
	}
}

async function stop(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	signalChild(child, "SIGTERM");
	await Promise.race([
		new Promise<void>((done) => child.once("exit", () => done())),
		Bun.sleep(3_000),
	]);
	signalChild(child, "SIGKILL");
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, () => {
		for (const child of children) signalChild(child, "SIGKILL");
		process.exit(signal === "SIGINT" ? 130 : 143);
	});
}

async function run(command: string, args: string[], timeoutMs = 240_000): Promise<void> {
	const child = spawn(command, args, { cwd: project, stdio: "inherit", detached: true });
	children.add(child);
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		signalChild(child, "SIGKILL");
	}, timeoutMs);
	try {
		const code = await new Promise<number | null>((done, reject) => {
			child.once("error", reject);
			child.once("exit", done);
		});
		if (timedOut) throw new Error(`${command} timed out after ${timeoutMs / 1000}s`);
		if (code !== 0) throw new Error(`${command} exited with status ${code}`);
	} finally {
		clearTimeout(timer);
		children.delete(child);
	}
}

async function available(port: number): Promise<void> {
	await new Promise<void>((done, reject) => {
		const server = createServer();
		server.once("error", () =>
			reject(new Error(`Port ${port} is in use. Choose another test port.`)),
		);
		server.listen({ host: "127.0.0.1", port, exclusive: true }, () => server.close(() => done()));
	});
}

async function rpc(url: string, method: string, params: unknown[] = []): Promise<unknown> {
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		signal: AbortSignal.timeout(2_000),
	});
	if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
	const result = (await response.json()) as { result?: unknown; error?: unknown };
	if (result.error) throw new Error(`RPC error: ${JSON.stringify(result.error)}`);
	return result.result;
}

async function ready(url: string, child?: ChildProcess): Promise<void> {
	const deadline = Date.now() + (child ? 30_000 : 3_000);
	while (Date.now() < deadline) {
		if (child && (child.exitCode !== null || child.signalCode !== null)) {
			throw new Error(
				`Surfpool exited before RPC was ready (${child.exitCode ?? child.signalCode})`,
			);
		}
		try {
			if ((await rpc(url, "getHealth")) === "ok") return;
		} catch {
			// Wait only during startup. A running localnet gets a short readiness check.
		}
		await Bun.sleep(200);
	}
	throw new Error(`RPC did not become healthy at ${url}`);
}

async function verifyDeployment(url: string, program: PublicKey, payer: PublicKey, binary: Buffer) {
	const connection = new Connection(url, {
		commitment: "confirmed",
		disableRetryOnRateLimit: true,
		fetch: Object.assign(
			(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
				fetch(input, { ...init, signal: AbortSignal.timeout(5_000) }),
			{ preconnect: fetch.preconnect },
		),
	});
	const executable = await connection.getAccountInfo(program);
	assert(executable?.executable, "Program must be executable");
	assert(executable.owner.equals(loader), "Program must use the upgradeable loader");
	assert.equal(executable.data.readUInt32LE(0), 2, "Expected Program loader state");
	assert.equal(executable.data.length, 36);
	const [dataAddress] = PublicKey.findProgramAddressSync([program.toBuffer()], loader);
	assert(new PublicKey(executable.data.subarray(4)).equals(dataAddress));
	const data = await connection.getAccountInfo(dataAddress);
	assert(data, "ProgramData account must exist");
	assert(data.owner.equals(loader), "ProgramData must belong to the loader");
	assert.equal(data.data.readUInt32LE(0), 3, "Expected ProgramData loader state");
	assert.equal(data.data[12], 1, "Local deployment must retain an upgrade authority");
	assert(new PublicKey(data.data.subarray(13, 45)).equals(payer), "Wrong upgrade authority");
	assert(
		data.data.subarray(45, 45 + binary.length).equals(binary),
		"Deployed binary differs from build",
	);
	assert(
		data.data.subarray(45 + binary.length).every((byte) => byte === 0),
		"Unexpected program padding",
	);
	console.log(
		`Verified executable, upgrade authority and SHA-256 ${createHash("sha256").update(binary).digest("hex")}`,
	);
}

async function deploy(
	url: string,
	wsPort: number,
	payerPath: string,
	programPath: string,
	binaryPath: string,
) {
	await run("solana", [
		"--url",
		url,
		"--ws",
		`ws://127.0.0.1:${wsPort}`,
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
		"--use-rpc",
		"--max-sign-attempts",
		"2",
	]);
}

async function main() {
	const [mode, ...args] = process.argv.slice(2);
	if (mode !== "test" && mode !== "deploy")
		throw new Error("Usage: surfpool.ts <test|deploy> [--port N] [--ws-port N]");
	let port = mode === "test" ? 18899 : 8899;
	let wsPort = mode === "test" ? 18900 : 8900;
	for (let i = 0; i < args.length; i += 2) {
		const value = Number(args[i + 1]);
		if (
			!["--port", "--ws-port"].includes(args[i] ?? "") ||
			!Number.isInteger(value) ||
			value < 1024 ||
			value > 65535
		) {
			throw new Error("Expected --port or --ws-port followed by a port from 1024 through 65535");
		}
		if (args[i] === "--port") port = value;
		else wsPort = value;
	}
	if (port === wsPort) throw new Error("RPC and WebSocket ports must differ");
	for (const tool of [
		"cargo",
		"cargo-build-sbf",
		"solana",
		...(mode === "test" ? ["surfpool"] : []),
	]) {
		if (!Bun.which(tool))
			throw new Error(
				`Missing ${tool}. Install Rust, Solana CLI with cargo-build-sbf and Surfpool, then retry.`,
			);
	}
	const url = `http://127.0.0.1:${port}`;
	if (mode === "test") await Promise.all([available(port), available(wsPort)]);
	else await ready(url);
	await run(
		"cargo",
		["build-sbf", "--manifest-path", "Cargo.toml", "--arch", "v3", "--", "--locked"],
		600_000,
	);
	const binary = await readFile(join(artifacts, binaryName));
	const program = Keypair.fromSecretKey(
		Uint8Array.from(JSON.parse(await readFile(join(artifacts, keyName), "utf8"))),
	);
	console.log(`Program: ${program.publicKey.toBase58()}\nRPC: ${url}`);
	const local = join(project, ".surfpool");
	await mkdir(local, { recursive: true, mode: 0o700 });
	if (mode === "deploy") {
		const payerPath = join(local, "payer.json");
		const payer = Keypair.fromSecretKey(
			Uint8Array.from(JSON.parse(await readFile(payerPath, "utf8"))),
		);
		await deploy(url, wsPort, payerPath, join(artifacts, keyName), join(artifacts, binaryName));
		await verifyDeployment(url, program.publicKey, payer.publicKey, binary);
		await ensureLocalnetUsdc((method, params) => rpc(url, method, params), {
			genesisHash: String(await rpc(url, "getGenesisHash")),
			mintAuthority: payer.publicKey.toBase58(),
		});
		return;
	}
	const directory = await mkdtemp(join(local, "test-"));
	const payer = Keypair.generate();
	const payerPath = join(directory, "payer.json");
	const programPath = join(directory, keyName);
	const binaryPath = join(directory, binaryName);
	await writeFile(payerPath, JSON.stringify(Array.from(payer.secretKey)), { mode: 0o600 });
	await writeFile(programPath, JSON.stringify(Array.from(program.secretKey)), { mode: 0o600 });
	await writeFile(binaryPath, binary);
	const logPath = join(directory, "surfpool.log");
	console.log(`Test logs: ${logPath}`);
	const log = openSync(logPath, "a", 0o600);
	const validator = spawn(
		"surfpool",
		[
			"start",
			"--offline",
			"--host",
			"127.0.0.1",
			"--port",
			String(port),
			"--ws-port",
			String(wsPort),
			"--no-deploy",
			"--no-tui",
			"--no-studio",
			"--db",
			":memory:",
			"--airdrop-keypair-path",
			payerPath,
			"--log-path",
			join(directory, "logs"),
		],
		{
			cwd: project,
			stdio: ["ignore", log, log],
			detached: true,
			env: { ...process.env, NO_DNA: "1" },
		},
	);
	closeSync(log);
	children.add(validator);
	let startupError: Error | undefined;
	validator.once("error", (error) => {
		startupError = error;
	});
	// Bound the entire RPC smoke test as well as individual subprocesses.
	const watchdog = setTimeout(() => {
		console.error(`Surfpool test exceeded five minutes. Logs: ${logPath}`);
		for (const child of children) signalChild(child, "SIGKILL");
		process.exit(1);
	}, 300_000);
	try {
		await ready(url, validator);
		if (startupError) throw startupError;
		await deploy(url, wsPort, payerPath, programPath, binaryPath);
		await verifyDeployment(url, program.publicKey, payer.publicKey, binary);
		await ensureLocalnetUsdc((method, params) => rpc(url, method, params), {
			genesisHash: String(await rpc(url, "getGenesisHash")),
			mintAuthority: payer.publicKey.toBase58(),
		});
		await smokeWallet(url, program.publicKey, payer);
		console.log("Surfpool deployment and wallet smoke test passed.");
	} catch (error) {
		console.error(`Surfpool test failed. Logs: ${logPath}`);
		throw error;
	} finally {
		clearTimeout(watchdog);
		await stop(validator);
		children.delete(validator);
	}
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
