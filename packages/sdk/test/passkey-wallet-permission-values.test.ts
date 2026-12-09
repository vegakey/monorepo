// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	days,
	expiresIn,
	formatSol,
	formatTokenUnits,
	hours,
	lamports,
	minutes,
	now,
	rawAmount,
	seconds,
	sol,
	tokenUnits,
	unixTime,
	type PermissionIntegerInput,
} from "../src/passkey-wallet/permission-values";

const U64_MAX = (1n << 64n) - 1n;
const I64_MAX = (1n << 63n) - 1n;
const input = (value: unknown) => value as PermissionIntegerInput;

afterEach(() => vi.useRealTimers());

describe("exact amount display", () => {
	it("formats SOL and token balances without floating point loss or rounding", () => {
		expect(formatSol(1n)).toBe("0.000000001");
		expect(formatSol(sol("1.25"))).toBe("1.25");
		expect(formatSol(U64_MAX)).toBe("18446744073.709551615");
		expect(formatTokenUnits("0001234000", 6)).toBe("1.234");
		expect(formatTokenUnits(42, 0)).toBe("42");
		expect(formatTokenUnits(0n, 255)).toBe("0");
	});
	it("round trips exact base units for every supported mint precision", () => {
		for (let decimals = 0; decimals <= 255; decimals++) {
			for (const amount of [0n, 1n, 10n, 123456789n, 9007199254740993n, U64_MAX])
				expect(tokenUnits(formatTokenUnits(amount, decimals), decimals)).toBe(amount);
		}
	});
	it("rejects invalid precision and lossy, negative or oversized raw amounts", () => {
		for (const decimals of [-1, 0.5, 256, NaN, Infinity])
			expect(() => formatTokenUnits(1n, decimals)).toThrow(TypeError);
		for (const amount of [-1n, U64_MAX + 1n, Number.MAX_SAFE_INTEGER + 1, "1.5", "1e9"])
			expect(() => formatSol(amount)).toThrow(TypeError);
	});
});

describe("permission integer amounts", () => {
	it.each([rawAmount, lamports])("accepts exact unsigned u64 integers with %s", (convert) => {
		expect(convert(0)).toBe(0n);
		expect(convert("00042")).toBe(42n);
		expect(convert(42n)).toBe(42n);
		expect(convert(Number.MAX_SAFE_INTEGER)).toBe(BigInt(Number.MAX_SAFE_INTEGER));
		expect(convert(U64_MAX)).toBe(U64_MAX);
		expect(convert(U64_MAX.toString())).toBe(U64_MAX);
	});
	it.each([rawAmount, lamports])("rejects lossy or invalid integer amounts with %s", (convert) => {
		for (const value of [
			U64_MAX + 1n,
			(U64_MAX + 1n).toString(),
			Number.MAX_SAFE_INTEGER + 1,
			-1,
			-1n,
			"-1",
			0.5,
			"0.5",
			"1e3",
			"+1",
			" 1",
			"1 ",
			"",
			"0x10",
			NaN,
			Infinity,
			-Infinity,
			null,
			undefined,
			true,
			{},
			[],
		])
			expect(() => convert(input(value)), String(value)).toThrow(TypeError);
	});
});

describe("exact decimal amounts", () => {
	it("converts numeric fractions and scientific numeric literals without float multiplication", () => {
		expect(sol(1)).toBe(sol("1"));
		expect(sol(1n)).toBe(sol("1"));
		expect(sol(0.29)).toBe(290_000_000n);
		expect(sol(1e-9)).toBe(1n);
		expect(sol(1.1e-7)).toBe(110n);
		expect(tokenUnits(1e-20, 20)).toBe(1n);
		expect(tokenUnits(0.00000012, 8)).toBe(12n);
	});
	it("preserves exact large strings and checks the actual u64 boundary", () => {
		expect(sol("18446744073.709551615")).toBe(U64_MAX);
		expect(() => sol("18446744073.709551616")).toThrow(TypeError);
		expect(tokenUnits(U64_MAX.toString(), 0)).toBe(U64_MAX);
		expect(tokenUnits("9007199254740993", 0)).toBe(9_007_199_254_740_993n);
		expect(() => tokenUnits(Number("9007199254740993"), 0)).toThrow(/safe integer part/);
		expect(tokenUnits(Number.MAX_SAFE_INTEGER, 0)).toBe(9_007_199_254_740_991n);
	});
	it("accepts exact trailing zeros but never rounds fractional base units", () => {
		expect(sol("1.0000000000")).toBe(sol(1));
		expect(tokenUnits("42.000", 0)).toBe(42n);
		expect(tokenUnits("0000.000", 255)).toBe(0n);
		expect(() => sol("0.0000000001")).toThrow(/fractional base units/);
		expect(() => sol(1e-10)).toThrow(/fractional base units/);
		expect(() => sol(0.1 + 0.2)).toThrow(/fractional base units/);
		expect(() => tokenUnits("1.01", 1)).toThrow(/fractional base units/);
	});
	it("supports the full mint decimals byte without allowing an oversized raw amount", () => {
		expect(tokenUnits(`0.${"0".repeat(254)}1`, 255)).toBe(1n);
		expect(() => tokenUnits(1, 255)).toThrow(TypeError);
		for (const decimals of [-1, 256, 1.5, NaN, Infinity, null, undefined, "9"])
			expect(() => tokenUnits(1, decimals as number)).toThrow(TypeError);
	});
	it("rejects non-decimal syntax, invalid values and unsafe number integer parts", () => {
		for (const value of [
			null,
			undefined,
			true,
			{},
			[],
			-1,
			-1n,
			"-1",
			"",
			"+1",
			" 1",
			"1 ",
			"1e-9",
			"1E3",
			"0x10",
			".5",
			"1.",
			"1_000",
			NaN,
			Infinity,
			-Infinity,
			Number.MAX_SAFE_INTEGER + 1,
		])
			expect(() => sol(input(value)), String(value)).toThrow(TypeError);
	});
});

describe("permission Unix time", () => {
	it("treats numeric inputs as seconds and preserves the i64 boundary", () => {
		expect(unixTime(0)).toBe(0n);
		expect(unixTime("42")).toBe(42n);
		expect(unixTime(42n)).toBe(42n);
		expect(unixTime(Number.MAX_SAFE_INTEGER)).toBe(BigInt(Number.MAX_SAFE_INTEGER));
		expect(unixTime(I64_MAX.toString())).toBe(I64_MAX);
		expect(() => unixTime(I64_MAX + 1n)).toThrow(TypeError);
	});
	it("converts dates and timezone-qualified ISO timestamps to whole seconds", () => {
		const date = new Date("2028-02-29T12:34:56.987Z");
		const expected = BigInt(Math.floor(date.getTime() / 1000));
		expect(unixTime(date)).toBe(expected);
		expect(unixTime(date.toISOString())).toBe(expected);
		expect(unixTime("2028-02-29T14:34:56.987+02:00")).toBe(expected);
		expect(unixTime("2028-02-29T10:34:56.987-02:00")).toBe(expected);
		expect(unixTime("1970-01-01T00:00:00.999999Z")).toBe(0n);
		expect(unixTime(new Date(0))).toBe(0n);
	});
	it("rejects invalid dates, calendar rollover and host-dependent date strings", () => {
		for (const value of [
			new Date(NaN),
			new Date(-1),
			"1969-12-31T23:59:59.999Z",
			"not a date",
			"2027-02-29T00:00:00Z",
			"2028-02-30T00:00:00Z",
			"2028-04-31T00:00:00Z",
			"2028-00-01T00:00:00Z",
			"2028-13-01T00:00:00Z",
			"2028-01-00T00:00:00Z",
			"2028-01-01T24:00:00Z",
			"2028-01-01T00:60:00Z",
			"2028-01-01T00:00:60Z",
			"2028-01-01T00:00:00+24:00",
			"2028-01-01T00:00:00+00:60",
			"2028-01-01T00:00:00",
			"2028-01-01",
			"+999999-01-01T00:00:00Z",
		])
			expect(() => unixTime(value), String(value)).toThrow(TypeError);
	});
	it("rejects null, missing, fractional, negative and unsafe Unix second inputs", () => {
		for (const value of [
			null,
			undefined,
			true,
			{},
			[],
			-1n,
			-1,
			"-1",
			1.5,
			"1.5",
			NaN,
			Infinity,
			Number.MAX_SAFE_INTEGER + 1,
		])
			expect(() => unixTime(input(value)), String(value)).toThrow(TypeError);
	});
	it("now reads the clock in whole seconds", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2028-02-29T12:34:56.987Z"));
		expect(now()).toBe(unixTime("2028-02-29T12:34:56Z"));
	});
});

describe("permission durations and expiry", () => {
	it.each([
		[seconds, 1n],
		[minutes, 60n],
		[hours, 3600n],
		[days, 86400n],
	] as const)(
		"converts integer durations and checks both sides of the i64 boundary with %s",
		(convert, multiplier) => {
			const largest = I64_MAX / multiplier;
			expect(convert(0)).toBe(0n);
			expect(convert(2)).toBe(2n * multiplier);
			expect(convert("2")).toBe(2n * multiplier);
			expect(convert(largest)).toBe(largest * multiplier);
			expect(() => convert(largest + 1n)).toThrow(TypeError);
			for (const value of [
				null,
				undefined,
				-1,
				-1n,
				"-1",
				0.5,
				"0.5",
				"1e2",
				NaN,
				Infinity,
				Number.MAX_SAFE_INTEGER + 1,
			])
				expect(() => convert(input(value)), String(value)).toThrow(TypeError);
		},
	);
	it("adds to an explicit timestamp deterministically and rejects overflow", () => {
		const from = unixTime("2028-02-29T12:34:56Z");
		expect(expiresIn(hours(1), from)).toBe(unixTime("2028-02-29T13:34:56Z"));
		expect(expiresIn("0", I64_MAX)).toBe(I64_MAX);
		expect(expiresIn(1, I64_MAX - 1n)).toBe(I64_MAX);
		expect(() => expiresIn(1, I64_MAX)).toThrow(TypeError);
		expect(() => expiresIn(I64_MAX + 1n, 0)).toThrow(TypeError);
	});
	it("uses the clock only for the optional default and rejects null in either position", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2028-02-29T12:34:56Z"));
		expect(expiresIn(minutes(5))).toBe(unixTime("2028-02-29T12:39:56Z"));
		expect(expiresIn(0, undefined)).toBe(now());
		for (const value of [null, undefined, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])
			expect(() => expiresIn(input(value), 0)).toThrow(TypeError);
		for (const value of [null, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, "2028-02-29T12:34:56Z"])
			expect(() => expiresIn(0, input(value))).toThrow(TypeError);
	});
});
