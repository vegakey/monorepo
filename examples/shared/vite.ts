import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApi } from "./server";

// Each standalone starter owns its Vite version. Describe only the middleware
// surface used here so Vite's private environment types do not cross installs.
interface MiddlewareServer {
	middlewares: {
		use(
			handler: (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void,
		): unknown;
	};
}

export function walletApi() {
	return {
		name: "wallet-api",
		configureServer(server: MiddlewareServer) {
			server.middlewares.use((req, res, next) => {
				void (async () => {
					if (!req.url?.startsWith("/api/")) return next();
					const chunks: Uint8Array[] = [];
					let size = 0;
					for await (const chunk of req) {
						size += chunk.length;
						if (size > 16_384) {
							res.writeHead(413).end();
							return;
						}
						chunks.push(chunk);
					}
					const body = Buffer.concat(chunks);
					const request = new Request(new URL(req.url, process.env.APP_ORIGIN), {
						method: req.method ?? "GET",
						headers: req.headers as Record<string, string>,
						...(body.length ? { body } : {}),
					});
					const response = await handleApi(request);
					res.writeHead(response.status, Object.fromEntries(response.headers));
					res.end(await response.text());
				})().catch(next);
			});
		},
	};
}
