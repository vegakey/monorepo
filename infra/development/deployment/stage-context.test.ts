import { afterEach, describe, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stageDevelopmentContext } from "./stage-context";
import { prepareRailwayLocalContext } from "@alchemy.run/railway/local-context";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import { gunzipSync } from "node:zlib";

const fixtures: string[] = [];
afterEach(async () => {
	await Promise.all(fixtures.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture() {
	const root = await mkdtemp(join(tmpdir(), "vegakey-context-"));
	fixtures.push(root);
	const source = join(root, "source");
	const destination = join(root, "context");
	await mkdir(source);
	return { root, source, destination };
}

async function put(root: string, path: string, value = path) {
	await mkdir(dirname(join(root, path)), { recursive: true });
	await writeFile(join(root, path), value);
}

async function listing(root: string, prefix = ""): Promise<string[]> {
	const result: string[] = [];
	for (const name of await readdir(join(root, prefix))) {
		const path = prefix ? `${prefix}/${name}` : name;
		const stat = await lstat(join(root, path));
		expect(stat.isSymbolicLink()).toBe(false);
		if (stat.isDirectory()) result.push(...(await listing(root, path)));
		else {
			expect(stat.isFile()).toBe(true);
			result.push(path);
		}
	}
	return result.toSorted();
}

describe("materialized development context", () => {
	test("crank upload includes runtime and frozen workspace inputs while excluding browser code and secrets", async () => {
		const { source, destination } = await fixture();
		const dockerfile = "infra/development/docker/Crank.Dockerfile";
		const inputs = [
			"package.json",
			"justfile",
			"bun.lock",
			"patches/@alchemy.run%2Frailway@2.0.0-beta.87.patch",
			"apps/account/package.json",
			"apps/playground/package.json",
			"apps/docs/package.json",
			"servers/api/package.json",
			"servers/crank/package.json",
			"servers/crank/src/worker.ts",
			"packages/sdk/package.json",
			"packages/sdk/src/index.ts",
			"infra/development/package.json",
			"infra/development/crank/runtime.ts",
			"infra/development/crank/bootstrap.ts",
			"infra/development/deployment/wallet-deployment.ts",
		];
		await put(source, dockerfile, "FROM scratch\nCOPY . .\n");
		await put(
			source,
			`${dockerfile}.dockerignore`,
			await readFile(new URL("../docker/Crank.Dockerfile.dockerignore", import.meta.url), "utf8"),
		);
		for (const path of [...inputs, "apps/playground/src/unrelated.tsx", "servers/crank/.env"])
			await put(source, path);
		await stageDevelopmentContext(source, destination);
		const archive = await Effect.runPromise(
			Effect.scoped(
				prepareRailwayLocalContext({ context: destination, dockerfilePath: dockerfile }),
			).pipe(Effect.provide(BunServices.layer)),
		);
		const content = gunzipSync(archive.tarball).toString();
		for (const path of inputs) expect(content).toContain(path);
		expect(content).not.toContain("apps/playground/src/unrelated.tsx");
		expect(content).not.toContain("servers/crank/.env");
	});

	for (const app of ["Account", "Api", "Playground"]) {
		test(`${app} upload includes Just tasks and the patch required by frozen dependency installation`, async () => {
			const { source, destination } = await fixture();
			const dockerfile = `infra/development/docker/${app}.Dockerfile`;
			const patch = "patches/@alchemy.run%2Frailway@2.0.0-beta.87.patch";
			const starterSources = ["examples/shared/server.ts", "examples/shared/sponsorship-policy.ts"];
			const fundingSources =
				app === "Api"
					? [
							"infra/development/scripts/fund-account-wallet.ts",
							"infra/development/scripts/fund-wallet.ts",
							"infra/development/deployment/wallet-deployment.ts",
							"infra/development/surfpool/kora-policy.ts",
						]
					: [];
			await put(source, dockerfile, "FROM scratch\nCOPY . .\n");
			await put(
				source,
				`${dockerfile}.dockerignore`,
				await readFile(
					new URL(`../docker/${app}.Dockerfile.dockerignore`, import.meta.url),
					"utf8",
				),
			);
			await put(source, "justfile", "required:justfile");
			await put(source, patch, "patch contents");
			for (const path of starterSources) await put(source, path);
			for (const path of fundingSources) await put(source, path);
			await stageDevelopmentContext(source, destination);
			const archive = await Effect.runPromise(
				Effect.scoped(
					prepareRailwayLocalContext({ context: destination, dockerfilePath: dockerfile }),
				).pipe(Effect.provide(BunServices.layer)),
			);
			expect(gunzipSync(archive.tarball).toString()).toContain("required:justfile");
			expect(gunzipSync(archive.tarball).toString()).toContain(patch);
			for (const path of starterSources)
				expect(gunzipSync(archive.tarball).toString()).toContain(path);
			for (const path of fundingSources)
				expect(gunzipSync(archive.tarball).toString()).toContain(path);
		});
	}

	test("preserves root-relative build inputs and only the public program artifact", async () => {
		const { source, destination } = await fixture();
		const inputs = [
			"package.json",
			"justfile",
			"bun.lock",
			"patches/@alchemy.run%2Frailway@2.0.0-beta.87.patch",
			"tsconfig.json",
			"tsconfig.base.json",
			"packages/sdk/src/index.ts",
			"apps/account/src/main.tsx",
			"apps/account/build/cli-download.ts",
			"apps/playground/package.json",
			"apps/docs/package.json",
			"apps/docs/content/accounts/index.mdx",
			"apps/docs/public/flower-black.svg",
			"apps/docs/docs.json",
			"apps/docs/vite.config.ts",
			"apps/docs/style.css",
			"examples/shared/server.ts",
			"examples/shared/sponsorship-policy.ts",
			"servers/api/src/index.ts",
			"scripts/serve-static.ts",
			"infra/development/docker/Api.Dockerfile",
			"infra/development/surfpool/runtime.ts",
			"infra/development/surfpool/usdc.ts",
			"programs/vega/Cargo.toml",
			"programs/vega/Cargo.lock",
			"programs/vega/src/lib.rs",
			"programs/vega/clients/rust/Cargo.toml",
			"programs/vega/clients/rust/src/lib.rs",
			"programs/vega/target/deploy/vegakey_passkey_wallet.so",
			"programs/playground-grant-caller/client.ts",
			"programs/playground-grant-caller/scripts/local.ts",
		];
		for (const path of inputs) await put(source, path);
		for (const path of [
			"README.md",
			"apps/docs/dist/rsc/index.js",
			"apps/docs/.blume/cache",
			"apps/docs/.blume-verify/cache",
			"apps/docs/.astro/cache",
			"apps/other/package.json",
			"examples/shared/.env",
			"examples/shared/private-key.json",
			"examples/shared/other.ts",
			"infra/other/main.ts",
			"programs/vega/target/debug/output",
			"programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json",
			"programs/vega/scripts/payer.json",
			"programs/playground-grant-caller/src/lib.rs",
			"programs/playground-grant-caller/scripts/smoke.ts",
			"programs/playground-grant-caller/.surfpool/caller-keypair.json",
			"programs/playground-grant-caller/target/deploy/vegakey_playground_grant_caller.so",
			"packages/sdk/.env.local",
			"packages/sdk/.env.example",
			"infra/development/payer.json",
			"infra/development/keypair.json",
			"infra/development/private-key.json",
			"infra/development/certificate.pem",
			"infra/development/secret.json",
			"packages/sdk/debug.log",
			"packages/sdk/logs/output.txt",
			"packages/sdk/dist/index.js",
			"packages/sdk/build/output.js",
			"apps/account/build/cli-download.test.ts",
			"apps/account/build/output.js",
			"programs/vega/clients/rust/target/debug/output",
			"packages/sdk/.alchemy/state.json",
			"packages/sdk/.git/config",
			"apps/account/.next/cache",
			"infra/development/.surfpool/ledger",
			"apps/playground/test-results/result.json",
			"packages/sdk/target/generated",
			"apps/playground/.vite/cache",
		])
			await put(source, path, "must not ship");
		await mkdir(destination);
		await stageDevelopmentContext(source, destination);
		expect(await listing(destination)).toEqual(inputs.toSorted());
		for (const path of inputs) expect(await readFile(join(destination, path), "utf8")).toBe(path);
	});

	test("Docs upload retains pages, configuration and public assets without local output", async () => {
		const { source, destination } = await fixture();
		const dockerfile = "infra/development/docker/Docs.Dockerfile";
		for (const path of [dockerfile, `${dockerfile}.dockerignore`])
			await put(source, path, await readFile(new URL(`../../../${path}`, import.meta.url), "utf8"));
		const dependencies = [
			"justfile",
			"apps/docs/package.json",
			"apps/docs/vite.config.ts",
			"apps/docs/docs.json",
			"apps/docs/style.css",
			"apps/docs/openapi.json",
			"apps/docs/mcp-tools.json",
			"apps/docs/content/accounts/cli/login.mdx",
			"apps/docs/public/screenshots/pq-grants/grant.png",
			"packages/design-system/styles.css",
			"patches/@alchemy.run%2Frailway@2.0.0-beta.87.patch",
		];
		for (const path of dependencies) await put(source, path, `required:${path}`);
		for (const path of [
			"apps/docs/dist/rsc/index.js",
			"apps/docs/node_modules/local-package/index.js",
			"apps/docs/.env.local",
			"apps/docs/.blume/cache",
			"apps/docs/.blume-verify/cache",
			"apps/docs/.astro/cache",
		])
			await put(source, path, `excluded:${path}`);
		await stageDevelopmentContext(source, destination);
		const archive = await Effect.runPromise(
			Effect.scoped(
				prepareRailwayLocalContext({ context: destination, dockerfilePath: dockerfile }),
			).pipe(Effect.provide(BunServices.layer)),
		);
		const uploaded = gunzipSync(archive.tarball).toString();
		for (const path of dependencies) expect(uploaded).toContain(`required:${path}`);
		expect(uploaded).not.toContain("excluded:");
	});

	test("Account upload retains the imported CLI plugin and native build dependencies", async () => {
		const { source, destination } = await fixture();
		const dockerfile = "infra/development/docker/Account.Dockerfile";
		for (const path of [dockerfile, `${dockerfile}.dockerignore`])
			await put(source, path, await readFile(new URL(`../../../${path}`, import.meta.url), "utf8"));
		const dependencies = [
			"apps/account/build/cli-download.ts",
			"crates/cli/Cargo.toml",
			"crates/cli/Cargo.lock",
			"crates/cli/src/main.rs",
			"programs/vega/clients/rust/Cargo.toml",
			"programs/vega/clients/rust/src/lib.rs",
			"programs/vega/clients/rust/src/generated/mod.rs",
		];
		for (const path of dependencies) await put(source, path, `required:${path}`);
		await put(source, "apps/account/build/generated-output.js", "excluded-build-output");
		await put(source, "crates/cli/target/release/vega", "excluded-local-binary");
		await stageDevelopmentContext(source, destination);
		const archive = await Effect.runPromise(
			Effect.scoped(
				prepareRailwayLocalContext({ context: destination, dockerfilePath: dockerfile }),
			).pipe(Effect.provide(BunServices.layer)),
		);
		const uploaded = gunzipSync(archive.tarball).toString();
		for (const path of dependencies) expect(uploaded).toContain(`required:${path}`);
		expect(uploaded).not.toContain("excluded-build-output");
		expect(uploaded).not.toContain("excluded-local-binary");
	});

	test("Playground upload retains exactly the imported grant caller helpers", async () => {
		const { source, destination } = await fixture();
		const dockerfile = "infra/development/docker/Playground.Dockerfile";
		for (const path of [dockerfile, `${dockerfile}.dockerignore`])
			await put(source, path, await readFile(new URL(`../../../${path}`, import.meta.url), "utf8"));
		const helpers = [
			"programs/playground-grant-caller/client.ts",
			"programs/playground-grant-caller/scripts/local.ts",
		];
		for (const path of helpers) await put(source, path, `required:${path}`);
		for (const path of [
			"programs/playground-grant-caller/scripts/smoke.ts",
			"programs/playground-grant-caller/src/lib.rs",
			"programs/playground-grant-caller/.surfpool/caller-keypair.json",
			"programs/playground-grant-caller/target/deploy/vegakey_playground_grant_caller.so",
		])
			await put(source, path, `excluded:${path}`);
		await stageDevelopmentContext(source, destination);
		const archive = await Effect.runPromise(
			Effect.scoped(
				prepareRailwayLocalContext({ context: destination, dockerfilePath: dockerfile }),
			).pipe(Effect.provide(BunServices.layer)),
		);
		const uploaded = gunzipSync(archive.tarball).toString();
		for (const path of helpers) expect(uploaded.includes(`required:${path}`)).toBe(true);
		expect(uploaded).not.toContain("excluded:");
	});

	test("Surfpool upload retains runtime inputs with its relocated Dockerfile allowlist", async () => {
		const { source, destination } = await fixture();
		const dockerfile = "infra/development/docker/Surfpool.Dockerfile";
		for (const path of [dockerfile, `${dockerfile}.dockerignore`])
			await put(source, path, await readFile(new URL(`../../../${path}`, import.meta.url), "utf8"));
		const dependencies = [
			"justfile",
			"programs/vega/Cargo.toml",
			"programs/vega/Cargo.lock",
			"programs/vega/src/lib.rs",
			"programs/vega/target/deploy/vegakey_passkey_wallet.so",
			...(["runtime", "gateway", "kora", "kora-policy", "usdc"] as const).map(
				(name) => `infra/development/surfpool/${name}.ts`,
			),
		];
		for (const path of dependencies) await put(source, path, `required:${path}`);
		for (const path of [
			"infra/development/.alchemy/state.json",
			"infra/development/deployment/wallet-deployment.ts",
			"infra/development/surfpool/runtime.test.ts",
			"programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json",
			"apps/account/src/main.tsx",
		])
			await put(source, path, `excluded:${path}`);
		await stageDevelopmentContext(source, destination);
		const archive = await Effect.runPromise(
			Effect.scoped(
				prepareRailwayLocalContext({ context: destination, dockerfilePath: dockerfile }),
			).pipe(Effect.provide(BunServices.layer)),
		);
		const uploaded = gunzipSync(archive.tarball).toString();
		for (const path of dependencies) expect(uploaded).toContain(`required:${path}`);
		expect(uploaded).toContain(dockerfile);
		expect(uploaded.match(/excluded:[^\0]+/g) ?? []).toEqual([]);
	});

	test("stages exact public CLI target bytes without copying unrelated release files", async () => {
		const { root, source, destination } = await fixture();
		const artifacts = join(root, "release");
		await mkdir(artifacts);
		const name = "vega-aarch64-apple-darwin";
		const bytes = Buffer.alloc(64, 17);
		bytes.writeUInt32LE(0xfeedfacf, 0);
		bytes.writeUInt32LE(0x0100000c, 4);
		await writeFile(join(artifacts, name), bytes);
		await put(artifacts, "private-key.pem", "never-read-private-file");
		await put(artifacts, "vega-unknown", "never-ship-unknown-target");
		await put(
			source,
			"infra/development/cli-artifacts/untrusted-binary",
			"never-ship-source-artifact",
		);
		await stageDevelopmentContext(source, destination, artifacts);
		expect(await listing(destination)).toEqual([`infra/development/cli-artifacts/${name}`]);
		expect(await readFile(join(destination, "infra/development/cli-artifacts", name))).toEqual(
			bytes,
		);
	});

	test("rejects symlinked, mislabeled and nonbinary external CLI artifacts", async () => {
		for (const damage of ["symlink", "wrong-machine", "private-text", "directory"] as const) {
			const { root, source, destination } = await fixture();
			const artifacts = join(root, "release");
			await mkdir(artifacts);
			const file = join(artifacts, "vega-aarch64-apple-darwin");
			if (damage === "symlink") {
				await put(root, "private.pem", "private");
				await symlink(join(root, "private.pem"), file);
			} else if (damage === "directory") await mkdir(file);
			else {
				const bytes = Buffer.alloc(64, 17);
				if (damage === "wrong-machine") {
					bytes.writeUInt32LE(0xfeedfacf, 0);
					bytes.writeUInt32LE(0x01000007, 4);
				}
				await writeFile(file, bytes);
			}
			await expect(stageDevelopmentContext(source, destination, artifacts)).rejects.toThrow();
			expect(await listing(destination)).toEqual([]);
		}
	});

	test("rejects empty, symlinked and source-owned CLI release directories", async () => {
		for (const damage of ["empty", "symlink", "source-owned"] as const) {
			const { root, source, destination } = await fixture();
			const artifacts = join(root, "release");
			if (damage === "symlink") await symlink(source, artifacts);
			else await mkdir(artifacts);
			await expect(
				stageDevelopmentContext(
					source,
					destination,
					damage === "source-owned" ? source : artifacts,
				),
			).rejects.toThrow();
		}
	});

	test("skips excluded symlinks without following their graphs", async () => {
		const { source, destination } = await fixture();
		await put(source, "packages/sdk/package.json");
		await symlink(source, join(source, "node_modules"));
		await symlink(source, join(source, "packages/sdk/node_modules"));
		await symlink("/missing/secret", join(source, "packages/sdk/.env"));
		await stageDevelopmentContext(source, destination);
		expect(await listing(destination)).toEqual(["packages/sdk/package.json"]);
	});

	for (const path of [
		"packages",
		"packages/sdk/src/index.ts",
		"apps/account/build/cli-download.ts",
		"programs/vega/clients/rust/src/lib.rs",
		"programs/vega/target/deploy/vegakey_passkey_wallet.so",
		"programs/playground-grant-caller/client.ts",
		"programs/playground-grant-caller/scripts/local.ts",
	]) {
		test(`rejects included symlinks at ${path}`, async () => {
			const { root, source, destination } = await fixture();
			await put(root, "outside", "private");
			await mkdir(dirname(join(source, path)), { recursive: true });
			await symlink(join(root, "outside"), join(source, path));
			await expect(stageDevelopmentContext(source, destination)).rejects.toThrow("symlink");
		});
	}

	test("rejects source descendants, aliases into the source and source ancestors", async () => {
		const { root, source } = await fixture();
		await symlink(source, join(root, "alias"));
		for (const destination of [
			source,
			join(source, "context"),
			join(root, "alias/context"),
			root,
		]) {
			await expect(stageDevelopmentContext(source, destination)).rejects.toThrow(
				"outside the source tree",
			);
		}
	});

	test("rejects existing destination symlinks and nested links before writing", async () => {
		const { root, source, destination } = await fixture();
		const outside = join(root, "outside");
		await mkdir(outside);
		await put(source, "package.json");
		await symlink(outside, destination);
		await expect(stageDevelopmentContext(source, destination)).rejects.toThrow("symlinks");
		await rm(destination);
		await mkdir(destination);
		await symlink(outside, join(destination, "packages"));
		await expect(stageDevelopmentContext(source, destination)).rejects.toThrow("empty");
		expect(await readdir(outside)).toEqual([]);
	});
});
