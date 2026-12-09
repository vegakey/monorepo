import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadPayer, readConfig } from "../src/config.ts";

const env = {
	VEGAKEY_CRANK_RPC_URL: "http://127.0.0.1:8899",
	VEGAKEY_CRANK_PROGRAM_ADDRESS: "11111111111111111111111111111111",
	VEGAKEY_CRANK_GENESIS_HASH: "SrAcY3FBJnHzJAUodGnsWr3duWX3PXx2GphT8Qd4YXj",
};

test("defaults to local Temporal and scopes the queue to the exact deployment", () => {
	const config = readConfig(env);
	assert.equal(config.temporalAddress, "localhost:7233");
	assert.equal(config.intervalSeconds, 60);
	assert.equal(config.maxPoliciesPerRun, 100);
	assert.equal(
		config.taskQueue,
		readConfig({ ...env, VEGAKEY_CRANK_RPC_URL: "http://localhost:8899" }).taskQueue,
	);
	assert.notEqual(
		config.taskQueue,
		readConfig({ ...env, VEGAKEY_CRANK_GENESIS_HASH: env.VEGAKEY_CRANK_PROGRAM_ADDRESS }).taskQueue,
	);
});

test("rejects missing pins and unbounded or invalid run sizes", () => {
	assert.throws(() => readConfig({}), /VEGAKEY_CRANK_RPC_URL/);
	for (const count of ["0", "-1", "1.5", "1001", "Infinity"]) {
		assert.throws(() => readConfig({ ...env, VEGAKEY_CRANK_MAX_POLICIES: count }), /integer/);
	}
	assert.throws(() => readConfig({ ...env, VEGAKEY_CRANK_RPC_URL: "file:///tmp/rpc" }), /HTTP/);
});

test("a retained seed derives the same payer after restart without a key file", async () => {
	const settings = { VEGAKEY_CRANK_PAYER_SEED: "retained-development-crank-secret" };
	const first = await loadPayer(settings);
	const restarted = await loadPayer(settings);
	assert.equal(first.publicKey.toBase58(), "FGCPdCWaWig9BfVqbPcd81FDs2Lby1aVFLN59RbZfxBT");
	assert.deepEqual(first.secretKey, restarted.secretKey);
	assert.notEqual(
		first.publicKey.toBase58(),
		(
			await loadPayer({ VEGAKEY_CRANK_PAYER_SEED: "a-different-retained-secret" })
		).publicKey.toBase58(),
	);
});

test("payer credentials reject missing, empty and ambiguous sources before reading files", async () => {
	await assert.rejects(loadPayer({}), /VEGAKEY_CRANK_PAYER_FILE/);
	await assert.rejects(loadPayer({ VEGAKEY_CRANK_PAYER_SEED: "  " }), /must not be empty/);
	await assert.rejects(
		loadPayer({
			VEGAKEY_CRANK_PAYER_SEED: "secret",
			VEGAKEY_CRANK_PAYER_FILE: "/missing/key.json",
		}),
		/only one/,
	);
});

test("payer files retain their key and reject malformed arrays", async () => {
	const root = process.env.VEGAKEY_TEST_SCRATCH ?? tmpdir();
	await mkdir(root, { recursive: true });
	const directory = await mkdtemp(join(root, "crank-config-test-"));
	const path = join(directory, "payer.json");
	try {
		const original = await loadPayer({ VEGAKEY_CRANK_PAYER_SEED: "file-fixture-secret" });
		await writeFile(path, JSON.stringify([...original.secretKey]), { mode: 0o600 });
		const restored = await loadPayer({ VEGAKEY_CRANK_PAYER_FILE: path });
		assert.equal(restored.publicKey.toBase58(), original.publicKey.toBase58());
		for (const malformed of [[], Array(63).fill(1), [...Array(63).fill(1), 256], "secret"]) {
			await writeFile(path, JSON.stringify(malformed));
			await assert.rejects(loadPayer({ VEGAKEY_CRANK_PAYER_FILE: path }), /64-byte/);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
