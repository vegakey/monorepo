import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { fileURLToPath, URL } from "node:url";
import { PublicKey } from "@solana/web3.js";
import type { Plugin } from "vite";
import { proxySurfpoolRequest } from "../../scripts/surfpool-proxy";
import { verifyLocalnetUsdc, type UsdcRpc } from "../../infra/development/surfpool/usdc";

const localnetRpc: UsdcRpc = async (method, params = []) => {
	const upstream = await fetch("http://127.0.0.1:8899", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		signal: AbortSignal.timeout(3000),
	});
	const result = (await upstream.json()) as { result?: unknown; error?: unknown };
	if (!upstream.ok || result.error) throw new Error("Surfpool is unavailable.");
	return result.result;
};

/** Development-only public configuration. Signing keys never leave the browser. */
export function playgroundLocalnetPlugin(sponsorshipEnabled = false): Plugin {
	return {
		name: "vegakey-localnet",
		apply: "serve",
		configureServer(server) {
			server.middlewares.use("/__vegakey/localnet/config", (request, response, next) => {
				void configuration(request, response, sponsorshipEnabled).catch(next);
			});
			server.middlewares.use("/__vegakey/localnet/sponsorship", (request, response, next) => {
				if (!sponsorshipEnabled) {
					response.statusCode = 503;
					response.end();
					return;
				}
				void relay(request, response).catch(next);
			});
		},
	};
}

async function configuration(
	request: IncomingMessage,
	response: ServerResponse,
	sponsorshipEnabled: boolean,
): Promise<void> {
	response.setHeader("Content-Type", "application/json");
	response.setHeader("Cache-Control", "no-store");
	if (request.method !== "GET") {
		response.statusCode = 405;
		response.end(JSON.stringify({ error: "Use GET to read the local configuration." }));
		return;
	}
	try {
		const path = fileURLToPath(
			new URL(
				"../../programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json",
				import.meta.url,
			),
		);
		const identity: unknown = JSON.parse(await readFile(path, "utf8"));
		if (
			!Array.isArray(identity) ||
			identity.length !== 64 ||
			identity.some(
				(byte: unknown) =>
					typeof byte !== "number" || !Number.isInteger(byte) || byte < 0 || byte > 255,
			)
		)
			throw new Error("Build the local wallet program first.");
		const genesisHash = await localnetRpc("getGenesisHash");
		if (typeof genesisHash !== "string") throw new Error("Surfpool is unavailable.");
		await verifyLocalnetUsdc(localnetRpc, { genesisHash });
		response.end(
			JSON.stringify({
				programAddress: new PublicKey(Uint8Array.from(identity.slice(32))).toBase58(),
				genesisHash,
				rpcPath: "/__vegakey/localnet/rpc",
				...(sponsorshipEnabled ? { sponsorshipPath: "/__vegakey/localnet/sponsorship" } : {}),
			}),
		);
	} catch {
		response.statusCode = 503;
		response.end(
			JSON.stringify({ error: "Start just program-localnet, then reopen the wallet." }),
		);
	}
}

async function relay(request: IncomingMessage, response: ServerResponse): Promise<void> {
	const method = request.method ?? "GET";
	const headers = new Headers();
	for (const [name, value] of Object.entries(request.headers)) {
		if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
	}
	const suffix = request.url === "/" ? "" : (request.url ?? "");
	const incoming = new Request(
		`http://${request.headers.host}/__vegakey/localnet/sponsorship${suffix}`,
		{
			method,
			headers,
			...(!["GET", "HEAD"].includes(method)
				? {
						// Node returns a WHATWG stream, but its stream/web types differ from Bun's DOM types.
						body: Readable.toWeb(request) as unknown as ReadableStream<Uint8Array>,
						duplex: "half",
					}
				: {}),
		} as RequestInit,
	);
	const upstream = await proxySurfpoolRequest(incoming, {
		origin: "http://127.0.0.1:8899",
		sponsorshipOrigin: "http://127.0.0.1:8082",
	});
	response.statusCode = upstream.status;
	upstream.headers.forEach((value, name) => response.setHeader(name, value));
	response.end(Buffer.from(await upstream.arrayBuffer()));
}
