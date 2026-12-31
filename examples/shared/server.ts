import { validateSponsoredTransaction } from "./sponsorship-policy";
/** Server-only reference proxy. The configured Kora service owns transaction admission policy. */
function required(name: string) {
	const value = process.env[name];
	if (!value) throw new Error(`Set ${name} in the starter server environment.`);
	return value;
}
export function publicConfig() {
	return {
		network: configuredNetwork(),
		accountOrigin: required("ACCOUNT_ORIGIN"),
		origin: required("WALLET_ASSERTION_ORIGIN"),
		rpcUrl: required("WALLET_RPC_URL"),
		genesisHash: required("WALLET_GENESIS_HASH"),
		programAddress: required("WALLET_PROGRAM_ADDRESS"),
	};
}
export async function handleApi(request: Request): Promise<Response> {
	try {
		const path = new URL(request.url).pathname;
		if (path === "/api/config" && request.method === "GET") return Response.json(publicConfig());
		if (path !== "/api/sponsor" || request.method !== "POST")
			return new Response("Not found", { status: 404 });
		if (request.headers.get("origin") !== required("APP_ORIGIN"))
			return new Response("Invalid origin", { status: 403 });
		const network = configuredNetwork();
		if (request.headers.get("x-vegakey-network") !== network)
			return new Response("Invalid sponsorship network", { status: 403 });
		// Fee eligibility uses a bounded development budget. Wallet authority remains in native proofs.
		const minute = Math.floor(Date.now() / 60_000);
		if (minute !== budgetMinute) {
			budgetMinute = minute;
			budgetCount = 0;
		}
		if (++budgetCount > 32) return new Response("Sponsorship rate limit", { status: 429 });
		const body = await boundedText(request, 16_384);
		if (new TextEncoder().encode(body).length > 16_384)
			return new Response("Request too large", { status: 413 });
		const value = JSON.parse(body);
		if (value.jsonrpc !== "2.0" || !["getPayerSigner", "signTransaction"].includes(value.method))
			return new Response("Unsupported method", { status: 400 });
		if (value.method === "signTransaction") {
			const policy = await sponsorPolicy();
			if (value.params?.signer_key !== policy.signerAddress)
				return new Response("Invalid sponsor signer", { status: 403 });
			try {
				validateSponsoredTransaction(value.params?.transaction, policy);
			} catch {
				return new Response("Transaction violates sponsorship policy", { status: 403 });
			}
		}
		const upstream = await fetch(required("SPONSOR_URL"), {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-api-key": required("SPONSOR_KEY"),
				"x-vegakey-network": network,
			},
			body,
			redirect: "error",
			signal: AbortSignal.timeout(15_000),
		});
		const text = await boundedText(upstream, 65_536);
		if (new TextEncoder().encode(text).length > 65_536)
			throw new Error("Sponsor response too large");
		return new Response(text, {
			status: upstream.status,
			headers: { "content-type": "application/json", "cache-control": "no-store" },
		});
	} catch {
		return new Response("Configured service unavailable", { status: 502 });
	}
}

function configuredNetwork(): "localnet" | "devnet" {
	const network = required("WALLET_NETWORK");
	if (network !== "localnet" && network !== "devnet") throw new Error("Invalid WALLET_NETWORK");
	return network;
}

let budgetMinute = -1;
let budgetCount = 0;
async function sponsorPolicy() {
	const rent = {} as Record<64 | 128 | 1440 | 1536 | 8208 | 20928, number>;
	for (const size of [64, 128, 1440, 1536, 8208, 20928] as const) {
		const response = await fetch(required("WALLET_RPC_URL"), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: size,
				method: "getMinimumBalanceForRentExemption",
				params: [size, { commitment: "finalized" }],
			}),
			signal: AbortSignal.timeout(10_000),
		});
		const value = (await response.json()) as { result?: number };
		if (!response.ok || !Number.isSafeInteger(value.result) || value.result! < 0)
			throw new Error("Rent unavailable");
		rent[size] = value.result!;
	}
	return {
		programAddress: required("WALLET_PROGRAM_ADDRESS"),
		signerAddress: required("SPONSOR_SIGNER_ADDRESS"),
		rent,
	};
}

async function boundedText(message: Request | Response, limit: number) {
	const reader = message.body?.getReader();
	if (!reader) return "";
	const decoder = new TextDecoder();
	let text = "";
	let length = 0;
	try {
		while (true) {
			const next = await reader.read();
			if (next.done) return text + decoder.decode();
			length += next.value.length;
			if (length > limit) throw new Error("Body too large");
			text += decoder.decode(next.value, { stream: true });
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}
