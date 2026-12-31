// Reads public fixtures emitted by the actual Swift/JavaScriptCore tests, then checks them
// with the TypeScript SDK's algorithm implementations and normalization contracts.
import { readFileSync } from "node:fs";
import { p256 } from "../../packages/sdk/node_modules/@noble/curves/nist.js";
import { ml_dsa44 } from "../../packages/sdk/node_modules/@noble/post-quantum/ml-dsa.js";
import { falcon512padded } from "../../packages/sdk/node_modules/@noble/post-quantum/falcon.js";
import { sha256 } from "../../packages/sdk/node_modules/@noble/hashes/sha2.js";
import { Signature, VerifyingKey } from "../../packages/sdk/node_modules/@blueshift-gg/solana-winternitz/dist/src/index.js";
import { getPasskeyWalletAlgorithmAdapter } from "../../packages/sdk/src/passkey-wallet.ts";

const path = process.argv[2];
if (!path) throw new Error("Supply VEGA_SIGNATURE_FIXTURE_PATH output from swift test.");
const fixtures = JSON.parse(readFileSync(path, "utf8"));
if (!Array.isArray(fixtures) || fixtures.length !== 4) throw new Error("Four algorithm fixtures required.");
for (const fixture of fixtures) {
	const message = Uint8Array.from(fixture.message), key = Uint8Array.from(fixture.publicKey);
	const signature = Uint8Array.from(fixture.signature);
	let valid = false;
	switch (fixture.algorithm) {
		case "es256": valid = p256.verify(signature, message, key, { prehash: true, lowS: false, format: "der" }); break;
		case "ml-dsa-44": valid = ml_dsa44.verify(signature, message, key); break;
		case "falcon-512": valid = falcon512padded.verify(signature, message, key); break;
		case "winternitz": {
			const domain = new TextEncoder().encode("vegakey-winternitz-delegate-v1");
			const digest = sha256(new Uint8Array([...domain, ...message, ...signature.subarray(0, 41)]));
			VerifyingKey.fromBytes(key).verify(digest, Signature.fromBytes(signature.subarray(41)));
			valid = true;
			break;
		}
		default: throw new Error("Unexpected algorithm");
	}
	if (!valid) throw new Error(`Invalid native signature: ${fixture.algorithm}`);
	const normalized = getPasskeyWalletAlgorithmAdapter(fixture.algorithm).normalizeSignature(signature);
	if (!Buffer.from(normalized).equals(Buffer.from(fixture.normalized))) throw new Error("Wire format mismatch");
	console.log(`${fixture.algorithm}: native signature and TypeScript wire format verified`);
}
