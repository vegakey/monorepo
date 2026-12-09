/** Byte helpers are deliberately independent of Solana and signing libraries. */
export function bytes(value: Uint8Array, length: number | undefined, name: string): Uint8Array {
	if (!(value instanceof Uint8Array) || (length !== undefined && value.length !== length)) {
		throw new TypeError(
			`${name} must be a Uint8Array${length === undefined ? "" : ` of ${length} bytes`}`,
		);
	}
	return new Uint8Array(value);
}

export function boundedBytes(
	value: Uint8Array,
	min: number,
	max: number,
	name: string,
): Uint8Array {
	if (!(value instanceof Uint8Array)) throw new TypeError(`${name} must be a Uint8Array`);
	if (value.length < min || value.length > max)
		throw new RangeError(`${name} length must be ${min}..${max}`);
	return new Uint8Array(value);
}

export function integer(value: number, max: number, name: string): number {
	if (!Number.isSafeInteger(value) || value < 0 || value > max)
		throw new RangeError(`${name} is out of range`);
	return value;
}

export function u64(value: bigint, name: string): Uint8Array {
	if (typeof value !== "bigint" || value < 0n || value > 0xffffffffffffffffn)
		throw new RangeError(`${name} must fit u64`);
	const out = new Uint8Array(8);
	new DataView(out.buffer).setBigUint64(0, value, true);
	return out;
}

export function u32(value: number, name: string): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, integer(value, 0xffffffff, name), true);
	return out;
}

export function u16(value: number, name: string): Uint8Array {
	const out = new Uint8Array(2);
	new DataView(out.buffer).setUint16(0, integer(value, 0xffff, name), true);
	return out;
}

export function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

export function equal(left: Uint8Array, right: Uint8Array): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

export async function sha256(value: Uint8Array): Promise<Uint8Array> {
	// Snapshot before awaiting WebCrypto so caller-owned storage cannot change the digest.
	const copy = new Uint8Array(value);
	return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", copy));
}

export function base64url(value: Uint8Array): string {
	let binary = "";
	for (const byte of value) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
