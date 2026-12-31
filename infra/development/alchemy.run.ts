import * as Alchemy from "alchemy";
import * as Railway from "@alchemy.run/railway";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Output from "alchemy/Output";
import { deploymentSecrets, developmentConfig } from "./deployment/config";
import { railwayTargetFromEnvironment } from "./deployment/railway-target";
import { projectTokenProviders } from "./deployment/railway-providers";
import { developmentWalletConfig } from "./deployment/wallet-deployment";
import { koraSignerFromSeed } from "./surfpool/kora";

const target = railwayTargetFromEnvironment(process.env);

export default Alchemy.Stack(
	"vegakey-development",
	{
		providers: Layer.mergeAll(
			projectTokenProviders({
				token: process.env.RAILWAY_API_TOKEN!,
				workspaceId: target.workspaceId,
			}),
			Cloudflare.providers(),
		),
		state: Alchemy.localState(),
	},
	Effect.gen(function* () {
		if ((yield* Alchemy.Stage) !== "dev")
			throw new Error("Use --stage dev for this developer stack.");
		const c = developmentConfig(process.env);
		const wallet = developmentWalletConfig(process.env);
		const secrets = deploymentSecrets(process.env);
		if (!c.zoneId) throw new Error("Set CLOUDFLARE_ZONE_ID before provisioning developer domains.");
		const context = process.env.VEGAKEY_DEPLOY_CONTEXT;
		if (!context)
			throw new Error("Use just deploy-dev-plan or just deploy-dev to prepare the build context.");
		const project = Railway.Project.lookup({ projectId: target.projectId });
		const environment = { environmentId: target.environmentId };
		yield* Railway.Postgres("AccountsDatabase", {
			project,
			environment,
			name: `${c.servicePrefix}-development-db`,
			database: "vegakey",
			public: false,
		});
		const walletPayer = yield* Alchemy.Random("AccountWalletPayer", { bytes: 32 });
		const sponsorKey = yield* Alchemy.Random("AccountWalletSponsorKey", { bytes: 32 });
		const sponsorAddress = Output.map(
			walletPayer.text,
			(seed) => koraSignerFromSeed(Redacted.value(seed)).address,
		);
		const service = (
			id: string,
			name: string,
			dockerfilePath: string,
			env: Record<string, unknown>,
			healthcheck: string,
			preDeploy?: { command: string },
			drainingSeconds = 10,
		) =>
			Railway.Service(id, {
				project,
				environment,
				name,
				context,
				dockerfilePath,
				region: c.region,
				port: 8080,
				publicDomain: false,
				sleepApplication: false,
				restartPolicyType: "ALWAYS",
				drainingSeconds,
				overlapSeconds: 0,
				healthcheck,
				healthcheckTimeout: 300,
				...(preDeploy ? { preDeploy } : {}),
				env: { NODE_ENV: "production", HOST: "::", PORT: "8080", ...env },
			});
		const volume = yield* Railway.Volume("SurfpoolData", {
			project,
			environment,
			region: c.region,
			mountPath: "/data",
			sizeMB: 1024,
		});
		const surfpool = yield* Railway.Service(
			"Surfpool",
			{
				project,
				environment,
				name: `${c.servicePrefix}-surfpool`,
				context,
				dockerfilePath: "infra/development/docker/Surfpool.Dockerfile",
				region: c.region,
				port: 8080,
				publicDomain: false,
				sleepApplication: false,
				restartPolicyType: "ALWAYS",
				overlapSeconds: 0,
				healthcheck: "/health",
				healthcheckTimeout: 300,
				env: {
					HOST: "::",
					PORT: "8080",
					NODE_ENV: "production",
					PROGRAM_STAGE: "program-prebuilt",
					VEGAKEY_SURFPOOL_DATA_DIR: wallet.dataDir,
					VEGAKEY_SURFPOOL_GENESIS_HASH: wallet.genesisHash,
					VEGAKEY_SURFPOOL_PRIVATE_RPC_PORT: "8898",
					VEGAKEY_SPONSORSHIP_ENABLED: "true",
					VEGAKEY_SPONSORSHIP_API_KEY: sponsorKey.text,
					VEGAKEY_SPONSORSHIP_PAYER_SEED: walletPayer.text,
					VEGAKEY_SPONSORSHIP_DEVNET_PROGRAM_ADDRESS: wallet.devnetProgramAddress,
				},
			},
			Effect.gen(function* () {
				yield* Railway.MountVolume(volume, { path: "/data" });
				return {};
			}).pipe(Effect.provide(Railway.MountVolumeLive)),
		);
		const api = yield* service(
			"AccountAPI",
			`${c.servicePrefix}-api`,
			"infra/development/docker/Api.Dockerfile",
			{
				DATABASE_URL: Railway.ref(`${c.servicePrefix}-development-db`, "DATABASE_URL"),
				DATABASE_SSL: "disable",
				BETTER_AUTH_SECRET: Redacted.make(secrets.authSecret),
				RESEND_API_KEY: Redacted.make(secrets.emailKey),
				RESEND_FROM_EMAIL: secrets.emailFrom,
				VEGAKEY_API_ORIGIN: c.origins.api,
				VEGAKEY_ACCOUNT_ORIGIN: c.origins.account,
				VEGAKEY_PLAYGROUND_ORIGIN: c.origins.playground,
				VEGAKEY_ACCOUNT_PASSKEY_RP_ID: c.passkeyRPID,
				VEGAKEY_API_DEBUG: "false",
				VEGAKEY_ACCOUNT_WALLET_RPC_URL: Output.interpolate`http://${surfpool.name}.railway.internal:8080/rpc`,
				VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS: wallet.programAddress,
				VEGAKEY_ACCOUNT_WALLET_DEVNET_PROGRAM_ADDRESS: wallet.devnetProgramAddress,
				VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION: String(wallet.permissionVersion),
				VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: wallet.genesisHash,
				VEGAKEY_ACCOUNT_WALLET_DOMAIN: wallet.domain,
				VEGAKEY_ACCOUNT_WALLET_CLOCK_MODE: "surfpool",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: `${c.origins.surfpool}/sponsorship`,
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: sponsorKey.text,
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS: sponsorAddress,
				VEGAKEY_DEPLOY_PROGRAM_ADDRESS: wallet.programAddress,
				VEGAKEY_DEPLOY_GENESIS_HASH: wallet.genesisHash,
				VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: wallet.dataDir,
			},
			"/health/ready",
			{
				command:
					"just db-migrate-auth && just auth-bootstrap-browser && bun infra/development/scripts/fund-account-wallet.ts",
			},
		);
		const temporalVolume = yield* Railway.Volume("TemporalData", {
			project,
			environment,
			region: c.region,
			mountPath: "/data",
			sizeMB: 1024,
		});
		const temporal = yield* Railway.Service(
			"Temporal",
			{
				project,
				environment,
				name: `${c.servicePrefix}-temporal`,
				context,
				dockerfilePath: "infra/development/docker/Temporal.Dockerfile",
				region: c.region,
				port: 8080,
				publicDomain: false,
				sleepApplication: false,
				restartPolicyType: "ALWAYS",
				overlapSeconds: 0,
				healthcheck: "/api/v1/namespaces/default",
				healthcheckTimeout: 300,
			},
			Effect.gen(function* () {
				yield* Railway.MountVolume(temporalVolume, { path: "/data" });
				return {};
			}).pipe(Effect.provide(Railway.MountVolumeLive)),
		);
		const crankPayer = yield* Alchemy.Random("GrantCrankPayer", { bytes: 32 });
		yield* service(
			"GrantCrank",
			`${c.servicePrefix}-crank`,
			"infra/development/docker/Crank.Dockerfile",
			{
				TEMPORAL_ADDRESS: Output.interpolate`${temporal.name}.railway.internal:7233`,
				TEMPORAL_NAMESPACE: "default",
				VEGAKEY_CRANK_RPC_URL: Output.interpolate`http://${surfpool.name}.railway.internal:8898`,
				VEGAKEY_CRANK_PROGRAM_ADDRESS: wallet.programAddress,
				VEGAKEY_CRANK_GENESIS_HASH: wallet.genesisHash,
				VEGAKEY_DEPLOY_PROGRAM_ADDRESS: wallet.programAddress,
				VEGAKEY_DEPLOY_GENESIS_HASH: wallet.genesisHash,
				VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: wallet.dataDir,
				VEGAKEY_DEPLOY_CRANK_RPC_URL: Output.interpolate`http://${surfpool.name}.railway.internal:8898`,
				VEGAKEY_CRANK_PAYER_SEED: crankPayer.text,
				VEGAKEY_CRANK_INTERVAL_SECONDS: "60",
				VEGAKEY_CRANK_MAX_POLICIES: "100",
			},
			"/health",
			undefined,
			45,
		);
		const browserEnv = {
			VEGAKEY_API_ORIGIN: c.origins.api,
			VEGAKEY_ACCOUNT_ORIGIN: c.origins.account,
			VEGAKEY_PLAYGROUND_ORIGIN: c.origins.playground,
		};
		const account = yield* service(
			"Account",
			`${c.servicePrefix}-account`,
			"infra/development/docker/Account.Dockerfile",
			{
				...browserEnv,
				STATIC_DOWNLOAD_HOST: new URL(c.origins.installer).hostname,
				STATIC_PROXY_PATHS:
					"/api/v1/account,/api/v1/approvals,/api/auth/update-user,/api/auth/change-password,/auth/continue,/auth/consent",
			},
			"/_health",
		);
		const playground = yield* service(
			"Playground",
			`${c.servicePrefix}-playground`,
			"infra/development/docker/Playground.Dockerfile",
			{
				...browserEnv,
				STATIC_PROXY_PATHS: "/api/v1/account",
				VEGAKEY_PLAYGROUND_NETWORK: "localnet",
				VEGAKEY_PLAYGROUND_HOSTED_LOCALNET: "true",
				VEGAKEY_SURFPOOL_ORIGIN: Output.interpolate`http://${surfpool.name}.railway.internal:8080`,
			},
			"/_health",
		);
		const docs = yield* service(
			"Docs",
			`${c.servicePrefix}-docs`,
			"infra/development/docker/Docs.Dockerfile",
			{},
			"/",
		);
		for (const [name, target] of Object.entries({
			api,
			account,
			playground,
			surfpool,
			docs,
			installer: account,
		})) {
			const domain = yield* Railway.CustomDomain(`${name}Domain`, {
				service: target,
				environment,
				domain: new URL(c.origins[name as keyof typeof c.origins]).hostname,
				targetPort: 8080,
			});
			yield* Cloudflare.DNS.RecordList(`${name}DNS`, {
				zone: c.zoneId,
				records: domain.dnsRecords,
				// The apex homepage redirect runs at Cloudflare; downloads continue to Account.
				proxied: name === "installer",
			});
		}
		return {
			origins: {
				account: c.origins.account,
				playground: c.origins.playground,
				docs: c.origins.docs,
			},
			passkeyRPID: c.passkeyRPID,
		};
	}),
);
