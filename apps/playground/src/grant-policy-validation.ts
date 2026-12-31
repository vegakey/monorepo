import { PublicKey, type Connection } from "@solana/web3.js";
import {
	encodePasskeyWalletPermissionPolicy,
	type PasskeyWalletPermissionPolicy,
	PasskeyWalletAlgorithm,
	type PasskeyWalletPermissionPolicyV3,
} from "@vegakey/sdk/passkey-wallet";
import { PLAYGROUND_NETWORKS, type PlaygroundNetwork } from "../network-environment";
import { createGrantExample, durationOptions, type PlaygroundGrantOptions } from "./grant-examples";
import {
	GRANT_PERMISSION_CATALOG,
	JUPITER_SWAPS,
	USDC_BUDGET,
	WRAPPED_SOL_BUDGET,
	usdcMint,
} from "./grant-permission-catalog";

export function assertGrantOptions(options: unknown): asserts options is PlaygroundGrantOptions {
	if (typeof options !== "object" || options === null || Array.isArray(options))
		throw new TypeError("Choose supported grant options before approving.");
	const value = options as Record<string, unknown>;
	const allowed: Record<
		Exclude<keyof PlaygroundGrantOptions, "recipient" | "authority" | "keySource">,
		readonly unknown[]
	> = {
		signing: Object.values(PasskeyWalletAlgorithm),
		permission: GRANT_PERMISSION_CATALOG.map((entry) => entry.value),
		duration: durationOptions.map(({ value: duration }) => duration),
		transactionLimit: ["1", "10", "unlimited"],
	};
	if (Object.entries(allowed).some(([key, values]) => !values.includes(value[key])))
		throw new TypeError("Choose supported grant options before approving.");
	if (value.keySource !== undefined && value.keySource !== "burner" && value.keySource !== "prf")
		throw new TypeError("Choose a supported signing key source before approving.");
	if (value.keySource === "burner" && (value.signing === "es256" || value.authority !== undefined))
		throw new TypeError(
			"Burner keys require a post-quantum algorithm and cannot use a Solana authority.",
		);
	if (value.keySource === "prf" && value.authority !== undefined)
		throw new TypeError("Passkey-protected keys cannot use a Solana authority.");
	if (value.authority !== undefined) {
		const authority = value.authority;
		if (
			typeof authority !== "object" ||
			authority === null ||
			Array.isArray(authority) ||
			Object.keys(authority).length !== 2 ||
			!Object.hasOwn(authority, "kind") ||
			!("kind" in authority) ||
			authority.kind !== "solana" ||
			!Object.hasOwn(authority, "address") ||
			!("address" in authority) ||
			typeof authority.address !== "string"
		)
			throw new TypeError("Choose a Solana wallet or program authority before approving.");
	}

	if (
		value.permission === "sol-recipient-budget" &&
		value.recipient !== undefined &&
		typeof value.recipient !== "string"
	)
		throw new TypeError("Enter a valid Solana recipient address before approving.");
}

/** New custody restrictions are separate from validation of historical saved requests. */
export function assertNewGrantOptions(options: unknown): asserts options is PlaygroundGrantOptions {
	assertGrantOptions(options);
	if (!options.authority && !options.keySource && options.signing === "es256")
		throw new TypeError(
			"Select Current passkey account to use the existing wallet root authority.",
		);
	if (!options.authority && !options.keySource)
		throw new TypeError("New grants require an explicit burner or passkey-protected key.");
}

/** A protocol-valid policy can still exceed the fixed request shown by the playground. */
export function assertStandardGrantPolicy(
	options: unknown,
	policy: PasskeyWalletPermissionPolicy,
	network: string,
): asserts policy is PasskeyWalletPermissionPolicyV3 {
	assertGrantOptions(options);
	if (!Object.hasOwn(PLAYGROUND_NETWORKS, network))
		throw new TypeError("Choose a supported grant network before approving.");
	const example = createGrantExample(
		options,
		Number(policy.validFrom) * 1000,
		undefined,
		network as PlaygroundNetwork,
	);
	const expected = example.policy;
	if (!expected)
		throw new TypeError(
			options.permission === "identity"
				? "Identity access does not create a program grant."
				: options.permission === "sol-recipient-budget"
					? (example.warning ?? "Enter a valid Solana recipient address before approving.")
					: "This grant is unavailable on the selected network.",
		);
	const actualBytes = encodePasskeyWalletPermissionPolicy(policy);
	const expectedBytes = encodePasskeyWalletPermissionPolicy(expected);
	if (
		actualBytes.length !== expectedBytes.length ||
		actualBytes.some((byte, index) => byte !== expectedBytes[index])
	)
		throw new TypeError(
			"This policy does not match the playground’s fixed permissions. Review a new grant.",
		);
}

/** New token authority requires the catalog's initialized mint on the pinned chain. */
export async function validateGrantMint({
	options,
	network,
	connection,
	signal,
}: {
	options: PlaygroundGrantOptions;
	network: string;
	connection: Pick<Connection, "getAccountInfo">;
	signal: AbortSignal;
}): Promise<void> {
	if (!["token-budget", "sol-usdc-budget", "wrapped-sol-budget"].includes(options.permission))
		return;
	if (!Object.hasOwn(PLAYGROUND_NETWORKS, network))
		throw new TypeError("Choose a supported grant network before approving.");
	const wrapped = options.permission === "wrapped-sol-budget";
	const budget = wrapped ? WRAPPED_SOL_BUDGET : USDC_BUDGET;
	const mint = wrapped ? WRAPPED_SOL_BUDGET.mint : usdcMint(network as PlaygroundNetwork);
	if (!mint) throw new Error("USDC grants are unavailable on this network.");
	signal.throwIfAborted();
	const account = await connection.getAccountInfo(new PublicKey(mint), {
		commitment: "finalized",
	});
	signal.throwIfAborted();
	if (
		!account ||
		account.executable ||
		account.owner.toBase58() !== budget.programAddress ||
		account.data.length !== 82
	)
		throw new Error(
			`The network’s supported ${budget.symbol} mint is unavailable. Review a new grant after it is available.`,
		);
	const data = new DataView(account.data.buffer, account.data.byteOffset, account.data.byteLength);
	if (
		data.getUint32(0, true) > 1 ||
		data.getUint32(46, true) > 1 ||
		account.data[45] !== 1 ||
		account.data[44] !== budget.decimals
	)
		throw new Error(`The network’s supported ${budget.symbol} mint has invalid state or decimals.`);
}

/** Program access is unavailable until that exact chain supplies an executable target. */
export async function validateGrantProgram({
	options,
	network,
	connection,
	signal,
}: {
	options: PlaygroundGrantOptions;
	network: string;
	connection: Pick<Connection, "getAccountInfo">;
	signal: AbortSignal;
}): Promise<void> {
	if (options.permission !== "jupiter-swaps") return;
	if (!Object.hasOwn(PLAYGROUND_NETWORKS, network))
		throw new TypeError("Choose a supported grant network before approving.");
	signal.throwIfAborted();
	const program = await connection.getAccountInfo(new PublicKey(JUPITER_SWAPS.programAddress), {
		commitment: "finalized",
	});
	signal.throwIfAborted();
	if (!program?.executable)
		throw new Error(
			"Jupiter route swaps are unavailable on this network. The Jupiter program must be deployed and executable before approving.",
		);
}
