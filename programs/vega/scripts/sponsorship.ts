import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { Keypair } from "@solana/web3.js";
import { createGateway, RPC_PATH } from "../../../infra/development/surfpool/gateway";
import { SPONSORSHIP_PATH } from "../../../infra/development/surfpool/kora-policy";
import { startKora } from "../../../infra/development/surfpool/kora";
import { rpcClient } from "../../../infra/development/surfpool/runtime";
import { verifyLocalnetUsdc } from "../../../infra/development/surfpool/usdc";

// Run beside the existing local Surfpool. Only the bounded gateway is public.
async function main() {
	const args = process.argv.slice(2);
	const values = new Map<string, string>();
	for (let i = 0; i < args.length; i += 2) {
		if (!["--program", "--rpc", "--port", "--data-dir"].includes(args[i]!) || !args[i + 1])
			throw new Error(
				"Usage: sponsorship.ts [--program ADDRESS] [--rpc http://127.0.0.1:8899] [--port 8082] [--data-dir PATH]",
			);
		values.set(args[i]!, args[i + 1]!);
	}
	const programAddress =
		values.get("--program") ??
		Keypair.fromSecretKey(
			Uint8Array.from(
				JSON.parse(
					await readFile(
						new URL("../target/deploy/vegakey_passkey_wallet-keypair.json", import.meta.url),
						"utf8",
					),
				),
			),
		).publicKey.toBase58();
	if (!programAddress || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(programAddress))
		throw new Error("Pass --program with the deployed wallet address");
	const rpcUrl = values.get("--rpc") ?? "http://127.0.0.1:8899";
	const rpcAddress = new URL(rpcUrl);
	if (
		rpcAddress.protocol !== "http:" ||
		!["localhost", "127.0.0.1"].includes(rpcAddress.hostname) ||
		rpcAddress.username ||
		rpcAddress.password
	)
		throw new Error("Sponsorship development launcher requires loopback Surfpool RPC");
	const rpc = rpcClient(rpcUrl);
	const version = (await rpc("getVersion")) as {
		"solana-core"?: string;
		"surfnet-version"?: string;
	};
	if (version["surfnet-version"] !== "1.7.0")
		throw new Error("Surfpool 1.7.0 is required before funding the development sponsor");
	const genesisHash = (await rpc("getGenesisHash")) as string;
	await verifyLocalnetUsdc(rpc, { genesisHash });
	const program = (await rpc("getAccountInfo", [programAddress, { encoding: "base64" }])) as {
		value?: { executable?: boolean };
	};
	if (!program.value?.executable) throw new Error("Wallet program is not deployed");
	const port = Number(values.get("--port") ?? 8082);
	if (!Number.isInteger(port) || port < 1024 || port > 65534)
		throw new Error("Gateway port must be from 1024 through 65534");
	const shutdown = new AbortController();
	let kora: Awaited<ReturnType<typeof startKora>> | undefined;
	let server: ReturnType<typeof Bun.serve> | undefined;
	let stopping: Promise<void> | undefined;
	const stop = () =>
		(stopping ??= (async () => {
			shutdown.abort();
			await server?.stop(true);
			await kora?.stop();
		})());
	const handleSignal = () => {
		void stop();
	};
	process.once("SIGINT", handleSignal);
	process.once("SIGTERM", handleSignal);
	try {
		const active = await startKora({
			directory: resolve(values.get("--data-dir") ?? "programs/vega/.surfpool/kora"),
			programAddress,
			rpcUrl,
			rpc,
			port: port + 1,
			signal: shutdown.signal,
		});
		kora = active;
		shutdown.signal.throwIfAborted();
		server = Bun.serve({
			hostname: "127.0.0.1",
			port,
			maxRequestBodySize: 128 * 1024,
			fetch: createGateway({
				rpcUrl,
				kora: active,
				ready: async () => {
					if (active.child.exitCode !== null || (await rpc("getGenesisHash")) !== genesisHash)
						throw new Error("Local ledger changed");
					await verifyLocalnetUsdc(rpc, { genesisHash });
					return {
						programAddress,
						genesisHash,
						rpcPath: RPC_PATH,
						sponsorshipPath: SPONSORSHIP_PATH,
					};
				},
			}),
		});
		console.log(
			`Sponsorship development gateway: http://127.0.0.1:${port}/sponsorship signer=${active.policy.signerAddress}`,
		);
		const code = await active.child.exited;
		if (!stopping) throw new Error(`Sponsorship signer exited unexpectedly (${code})`);
	} finally {
		await stop();
		// Startup cancellation may have begun cleanup before assignment above.
		await kora?.stop();
		process.removeListener("SIGINT", handleSignal);
		process.removeListener("SIGTERM", handleSignal);
	}
}
if (import.meta.main)
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : "Sponsorship launcher failed");
		process.exitCode = 1;
	});
