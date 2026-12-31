import type { PoolConfig } from "pg";
import {
	databaseSsl,
	environmentString,
	optionalEnvironmentString,
	parseEnvironment,
	secret,
	z,
} from "@vegakey/runtime-config";
import type { AuthPoolConfig, VegakeyAuthConfig } from "../src/api/auth";
import { originOnly } from "../src/shared/runtime";
import { defaultAccountPasskeyRPID } from "../src/api/auth/passkeys";

function databaseEnvironment() {
	return parseEnvironment(
		z.object({ DATABASE_SSL: databaseSsl, DATABASE_URL: environmentString }),
		process.env,
		"database command",
	);
}

export function databasePoolConfig(applicationName: string): PoolConfig {
	const environment = databaseEnvironment();
	return {
		application_name: applicationName,
		connectionString: environment.DATABASE_URL,
		...(environment.DATABASE_SSL ? { ssl: environment.DATABASE_SSL } : {}),
	};
}

export function authPoolConfig(applicationName: string): AuthPoolConfig {
	const environment = databaseEnvironment();
	return {
		applicationName,
		connectionString: environment.DATABASE_URL,
		...(environment.DATABASE_SSL ? { ssl: environment.DATABASE_SSL } : {}),
	};
}

export function authConfigFromEnvironment(): VegakeyAuthConfig {
	const environment = parseEnvironment(
		z.object({
			BETTER_AUTH_SECRET: secret(),
			VEGAKEY_ACCOUNT_ORIGIN: optionalEnvironmentString,
			VEGAKEY_API_ORIGIN: environmentString,
			VEGAKEY_PLAYGROUND_ORIGIN: optionalEnvironmentString,
			VEGAKEY_ACCOUNT_PASSKEY_RP_ID: optionalEnvironmentString,
		}),
		process.env,
		"auth command",
	);
	const apiOrigin = originOnly(environment.VEGAKEY_API_ORIGIN, "VEGAKEY_API_ORIGIN");
	const accountOrigin = environment.VEGAKEY_ACCOUNT_ORIGIN
		? originOnly(environment.VEGAKEY_ACCOUNT_ORIGIN, "VEGAKEY_ACCOUNT_ORIGIN")
		: apiOrigin;
	const playgroundOrigin = environment.VEGAKEY_PLAYGROUND_ORIGIN
		? originOnly(environment.VEGAKEY_PLAYGROUND_ORIGIN, "VEGAKEY_PLAYGROUND_ORIGIN")
		: undefined;
	return {
		allowDynamicClientRegistration: false,
		apiAudience: `${apiOrigin}/api`,
		baseUrl: apiOrigin,
		issuer: `${apiOrigin}/api/auth`,
		secret: environment.BETTER_AUTH_SECRET,
		passkeyRPID:
			environment.VEGAKEY_ACCOUNT_PASSKEY_RP_ID ?? defaultAccountPasskeyRPID(accountOrigin),
		passkeyOrigins: [accountOrigin, ...(playgroundOrigin ? [playgroundOrigin] : [])],
		trustedOrigins: [apiOrigin, accountOrigin, ...(playgroundOrigin ? [playgroundOrigin] : [])],
	};
}
