// @vitest-environment node
import { createRequire } from "node:module";
import { blockhash } from "@solana/kit";
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { isWalletAdapterCompatibleStandardWallet } from "@solana/wallet-adapter-base";
import { StandardWalletAdapter } from "@solana/wallet-standard-wallet-adapter-base";
import { getWallets } from "@wallet-standard/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createVegakeyAccountClient,
	type VegakeyAccountClient,
	type VegakeyAccountProvider,
} from "../src/accounts";
import { registerVegakeyWallet, type VegakeyWallet } from "../src/wallet";

// Exercise the actual adapter's web3.js v1 runtime against the SDK's v3 wire boundary.
const require = createRequire(import.meta.url);
const adapterRequire = createRequire(
	require.resolve("@solana/wallet-standard-wallet-adapter-base"),
);
type AdapterTransaction = Parameters<NonNullable<StandardWalletAdapter["signTransaction"]>>[0];
const web3v1 = adapterRequire("@solana/web3.js") as {
	Transaction: { from(bytes: Uint8Array): AdapterTransaction };
	VersionedTransaction: { deserialize(bytes: Uint8Array): AdapterTransaction };
};
const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const dispose of cleanup.splice(0).toReversed()) dispose();
	vi.unstubAllGlobals();
});

async function fixture(messages = false) {
	// Node supplies real WebCrypto; these globals enable the adapter's browser availability check.
	vi.stubGlobal("window", new EventTarget());
	vi.stubGlobal("document", {});
	const keypair = await Keypair.generate();
	const address = keypair.publicKey.toBase58();
	const provider: VegakeyAccountProvider = {
		beginPasskey: async ({ mode }) => ({
			id: "challenge",
			mode,
			expiresAt: Date.now() + 10_000,
			options: {},
		}),
		completePasskey: async () => ({
			id: "session",
			expiresAt: Date.now() + 60_000,
			account: { id: "account", address, chain: "solana:devnet" },
		}),
		signOut: async () => undefined,
		grantAgentAccess: async () => {
			throw new Error("Unused");
		},
		listAgentGrants: async () => [],
		revokeAgentAccess: async () => {
			throw new Error("Unused");
		},
	};
	const accounts: VegakeyAccountClient = createVegakeyAccountClient({
		provider,
		passkeys: { create: async () => ({}), get: async () => ({}) },
	});
	cleanup.push(() => accounts.close());
	const connect = vi.fn(() => accounts.signIn());
	const wallet: VegakeyWallet = registerVegakeyWallet({
		accounts,
		chain: "solana:devnet",
		...(messages
			? { signMessage: async ({ message }: { message: Uint8Array }) => keypair.signBytes(message) }
			: {}),
		connect,
		signer: {
			signTransaction: async ({ transaction }) => {
				const signed = VersionedTransaction.deserialize(transaction);
				await signed.sign([keypair]);
				return signed.serialize();
			},
		},
	});
	cleanup.push(() => wallet.dispose());
	// This published adapter's type union predates v1. Its runtime can still
	// discover the provider and must reject its unsupported signing formats.
	const adapter = new StandardWalletAdapter({
		wallet: wallet as unknown as ConstructorParameters<typeof StandardWalletAdapter>[0]["wallet"],
	});
	adapter.on("error", () => undefined);
	cleanup.push(() => adapter.destroy());
	const message = new TransactionMessage({
		payerKey: keypair.publicKey,
		recentBlockhash: blockhash("11111111111111111111111111111111"),
		instructions: [],
	});
	return { accounts, wallet, adapter, connect, address, message };
}

describe("Solana Wallet Adapter interoperability", () => {
	it("discovers Vegakey with its identity and removes it on disposal", async () => {
		const { wallet, adapter, address, connect } = await fixture();
		expect(getWallets().get()).toContain(wallet);
		expect(isWalletAdapterCompatibleStandardWallet(wallet)).toBe(true);
		expect(adapter.name).toBe("Vegakey");
		expect(adapter.icon).toMatch(/^data:image\/svg\+xml;base64,/);
		expect(adapter.readyState).toBe("Installed");
		await expect(adapter.autoConnect()).rejects.toThrow();
		expect(connect).not.toHaveBeenCalled();
		await adapter.connect();
		expect(adapter.publicKey?.toBase58()).toBe(address);
		expect(adapter.supportedTransactionVersions).toEqual(new Set([1]));
		expect(adapter.signMessage).toBeUndefined();
		const unregister = vi.fn();
		const off = getWallets().on("unregister", unregister);
		cleanup.push(off);
		wallet.dispose();
		expect(getWallets().get()).not.toContain(wallet);
		expect(unregister).toHaveBeenCalledWith(wallet);
		expect(adapter.connected).toBe(false);
	});

	it("rejects legacy and v0 transactions from the older Wallet Adapter runtime", async () => {
		const { adapter, message } = await fixture();
		await adapter.connect();
		const legacy = new VersionedTransaction(message.compileToLegacyMessage());
		const v0 = new VersionedTransaction(message.compileToV0Message());
		for (const transaction of [
			web3v1.Transaction.from(legacy.serialize()),
			web3v1.VersionedTransaction.deserialize(v0.serialize()),
		]) {
			await expect(adapter.signTransaction!(transaction)).rejects.toThrow();
		}
	});

	it("exposes optional Ed25519 message signing through the actual adapter", async () => {
		const { adapter, address } = await fixture(true);
		await adapter.connect();
		const message = Uint8Array.of(4, 5, 6);
		const signature = await adapter.signMessage!(message);
		expect(await new PublicKey(address).verifySignature(signature, message)).toBe(true);
	});

	it("clears adapter access on account sign-out and keeps the host client on disconnect", async () => {
		const { adapter, accounts } = await fixture();
		await adapter.connect();
		await adapter.disconnect();
		expect(adapter.connected).toBe(false);
		expect(accounts.getState().status).toBe("signed-in");
		await adapter.connect();
		await accounts.signOut();
		expect(adapter.connected).toBe(false);
		expect(adapter.publicKey).toBeNull();
	});
});
