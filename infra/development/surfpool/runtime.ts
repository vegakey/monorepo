import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	createGateway,
	DEVNET_GENESIS_HASH,
	RPC_PATH,
	type PublicConfig,
	type SponsorBackend,
	type SponsorNetwork,
} from "./gateway";
import {
	koraSignerFromSeed,
	loadLocalSigner,
	sponsorSubprocessEnvironment,
	startKora,
} from "./kora";
import { SPONSORSHIP_PATH, validProgramAddress } from "./kora-policy";
import { ensureLocalnetUsdc, verifyLocalnetUsdc } from "./usdc";

export const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function trustedSponsorshipSettings(env: Readonly<Record<string, string | undefined>>) {
	const devnetProgramAddress = env.VEGAKEY_SPONSORSHIP_DEVNET_PROGRAM_ADDRESS;
	if (devnetProgramAddress !== undefined && !validProgramAddress(devnetProgramAddress))
		throw new Error("VEGAKEY_SPONSORSHIP_DEVNET_PROGRAM_ADDRESS must be canonical 32-byte base58");
	const apiKey = env.VEGAKEY_SPONSORSHIP_API_KEY?.trim();
	const seed = env.VEGAKEY_SPONSORSHIP_PAYER_SEED;
	if (!apiKey && seed === undefined) return undefined;
	if (!apiKey || seed === undefined)
		throw new Error("Trusted sponsorship requires its persistent API key and payer seed");
	const devnetRpcUrl = env.VEGAKEY_SPONSORSHIP_DEVNET_RPC_URL ?? "https://api.devnet.solana.com";
	const rpc = new URL(devnetRpcUrl);
	if (rpc.protocol !== "https:" || rpc.username || rpc.password || rpc.hash)
		throw new Error("Devnet sponsorship requires an HTTPS RPC URL");
	return { apiKey, signer: koraSignerFromSeed(seed), devnetRpcUrl, devnetProgramAddress };
}

export function trustedSponsorshipProgramAddress(
	network: SponsorNetwork,
	identity: Pick<Identity, "programAddress">,
	settings: { devnetProgramAddress: string | undefined },
) {
	return network === "devnet"
		? (settings.devnetProgramAddress ?? identity.programAddress)
		: identity.programAddress;
}

/** Retry a remote backend independently; unavailable always means no published lane. */
export async function superviseKoraBackend<
	T extends { child: { exited: Promise<number> }; stop: () => Promise<void> },
>(options: {
	start: () => Promise<T>;
	publish: (backend: T | undefined) => void;
	signal: AbortSignal;
	retryMs?: number;
	onFailure?: () => void;
}) {
	const wait = (exited?: Promise<number>) =>
		new Promise<void>((resolve) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const done = () => {
				if (timer) clearTimeout(timer);
				options.signal.removeEventListener("abort", done);
				resolve();
			};
			options.signal.addEventListener("abort", done, { once: true });
			if (options.signal.aborted) {
				done();
				return;
			}
			if (exited) void exited.then(done, done);
			else timer = setTimeout(done, options.retryMs ?? 30_000);
		});
	while (!options.signal.aborted) {
		let backend: T | undefined;
		try {
			backend = await options.start();
			if (!options.signal.aborted) {
				options.publish(backend);
				await wait(backend.child.exited);
			}
		} catch {
			if (!options.signal.aborted) options.onFailure?.();
		} finally {
			options.publish(undefined);
			await backend?.stop();
		}
		if (!options.signal.aborted) await wait();
	}
}

export function base58(bytes: Uint8Array): string {
	let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
	let value = "";
	while (n > 0n) {
		value = ALPHABET[Number(n % 58n)] + value;
		n /= 58n;
	}
	for (const byte of bytes) {
		if (byte !== 0) break;
		value = "1" + value;
	}
	return value;
}

export function artifactIdentity(binary: Uint8Array) {
	const sha256 = createHash("sha256").update(binary).digest("hex");
	const programAddress = base58(
		createHash("sha256").update("vegakey-development-program-v1\0").update(binary).digest(),
	);
	return { sha256, programAddress };
}

// Solana's loader stores ProgramData at the PDA seeded by the program address.
// Keep this runtime dependency-free, including in the container image.
function addressBytes(address: string): Buffer {
	let n = 0n;
	for (const char of address) {
		const digit = ALPHABET.indexOf(char);
		if (digit < 0) throw new Error("Invalid address");
		n = n * 58n + BigInt(digit);
	}
	const hex = n.toString(16).padStart(64, "0");
	if (hex.length !== 64) throw new Error("Invalid address");
	return Buffer.from(hex, "hex");
}

const FIELD = (1n << 255n) - 19n;
function modPow(base: bigint, exponent: bigint): bigint {
	let result = 1n;
	base = ((base % FIELD) + FIELD) % FIELD;
	while (exponent > 0n) {
		if (exponent & 1n) result = (result * base) % FIELD;
		base = (base * base) % FIELD;
		exponent >>= 1n;
	}
	return result;
}
const EDWARDS_D = (FIELD - ((121665n * modPow(121666n, FIELD - 2n)) % FIELD)) % FIELD;
export function programDataAddress(programAddress: string): string {
	const seed = addressBytes(programAddress);
	for (let bump = 255; bump >= 0; bump--) {
		const bytes = createHash("sha256")
			.update(seed)
			.update(new Uint8Array([bump]))
			.update(addressBytes(LOADER))
			.update("ProgramDerivedAddress")
			.digest();
		let y = 0n;
		for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]!);
		y &= (1n << 255n) - 1n;
		const y2 = (y * y) % FIELD;
		const numerator = (y2 + FIELD - 1n) % FIELD;
		const denominator = (EDWARDS_D * y2 + 1n) % FIELD;
		// x² = (y² - 1) / (d*y² + 1). Off-curve hashes are valid PDAs.
		if (denominator === 0n || modPow(numerator * denominator, (FIELD - 1n) / 2n) === FIELD - 1n)
			return base58(bytes);
	}
	throw new Error("Unable to derive ProgramData address");
}

type Artifact = ReturnType<typeof artifactIdentity>;
export type Identity = Artifact & {
	version: 1;
	genesisHash: string;
	initialized: boolean;
};

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const IDENTITY_FIELDS = ["version", "sha256", "programAddress", "genesisHash", "initialized"];
function validAddress(value: unknown): value is string {
	if (typeof value !== "string" || !ADDRESS.test(value)) return false;
	try {
		return base58(addressBytes(value)) === value;
	} catch {
		return false;
	}
}

function assertIdentity(value: unknown): asserts value is Identity {
	const identity = value as Identity | null;
	if (
		!identity ||
		typeof identity !== "object" ||
		Object.keys(identity).length !== IDENTITY_FIELDS.length ||
		!IDENTITY_FIELDS.every((field) => Object.hasOwn(identity, field)) ||
		identity.version !== 1 ||
		typeof identity.sha256 !== "string" ||
		!SHA256.test(identity.sha256) ||
		!validAddress(identity.programAddress) ||
		!validAddress(identity.genesisHash) ||
		typeof identity.initialized !== "boolean"
	)
		throw new Error(
			"Data volume identity differs from the current artifact contract. Select a fresh data directory explicitly.",
		);
}

async function storedIdentity(directory: string): Promise<Identity> {
	const identity: unknown = JSON.parse(await readFile(join(directory, "identity.json"), "utf8"));
	assertIdentity(identity);
	if (identity.initialized && !(await exists(join(directory, "surfnet.sqlite"))))
		throw new Error("Ledger is missing from an initialized data volume. Refusing to bootstrap.");
	return identity;
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

export async function loadIdentity(
	directory: string,
	binary: Uint8Array,
	expectedGenesisHash?: string,
): Promise<Identity> {
	if (expectedGenesisHash !== undefined && !validAddress(expectedGenesisHash))
		throw new Error("VEGAKEY_SURFPOOL_GENESIS_HASH must be canonical 32-byte base58");
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const expected = artifactIdentity(binary);
	const path = join(directory, "identity.json");
	if (await exists(path)) {
		const identity = await storedIdentity(directory);
		if (expectedGenesisHash !== undefined && identity.genesisHash !== expectedGenesisHash)
			throw new Error("Configured genesis differs from the data volume identity");
		if (identity.sha256 !== expected.sha256 || identity.programAddress !== expected.programAddress)
			throw new Error(
				"Data volume identity differs from this artifact. Select a fresh data directory explicitly.",
			);
		return identity;
	}
	if (await exists(join(directory, "surfnet.sqlite")))
		throw new Error("Ledger has no identity. Reset the whole volume explicitly.");
	const identity: Identity = {
		...expected,
		version: 1,
		genesisHash: expectedGenesisHash ?? base58(randomBytes(32)),
		initialized: false,
	};
	await saveIdentity(directory, identity);
	return identity;
}

async function saveIdentity(directory: string, identity: Identity): Promise<void> {
	const temporary = join(directory, "identity.json.tmp");
	const file = await open(temporary, "w", 0o600);
	try {
		await file.writeFile(`${JSON.stringify(identity)}\n`);
		await file.sync();
	} finally {
		await file.close();
	}
	await rename(temporary, join(directory, "identity.json"));
	const parent = await open(directory, "r");
	try {
		await parent.sync();
	} finally {
		await parent.close();
	}
}

export type Rpc = (method: string, params?: unknown[]) => Promise<unknown>;
export function rpcClient(url: string): Rpc {
	return async (method, params = []) => {
		const response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			signal: AbortSignal.timeout(3_000),
			redirect: "error",
		});
		if (!response.ok) throw new Error(`Internal RPC HTTP ${response.status}`);
		const result = (await response.json()) as { result?: unknown; error?: unknown };
		if (result.error || !("result" in result)) throw new Error(`Internal RPC failed: ${method}`);
		return result.result;
	};
}

type Account = { executable: boolean; owner: string; data: [string, string] };
export async function getAccount(rpc: Rpc, address: string): Promise<Account | null> {
	const result = (await rpc("getAccountInfo", [
		address,
		{ encoding: "base64", commitment: "confirmed" },
	])) as { value: Account | null };
	if (!result || !("value" in result)) throw new Error("Invalid account response");
	return result.value;
}

export async function verifyDeployment(
	rpc: Rpc,
	identity: Pick<Identity, "programAddress" | "genesisHash">,
	binary: Uint8Array,
): Promise<PublicConfig> {
	if ((await rpc("getHealth")) !== "ok" || (await rpc("getGenesisHash")) !== identity.genesisHash)
		throw new Error("Running ledger identity is unavailable or mismatched");
	const bytes = await immutableProgramBytes(rpc, identity.programAddress);
	if (!bytes.equals(binary)) throw new Error("ProgramData differs from the immutable artifact");
	return {
		programAddress: identity.programAddress,
		genesisHash: identity.genesisHash,
		rpcPath: RPC_PATH,
	};
}

async function immutableProgramBytes(
	rpc: Rpc,
	programAddress: string,
	newlyCreated = false,
): Promise<Buffer> {
	const program = await getAccount(rpc, programAddress);
	if (!program?.executable || program.owner !== LOADER || program.data?.[1] !== "base64")
		throw new Error("Program is not executable");
	const state = Buffer.from(program.data[0], "base64");
	if (
		state.length !== 36 ||
		state.readUInt32LE(0) !== 2 ||
		base58(state.subarray(4)) !== programDataAddress(programAddress)
	)
		throw new Error("Invalid program loader state");
	const data = await getAccount(rpc, base58(state.subarray(4)));
	if (!data || data.executable || data.owner !== LOADER || data.data?.[1] !== "base64")
		throw new Error("ProgramData is unavailable");
	const bytes = Buffer.from(data.data[0], "base64");
	const expectedAuthority = newlyCreated
		? bytes[12] === 1 && bytes.subarray(13, 45).equals(Buffer.alloc(32))
		: bytes[12] === 0;
	if (bytes.length < 45 || bytes.readUInt32LE(0) !== 3 || !expectedAuthority)
		throw new Error("ProgramData differs from the immutable artifact");
	return bytes.subarray(45);
}

export async function bootstrapDeployment(
	directory: string,
	rpc: Rpc,
	identity: Identity,
	binary: Uint8Array,
): Promise<Identity> {
	// The disk identity owns bootstrap. Reject stale or modified caller state
	// before checking accounts or issuing any bootstrap mutation.
	assertIdentity(identity);
	if (!isDeepStrictEqual(identity, await storedIdentity(directory)))
		throw new Error("Bootstrap identity differs from the durable pending identity");
	const expected = artifactIdentity(binary);
	if (expected.sha256 !== identity.sha256 || expected.programAddress !== identity.programAddress)
		throw new Error("Bootstrap artifact differs from the pinned identity");
	if ((await rpc("getHealth")) !== "ok" || (await rpc("getGenesisHash")) !== identity.genesisHash)
		throw new Error("Running ledger identity is unavailable or mismatched");
	const existing = await getAccount(rpc, identity.programAddress);
	if (!existing) {
		if (identity.initialized)
			throw new Error("Initialized ledger lost its program. Reset the whole volume explicitly.");
		if (await getAccount(rpc, programDataAddress(identity.programAddress)))
			throw new Error("ProgramData address is already occupied; refusing to overwrite it");
		// Surfpool 1.7.0 writes with the System program as its temporary authority.
		// Never write to an occupied program or ProgramData address, even on retry.
		await rpc("surfnet_writeProgram", [
			identity.programAddress,
			Buffer.from(binary).toString("hex"),
			0,
			null,
		]);
		if (!(await immutableProgramBytes(rpc, identity.programAddress, true)).equals(binary))
			throw new Error("Newly created ProgramData differs from the pinned artifact");
		// Only freeze the exact program created by this invocation. A crash before
		// this step leaves a mutable program that subsequent boots refuse to repair.
		await rpc("surfnet_setProgramAuthority", [identity.programAddress, null]);
	}
	await verifyDeployment(rpc, identity, binary);
	const ready = { ...identity, initialized: true };
	await saveIdentity(directory, ready);
	return ready;
}

export function privateRpcPort(value: string | undefined, publicPort: number): number | undefined {
	if (value === undefined) return undefined;
	const port = Number(value);
	if (!/^[1-9][0-9]*$/.test(value) || port > 65535 || port === publicPort || port === 8899)
		throw new Error("Private RPC requires a distinct valid port");
	return port;
}

export function surfpoolStartArgs(directory: string, identity: Identity): string[] {
	return [
		"surfpool",
		"start",
		"--offline",
		"--slot-time",
		"50",
		"--host",
		"127.0.0.1",
		"--port",
		"8899",
		"--ws-port",
		"8900",
		"--no-deploy",
		"--no-tui",
		"--no-studio",
		"--disable-instruction-profiling",
		"--airdrop-amount",
		"0",
		"--db",
		join(directory, "surfnet.sqlite"),
		"--surfnet-id",
		"vegakey",
		"--genesis-hash",
		identity.genesisHash,
		"--log-path",
		join(directory, "logs"),
	];
}

export async function main() {
	const trustedSettings = trustedSponsorshipSettings(process.env);
	const port = Number(process.env.PORT ?? "8080");
	if (!Number.isInteger(port) || port < 1 || port > 65535)
		throw new Error("PORT must be an integer from 1 through 65535");
	const privatePort = privateRpcPort(process.env.VEGAKEY_SURFPOOL_PRIVATE_RPC_PORT, port);
	const directory = resolve(process.env.VEGAKEY_SURFPOOL_DATA_DIR ?? "/data");
	const binary = new Uint8Array(
		await readFile(process.env.VEGAKEY_SURFPOOL_PROGRAM ?? "/opt/vegakey/program.so"),
	);
	if (
		binary.length < 4 ||
		!Buffer.from(binary.subarray(0, 4)).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
	)
		throw new Error("Expected an SBF ELF artifact");
	let identity = await loadIdentity(directory, binary, process.env.VEGAKEY_SURFPOOL_GENESIS_HASH);
	const mintAuthority = (await loadLocalSigner(directory, "usdc-mint-authority.json")).address;
	const version = Bun.spawnSync(["surfpool", "--version"], {
		env: sponsorSubprocessEnvironment(process.env),
	});
	if (version.exitCode !== 0 || version.stdout.toString().trim() !== "surfpool 1.7.0")
		throw new Error("Surfpool 1.7.0 is required");
	const child = Bun.spawn(surfpoolStartArgs(directory, identity), {
		cwd: directory,
		env: {
			...sponsorSubprocessEnvironment(process.env),
			NO_DNA: "1",
			SURFPOOL_NETWORK_HOST: "127.0.0.1",
			SURFPOOL_PUBLIC_HOST: "127.0.0.1",
		},
		stdin: "ignore",
		stdout: "inherit",
		stderr: "inherit",
	});
	const rpc = rpcClient("http://127.0.0.1:8899");
	const shutdown = new AbortController();
	let stopping = false;
	let bootstrapped = false;
	let kora: Awaited<ReturnType<typeof startKora>> | undefined;
	const trustedKora: Partial<Record<SponsorNetwork, SponsorBackend>> = {};
	const trustedProcesses: Awaited<ReturnType<typeof startKora>>[] = [];
	let devnetStartup: Promise<void> | undefined;
	// Only the gateway port receives a public domain. This listener is for trusted
	// Railway services that need full RPC, including global policy scans.
	const privateServer = privatePort
		? Bun.serve({
				hostname: "::",
				port: privatePort,
				maxRequestBodySize: 128 * 1024,
				idleTimeout: 15,
				fetch: async (request) => {
					if (!bootstrapped || stopping || child.exitCode !== null)
						return new Response("Surfpool is not ready", { status: 503 });
					if (request.method !== "POST" || new URL(request.url).pathname !== "/")
						return new Response("Not found", { status: 404 });
					return fetch(new Request("http://127.0.0.1:8899", request), {
						signal: AbortSignal.timeout(30_000),
					});
				},
			})
		: undefined;
	const server = Bun.serve({
		hostname: process.env.HOST ?? "::",
		port,
		maxRequestBodySize: 128 * 1024,
		idleTimeout: 15,
		fetch: createGateway({
			rpcUrl: "http://127.0.0.1:8899",
			sponsorshipApiKey: trustedSettings?.apiKey,
			trustedKora,
			get kora() {
				return kora;
			},
			ready: async () => {
				if (
					stopping ||
					!bootstrapped ||
					child.exitCode !== null ||
					(kora && kora.child.exitCode !== null) ||
					(trustedSettings &&
						kora &&
						(!trustedKora.localnet ||
							trustedProcesses.some((backend) => backend.child.exitCode !== null)))
				)
					throw new Error("Surfpool is not ready");
				const config = await verifyDeployment(rpc, identity, binary);
				await verifyLocalnetUsdc(rpc, { genesisHash: identity.genesisHash, mintAuthority });
				return { ...config, ...(kora ? { sponsorshipPath: SPONSORSHIP_PATH } : {}) };
			},
		}),
	});
	async function stop(code: number) {
		if (stopping) return;
		stopping = true;
		shutdown.abort();
		await privateServer?.stop(true);
		await server.stop(true);
		if (child.exitCode === null) child.kill("SIGTERM");
		if (kora && kora.child.exitCode === null) kora.child.kill("SIGTERM");
		for (const backend of trustedProcesses)
			if (backend.child.exitCode === null) backend.child.kill("SIGTERM");
		const timer = setTimeout(() => {
			if (child.exitCode === null) child.kill("SIGKILL");
			if (kora && kora.child.exitCode === null) kora.child.kill("SIGKILL");
			for (const backend of trustedProcesses)
				if (backend.child.exitCode === null) backend.child.kill("SIGKILL");
		}, 5_000);
		await Promise.all([
			child.exited,
			kora?.stop(),
			...trustedProcesses.map((backend) => backend.stop()),
			devnetStartup,
		]);
		clearTimeout(timer);
		process.exitCode = code;
	}
	process.once("SIGTERM", () => {
		void stop(0);
	});
	process.once("SIGINT", () => {
		void stop(0);
	});
	try {
		const deadline = Date.now() + 60_000;
		while (true) {
			if (stopping || child.exitCode !== null) throw new Error("Surfpool stopped during startup");
			try {
				if ((await rpc("getHealth")) === "ok") break;
			} catch {
				/* Startup only. */
			}
			if (Date.now() >= deadline) throw new Error("Surfpool startup timed out");
			await Bun.sleep(200);
		}
		identity = await bootstrapDeployment(directory, rpc, identity, binary);
		await ensureLocalnetUsdc(rpc, { genesisHash: identity.genesisHash, mintAuthority });
		if (process.env.VEGAKEY_SPONSORSHIP_ENABLED === "true") {
			kora = await startKora({
				directory,
				programAddress: identity.programAddress,
				rpcUrl: "http://127.0.0.1:8899",
				rpc,
				network: "localnet",
				genesisHash: identity.genesisHash,
				name: "public-localnet",
				signal: shutdown.signal,
			});
			if (trustedSettings) {
				const startTrusted = async (network: SponsorNetwork) => {
					const rpcUrl =
						network === "localnet" ? "http://127.0.0.1:8899" : trustedSettings.devnetRpcUrl;
					const backend = await startKora({
						directory,
						programAddress: trustedSponsorshipProgramAddress(network, identity, trustedSettings),
						rpcUrl,
						rpc: network === "localnet" ? rpc : rpcClient(rpcUrl),
						network,
						genesisHash: network === "localnet" ? identity.genesisHash : DEVNET_GENESIS_HASH,
						signer: trustedSettings.signer,
						name: network === "localnet" ? "trusted-localnet" : "trusted-devnet",
						port: network === "localnet" ? 18892 : 18893,
						signal: shutdown.signal,
					});
					return backend;
				};
				const local = await startTrusted("localnet");
				trustedProcesses.push(local);
				trustedKora.localnet = local;
				void local.child.exited.then(() => {
					delete trustedKora.localnet;
				});
				// A remote Devnet outage must not prevent public or trusted Localnet startup.
				devnetStartup = superviseKoraBackend({
					start: () => startTrusted("devnet"),
					signal: shutdown.signal,
					publish: (backend) => {
						if (backend) trustedKora.devnet = backend;
						else delete trustedKora.devnet;
					},
					onFailure: () =>
						console.error(
							"Devnet sponsorship is unavailable; retrying while Localnet remains ready",
						),
				});
			}
			if (stopping) {
				await stop(0);
				return;
			}
		}
		bootstrapped = true;
		console.log(
			`Localnet ready: program=${identity.programAddress} genesis=${identity.genesisHash}`,
		);
		const code = await Promise.race([
			child.exited,
			...(kora ? [kora.child.exited] : []),
			...trustedProcesses.map((backend) => backend.child.exited),
		]);
		if (!stopping) {
			console.error(`Surfpool or Kora exited unexpectedly (${code})`);
			await stop(1);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : "Runtime failed");
		await stop(stopping ? 0 : 1);
	}
}

if (import.meta.main) await main();
