import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { docsRoot, inventory, type Page } from "./inventory";
import { parseRenderedHtml, type RenderedPage } from "./rendered-dom";

const CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 15_000;
const STARTUP_TIMEOUT_MS = 30_000;
const AUDIT_TIMEOUT_MS = 180_000;

async function unusedPort(): Promise<number> {
	const server = createServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Could not allocate preview port.");
	await new Promise<void>((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve())),
	);
	return address.port;
}

async function stop(server: ChildProcess): Promise<void> {
	if (server.exitCode !== null || server.signalCode !== null) return;
	const exited = once(server, "exit");
	server.kill("SIGTERM");
	const graceful = await Promise.race([exited.then(() => true), delay(3_000).then(() => false)]);
	if (graceful) return;
	server.kill("SIGKILL");
	const killed = await Promise.race([exited.then(() => true), delay(3_000).then(() => false)]);
	if (!killed) throw new Error("Docs preview did not exit after SIGKILL.");
}

interface AuditOptions {
	root?: string;
	pages?: Page[];
	requestTimeoutMs?: number;
	startupTimeoutMs?: number;
	timeoutMs?: number;
}

// Injectable local fixtures make parser/failure/cleanup checks possible without
// modifying published content or requiring a production build for those checks.
export async function auditRendered(options: AuditOptions = {}) {
	const root = options.root ?? docsRoot;
	const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
	const startupTimeoutMs = options.startupTimeoutMs ?? STARTUP_TIMEOUT_MS;
	const timeoutMs = options.timeoutMs ?? AUDIT_TIMEOUT_MS;
	await access(join(root, "dist/rsc/index.js"));
	const controller = new AbortController();
	const timeout = setTimeout(
		() => controller.abort(new Error(`Docs audit exceeded ${timeoutMs}ms.`)),
		timeoutMs,
	);
	const interrupt = () => controller.abort(new Error("Docs audit interrupted."));
	process.once("SIGINT", interrupt);
	process.once("SIGTERM", interrupt);
	let server: ChildProcess | undefined;
	let serverLog = "";
	try {
		const pages = options.pages ?? (await inventory());
		controller.signal.throwIfAborted();
		const origin = `http://127.0.0.1:${await unusedPort()}`;
		server = spawn("node", ["dist/rsc/index.js"], {
			cwd: root,
			env: { ...process.env, HOST: "127.0.0.1", PORT: new URL(origin).port },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let spawnError: Error | undefined;
		server.on("error", (error) => {
			spawnError = error;
		});
		const recordLog = (data: Buffer) => {
			serverLog = (serverLog + data.toString()).slice(-12_000);
		};
		server.stdout!.on("data", recordLog);
		server.stderr!.on("data", recordLog);

		async function request(path: string): Promise<Response> {
			let target = new URL(path, origin);
			for (let redirects = 0; redirects <= 5; redirects++) {
				if (target.origin !== origin) throw new Error(`Refusing outbound request: ${target.href}`);
				const response = await fetch(target, {
					redirect: "manual",
					signal: AbortSignal.any([controller.signal, AbortSignal.timeout(requestTimeoutMs)]),
				});
				if (response.status < 300 || response.status >= 400) return response;
				await response.body?.cancel();
				const location = response.headers.get("location");
				if (!location) throw new Error(`${target.pathname}: redirect has no Location`);
				target = new URL(location, target);
			}
			throw new Error(`${path}: too many redirects`);
		}

		const startupDeadline = Date.now() + startupTimeoutMs;
		while (true) {
			controller.signal.throwIfAborted();
			if (spawnError) throw spawnError;
			if (server.exitCode !== null || server.signalCode !== null)
				throw new Error("Docs preview exited before becoming ready.");
			try {
				const response = await request("/");
				await response.body?.cancel();
				break;
			} catch (error) {
				if (Date.now() >= startupDeadline)
					throw new Error("Docs preview startup timed out.", { cause: error });
				await delay(100, undefined, { signal: controller.signal });
			}
		}

		const errors: string[] = [];
		const cache = new Map<string, Promise<RenderedPage | null>>();
		function load(path: string): Promise<RenderedPage | null> {
			let cached = cache.get(path);
			if (!cached) {
				cached = (async () => {
					const response = await request(path);
					if (!response.ok) throw new Error(`HTTP ${response.status}`);
					if (!(response.headers.get("content-type") ?? "").includes("text/html")) {
						await response.body?.cancel();
						return null;
					}
					return parseRenderedHtml(await response.text(), response.url);
				})();
				cache.set(path, cached);
			}
			return cached;
		}
		async function bounded<T>(items: T[], action: (item: T) => Promise<void>) {
			let next = 0;
			await Promise.all(
				Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
					while (next < items.length) {
						controller.signal.throwIfAborted();
						await action(items[next++]!);
					}
				}),
			);
		}
		await bounded(pages, async (page) => {
			try {
				const rendered = await load(page.path);
				if (!rendered) throw new Error("Published route did not return HTML");
				for (const { id, line } of page.explicitIds)
					if (!rendered.ids.has(id))
						errors.push(
							`${page.source}${line ? `:${line}` : ""} (${page.path}): explicit id #${id} missing from rendered DOM`,
						);
			} catch (error) {
				errors.push(`${page.source} (${page.path}): ${String(error)}`);
			}
		});
		const links: { source: string; href: string; target: URL }[] = [];
		for (const page of pages) {
			const rendered = await load(page.path).catch(() => null);
			for (const link of rendered?.links ?? []) {
				const target = new URL(link.target);
				if (target.origin === origin)
					links.push({ source: `${page.source} (${page.path})`, href: link.href, target });
			}
		}
		await bounded(links, async ({ source, href, target }) => {
			try {
				const rendered = await load(target.pathname + target.search);
				if (
					target.hash &&
					(!rendered || !rendered.ids.has(decodeURIComponent(target.hash.slice(1))))
				)
					throw new Error(`fragment ${target.hash} missing from rendered DOM`);
			} catch (error) {
				errors.push(`${source} -> ${href}: ${String(error)}`);
			}
		});
		if (errors.length)
			throw new Error(
				`Rendered docs validation failed:\n${[...new Set(errors)]
					.toSorted()
					.map((error) => `  ${error}`)
					.join("\n")}`,
			);
		console.log(
			`Rendered docs validated: ${pages.length} published routes, ${links.length} internal links, ${pages.reduce((sum, page) => sum + page.explicitIds.length, 0)} explicit MDX ids.`,
		);
	} catch (error) {
		if (serverLog) console.error(`Docs preview log (tail):\n${serverLog}`);
		throw error;
	} finally {
		clearTimeout(timeout);
		process.removeListener("SIGINT", interrupt);
		process.removeListener("SIGTERM", interrupt);
		if (server) await stop(server);
	}
}

if (import.meta.main)
	await auditRendered().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	});
