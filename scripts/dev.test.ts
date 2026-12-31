import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
	LOCALNET_USDC_MINT,
	SPL_TOKEN_PROGRAM,
	USDC_MINT_SIZE,
} from "../infra/development/surfpool/usdc";
import { runDevelopment } from "./dev";

// These are real, isolated processes. No command reads the workspace ledger or binds its RPC port.
const fixtureSource = `
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [role, directory, port] = process.argv.slice(2);
const settings = JSON.parse(readFileSync(join(directory, "fixture.json"), "utf8"));
const record = (event, details = {}) => appendFileSync(join(directory, "events.jsonl"),
  JSON.stringify({ role, event, pid: process.pid, ...details }) + "\\n");
writeFileSync(join(directory, role + ".pid"), String(process.pid));
process.on("SIGTERM", () => {
  record("SIGTERM");
  if (role !== "grandchild") process.exit(0);
});

if (role === "network") {
  record("start", { noDna: process.env.NO_DNA });
  if (settings.networkMode === "fail") process.exit(17);
  Bun.serve({
    hostname: "127.0.0.1", port: Number(port),
    async fetch(request) {
      const { id, method, params } = await request.json();
      const executable = existsSync(join(directory, "wallet-ready"));
      record("rpc", { method, params, executable });
      const account = settings.usdc === "delayed" && params?.[0] === settings.mintAddress
        && !existsSync(join(directory, "usdc-ready")) ? null : settings.accounts[params?.[0]];
      const result = method === "getHealth" ? "ok"
        : method === "getGenesisHash" ? settings.genesis
        : method === "getAccountInfo" ? { value: account ? {
            ...account, executable: account.executable && executable
          } : null }
        : null;
      return Response.json({ jsonrpc: "2.0", id, result });
    }
  });
  record("listening");
  if (settings.networkMode === "tree") {
    spawn(process.execPath, [import.meta.path, "grandchild", directory, port], { stdio: "ignore" });
  }
} else if (role === "build") {
  record("start");
  if (settings.buildMode === "wait") await new Promise(() => setInterval(() => {}, 1000));
  writeFileSync(join(directory, "programs/vega/target/deploy/vegakey_passkey_wallet.so"),
    "fixture program bytes");
  process.exit(settings.buildCode ?? 0);
} else if (role === "sponsor") {
  record("start", { walletReady: existsSync(join(directory, "wallet-ready")) });
  if (settings.sponsorMode === "fail") process.exit(19);
  if (settings.sponsorMode === "unavailable") await new Promise(() => setInterval(() => {}, 1000));
  if (settings.sponsorMode === "tree") {
    spawn(process.execPath, [import.meta.path, "grandchild", directory, port], { stdio: "ignore" });
  }
  Bun.serve({ hostname: "127.0.0.1", port: Number(port), async fetch(request) {
    if (new URL(request.url).pathname === "/config") {
      record("config");
      return Response.json({ programAddress: settings.sponsorProgram ?? settings.programAddress,
        genesisHash: settings.sponsorGenesis ?? settings.genesis,
        sponsorshipPath: "/__vegakey/localnet/sponsorship" });
    }
    const { id, method } = await request.json();
    record("signer", { method, network: request.headers.get("x-vegakey-network") });
    if (request.headers.get("x-vegakey-network") !== "localnet") return new Response(null, { status: 400 });
    return Response.json({ jsonrpc: "2.0", id, result: {
      signer_address: settings.invalidSigner ? "invalid" : settings.programAddress } });
  }});
  record("listening");
} else if (role === "sites") {
  record("start", { walletReady: existsSync(join(directory, "wallet-ready")),
    sponsorshipEnabled: process.env.VEGAKEY_SPONSORSHIP_ENABLED,
    permissionVersion: process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION,
    rpcUrl: process.env.VEGAKEY_ACCOUNT_WALLET_RPC_URL,
    programAddress: process.env.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS,
    genesisHash: process.env.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH });
  if (settings.sitesCode !== undefined) process.exit(settings.sitesCode);
  setInterval(() => {}, 1000);
} else {
  // Keep running after the launcher handles SIGTERM to exercise process-group cleanup.
  record("start");
  setInterval(() => {}, 1000);
}
`;

type Event = {
	role: string;
	event: string;
	pid: number;
	method?: string;
	network?: string;
	params?: unknown[];
	executable?: boolean;
	walletReady?: boolean;
	noDna?: string;
	sponsorshipEnabled?: string;
	permissionVersion?: string;
	rpcUrl?: string;
	programAddress?: string;
	genesisHash?: string;
};
type Outcome = { code: number; error?: never } | { error: unknown; code?: never };
type Settings = {
	genesis?: string;
	networkMode?: "fail" | "tree";
	sitesCode?: number;
	wrongBinary?: boolean;
	staleBinary?: boolean;
	buildCode?: number;
	buildMode?: "wait";
	usdc?: "missing" | "delayed" | "wrong-owner" | "wrong-decimals" | "wrong-authority";
	sponsorMode?: "fail" | "tree" | "unavailable";
	sponsorGenesis?: string;
	sponsorProgram?: string;
	invalidSigner?: boolean;
};
const fixtures: Fixture[] = [];

function fixtureDirectory() {
	const root =
		process.env.VEGAKEY_TEST_SCRATCH ??
		join(process.env.TACT_HOME ?? join(homedir(), ".tact"), "scratchpad", "dev-tests");
	mkdirSync(root, { recursive: true });
	return mkdtempSync(join(root, "vegakey-dev-"));
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 3_000) {
	const deadline = Date.now() + timeoutMs;
	while (!check()) {
		if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}.`);
		await Bun.sleep(20);
	}
}

async function bounded<T>(promise: Promise<T>, timeoutMs = 5_000): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error("Development runner did not settle.")),
					timeoutMs,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

function alive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		return false;
	}
}

function killFixture(pid: number) {
	try {
		process.kill(pid, "SIGKILL");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
	}
}

class Fixture {
	readonly directory = fixtureDirectory();
	readonly controller = new AbortController();
	readonly rpcUrl: string;
	readonly sponsorshipOrigin: string;
	readonly sponsorshipCommand: readonly string[];
	readonly command: readonly string[];
	readonly wallet = Keypair.fromSeed(new Uint8Array(32).fill(7));
	readonly payer = Keypair.fromSeed(new Uint8Array(32).fill(9));
	readonly programDataAddress: PublicKey;
	readonly pending: Promise<Outcome>[] = [];
	private readonly external: number[] = [];

	constructor(settings: Settings = {}) {
		fixtures.push(this);
		const portReservation = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Response("reserved"),
		});
		this.rpcUrl = `http://127.0.0.1:${portReservation.port}`;
		this.command = [
			process.execPath,
			join(this.directory, "fixture.mjs"),
			"network",
			this.directory,
			String(portReservation.port),
		];
		portReservation.stop(true);
		const sponsorPort = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
		this.sponsorshipOrigin = `http://127.0.0.1:${sponsorPort.port}`;
		this.sponsorshipCommand = [
			...this.command.slice(0, 2),
			"sponsor",
			this.directory,
			String(sponsorPort.port),
		];
		sponsorPort.stop(true);
		writeFileSync(join(this.directory, "fixture.mjs"), fixtureSource);
		const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
		[this.programDataAddress] = PublicKey.findProgramAddressSync(
			[this.wallet.publicKey.toBytes()],
			loader,
		);
		const binary = Buffer.from(
			settings.staleBinary ? "old fixture program" : "fixture program bytes",
		);
		const programHeader = Buffer.alloc(36);
		programHeader.writeUInt32LE(2);
		Buffer.from(this.programDataAddress.toBytes()).copy(programHeader, 4);
		const programData = Buffer.alloc(45 + binary.length + 16);
		programData.writeUInt32LE(3);
		binary.copy(programData, 45);
		if (settings.wrongBinary) programData[45] = programData[45]! ^ 1;
		const mint = Buffer.alloc(USDC_MINT_SIZE);
		mint.writeUInt32LE(1);
		mint.set(this.payer.publicKey.toBytes(), 4);
		mint[44] = settings.usdc === "wrong-decimals" ? 9 : 6;
		mint[45] = 1;
		if (settings.usdc === "wrong-authority") mint.set(this.wallet.publicKey.toBytes(), 4);
		writeFileSync(
			join(this.directory, "fixture.json"),
			JSON.stringify({
				genesis: "retained-fixture-genesis",
				programAddress: this.wallet.publicKey.toBase58(),
				mintAddress: LOCALNET_USDC_MINT,
				accounts: {
					...(settings.usdc === "missing"
						? {}
						: {
								[LOCALNET_USDC_MINT]: {
									executable: false,
									owner: settings.usdc === "wrong-owner" ? loader.toBase58() : SPL_TOKEN_PROGRAM,
									data: [mint.toString("base64"), "base64"],
								},
							}),
					[this.wallet.publicKey.toBase58()]: {
						executable: true,
						owner: loader.toBase58(),
						data: [programHeader.toString("base64"), "base64"],
					},
					[this.programDataAddress.toBase58()]: {
						executable: false,
						owner: loader.toBase58(),
						data: [programData.toString("base64"), "base64"],
					},
				},
				...settings,
			}),
		);
		const project = join(this.directory, "programs/vega");
		mkdirSync(join(project, ".surfpool"), { recursive: true });
		mkdirSync(join(project, "target/deploy"), { recursive: true });
		writeFileSync(
			join(project, ".surfpool/identity.json"),
			JSON.stringify({ version: 1, genesisHash: "retained-fixture-genesis" }),
		);
		writeFileSync(
			join(project, ".surfpool/payer.json"),
			JSON.stringify(Array.from(this.payer.secretKey)),
		);
		writeFileSync(
			join(project, "target/deploy/vegakey_passkey_wallet-keypair.json"),
			JSON.stringify(Array.from(this.wallet.secretKey)),
		);
		writeFileSync(join(project, "target/deploy/vegakey_passkey_wallet.so"), binary);
	}

	events() {
		const path = join(this.directory, "events.jsonl");
		return existsSync(path)
			? (readFileSync(path, "utf8")
					.trim()
					.split("\n")
					.filter(Boolean)
					.map((line) => JSON.parse(line)) as Event[])
			: [];
	}

	has(role: string, event: string) {
		return this.events().some((entry) => entry.role === role && entry.event === event);
	}

	pid(role: string) {
		const pid = Number(readFileSync(join(this.directory, `${role}.pid`), "utf8"));
		if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error(`Invalid ${role} fixture PID.`);
		return pid;
	}

	markReady() {
		writeFileSync(join(this.directory, "wallet-ready"), "ready");
	}

	run(options: Parameters<typeof runDevelopment>[0] = {}) {
		const pending = runDevelopment({
			root: this.directory,
			rpcUrl: this.rpcUrl,
			signal: this.controller.signal,
			readyTimeoutMs: 3_000,
			localnetCommand: this.command,
			buildCommand: [...this.command.slice(0, 2), "build", this.directory, this.command[4]!],
			sponsorshipEnabled: true,
			sponsorshipOrigin: this.sponsorshipOrigin,
			sponsorshipCommand: this.sponsorshipCommand,
			sitesCommand: [...this.command.slice(0, 2), "sites", this.directory, this.command[4]!],
			...options,
		}).then<Outcome, Outcome>(
			(code) => ({ code }),
			(error: unknown) => ({ error }),
		);
		this.pending.push(pending);
		return pending;
	}

	async startExistingNetwork() {
		const child = spawn(this.command[0]!, this.command.slice(1), {
			cwd: this.directory,
			detached: true,
			stdio: "ignore",
		});
		const pid = child.pid;
		if (!pid) throw new Error("Could not start fixture network.");
		this.external.push(pid);
		await waitFor(() => this.has("network", "listening"), "existing network");
		const response = await fetch(this.rpcUrl, {
			method: "POST",
			body: JSON.stringify({ id: 1, method: "getHealth" }),
		});
		expect((await response.json()).result).toBe("ok");
		return pid;
	}

	async startExistingSponsor() {
		const child = spawn(this.sponsorshipCommand[0]!, this.sponsorshipCommand.slice(1), {
			cwd: this.directory,
			detached: true,
			stdio: "ignore",
		});
		if (!child.pid) throw new Error("Could not start fixture sponsor.");
		this.external.push(child.pid);
		await waitFor(() => this.has("sponsor", "listening"), "existing sponsor");
		await fetch(`${this.sponsorshipOrigin}/config`);
		return child.pid;
	}

	async close() {
		this.controller.abort(new Error("Fixture cleanup"));
		try {
			await bounded(Promise.all(this.pending), 8_000);
		} finally {
			// A failing assertion or a regression must not leave fixture processes behind.
			for (const role of ["sites", "sponsor", "network", "grandchild", "build"]) {
				if (!existsSync(join(this.directory, `${role}.pid`))) continue;
				const pid = this.pid(role);
				for (const target of role === "grandchild" ? [pid] : [-pid, pid]) killFixture(target);
			}
			for (const pid of this.external) await waitFor(() => !alive(pid), "fixture cleanup");
			rmSync(this.directory, { recursive: true, force: true });
		}
	}
}

afterEach(async () => {
	for (const fixture of fixtures.splice(0)) await fixture.close();
});

describe("development process lifecycle", () => {
	test("defaults new agent grants to v3 only on the verified local deployment", async () => {
		const fixture = new Fixture({ sitesCode: 0 });
		fixture.markReady();
		const previous = process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION;
		delete process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION;
		try {
			expect(await bounded(fixture.run())).toEqual({ code: 0 });
		} finally {
			if (previous === undefined) delete process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION;
			else process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION = previous;
		}
		const sites = fixture.events().find((event) => event.role === "sites");
		expect(sites?.permissionVersion).toBe("3");
		expect(sites?.rpcUrl).toBe(fixture.rpcUrl);
		expect(sites?.programAddress).toBe(fixture.wallet.publicKey.toBase58());
		expect(sites?.genesisHash).toBe("retained-fixture-genesis");
	});

	test("preserves an explicit permission version", async () => {
		const fixture = new Fixture({ sitesCode: 0 });
		fixture.markReady();
		const previous = process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION;
		process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION = "2";
		try {
			expect(await bounded(fixture.run())).toEqual({ code: 0 });
		} finally {
			if (previous === undefined) delete process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION;
			else process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION = previous;
		}
		expect(fixture.events().find((event) => event.role === "sites")?.permissionVersion).toBe("2");
	});

	for (const [name, value] of [
		["VEGAKEY_ACCOUNT_WALLET_RPC_URL", "https://other-network.example"],
		[
			"VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS",
			Keypair.fromSeed(new Uint8Array(32).fill(8)).publicKey.toBase58(),
		],
		["VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH", "another-network-genesis"],
	] as const) {
		test(`refuses a different API deployment setting: ${name}`, async () => {
			const fixture = new Fixture();
			fixture.markReady();
			const previous = process.env[name];
			process.env[name] = value;
			try {
				const outcome = await bounded(fixture.run());
				expect(outcome.error).toBeInstanceOf(Error);
				expect((outcome.error as Error).message).toContain(name);
			} finally {
				if (previous === undefined) delete process.env[name];
				else process.env[name] = previous;
			}
			expect(fixture.has("sites", "start")).toBe(false);
			expect(fixture.has("sponsor", "start")).toBe(false);
		});
	}

	test("rebuilds before reusing a ledger so matching stale bytes never acquire v3", async () => {
		const fixture = new Fixture({ staleBinary: true, sitesCode: 0 });
		fixture.markReady();
		const networkPid = await fixture.startExistingNetwork();
		const outcome = await bounded(fixture.run({ readyTimeoutMs: 100 }));
		expect(outcome.error).toBeInstanceOf(Error);
		expect((outcome.error as Error).message).toContain("wallet program did not become ready");
		expect(fixture.has("build", "start")).toBe(true);
		expect(fixture.has("sites", "start")).toBe(false);
		expect(fixture.has("sponsor", "start")).toBe(false);
		expect(alive(networkPid)).toBe(true);
	});

	test("never starts sites when rebuilding for a reused ledger fails", async () => {
		const fixture = new Fixture({ buildCode: 21 });
		fixture.markReady();
		const networkPid = await fixture.startExistingNetwork();
		const outcome = await bounded(fixture.run());
		expect(outcome.error).toBeInstanceOf(Error);
		expect((outcome.error as Error).message).toContain("Wallet build exited (21)");
		expect(fixture.has("sites", "start")).toBe(false);
		expect(alive(networkPid)).toBe(true);
	});

	test("stops an owned rebuild on cancellation and preserves the reused network", async () => {
		const fixture = new Fixture({ buildMode: "wait" });
		fixture.markReady();
		const networkPid = await fixture.startExistingNetwork();
		const pending = fixture.run();
		await waitFor(() => fixture.has("build", "start"), "wallet rebuild");
		const reason = new Error("Cancel wallet rebuild");
		fixture.controller.abort(reason);
		expect((await bounded(pending)).error).toBe(reason);
		await waitFor(() => !alive(fixture.pid("build")), "wallet rebuild shutdown");
		expect(fixture.has("sites", "start")).toBe(false);
		expect(alive(networkPid)).toBe(true);
	});

	test("starts a validated sponsor after the wallet and before sponsored sites", async () => {
		const fixture = new Fixture({ sitesCode: 0 });
		fixture.markReady();
		expect(await bounded(fixture.run())).toEqual({ code: 0 });
		const events = fixture.events();
		expect(
			events.find((event) => event.role === "sponsor" && event.event === "start")?.walletReady,
		).toBe(true);
		const signer = events.findIndex(
			(event) => event.role === "sponsor" && event.event === "signer",
		);
		const sites = events.findIndex((event) => event.role === "sites" && event.event === "start");
		expect(signer).toBeGreaterThan(-1);
		expect(events[signer]?.network).toBe("localnet");
		expect(sites).toBeGreaterThan(signer);
		expect(events[sites]?.sponsorshipEnabled).toBe("true");
		await waitFor(() => !alive(fixture.pid("sponsor")), "owned sponsor shutdown");
	});

	test("reuses a matching sponsor without stopping it", async () => {
		const fixture = new Fixture({ sitesCode: 0 });
		fixture.markReady();
		const sponsorPid = await fixture.startExistingSponsor();
		expect(await bounded(fixture.run({ sponsorshipCommand: ["missing-sponsor"] }))).toEqual({
			code: 0,
		});
		expect(fixture.has("sponsor", "signer")).toBe(true);
		expect(fixture.has("sponsor", "SIGTERM")).toBe(false);
		expect(alive(sponsorPid)).toBe(true);
	});

	for (const settings of [
		{ sponsorGenesis: "different-genesis" },
		{ sponsorProgram: Keypair.fromSeed(new Uint8Array(32).fill(8)).publicKey.toBase58() },
		{ invalidSigner: true },
	]) {
		test(`rejects an existing invalid sponsor: ${JSON.stringify(settings)}`, async () => {
			const fixture = new Fixture(settings);
			fixture.markReady();
			const sponsorPid = await fixture.startExistingSponsor();
			const outcome = await bounded(fixture.run());
			expect(outcome.error).toBeInstanceOf(Error);
			expect(fixture.has("sites", "start")).toBe(false);
			expect(fixture.has("sponsor", "SIGTERM")).toBe(false);
			expect(alive(sponsorPid)).toBe(true);
			await waitFor(() => !alive(fixture.pid("network")), "network after invalid sponsor");
		});
	}

	test("explicit false preserves the browser payer mode without starting sponsorship", async () => {
		const fixture = new Fixture({ sitesCode: 0 });
		fixture.markReady();
		const previous = process.env.VEGAKEY_SPONSORSHIP_ENABLED;
		process.env.VEGAKEY_SPONSORSHIP_ENABLED = "false";
		try {
			expect(await bounded(fixture.run({ sponsorshipEnabled: undefined }))).toEqual({ code: 0 });
		} finally {
			if (previous === undefined) delete process.env.VEGAKEY_SPONSORSHIP_ENABLED;
			else process.env.VEGAKEY_SPONSORSHIP_ENABLED = previous;
		}
		expect(fixture.has("sponsor", "start")).toBe(false);
		expect(fixture.events().find((event) => event.role === "sites")?.sponsorshipEnabled).toBe(
			"false",
		);
	});

	test("cleans up Localnet when sponsor spawn fails", async () => {
		const fixture = new Fixture();
		fixture.markReady();
		expect(
			(
				await bounded(
					fixture.run({ sponsorshipCommand: [join(fixture.directory, "missing-sponsor")] }),
				)
			).error,
		).toBeInstanceOf(Error);
		expect(fixture.has("sites", "start")).toBe(false);
		await waitFor(() => !alive(fixture.pid("network")), "network after sponsor spawn failure");
	});

	test("never starts sites when its sponsor exits during startup", async () => {
		const fixture = new Fixture({ sponsorMode: "fail" });
		fixture.markReady();
		const outcome = await bounded(fixture.run());
		expect((outcome.error as Error).message).toContain("Sponsorship exited (19)");
		expect(fixture.has("sites", "start")).toBe(false);
		await waitFor(() => !alive(fixture.pid("network")), "network after sponsor failure");
	});

	test("times out an unavailable sponsor and cleans up owned processes", async () => {
		const fixture = new Fixture({ sponsorMode: "unavailable" });
		fixture.markReady();
		const outcome = await bounded(fixture.run({ readyTimeoutMs: 300 }));
		expect((outcome.error as Error).message).toContain("Sponsorship gateway did not become ready");
		expect(fixture.has("sites", "start")).toBe(false);
		await waitFor(() => !alive(fixture.pid("sponsor")), "unready sponsor shutdown");
		await waitFor(() => !alive(fixture.pid("network")), "network after sponsor timeout");
	});

	test("stops sites and Localnet if the owned sponsor exits after readiness", async () => {
		const fixture = new Fixture();
		fixture.markReady();
		const pending = fixture.run();
		await waitFor(() => fixture.has("sites", "start"), "sponsored sites");
		process.kill(fixture.pid("sponsor"), "SIGTERM");
		expect((await bounded(pending)).error).toBeInstanceOf(Error);
		await waitFor(() => !alive(fixture.pid("sites")), "sites after sponsor exit");
		await waitFor(() => !alive(fixture.pid("network")), "network after sponsor exit");
	});

	test("cleans up sponsor descendants on cancellation", async () => {
		const fixture = new Fixture({ sponsorMode: "tree" });
		fixture.markReady();
		const pending = fixture.run();
		await waitFor(
			() => fixture.has("sites", "start") && fixture.has("grandchild", "start"),
			"sponsor tree",
		);
		const reason = new Error("Cancel sponsored development");
		fixture.controller.abort(reason);
		expect((await bounded(pending)).error).toBe(reason);
		await waitFor(() => !alive(fixture.pid("grandchild")), "sponsor descendant shutdown");
		await waitFor(() => !alive(fixture.pid("sponsor")), "sponsor shutdown");
	});

	test("starts sites only after the retained wallet program becomes executable", async () => {
		const fixture = new Fixture();
		const pending = fixture.run();
		await waitFor(
			() => fixture.events().some((event) => event.method === "getAccountInfo"),
			"wallet readiness check",
		);
		expect(fixture.has("sites", "start")).toBe(false);
		await Bun.sleep(300);
		expect(fixture.has("sites", "start")).toBe(false);
		expect(
			fixture.events().find((event) => event.role === "network" && event.event === "start")?.noDna,
		).toBe("1");
		fixture.markReady();
		await waitFor(() => fixture.has("sites", "start"), "sites after wallet readiness");
		const walletChecks = fixture
			.events()
			.filter(
				(event) =>
					event.method === "getAccountInfo" &&
					event.params?.[0] === fixture.wallet.publicKey.toBase58(),
			);
		expect(walletChecks[0]?.executable).toBe(false);
		expect(walletChecks.at(-1)?.executable).toBe(true);
		expect(walletChecks.at(-1)?.params).toEqual([
			fixture.wallet.publicKey.toBase58(),
			{ encoding: "base64", commitment: "finalized" },
		]);
		expect(fixture.events().find((event) => event.role === "sites")?.walletReady).toBe(true);
		fixture.controller.abort(new Error("Stop ready development"));
		expect((await bounded(pending)).error).toBeInstanceOf(Error);
		await waitFor(() => !alive(fixture.pid("network")), "owned network shutdown");
		await waitFor(() => !alive(fixture.pid("sites")), "site shutdown");
	});

	test("reuses a matching existing ledger, program and USDC mint without stopping its network", async () => {
		const fixture = new Fixture({ sitesCode: 0 });
		fixture.markReady();
		const networkPid = await fixture.startExistingNetwork();
		const pending = fixture.run({
			localnetCommand: [process.execPath, "-e", "throw new Error('must reuse existing network')"],
		});
		expect(await bounded(pending)).toEqual({ code: 0 });
		const mintCheck = fixture
			.events()
			.findIndex(
				(event) => event.method === "getAccountInfo" && event.params?.[0] === LOCALNET_USDC_MINT,
			);
		const siteStart = fixture
			.events()
			.findIndex((event) => event.role === "sites" && event.event === "start");
		expect(mintCheck).toBeGreaterThan(-1);
		expect(fixture.events()[mintCheck]?.params).toEqual([
			LOCALNET_USDC_MINT,
			{ encoding: "base64", commitment: "finalized" },
		]);
		expect(siteStart).toBeGreaterThan(mintCheck);
		expect(
			fixture.events().filter((event) => event.role === "network" && event.event === "start"),
		).toHaveLength(1);
		expect(fixture.has("network", "SIGTERM")).toBe(false);
		expect(alive(networkPid)).toBe(true);
		const response = await fetch(fixture.rpcUrl, {
			method: "POST",
			body: JSON.stringify({ id: 2, method: "getHealth" }),
		});
		expect((await response.json()).result).toBe("ok");
	});

	for (const usdc of ["missing", "wrong-owner", "wrong-decimals", "wrong-authority"] as const) {
		for (const reuse of [false, true]) {
			test(`refuses ${usdc} USDC before sponsorship and sites on ${reuse ? "reused" : "started"} Localnet`, async () => {
				const fixture = new Fixture({ usdc });
				fixture.markReady();
				const networkPid = reuse ? await fixture.startExistingNetwork() : undefined;
				const outcome = await bounded(fixture.run({ readyTimeoutMs: 100 }));
				expect(outcome.error).toBeInstanceOf(Error);
				expect((outcome.error as Error).message).toContain(
					usdc === "missing" ? "wallet program did not become ready" : "USDC",
				);
				expect(fixture.has("sites", "start")).toBe(false);
				expect(fixture.has("sponsor", "start")).toBe(false);
				expect(fixture.events().some((event) => event.method === "surfnet_setAccount")).toBe(false);
				if (networkPid) {
					expect(fixture.has("network", "SIGTERM")).toBe(false);
					expect(alive(networkPid)).toBe(true);
				} else {
					await waitFor(() => !alive(fixture.pid("network")), "network after invalid USDC");
				}
			});
		}
	}

	test("polls a missing USDC mint until launcher provisioning completes", async () => {
		const fixture = new Fixture({ usdc: "delayed", sitesCode: 0 });
		fixture.markReady();
		const pending = fixture.run();
		await waitFor(
			() =>
				fixture
					.events()
					.some(
						(event) =>
							event.method === "getAccountInfo" && event.params?.[0] === LOCALNET_USDC_MINT,
					),
			"missing USDC check",
		);
		expect(fixture.has("sites", "start")).toBe(false);
		expect(fixture.has("sponsor", "start")).toBe(false);
		writeFileSync(join(fixture.directory, "usdc-ready"), "ready");
		expect(await bounded(pending)).toEqual({ code: 0 });
		expect(fixture.has("sites", "start")).toBe(true);
		expect(fixture.events().some((event) => event.method === "surfnet_setAccount")).toBe(false);
	});

	test("refuses a different genesis before sites and preserves the existing network", async () => {
		const fixture = new Fixture({ genesis: "another-network-genesis" });
		fixture.markReady();
		const networkPid = await fixture.startExistingNetwork();
		const outcome = await bounded(fixture.run());
		expect(outcome.error).toBeInstanceOf(Error);
		expect((outcome.error as Error).message).toContain("genesis");
		expect(fixture.has("sites", "start")).toBe(false);
		expect(fixture.events().some((event) => event.method === "getAccountInfo")).toBe(false);
		expect(fixture.has("network", "SIGTERM")).toBe(false);
		expect(alive(networkPid)).toBe(true);
	});

	test("does not start sites for an executable program whose binary differs from the current build", async () => {
		const fixture = new Fixture({ wrongBinary: true });
		fixture.markReady();
		const networkPid = await fixture.startExistingNetwork();
		const outcome = await bounded(fixture.run({ readyTimeoutMs: 100 }));
		expect(outcome.error).toBeInstanceOf(Error);
		expect((outcome.error as Error).message).toContain("wallet program did not become ready");
		expect(
			fixture.events().some((event) => event.params?.[0] === fixture.programDataAddress.toBase58()),
		).toBe(true);
		expect(fixture.has("sites", "start")).toBe(false);
		expect(fixture.has("network", "SIGTERM")).toBe(false);
		expect(alive(networkPid)).toBe(true);
	});

	test("stops its owned network when sites fail and returns the site exit code", async () => {
		const fixture = new Fixture({ sitesCode: 23 });
		fixture.markReady();
		expect(await bounded(fixture.run())).toEqual({ code: 23 });
		expect(fixture.has("sites", "start")).toBe(true);
		expect(fixture.has("network", "SIGTERM")).toBe(true);
		await waitFor(() => !alive(fixture.pid("network")), "owned network after site failure");
		await waitFor(() => !alive(fixture.pid("sites")), "failed sites");
	});

	test("stops its owned network on abort while the wallet is still unavailable", async () => {
		const fixture = new Fixture();
		const pending = fixture.run();
		await waitFor(
			() => fixture.events().some((event) => event.method === "getAccountInfo"),
			"unready wallet",
		);
		const reason = new Error("Cancel wallet startup");
		fixture.controller.abort(reason);
		expect((await bounded(pending)).error).toBe(reason);
		expect(fixture.has("sites", "start")).toBe(false);
		expect(fixture.has("network", "SIGTERM")).toBe(true);
		await waitFor(() => !alive(fixture.pid("network")), "aborted startup network");
	});

	test("never starts sites when its localnet launcher fails", async () => {
		const fixture = new Fixture({ networkMode: "fail" });
		const outcome = await bounded(fixture.run());
		expect(outcome.error).toBeInstanceOf(Error);
		expect((outcome.error as Error).message).toContain("Localnet exited (17)");
		expect(fixture.has("sites", "start")).toBe(false);
		await waitFor(() => !alive(fixture.pid("network")), "failed launcher");
	});

	test("never starts sites when its localnet executable cannot be spawned", async () => {
		const fixture = new Fixture();
		const outcome = await bounded(
			fixture.run({ localnetCommand: [join(fixture.directory, "missing-executable")] }),
		);
		expect(outcome.error).toBeInstanceOf(Error);
		expect(fixture.has("sites", "start")).toBe(false);
	});

	test("stops its owned network when the sites executable cannot be spawned", async () => {
		const fixture = new Fixture();
		fixture.markReady();
		const outcome = await bounded(
			fixture.run({ sitesCommand: [join(fixture.directory, "missing-sites-executable")] }),
		);
		expect(outcome.error).toBeInstanceOf(Error);
		expect(fixture.has("sites", "start")).toBe(false);
		expect(fixture.has("network", "SIGTERM")).toBe(true);
		await waitFor(() => !alive(fixture.pid("network")), "network after sites spawn failure");
	});

	test("times out an unavailable wallet before sites and stops its owned network", async () => {
		const fixture = new Fixture();
		const outcome = await bounded(fixture.run({ readyTimeoutMs: 100 }));
		expect(outcome.error).toBeInstanceOf(Error);
		expect((outcome.error as Error).message).toContain("wallet program did not become ready");
		expect(fixture.has("sites", "start")).toBe(false);
		expect(fixture.has("network", "SIGTERM")).toBe(true);
		await waitFor(() => !alive(fixture.pid("network")), "network after wallet readiness timeout");
	});

	test("kills a signal-resistant grandchild after its localnet launcher exits", async () => {
		const fixture = new Fixture({ networkMode: "tree" });
		fixture.markReady();
		const pending = fixture.run();
		await waitFor(() => fixture.has("sites", "start"), "sites with process tree");
		await waitFor(() => fixture.has("grandchild", "start"), "localnet grandchild");
		const grandchildPid = fixture.pid("grandchild");
		expect(alive(grandchildPid)).toBe(true);
		const reason = new Error("Stop development process tree");
		fixture.controller.abort(reason);
		expect((await bounded(pending)).error).toBe(reason);
		expect(fixture.has("network", "SIGTERM")).toBe(true);
		await waitFor(() => !alive(grandchildPid), "grandchild termination after launcher exit");
		await waitFor(() => !alive(fixture.pid("network")), "tree launcher termination");
		await waitFor(() => !alive(fixture.pid("sites")), "tree sites termination");
	});
});
