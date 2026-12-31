/** HTTP transport injection needs the callable browser API, without runtime-specific statics. */
export type FetchTransport = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** web3.js types its transport as the global fetch, including Bun's enumerable preconnect helper. */
export function withFetchProperties(transport: FetchTransport): typeof fetch {
	return Object.assign(transport, globalThis.fetch);
}
