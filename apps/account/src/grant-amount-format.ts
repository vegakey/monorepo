function unsignedDigits(amount: string | bigint): string {
	const digits = amount.toString();
	if (!/^(0|[1-9][0-9]*)$/.test(digits)) {
		throw new RangeError("Amount must be a canonical unsigned integer");
	}
	return digits;
}

function groupInteger(digits: string): string {
	return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Format an exact unsigned base-unit amount with thousands separators. */
export function formatBaseUnits(amount: string | bigint): string {
	return groupInteger(unsignedDigits(amount));
}

/** Shift base units into an exact decimal amount without rounding. */
export function formatGrantAmount(amount: string | bigint, decimals: number, unit: string): string {
	if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
		throw new RangeError("Decimals must be an integer from 0 to 255");
	}
	const digits = unsignedDigits(amount);
	if (decimals === 0) return `${groupInteger(digits)} ${unit}`;

	const padded = digits.padStart(decimals + 1, "0");
	const integer = padded.slice(0, -decimals);
	const fraction = padded.slice(-decimals).replace(/0+$/, "");
	return `${groupInteger(integer)}${fraction ? `.${fraction}` : ""} ${unit}`;
}

export function formatGrantSol(amount: string | bigint): string {
	return formatGrantAmount(amount, 9, "SOL");
}
