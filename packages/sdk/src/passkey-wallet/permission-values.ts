import type { PublicKey } from "@solana/web3.js";
import { bytes } from "./bytes";

/** Public address inputs become copied 32-byte canonical addresses. */
export type PermissionAddressInput = PublicKey | string | Uint8Array;

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decodeAddress(value: string): Uint8Array {
	if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))
		throw new TypeError("Permission address must be a base58 public key");
	let number = 0n;
	for (const char of value) number = number * 58n + BigInt(BASE58.indexOf(char));
	let leadingZeros = 0;
	for (const char of value) {
		if (char !== "1") break;
		leadingZeros++;
	}
	const result = new Uint8Array(32);
	let offset = result.length;
	while (number && offset > 0) {
		result[--offset] = Number(number & 255n);
		number >>= 8n;
	}
	if (number !== 0n || leadingZeros !== offset)
		throw new TypeError("Permission address must encode exactly 32 bytes");
	return result;
}

export function normalizePermissionAddress(value: PermissionAddressInput): Uint8Array {
	if (value instanceof Uint8Array) return bytes(value, 32, "Permission address");
	if (typeof value === "string") return decodeAddress(value);
	if (value && typeof value === "object" && typeof value.toBytes === "function")
		return bytes(value.toBytes(), 32, "Permission address");
	throw new TypeError(
		"Permission address must be a PublicKey, base58 string or 32-byte Uint8Array",
	);
}

/** Integer inputs accept safe JavaScript numbers or exact decimal strings and bigints. */
export type PermissionIntegerInput = bigint | number | string;

const U64_MAX = (1n << 64n) - 1n;
const I64_MAX = (1n << 63n) - 1n;

function fail(message: string): never {
	throw new TypeError(message);
}

function bounded(value: bigint, maximum: bigint, name: string): bigint {
	if (value < 0n || value > maximum) fail(`${name} is outside its unsigned range`);
	return value;
}

function integer(value: PermissionIntegerInput, maximum: bigint, name: string): bigint {
	let result: bigint;
	if (typeof value === "bigint") result = value;
	else if (typeof value === "number") {
		if (!Number.isSafeInteger(value)) fail(`${name} must be a safe integer number`);
		result = BigInt(value);
	} else if (typeof value === "string" && /^\d+$/.test(value)) result = BigInt(value);
	else fail(`${name} must be an unsigned decimal integer`);
	return bounded(result, maximum, name);
}

/** Raw token base units. Use a string for values beyond JavaScript's safe integer range. */
export function rawAmount(value: PermissionIntegerInput): bigint {
	return integer(value, U64_MAX, "Raw amount");
}

/** Exact integer lamports. Use sol() when specifying an amount in SOL. */
export function lamports(value: PermissionIntegerInput): bigint {
	return rawAmount(value);
}

/**
 * Convert decimal token units to raw u64 base units without rounding.
 * Read decimals from the mint. Strings preserve large amounts exactly and use
 * plain decimal notation, without signs, spaces or exponent notation. Numbers
 * use their shortest decimal representation and must have a safe integer part.
 */
export function tokenUnits(value: number | string | bigint, decimals: number): bigint {
	if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255)
		fail("Mint decimals must be an integer from 0 to 255");
	let text: string;
	let exponent = 0;
	if (typeof value === "number") {
		if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.trunc(value)))
			fail(
				"Amount must be finite, nonnegative and have a safe integer part; use a string for large amounts",
			);
		const parts = value.toString().split("e");
		text = parts[0]!;
		if (parts[1] !== undefined) exponent = Number(parts[1]);
	} else if (typeof value === "bigint" || typeof value === "string") text = value.toString();
	else fail("Amount must be a number, plain decimal string or bigint");
	if (!/^\d+(?:\.\d+)?$/.test(text)) fail("Amount must use unsigned plain decimal notation");
	const [whole, fraction = ""] = text.split(".");
	let digits = `${whole}${fraction}`.replace(/^0+/, "");
	if (!digits) return 0n;
	let scale = decimals + exponent - fraction.length;
	// Extra zero fractional digits do not require rounding.
	while (scale < 0 && digits.endsWith("0")) {
		digits = digits.slice(0, -1);
		scale++;
	}
	if (scale < 0) fail("Amount has fractional base units");
	// A u64 has at most 20 decimal digits. Check before allocating a large power.
	if (digits.length + scale > 20) fail("Raw amount is outside its unsigned range");
	return bounded(BigInt(digits) * 10n ** BigInt(scale), U64_MAX, "Raw amount");
}

/** Exact decimal SOL to lamports. Use a plain decimal string to preserve large values. */
export function sol(value: number | string | bigint): bigint {
	return tokenUnits(value, 9);
}

/**
 * Format raw u64 token units as an exact decimal string, without rounding,
 * grouping or a currency suffix. Read decimals from the mint. Trailing
 * fractional zeros are omitted; tokenUnits(result, decimals) restores the input.
 */
export function formatTokenUnits(value: PermissionIntegerInput, decimals: number): string {
	if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255)
		fail("Mint decimals must be an integer from 0 to 255");
	const digits = rawAmount(value).toString();
	if (decimals === 0) return digits;
	const padded = digits.padStart(decimals + 1, "0");
	const whole = padded.slice(0, -decimals);
	const fraction = padded.slice(-decimals).replace(/0+$/, "");
	return fraction ? `${whole}.${fraction}` : whole;
}

/** Format integer lamports as exact decimal SOL, without a currency suffix. */
export function formatSol(value: PermissionIntegerInput): string {
	return formatTokenUnits(value, 9);
}

/** Current Unix time in whole seconds. */
export function now(): bigint {
	return unixTime(new Date());
}

function isoMilliseconds(value: string): number {
	// An explicit zone keeps conversion independent of the host's local timezone.
	const match =
		/^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(
			value,
		);
	if (!match) fail("Time must be Unix seconds or an ISO timestamp with a timezone");
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	const zone = match[7]!;
	if (
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > daysInMonth[month - 1]! ||
		Number(match[4]) > 23 ||
		Number(match[5]) > 59 ||
		Number(match[6]) > 59 ||
		(zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59))
	)
		fail("Invalid ISO timestamp");
	return Date.parse(value);
}

/**
 * Convert a Date or ISO timestamp with a timezone to whole Unix seconds.
 * Integer inputs already mean seconds. Fractional Date/ISO seconds round down.
 * Permission times must be nonnegative and fit an i64.
 */
export function unixTime(value: Date | PermissionIntegerInput): bigint {
	if (value instanceof Date || (typeof value === "string" && !/^\d+$/.test(value))) {
		const milliseconds = value instanceof Date ? value.getTime() : isoMilliseconds(value);
		if (!Number.isFinite(milliseconds)) fail("Invalid date");
		return integer(Math.floor(milliseconds / 1000), I64_MAX, "Unix time");
	}
	return integer(value, I64_MAX, "Unix time");
}

/** A nonnegative integer duration in seconds, bounded by i64. */
export function seconds(value: PermissionIntegerInput): bigint {
	return integer(value, I64_MAX, "Duration");
}

/** A nonnegative integer duration in minutes, converted to i64 seconds. */
export function minutes(value: PermissionIntegerInput): bigint {
	return bounded(seconds(value) * 60n, I64_MAX, "Duration");
}

/** A nonnegative integer duration in hours, converted to i64 seconds. */
export function hours(value: PermissionIntegerInput): bigint {
	return bounded(seconds(value) * 3600n, I64_MAX, "Duration");
}

/** A nonnegative integer duration in days, converted to i64 seconds. */
export function days(value: PermissionIntegerInput): bigint {
	return bounded(seconds(value) * 86400n, I64_MAX, "Duration");
}

/** Add integer duration seconds to Unix seconds, using now() only when from is omitted. */
export function expiresIn(duration: PermissionIntegerInput, from?: PermissionIntegerInput): bigint {
	return bounded(
		seconds(duration) + (from === undefined ? now() : integer(from, I64_MAX, "Unix time")),
		I64_MAX,
		"Expiry",
	);
}
