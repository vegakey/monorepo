import assert from "node:assert/strict";
import { createVegakeyAccountClient } from "@vegakey/sdk/accounts";
import { createMockAccountAdapters } from "@vegakey/sdk/testing";
import { createVegakeyWallet } from "@vegakey/sdk/wallet";
import { VersionedTransaction } from "@solana/web3.js";
import { x402Facilitator } from "@x402/core/facilitator";
import {
	decodePaymentSignatureHeader,
	decodePaymentResponseHeader,
	encodePaymentRequiredHeader,
	encodePaymentResponseHeader,
} from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { toFacilitatorSvmSigner } from "@x402/svm";
import { ExactSvmScheme } from "@x402/svm/exact/facilitator";
import { createX402Fetch } from "./client";
import { DEMO_CHAIN, DEMO_NETWORK, PRICE, provisionTokens, startLocalnet } from "./localnet";

/** Full local HTTP 402 -> wallet signature -> SPL settlement -> HTTP 200 demo. */
export async function runDemo() {
	const localnet = await startLocalnet();
	try {
		const tokens = await provisionTokens(localnet);
		const accounts = createVegakeyAccountClient(
			createMockAccountAdapters({
				account: { id: "local-buyer", address: tokens.buyer.address, chain: DEMO_CHAIN },
			}),
		);
		let signingRequests = 0;
		const wallet = createVegakeyWallet({
			accounts,
			chain: DEMO_CHAIN,
			signer: {
				async signTransaction({ transaction }) {
					signingRequests++;
					const signed = VersionedTransaction.deserialize(transaction);
					await signed.sign([tokens.buyer]);
					return signed.serialize();
				},
			},
		});
		const facilitator = new x402Facilitator().register(
			DEMO_NETWORK,
			new ExactSvmScheme(
				toFacilitatorSvmSigner(tokens.feePayer, { defaultRpcUrl: localnet.rpcUrl }),
				undefined,
				{ transactionVersions: [1] },
			),
		);
		const requirements: PaymentRequirements = {
			scheme: "exact",
			network: DEMO_NETWORK,
			amount: PRICE.toString(),
			asset: tokens.mint.address,
			payTo: tokens.seller.address,
			maxTimeoutSeconds: 60,
			extra: { feePayer: tokens.feePayer.address, transactionVersions: [1] },
		};
		let challenges = 0;
		let settlements = 0;
		let lastPayment: string | null = null;
		const servedStatuses: number[] = [];
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				const url = new URL(request.url);
				if (url.pathname !== "/paid" || request.method !== "GET")
					return new Response("Not found", { status: 404 });
				const resource = {
					url: url.href,
					description: "Local x402 paid resource",
					mimeType: "application/json",
				};
				const header = request.headers.get("PAYMENT-SIGNATURE");
				if (!header) {
					challenges++;
					servedStatuses.push(402);
					const required: PaymentRequired = { x402Version: 2, resource, accepts: [requirements] };
					return Response.json(required, {
						status: 402,
						headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required) },
					});
				}
				try {
					const payment = decodePaymentSignatureHeader(header);
					// The server trusts its own quote, never client-supplied payment terms.
					assert.deepEqual(payment.accepted, requirements);
					assert.equal(payment.resource?.url, resource.url);
					const verification = await facilitator.verify(payment, requirements);
					if (!verification.isValid) return Response.json(verification, { status: 402 });
					assert.equal(verification.payer, tokens.buyer.address);
					const settlement = await facilitator.settle(payment, requirements);
					if (!settlement.success) return Response.json(settlement, { status: 402 });
					settlements++;
					lastPayment = header;
					servedStatuses.push(200);
					return Response.json(
						{ message: "Paid resource unlocked", payer: verification.payer },
						{
							headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(settlement) },
						},
					);
				} catch (error) {
					return Response.json(
						{ error: error instanceof Error ? error.message : String(error) },
						{ status: 402 },
					);
				}
			},
		});
		try {
			const account = (await wallet.features["standard:connect"].connect()).accounts[0]!;
			const resource = new URL("/paid", server.url).href;
			const fetchPaid = createX402Fetch({
				wallet,
				account,
				chain: DEMO_CHAIN,
				network: DEMO_NETWORK,
				rpcUrl: localnet.rpcUrl,
				policy: {
					resource,
					asset: tokens.mint.address,
					payTo: tokens.seller.address,
					feePayer: tokens.feePayer.address,
					maxAmount: PRICE,
				},
			});
			const buyerBefore = await tokens.balance(tokens.source);
			const sellerBefore = await tokens.balance(tokens.destination);
			const response = await fetchPaid(resource);
			const body = await response.json();
			assert.equal(response.status, 200, JSON.stringify(body));
			assert.deepEqual(servedStatuses, [402, 200]);
			assert.equal(challenges, 1);
			assert.equal(settlements, 1);
			assert.equal(signingRequests, 1);
			const receipt = decodePaymentResponseHeader(response.headers.get("PAYMENT-RESPONSE")!);
			assert.equal(receipt.success, true);
			assert.equal(receipt.network, DEMO_NETWORK);
			assert.ok(receipt.transaction);
			assert.equal(receipt.payer, tokens.buyer.address);
			const transactionStatus = await localnet.rpc<{
				value: Array<{ err: unknown; confirmationStatus: string } | null>;
			}>("getSignatureStatuses", [[receipt.transaction], { searchTransactionHistory: true }]);
			assert.ok(transactionStatus.value[0]);
			assert.equal(transactionStatus.value[0]!.err, null);
			assert.ok(
				["confirmed", "finalized"].includes(transactionStatus.value[0]!.confirmationStatus),
			);
			const buyerAfter = await tokens.balance(tokens.source);
			const sellerAfter = await tokens.balance(tokens.destination);
			assert.equal(buyerBefore - buyerAfter, PRICE);
			assert.equal(sellerAfter - sellerBefore, PRICE);
			assert.ok(lastPayment);
			// Replaying the same signed payment must never unlock another response.
			const replay = await fetch(resource, { headers: { "PAYMENT-SIGNATURE": lastPayment! } });
			assert.equal(replay.status, 402, "A payment must not be accepted twice");
			assert.equal(settlements, 1);
			assert.equal(await tokens.balance(tokens.destination), sellerAfter);
			console.log(
				JSON.stringify(
					{
						environment: "offline Localnet simulator (Devnet identifier)",
						http: servedStatuses,
						replayStatus: replay.status,
						resource: body,
						payment: receipt,
						asset: tokens.mint.address,
						decimals: 6,
						buyer: { before: buyerBefore.toString(), after: buyerAfter.toString() },
						seller: { before: sellerBefore.toString(), after: sellerAfter.toString() },
						walletSigningRequests: signingRequests,
					},
					null,
					2,
				),
			);
		} finally {
			await server.stop(true);
			wallet.dispose();
			accounts.close();
		}
	} finally {
		await localnet.close();
	}
}

if (import.meta.main) {
	await runDemo().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
