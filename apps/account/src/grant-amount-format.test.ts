import { describe, expect, it } from "vitest";
import { formatBaseUnits, formatGrantAmount, formatGrantSol } from "./grant-amount-format";

describe("grant amount formatting", () => {
	it.each([
		["1", "0.000000001 SOL"],
		[1_000_000_000n, "1 SOL"],
		["1000000001", "1.000000001 SOL"],
		["0", "0 SOL"],
	])("formats %s lamports exactly", (amount, expected) => {
		expect(formatGrantSol(amount)).toBe(expected);
	});

	it("shifts token decimals and trims only fractional trailing zeros", () => {
		expect(formatGrantAmount("100000000", 6, "tokens")).toBe("100 tokens");
		expect(formatGrantAmount(7_654_321n, 6, "tokens")).toBe("7.654321 tokens");
		expect(formatGrantAmount("1234500", 6, "tokens")).toBe("1.2345 tokens");
		expect(formatGrantAmount(0n, 6, "tokens")).toBe("0 tokens");
	});

	it("preserves every digit of u64 amounts above the safe Number range", () => {
		const maximum = "18446744073709551615";
		expect(formatBaseUnits(maximum)).toBe("18,446,744,073,709,551,615");
		expect(formatBaseUnits(BigInt(maximum))).toBe("18,446,744,073,709,551,615");
		expect(formatGrantSol(maximum)).toBe("18,446,744,073.709551615 SOL");
		expect(formatGrantAmount(maximum, 6, "tokens")).toBe("18,446,744,073,709.551615 tokens");
	});

	it("supports zero decimals and the maximum decimal count", () => {
		expect(formatGrantAmount("1234567", 0, "tokens")).toBe("1,234,567 tokens");
		expect(formatGrantAmount("1", 255, "tokens")).toBe(`0.${"0".repeat(254)}1 tokens`);
		expect(formatGrantAmount(`1${"0".repeat(255)}`, 255, "tokens")).toBe("1 tokens");
		expect(formatGrantAmount("0", 255, "tokens")).toBe("0 tokens");
	});

	it("groups base units including zero and thousands boundaries", () => {
		expect(formatBaseUnits(0n)).toBe("0");
		expect(formatBaseUnits("999")).toBe("999");
		expect(formatBaseUnits("1000")).toBe("1,000");
	});

	it.each([-1, 256, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects invalid decimals %s",
		(decimals) => {
			expect(() => formatGrantAmount("1", decimals, "tokens")).toThrow(RangeError);
		},
	);

	it.each(["-1", "01", "", "+1", "1.0", " 1", "1\n", -1n])(
		"rejects noncanonical or negative amount %s",
		(amount) => {
			expect(() => formatBaseUnits(amount)).toThrow(RangeError);
			expect(() => formatGrantAmount(amount, 6, "tokens")).toThrow(RangeError);
		},
	);
});
