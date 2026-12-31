import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { encode58, koraConfig, KORA_IMAGE, KORA_VERSION, type SponsorPolicy } from "./kora-policy";
import { DEVNET_GENESIS_HASH, type SponsorNetwork } from "./gateway";

type Rpc = (method: string, params?: unknown[]) => Promise<unknown>;
export type KoraSigner = { secret: string; address: string };

/** Gateway credentials and the managed seed belong to the owning runtime only. */
export function sponsorSubprocessEnvironment(env: Readonly<Record<string, string | undefined>>) {
	const child = { ...env };
	for (const name of [
		"VEGAKEY_SPONSORSHIP_API_KEY",
		"VEGAKEY_SPONSORSHIP_PAYER_SEED",
		"VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY",
		"VEGAKEY_ACCOUNT_WALLET_PAYER_SEED",
		"VEGAKEY_KORA_SIGNER",
		"KORA_API_KEY",
	])
		delete child[name];
	return child;
}

/** Use the retained deployment payer identity without copying its seed into public state. */
export function koraSignerFromSeed(seed: string): KoraSigner {
	if (!/^[a-f0-9]{64}$/.test(seed)) throw new Error("Invalid sponsorship payer seed");
	const bytes = Buffer.from(seed, "hex");
	const privateKey = createPrivateKey({
		key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), bytes]),
		format: "der",
		type: "pkcs8",
	});
	const publicBytes = createPublicKey(privateKey)
		.export({ format: "der", type: "spki" })
		.subarray(-32);
	return { secret: encode58(Buffer.concat([bytes, publicBytes])), address: encode58(publicBytes) };
}
export const SPONSOR_TARGET_LAMPORTS = 1_000_000_000_000;
export const SPONSOR_REFILL_LAMPORTS = 100_000_000_000;

// Startup only. Signing requests never replenish this persistent test payer.
export async function fundKoraSigner(rpc: Rpc, address: string, signal?: AbortSignal) {
	const balance = async () => {
		signal?.throwIfAborted();
		const result = (await rpc("getBalance", [address, { commitment: "confirmed" }])) as {
			value: number;
		};
		if (!Number.isSafeInteger(result.value) || result.value < 0)
			throw new Error("Invalid Surfpool sponsor balance");
		return result.value;
	};
	const current = await balance();
	if (current >= SPONSOR_REFILL_LAMPORTS) return;
	// Private Surfpool RPC only, without the public gateway's 10 SOL limit.
	await rpc("requestAirdrop", [address, SPONSOR_TARGET_LAMPORTS - current]);
	const deadline = Date.now() + 10_000;
	while ((await balance()) < SPONSOR_TARGET_LAMPORTS) {
		if (Date.now() >= deadline) throw new Error("Surfpool sponsor airdrop timed out");
		await Bun.sleep(100);
	}
}

export async function loadLocalSigner(
	directory: string,
	filename: "kora-signer.json" | "usdc-mint-authority.json",
) {
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const path = join(directory, filename);
	let secret: Buffer;
	try {
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
		try {
			const value: unknown = JSON.parse(await file.readFile("utf8"));
			if (
				!Array.isArray(value) ||
				value.length !== 64 ||
				!value.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
			)
				throw new Error(`Invalid persisted local signer: ${filename}`);
			secret = Buffer.from(value);
		} finally {
			await file.close();
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		const { privateKey } = generateKeyPairSync("ed25519");
		const jwk = privateKey.export({ format: "jwk" });
		secret = Buffer.concat([Buffer.from(jwk.d!, "base64url"), Buffer.from(jwk.x!, "base64url")]);
		await writeFile(path, `${JSON.stringify([...secret])}\n`, { mode: 0o600, flag: "wx" });
	}
	const key = createPrivateKey({
		key: Buffer.concat([
			Buffer.from("302e020100300506032b657004220420", "hex"),
			secret.subarray(0, 32),
		]),
		format: "der",
		type: "pkcs8",
	});
	const publicBytes = createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32);
	if (!secret.subarray(32).equals(publicBytes))
		throw new Error(`Persisted local signer public key differs: ${filename}`);
	await chmod(path, 0o600);
	return { secret: encode58(secret), address: encode58(publicBytes) };
}

export async function loadKoraSigner(directory: string) {
	return loadLocalSigner(directory, "kora-signer.json");
}

/** The selected ledger must be pinned before any Localnet-only funding operation. */
export async function prepareKoraLedger(options: {
	network: SponsorNetwork;
	genesisHash?: string;
	rpc: Rpc;
	signerAddress: string;
	signal?: AbortSignal;
}) {
	options.signal?.throwIfAborted();
	if (options.network !== "localnet" && options.network !== "devnet")
		throw new Error("Invalid Kora network");
	const actual = await options.rpc("getGenesisHash");
	const genesisHash =
		options.genesisHash ?? (options.network === "devnet" ? DEVNET_GENESIS_HASH : actual);
	if (typeof genesisHash !== "string" || actual !== genesisHash)
		throw new Error("Kora RPC genesis does not match selected deployment");
	if (options.network === "devnet") {
		if (genesisHash !== DEVNET_GENESIS_HASH) throw new Error("Kora requires the Devnet deployment");
	} else {
		if (
			[
				DEVNET_GENESIS_HASH,
				"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
				"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
			].includes(genesisHash)
		)
			throw new Error("Local Kora requires an offline deployment");
		const version = (await options.rpc("getVersion")) as { "surfnet-version"?: string };
		if (version?.["surfnet-version"] !== "1.7.0")
			throw new Error("Local Kora requires Surfpool 1.7.0");
		await fundKoraSigner(options.rpc, options.signerAddress, options.signal);
	}
	return genesisHash;
}

export async function startKora(options: {
	directory: string;
	programAddress: string;
	rpcUrl: string;
	rpc: Rpc;
	port?: number;
	docker?: boolean;
	signal?: AbortSignal;
	/** Omitted only by the standalone Localnet launcher. */
	network?: SponsorNetwork;
	genesisHash?: string;
	signer?: KoraSigner;
	/** Isolates generated configuration when multiple backends share a retained volume. */
	name?: "public-localnet" | "trusted-localnet" | "trusted-devnet";
}) {
	options.signal?.throwIfAborted();
	const network = options.network ?? "localnet";
	if (network !== "localnet" && network !== "devnet") throw new Error("Invalid Kora network");
	const docker = options.docker ?? !Bun.which("kora");
	if (!docker) {
		const version = Bun.spawnSync(["kora", "--version"], {
			env: sponsorSubprocessEnvironment(process.env),
		});
		if (version.exitCode || version.stdout.toString().trim() !== `kora-cli ${KORA_VERSION}`)
			throw new Error(
				`Kora ${KORA_VERSION} with Solana v1 support is required; legacy and v0 fallback is disabled`,
			);
	}
	const directory = resolve(options.directory);
	const signer = options.signer ?? (await loadKoraSigner(directory));
	const rent: SponsorPolicy["rent"] = {
		64: Number(await options.rpc("getMinimumBalanceForRentExemption", [64])),
		128: Number(await options.rpc("getMinimumBalanceForRentExemption", [128])),
		416: Number(await options.rpc("getMinimumBalanceForRentExemption", [416])),
		466: Number(await options.rpc("getMinimumBalanceForRentExemption", [466])),
		1440: Number(await options.rpc("getMinimumBalanceForRentExemption", [1440])),
		1536: Number(await options.rpc("getMinimumBalanceForRentExemption", [1536])),
		8208: Number(await options.rpc("getMinimumBalanceForRentExemption", [8208])),
		20928: Number(await options.rpc("getMinimumBalanceForRentExemption", [20928])),
	};
	if (
		Object.values(rent).some((value) => !Number.isSafeInteger(value) || value <= 0) ||
		rent[8208] + rent[20928] + 16_400 > 210_000_000 ||
		rent[20928] + rent[64] + rent[1536] + 16_400 > 210_000_000 ||
		rent[466] + rent[64] + rent[1536] + 16_400 > 210_000_000 ||
		rent[416] + rent[64] + rent[1536] + 16_400 > 210_000_000
	)
		throw new Error("Ledger rent exceeds development sponsor budget");
	const rpcEndpoint = new URL(options.rpcUrl);
	if (
		rpcEndpoint.username ||
		rpcEndpoint.password ||
		rpcEndpoint.hash ||
		(network === "devnet"
			? rpcEndpoint.protocol !== "https:"
			: rpcEndpoint.protocol !== "http:" ||
				!["127.0.0.1", "localhost"].includes(rpcEndpoint.hostname))
	)
		throw new Error("Invalid selected Kora RPC URL");
	const genesisHash = await prepareKoraLedger({
		...options,
		network,
		signerAddress: signer.address,
	});
	const configName = options.name ? `kora-${options.name}.toml` : "kora.toml";
	const signersName = options.name ? `kora-${options.name}-signers.toml` : "kora-signers.toml";
	const config = join(directory, configName);
	const signers = join(directory, signersName);
	await writeFile(config, koraConfig(options.programAddress), {
		mode: 0o600,
	});
	await writeFile(
		signers,
		'[signer_pool]\nstrategy = "round_robin"\n[[signers]]\nname = "surfpool"\ntype = "memory"\nprivate_key_env = "VEGAKEY_KORA_SIGNER"\nweight = 1\n',
		{ mode: 0o600 },
	);
	const apiKey = randomBytes(32).toString("hex");
	const port = options.port ?? 18891;
	const containerName = `vegakey-sponsorship-${randomBytes(8).toString("hex")}`;
	const args = [
		"--rpc-url",
		options.rpcUrl,
		"--config",
		config,
		"rpc",
		"start",
		"--port",
		String(port),
		"--signers-config",
		signers,
	];
	let command: string[];
	if (docker) {
		const linux = process.platform === "linux";
		const rpc = new URL(options.rpcUrl);
		if (network === "localnet") {
			if (!["127.0.0.1", "localhost"].includes(rpc.hostname))
				throw new Error("Local Kora Docker launcher requires loopback Surfpool");
			if (!linux) rpc.hostname = "host.docker.internal";
		} else if (rpc.protocol !== "https:" || rpc.username || rpc.password || rpc.hash)
			throw new Error("Devnet Kora requires an HTTPS RPC URL");
		command = [
			"docker",
			"run",
			"--rm",
			"--init",
			"--name",
			containerName,
			...(linux ? ["--network", "host"] : ["-p", `127.0.0.1:${port}:8080`]),
			"--mount",
			`type=bind,source=${directory},target=/kora,readonly`,
			"--env",
			"VEGAKEY_KORA_SIGNER",
			"--env",
			"KORA_API_KEY",
			KORA_IMAGE,
			"kora",
			"--rpc-url",
			rpc.toString(),
			"--config",
			`/kora/${configName}`,
			"rpc",
			"start",
			"--port",
			linux ? String(port) : "8080",
			"--signers-config",
			`/kora/${signersName}`,
		];
	} else {
		command = ["kora", ...args];
	}
	options.signal?.throwIfAborted();
	const child = Bun.spawn(command, {
		env: {
			...sponsorSubprocessEnvironment(process.env),
			VEGAKEY_KORA_SIGNER: signer.secret,
			KORA_API_KEY: apiKey,
		},
		stdin: "ignore",
		stdout: "inherit",
		stderr: "inherit",
	});
	let stopped: Promise<void> | undefined;
	const stop = () =>
		(stopped ??= (async () => {
			if (child.exitCode === null) child.kill("SIGTERM");
			const timer = setTimeout(() => {
				if (child.exitCode === null) child.kill("SIGKILL");
			}, 5000);
			try {
				await child.exited;
			} finally {
				clearTimeout(timer);
			}
			if (docker) {
				// Killing the attached Docker CLI alone need not kill its container.
				const cleanup = Bun.spawn(["docker", "rm", "-f", containerName], {
					env: sponsorSubprocessEnvironment(process.env),
					stdout: "ignore",
					stderr: "ignore",
				});
				const deadline = setTimeout(() => {
					if (cleanup.exitCode === null) cleanup.kill("SIGKILL");
				}, 5000);
				try {
					await cleanup.exited;
				} finally {
					clearTimeout(deadline);
				}
			}
		})());
	const abort = () => {
		void stop();
	};
	options.signal?.addEventListener("abort", abort, { once: true });
	void child.exited.then(() => options.signal?.removeEventListener("abort", abort));
	const url = `http://127.0.0.1:${port}`;
	const call = async (method: string) => {
		const response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json", "x-api-key": apiKey },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
			signal: AbortSignal.timeout(2000),
		});
		if (!response.ok) throw new Error("Kora is unavailable");
		const value = (await response.json()) as {
			result?: { signer_address?: string };
			error?: unknown;
		};
		if (value.error || !value.result) throw new Error("Kora signer is unavailable");
		return value.result;
	};
	try {
		const deadline = Date.now() + 60_000;
		while (true) {
			options.signal?.throwIfAborted();
			if (child.exitCode !== null)
				throw new Error(`Kora exited during startup (${child.exitCode})`);
			try {
				if ((await call("getPayerSigner")).signer_address === signer.address) break;
			} catch {
				/* Startup only. */
			}
			if (Date.now() >= deadline) throw new Error("Kora startup timed out");
			await Bun.sleep(200);
		}
	} catch (error) {
		await stop();
		throw error;
	}
	return {
		child,
		stop,
		url,
		apiKey,
		rpcUrl: options.rpcUrl,
		genesisHash,
		policy: {
			programAddress: options.programAddress,
			signerAddress: signer.address,
			rent,
		} satisfies SponsorPolicy,
	};
}
