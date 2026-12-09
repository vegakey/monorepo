// @vitest-environment node
import { afterEach, describe, expect, test } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer as httpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { build, createServer, preview } from "vite";
import { CLI_TARGETS, cliDownload, installer } from "./cli-download";

const exec = promisify(execFile);
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const clean of cleanup.splice(0).toReversed()) await clean();
});
async function directory() {
	const root = process.env.VEGA_CLI_TEST_TMP_DIR ?? tmpdir();
	await mkdir(root, { recursive: true });
	const path = await mkdtemp(join(root, "vega-download-"));
	cleanup.push(() => rm(path, { recursive: true, force: true }));
	return await realpath(path);
}
const fixture = Buffer.from("#!/bin/sh\nprintf 'vega fixture 1.0\\n'\n");
const artifacts = CLI_TARGETS.map((target) => ({ target, bytes: fixture }));
const { stdout: rustcVersion } = await exec("rustc", ["-vV"]);
const hostTarget = /^host: (.+)$/m.exec(rustcVersion)?.[1];
const cliTargetDir = join(
	fileURLToPath(new URL("../../../crates/cli/target/", import.meta.url)),
	hostTarget ?? "",
);
const releasePath = join(cliTargetDir, "release/vega");
const debugPath = join(cliTargetDir, "debug/vega");
const nativePath =
	process.env.VEGA_CLI_TEST_NATIVE_BINARY ?? (existsSync(releasePath) ? releasePath : debugPath);

// These are distribution fixtures, not cross-compiled CLI executables.
describe("native CLI distribution", () => {
	test("installer installs without a language runtime and preserves an existing binary on download or checksum failure", async () => {
		const root = await directory();
		let mode = "ok";
		const server = httpServer((_request, response) => {
			response.writeHead(mode === "failed" ? 404 : 200);
			response.end(mode === "corrupt" ? "not the binary" : fixture);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		cleanup.push(
			() =>
				new Promise<void>((resolve, reject) =>
					server.close((error) => (error ? reject(error) : resolve())),
				),
		);
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing fixture address");
		const path = join(root, "install.sh");
		await writeFile(path, installer(artifacts));
		await exec("sh", ["-n", path]);
		const installDir = join(root, "space in path", "bin");
		const env = {
			...process.env,
			VEGA_INSTALL_DIR: installDir,
			VEGA_DOWNLOAD_BASE_URL: `http://127.0.0.1:${address.port}`,
		};
		await exec("sh", [path], { env });
		expect((await exec(join(installDir, "vega"))).stdout).toBe("vega fixture 1.0\n");
		await exec("sh", [path], { env: { ...env, HOME: root, VEGA_INSTALL_DIR: undefined } });
		expect(await readFile(join(root, ".local/bin/vega"))).toEqual(fixture);
		for (mode of ["failed", "corrupt"]) {
			await expect(exec("sh", [path], { env })).rejects.toThrow();
			expect(await readFile(join(installDir, "vega"))).toEqual(fixture);
		}
	});

	test("installer treats an origin containing shell syntax as literal data", async () => {
		const root = await directory();
		const marker = join(root, "injected");
		const origin = `https://example.invalid/'};$(touch ${marker});#`;
		const mockBin = join(root, "mock-bin");
		await mkdir(mockBin);
		await writeFile(join(root, "fixture"), fixture);
		await writeFile(
			join(mockBin, "curl"),
			`#!/bin/sh
printf '%s\\n' "$@" > "$CAPTURE"
for arg do last="$arg"; done
cp "$SOURCE_FIXTURE" "$last"
`,
			{ mode: 0o755 },
		);
		const path = join(root, "install.sh");
		await writeFile(path, installer(artifacts, origin));
		await exec("sh", [path], {
			env: {
				...process.env,
				PATH: `${mockBin}:${process.env.PATH}`,
				VEGA_INSTALL_DIR: join(root, "bin"),
				VEGA_DOWNLOAD_BASE_URL: undefined,
				SOURCE_FIXTURE: join(root, "fixture"),
				CAPTURE: join(root, "capture"),
			},
		});
		expect(existsSync(marker)).toBe(false);
		expect(await readFile(join(root, "capture"), "utf8")).toContain(`${origin}/downloads/vega-`);
	});

	test("installer rejects an unavailable platform before touching the installed binary", async () => {
		const root = await directory();
		const path = join(root, "install.sh");
		await writeFile(path, installer([]));
		const result = exec("sh", [path], {
			env: { ...process.env, VEGA_INSTALL_DIR: join(root, "absent") },
		});
		await expect(result).rejects.toThrow("This release does not include Vega");
	});

	test("dev and static builds serve install.sh and only supplied target bytes", async () => {
		const root = await directory();
		const artifactDir = join(root, "artifacts");
		await mkdir(artifactDir);
		const target = CLI_TARGETS[0];
		await writeFile(join(artifactDir, `vega-${target}`), fixture);
		await writeFile(join(root, "index.html"), "<!doctype html><title>fixture</title>");
		const previous = process.env.VEGA_CLI_ARTIFACT_DIR;
		process.env.VEGA_CLI_ARTIFACT_DIR = artifactDir;
		cleanup.push(async () => {
			if (previous === undefined) delete process.env.VEGA_CLI_ARTIFACT_DIR;
			else process.env.VEGA_CLI_ARTIFACT_DIR = previous;
		});
		const config = {
			root,
			configFile: false as const,
			logLevel: "silent" as const,
			plugins: [cliDownload()],
		};
		const dev = await createServer({ ...config, server: { host: "127.0.0.1", port: 0 } });
		await dev.listen();
		cleanup.push(() => dev.close());
		const origin = dev.resolvedUrls!.local[0]!;
		expect(await (await fetch(`${origin}install.sh`)).text()).toContain(
			`default_base_url='${origin.replace(/\/$/, "")}'`,
		);
		expect(await (await fetch(`${origin}install.sh`)).text()).toContain(`  ${target}) checksum=`);
		expect(await (await fetch(`${origin}downloads/vega-${target}`)).text()).toBe(
			fixture.toString(),
		);
		expect(
			(await fetch(`${origin}downloads/vega-${target}`, { method: "HEAD" })).headers.get(
				"content-length",
			),
		).toBe(String(fixture.length));
		expect((await fetch(`${origin}install.sh`, { method: "POST" })).status).toBe(405);
		expect((await fetch(`${origin}downloads/vega-${CLI_TARGETS[1]}`)).status).toBe(404);
		await build({ ...config, plugins: [cliDownload()] });
		expect(await readFile(join(root, "dist", "downloads", `vega-${target}`))).toEqual(fixture);
		const staticServer = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
		cleanup.push(
			() =>
				new Promise<void>((resolve, reject) => {
					staticServer.httpServer.close((error) => (error ? reject(error) : resolve()));
				}),
		);
		const staticOrigin = staticServer.resolvedUrls!.local[0]!;
		expect(await (await fetch(`${staticOrigin}install.sh`)).text()).toBe(
			await readFile(join(root, "dist/install.sh"), "utf8"),
		);
		expect(await (await fetch(`${staticOrigin}downloads/vega-${target}`)).text()).toBe(
			fixture.toString(),
		);
	});

	test.skipIf(!existsSync(nativePath))(
		"static plugin emits the real host native binary unchanged",
		async () => {
			const root = await directory();
			await writeFile(join(root, "index.html"), "<!doctype html><title>native fixture</title>");
			const previous = process.env.VEGA_CLI_ARTIFACT_DIR;
			cleanup.push(async () => {
				if (previous === undefined) delete process.env.VEGA_CLI_ARTIFACT_DIR;
				else process.env.VEGA_CLI_ARTIFACT_DIR = previous;
			});
			const { stdout } = await exec("rustc", ["-vV"]);
			const target = /^host: (.+)$/m.exec(stdout)![1]!;
			const bytes = await readFile(nativePath);
			const artifactDir = join(root, "native-artifacts");
			await mkdir(artifactDir);
			await writeFile(join(artifactDir, `vega-${target}`), bytes);
			process.env.VEGA_CLI_ARTIFACT_DIR = artifactDir;
			await build({ root, configFile: false, logLevel: "silent", plugins: [cliDownload()] });
			expect(["cffaedfe", "feedfacf", "7f454c46"]).toContain(bytes.subarray(0, 4).toString("hex"));
			expect(await readFile(join(root, "dist/downloads", `vega-${target}`))).toEqual(bytes);
		},
		120_000,
	);
});
