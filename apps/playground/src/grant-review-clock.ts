import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { withFetchProperties } from "./fetch-transport";

const publicGenesis = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
const sysvarOwner = new PublicKey("Sysvar1111111111111111111111111111111111111");

/** Read the selected offline deployment's Clock before presenting the grant window. */
export async function loadLocalnetGrantReviewTime(signal: AbortSignal): Promise<number> {
	const bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
	const response = await fetch("/__vegakey/localnet/config", {
		cache: "no-store",
		signal: bounded,
	});
	if (!response.ok)
		throw new Error("Localnet is unavailable. Start the local program and try again.");
	const config: unknown = await response.json();
	if (!config || typeof config !== "object") throw new Error("Localnet configuration is invalid.");
	const value = config as Record<string, unknown>;
	if (
		value.rpcPath !== "/__vegakey/localnet/rpc" ||
		typeof value.genesisHash !== "string" ||
		typeof value.programAddress !== "string" ||
		publicGenesis.has(value.genesisHash) ||
		new PublicKey(value.genesisHash).toBase58() !== value.genesisHash ||
		new PublicKey(value.programAddress).toBase58() !== value.programAddress
	)
		throw new Error("Use the configured offline Localnet program to create this grant.");
	const connection = new Connection(new URL(value.rpcPath, location.origin).href, {
		commitment: "finalized",
		disableRetryOnRateLimit: true,
		fetch: withFetchProperties((url, init) => fetch(url, { ...init, signal: bounded })),
	});
	bounded.throwIfAborted();
	const result = await connection.getAccountInfoAndContext(SYSVAR_CLOCK_PUBKEY, "finalized");
	const clock = result.value;
	if (!clock || clock.executable || !clock.owner.equals(sysvarOwner) || clock.data.length !== 40)
		throw new Error("Localnet time could not be verified. Try again.");
	const view = new DataView(clock.data.buffer, clock.data.byteOffset, clock.data.byteLength);
	const seconds = view.getBigInt64(32, true);
	const clockSlot = view.getBigUint64(0, true);
	const observedSlot = BigInt(result.context.slot);
	// Surfpool exposes the live Clock while its finalized context trails by up to
	// one 32-slot confirmation window. This reader only accepts the pinned offline chain.
	if (
		clockSlot < observedSlot ||
		clockSlot > observedSlot + 32n ||
		seconds <= 0n ||
		seconds > 8_639_999_913_600n
	)
		throw new Error("Localnet returned an invalid grant time.");
	bounded.throwIfAborted();
	return Number(seconds) * 1000;
}
