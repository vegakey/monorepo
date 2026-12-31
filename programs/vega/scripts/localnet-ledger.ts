import { Database } from "bun:sqlite";
import { Keypair } from "@solana/web3.js";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	ensureLocalnetUsdc,
	verifyLocalnetUsdc,
	type UsdcRpc,
} from "../../../infra/development/surfpool/usdc";

const namespace = "vegakey-localnet";
const managed = new Set(["--db", "--genesis-hash", "--surfnet-id", "--daemon", "--host", "-o"]);

export function localnetRpcPort(args: string[]): number {
	let value = "8899";
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (arg === "--port" || arg === "-p") value = args[++index] ?? "";
		else if (arg.startsWith("--port=")) value = arg.slice(7);
		else if (arg.startsWith("-p")) value = arg.slice(2).replace(/^=/, "");
	}
	const port = Number(value);
	if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1 || port > 65535)
		throw new Error("Localnet RPC port must be an integer from 1 through 65535.");
	return port;
}

async function available(port: number): Promise<void> {
	await new Promise<void>((done, reject) => {
		const server = createServer();
		server.once("error", () => reject(new Error(`Localnet RPC port ${port} is already in use.`)));
		server.listen({ host: "127.0.0.1", port, exclusive: true }, () => server.close(() => done()));
	});
}

function rpcClient(url: string, signal: AbortSignal): UsdcRpc {
	return async (method, params = []) => {
		signal.throwIfAborted();
		const response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			// Persistent ledgers can spend several seconds loading account state after
			// the health endpoint starts responding. Keep bootstrap reads bounded while
			// allowing that startup work to finish before stopping the managed child.
			signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
		});
		if (!response.ok) throw new Error(`Localnet RPC HTTP ${response.status}`);
		const result = (await response.json()) as { result?: unknown; error?: unknown };
		if (result.error) throw new Error(`Localnet RPC error: ${JSON.stringify(result.error)}`);
		return result.result;
	};
}

async function bootstrapUsdc(
	rpc: UsdcRpc,
	genesisHash: string,
	mintAuthority: string,
	signal: AbortSignal,
): Promise<void> {
	const deadline = Date.now() + 30_000;
	while (true) {
		signal.throwIfAborted();
		try {
			if ((await rpc("getHealth")) === "ok") break;
		} catch {
			// Only transport/health startup is retryable. Mint and genesis errors fail closed.
		}
		if (Date.now() >= deadline) throw new Error("Localnet RPC did not become healthy.");
		await delay(200, undefined, { signal });
	}
	const options = { genesisHash, mintAuthority };
	await ensureLocalnetUsdc(rpc, options);
	const finalizedDeadline = Date.now() + 30_000;
	while (true) {
		try {
			await verifyLocalnetUsdc(rpc, options);
			return;
		} catch (error) {
			if (!(error instanceof Error) || error.message !== "USDC mint is missing") throw error;
			if (Date.now() >= finalizedDeadline)
				throw new Error("Localnet USDC mint did not become finalized.", { cause: error });
			// A newly provisioned confirmed mint may not yet be in the finalized bank.
			// Poll read-only verification without provisioning again.
			await delay(200, undefined, { signal });
		}
	}
}

type LocalnetChild = {
	exited: Promise<number>;
	kill: (signal: "SIGINT" | "SIGKILL") => void;
};

type LocalnetOptions = {
	spawn?: (command: string[]) => LocalnetChild;
	onReady?: () => void;
};

// Called only while holding the runner lock. A partially created pair fails closed.
export function loadLedger(directory: string): string {
	const identityPath = join(directory, "identity.json");
	const ledgerPath = join(directory, "surfnet.sqlite");
	const hasIdentity = existsSync(identityPath);
	const hasLedger = existsSync(ledgerPath);
	if (hasIdentity !== hasLedger)
		throw new Error(
			"Localnet identity or ledger is missing. Restore the matching pair from backup.",
		);
	if (!hasIdentity) {
		const genesisHash = Keypair.generate().publicKey.toBase58();
		const db = new Database(ledgerPath, { create: true });
		try {
			db.run("CREATE TABLE vegakey_localnet_identity (genesis_hash TEXT NOT NULL)");
			db.run("INSERT INTO vegakey_localnet_identity VALUES (?)", [genesisHash]);
		} finally {
			db.close();
		}
		writeFileSync(identityPath, `${JSON.stringify({ version: 1, genesisHash })}\n`, {
			mode: 0o600,
			flag: "wx",
		});
		return genesisHash;
	}
	const identity = JSON.parse(readFileSync(identityPath, "utf8"));
	if (identity?.version !== 1 || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(identity.genesisHash))
		throw new Error("Localnet identity is invalid. Restore the matching pair from backup.");
	// SQLite may need to recreate WAL bookkeeping files after Surfpool stops.
	const db = new Database(ledgerPath, { readwrite: true });
	try {
		const stored = db.query("SELECT genesis_hash FROM vegakey_localnet_identity").all() as {
			genesis_hash: string;
		}[];
		if (stored.length !== 1 || stored[0]?.genesis_hash !== identity.genesisHash)
			throw new Error("Localnet identity differs from the ledger. Restore the matching pair.");
		if (!db.query("SELECT 1 FROM accounts WHERE surfnet_id = ? LIMIT 1").get(namespace))
			throw new Error("Localnet ledger has no account state. Refusing to reuse its genesis.");
	} finally {
		db.close();
	}
	return identity.genesisHash;
}

export function slotTimeArgs(args: string[]): string[] {
	return args.some(
		(arg) =>
			arg === "--slot-time" ||
			arg.startsWith("--slot-time=") ||
			arg === "-t" ||
			/^-[t]\d/.test(arg),
	)
		? []
		: ["--slot-time", "50"];
}

export async function runLocalnet(
	directory: string,
	args: string[],
	options: LocalnetOptions = {},
): Promise<number> {
	for (const arg of args) {
		if (managed.has(arg.split("=")[0]!) || (arg.startsWith("-o") && !arg.startsWith("--")))
			throw new Error(`${arg} is managed by the persistent localnet runner.`);
	}
	const port = localnetRpcPort(args);
	directory = resolve(directory);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const lock = join(directory, "runner.lock");
	try {
		mkdirSync(lock, { mode: 0o700 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST")
			throw new Error(
				`Localnet ledger is locked (${lock}). After an unclean exit, verify the previous runner and Surfpool have stopped before removing this lock.`,
				{ cause: error },
			);
		throw error;
	}
	try {
		writeFileSync(join(lock, "pid"), `${process.pid}\n`, { mode: 0o600 });
		// Never provision through an RPC that was already running before this child.
		await available(port);
		const payer = Keypair.fromSecretKey(
			Uint8Array.from(JSON.parse(readFileSync(join(directory, "payer.json"), "utf8"))),
		);
		const restarting = existsSync(join(directory, "identity.json"));
		const genesisHash = loadLedger(directory);
		// Surfpool startup airdrops replace balances. Fund fresh ledgers by default.
		const explicitFunding = args.some(
			(arg) => arg.split("=")[0] === "--airdrop-amount" || arg.startsWith("-q"),
		);
		console.log(`Local genesis: ${genesisHash}`);
		const spawn =
			options.spawn ??
			((command: string[]) =>
				Bun.spawn(command, { stdin: "inherit", stdout: "inherit", stderr: "inherit" }));
		const child = spawn([
			"surfpool",
			"start",
			"--offline",
			"--host",
			"127.0.0.1",
			"--db",
			join(directory, "surfnet.sqlite"),
			"--surfnet-id",
			namespace,
			"--genesis-hash",
			genesisHash,
			"--airdrop-keypair-path",
			join(directory, "payer.json"),
			"--watch",
			...(restarting && !explicitFunding ? ["--airdrop-amount", "0"] : []),
			...slotTimeArgs(args),
			...args,
		]);
		const controller = new AbortController();
		let exited = false;
		const childExit = child.exited.then((code) => {
			exited = true;
			controller.abort(new Error(`Surfpool exited (${code}).`));
			return code;
		});
		let timer: ReturnType<typeof setTimeout> | undefined;
		const stop = () => {
			controller.abort(new Error("Localnet stopped."));
			if (exited) return;
			child.kill("SIGINT");
			timer ??= setTimeout(() => child.kill("SIGKILL"), 5_000);
		};
		process.on("SIGINT", stop);
		process.on("SIGTERM", stop);
		try {
			await bootstrapUsdc(
				rpcClient(`http://127.0.0.1:${port}`, controller.signal),
				genesisHash,
				payer.publicKey.toBase58(),
				controller.signal,
			);
			console.log("Localnet USDC is ready.");
			options.onReady?.();
			return await childExit;
		} finally {
			stop();
			// Keep the lock until the child stops, including failed bootstrap.
			await childExit;
			if (timer) clearTimeout(timer);
			process.off("SIGINT", stop);
			process.off("SIGTERM", stop);
		}
	} finally {
		rmSync(lock, { recursive: true });
	}
}

if (import.meta.main) {
	try {
		process.exitCode = await runLocalnet(".surfpool", process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
