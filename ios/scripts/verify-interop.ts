// Test-only bridge: verifies actual Swift WebAuthn JSON with Vega's production verifier.
import { readFileSync } from "node:fs";
import { verifyNativePasskeyAuthentication } from "../../packages/server-runtime/src/api/auth/native-passkey.ts";

const path = process.argv[2];
if (!path) throw new Error("Supply the fixture emitted by VEGA_INTEROP_FIXTURE_PATH swift test.");
const fixture = JSON.parse(readFileSync(path, "utf8"));
const result = await verifyNativePasskeyAuthentication({
    ...fixture,
    credential: { ...fixture.credential, publicKey: Buffer.from(fixture.credential.publicKey, "base64") },
});
if (!result.verified) throw new Error("Swift assertion was not verified.");
console.log("Swift ES256 assertion accepted by Vega's server verifier.");
