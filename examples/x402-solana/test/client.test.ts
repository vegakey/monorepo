import { createServer, type Server } from "node:http";
import { once } from "node:events";
import {
	blockhash,
	getTransactionDecoder,
	getTransactionEncoder,
	type TransactionPartialSigner,
} from "@solana/kit";
import {
	Keypair,
	PublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import {
	createVegakeyAccountClient,
	type VegakeyAccountClient,
	type VegakeyAccountSession,
} from "@vegakey/sdk/accounts";
import { createVegakeyWallet, type VegakeyWallet } from "@vegakey/sdk/wallet";
import type { VegakeySolanaTransactionSigner } from "@vegakey/sdk/solana";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createVegakeyX402Signer, createX402Fetch, type X402FetchOptions } from "../src/client";

const CHAIN = "solana:devnet";
const NETWORK = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const RESOURCE = "https://merchant.example/paid";
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const cleanup: (() => void | Promise<void>)[] = [];
type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
const mockFetch = (handler?: FetchHandler) =>
	Object.assign(vi.fn<FetchHandler>(handler), { preconnect: globalThis.fetch.preconnect });

afterEach(async () => {
	const closers = cleanup.splice(0);
	for (let index = closers.length - 1; index >= 0; index--) await closers[index]!();
	vi.restoreAllMocks();
});

async function fixture() {
	const keypair = await Keypair.generate();
	const facilitator = await Keypair.generate();
	const merchant = await Keypair.generate();
	const mint = await Keypair.generate();
	const session: VegakeyAccountSession = {
		id: "example-session",
		expiresAt: Date.now() + 3_600_000,
		account: { id: "example-account", address: keypair.address, chain: CHAIN },
	};
	const accounts: VegakeyAccountClient = createVegakeyAccountClient({
		provider: {
			beginPasskey: async ({ mode }) => ({
				id: "challenge",
				mode,
				options: {},
				expiresAt: Date.now() + 60_000,
			}),
			completePasskey: async () => session,
			signOut: async () => undefined,
		},
		passkeys: { get: async () => ({}), create: async () => ({}) },
	});
	cleanup.push(() => accounts.close());
	await accounts.signIn();
	const sign = vi.fn<VegakeySolanaTransactionSigner["signTransaction"]>(
		async ({ transaction: wire }) => {
			const signed = VersionedTransaction.deserialize(wire);
			await signed.sign([keypair]);
			return signed.serialize();
		},
	);
	const wallet: VegakeyWallet = createVegakeyWallet({
		accounts,
		chain: CHAIN,
		signer: { signTransaction: sign },
	});
	cleanup.push(() => wallet.dispose());
	const account = (await wallet.features["standard:connect"].connect()).accounts[0]!;
	const options: X402FetchOptions = {
		wallet,
		account,
		chain: CHAIN,
		network: NETWORK,
		rpcUrl: "http://127.0.0.1:1",
		policy: {
			resource: RESOURCE,
			asset: mint.address,
			payTo: merchant.address,
			maxAmount: 100n,
			feePayer: facilitator.address,
		},
	};
	return { keypair, facilitator, merchant, mint, wallet, account, sign, options };
}

function transaction(payer: Keypair, account: Keypair, other?: Keypair) {
	return new VersionedTransaction(
		new TransactionMessage({
			payerKey: payer.publicKey,
			recentBlockhash: blockhash(SYSTEM),
			instructions: [
				new TransactionInstruction({
					programId: new PublicKey(SYSTEM),
					data: Uint8Array.of(1, 2, 3),
					keys: [account, ...(other ? [other] : [])].map((key) => ({
						pubkey: key.publicKey,
						isSigner: true,
						isWritable: false,
					})),
				}),
			],
		}).compileToV1Message({
			computeUnitLimit: 20_000,
			loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
			priorityFeeLamports: 1n,
		}),
	);
}

function kitTransaction(tx: VersionedTransaction) {
	// Wire decoding does not carry the caller's lifetime/size refinement.
	return {
		...getTransactionDecoder().decode(tx.serialize()),
		lifetimeConstraint: { blockhash: SYSTEM, lastValidBlockHeight: 100n },
	} as Parameters<TransactionPartialSigner["signTransactions"]>[0][number];
}

function challenge(options: X402FetchOptions): PaymentRequired {
	return {
		x402Version: 2,
		resource: { url: RESOURCE },
		accepts: [
			{
				scheme: "exact",
				network: NETWORK,
				asset: options.policy.asset,
				payTo: options.policy.payTo,
				amount: "100",
				maxTimeoutSeconds: 60,
				extra: { feePayer: options.policy.feePayer, transactionVersions: [1] },
			},
		],
	};
}

function unpaid(required: PaymentRequired) {
	return new Response("Payment required", {
		status: 402,
		headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required) },
	});
}

async function rpcFixture() {
	const calls: string[] = [];
	const mint = Buffer.alloc(82);
	mint[44] = 6;
	mint[45] = 1;
	const server: Server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		const rpc = JSON.parse(body) as { id: number; method: string };
		calls.push(rpc.method);
		const value =
			rpc.method === "getAccountInfo"
				? {
						data: [mint.toString("base64"), "base64"],
						executable: false,
						lamports: 1_000_000,
						owner: TOKEN,
						rentEpoch: 0,
						space: 82,
					}
				: rpc.method === "getLatestBlockhash"
					? { blockhash: SYSTEM, lastValidBlockHeight: 100 }
					: undefined;
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify({
				jsonrpc: "2.0",
				id: rpc.id,
				...(value
					? { result: { context: { slot: 1 }, value } }
					: { error: { code: -32601, message: "Unexpected RPC method" } }),
			}),
		);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	cleanup.push(
		() =>
			new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve())),
			),
	);
	const port = (server.address() as { port: number }).port;
	return { url: `http://127.0.0.1:${port}`, calls };
}

describe("Wallet Standard partial signer", () => {
	it("signs a real v1 message, preserves prior signatures, and returns only the wallet signature", async () => {
		const f = await fixture();
		const other = await Keypair.generate();
		const tx = transaction(f.facilitator, f.keypair, other);
		await tx.sign([other]);
		const before = tx.serialize();
		const kit = kitTransaction(tx);
		const signer = createVegakeyX402Signer(f.wallet, f.account, CHAIN);
		const [signatures] = await signer.signTransactions([kit]);
		expect(Object.keys(signatures!)).toEqual([f.account.address]);
		expect(
			await f.keypair.publicKey.verifySignature(
				signatures![signer.address]!,
				tx.message.serialize(),
			),
		).toBe(true);
		expect(tx.serialize()).toEqual(before);
		const wire = getTransactionEncoder().encode({
			...kit,
			signatures: { ...kit.signatures, ...signatures },
		});
		const signed = VersionedTransaction.deserialize(Uint8Array.from(wire));
		expect(signed.message.serialize()).toEqual(tx.message.serialize());
		expect(signed.signatures[0]!.every((byte) => byte === 0)).toBe(true);
		expect(signed.signatures[2]).toEqual(tx.signatures[2]);
	});

	it("rejects malformed transactions before invoking the account signer", async () => {
		const f = await fixture();
		const kit = kitTransaction(transaction(f.facilitator, f.keypair));
		const malformed = { ...kit, messageBytes: Uint8Array.of(255) } as unknown as typeof kit;
		await expect(
			createVegakeyX402Signer(f.wallet, f.account, CHAIN).signTransactions([malformed]),
		).rejects.toThrow();
		expect(f.sign).not.toHaveBeenCalled();
	});

	it("rejects an underlying signer that changes the message", async () => {
		const f = await fixture();
		f.sign.mockImplementationOnce(async () => {
			const changed = transaction(f.facilitator, f.keypair);
			changed.message.recentBlockhash = blockhash(f.merchant.address);
			await changed.sign([f.keypair]);
			return changed.serialize();
		});
		await expect(
			createVegakeyX402Signer(f.wallet, f.account, CHAIN).signTransactions([
				kitTransaction(transaction(f.facilitator, f.keypair)),
			]),
		).rejects.toThrow("unchanged transaction");
	});

	it("rejects adding a facilitator signature even when the SDK accepts the partial result", async () => {
		const f = await fixture();
		f.sign.mockImplementationOnce(async ({ transaction: wire }) => {
			const tx = VersionedTransaction.deserialize(wire);
			await tx.sign([f.keypair, f.facilitator]);
			return tx.serialize();
		});
		await expect(
			createVegakeyX402Signer(f.wallet, f.account, CHAIN).signTransactions([
				kitTransaction(transaction(f.facilitator, f.keypair)),
			]),
		).rejects.toThrow("another signer's signature");
	});

	it("propagates wallet rejection without retrying", async () => {
		const f = await fixture();
		f.sign.mockRejectedValueOnce(new Error("User rejected"));
		await expect(
			createVegakeyX402Signer(f.wallet, f.account, CHAIN).signTransactions([
				kitTransaction(transaction(f.facilitator, f.keypair)),
			]),
		).rejects.toThrow("signing request failed");
		expect(f.sign).toHaveBeenCalledTimes(1);
	});
});

describe("x402 v2 exact fetch", () => {
	it("uses the real x402 client and RPC to pay with an unsigned facilitator slot", async () => {
		const f = await fixture();
		const rpc = await rpcFixture();
		const requests: Request[] = [];
		const required = challenge(f.options);
		const fetchMock = mockFetch(async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			if (!request.headers.has("PAYMENT-SIGNATURE")) return unpaid(required);
			const payload = decodePaymentSignatureHeader(request.headers.get("PAYMENT-SIGNATURE")!);
			expect(payload.x402Version).toBe(2);
			expect(payload.resource?.url).toBe(RESOURCE);
			const wire = Buffer.from(payload.payload.transaction as string, "base64");
			const tx = VersionedTransaction.deserialize(wire);
			expect(tx.message.version).toBe(1);
			expect(tx.message.staticAccountKeys[0]!.toBase58()).toBe(f.facilitator.address);
			expect(tx.signatures[0]!.every((byte) => byte === 0)).toBe(true);
			expect(
				await f.keypair.publicKey.verifySignature(tx.signatures[1]!, tx.message.serialize()),
			).toBe(true);
			return new Response("paid resource", { status: 200 });
		});
		const response = await createX402Fetch({ ...f.options, rpcUrl: rpc.url, fetch: fetchMock })(
			RESOURCE,
		);
		expect(await response.text()).toBe("paid resource");
		expect(requests).toHaveLength(2);
		expect(
			requests.every((request) => request.url === RESOURCE && request.redirect === "error"),
		).toBe(true);
		expect(f.sign).toHaveBeenCalledTimes(1);
		expect(rpc.calls).toEqual(["getAccountInfo", "getLatestBlockhash"]);
	});

	it.each([
		[
			"overpriced",
			(p: PaymentRequired) => {
				p.accepts[0]!.amount = "101";
			},
		],
		[
			"zero",
			(p: PaymentRequired) => {
				p.accepts[0]!.amount = "0";
			},
		],
		[
			"negative",
			(p: PaymentRequired) => {
				p.accepts[0]!.amount = "-1";
			},
		],
		[
			"malformed amount",
			(p: PaymentRequired) => {
				p.accepts[0]!.amount = "1e2";
			},
		],
		[
			"wrong asset",
			(p: PaymentRequired) => {
				p.accepts[0]!.asset = SYSTEM;
			},
		],
		[
			"wrong recipient",
			(p: PaymentRequired) => {
				p.accepts[0]!.payTo = SYSTEM;
			},
		],
		[
			"wrong network",
			(p: PaymentRequired) => {
				p.accepts[0]!.network = "solana:other";
			},
		],
		[
			"wrong scheme",
			(p: PaymentRequired) => {
				p.accepts[0]!.scheme = "upto";
			},
		],
		[
			"wrong resource",
			(p: PaymentRequired) => {
				p.resource.url += "/other";
			},
		],
		[
			"wrong fee payer",
			(p: PaymentRequired) => {
				p.accepts[0]!.extra!.feePayer = SYSTEM;
			},
		],
		[
			"splits",
			(p: PaymentRequired) => {
				p.accepts[0]!.extra!.splits = [{ payTo: SYSTEM, amount: "1" }];
			},
		],
		[
			"fees",
			(p: PaymentRequired) => {
				p.accepts[0]!.extra!.feeRecipient = SYSTEM;
			},
		],
		[
			"unknown extra",
			(p: PaymentRequired) => {
				p.accepts[0]!.extra!.surprise = true;
			},
		],
		[
			"unknown flow",
			(p: PaymentRequired) => {
				p.accepts[0]!.extra!.paymentFlow = "unknown";
			},
		],
		[
			"upfront flow",
			(p: PaymentRequired) => {
				p.accepts[0]!.extra!.paymentFlow = "upfront";
			},
		],
		[
			"unknown transfer method",
			(p: PaymentRequired) => {
				p.accepts[0]!.extra!.assetTransferMethod = "unknown";
			},
		],
		[
			"v0 only",
			(p: PaymentRequired) => {
				p.accepts[0]!.extra!.transactionVersions = [0];
			},
		],
		[
			"extensions",
			(p: PaymentRequired) => {
				p.extensions = { surprise: {} };
			},
		],
	])("rejects %s before signing", async (_name, mutate) => {
		const f = await fixture();
		const required = challenge(f.options);
		mutate(required);
		const fetchMock = mockFetch(async () => unpaid(required));
		await expect(createX402Fetch({ ...f.options, fetch: fetchMock })(RESOURCE)).rejects.toThrow();
		expect(f.sign).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("rejects a different request URL before fetching", async () => {
		const f = await fixture();
		const fetchMock = mockFetch();
		await expect(
			createX402Fetch({ ...f.options, fetch: fetchMock })(`${RESOURCE}?other=1`),
		).rejects.toThrow("approved resource");
		expect(fetchMock).not.toHaveBeenCalled();
		expect(f.sign).not.toHaveBeenCalled();
	});

	it("rejects a mismatched configured network and a wallet-funded fee payer", async () => {
		const f = await fixture();
		expect(() => createX402Fetch({ ...f.options, network: "solana:other" })).toThrow("match");
		expect(() =>
			createX402Fetch({
				...f.options,
				policy: { ...f.options.policy, feePayer: f.account.address },
			}),
		).toThrow("separate");
	});
});
