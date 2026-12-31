/** Real isolated services for program-wallet.spec.ts. Never starts or resets Surfpool. */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createPortProbe, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import { createPasskeyWalletSponsorship } from "@vegakey/sdk/passkey-wallet/sponsorship";
import { createServer, type ViteDevServer } from "vite";
import {
	createAuthPool,
	createVegakeyAuth,
} from "../../../packages/server-runtime/src/api/auth/auth";
import { accountWalletRuntimeFromEnvironment } from "../../../packages/server-runtime/src/api/auth/account-wallet-runtime";
import { createAccountWalletChain } from "../../../packages/server-runtime/src/api/auth/account-wallet-chain";
import { createAccountWalletSend } from "../../../packages/server-runtime/src/api/auth/account-wallet-send";
import { createApiServer } from "../../../packages/server-runtime/src/api/server";
import { migrateTestAuthDatabase } from "../../../packages/server-runtime/test/api/auth-database";

const requireServer = createRequire(
	new URL("../../../packages/server-runtime/package.json", import.meta.url),
);
const { Connection, Keypair } = requireServer("@solana/web3.js") as {
	Connection: new (rpcUrl: string) => { getGenesisHash(): Promise<string> };
	Keypair: {
		fromSecretKey: (
			bytes: Uint8Array,
		) => ReturnType<
			NonNullable<Parameters<typeof accountWalletRuntimeFromEnvironment>[2]>["readKey"]
		>;
	};
};
const { Pool } = requireServer("pg") as {
	Pool: new (config: { connectionString: string }) => ReturnType<typeof createAuthPool>;
};
const artifacts = process.env.PROGRAM_WALLET_E2E_ARTIFACT_DIR;
if (!artifacts) throw new Error("PROGRAM_WALLET_E2E_ARTIFACT_DIR is required.");
await mkdir(artifacts, { recursive: true });
const adminUrl =
	process.env.PROGRAM_WALLET_E2E_ADMIN_DATABASE_URL ??
	process.env.TEST_DATABASE_URL ??
	process.env.DATABASE_URL;
if (!adminUrl)
	throw new Error("A local PostgreSQL admin URL is required to create a fresh test database.");
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(adminUrl).hostname))
	throw new Error("This integration harness accepts only local PostgreSQL.");
const name = `vegakey_program_wallet_e2e_${Date.now()}_${randomBytes(4).toString("hex")}`;
const database = new URL(adminUrl);
database.pathname = `/${name}`;
const admin = new Pool({ connectionString: adminUrl });
const pool = createAuthPool({
	connectionString: database.href,
	applicationName: "program-wallet-browser-e2e",
});
const vites: ViteDevServer[] = [];
let app: ReturnType<typeof createApiServer> | undefined;
let created = false;
let stopping = false;
async function stop() {
	if (stopping) return;
	stopping = true;
	await Promise.allSettled(vites.map((vite) => vite.close()));
	await app?.stop(true);
	await pool.end();
	if (created) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
	await admin.end();
}
process.on("SIGTERM", () => void stop().finally(() => process.exit(0)));
process.on("SIGINT", () => void stop().finally(() => process.exit(0)));
async function freePort() {
	const probe = createPortProbe();
	await new Promise<void>((resolvePort, reject) => {
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", resolvePort);
	});
	const port = (probe.address() as AddressInfo).port;
	await new Promise<void>((resolvePort, reject) =>
		probe.close((error) => (error ? reject(error) : resolvePort())),
	);
	return port;
}
try {
	await admin.query(`CREATE DATABASE "${name}"`);
	created = true;
	const accountPort = await freePort();
	const playgroundPort = await freePort();
	const apiPort = await freePort();
	const accountOrigin = `http://localhost:${accountPort}`;
	const playgroundOrigin = `http://localhost:${playgroundPort}`;
	const apiOrigin = `http://127.0.0.1:${apiPort}`;
	const origins = [accountOrigin, playgroundOrigin];
	// Opt in only for interrupted-setup coverage. Each call still signs, persists
	// and submits real transactions, but returns before the full journal completes.
	const singleRound = process.env.PROGRAM_WALLET_E2E_SINGLE_ROUND === "true";
	const wallet = accountWalletRuntimeFromEnvironment(
		{
			// The test runner must explicitly opt in after building and deploying the
			// current program. A loopback RPC alone never establishes v2 capability.
			VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION:
				process.env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION,
		},
		true,
		singleRound
			? {
					readKey: async (path: string) =>
						Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(path, "utf8")))),
					getGenesisHash: (rpcUrl: string) => new Connection(rpcUrl).getGenesisHash(),
					createSponsorship: createPasskeyWalletSponsorship,
					createChain: (options) => createAccountWalletChain({ ...options, maxRounds: 1 }),
					createSend: createAccountWalletSend,
				}
			: undefined,
	);
	// Resolve the actual local deployment now. Runtime pins its full genesis hash.
	const chain = new Proxy(await wallet.chain(), {
		get(target, property, receiver) {
			const value = Reflect.get(target, property, receiver);
			if (typeof value !== "function") return value;
			return async (...args: unknown[]) => {
				try {
					return await Reflect.apply(value, target, args);
				} catch (error) {
					// Preserve the real failure while retaining useful diagnostics in the
					// private harness log. The HTTP response keeps production redaction.
					console.error(
						"PROGRAM_WALLET_CHAIN_FAILURE",
						String(property),
						error instanceof Error
							? error.message
									.replaceAll(database.href, "<database URL>")
									.replaceAll(adminUrl, "<database URL>")
							: "Unknown chain error",
					);
					throw error;
				}
			};
		},
	});
	await pool.query('CREATE SCHEMA "auth"');
	const auth = createVegakeyAuth(
		{
			baseUrl: accountOrigin,
			apiAudience: `${accountOrigin}/api`,
			secret: randomBytes(48).toString("base64url"),
			trustedOrigins: origins,
			passkeyRPID: "localhost",
			passkeyOrigins: origins,
		},
		pool,
		{ accountWalletChain: async () => chain, accountWalletSend: wallet.send },
	);
	await migrateTestAuthDatabase(pool, auth);
	app = createApiServer({
		apiOrigin,
		auth,
		allowedOrigins: origins,
		allowedHosts: [new URL(apiOrigin).host, ...origins.map((origin) => new URL(origin).host)],
	});
	app.listen({ hostname: "127.0.0.1", port: apiPort });
	process.env.VEGAKEY_API_ORIGIN = apiOrigin;
	process.env.VEGAKEY_PLAYGROUND_NETWORK = "localnet";
	process.env.VEGAKEY_SPONSORSHIP_ENABLED = "false";
	for (const [directory, port] of [
		["apps/account", accountPort],
		["apps/playground", playgroundPort],
	] as const) {
		const vite = await createServer({
			root: resolve(directory),
			configFile: resolve(directory, "vite.config.ts"),
			cacheDir: resolve(artifacts, name, directory.replaceAll("/", "-")),
			// A concurrent workspace edit must not reload away an active ceremony or
			// retained transfer while this isolated integration test is running.
			server: { host: "127.0.0.1", port, strictPort: true, hmr: false, watch: null },
			logLevel: "warn",
		});
		vites.push(vite);
		await vite.listen();
	}
	// Contains the disposable database URL. Keep it private and out of stdout.
	await writeFile(
		resolve(artifacts, "services.json"),
		JSON.stringify({
			accountOrigin,
			playgroundOrigin,
			apiOrigin,
			databaseUrl: database.href,
			databaseName: name,
		}),
		{ mode: 0o600 },
	);
	console.log("PROGRAM_WALLET_E2E_READY");
} catch (error) {
	console.error(
		error instanceof Error
			? error.message.replaceAll(adminUrl, "<database URL>")
			: "Harness startup failed",
	);
	await stop();
	process.exit(1);
}
