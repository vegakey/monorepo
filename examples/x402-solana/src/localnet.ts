import { spawn } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { address, getAddressEncoder } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { Keypair } from "@solana/web3.js";

// The official SVM client recognizes public network identifiers. This isolated,
// offline simulator uses the Devnet identifier and never contacts public Devnet.
export const DEMO_NETWORK = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const;
export const DEMO_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const DEMO_CHAIN = "solana:devnet" as const;
export const PRICE = 10_000n;
export const INITIAL_BALANCE = 1_000_000n;
const encodeAddress = (value: string) => getAddressEncoder().encode(address(value));

async function freePort(): Promise<number> {
	const server = createServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const port = (server.address() as { port: number }).port;
	await new Promise<void>((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve())),
	);
	return port;
}

/** Owns a fresh simulator; never provisions an existing or user-supplied RPC. */
export async function startLocalnet() {
	const parent = process.env.X402_DEMO_DIR ?? tmpdir();
	await mkdir(parent, { recursive: true, mode: 0o700 });
	const directory = await mkdtemp(join(parent, "x402-"));
	const port = await freePort();
	let wsPort = await freePort();
	while (wsPort === port) wsPort = await freePort();
	const rpcUrl = `http://127.0.0.1:${port}`;
	const logPath = join(directory, "surfpool.log");
	const log = openSync(logPath, "w", 0o600);
	const child = spawn(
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
			"--genesis-hash",
			DEMO_GENESIS,
			"--log-path",
			join(directory, "logs"),
		],
		{ cwd: directory, stdio: ["ignore", log, log], env: { ...process.env, NO_DNA: "1" } },
	);
	closeSync(log);
	let startupError: Error | undefined;
	child.on("error", (error) => {
		startupError = error;
	});
	let closed = false;
	const exited = new Promise<void>((resolve) =>
		child.once("close", () => {
			closed = true;
			resolve();
		}),
	);
	const shutdown = () => {
		child.kill("SIGTERM");
	};
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
	async function close() {
		process.removeListener("SIGINT", shutdown);
		process.removeListener("SIGTERM", shutdown);
		if (!closed) {
			child.kill("SIGTERM");
			const timer = setTimeout(() => child.kill("SIGKILL"), 3_000);
			await exited;
			clearTimeout(timer);
		}
		await rm(directory, { recursive: true, force: true });
	}
	async function rpc<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
		const response = await fetch(rpcUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) throw new Error(`Local RPC returned ${response.status}`);
		const body = (await response.json()) as { result: T; error?: { message: string } };
		if (body.error) throw new Error(`${method}: ${body.error.message}`);
		return body.result;
	}
	try {
		const deadline = Date.now() + 20_000;
		for (;;) {
			if (startupError) throw startupError;
			if (closed) throw new Error(`Surfpool exited during startup; see ${logPath}`);
			try {
				if ((await rpc("getGenesisHash")) === DEMO_GENESIS) break;
			} catch {
				/* Wait for this owned child to listen. */
			}
			if (Date.now() >= deadline) throw new Error(`Surfpool startup timed out; see ${logPath}`);
			await Bun.sleep(100);
		}
	} catch (error) {
		await close();
		throw error;
	}
	return { rpcUrl, rpc, close };
}

export async function provisionTokens(localnet: Awaited<ReturnType<typeof startLocalnet>>) {
	const buyer = await Keypair.generate();
	const feePayer = await Keypair.generate();
	const seller = await Keypair.generate();
	const mint = await Keypair.generate();
	const mintAddress = address(mint.address);
	const [source] = await findAssociatedTokenPda({
		mint: mintAddress,
		owner: address(buyer.address),
		tokenProgram: TOKEN_PROGRAM_ADDRESS,
	});
	const [destination] = await findAssociatedTokenPda({
		mint: mintAddress,
		owner: address(seller.address),
		tokenProgram: TOKEN_PROGRAM_ADDRESS,
	});
	async function setAccount(pubkey: string, data: Buffer, owner: string, lamports?: number) {
		const rent =
			lamports ?? (await localnet.rpc<number>("getMinimumBalanceForRentExemption", [data.length]));
		await localnet.rpc("surfnet_setAccount", [
			pubkey,
			{ data: data.toString("hex"), owner, lamports: rent, executable: false, rentEpoch: 0 },
		]);
	}
	// Bootstrap only the fresh local ledger. Settlement below is a real signed
	// SPL TransferChecked executed by the simulator, with before/after balances.
	const mintData = Buffer.alloc(82);
	mintData.writeUInt32LE(1, 0);
	mintData.set(encodeAddress(feePayer.address), 4);
	mintData.writeBigUInt64LE(INITIAL_BALANCE, 36);
	mintData[44] = 6;
	mintData[45] = 1;
	await setAccount(mint.address, mintData, TOKEN_PROGRAM_ADDRESS);
	for (const [ata, owner, amount] of [
		[source, buyer.address, INITIAL_BALANCE],
		[destination, seller.address, 0n],
	] as const) {
		const data = Buffer.alloc(165);
		data.set(encodeAddress(mint.address), 0);
		data.set(encodeAddress(owner), 32);
		data.writeBigUInt64LE(amount, 64);
		data[108] = 1;
		await setAccount(ata, data, TOKEN_PROGRAM_ADDRESS);
	}
	await setAccount(
		feePayer.address,
		Buffer.alloc(0),
		"11111111111111111111111111111111",
		2_000_000_000,
	);
	async function balance(ata: string) {
		const result = await localnet.rpc<{ value: { amount: string } }>("getTokenAccountBalance", [
			ata,
			{ commitment: "confirmed" },
		]);
		return BigInt(result.value.amount);
	}
	return { buyer, feePayer, seller, mint, source, destination, balance };
}
