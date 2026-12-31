import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { verifyLocalnetUsdc } from "../infra/development/surfpool/usdc";

function start(command: readonly string[], root: string, environment: NodeJS.ProcessEnv = {}) {
	const child = spawn(command[0]!, command.slice(1), {
		cwd: root,
		detached: true,
		stdio: ["ignore", "inherit", "inherit"],
		env: { ...process.env, ...environment },
	});
	const exited = new Promise<number>((done, reject) => {
		child.once("error", reject);
		child.once("exit", (code) => done(code ?? 1));
	});
	function kill(signal: NodeJS.Signals) {
		if (!child.pid) return;
		try {
			process.kill(-child.pid, signal);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		}
	}
	return {
		exited,
		async stop() {
			kill("SIGTERM");
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				await Promise.race([
					exited.catch(() => {}),
					new Promise<void>((done) => {
						timer = setTimeout(done, 7_000);
					}),
				]);
				// Also clean up descendants if their launcher exited first.
				kill("SIGKILL");
				await exited.catch(() => {});
			} finally {
				clearTimeout(timer);
			}
		},
	};
}

async function rpc(
	url: string,
	method: string,
	signal: AbortSignal,
	params: unknown[] = [],
	headers: Record<string, string> = {},
) {
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
	});
	const value = await response.json();
	if (!response.ok || value.error) throw new Error(`Localnet ${method} failed.`);
	return value.result;
}

async function reachable(url: string, signal: AbortSignal) {
	try {
		return (await rpc(url, "getHealth", signal)) === "ok";
	} catch (error) {
		signal.throwIfAborted();
		const cause = error as { code?: string; cause?: { code?: string } };
		if ((cause.code ?? cause.cause?.code) === "ECONNREFUSED") return false;
		throw error;
	}
}

async function ready(root: string, url: string, signal: AbortSignal) {
	if (!(await reachable(url, signal))) return false;
	const project = resolve(root, "programs/vega");
	const identity = JSON.parse(await readFile(resolve(project, ".surfpool/identity.json"), "utf8"));
	if (identity.version !== 1 || (await rpc(url, "getGenesisHash", signal)) !== identity.genesisHash)
		throw new Error("Localnet genesis differs from the retained ledger. Refusing to start sites.");
	const key = JSON.parse(
		await readFile(resolve(project, "target/deploy/vegakey_passkey_wallet-keypair.json"), "utf8"),
	);
	const address = Keypair.fromSecretKey(Uint8Array.from(key)).publicKey.toBase58();
	const account = await rpc(url, "getAccountInfo", signal, [
		address,
		{ encoding: "base64", commitment: "finalized" },
	]);
	if (account?.value?.executable !== true) return false;
	const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
	if (account.value.owner !== loader.toBase58()) return false;
	const header = Buffer.from(account.value.data[0], "base64");
	if (header.length !== 36 || header.readUInt32LE(0) !== 2) return false;
	const [dataAddress] = PublicKey.findProgramAddressSync(
		[new PublicKey(address).toBytes()],
		loader,
	);
	if (!header.subarray(4).equals(Buffer.from(dataAddress.toBytes()))) return false;
	const dataAccount = await rpc(url, "getAccountInfo", signal, [
		dataAddress.toBase58(),
		{ encoding: "base64", commitment: "finalized" },
	]);
	if (dataAccount?.value?.owner !== loader.toBase58()) return false;
	const data = Buffer.from(dataAccount.value.data[0], "base64");
	const binary = await readFile(resolve(project, "target/deploy/vegakey_passkey_wallet.so"));
	if (
		!(
			data.length >= 45 + binary.length &&
			data.readUInt32LE(0) === 3 &&
			data.subarray(45, 45 + binary.length).equals(binary) &&
			data.subarray(45 + binary.length).every((byte) => byte === 0)
		)
	)
		return false;
	const payer = Keypair.fromSecretKey(
		Uint8Array.from(JSON.parse(await readFile(resolve(project, ".surfpool/payer.json"), "utf8"))),
	);
	try {
		await verifyLocalnetUsdc((method, params) => rpc(url, method, signal, params), {
			genesisHash: identity.genesisHash,
			mintAuthority: payer.publicKey.toBase58(),
		});
	} catch (error) {
		// The launcher may still be provisioning a missing mint. An occupied,
		// incompatible address or a failed RPC must fail closed.
		if (error instanceof Error && error.message === "USDC mint is missing") return false;
		throw error;
	}
	return { programAddress: address, genesisHash: identity.genesisHash as string };
}

async function sponsorReady(
	origin: string,
	binding: { programAddress: string; genesisHash: string },
	signal: AbortSignal,
) {
	let response: Response;
	try {
		response = await fetch(`${origin}/config`, {
			signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
		});
	} catch (error) {
		signal.throwIfAborted();
		const cause = error as { code?: string; cause?: { code?: string } };
		if ((cause.code ?? cause.cause?.code) === "ECONNREFUSED") return false;
		throw error;
	}
	if (!response.ok) throw new Error("Sponsorship gateway configuration is unavailable.");
	const config = await response.json();
	if (
		config?.programAddress !== binding.programAddress ||
		config?.genesisHash !== binding.genesisHash ||
		config?.sponsorshipPath !== "/__vegakey/localnet/sponsorship"
	)
		throw new Error("Sponsorship gateway differs from the retained Localnet deployment.");
	const signer = await rpc(`${origin}/sponsorship`, "getPayerSigner", signal, [], {
		"x-vegakey-network": "localnet",
	});
	try {
		if (new PublicKey(signer?.signer_address).toBase58() !== signer?.signer_address)
			throw new Error("Invalid signer");
	} catch {
		throw new Error("Sponsorship gateway did not return a valid payer signer.");
	}
	return true;
}

export async function runDevelopment({
	root = resolve(import.meta.dir, ".."),
	rpcUrl = "http://127.0.0.1:8899",
	signal = new AbortController().signal,
	readyTimeoutMs = 120_000,
	localnetCommand = ["just", "program-localnet", "--no-tui"],
	buildCommand = ["just", "program-build"],
	sponsorshipEnabled = process.env.VEGAKEY_SPONSORSHIP_ENABLED !== "false",
	sponsorshipOrigin = "http://127.0.0.1:8082",
	sponsorshipCommand = [
		"just",
		"program-sponsorship",
		"--rpc",
		rpcUrl,
		"--port",
		new URL(sponsorshipOrigin).port || "80",
	],
	sitesCommand = ["just", "dev-sites"],
}: {
	root?: string;
	rpcUrl?: string;
	signal?: AbortSignal;
	readyTimeoutMs?: number;
	localnetCommand?: readonly string[];
	buildCommand?: readonly string[];
	sponsorshipEnabled?: boolean | undefined;
	sponsorshipOrigin?: string;
	sponsorshipCommand?: readonly string[];
	sitesCommand?: readonly string[];
} = {}): Promise<number> {
	const controller = new AbortController();
	const activeSignal = AbortSignal.any([signal, controller.signal]);
	const stopped = new Promise<never>((_, reject) => {
		activeSignal.addEventListener("abort", () => reject(activeSignal.reason), { once: true });
	});
	// Startup can fail before either race observes cancellation.
	void stopped.catch(() => {});
	let localnet: ReturnType<typeof start> | undefined;
	let build: ReturnType<typeof start> | undefined;
	let sites: ReturnType<typeof start> | undefined;
	let sponsor: ReturnType<typeof start> | undefined;
	try {
		activeSignal.throwIfAborted();
		if (!(await reachable(rpcUrl, activeSignal))) {
			console.log("Starting persistent Localnet…");
			localnet = start(localnetCommand, root, { NO_DNA: "1" });
		} else {
			console.log("Reusing Localnet at " + rpcUrl);
			// localnet.sh builds before starting a new network. Rebuild for reuse too:
			// matching two stale artifacts is not evidence of current v3 support.
			build = start(buildCommand, root);
			const code = await Promise.race([build.exited, stopped]);
			await build.stop();
			build = undefined;
			if (code !== 0) throw new Error(`Wallet build exited (${code}).`);
		}
		const setup = async () => {
			const deadline = Date.now() + readyTimeoutMs;
			while (true) {
				const binding = await ready(root, rpcUrl, activeSignal);
				if (binding) return binding;
				if (Date.now() >= deadline)
					throw new Error("Localnet wallet program did not become ready.");
				await Bun.sleep(250);
				activeSignal.throwIfAborted();
			}
		};
		const localnetExit = localnet?.exited.then((code) => {
			throw new Error(`Localnet exited (${code}).`);
		});
		const dependencies = [stopped, ...(localnetExit ? [localnetExit] : [])];
		const binding = await Promise.race([setup(), ...dependencies]);
		// The v3 default belongs only to the exact deployment verified above.
		// Pin the child API selection so later env-file loading cannot select another.
		const walletEnvironment = {
			VEGAKEY_ACCOUNT_WALLET_RPC_URL: rpcUrl,
			VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS: binding.programAddress,
			VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: binding.genesisHash,
		};
		for (const [name, expected] of Object.entries(walletEnvironment)) {
			const configured = process.env[name]?.trim();
			if (configured && configured !== expected)
				throw new Error(`${name} differs from the verified Localnet deployment.`);
		}
		if (sponsorshipEnabled) {
			const origin = new URL(sponsorshipOrigin);
			if (
				origin.protocol !== "http:" ||
				!["127.0.0.1", "localhost"].includes(origin.hostname) ||
				origin.username ||
				origin.password ||
				origin.pathname !== "/" ||
				origin.search ||
				origin.hash
			)
				throw new Error("Sponsorship gateway must be a loopback HTTP origin.");
			sponsorshipOrigin = origin.origin;
			if (
				!(await Promise.race([
					sponsorReady(sponsorshipOrigin, binding, activeSignal),
					...dependencies,
				]))
			) {
				console.log("Starting persistent Localnet sponsorship…");
				sponsor = start(sponsorshipCommand, root);
				dependencies.push(
					sponsor.exited.then((code) => {
						throw new Error(`Sponsorship exited (${code}).`);
					}),
				);
				const waitForSponsor = async () => {
					const deadline = Date.now() + readyTimeoutMs;
					while (!(await sponsorReady(sponsorshipOrigin, binding, activeSignal))) {
						if (Date.now() >= deadline)
							throw new Error("Sponsorship gateway did not become ready.");
						await Bun.sleep(250);
						activeSignal.throwIfAborted();
					}
				};
				await Promise.race([waitForSponsor(), ...dependencies]);
			} else console.log("Reusing sponsorship at " + sponsorshipOrigin);
		}
		console.log("Localnet ready. Starting API and sites…");
		sites = start(sitesCommand, root, {
			VEGAKEY_SPONSORSHIP_ENABLED: String(sponsorshipEnabled),
			...walletEnvironment,
			VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION:
				process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION ?? "3",
		});
		return await Promise.race([sites.exited, ...dependencies]);
	} finally {
		controller.abort();
		await Promise.all([sites?.stop(), sponsor?.stop(), localnet?.stop(), build?.stop()]);
	}
}

if (import.meta.main) {
	const controller = new AbortController();
	for (const [signal, code] of [
		["SIGINT", 130],
		["SIGTERM", 143],
	] as const)
		process.once(signal, () => {
			process.exitCode = code;
			controller.abort();
		});
	try {
		const code = await runDevelopment({ signal: controller.signal });
		process.exitCode ??= code;
	} catch (error) {
		if (!controller.signal.aborted) {
			console.error(error instanceof Error ? error.message : "Development startup failed.");
			process.exitCode = 1;
		}
	}
}
