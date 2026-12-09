export const LOCALNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDC_DECIMALS = 6;
export const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const USDC_MINT_SIZE = 82;

export type UsdcRpc = (method: string, params?: unknown[]) => Promise<unknown>;
export type LocalnetUsdcOptions = { genesisHash: string; mintAuthority: string };
export type VerifyLocalnetUsdcOptions = { genesisHash: string; mintAuthority?: string };

const PUBLIC_GENESIS = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function authorityBytes(address: string): Buffer {
	if (typeof address !== "string" || address.length < 32 || address.length > 44)
		throw new Error("USDC mint authority must be a base58 public key");
	let value = 0n;
	for (const character of address) {
		const digit = ALPHABET.indexOf(character);
		if (digit < 0) throw new Error("USDC mint authority must be a base58 public key");
		value = value * 58n + BigInt(digit);
	}
	const leadingZeros = address.match(/^1*/)?.[0].length ?? 0;
	const hex = value === 0n ? "" : value.toString(16);
	const significant = Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex");
	const bytes = Buffer.concat([Buffer.alloc(leadingZeros), significant]);
	if (bytes.length !== 32) throw new Error("USDC mint authority must be a base58 public key");
	return bytes;
}

function privateGenesis(genesisHash: string): void {
	if (!genesisHash || PUBLIC_GENESIS.has(genesisHash))
		throw new Error("USDC provisioning requires a private localnet genesis");
}

function localBinding(options: LocalnetUsdcOptions): Buffer {
	privateGenesis(options.genesisHash);
	return authorityBytes(options.mintAuthority);
}

async function checkGenesis(rpc: UsdcRpc, expected: string): Promise<void> {
	const actual = await rpc("getGenesisHash");
	if (actual !== expected || PUBLIC_GENESIS.has(actual as string))
		throw new Error("USDC localnet genesis is unavailable or mismatched");
}

// Bracket every ledger read and mutation with the caller's persisted genesis.
async function boundRpc(rpc: UsdcRpc, genesis: string, method: string, params: unknown[]) {
	await checkGenesis(rpc, genesis);
	const result = await rpc(method, params);
	await checkGenesis(rpc, genesis);
	return result;
}

async function mintAccount(
	rpc: UsdcRpc,
	genesis: string,
	commitment: "confirmed" | "finalized" = "confirmed",
): Promise<unknown> {
	const result = await boundRpc(rpc, genesis, "getAccountInfo", [
		LOCALNET_USDC_MINT,
		{ encoding: "base64", commitment },
	]);
	if (!result || typeof result !== "object" || !("value" in result))
		throw new Error("Invalid USDC mint account response");
	if (result.value === undefined) throw new Error("Invalid USDC mint account response");
	return result.value;
}

function validMint(account: unknown, authority?: Buffer): Buffer {
	if (!account || typeof account !== "object") throw new Error("USDC mint is missing");
	const value = account as { owner?: unknown; executable?: unknown; data?: unknown };
	if (value.owner !== SPL_TOKEN_PROGRAM || value.executable !== false)
		throw new Error("Occupied USDC address has invalid token ownership or executable state");
	if (
		!Array.isArray(value.data) ||
		value.data.length !== 2 ||
		value.data[1] !== "base64" ||
		typeof value.data[0] !== "string"
	)
		throw new Error("Occupied USDC address has invalid mint data");
	const bytes = Buffer.from(value.data[0], "base64");
	if (bytes.length !== USDC_MINT_SIZE || bytes.toString("base64") !== value.data[0])
		throw new Error("Occupied USDC address has invalid mint data");
	if (bytes[44] !== USDC_DECIMALS || bytes[45] !== 1 || bytes.readUInt32LE(46) !== 0)
		throw new Error("Occupied USDC address has invalid mint decimals, state or freeze authority");
	if (bytes.readUInt32LE(0) !== 1 || (authority && !bytes.subarray(4, 36).equals(authority)))
		throw new Error("USDC mint authority differs from the configured authority");
	return bytes;
}

/** Verify finalized mint state. Bootstrap owners also pin their persisted authority. */
export async function verifyLocalnetUsdc(
	rpc: UsdcRpc,
	options: VerifyLocalnetUsdcOptions,
): Promise<void> {
	const { genesisHash } = options;
	privateGenesis(genesisHash);
	const authority =
		options.mintAuthority === undefined ? undefined : authorityBytes(options.mintAuthority);
	validMint(await mintAccount(rpc, genesisHash, "finalized"), authority);
}

/**
 * Provision only a missing mint through a private offline Surfpool 1.7.0 RPC.
 * The caller must own bootstrap exclusively: setAccount has no compare-and-set.
 */
export async function ensureLocalnetUsdc(
	rpc: UsdcRpc,
	options: LocalnetUsdcOptions,
): Promise<void> {
	const authority = localBinding(options);
	const { genesisHash } = options;
	const existing = await mintAccount(rpc, genesisHash);
	if (existing !== null) {
		validMint(existing, authority);
		return;
	}
	const rent = await boundRpc(rpc, genesisHash, "getMinimumBalanceForRentExemption", [
		USDC_MINT_SIZE,
		{ commitment: "confirmed" },
	]);
	if (typeof rent !== "number" || !Number.isSafeInteger(rent) || rent <= 0)
		throw new Error("Invalid USDC mint rent minimum");
	// Rent lookup may yield. Recheck occupancy before the privileged write.
	const raced = await mintAccount(rpc, genesisHash);
	if (raced !== null) {
		validMint(raced, authority);
		return;
	}
	const bytes = Buffer.alloc(USDC_MINT_SIZE);
	bytes.writeUInt32LE(1, 0); // COption<Pubkey>::Some(mint authority)
	bytes.set(authority, 4);
	// Supply stays zero. Freeze authority stays COption::None.
	bytes[44] = USDC_DECIMALS;
	bytes[45] = 1;
	// v1.7.0 AccountUpdateExt::expect_hex_data_ext uses hex::decode(data):
	// https://github.com/solana-foundation/surfpool/blob/v1.7.0/crates/core/src/rpc/surfnet_cheatcodes.rs#L91-L94
	await boundRpc(rpc, genesisHash, "surfnet_setAccount", [
		LOCALNET_USDC_MINT,
		{
			lamports: rent,
			owner: SPL_TOKEN_PROGRAM,
			executable: false,
			rentEpoch: 0,
			data: bytes.toString("hex"),
		},
	]);
	const created = await mintAccount(rpc, genesisHash);
	if (
		!validMint(created, authority).equals(bytes) ||
		(created as { lamports?: unknown }).lamports !== rent
	)
		throw new Error("New USDC mint differs from the provisioned account");
}
