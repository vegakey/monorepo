import { deploymentSecrets, developmentConfig } from "../deployment/config";
import { developmentWalletConfig } from "../deployment/wallet-deployment";

try {
	const names = [
		"RAILWAY_API_TOKEN",
		"CLOUDFLARE_API_TOKEN",
		"CLOUDFLARE_ZONE_ID",
		"BETTER_AUTH_SECRET",
		"RESEND_API_KEY",
		"RESEND_FROM_EMAIL",
		"VEGAKEY_DEVELOPMENT_DOMAIN",
		"VEGAKEY_DEVELOPMENT_REGION",
		"VEGAKEY_DEPLOY_SERVICE_PREFIX",
		"VEGAKEY_DEPLOY_PROGRAM_ADDRESS",
		"VEGAKEY_DEPLOY_GENESIS_HASH",
		"VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR",
	];
	const missing = names.filter((name) => !process.env[name]?.trim());
	if (missing.length)
		throw new Error(
			`Missing developer deployment settings: ${missing.join(", ")}. See infra/development/environment.example.`,
		);
	developmentConfig(process.env);
	deploymentSecrets(process.env);
	developmentWalletConfig(process.env);
	console.log("Developer deployment settings validated for stage dev.");
} catch (error) {
	console.error(
		error instanceof Error ? error.message : "Developer deployment settings are invalid.",
	);
	process.exit(1);
}
