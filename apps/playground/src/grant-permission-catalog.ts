import type { PlaygroundNetwork } from "../network-environment";

/** Fixed playground requests. Changing a label must never change the authority it describes. */
export const GRANT_PERMISSION_CATALOG = [
	{ value: "identity", label: "Identity only" },
	{ value: "sol-budget", label: "SOL budget" },
	{ value: "token-budget", label: "USDC budget" },
	{ value: "sol-usdc-budget", label: "SOL + USDC budget" },
	{ value: "wrapped-sol-budget", label: "Wrapped SOL budget" },
	{ value: "sol-recipient-budget", label: "10 SOL to one recipient" },
	{ value: "sol-incinerator-unlimited", label: "Unlimited SOL to incinerator" },
	{ value: "jupiter-swaps", label: "Jupiter route swaps" },
] as const;

export type GrantPermission = (typeof GRANT_PERMISSION_CATALOG)[number]["value"];

export const SOL_BUDGET = Object.freeze({ amount: "1", label: "1 SOL" });

// Circle's canonical addresses: https://developers.circle.com/stablecoins/usdc-contract-addresses
// Localnet deployment provisions a test mint at the same address.
export const USDC_BUDGET = Object.freeze({
	symbol: "USDC",
	amount: "100",
	decimals: 6,
	totalRawAmount: 100_000_000n,
	program: "spl-token" as const,
	programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
	mints: Object.freeze({
		mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
		localnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
		devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
		testnet: null,
	}),
});

export function usdcMint(network: PlaygroundNetwork): string | null {
	return USDC_BUDGET.mints[network];
}

// Canonical classic native mint, pinned by programs/vega/src/permissions/assets.rs.
export const WRAPPED_SOL_BUDGET = Object.freeze({
	symbol: "wrapped SOL",
	amount: "1",
	decimals: 9,
	totalRawAmount: 1_000_000_000n,
	program: "spl-token" as const,
	programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
	mint: "So11111111111111111111111111111111111111112",
});

// Pinned primary source: https://github.com/jup-ag/jupiter-cpi/tree/12bc5f67b94a2c3edc74d6e721a19442124a0bad
// src/lib.rs declares the program; idl.json defines route and sharedAccountsRoute.
// Prefixes are the first eight bytes of SHA256(global:route/global:shared_accounts_route).
export const JUPITER_SWAPS = Object.freeze({
	programAddress: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
	instructions: Object.freeze([
		Object.freeze({ name: "route", prefix: Object.freeze([229, 23, 203, 151, 122, 227, 173, 42]) }),
		Object.freeze({
			name: "shared_accounts_route",
			prefix: Object.freeze([193, 32, 155, 51, 65, 214, 156, 129]),
		}),
	]),
	warning: "No spending or output cap. Routes can call other programs.",
});
