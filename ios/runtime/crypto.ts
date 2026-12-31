/** Offline JavaScriptCore facade. Swift owns custody, locking and one-time burn commits.
 * Every message is the exact 69-byte Vega assertion message, not a precomputed digest.
 * ES256 sign returns DER; normalize converts DER to compact low-S wire bytes.
 * Winternitz sign MUST be called only after Swift durably burns the current key.
 */
// Resolve through the SDK installation to share its exact pinned dependencies without
// adding a second JS package/dependency graph to the distributable Swift package.
import { p256 } from "../../packages/sdk/node_modules/@noble/curves/nist.js";
import { sha256 } from "../../packages/sdk/node_modules/@noble/hashes/sha2.js";
import { ml_dsa44 } from "../../packages/sdk/node_modules/@noble/post-quantum/ml-dsa.js";
import { falcon512padded } from "../../packages/sdk/node_modules/@noble/post-quantum/falcon.js";
import { SecretKey } from "../../packages/sdk/node_modules/@blueshift-gg/solana-winternitz/dist/src/hazmat.js";
import { Signature, VerifyingKey } from "../../packages/sdk/node_modules/@blueshift-gg/solana-winternitz/dist/src/index.js";

type Algorithm = "es256" | "ml-dsa-44" | "falcon-512" | "winternitz";
type Input = Record<string, unknown>;
type Result = Record<string, unknown>;
const host = globalThis as unknown as {
	__vegaRandom?: (count: number) => unknown;
	VegaCrypto?: { dispatch(json: string): string };
};
const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
// ASCII constant avoids requiring browser TextEncoder in JavaScriptCore.
const DOMAIN = Uint8Array.from("vegakey-winternitz-delegate-v1", (c) => c.charCodeAt(0));

function bytes(value: unknown, size?: number): Uint8Array {
	if (!Array.isArray(value) || (size !== undefined && value.length !== size) ||
		!value.every((v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 255))
		throw new TypeError("Invalid bytes");
	return Uint8Array.from(value);
}
function fill(target: Uint8Array): void {
	if (!host.__vegaRandom || target.length > 65_536) throw new Error("Randomness unavailable");
	const random = bytes(host.__vegaRandom(target.length), target.length);
	try { target.set(random); } finally { random.fill(0); }
}
// noble's only host crypto dependency is synchronous getRandomValues. No ambient RNG fallback.
Object.defineProperty(globalThis, "crypto", { value: Object.freeze({
	getRandomValues(target: Uint8Array) {
		if (!(target instanceof Uint8Array)) throw new TypeError("Invalid random buffer");
		fill(target);
		return target;
	},
}), configurable: false, writable: false });

function algorithm(value: unknown): Algorithm {
	if (value !== "es256" && value !== "ml-dsa-44" && value !== "falcon-512" && value !== "winternitz")
		throw new TypeError("Unsupported algorithm");
	return value;
}
function join(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
	let offset = 0;
	for (const part of parts) { out.set(part, offset); offset += part.length; }
	return out;
}
function publicKey(kind: Algorithm, value: unknown): Uint8Array {
	const size = { es256: 33, "ml-dsa-44": 1312, "falcon-512": 897, winternitz: 41 }[kind];
	const key = bytes(value, size);
	if (kind === "es256") {
		if (key[0] !== 2 && key[0] !== 3) throw new TypeError("Invalid public key");
		p256.Point.fromBytes(key).assertValidity();
	}
	if (kind === "falcon-512" && key[0] !== 9) throw new TypeError("Invalid public key");
	if (kind === "winternitz" && !key.some(Boolean)) throw new TypeError("Invalid public key");
	return key;
}
function number(value: Uint8Array): bigint {
	let n = 0n;
	for (const byte of value) n = (n << 8n) | BigInt(byte);
	return n;
}
function scalar(n: bigint): Uint8Array {
	if (n <= 0n || n >= ORDER) throw new TypeError("Invalid scalar");
	const out = new Uint8Array(32);
	for (let i = 31; i >= 0; i--) { out[i] = Number(n & 255n); n >>= 8n; }
	return out;
}
function compact(value: Uint8Array): Uint8Array {
	if (value.length !== 64) throw new TypeError("Invalid compact signature");
	const r = number(value.subarray(0, 32));
	const s = number(value.subarray(32));
	return join(scalar(r), scalar(s > ORDER / 2n ? ORDER - s : s));
}
function der(value: Uint8Array): Uint8Array {
	if (value.length < 8 || value.length > 72 || value[0] !== 0x30 || value[1] !== value.length - 2)
		throw new TypeError("Invalid DER signature");
	let offset = 2;
	const read = () => {
		if (value[offset++] !== 2) throw new TypeError("Invalid DER integer");
		const size = value[offset++];
		if (size === undefined || size < 1 || size > 33 || offset + size > value.length)
			throw new TypeError("Invalid DER integer");
		const integer = value.subarray(offset, offset + size);
		offset += size;
		if ((integer[0]! & 128) || (size > 1 && integer[0] === 0 && !(integer[1]! & 128)))
			throw new TypeError("Invalid DER integer");
		const n = number(integer);
		scalar(n); // range check before low-S normalization
		return n;
	};
	const r = read(), s = read();
	if (offset !== value.length) throw new TypeError("Trailing DER bytes");
	return join(scalar(r), scalar(s > ORDER / 2n ? ORDER - s : s));
}
function normalize(kind: Algorithm, signature: Uint8Array): Uint8Array {
	if (kind === "es256") return der(signature);
	if (kind === "ml-dsa-44") {
		if (signature.length !== 2420) throw new TypeError("Invalid ML-DSA signature");
		return signature;
	}
	if (kind === "falcon-512") {
		if (signature.length < 41 || signature.length > 666 || signature[0] !== 0x39)
			throw new TypeError("Invalid Falcon signature");
		const padded = new Uint8Array(666);
		padded.set(signature);
		return padded;
	}
	if (signature.length !== 890) throw new TypeError("Invalid Winternitz proof");
	publicKey(kind, Array.from(signature.subarray(0, 41)));
	return signature;
}
function digest(message: Uint8Array, next: Uint8Array): Uint8Array {
	return sha256(join(DOMAIN, message, next));
}
function derive(kind: Algorithm, secret: Uint8Array, parameter: unknown): Uint8Array {
	if (kind === "es256") return p256.getPublicKey(secret, true);
	if (kind === "ml-dsa-44") return ml_dsa44.getPublicKey(secret);
	if (kind === "falcon-512") return falcon512padded.getPublicKey(secret);
	return SecretKey.fromSecrets(secret, bytes(parameter, 18)).verifyingKey().toBytes();
}
function perform(input: Input): Result {
	const kind = algorithm(input.algorithm);
	if (input.action === "generate") {
		if (kind === "winternitz") {
			const key = SecretKey.generate(fill);
			const secret = key.secrets;
			try { return { publicKey: Array.from(key.verifyingKey().toBytes()),
				secretKey: Array.from(secret), parameter: Array.from(key.parameter) }; }
			finally { secret.fill(0); }
		}
		const pair = kind === "es256" ? p256.keygen() :
			kind === "ml-dsa-44" ? ml_dsa44.keygen() : falcon512padded.keygen();
		try { return { publicKey: Array.from(pair.publicKey), secretKey: Array.from(pair.secretKey) }; }
		finally { pair.secretKey.fill(0); }
	}
	if (input.action === "normalize")
		return { signature: Array.from(normalize(kind, bytes(input.signature))) };
	if (input.action === "publicKey" || input.action === "sign") {
		const secret = bytes(input.secretKey, { es256: 32, "ml-dsa-44": 2560, "falcon-512": 1281, winternitz: 828 }[kind]);
		try {
			if (input.action === "publicKey") return { publicKey: Array.from(derive(kind, secret, input.parameter)) };
			const message = bytes(input.message, 69);
			let signature: Uint8Array;
			if (kind === "es256") signature = p256.sign(message, secret, { prehash: true, lowS: true, format: "der" });
			else if (kind === "ml-dsa-44") signature = ml_dsa44.sign(message, secret);
			else if (kind === "falcon-512") signature = falcon512padded.sign(message, secret);
			else {
				const next = publicKey(kind, input.nextPublicKey);
				const key = SecretKey.fromSecrets(secret, bytes(input.parameter, 18));
				const current = key.verifyingKey().toBytes();
				if (next.every((v, i) => v === current[i])) throw new TypeError("Successor must change");
				signature = join(next, key.signAt(0, digest(message, next), fill).toBytes());
			}
			return { signature: Array.from(signature) };
		} finally { secret.fill(0); }
	}
	if (input.action === "verify") {
		const message = bytes(input.message, 69);
		const key = publicKey(kind, input.publicKey);
		const signature = bytes(input.signature);
		let valid = false;
		try {
			if (kind === "es256") {
				// Accept the original DER assertion or normalized compact wire signature.
				try { valid = p256.verify(der(signature), message, key, { prehash: true, lowS: true, format: "compact" }); }
				catch { /* compact is checked independently below */ }
				if (!valid && signature.length === 64)
					valid = p256.verify(compact(signature), message, key, { prehash: true, lowS: true, format: "compact" });
			} else if (kind === "ml-dsa-44") valid = ml_dsa44.verify(normalize(kind, signature), message, key);
			else if (kind === "falcon-512") valid = falcon512padded.verify(normalize(kind, signature), message, key);
			else {
				const proof = normalize(kind, signature), next = proof.subarray(0, 41);
				VerifyingKey.fromBytes(key).verify(digest(message, next), Signature.fromBytes(proof.subarray(41)));
				valid = true;
			}
		} catch { valid = false; }
		return { valid };
	}
	throw new TypeError("Unsupported action");
}

host.VegaCrypto = Object.freeze({
	dispatch(json: string): string {
		try {
			const input: unknown = JSON.parse(json);
			if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Invalid request");
			return JSON.stringify({ ok: true, result: perform(input as Input) });
		} catch {
			// Exception messages and caller input can contain secrets; never expose them.
			return JSON.stringify({ ok: false, error: { code: "INVALID_INPUT" } });
		}
	},
});
