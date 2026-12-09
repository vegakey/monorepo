// Test-only native -> SDK interoperability. The binary secret IPC is kept in memory,
// never serialized to JSON, strings or a file. Production generation never enters JS.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { p256 } from "../../packages/sdk/node_modules/@noble/curves/nist.js";
import { ml_dsa44 } from "../../packages/sdk/node_modules/@noble/post-quantum/ml-dsa.js";
import { falcon512padded } from "../../packages/sdk/node_modules/@noble/post-quantum/falcon.js";
import { sha256 } from "../../packages/sdk/node_modules/@noble/hashes/sha2.js";
import { SecretKey } from "../../packages/sdk/node_modules/@blueshift-gg/solana-winternitz/dist/src/hazmat.js";
import { Signature, VerifyingKey } from "../../packages/sdk/node_modules/@blueshift-gg/solana-winternitz/dist/src/index.js";

const nativeRoot = fileURLToPath(new URL("../native/", import.meta.url));
const executable = process.argv[2];
if (!executable) throw new Error("Supply the release interop example binary path (see native/README.md).");
const result = spawnSync(executable, [], { cwd: nativeRoot, maxBuffer: 32_768, encoding: "buffer" });
if (result.status !== 0) throw new Error("Native fixture process failed");
const output = result.stdout;
const message = Uint8Array.from({ length: 69 }, (_, i) => i);
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const requireEqual = (a: Uint8Array, b: Uint8Array) => { if (!equal(a, b)) throw new Error("Native public key mismatch"); };
let offset = 0;
try {
    for (let expected = 1; expected <= 4; expected++) {
        if (offset + 16 > output.length) throw new Error("Truncated fixture");
        const algorithm = output.readUInt32LE(offset), publicSize = output.readUInt32LE(offset + 4);
        const secretSize = output.readUInt32LE(offset + 8), parameterSize = output.readUInt32LE(offset + 12);
        offset += 16;
        const expectedSizes = [[33, 32, 0], [1312, 2560, 0], [897, 1281, 0], [41, 828, 18]][expected - 1]!;
        if (algorithm !== expected || [publicSize, secretSize, parameterSize].some((size, i) => size !== expectedSizes[i]) ||
            offset + publicSize + secretSize + parameterSize > output.length)
            throw new Error("Invalid native fixture sizes");
        const publicKey = output.subarray(offset, offset += publicSize);
        const secretKey = output.subarray(offset, offset += secretSize);
        const parameter = output.subarray(offset, offset += parameterSize);
        let valid = false;
        switch (algorithm) {
            case 1: {
                requireEqual(p256.getPublicKey(secretKey, true), publicKey);
                const signature = p256.sign(message, secretKey, { prehash: true, lowS: true, format: "der" });
                valid = p256.verify(signature, message, publicKey, { prehash: true, lowS: true, format: "der" });
                break;
            }
            case 2: {
                requireEqual(ml_dsa44.getPublicKey(secretKey), publicKey);
                const signature = ml_dsa44.sign(message, secretKey);
                valid = signature.length === 2420 && ml_dsa44.verify(signature, message, publicKey);
                break;
            }
            case 3: {
                requireEqual(falcon512padded.getPublicKey(secretKey), publicKey);
                const signature = falcon512padded.sign(message, secretKey);
                valid = secretKey[0] === 0x59 && publicKey[0] === 9 && signature.length === 666 &&
                    falcon512padded.verify(signature, message, publicKey);
                break;
            }
            case 4: {
                const key = SecretKey.fromSecrets(secretKey, parameter);
                requireEqual(key.verifyingKey().toBytes(), publicKey);
                const domain = new TextEncoder().encode("vegakey-winternitz-delegate-v1");
                // A next key's exact value is not part of keygen compatibility; use a
                // fixed distinct valid-length public key for this one-time proof.
                const next = Uint8Array.from(publicKey); next[0] = next[0]! ^ 1;
                const digest = sha256(Uint8Array.from([...domain, ...message, ...next]));
                const proof = key.signAt(0, digest, (bytes: Uint8Array) => crypto.getRandomValues(bytes)).toBytes();
                VerifyingKey.fromBytes(publicKey).verify(digest, Signature.fromBytes(proof));
                valid = proof.length === 849;
                break;
            }
        }
        if (!valid) throw new Error(`Native key signature failed: ${algorithm}`);
        secretKey.fill(0);
        console.log(`${["es256", "ml-dsa-44", "falcon-512", "winternitz"][algorithm - 1]}: native sizes, SDK public derivation, signing and verification passed`);
    }
    if (offset !== output.length) throw new Error("Trailing fixture data");
} finally { output.fill(0); }
