/** Offline regression checks: bun ios/scripts/verify-crypto.ts. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { p256 } from "../../packages/sdk/node_modules/@noble/curves/nist.js";
import { ml_dsa44 } from "../../packages/sdk/node_modules/@noble/post-quantum/ml-dsa.js";
import { falcon512padded } from "../../packages/sdk/node_modules/@noble/post-quantum/falcon.js";
import { sha256 } from "../../packages/sdk/node_modules/@noble/hashes/sha2.js";
import { Signature, VerifyingKey } from "../../packages/sdk/node_modules/@blueshift-gg/solana-winternitz/dist/src/index.js";

const source = readFileSync(new URL("../Sources/Vegakey/Resources/crypto.js", import.meta.url), "utf8");
const context = createContext({ __vegaRandom: (count: number) => Array.from(randomBytes(count)) });
// Exercise the older JavaScriptCore dependency paths; do not inherit browser crypto/encoding.
runInContext("Uint8Array.fromHex=undefined; Uint8Array.prototype.toHex=undefined;", context);
runInContext(source, context);
type Input = Record<string, unknown>;
type Result = { publicKey?: number[]; secretKey?: number[]; parameter?: number[]; signature?: number[]; valid?: boolean };
function raw(input: unknown): { ok: boolean; result?: Result; error?: { code: string } } {
	return JSON.parse(context.VegaCrypto.dispatch(JSON.stringify(input)));
}
function call(input: Input): Result {
	const output = raw(input);
	assert.equal(output.ok, true, `Rejected ${input.action}/${input.algorithm}`);
	assert.ok(output.result);
	return output.result;
}
const message = Array.from({ length: 69 }, (_, i) => i);
const sizes = {
	es256: [33, 32, 64], "ml-dsa-44": [1312, 2560, 2420],
	"falcon-512": [897, 1281, 666], winternitz: [41, 828, 890],
} as const;
for (const algorithm of Object.keys(sizes) as (keyof typeof sizes)[]) {
	const key = call({ action: "generate", algorithm });
	assert.equal(key.publicKey!.length, sizes[algorithm][0]);
	assert.equal(key.secretKey!.length, sizes[algorithm][1]);
	if (algorithm === "winternitz") assert.equal(key.parameter!.length, 18);
	assert.deepEqual(call({ action: "publicKey", algorithm, ...key }).publicKey, key.publicKey);
	const nextPublicKey = algorithm === "winternitz" ? call({ action: "generate", algorithm }).publicKey : undefined;
	const signing = { action: "sign", algorithm, ...key, message, nextPublicKey };
	const signature = call(signing).signature!;
	const wire = call({ action: "normalize", algorithm, signature }).signature!;
	assert.equal(wire.length, sizes[algorithm][2]);
	const verify = { action: "verify", algorithm, message, publicKey: key.publicKey, signature };
	assert.equal(call(verify).valid, true);
	assert.equal(call({ ...verify, signature: wire }).valid, true);
	const changed = message.slice(); changed[0]! ^= 1;
	assert.equal(call({ ...verify, message: changed }).valid, false);
	const corrupted = signature.slice(); corrupted[corrupted.length - 1]! ^= 1;
	assert.equal(call({ ...verify, signature: corrupted }).valid, false);
	assert.equal(raw({ ...signing, message: message.slice(1) }).ok, false);
	const sig = Uint8Array.from(signature), msg = Uint8Array.from(message), pk = Uint8Array.from(key.publicKey!);
	if (algorithm === "es256") assert.ok(p256.verify(sig, msg, pk, { format: "der", prehash: true }));
	else if (algorithm === "ml-dsa-44") assert.ok(ml_dsa44.verify(sig, msg, pk));
	else if (algorithm === "falcon-512") assert.ok(falcon512padded.verify(sig, msg, pk));
	else {
		const domain = Uint8Array.from("vegakey-winternitz-delegate-v1", (c) => c.charCodeAt(0));
		const digest = sha256(Uint8Array.from([...domain, ...msg, ...sig.subarray(0, 41)]));
		VerifyingKey.fromBytes(pk).verify(digest, Signature.fromBytes(sig.subarray(41)));
		assert.equal(raw({ ...signing, nextPublicKey: key.publicKey }).ok, false);
	}
	console.log(`${algorithm}: generation, derivation, signatures, normalization and tamper checks passed`);
}

for (const input of [null, [], {}, { action: "generate", algorithm: "unknown" },
	{ action: "normalize", algorithm: "es256", signature: [48, 6, 2, 1, 0, 2, 1, 1] },
	{ action: "normalize", algorithm: "es256", signature: [48, 7, 2, 2, 0, 1, 2, 1, 1] },
	{ action: "normalize", algorithm: "falcon-512", signature: new Array(667).fill(57) },
	{ action: "normalize", algorithm: "winternitz", signature: new Array(890).fill(0) },
]) assert.deepEqual(raw(input), { ok: false, error: { code: "INVALID_INPUT" } });

for (const randomness of [undefined, () => [0], () => new Array(32).fill(256)]) {
	const isolated = createContext(randomness ? { __vegaRandom: randomness } : {});
	runInContext(source, isolated);
	assert.deepEqual(JSON.parse(isolated.VegaCrypto.dispatch(JSON.stringify({ action: "generate", algorithm: "es256" }))),
		{ ok: false, error: { code: "INVALID_INPUT" } });
}
console.log("Invalid inputs, strict DER, proof bounds and fail-closed randomness passed");
