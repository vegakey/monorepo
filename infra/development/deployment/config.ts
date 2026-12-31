export type Environment = Readonly<Record<string, string | undefined>>;

export function developmentConfig(env: Environment) {
	const domain = env.VEGAKEY_DEVELOPMENT_DOMAIN?.trim();
	if (!domain)
		throw new Error("Set VEGAKEY_DEVELOPMENT_DOMAIN in the private deployment environment.");
	if (!/^dev\.[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(domain) || domain.includes("..")) {
		throw new Error("VEGAKEY_DEVELOPMENT_DOMAIN must be a dev subdomain, such as dev.example.org.");
	}
	if (env.ALCHEMY_STAGE && env.ALCHEMY_STAGE !== "dev") {
		throw new Error("This stack only deploys the dev stage.");
	}
	const region = env.VEGAKEY_DEVELOPMENT_REGION?.trim();
	if (!region)
		throw new Error("Set VEGAKEY_DEVELOPMENT_REGION in the private deployment environment.");
	const servicePrefix = env.VEGAKEY_DEPLOY_SERVICE_PREFIX?.trim();
	if (!servicePrefix || !/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(servicePrefix))
		throw new Error("VEGAKEY_DEPLOY_SERVICE_PREFIX must be a DNS label of at most 40 characters.");
	const workspaceId = env.RAILWAY_WORKSPACE_ID?.trim();
	const zoneId = env.CLOUDFLARE_ZONE_ID?.trim();
	if (zoneId && !/^[a-f0-9]{32}$/i.test(zoneId))
		throw new Error("CLOUDFLARE_ZONE_ID must be a Cloudflare zone ID.");
	const passkeyRPID = domain.slice(4);
	const origins = {
		installer: `https://${passkeyRPID}`,
		api: `https://api.${domain}`,
		account: `https://account.${passkeyRPID}`,
		playground: `https://playground.${passkeyRPID}`,
		docs: `https://docs.${passkeyRPID}`,
		surfpool: `https://surfpool.${domain}`,
	};
	const playgroundSetting =
		env.VEGAKEY_DEPLOY_PLAYGROUND_ORIGIN?.trim() || env.VEGAKEY_PLAYGROUND_ORIGIN?.trim();
	const playground = new URL(playgroundSetting || origins.playground);
	if (
		playground.protocol !== "https:" ||
		playground.username ||
		playground.password ||
		playground.pathname !== "/" ||
		playground.search ||
		playground.hash
	) {
		throw new Error("The deployment playground setting must be an HTTPS origin.");
	}
	origins.playground = playground.origin;
	if (playground.hostname !== passkeyRPID && !playground.hostname.endsWith(`.${passkeyRPID}`)) {
		throw new Error("The playground must share the developer domain's parent passkey RP.");
	}
	return { domain, region, servicePrefix, workspaceId, zoneId, origins, passkeyRPID };
}

export function deploymentSecrets(env: Environment) {
	const required = (name: string) => {
		const value = env[name]?.trim();
		if (!value) throw new Error(`Set ${name} in the developer deployment environment.`);
		return value;
	};
	const authSecret = required("BETTER_AUTH_SECRET");
	if (
		new TextEncoder().encode(authSecret).length < 32 ||
		/replace-with|example/i.test(authSecret)
	) {
		throw new Error("BETTER_AUTH_SECRET must be a persistent random secret of at least 32 bytes.");
	}
	const emailKey = required("RESEND_API_KEY");
	const emailFrom = required("RESEND_FROM_EMAIL");
	if (!/@[a-z0-9.-]+\.[a-z]{2,}>?$/i.test(emailFrom) || /@example\./i.test(emailFrom)) {
		throw new Error("RESEND_FROM_EMAIL must use a verified sending domain.");
	}
	return { authSecret, emailKey, emailFrom };
}
