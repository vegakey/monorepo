import {
	address,
	getCompiledTransactionMessageDecoder,
	getTransactionDecoder,
	getTransactionEncoder,
	type TransactionPartialSigner,
} from "@solana/kit";
import type { WalletAccount } from "@wallet-standard/core";
import type { VegakeyAccountChain } from "@vegakey/sdk/accounts";
import type { VegakeyWallet } from "@vegakey/sdk/wallet";
import { x402Client } from "@x402/core/client";
import type { Network, PaymentRequirements } from "@x402/core/types";
import { wrapFetchWithPayment } from "@x402/fetch";
import { ExactSvmScheme } from "@x402/svm/exact/client";

const equalBytes = (a: ArrayLike<number>, b: ArrayLike<number>) =>
	a.length === b.length && Array.from(a).every((value, index) => value === b[index]);

/** Adapt Wallet Standard's v1 wire transactions to Kit's partial signer contract. */
export function createVegakeyX402Signer(
	wallet: VegakeyWallet,
	account: WalletAccount,
	chain: VegakeyAccountChain,
): TransactionPartialSigner {
	const signerAddress = address(account.address);
	return Object.freeze({
		address: signerAddress,
		async signTransactions(transactions, config) {
			config?.abortSignal?.throwIfAborted();
			const wires = transactions.map((transaction) =>
				Uint8Array.from(getTransactionEncoder().encode(transaction)),
			);
			const outputs = await wallet.features["solana:signTransaction"].signTransaction(
				...wires.map((transaction) => ({ account, chain, transaction })),
			);
			config?.abortSignal?.throwIfAborted();
			if (outputs.length !== wires.length) throw new Error("Wallet returned an invalid batch.");
			return outputs.map((output, index) => {
				const before = getTransactionDecoder().decode(wires[index]!);
				const after = getTransactionDecoder().decode(output.signedTransaction);
				if (!equalBytes(before.messageBytes, after.messageBytes))
					throw new Error("Wallet changed the transaction message.");
				if (!(signerAddress in before.signatures))
					throw new Error("Wallet account must be a required signer.");
				for (const [key, signature] of Object.entries(before.signatures)) {
					if (key === signerAddress) continue;
					const returned = after.signatures[address(key)];
					if (
						signature === null ? returned !== null : !returned || !equalBytes(signature, returned)
					)
						throw new Error("Wallet changed another signer's signature.");
				}
				const signature = after.signatures[signerAddress];
				if (!signature || !signature.some((byte) => byte !== 0))
					throw new Error("Wallet did not return the account signature.");
				// Never return another signer's slot, including the facilitator's empty slot.
				return Object.freeze({ [signerAddress]: signature });
			});
		},
	} satisfies TransactionPartialSigner);
}

export interface X402PaymentPolicy {
	resource: string;
	asset: string;
	payTo: string;
	maxAmount: bigint;
	/** The trusted facilitator pays Solana fees and signs only during settlement. */
	feePayer: string;
}

export interface X402FetchOptions {
	wallet: VegakeyWallet;
	account: WalletAccount;
	chain: VegakeyAccountChain;
	network: Network;
	rpcUrl: string;
	policy: X402PaymentPolicy;
	fetch?: typeof globalThis.fetch;
}

const NETWORKS: Record<VegakeyAccountChain, Network> = {
	"solana:mainnet": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
	"solana:devnet": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
	"solana:testnet": "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z",
};

function assertQuote(quote: PaymentRequirements, network: Network, policy: X402PaymentPolicy) {
	if (
		quote.scheme !== "exact" ||
		quote.network !== network ||
		quote.asset !== policy.asset ||
		quote.payTo !== policy.payTo ||
		!/^\d+$/.test(quote.amount) ||
		BigInt(quote.amount) <= 0n ||
		BigInt(quote.amount) > policy.maxAmount ||
		!Number.isSafeInteger(quote.maxTimeoutSeconds) ||
		quote.maxTimeoutSeconds <= 0
	)
		throw new Error("Payment quote violates the approved policy.");
	const extra = quote.extra;
	const allowed = new Set([
		"feePayer",
		"transactionVersions",
		"paymentFlow",
		"assetTransferMethod",
	]);
	if (
		!extra ||
		Object.keys(extra).some((key) => !allowed.has(key)) ||
		extra.feePayer !== policy.feePayer ||
		(extra.paymentFlow !== undefined && extra.paymentFlow !== "authorization") ||
		(extra.assetTransferMethod !== undefined && extra.assetTransferMethod !== "default") ||
		!Array.isArray(extra.transactionVersions) ||
		!extra.transactionVersions.includes(1) ||
		extra.transactionVersions.some((version: unknown) => version !== 0 && version !== 1)
	)
		throw new Error("Payment quote contains unapproved extra terms.");
}

/** Pay one approved resource using x402 v2 exact SVM and a connected Vegakey wallet. */
export function createX402Fetch(
	options: X402FetchOptions,
): ReturnType<typeof wrapFetchWithPayment> {
	const { wallet, account, chain, network, rpcUrl } = options;
	const policy = Object.freeze({ ...options.policy });
	const resource = new URL(policy.resource).href;
	if (NETWORKS[chain] !== network || !account.chains.includes(chain))
		throw new Error("The x402 network must match the wallet chain.");
	address(policy.asset);
	address(policy.payTo);
	address(policy.feePayer);
	if (policy.feePayer === account.address || policy.maxAmount <= 0n)
		throw new Error("Use a separate approved facilitator fee payer and a positive payment cap.");
	const signer = createVegakeyX402Signer(wallet, account, chain);
	const transport = options.fetch ?? globalThis.fetch;
	return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const request = new Request(input, { ...init, redirect: "error" });
		if (request.url !== resource) throw new Error("Request URL is outside the approved resource.");
		// Per-call clients keep the resource and approval hooks isolated across concurrent calls.
		const boundedSigner: TransactionPartialSigner = {
			address: signer.address,
			async signTransactions(transactions, config) {
				for (const transaction of transactions) {
					const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
					if (
						message.version !== 1 ||
						message.staticAccounts[0] !== policy.feePayer ||
						Object.keys(transaction.signatures).length !== 2 ||
						!(signer.address in transaction.signatures) ||
						transaction.signatures[address(policy.feePayer)] !== null
					)
						throw new Error("Payment transaction has an unapproved fee payer or signer set.");
				}
				return signer.signTransactions(transactions, config);
			},
		};
		const client = x402Client.fromConfig({
			schemes: [
				{
					network,
					client: new ExactSvmScheme(boundedSigner, { rpcUrl, transactionVersions: [1] }),
				},
			],
			spendControls: {
				allowedAssets: [
					{ network, asset: policy.asset, maxAmountPerPayment: policy.maxAmount.toString() },
				],
			},
		});
		client.registerPolicy((version, quotes) =>
			version === 2
				? quotes.filter((quote) => {
						try {
							assertQuote(quote, network, policy);
							return true;
						} catch {
							return false;
						}
					})
				: [],
		);
		client.onBeforePaymentCreation(async ({ paymentRequired, selectedRequirements }) => {
			if (paymentRequired.x402Version !== 2 || paymentRequired.resource?.url !== request.url)
				throw new Error("Payment challenge is for a different resource.");
			if (paymentRequired.extensions && Object.keys(paymentRequired.extensions).length)
				throw new Error("Payment extensions have not been approved.");
			assertQuote(selectedRequirements, network, policy);
		});
		const scopedTransport = Object.assign(
			async (target: RequestInfo | URL, fetchInit?: RequestInit) => {
				const outgoing = new Request(target, fetchInit);
				if (outgoing.url !== resource)
					throw new Error("Payment request left the approved resource.");
				const response = await transport(outgoing);
				if (response.url && response.url !== resource)
					throw new Error("Response came from a different resource.");
				return response;
			},
			{ preconnect: transport.preconnect },
		);
		return wrapFetchWithPayment(scopedTransport, client)(request);
	};
}
