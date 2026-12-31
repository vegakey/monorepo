import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { Keypair } from "@solana/web3.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLedger, localnetRpcPort, runLocalnet, slotTimeArgs } from "./localnet-ledger";
import { LOCALNET_USDC_MINT, SPL_TOKEN_PROGRAM } from "../../../infra/development/surfpool/usdc";

const directories: string[] = [];
afterEach(() => {
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function fresh(): { directory: string; genesis: string } {
	const directory = mkdtempSync(join(tmpdir(), "vegakey-localnet-"));
	directories.push(directory);
	return { directory, genesis: loadLedger(directory) };
}

function accountState(directory: string): void {
	const db = new Database(join(directory, "surfnet.sqlite"));
	db.run("PRAGMA journal_mode = WAL");
	db.run("CREATE TABLE accounts (surfnet_id TEXT, key TEXT)");
	db.run("INSERT INTO accounts VALUES ('vegakey-localnet', 'test-account')");
	db.close();
}

test("a fresh ledger has its own genesis and retains the matching identity", () => {
	const { directory, genesis } = fresh();
	accountState(directory);
	expect(loadLedger(directory)).toBe(genesis);
	expect(fresh().genesis).not.toBe(genesis);
});

test("missing ledger or identity cannot initialize another chain", () => {
	for (const missing of ["identity.json", "surfnet.sqlite"]) {
		const { directory } = fresh();
		rmSync(join(directory, missing));
		expect(() => loadLedger(directory)).toThrow("identity or ledger is missing");
	}
});

test("a different identity and an empty ledger cannot reuse the genesis", () => {
	const { directory } = fresh();
	accountState(directory);
	const identity = readFileSync(join(directory, "identity.json"), "utf8");
	writeFileSync(
		join(directory, "identity.json"),
		JSON.stringify({ version: 1, genesisHash: fresh().genesis }),
	);
	expect(() => loadLedger(directory)).toThrow("identity differs from the ledger");
	writeFileSync(join(directory, "identity.json"), identity);
	const db = new Database(join(directory, "surfnet.sqlite"));
	db.run("DELETE FROM accounts");
	db.close();
	expect(() => loadLedger(directory)).toThrow("no account state");
});

test("an existing lock rejects another runner before it opens the ledger", async () => {
	const { directory } = fresh();
	mkdirSync(join(directory, "runner.lock"));
	await expect(runLocalnet(directory, [])).rejects.toThrow("ledger is locked");
});

test("managed identity, storage and daemon flags cannot bypass the guard", async () => {
	const { directory } = fresh();
	for (const arg of [
		"--db=:memory:",
		"--genesis-hash",
		"--surfnet-id=other",
		"--daemon",
		"--host=0.0.0.0",
		"-o",
		"-o0.0.0.0",
	]) {
		await expect(runLocalnet(directory, [arg])).rejects.toThrow("managed");
	}
});

test("USDC RPC follows Surfpool's explicit port forms and rejects invalid ports", () => {
	expect(localnetRpcPort([])).toBe(8899);
	for (const args of [
		["--port", "19999"],
		["--port=19999"],
		["-p", "19999"],
		["-p19999"],
		["-p=19999"],
	])
		expect(localnetRpcPort(args)).toBe(19999);
	for (const args of [["--port"], ["--port=0"], ["-p65536"], ["-p1.5"], ["-pno"]])
		expect(() => localnetRpcPort(args)).toThrow("RPC port");
});

type Account = { owner: string; executable: boolean; lamports: number; data: Buffer };

async function runnerFixture(retained = true) {
	const { directory, genesis } = fresh();
	if (retained) accountState(directory);
	else {
		rmSync(join(directory, "identity.json"));
		rmSync(join(directory, "surfnet.sqlite"));
	}
	const payer = Keypair.generate();
	const payerJson = JSON.stringify([...payer.secretKey]);
	writeFileSync(join(directory, "payer.json"), payerJson);
	const accounts = new Map<string, Account>();
	accounts.set(payer.publicKey.toBase58(), {
		owner: "11111111111111111111111111111111",
		executable: false,
		lamports: 123_456,
		data: Buffer.alloc(0),
	});
	const calls: string[] = [];
	const writes: unknown[][] = [];
	const commands: string[][] = [];
	const kills: string[] = [];
	const completion = Promise.withResolvers<number>();
	const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
	const port = reservation.port!;
	await reservation.stop(true);
	let server: ReturnType<typeof Bun.serve> | undefined;
	const state = {
		rpcGenesis: genesis,
		rpcGenesisOverride: undefined as string | undefined,
		readCount: 0,
		keepAliveOnKill: false,
		healthFailures: 0,
		genesisDelayMs: 0,
		finalizedVisible: true,
		finalizedReadCount: 0,
		ready: false,
	};
	function finish(code = 0) {
		void server?.stop(true);
		completion.resolve(code);
	}
	function start(extraArgs: string[] = []) {
		const result = runLocalnet(directory, ["--port", String(port), ...extraArgs], {
			onReady: () => {
				state.ready = true;
			},
			spawn(command) {
				commands.push(command);
				state.rpcGenesis =
					state.rpcGenesisOverride ??
					JSON.parse(readFileSync(join(directory, "identity.json"), "utf8")).genesisHash;
				server = Bun.serve({
					hostname: "127.0.0.1",
					port,
					async fetch(request) {
						expect(existsSync(join(directory, "runner.lock"))).toBe(true);
						const { method, params } = (await request.json()) as {
							method: string;
							params: unknown[];
						};
						calls.push(method);
						let value: unknown;
						if (method === "getHealth") {
							if (state.healthFailures-- > 0)
								return Response.json({ error: { message: "starting" } });
							value = "ok";
						} else if (method === "getGenesisHash") {
							const delay = state.genesisDelayMs;
							state.genesisDelayMs = 0;
							if (delay) await Bun.sleep(delay);
							value = state.rpcGenesis;
						} else if (method === "getMinimumBalanceForRentExemption") value = 1_461_600;
						else if (method === "getAccountInfo") {
							state.readCount++;
							const finalized = (params[1] as { commitment: string }).commitment === "finalized";
							if (finalized) state.finalizedReadCount++;
							const account =
								finalized && !state.finalizedVisible ? undefined : accounts.get(String(params[0]));
							value = {
								value: account
									? { ...account, data: [account.data.toString("base64"), "base64"] }
									: null,
							};
						} else if (method === "surfnet_setAccount") {
							writes.push(params);
							const update = params[1] as Omit<Account, "data"> & { data: string };
							accounts.set(String(params[0]), { ...update, data: Buffer.from(update.data, "hex") });
							value = null;
						} else throw new Error(`Unexpected RPC ${method}`);
						return Response.json({ jsonrpc: "2.0", id: 1, result: value });
					},
				});
				return {
					exited: completion.promise,
					kill(signal) {
						expect(existsSync(join(directory, "runner.lock"))).toBe(true);
						kills.push(signal);
						if (!state.keepAliveOnKill) finish(130);
					},
				};
			},
		});
		// Capture errors immediately so tests can inspect lock state before awaiting failure.
		return result.then(
			(code) => ({ code, error: undefined }),
			(error: unknown) => ({ code: undefined, error }),
		);
	}
	return {
		directory,
		genesis,
		payer,
		payerJson,
		accounts,
		calls,
		writes,
		commands,
		kills,
		state,
		start,
		finish,
	};
}

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("Runner fixture did not reach expected state");
		await Bun.sleep(5);
	}
}

test("retained ledger loading after healthy RPC does not stop Localnet bootstrap", async () => {
	const fixture = await runnerFixture();
	fixture.state.genesisDelayMs = 2_200;
	const result = fixture.start();
	try {
		await until(() => fixture.state.ready, 4_000);
		expect(fixture.kills).toEqual([]);
		expect(fixture.writes).toHaveLength(1);
		expect(loadLedger(fixture.directory)).toBe(fixture.genesis);
	} finally {
		fixture.finish();
		expect(await result).toEqual({ code: 0, error: undefined });
	}
});

test("retained startup adds missing USDC under the lock without changing identity or balances", async () => {
	const fixture = await runnerFixture();
	const identity = readFileSync(join(fixture.directory, "identity.json"), "utf8");
	const payerAccount = structuredClone(fixture.accounts.get(fixture.payer.publicKey.toBase58()));
	fixture.state.healthFailures = 1;
	const result = fixture.start();
	try {
		await until(() => fixture.state.ready);
		expect(fixture.state.readCount).toBe(4);
		await expect(runLocalnet(fixture.directory, [])).rejects.toThrow("ledger is locked");
		expect(fixture.calls.filter((method) => method === "getHealth")).toHaveLength(2);
		expect(fixture.writes).toHaveLength(1);
		expect(fixture.writes[0]?.[0]).toBe(LOCALNET_USDC_MINT);
		const mint = fixture.accounts.get(LOCALNET_USDC_MINT)!;
		expect(mint.owner).toBe(SPL_TOKEN_PROGRAM);
		expect(mint.data.length).toBe(82);
		expect(mint.data.subarray(4, 36)).toEqual(fixture.payer.publicKey.toBuffer());
		expect(mint.data.readBigUInt64LE(36)).toBe(0n);
		expect([...mint.data.subarray(44, 50)]).toEqual([6, 1, 0, 0, 0, 0]);
		expect(fixture.accounts.get(fixture.payer.publicKey.toBase58())).toEqual(payerAccount);
		expect(readFileSync(join(fixture.directory, "payer.json"), "utf8")).toBe(fixture.payerJson);
		expect(readFileSync(join(fixture.directory, "identity.json"), "utf8")).toBe(identity);
		expect(loadLedger(fixture.directory)).toBe(fixture.genesis);
		expect(fixture.commands[0]).toContain("--airdrop-amount");
		expect(fixture.commands[0]?.[fixture.commands[0].indexOf("--airdrop-amount") + 1]).toBe("0");
	} finally {
		fixture.finish();
		expect(await result).toEqual({ code: 0, error: undefined });
	}
	expect(existsSync(join(fixture.directory, "runner.lock"))).toBe(false);
});

test("fresh startup provisions the mint and preserves default payer funding", async () => {
	const fixture = await runnerFixture(false);
	const result = fixture.start();
	try {
		await until(() => fixture.state.ready);
		expect(fixture.writes).toHaveLength(1);
		expect(fixture.commands[0]).not.toContain("--airdrop-amount");
		expect(fixture.commands[0]).toContain("--watch");
	} finally {
		fixture.finish();
		expect(await result).toEqual({ code: 0, error: undefined });
	}
});

test("confirmed mint waits for finalized visibility without rewriting it or stopping the child", async () => {
	const fixture = await runnerFixture(false);
	fixture.state.finalizedVisible = false;
	const result = fixture.start();
	try {
		await until(() => fixture.state.finalizedReadCount > 0);
		expect(fixture.state.readCount).toBe(4);
		expect(fixture.writes).toHaveLength(1);
		expect(fixture.accounts.has(LOCALNET_USDC_MINT)).toBe(true);
		expect(fixture.state.ready).toBe(false);
		expect(fixture.kills).toEqual([]);
		expect(existsSync(join(fixture.directory, "runner.lock"))).toBe(true);
		const provisioned = structuredClone([...fixture.accounts]);
		fixture.state.finalizedVisible = true;
		await until(() => fixture.state.ready);
		expect(fixture.state.finalizedReadCount).toBe(2);
		expect(fixture.writes).toHaveLength(1);
		expect([...fixture.accounts]).toEqual(provisioned);
		expect(fixture.kills).toEqual([]);
	} finally {
		fixture.finish();
		expect(await result).toEqual({ code: 0, error: undefined });
	}
});

for (const failure of ["genesis", "ownership"]) {
	test(`finalized mint wait propagates ${failure} failure without retrying provisioning`, async () => {
		const fixture = await runnerFixture();
		fixture.state.finalizedVisible = false;
		const result = fixture.start();
		try {
			await until(() => fixture.state.finalizedReadCount > 0);
			if (failure === "genesis") fixture.state.rpcGenesis = "changed-genesis";
			else {
				fixture.accounts.get(LOCALNET_USDC_MINT)!.owner = "11111111111111111111111111111111";
				fixture.state.finalizedVisible = true;
			}
			expect(String((await result).error)).toContain(failure);
			expect(fixture.writes).toHaveLength(1);
			expect(fixture.state.ready).toBe(false);
			expect(fixture.kills).toEqual(["SIGINT"]);
		} finally {
			fixture.finish();
			await result;
		}
	});
}

test("valid retained USDC preserves supply, token balances and explicit funding override", async () => {
	const fixture = await runnerFixture();
	const data = Buffer.alloc(82);
	data.writeUInt32LE(1);
	data.set(fixture.payer.publicKey.toBuffer(), 4);
	data.writeBigUInt64LE(9_876_543_210n, 36);
	data[44] = 6;
	data[45] = 1;
	fixture.accounts.set(LOCALNET_USDC_MINT, {
		owner: SPL_TOKEN_PROGRAM,
		executable: false,
		lamports: 2_000_000,
		data,
	});
	fixture.accounts.set("existing-token-account", {
		owner: SPL_TOKEN_PROGRAM,
		executable: false,
		lamports: 2_039_280,
		data: Buffer.from("existing token balance"),
	});
	const before = structuredClone([...fixture.accounts]);
	const result = fixture.start(["--airdrop-amount=12345678"]);
	try {
		await until(() => fixture.state.ready);
		expect(fixture.state.readCount).toBe(2);
		expect(fixture.writes).toEqual([]);
		expect([...fixture.accounts]).toEqual(before);
		expect(fixture.commands[0]).not.toContain("--airdrop-amount");
		expect(fixture.commands[0]).toContain("--airdrop-amount=12345678");
	} finally {
		fixture.finish();
		expect(await result).toEqual({ code: 0, error: undefined });
	}
});

test("incompatible mint stops the child and retains the lock until it exits", async () => {
	const fixture = await runnerFixture();
	fixture.accounts.set(LOCALNET_USDC_MINT, {
		owner: "11111111111111111111111111111111",
		executable: false,
		lamports: 7,
		data: Buffer.from("occupied"),
	});
	const before = structuredClone([...fixture.accounts]);
	fixture.state.keepAliveOnKill = true;
	const result = fixture.start();
	try {
		await until(() => fixture.kills.length > 0);
		expect(fixture.kills).toEqual(["SIGINT"]);
		expect(existsSync(join(fixture.directory, "runner.lock"))).toBe(true);
		expect(fixture.writes).toEqual([]);
		expect([...fixture.accounts]).toEqual(before);
	} finally {
		fixture.finish();
	}
	expect(String((await result).error)).toContain("ownership");
	expect(existsSync(join(fixture.directory, "runner.lock"))).toBe(false);
});

test("an occupied RPC port cannot provision or start another child", async () => {
	const { directory } = fresh();
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => {
			throw new Error("Must not contact an existing RPC");
		},
	});
	try {
		await expect(
			runLocalnet(directory, ["--port", String(server.port)], {
				spawn: () => {
					throw new Error("Must not spawn");
				},
			}),
		).rejects.toThrow("already in use");
	} finally {
		await server.stop(true);
	}
	expect(existsSync(join(directory, "runner.lock"))).toBe(false);
});

for (const genesis of [
	"different-private-genesis",
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
]) {
	test(`RPC genesis ${genesis} cannot replace the retained identity for provisioning`, async () => {
		const fixture = await runnerFixture();
		fixture.state.rpcGenesisOverride = genesis;
		const identity = readFileSync(join(fixture.directory, "identity.json"), "utf8");
		const result = await fixture.start();
		expect(String(result.error)).toContain("genesis");
		expect(fixture.writes).toEqual([]);
		expect(fixture.state.readCount).toBe(0);
		expect(fixture.state.ready).toBe(false);
		expect(fixture.kills).toEqual(["SIGINT"]);
		expect(readFileSync(join(fixture.directory, "identity.json"), "utf8")).toBe(identity);
		expect(existsSync(join(fixture.directory, "runner.lock"))).toBe(false);
	});
}

test("child exit during RPC startup cancels bootstrap before any mint reads or writes", async () => {
	const fixture = await runnerFixture();
	fixture.state.healthFailures = 100;
	const result = fixture.start();
	try {
		await until(() => fixture.calls.includes("getHealth"));
	} finally {
		fixture.finish(1);
	}
	expect((await result).error).toBeDefined();
	expect(fixture.writes).toEqual([]);
	expect(fixture.state.readCount).toBe(0);
	expect(fixture.state.ready).toBe(false);
	expect(existsSync(join(fixture.directory, "runner.lock"))).toBe(false);
});

test("localnet defaults to 50ms slots and preserves an explicit slot-time override", () => {
	expect(slotTimeArgs([])).toEqual(["--slot-time", "50"]);
	expect(slotTimeArgs(["--slot-time", "100"])).toEqual([]);
	expect(slotTimeArgs(["--slot-time=100"])).toEqual([]);
	expect(slotTimeArgs(["-t", "100"])).toEqual([]);
});
