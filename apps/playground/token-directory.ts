import type { Connect, Plugin } from "vite";
import { createTokenDirectoryHandler, TOKEN_DIRECTORY_PATH } from "../../scripts/token-directory";

export function playgroundTokenDirectoryPlugin(environment: {
	readonly TOKENS_XYZ_API_KEY?: string | undefined;
}): Plugin {
	const handler = createTokenDirectoryHandler({ apiKey: environment.TOKENS_XYZ_API_KEY });
	const middleware: Connect.NextHandleFunction = (request, response, next) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (url.pathname !== TOKEN_DIRECTORY_PATH) {
			next();
			return;
		}
		const headers = new Headers();
		for (const name of ["content-length", "transfer-encoding"]) {
			const value = request.headers[name];
			if (typeof value === "string") headers.set(name, value);
		}
		void handler({ url: url.href, method: request.method ?? "GET", headers, body: null })
			.then(async (result) => {
				response.statusCode = result.status;
				result.headers.forEach((value, name) => response.setHeader(name, value));
				response.end(await result.text());
			})
			.catch(next);
	};
	return {
		name: "vegakey-playground-token-directory",
		configureServer(server) {
			server.middlewares.use(middleware);
		},
		configurePreviewServer(server) {
			server.middlewares.use(middleware);
		},
	};
}
