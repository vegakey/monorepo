import { describe, expect, test } from "bun:test";
import { PublicKey } from "@solana/web3.js";
import {
	ensureLocalnetUsdc,
	LOCALNET_USDC_MINT,
	SPL_TOKEN_PROGRAM,
	USDC_DECIMALS,
	USDC_MINT_SIZE,
	verifyLocalnetUsdc,
	type UsdcRpc,
} from "./usdc";

const genesisHash = "SrAcY3FBJnHzJAUodGnsWr3duWX3PXx2GphT8Qd4YXj";
const authority = new PublicKey(Buffer.alloc(32, 7));
const options = { genesisHash, mintAuthority: authority.toBase58() };
const rent = 1_461_600;
type Account = { owner: string; executable: boolean; data: Buffer; lamports: number };

function mint(): Account {
	const data = Buffer.alloc(82);
	data.writeUInt32LE(1, 0);
	data.set(authority.toBytes(), 4);
	data[44] = 6;
	data[45] = 1;
	return { owner: SPL_TOKEN_PROGRAM, executable: false, data, lamports: rent };
}

function ledger() {
	const accounts = new Map<string, Account>();
	const calls: { method: string; params: unknown[] }[] = [];
	const writes: unknown[][] = [];
	const state = {
		genesis: genesisHash,
		genesisReads: 0,
		onGenesis: undefined as undefined | ((count: number) => void),
		onRent: undefined as undefined | (() => void),
		onWrite: undefined as undefined | ((account: Account) => void),
		failMethod: "",
	};
	const failure = new Error("RPC transport failed");
	const rpc: UsdcRpc = async (method, params = []) => {
		calls.push({ method, params });
		if (method === state.failMethod) throw failure;
		if (method === "getGenesisHash") {
			state.onGenesis?.(++state.genesisReads);
			return state.genesis;
		}
		if (method === "getMinimumBalanceForRentExemption") {
			expect(params).toEqual([82, { commitment: "confirmed" }]);
			state.onRent?.();
			return rent;
		}
		if (method === "getAccountInfo") {
			expect(params[0]).toBe(LOCALNET_USDC_MINT);
			expect(params[1]).toMatchObject({ encoding: "base64" });
			expect(["confirmed", "finalized"]).toContain(
				(params[1] as { commitment: string }).commitment,
			);
			const account = accounts.get(String(params[0]));
			return {
				value: account ? { ...account, data: [account.data.toString("base64"), "base64"] } : null,
			};
		}
		if (method === "surfnet_setAccount") {
			writes.push(params);
			expect(accounts.has(LOCALNET_USDC_MINT)).toBe(false);
			const update = params[1] as Omit<Account, "data"> & { data: string };
			const account = { ...update, data: Buffer.from(update.data, "hex") };
			state.onWrite?.(account);
			accounts.set(String(params[0]), account);
			return { context: { slot: 1 }, value: null };
		}
		throw new Error(`Unexpected RPC ${method}`);
	};
	return { accounts, calls, writes, state, failure, rpc };
}

describe("localnet USDC", () => {
	test("consumer readiness verifies the mint without a private authority or account writes", async () => {
		const chain = ledger();
		chain.accounts.set(LOCALNET_USDC_MINT, mint());
		await verifyLocalnetUsdc(chain.rpc, { genesisHash });
		expect(chain.calls.find((call) => call.method === "getAccountInfo")?.params[1]).toEqual({
			encoding: "base64",
			commitment: "finalized",
		});
		expect(chain.writes).toEqual([]);
		chain.accounts.delete(LOCALNET_USDC_MINT);
		await expect(verifyLocalnetUsdc(chain.rpc, { genesisHash })).rejects.toThrow("missing");
		expect(chain.writes).toEqual([]);
	});

	test("consumer readiness rejects malformed mints and public chains without writing", async () => {
		for (const change of [
			(account: Account) => {
				account.owner = authority.toBase58();
			},
			(account: Account) => {
				account.data[44] = 9;
			},
			(account: Account) => {
				account.data[45] = 0;
			},
			(account: Account) => {
				account.data.writeUInt32LE(0, 0);
			},
			(account: Account) => {
				account.data.writeUInt32LE(1, 46);
			},
		]) {
			const chain = ledger();
			const account = mint();
			change(account);
			chain.accounts.set(LOCALNET_USDC_MINT, account);
			await expect(verifyLocalnetUsdc(chain.rpc, { genesisHash })).rejects.toThrow();
			expect(chain.writes).toEqual([]);
		}
		const chain = ledger();
		await expect(
			verifyLocalnetUsdc(chain.rpc, {
				genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
			}),
		).rejects.toThrow("private localnet");
		expect(chain.calls).toEqual([]);
	});

	test("confirmed provisioning does not report readiness before the mint is finalized", async () => {
		const chain = ledger();
		let finalized = false;
		const rpc: UsdcRpc = (method, params = []) => {
			if (
				method === "getAccountInfo" &&
				(params[1] as { commitment?: string })?.commitment === "finalized" &&
				!finalized
			)
				return Promise.resolve({ value: null });
			return chain.rpc(method, params);
		};
		await ensureLocalnetUsdc(rpc, options);
		await expect(verifyLocalnetUsdc(rpc, options)).rejects.toThrow("missing");
		finalized = true;
		await verifyLocalnetUsdc(rpc, options);
		expect(chain.writes).toHaveLength(1);
	});

	test("creates the exact 82-byte initialized six-decimal SPL mint using hex data", async () => {
		const chain = ledger();
		await ensureLocalnetUsdc(chain.rpc, options);
		expect(LOCALNET_USDC_MINT).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
		expect(USDC_DECIMALS).toBe(6);
		expect(USDC_MINT_SIZE).toBe(82);
		expect(chain.writes).toEqual([
			[
				LOCALNET_USDC_MINT,
				{
					lamports: rent,
					owner: SPL_TOKEN_PROGRAM,
					executable: false,
					rentEpoch: 0,
					data: `01000000${"07".repeat(32)}${"00".repeat(8)}0601${"00".repeat(36)}`,
				},
			],
		]);
		expect(chain.accounts.get(LOCALNET_USDC_MINT)?.data).toEqual(mint().data);
		for (let i = 0; i < chain.calls.length; i++) {
			if (chain.calls[i].method === "getGenesisHash") continue;
			expect(chain.calls[i - 1]?.method).toBe("getGenesisHash");
			expect(chain.calls[i + 1]?.method).toBe("getGenesisHash");
		}
	});

	test("a second provision and read-only verification preserve supply, bytes and all balances", async () => {
		const chain = ledger();
		await ensureLocalnetUsdc(chain.rpc, options);
		const account = chain.accounts.get(LOCALNET_USDC_MINT)!;
		account.data.writeBigUInt64LE(9_876_543_210n, 36);
		// SPL COption::None ignores its trailing key bytes. Preserve those bytes too.
		account.data.fill(19, 50);
		account.lamports += 9;
		chain.accounts.set(authority.toBase58(), { ...mint(), lamports: 77 });
		const before = structuredClone([...chain.accounts]);
		chain.writes.length = 0;
		await ensureLocalnetUsdc(chain.rpc, options);
		await verifyLocalnetUsdc(chain.rpc, options);
		expect(chain.writes).toEqual([]);
		expect([...chain.accounts]).toEqual(before);
	});

	const invalid: [string, (account: Account) => void][] = [
		[
			"owner",
			(account) => {
				account.owner = authority.toBase58();
			},
		],
		[
			"size",
			(account) => {
				account.data = Buffer.alloc(83);
			},
		],
		[
			"decimals",
			(account) => {
				account.data[44] = 9;
			},
		],
		[
			"uninitialized state",
			(account) => {
				account.data[45] = 0;
			},
		],
		[
			"invalid state",
			(account) => {
				account.data[45] = 2;
			},
		],
		[
			"authority",
			(account) => {
				account.data[4] = 8;
			},
		],
		[
			"absent authority",
			(account) => {
				account.data.writeUInt32LE(0, 0);
			},
		],
		[
			"invalid authority option",
			(account) => {
				account.data.writeUInt32LE(2, 0);
			},
		],
		[
			"freeze authority",
			(account) => {
				account.data.writeUInt32LE(1, 46);
			},
		],
		[
			"executable",
			(account) => {
				account.executable = true;
			},
		],
	];
	for (const [name, corrupt] of invalid) {
		test(`rejects occupied mint with wrong ${name} without overwriting it`, async () => {
			const chain = ledger();
			const account = mint();
			corrupt(account);
			chain.accounts.set(LOCALNET_USDC_MINT, account);
			const before = structuredClone(account);
			await expect(ensureLocalnetUsdc(chain.rpc, options)).rejects.toThrow();
			expect(chain.writes).toEqual([]);
			expect(account).toEqual(before);
		});
	}

	test("rechecks occupancy after rent lookup and rejects an invalid competing account", async () => {
		const chain = ledger();
		chain.state.onRent = () => {
			chain.accounts.set(LOCALNET_USDC_MINT, { ...mint(), owner: authority.toBase58() });
		};
		await expect(ensureLocalnetUsdc(chain.rpc, options)).rejects.toThrow("ownership");
		expect(chain.writes).toEqual([]);
	});

	for (const publicGenesis of [
		"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
		"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
	]) {
		test(`rejects public genesis ${publicGenesis} before any RPC`, async () => {
			const chain = ledger();
			await expect(
				ensureLocalnetUsdc(chain.rpc, { ...options, genesisHash: publicGenesis }),
			).rejects.toThrow("private localnet");
			expect(chain.calls).toEqual([]);
		});
	}

	// Calls 1–7 cover both sides of every read and the final pre-write check.
	for (let mismatchAt = 1; mismatchAt <= 7; mismatchAt++) {
		test(`genesis drift at check ${mismatchAt} prevents every mutation`, async () => {
			const chain = ledger();
			chain.state.onGenesis = (count) => {
				if (count === mismatchAt) chain.state.genesis = "wrong-genesis";
			};
			await expect(ensureLocalnetUsdc(chain.rpc, options)).rejects.toThrow("genesis");
			expect(chain.writes).toEqual([]);
		});
	}

	test("rejects genesis drift immediately after the mutation", async () => {
		const chain = ledger();
		chain.state.onWrite = () => {
			chain.state.genesis = "wrong-genesis";
		};
		await expect(ensureLocalnetUsdc(chain.rpc, options)).rejects.toThrow("genesis");
		expect(chain.writes).toHaveLength(1);
	});

	for (const [name, corrupt] of invalid) {
		test(`post-write verification catches wrong ${name}`, async () => {
			const chain = ledger();
			chain.state.onWrite = corrupt;
			await expect(ensureLocalnetUsdc(chain.rpc, options)).rejects.toThrow();
			expect(chain.writes).toHaveLength(1);
		});
	}

	test("post-write verification catches altered supply and balance", async () => {
		for (const corrupt of [
			(account: Account) => {
				account.data.writeBigUInt64LE(1n, 36);
			},
			(account: Account) => {
				account.lamports--;
			},
		]) {
			const chain = ledger();
			chain.state.onWrite = corrupt;
			await expect(ensureLocalnetUsdc(chain.rpc, options)).rejects.toThrow("differs");
			expect(chain.writes).toHaveLength(1);
		}
	});

	for (const method of [
		"getGenesisHash",
		"getAccountInfo",
		"getMinimumBalanceForRentExemption",
		"surfnet_setAccount",
	]) {
		test(`propagates ${method} RPC failure unchanged`, async () => {
			const chain = ledger();
			chain.state.failMethod = method;
			await expect(ensureLocalnetUsdc(chain.rpc, options)).rejects.toBe(chain.failure);
			expect(chain.accounts.size).toBe(0);
		});
	}

	test("malformed account responses never become missing accounts", async () => {
		for (const response of [undefined, {}, { value: undefined }, { value: false }]) {
			const chain = ledger();
			const rpc: UsdcRpc = (method, params) =>
				method === "getAccountInfo" ? Promise.resolve(response) : chain.rpc(method, params);
			await expect(ensureLocalnetUsdc(rpc, options)).rejects.toThrow();
			expect(chain.writes).toEqual([]);
		}
	});

	test("validates authority base58 and preserves leading zero bytes", async () => {
		for (const mintAuthority of [
			"",
			"0".repeat(32),
			"1".repeat(31),
			"1".repeat(33),
			"z".repeat(44),
		]) {
			const chain = ledger();
			await expect(ensureLocalnetUsdc(chain.rpc, { ...options, mintAuthority })).rejects.toThrow(
				"base58",
			);
			expect(chain.calls).toEqual([]);
		}
		const chain = ledger();
		await ensureLocalnetUsdc(chain.rpc, { ...options, mintAuthority: "1".repeat(32) });
		expect(chain.accounts.get(LOCALNET_USDC_MINT)?.data.subarray(4, 36)).toEqual(Buffer.alloc(32));
	});
});
