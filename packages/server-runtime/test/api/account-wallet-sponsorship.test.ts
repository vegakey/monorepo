import {
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionInstruction,
	VersionedTransaction,
	type Connection,
} from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
	PasskeyWalletAlgorithm,
	createPasskeyWalletInlinePrepareSignerInstruction,
	createPasskeyWalletInlineActivateSignerInstruction,
} from "@vegakey/sdk/passkey-wallet";
import { accountWalletMessage } from "../../src/api/auth/account-wallet-transaction";
import {
	createAccountWalletSponsorship,
	parseAccountWalletSponsorshipRequest,
	readAccountWalletSponsorshipBody,
} from "../../src/api/auth/account-wallet-sponsorship";
import type {
	AccountWalletChainConfig,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
vi.mock("@vegakey/sdk/passkey-wallet", async () => import("../../../sdk/src/passkey-wallet"));
const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const RENT = {
	64: 1336320,
	128: 1781760,
	416: 3786240,
	466: 4134240,
	1440: 10913280,
	1536: 11581440,
	8208: 58018560,
	20928: 146549760,
};
async function fixture() {
	const payer = await Keypair.generate(),
		record = await Keypair.generate();
	const program = (await Keypair.generate()).publicKey,
		wallet = (await Keypair.generate()).publicKey;
	const config: AccountWalletChainConfig = {
		rpcUrl: "https://trusted.devnet.test",
		programAddress: program.toBase58(),
		genesisHash: GENESIS,
		domain: Buffer.alloc(32, 1).toString("base64"),
		payer,
		permissionVersion: 3,
	};
	const state = {
		...config,
		payer: undefined,
		version: 1,
		proofTransport: "inline",
		payerAddress: payer.publicKey.toBase58(),
		walletAddress: wallet.toBase58(),
		vaultAddress: (await Keypair.generate()).publicKey.toBase58(),
		walletSecretBase64: "unused",
		rawPublicKeyBase64: Buffer.alloc(1312, 1).toString("base64"),
		rpId: "example.test",
		origins: ["https://example.test"],
		transactions: [],
	} as unknown as AccountWalletChainState;
	const ix = createPasskeyWalletInlinePrepareSignerInstruction({
		programAddress: program.toBytes(),
		walletAddress: wallet.toBytes(),
		signerAddress: record.publicKey.toBytes(),
		algorithm: PasskeyWalletAlgorithm.MlDsa44,
		publicKey: Buffer.alloc(1312, 1),
	});
	const transaction = new VersionedTransaction(
		accountWalletMessage(
			payer.publicKey,
			(await Keypair.generate()).publicKey.toBase58() as never,
			[
				SystemProgram.createAccount({
					fromPubkey: payer.publicKey,
					newAccountPubkey: record.publicKey,
					lamports: BigInt(RENT[20928]),
					space: 20928n,
					programId: program,
				}),
				new TransactionInstruction({
					programId: program,
					data: ix.data,
					keys: ix.accounts.map((key) => ({
						pubkey: new PublicKey(key.address),
						isSigner: key.isSigner,
						isWritable: key.isWritable,
					})),
				}),
			],
		),
	);
	await transaction.sign([record]);
	const encoded = Buffer.from(transaction.serialize()).toString("base64");
	const connection = {
		sendRawTransaction: vi.fn(() => {
			throw new Error("No broadcast permitted");
		}),
		sendTransaction: vi.fn(() => {
			throw new Error("No broadcast permitted");
		}),
		getGenesisHash: vi.fn(async () => GENESIS),
		getMinimumBalanceForRentExemption: vi.fn(async (size: number) =>
			BigInt(RENT[size as keyof typeof RENT]),
		),
		simulateTransaction: vi.fn(async (tx: VersionedTransaction, options: unknown) => {
			expect(options).toEqual({
				sigVerify: true,
				replaceRecentBlockhash: false,
				commitment: "confirmed",
			});
			expect(await payer.publicKey.verifySignature(tx.signatures[0]!, tx.message.serialize())).toBe(
				true,
			);
			expect(
				await record.publicKey.verifySignature(tx.signatures[1]!, tx.message.serialize()),
			).toBe(true);
			return { value: { err: null as unknown } };
		}),
	};
	const root = vi.fn(async () => {}),
		charge = vi.fn(async (_input: { digest: string; lamports: number }) => {}),
		recheck = vi.fn(async () => {});
	const service = (overrides: Partial<AccountWalletChainConfig> = {}) =>
		createAccountWalletSponsorship(
			{ ...config, ...overrides },
			root,
			() => connection as unknown as Connection,
		);
	const input = {
		method: "signTransaction" as const,
		params: { transaction: encoded, signer_key: payer.publicKey.toBase58(), sig_verify: false },
	};
	return {
		payer,
		record,
		config,
		state,
		transaction,
		encoded,
		connection,
		root,
		charge,
		recheck,
		service,
		input,
	};
}

describe("Devnet grant signing transport", () => {
	it("signs the exact real SDK prepare wire, verifies full signatures for simulation, and never submits", async () => {
		const f = await fixture();
		const result = await f.service()(f.state, f.input, { charge: f.charge, recheck: f.recheck });
		const signed = VersionedTransaction.deserialize(
			Buffer.from(result.signed_transaction as string, "base64"),
		);
		expect(signed.message.serialize()).toEqual(f.transaction.message.serialize());
		expect(signed.signatures[1]).toEqual(f.transaction.signatures[1]);
		expect(f.connection.simulateTransaction).toHaveBeenCalledTimes(1);
		expect(f.connection.getGenesisHash).toHaveBeenCalledTimes(2);
		expect(f.connection.getMinimumBalanceForRentExemption).toHaveBeenCalledExactlyOnceWith(
			20928,
			"finalized",
		);
		expect(f.root).toHaveBeenCalledTimes(2);
		expect(f.charge).toHaveBeenCalledWith({
			digest: expect.stringMatching(/^[0-9a-f]{64}$/),
			lamports: RENT[20928] + 10000 + 1400,
		});
		expect(f.recheck).toHaveBeenCalledTimes(2);
		expect(f.connection.sendRawTransaction).not.toHaveBeenCalled();
		expect(f.connection.sendTransaction).not.toHaveBeenCalled();
	});
	it("does not fetch rent for a real SDK activation wire while retaining both root pins and simulation", async () => {
		const f = await fixture();
		const header = Buffer.alloc(18);
		header.writeBigUInt64LE(7n);
		header.writeBigUInt64LE(2_000_000_000n, 8);
		header.writeUInt16LE(32, 16);
		const authenticator = Buffer.alloc(37);
		authenticator[32] = 5;
		const ix = createPasskeyWalletInlineActivateSignerInstruction({
			programAddress: new PublicKey(f.state.programAddress).toBytes(),
			walletAddress: new PublicKey(f.state.walletAddress).toBytes(),
			signerAddress: f.record.publicKey.toBytes(),
			authorizationPayload: Buffer.concat([
				header,
				f.record.publicKey.toBytes(),
				Buffer.from([37, 0]),
				authenticator,
				Buffer.from([1, 0, 123]),
				Buffer.alloc(2420),
			]),
		});
		const transaction = new VersionedTransaction(
			accountWalletMessage(f.payer.publicKey, f.transaction.message.recentBlockhash, [
				new TransactionInstruction({
					programId: new PublicKey(ix.programAddress),
					data: ix.data,
					keys: ix.accounts.map((key) => ({
						pubkey: new PublicKey(key.address),
						isSigner: key.isSigner,
						isWritable: key.isWritable,
					})),
				}),
			]),
		);
		f.input.params.transaction = Buffer.from(transaction.serialize()).toString("base64");
		f.connection.simulateTransaction.mockImplementation(async (signed, options) => {
			expect(options).toEqual({
				sigVerify: true,
				replaceRecentBlockhash: false,
				commitment: "confirmed",
			});
			expect(
				await f.payer.publicKey.verifySignature(signed.signatures[0]!, signed.message.serialize()),
			).toBe(true);
			return { value: { err: null } };
		});
		await f.service()(f.state, f.input, { charge: f.charge, recheck: f.recheck });
		expect(f.connection.getMinimumBalanceForRentExemption).not.toHaveBeenCalled();
		expect(f.root).toHaveBeenCalledTimes(2);
		expect(f.connection.simulateTransaction).toHaveBeenCalledTimes(1);
		expect(f.charge).toHaveBeenCalledWith({ digest: expect.any(String), lamports: 6400 });
	});
	it("retries produce identical payer signature and identical budget digest", async () => {
		const f = await fixture(),
			service = f.service();
		const first = await service(f.state, f.input, { charge: f.charge, recheck: f.recheck });
		const second = await service(f.state, f.input, { charge: f.charge, recheck: f.recheck });
		expect(second).toEqual(first);
		expect(f.charge.mock.calls[0]).toEqual(f.charge.mock.calls[1]);
	});
	it("discovers only the configured Devnet signer after root validation", async () => {
		const f = await fixture();
		expect(
			await f.service()(
				f.state,
				{ method: "getPayerSigner", params: [] },
				{ charge: f.charge, recheck: f.recheck },
			),
		).toEqual({
			signer_address: f.payer.publicKey.toBase58(),
			payment_address: f.payer.publicKey.toBase58(),
		});
		expect(f.charge).not.toHaveBeenCalled();
		expect(f.connection.simulateTransaction).not.toHaveBeenCalled();
		expect(f.root).toHaveBeenCalledTimes(2);
	});
	it.each(["signature", "payer", "rent", "network", "root", "budget"])(
		"rejects %s before payer use/simulation",
		async (kind) => {
			const f = await fixture();
			if (kind === "signature") {
				f.transaction.signatures[1]![0] = f.transaction.signatures[1]![0]! ^ 1;
				f.input.params.transaction = Buffer.from(f.transaction.serialize()).toString("base64");
			}
			if (kind === "payer")
				f.input.params.signer_key = (await Keypair.generate()).publicKey.toBase58();
			if (kind === "rent") f.connection.getMinimumBalanceForRentExemption.mockResolvedValue(1n);
			if (kind === "network") f.connection.getGenesisHash.mockResolvedValue("wrong-genesis");
			if (kind === "root") f.root.mockRejectedValue(new Error("root changed"));
			if (kind === "budget") f.charge.mockRejectedValue(new Error("allowance exceeded"));
			const signing = vi.spyOn(VersionedTransaction.prototype, "sign");
			try {
				await expect(
					f.service()(f.state, f.input, { charge: f.charge, recheck: f.recheck }),
				).rejects.toThrow();
				expect(signing).not.toHaveBeenCalled();
			} finally {
				signing.mockRestore();
			}
			expect(f.connection.simulateTransaction).not.toHaveBeenCalled();
		},
	);
	it.each(["simulation", "final genesis", "final root", "final session"])(
		"does not return a signature after %s fails",
		async (kind) => {
			const f = await fixture();
			if (kind === "simulation")
				f.connection.simulateTransaction.mockResolvedValue({
					value: { err: { InstructionError: [1, "Custom"] } },
				});
			if (kind === "final genesis")
				f.connection.getGenesisHash.mockResolvedValueOnce(GENESIS).mockResolvedValueOnce("changed");
			if (kind === "final root")
				f.root.mockResolvedValueOnce().mockRejectedValueOnce(new Error("root changed"));
			if (kind === "final session")
				f.recheck.mockResolvedValueOnce().mockRejectedValueOnce(new Error("session revoked"));
			await expect(
				f.service()(f.state, f.input, { charge: f.charge, recheck: f.recheck }),
			).rejects.toThrow();
			expect(f.connection.simulateTransaction).toHaveBeenCalledTimes(1);
		},
	);
	it("rejects an external sponsor changing any signed message or record signature", async () => {
		const f = await fixture();
		const sponsor = {
			address: f.payer.publicKey.toBase58(),
			signTransaction: vi.fn(async (wire: Uint8Array) => {
				const tx = VersionedTransaction.deserialize(wire);
				await tx.sign([f.payer]);
				tx.signatures[1]![0] = tx.signatures[1]![0]! ^ 1;
				return tx.serialize();
			}),
		};
		await expect(
			f.service({ payer: undefined, sponsor } as unknown as Partial<AccountWalletChainConfig>)(
				f.state,
				f.input,
				{ charge: f.charge, recheck: f.recheck },
			),
		).rejects.toThrow();
		expect(f.connection.simulateTransaction).not.toHaveBeenCalled();
	});
	it("bounds and validates the JSON-RPC envelope", async () => {
		expect(
			parseAccountWalletSponsorshipRequest({
				jsonrpc: "2.0",
				id: 1,
				method: "getPayerSigner",
				params: [],
				expectedAccountId: "a",
				walletAddress: "w",
			}),
		).toEqual({ method: "getPayerSigner", params: [] });
		for (const body of [
			{ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [] },
			{ jsonrpc: "2.0", id: 1, method: "getPayerSigner", params: {} },
		])
			expect(() => parseAccountWalletSponsorshipRequest(body)).toThrow();
		await expect(
			readAccountWalletSponsorshipBody(
				new Request("https://test/", { method: "POST", body: "x".repeat(8193) }),
			),
		).rejects.toThrow("too large");
	});
});
