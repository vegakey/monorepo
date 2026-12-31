import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOKEN_DIRECTORY_PATH } from "./token-directory";

const cleanup: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
	for (const clean of cleanup.splice(0).toReversed()) await clean();
});

async function fixture() {
	const root = await mkdtemp(join(tmpdir(), "static-download-host-"));
	cleanup.push(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, "downloads"));
	await writeFile(join(root, "index.html"), "<html>account fixture</html>");
	await writeFile(join(root, "install.sh"), "#!/bin/sh\necho installer\n");
	await writeFile(join(root, "private.txt"), "private fixture");
	// Even accidentally published unknown files must stay inaccessible on the download host.
	await writeFile(join(root, "downloads/vega-unknown"), "unknown fixture");
	return root;
}

function launch(root: string, environment: Record<string, string> = {}) {
	const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
	const port = reservation.port;
	reservation.stop(true);
	const child = Bun.spawn([process.execPath, join(import.meta.dir, "serve-static.ts")], {
		env: {
			PATH: process.env.PATH,
			HOST: "127.0.0.1",
			PORT: String(port),
			STATIC_ROOT: root,
			VEGAKEY_ACCOUNT_ORIGIN: "",
			VEGAKEY_API_ORIGIN: "",
			VEGAKEY_PLAYGROUND_ORIGIN: "",
			...environment,
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	cleanup.push(async () => {
		child.kill();
		await child.exited;
	});
	return { child, origin: `http://127.0.0.1:${port}` };
}

async function start(root: string, environment: Record<string, string> = {}) {
	const server = launch(root, environment);
	const reader = server.child.stdout.getReader();
	const { value } = await reader.read();
	reader.releaseLock();
	expect(new TextDecoder().decode(value)).toContain("Serving ");
	return (path: string, hostname: string, method = "GET") =>
		fetch(`${server.origin}${path}`, { headers: { Host: hostname }, method, redirect: "manual" });
}

test("download hostname serves only installer and supported binaries before gateways and SPA fallback", async () => {
	const root = await fixture();
	const targets = [
		"aarch64-apple-darwin",
		"x86_64-apple-darwin",
		"aarch64-unknown-linux-gnu",
		"x86_64-unknown-linux-gnu",
		"aarch64-unknown-linux-musl",
		"x86_64-unknown-linux-musl",
	];
	for (const target of targets) await writeFile(join(root, `downloads/vega-${target}`), target);
	let upstreamCalls = 0;
	const upstream = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch() {
			upstreamCalls++;
			return new Response("api fixture");
		},
	});
	cleanup.push(() => upstream.stop(true));
	const request = await start(root, {
		STATIC_DOWNLOAD_HOST: " VEGAKEY.ORG ",
		STATIC_PROXY_ORIGIN: `http://127.0.0.1:${upstream.port}`,
		STATIC_PROXY_PATHS: "/api,/install.sh,/downloads",
	});
	for (const [path, body] of [
		["/install.sh", "#!/bin/sh\necho installer\n"],
		...targets.map((target) => [`/downloads/vega-${target}`, target]),
	]) {
		const response = await request(`${path}?release=latest`, "vegakey.org");
		expect(response.status).toBe(200);
		expect(await response.text()).toBe(body);
		const head = await request(path!, "VEGAKEY.ORG:443", "HEAD");
		expect(head.status).toBe(200);
		expect(await head.text()).toBe("");
		expect((await request(path!, "vegakey.org", "POST")).status).toBe(404);
	}
	for (const path of [
		"/",
		"/account",
		"/index.html",
		"/private.txt",
		"/api",
		"/api/session",
		"/__vegakey/surfpool",
		`${TOKEN_DIRECTORY_PATH}?q=usd`,
		"/downloads",
		"/downloads/vega-unknown",
		"/downloads/vega-x86_64-pc-windows-msvc",
		"/downloads/vega-x86_64-apple-darwin/extra",
		"/install.sh/extra",
		"/install%2esh",
	]) {
		expect((await request(path, "vegakey.org")).status).toBe(404);
	}
	expect(upstreamCalls).toBe(0);
	expect((await request("/api/session", "vegakey.org.")).status).toBe(404);
	expect(await (await request("/_health", "vegakey.org")).text()).toBe("ok");
	for (const hostname of ["account.vegakey.org", "other.example"]) {
		expect(await (await request("/", hostname)).text()).toBe("<html>account fixture</html>");
		expect(await (await request("/account", hostname)).text()).toBe("<html>account fixture</html>");
		expect(await (await request("/api/session", hostname)).text()).toBe("api fixture");
	}
	expect(upstreamCalls).toBe(2);
});

test("missing download files and files escaping the root return 404 without SPA or custom 404 content", async () => {
	const root = await fixture();
	await writeFile(join(root, "404.html"), "custom error fixture");
	await symlink("/etc/hosts", join(root, "downloads/vega-aarch64-apple-darwin"));
	const request = await start(root, {
		STATIC_DOWNLOAD_HOST: "vegakey.org",
		STATIC_NOT_FOUND_FILE: "404.html",
		STATIC_CANONICAL_PATH: "/account",
	});
	for (const path of [
		"/",
		"/downloads/vega-aarch64-apple-darwin",
		"/downloads/vega-x86_64-apple-darwin",
	]) {
		const response = await request(path, "vegakey.org");
		expect(response.status).toBe(404);
		expect(await response.text()).toBe("Not Found");
	}
	expect((await request("/", "account.vegakey.org")).headers.get("location")).toBe("/account");
});

test("download hostname is opt-in and rejects malformed configuration at startup", async () => {
	const root = await fixture();
	const request = await start(root);
	expect(await (await request("/account", "vegakey.org")).text()).toBe(
		"<html>account fixture</html>",
	);
	for (const hostname of [
		"",
		"https://vegakey.org",
		"vegakey.org:443",
		"vegakey.org/path",
		"*.vegakey.org",
		"vega..org",
		"-vega.org",
	]) {
		const { child } = launch(root, { STATIC_DOWNLOAD_HOST: hostname });
		expect(await child.exited).not.toBe(0);
		expect(await new Response(child.stderr).text()).toContain(
			"STATIC_DOWNLOAD_HOST must be a hostname",
		);
	}
});
