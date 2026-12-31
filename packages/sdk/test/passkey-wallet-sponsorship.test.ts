// @vitest-environment node
import {
	PublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createPasskeyWalletSponsorship,
	createPasskeyWalletSponsorshipProxy,
	type PasskeyWalletSponsorshipOptions,
} from "../src/passkey-wallet-sponsorship";

const ADDRESS = "11111111111111111111111111111111";
const OTHER = "So11111111111111111111111111111111111111112";
const ENDPOINT = "https://kora.example.test/";
const payer = { signer_address: ADDRESS, payment_address: OTHER };
function transaction(version: 0 | 1 = 1, dataBytes = 0): Uint8Array {
	const message = new TransactionMessage({
		payerKey: new PublicKey(ADDRESS),
		recentBlockhash: ADDRESS as TransactionMessage["recentBlockhash"],
		instructions: [
			new TransactionInstruction({
				programId: new PublicKey(OTHER),
				keys: [],
				data: new Uint8Array(dataBytes),
			}),
		],
	});
	return new VersionedTransaction(
		version === 1
			? message.compileToV1Message({
					computeUnitLimit: 1_400_000,
					loadedAccountsDataSizeLimit: 67_108_864,
					priorityFeeLamports: 0n,
				})
			: message.compileToV0Message(),
	).serialize();
}
const WIRE = transaction();
const ENCODED = btoa(String.fromCharCode(...WIRE));
const signed = { signer_pubkey: ADDRESS, signed_transaction: ENCODED };
function reply(result: unknown = payer, id: unknown = 1): Response {
	return Response.json({ jsonrpc: "2.0", id, result });
}
function fixture(responses: Response[] = [reply()]) {
	const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => responses.shift()!);
	const options = {
		network: "localnet" as const,
		url: ENDPOINT,
		authenticationKey: "server-secret",
		fetch,
	};
	return { fetch, options };
}
function pinned(options: Partial<PasskeyWalletSponsorshipOptions> = {}) {
	return createPasskeyWalletSponsorship({
		network: "localnet",
		url: ENDPOINT,
		authenticationKey: "server-secret",
		signerKey: ADDRESS,
		...options,
	});
}
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("passkey wallet sponsorship", () => {
	it.each([createPasskeyWalletSponsorship, createPasskeyWalletSponsorshipProxy])(
		"keeps explicit networks distinct with a shared endpoint, authentication key and signer: %s",
		async (createSponsor) => {
			const { fetch, options } = fixture([reply(), reply(signed, 2), reply(), reply(signed, 2)]);
			for (const network of ["localnet", "devnet"] as const) {
				const selected = { ...options, network };
				const sponsor = await createSponsor(selected);
				// Later caller mutation must not change the ledger used for signing.
				selected.network = network === "localnet" ? "devnet" : "localnet";
				await sponsor.signTransaction(WIRE);
			}
			expect(fetch.mock.calls.map(([url]) => url)).toEqual(Array(4).fill(ENDPOINT));
			expect(
				fetch.mock.calls.map(([, init]) => new Headers(init!.headers).get("x-vegakey-network")),
			).toEqual(["localnet", "localnet", "devnet", "devnet"]);
			for (const [, init] of fetch.mock.calls)
				expect(new Headers(init!.headers).get("x-api-key")).toBe(
					createSponsor === createPasskeyWalletSponsorship ? "server-secret" : null,
				);
		},
	);

	it.each([undefined, null, "", "mainnet", "testnet", "Devnet", " devnet", 42])(
		"rejects a missing or invalid network before discovery or pinned signing: %j",
		async (network) => {
			for (const createSponsor of [
				createPasskeyWalletSponsorship,
				createPasskeyWalletSponsorshipProxy,
			]) {
				for (const signerKey of [undefined, ADDRESS]) {
					const { fetch, options } = fixture();
					await expect(
						createSponsor({
							...options,
							network: network as PasskeyWalletSponsorshipOptions["network"],
							...(signerKey ? { signerKey } : {}),
						}),
					).rejects.toThrow("Sponsorship network must be localnet or devnet");
					expect(fetch).not.toHaveBeenCalled();
				}
			}
		},
	);

	it("discovers a signer using the official empty-parameter schema and pins it on every signing call", async () => {
		const { fetch, options } = fixture([reply(), reply(signed, 2), reply(signed, 3)]);
		const sponsor = await createPasskeyWalletSponsorship(options);
		expect(sponsor.address).toBe(ADDRESS);
		expect(Object.isFrozen(sponsor)).toBe(true);
		expect(Object.keys(sponsor).toSorted()).toEqual(["address", "signTransaction"]);
		expect(await sponsor.signTransaction(WIRE)).toEqual(WIRE);
		await sponsor.signTransaction(WIRE);
		expect(fetch.mock.calls.map(([, init]) => JSON.parse(init!.body as string))).toEqual([
			{ jsonrpc: "2.0", id: 1, method: "getPayerSigner", params: [] },
			{
				jsonrpc: "2.0",
				id: 2,
				method: "signTransaction",
				params: { transaction: ENCODED, signer_key: ADDRESS, sig_verify: false },
			},
			{
				jsonrpc: "2.0",
				id: 3,
				method: "signTransaction",
				params: { transaction: ENCODED, signer_key: ADDRESS, sig_verify: false },
			},
		]);
	});

	it("uses an explicitly selected signer without rotating the pool through discovery", async () => {
		const { fetch } = fixture([reply(signed)]);
		const sponsor = await pinned({ fetch });
		expect(fetch).not.toHaveBeenCalled();
		await sponsor.signTransaction(WIRE);
		expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string).params.signer_key).toBe(ADDRESS);
	});

	it("sends only explicit server headers and prevents cookie or redirect credential forwarding", async () => {
		const { fetch, options } = fixture();
		await createPasskeyWalletSponsorship(options);
		const [url, init] = fetch.mock.calls[0]!;
		expect(url).toBe(ENDPOINT);
		expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error" });
		expect(Object.fromEntries(new Headers(init!.headers))).toEqual({
			"content-type": "application/json",
			"x-vegakey-network": "localnet",
			"x-api-key": "server-secret",
		});
	});

	it("proxy does not inject service authentication", async () => {
		const { fetch, options } = fixture();
		await createPasskeyWalletSponsorshipProxy(options);
		expect(fetch.mock.calls[0]![1]!.credentials).toBe("same-origin");
		expect(Object.fromEntries(new Headers(fetch.mock.calls[0]![1]!.headers))).toEqual({
			"content-type": "application/json",
			"x-vegakey-network": "localnet",
		});
	});

	it("rejects service keys in browsers while permitting the proxy helper", async () => {
		vi.stubGlobal("window", {});
		await expect(pinned()).rejects.toThrow("server-only");
		await expect(
			createPasskeyWalletSponsorshipProxy({
				network: "localnet",
				url: ENDPOINT,
				signerKey: ADDRESS,
			}),
		).resolves.toHaveProperty("address", ADDRESS);
	});

	it.each([undefined, null, "", "   ", 42])(
		"requires a nonempty authentication key: %j",
		async (authenticationKey) => {
			const { fetch, options } = fixture();
			await expect(
				createPasskeyWalletSponsorship({
					...options,
					authenticationKey: authenticationKey as string,
				}),
			).rejects.toThrow("authenticationKey");
			expect(fetch).not.toHaveBeenCalled();
		},
	);

	it("uses the explicit authentication key on discovery and every signing request", async () => {
		const { fetch, options } = fixture([reply(), reply(signed, 2)]);
		const sponsor = await createPasskeyWalletSponsorship({
			...options,
			authenticationKey: "explicit-secret",
		});
		await sponsor.signTransaction(WIRE);
		for (const [, init] of fetch.mock.calls)
			expect(new Headers(init!.headers).get("x-api-key")).toBe("explicit-secret");
	});

	it.each(["http://localhost:8080/", "http://127.0.0.1:8080/", "http://[::1]:8080/", ENDPOINT])(
		"accepts HTTPS and loopback HTTP endpoints: %s",
		async (url) => {
			await expect(pinned({ url })).resolves.toHaveProperty("address", ADDRESS);
		},
	);
	it.each([
		"http://example.test/",
		"http://127.2.3.4/",
		"http://localhost.example.test/",
		"http://192.168.0.1/",
		"ftp://localhost/",
		"https://user:secret@example.test/",
		`${ENDPOINT}#fragment`,
		`${ENDPOINT}#`,
		"invalid",
	])("rejects unsafe endpoints: %s", async (url) => {
		await expect(pinned({ url })).rejects.toThrow();
	});

	it.each(["signer", "payment_destination", "signer_pubkey"])(
		"rejects the incorrect payer field alias %s",
		async (alias) => {
			const { options } = fixture([reply({ [alias]: ADDRESS, payment_address: ADDRESS })]);
			await expect(createPasskeyWalletSponsorship(options)).rejects.toThrow("public key");
		},
	);
	it.each([
		{},
		{ signer_address: ADDRESS },
		{ signer_address: ADDRESS, payment_address: 1 },
		{ signer_address: "0".repeat(32), payment_address: ADDRESS },
		{ signer_address: "1".repeat(33), payment_address: ADDRESS },
		{ signer_address: "z".repeat(44), payment_address: ADDRESS },
	])("validates both exact payer result fields: %j", async (result) => {
		const { options } = fixture([reply(result)]);
		await expect(createPasskeyWalletSponsorship(options)).rejects.toThrow("public key");
	});
	it.each(["", "0".repeat(32), "1".repeat(33)])(
		"rejects invalid explicit signer %s",
		async (signerKey) => {
			const { fetch } = fixture();
			await expect(pinned({ signerKey, fetch })).rejects.toThrow("public key");
			expect(fetch).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ jsonrpc: "1.0", id: 1, result: payer },
		{ jsonrpc: "2.0", id: "1", result: payer },
		{ jsonrpc: "2.0", id: 2, result: payer },
		{ jsonrpc: "2.0", id: null, result: payer },
		{ jsonrpc: "2.0", id: 1 },
		{ jsonrpc: "2.0", id: 1, result: payer, error: null },
		{ jsonrpc: "2.0", id: 1, result: null },
		{ jsonrpc: "2.0", id: 1, result: [] },
		[],
		null,
	])("rejects malformed JSON-RPC envelopes: %j", async (envelope) => {
		const { options } = fixture([Response.json(envelope)]);
		await expect(createPasskeyWalletSponsorship(options)).rejects.toThrow(/Invalid sponsorship/);
	});
	it.each([
		null,
		{},
		{ code: "-32000", message: "failed" },
		{ code: 0.5, message: "failed" },
		{ code: -32000, message: null },
	])("rejects malformed JSON-RPC errors: %j", async (error) => {
		const { options } = fixture([Response.json({ jsonrpc: "2.0", id: 1, error })]);
		await expect(createPasskeyWalletSponsorship(options)).rejects.toThrow(
			"Invalid sponsorship JSON-RPC error",
		);
	});
	it("preserves a valid RPC error code and message", async () => {
		const { options } = fixture([
			Response.json({
				jsonrpc: "2.0",
				id: 1,
				error: { code: -32000, message: "Policy denied", data: { error_type: "policy" } },
			}),
		]);
		await expect(createPasskeyWalletSponsorship(options)).rejects.toThrow(
			"Sponsorship RPC error -32000: Policy denied",
		);
	});
	it.each([new Response("down", { status: 503 }), new Response("not JSON"), new Response(null)])(
		"rejects HTTP errors, invalid JSON and missing bodies",
		async (response) => {
			const { options } = fixture([response]);
			await expect(createPasskeyWalletSponsorship(options)).rejects.toThrow();
		},
	);

	it.each([
		{ signed_transaction: ENCODED },
		{ ...signed, signer_pubkey: OTHER },
		{ ...signed, signed_transaction: [1, 2, 3] },
		{ ...signed, signed_transaction: "" },
		{ ...signed, signed_transaction: "AQI" },
		{ ...signed, signed_transaction: "AB==" },
		{ ...signed, signed_transaction: "AQID\n" },
		{ ...signed, signed_transaction: "_w==" },
		{ ...signed, signed_transaction: btoa("a".repeat(4097)) },
		{ ...signed, lighthouse_assertion_added: "false" },
	])("validates exact signing fields, signer binding and canonical base64: %j", async (result) => {
		const { fetch } = fixture([reply(result)]);
		const sponsor = await pinned({ fetch });
		await expect(sponsor.signTransaction(WIRE)).rejects.toThrow();
	});
	it("accepts the optional typed Lighthouse response field", async () => {
		const { fetch } = fixture([reply({ ...signed, lighthouse_assertion_added: false })]);
		const sponsor = await pinned({ fetch });
		await expect(sponsor.signTransaction(WIRE)).resolves.toEqual(WIRE);
	});
	it("rejects empty and oversized transaction inputs before transport", async () => {
		const { fetch } = fixture();
		const sponsor = await pinned({ fetch });
		await expect(sponsor.signTransaction(new Uint8Array())).rejects.toThrow("1 to 4096");
		await expect(sponsor.signTransaction(new Uint8Array(4097))).rejects.toThrow("1 to 4096");
		expect(fetch).not.toHaveBeenCalled();
	});

	it("accepts v1 transactions through the complete 4096-byte wire limit", async () => {
		let wire = transaction(1, 3800);
		let dataBytes = 3800;
		while (wire.length !== 4096) {
			dataBytes += 4096 - wire.length;
			wire = transaction(1, dataBytes);
		}
		const { fetch } = fixture([
			reply({ ...signed, signed_transaction: btoa(String.fromCharCode(...wire)) }),
		]);
		const sponsor = await pinned({ fetch });
		await expect(sponsor.signTransaction(wire)).resolves.toEqual(wire);
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("rejects v0 and malformed input bytes before transport", async () => {
		const { fetch } = fixture();
		const sponsor = await pinned({ fetch });
		for (const wire of [transaction(0), Uint8Array.of(1, 2, 3)]) {
			await expect(sponsor.signTransaction(wire)).rejects.toThrow("transaction version 1");
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it("rejects v0 returned by the relayer", async () => {
		const { fetch } = fixture([
			reply({ ...signed, signed_transaction: btoa(String.fromCharCode(...transaction(0))) }),
		]);
		const sponsor = await pinned({ fetch });
		await expect(sponsor.signTransaction(WIRE)).rejects.toThrow("transaction version 1");
	});

	it.each([0, -1, 1.5, Infinity, 60_001])("bounds timeoutMs: %s", async (timeoutMs) => {
		await expect(pinned({ timeoutMs })).rejects.toThrow("timeoutMs");
	});
	it.each([0, -1, 1.5, Infinity, 1_048_577])(
		"bounds maxResponseBytes: %s",
		async (maxResponseBytes) => {
			await expect(pinned({ maxResponseBytes })).rejects.toThrow("maxResponseBytes");
		},
	);
	it("bounds declared bytes before reading the response body", async () => {
		const cancel = vi.fn();
		const response = new Response(new ReadableStream({ cancel }), {
			headers: { "content-length": "1000" },
		});
		const { options } = fixture([response]);
		await expect(
			createPasskeyWalletSponsorship({ ...options, maxResponseBytes: 100 }),
		).rejects.toThrow("byte limit");
		expect(cancel).toHaveBeenCalled();
	});
	it("bounds streamed bytes when content-length is missing or understated", async () => {
		for (const headers of [undefined, { "content-length": "1" }]) {
			const cancel = vi.fn();
			const response = new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new Uint8Array(80));
						controller.enqueue(new Uint8Array(80));
					},
					cancel,
				}),
				headers ? { headers } : {},
			);
			const { options } = fixture([response]);
			await expect(
				createPasskeyWalletSponsorship({ ...options, maxResponseBytes: 100 }),
			).rejects.toThrow("byte limit");
			expect(cancel).toHaveBeenCalled();
		}
	});
	it("counts UTF-8 bytes rather than decoded characters", async () => {
		const { options } = fixture([new Response("é".repeat(60))]);
		await expect(
			createPasskeyWalletSponsorship({ ...options, maxResponseBytes: 100 }),
		).rejects.toThrow("byte limit");
	});
	it("times out a fetch even when the transport ignores its abort signal", async () => {
		vi.useFakeTimers();
		const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise(() => {}));
		const operation = createPasskeyWalletSponsorship({
			network: "localnet",
			url: ENDPOINT,
			authenticationKey: "server-secret",
			fetch,
			timeoutMs: 20,
		});
		const rejected = expect(operation).rejects.toMatchObject({ name: "TimeoutError" });
		await vi.advanceTimersByTimeAsync(20);
		await rejected;
		expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});
	it("applies the deadline to stalled response bodies and cancels the stream", async () => {
		vi.useFakeTimers();
		const cancel = vi.fn();
		const { options } = fixture([new Response(new ReadableStream({ cancel }))]);
		const operation = createPasskeyWalletSponsorship({ ...options, timeoutMs: 20 });
		const rejected = expect(operation).rejects.toMatchObject({ name: "TimeoutError" });
		await vi.advanceTimersByTimeAsync(20);
		await rejected;
		expect(cancel).toHaveBeenCalled();
	});
	it("honors discovery cancellation before sending a request", async () => {
		const { fetch, options } = fixture();
		const controller = new AbortController();
		controller.abort();
		await expect(
			createPasskeyWalletSponsorship({ ...options, signal: controller.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(fetch).not.toHaveBeenCalled();
	});
	it("honors per-signing cancellation independently of discovery", async () => {
		const { fetch, options } = fixture();
		const sponsor = await createPasskeyWalletSponsorship(options);
		fetch.mockImplementation(() => new Promise(() => {}));
		const controller = new AbortController();
		const operation = sponsor.signTransaction(WIRE, controller.signal);
		const rejected = expect(operation).rejects.toMatchObject({ name: "AbortError" });
		// Canonical parsing loads asynchronously before the signing request starts.
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
		controller.abort();
		await rejected;
		expect(fetch.mock.calls[1]![1]!.signal!.aborted).toBe(true);
	});
});
