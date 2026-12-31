import { createHash } from "node:crypto";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function deploymentPin(env: Readonly<Record<string, string | undefined>>, name: string): string {
	const value = env[name];
	if (!value || value !== value.trim() || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))
		throw new Error(`${name} must be a canonical 32-byte base58 pin.`);
	let number = 0n;
	for (const character of value) number = number * 58n + BigInt(BASE58.indexOf(character));
	let bytes = 0;
	while (number) {
		bytes++;
		number >>= 8n;
	}
	for (const character of value) {
		if (character !== "1") break;
		bytes++;
	}
	if (bytes !== 32) throw new Error(`${name} must be a canonical 32-byte base58 pin.`);
	return value;
}

/** Read the retained deployment identity only when an operation needs it. */
export function developmentWalletConfig(env: Readonly<Record<string, string | undefined>>) {
	const programAddress = deploymentPin(env, "VEGAKEY_DEPLOY_PROGRAM_ADDRESS");
	const devnetProgramAddress =
		env.VEGAKEY_ACCOUNT_WALLET_DEVNET_PROGRAM_ADDRESS === undefined
			? programAddress
			: deploymentPin(env, "VEGAKEY_ACCOUNT_WALLET_DEVNET_PROGRAM_ADDRESS");
	const genesisHash = deploymentPin(env, "VEGAKEY_DEPLOY_GENESIS_HASH");
	const dataDir = env.VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR;
	if (
		!dataDir ||
		dataDir !== dataDir.trim() ||
		!/^\/data\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(dataDir) ||
		dataDir.split("/").some((part) => part === "." || part === "..")
	)
		throw new Error(
			"VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR must be an absolute retained ledger directory under /data without traversal.",
		);
	return {
		programAddress,
		devnetProgramAddress,
		permissionVersion: 3 as const,
		genesisHash,
		domain: createHash("sha256")
			.update(`vegakey-account-wallet-v1\0${programAddress}\0${genesisHash}`)
			.digest("base64"),
		dataDir,
	};
}
