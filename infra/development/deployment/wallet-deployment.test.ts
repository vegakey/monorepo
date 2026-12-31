import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { developmentWalletConfig } from "./wallet-deployment";

const env = {
	VEGAKEY_DEPLOY_PROGRAM_ADDRESS: "1".repeat(31) + "2",
	VEGAKEY_DEPLOY_GENESIS_HASH: "1".repeat(31) + "3",
	VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: "/data/test-ledger",
};

test("reads explicit pins lazily and preserves the wallet domain derivation", () => {
	const wallet = developmentWalletConfig(env);
	expect(wallet).toEqual({
		programAddress: env.VEGAKEY_DEPLOY_PROGRAM_ADDRESS,
		devnetProgramAddress: env.VEGAKEY_DEPLOY_PROGRAM_ADDRESS,
		permissionVersion: 3,
		genesisHash: env.VEGAKEY_DEPLOY_GENESIS_HASH,
		domain: createHash("sha256")
			.update(
				`vegakey-account-wallet-v1\0${env.VEGAKEY_DEPLOY_PROGRAM_ADDRESS}\0${env.VEGAKEY_DEPLOY_GENESIS_HASH}`,
			)
			.digest("base64"),
		dataDir: env.VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR,
	});
	const changed = developmentWalletConfig({
		...env,
		VEGAKEY_DEPLOY_GENESIS_HASH: "1".repeat(31) + "4",
	});
	expect(changed.genesisHash).not.toBe(wallet.genesisHash);
	expect(changed.domain).not.toBe(wallet.domain);
	expect(() => developmentWalletConfig({})).toThrow("VEGAKEY_DEPLOY_PROGRAM_ADDRESS");
});

test("uses a configured Devnet program without changing the retained Localnet identity", () => {
	const devnetProgramAddress = "1".repeat(31) + "5";
	const wallet = developmentWalletConfig({
		...env,
		VEGAKEY_ACCOUNT_WALLET_DEVNET_PROGRAM_ADDRESS: devnetProgramAddress,
	});
	expect(wallet).toEqual({ ...developmentWalletConfig(env), devnetProgramAddress });
});

test("rejects a supplied noncanonical Devnet program pin", () => {
	for (const value of [
		"",
		"0".repeat(32),
		"1".repeat(31),
		"1".repeat(33),
		"z".repeat(44),
		` ${env.VEGAKEY_DEPLOY_PROGRAM_ADDRESS}`,
		`${env.VEGAKEY_DEPLOY_PROGRAM_ADDRESS}\n`,
	])
		expect(() =>
			developmentWalletConfig({
				...env,
				VEGAKEY_ACCOUNT_WALLET_DEVNET_PROGRAM_ADDRESS: value,
			}),
		).toThrow("VEGAKEY_ACCOUNT_WALLET_DEVNET_PROGRAM_ADDRESS");
});

test("requires canonical 32-byte base58 program and genesis pins", () => {
	for (const name of ["VEGAKEY_DEPLOY_PROGRAM_ADDRESS", "VEGAKEY_DEPLOY_GENESIS_HASH"]) {
		for (const value of [
			undefined,
			"",
			"0".repeat(32),
			"1".repeat(31),
			"1".repeat(33),
			"z".repeat(44),
			` ${env.VEGAKEY_DEPLOY_PROGRAM_ADDRESS}`,
			`${env.VEGAKEY_DEPLOY_GENESIS_HASH}\n`,
		])
			expect(() => developmentWalletConfig({ ...env, [name]: value })).toThrow(name);
	}
	expect(
		developmentWalletConfig({ ...env, VEGAKEY_DEPLOY_GENESIS_HASH: "1".repeat(32) }).genesisHash,
	).toBe("1".repeat(32));
});

test("requires a retained child directory under /data without path traversal", () => {
	for (const value of [
		undefined,
		"",
		"/data",
		"/data/",
		"data/ledger",
		"/tmp/ledger",
		"/database/ledger",
		"/data/../ledger",
		"/data/ledger/..",
		"/data/./ledger",
		"/data//ledger",
		"/data/ledger/",
		"/data/ledger\\other",
		"/data/ledger\n",
	])
		expect(() =>
			developmentWalletConfig({ ...env, VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: value }),
		).toThrow("VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR");
	expect(
		developmentWalletConfig({
			...env,
			VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: "/data/retained/ledger-v2",
		}).dataDir,
	).toBe("/data/retained/ledger-v2");
});
