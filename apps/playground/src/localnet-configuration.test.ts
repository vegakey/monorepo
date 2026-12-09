// @vitest-environment node
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { playgroundLocalnetPlugin } from "../localnet";

vi.mock("node:fs/promises", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs/promises")>()),
	readFile: vi.fn(async () => JSON.stringify(Array(64).fill(7))),
}));

afterEach(() => vi.unstubAllGlobals());

const genesisHash = "SrAcY3FBJnHzJAUodGnsWr3duWX3PXx2GphT8Qd4YXj";
const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function mint() {
	const data = Buffer.alloc(82);
	data.writeUInt32LE(1, 0);
	data.fill(7, 4, 36);
	data[44] = 6;
	data[45] = 1;
	return { owner: tokenProgram, executable: false, data: [data.toString("base64"), "base64"] };
}

async function configuration(account: ReturnType<typeof mint> | null, drift = false) {
	let genesisReads = 0;
	const methods: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url: unknown, options: RequestInit) => {
			const request = JSON.parse(String(options.body));
			methods.push(request.method);
			let result: unknown;
			if (request.method === "getGenesisHash") {
				result = drift && ++genesisReads > 2 ? "changed-genesis" : genesisHash;
			} else if (request.method === "getAccountInfo") {
				expect(request.params[0]).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
				result = { value: account };
			} else throw new Error(`Unexpected RPC: ${request.method}`);
			return Response.json({ jsonrpc: "2.0", id: 1, result });
		}),
	);
	const response = { statusCode: 200, setHeader: vi.fn(), end: (_body: string) => {} };
	const body = await new Promise<string>((resolve, reject) => {
		response.end = resolve;
		const configure = playgroundLocalnetPlugin().configureServer;
		if (typeof configure !== "function") throw new Error("Missing configuration middleware");
		configure.call(
			{} as never,
			{
				middlewares: {
					use(
						path: string,
						handler: (
							request: IncomingMessage,
							response: ServerResponse,
							next: (error: unknown) => void,
						) => void,
					) {
						if (path === "/__vegakey/localnet/config")
							handler(
								{ method: "GET" } as IncomingMessage,
								response as unknown as ServerResponse,
								reject,
							);
					},
				},
			} as never,
		);
	});
	return { status: response.statusCode, body: JSON.parse(body), methods };
}

describe("localnet configuration readiness", () => {
	it("advertises configuration only with the initialized local USDC mint", async () => {
		const result = await configuration(mint());
		expect(result.status).toBe(200);
		expect(result.body.genesisHash).toBe(genesisHash);
		expect(result.methods).toContain("getAccountInfo");
	});

	it("withholds configuration when USDC is missing or incompatible", async () => {
		for (const account of [null, { ...mint(), owner: "11111111111111111111111111111111" }]) {
			const result = await configuration(account);
			expect(result.status).toBe(503);
			expect(result.body.programAddress).toBeUndefined();
			expect(result.methods.every((method) => method.startsWith("get"))).toBe(true);
		}
	});

	it("withholds configuration if the ledger changes during the mint read", async () => {
		expect((await configuration(mint(), true)).status).toBe(503);
	});
});
