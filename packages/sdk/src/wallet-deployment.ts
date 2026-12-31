import { validatePasskeyWalletEndpoint } from "./passkey-wallet/endpoint";
import { normalizePermissionAddress } from "./passkey-wallet/permission-values";

export type WalletNetwork = "localnet" | "devnet" | "testnet" | "mainnet";
/** Winternitz capabilities apply to delegates; wallet roots retain their existing algorithms. */
export type WalletSigningAlgorithm = "es256" | "ml-dsa-44" | "falcon-512" | "winternitz";
export interface WalletDeploymentCapabilities {
	readonly policyVersions: readonly (1 | 2 | 3)[];
	readonly algorithms: readonly WalletSigningAlgorithm[];
	readonly proofTransports: readonly "inline"[];
	readonly transactionVersions: readonly (0 | 1)[];
	readonly networks: readonly WalletNetwork[];
}

/** Host-trusted deployment configuration. Capabilities are declarations, not RPC attestations. */
export interface WalletDeployment {
	readonly rpcUrl: string;
	readonly genesisHash: string;
	readonly programAddress: string;
	readonly capabilities: WalletDeploymentCapabilities;
}

export type WalletDeploymentConfiguration =
	| {
			readonly deployment: WalletDeployment;
			readonly rpcUrl?: never;
			readonly genesisHash?: never;
			readonly programAddress?: never;
	  }
	| {
			readonly deployment?: never;
			readonly rpcUrl: string;
			readonly genesisHash: string;
			readonly programAddress: string;
	  };

export class WalletDeploymentError extends Error {
	readonly code = "UNSUPPORTED_DEPLOYMENT";
	constructor(message: string) {
		super(message);
		this.name = "WalletDeploymentError";
	}
}

function canonicalKey(value: string, name: string): string {
	try {
		if (typeof value !== "string" || value.length < 32 || value.length > 44) throw new Error();
		normalizePermissionAddress(value);
		return value;
	} catch {
		throw new TypeError(`${name} must be a canonical 32-byte base58 value`);
	}
}

function values<T extends string | number>(
	input: readonly T[],
	allowed: readonly T[],
): readonly T[] {
	if (
		!Array.isArray(input) ||
		input.length === 0 ||
		input.some((value) => !allowed.includes(value))
	)
		throw new TypeError("Deployment capabilities must contain supported values");
	if (new Set(input).size !== input.length)
		throw new TypeError("Deployment capabilities must not contain duplicates");
	return Object.freeze([...input]);
}

/** Copy and validate an explicit deployment supplied by a trusted application configuration. */
export function defineWalletDeployment(input: WalletDeployment): WalletDeployment {
	if (!input || !input.capabilities)
		throw new TypeError("Supply a deployment and its capabilities");
	const capabilities = input.capabilities;
	return Object.freeze({
		rpcUrl: validatePasskeyWalletEndpoint(input.rpcUrl),
		genesisHash: canonicalKey(input.genesisHash, "Genesis hash"),
		programAddress: canonicalKey(input.programAddress, "Program address"),
		capabilities: Object.freeze({
			policyVersions: values(capabilities.policyVersions, [1, 2, 3]),
			algorithms: values(capabilities.algorithms, [
				"es256",
				"ml-dsa-44",
				"falcon-512",
				"winternitz",
			]),
			proofTransports: values(capabilities.proofTransports, ["inline"]),
			transactionVersions: values(capabilities.transactionVersions, [0, 1]),
			networks: values(capabilities.networks, ["localnet", "devnet", "testnet", "mainnet"]),
		}),
	});
}

/** Reject contradictory configuration instead of silently selecting another program or network. */
export function resolveWalletDeployment(input: WalletDeploymentConfiguration): {
	rpcUrl: string;
	genesisHash: string;
	programAddress: string;
	deployment?: WalletDeployment;
} {
	if (input.deployment !== undefined) {
		if (
			input.rpcUrl !== undefined ||
			input.genesisHash !== undefined ||
			input.programAddress !== undefined
		)
			throw new TypeError("Use a deployment profile or explicit deployment fields");
		const deployment = defineWalletDeployment(input.deployment);
		return {
			rpcUrl: deployment.rpcUrl,
			genesisHash: deployment.genesisHash,
			programAddress: deployment.programAddress,
			deployment,
		};
	}
	return {
		rpcUrl: validatePasskeyWalletEndpoint(input.rpcUrl),
		genesisHash: canonicalKey(input.genesisHash, "Genesis hash"),
		programAddress: canonicalKey(input.programAddress, "Program address"),
	};
}

/** Check declared compatibility only. Signing and execution must still verify live authority. */
export function assertWalletDeploymentSupports(
	deployment: WalletDeployment,
	request: {
		policyVersion?: 1 | 2 | 3;
		algorithm?: WalletSigningAlgorithm;
		proofTransport?: "inline";
		transactionVersion?: 0 | 1;
		network?: WalletNetwork;
	},
): void {
	const capabilities = defineWalletDeployment(deployment).capabilities;
	const checks: readonly [unknown, readonly unknown[], string][] = [
		[request.policyVersion, capabilities.policyVersions, "policy version"],
		[request.algorithm, capabilities.algorithms, "signing algorithm"],
		[request.proofTransport, capabilities.proofTransports, "proof transport"],
		[request.transactionVersion, capabilities.transactionVersions, "transaction version"],
		[request.network, capabilities.networks, "network"],
	];
	for (const [value, supported, name] of checks)
		if (value !== undefined && !supported.includes(value))
			throw new WalletDeploymentError(
				`The configured deployment does not declare support for this ${name}`,
			);
}
