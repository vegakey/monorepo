// @vitest-environment node
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import type { PasskeyWalletState } from "../src/passkey-wallet";
import { PasskeyWalletTransactionError } from "../src/passkey-wallet-client";
import { concat, u16, u64 } from "../src/passkey-wallet/bytes";
import {
	createPasskeyWalletSubaccountClient,
	type PasskeyWalletSubaccountAccount,
	type PasskeyWalletSubaccountApproval,
	type PasskeyWalletSubaccountClientContext,
} from "../src/passkey-wallet/subaccount-client";

const pubkey = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const seed = new TextEncoder().encode("vegakey-subvault-v1");
function envelope(action: Uint8Array) {
	return concat(
		u64(7n, "nonce"),
		u64(100n, "expiry"),
		u16(action.length, "action"),
		action,
		u16(37, "auth"),
		new Uint8Array(37),
		u16(2, "client"),
		new TextEncoder().encode("{}"),
		new Uint8Array(2420).fill(1),
	);
}
async function fixture() {
	const program = pubkey(1),
		wallet = pubkey(2),
		vault = pubkey(3),
		payer = pubkey(4);
	const subaccount = await Keypair.generate();
	const [childVault, bump] = await PublicKey.findProgramAddress(
		[seed, subaccount.publicKey.toBytes()],
		program,
	);
	const accounts = new Map<string, PasskeyWalletSubaccountAccount>();
	const requests: PasskeyWalletSubaccountApproval[] = [];
	function record(enabled = true, nonce = 7n): PasskeyWalletSubaccountAccount {
		const data = new Uint8Array(128);
		data.set(new TextEncoder().encode("VGSUB001"));
		data[8] = bump;
		data[9] = Number(enabled);
		data.set(wallet.toBytes(), 16);
		new DataView(data.buffer).setBigUint64(48, nonce, true);
		return { owner: program, executable: false, data };
	}
	const context: PasskeyWalletSubaccountClientContext = {
		program,
		wallet,
		vault,
		payer,
		mutate: async (operation) => operation(),
		activatedState: vi.fn(async () => ({ nonce: 7n, activated: true }) as PasskeyWalletState),
		readAccount: vi.fn(async (address) => accounts.get(address.toBase58()) ?? null),
		listAccounts: vi.fn(async () =>
			[...accounts].map(([key, account]) => ({ pubkey: new PublicKey(key), account })),
		),
		rent: vi.fn(async () => 1000),
		authorize: vi.fn(async (request) => {
			requests.push(request);
			await request.validate();
			const inline = request.build(envelope(request.action));
			expect(inline.data).toEqual(
				concat(Uint8Array.of(request.kind | 128), envelope(request.action)),
			);
			if (request.kind === 40) accounts.set(subaccount.publicKey.toBase58(), record());
			if (request.kind === 41)
				accounts.set(subaccount.publicKey.toBase58(), record(request.action[32] === 1));
			return "confirmed-signature";
		}),
	};
	const client = createPasskeyWalletSubaccountClient(context);
	return {
		client,
		context,
		accounts,
		requests,
		subaccount,
		childVault,
		bump,
		record,
		program,
		wallet,
		vault,
		payer,
	};
}

describe("subaccount client", () => {
	it("creates atomically, verifies persisted state and restores it through discovery", async () => {
		const f = await fixture();
		const result = await f.client.createSubaccount({ subaccount: f.subaccount });
		expect(result).toMatchObject({
			enabled: true,
			createdNonce: 7n,
			vaultBump: f.bump,
			subaccountAddress: f.subaccount.publicKey.toBase58(),
			vaultAddress: f.childVault.toBase58(),
			signature: "confirmed-signature",
		});
		const request = f.requests[0]!;
		expect(request.kind).toBe(40);
		expect(request.action).toEqual(concat(f.subaccount.publicKey.toBytes(), Uint8Array.of(f.bump)));
		expect(request.parentState.nonce).toBe(7n);
		expect(request.additionalSigners.map((signer) => signer.publicKey.toBase58())).toEqual([
			f.subaccount.publicKey.toBase58(),
		]);
		expect(request.prefix).toHaveLength(1);
		expect(request.prefix[0]!.programId.equals(SystemProgram.programId)).toBe(true);
		expect(request.prefix[0]!.keys[0]!.pubkey.equals(f.payer)).toBe(true);
		expect(request.prefix[0]!.keys[1]!.pubkey.equals(f.subaccount.publicKey)).toBe(true);
		expect(f.context.rent).toHaveBeenCalledWith(128, undefined);
		const restored = createPasskeyWalletSubaccountClient(f.context);
		const state = await restored.getSubaccount({ subaccountAddress: result.subaccountAddress });
		expect(state).toMatchObject({
			enabled: true,
			createdNonce: 7n,
			vaultAddress: result.vaultAddress,
		});
		expect(await restored.listSubaccounts()).toEqual([state]);
		expect(await restored.createSubaccount({ subaccount: f.subaccount })).toEqual(state);
		expect(f.requests).toHaveLength(1);
	});
	it("toggles only through root approval, confirms state and prevents disabled execution", async () => {
		const f = await fixture();
		f.accounts.set(f.subaccount.publicKey.toBase58(), f.record());
		const input = { subaccountAddress: f.subaccount.publicKey.toBase58() };
		expect(await f.client.setSubaccountEnabled({ ...input, enabled: false })).toBe(
			"confirmed-signature",
		);
		expect(f.requests[0]!.kind).toBe(41);
		expect(f.requests[0]!.action).toEqual(
			concat(f.subaccount.publicKey.toBytes(), Uint8Array.of(0)),
		);
		expect(f.requests[0]!.additionalSigners).toEqual([]);
		expect((await f.client.getSubaccount(input))!.enabled).toBe(false);
		await expect(
			f.client.executeSubaccount({
				...input,
				instruction: new TransactionInstruction({
					programId: pubkey(9),
					keys: [],
					data: Buffer.alloc(0),
				}),
			}),
		).rejects.toThrow("disabled");
		expect(f.requests).toHaveLength(1);
		expect(await f.client.setSubaccountEnabled({ ...input, enabled: false })).toBeUndefined();
		expect(f.requests).toHaveLength(1);
		await f.client.setSubaccountEnabled({ ...input, enabled: true });
		expect((await f.client.getSubaccount(input))!.enabled).toBe(true);
	});
	it("snapshots exact CPI and requests only subaccount vault signer authority", async () => {
		const f = await fixture();
		f.accounts.set(f.subaccount.publicKey.toBase58(), f.record());
		const instruction = new TransactionInstruction({
			programId: pubkey(9),
			keys: [{ pubkey: f.childVault, isWritable: true, isSigner: true }],
			data: Buffer.from([11]),
		});
		const pending = f.client.executeSubaccount({
			subaccountAddress: f.subaccount.publicKey.toBase58(),
			instruction,
		});
		instruction.data[0] = 99;
		instruction.keys[0]!.isSigner = false;
		expect(await pending).toBe("confirmed-signature");
		const request = f.requests[0]!;
		expect(request.kind).toBe(42);
		expect(request.action.slice(0, 32)).toEqual(f.subaccount.publicKey.toBytes());
		expect(request.action.at(-1)).toBe(11);
		expect(request.action[97]).toBe(3);
		expect(request.additionalSigners).toEqual([]);
		expect(request.prefix).toEqual([]);
	});
	it("rejects owner, executable, parent, layout and invalid stored bumps on reads and discovery", async () => {
		const f = await fixture();
		let invalidBump = 0;
		for (; invalidBump < 256; invalidBump++) {
			try {
				await PublicKey.createProgramAddress(
					[seed, f.subaccount.publicKey.toBytes(), Uint8Array.of(invalidBump)],
					f.program,
				);
			} catch {
				break;
			}
		}
		for (const change of [
			(account: PasskeyWalletSubaccountAccount) => ({ ...account, owner: pubkey(10) }),
			(account: PasskeyWalletSubaccountAccount) => ({ ...account, executable: true }),
			(account: PasskeyWalletSubaccountAccount) => {
				account.data.set(pubkey(10).toBytes(), 16);
				return account;
			},
			(account: PasskeyWalletSubaccountAccount) => {
				account.data[8] = invalidBump;
				return account;
			},
			(account: PasskeyWalletSubaccountAccount) => {
				account.data[127] = 1;
				return account;
			},
		]) {
			f.accounts.set(f.subaccount.publicKey.toBase58(), change(f.record()));
			await expect(
				f.client.getSubaccount({ subaccountAddress: f.subaccount.publicKey.toBase58() }),
			).rejects.toThrow();
			await expect(f.client.listSubaccounts()).rejects.toThrow();
		}
		for (const address of [f.wallet, f.vault, f.program, f.payer])
			await expect(
				f.client.getSubaccount({ subaccountAddress: address.toBase58() }),
			).rejects.toThrow("differ");
		expect(f.requests).toHaveLength(0);
	});
	it("reads valid noncanonical vault bumps created by portable root instructions", async () => {
		const f = await fixture();
		for (let bump = 0; bump < 256; bump++) {
			if (bump === f.bump) continue;
			let derived: PublicKey;
			try {
				derived = await PublicKey.createProgramAddress(
					[seed, f.subaccount.publicKey.toBytes(), Uint8Array.of(bump)],
					f.program,
				);
			} catch {
				continue;
			}
			const account = f.record();
			account.data[8] = bump;
			f.accounts.set(f.subaccount.publicKey.toBase58(), account);
			expect(
				(await f.client.getSubaccount({ subaccountAddress: f.subaccount.publicKey.toBase58() }))!
					.vaultAddress,
			).toBe(derived.toBase58());
			return;
		}
		throw new Error("No valid noncanonical bump found");
	});
	it("revalidates the record before submit and reports confirmed state mismatches with signature", async () => {
		const f = await fixture();
		f.accounts.set(f.subaccount.publicKey.toBase58(), f.record());
		vi.mocked(f.context.authorize).mockImplementationOnce(async (request) => {
			f.accounts.set(f.subaccount.publicKey.toBase58(), f.record(false));
			await request.validate();
			return "must-not-submit";
		});
		await expect(
			f.client.setSubaccountEnabled({
				subaccountAddress: f.subaccount.publicKey.toBase58(),
				enabled: false,
			}),
		).rejects.toThrow("changed");
		f.accounts.clear();
		vi.mocked(f.context.authorize).mockImplementationOnce(async () => {
			f.accounts.set(f.subaccount.publicKey.toBase58(), f.record(true, 99n));
			return "confirmed-wrong-record";
		});
		const failed = f.client.createSubaccount({ subaccount: f.subaccount });
		await expect(failed).rejects.toBeInstanceOf(PasskeyWalletTransactionError);
		await expect(failed).rejects.toMatchObject({
			signature: "confirmed-wrong-record",
			outcome: "confirmed",
		});
	});
	it("rejects parent vault and foreign signers before approval", async () => {
		const f = await fixture();
		f.accounts.set(f.subaccount.publicKey.toBase58(), f.record());
		for (const [address, signer] of [
			[f.vault, false],
			[f.payer, true],
		] as const)
			await expect(
				f.client.executeSubaccount({
					subaccountAddress: f.subaccount.publicKey.toBase58(),
					instruction: new TransactionInstruction({
						programId: pubkey(9),
						keys: [{ pubkey: address, isSigner: signer, isWritable: true }],
						data: Buffer.alloc(0),
					}),
				}),
			).rejects.toThrow();
		expect(f.requests).toHaveLength(0);
	});
});
