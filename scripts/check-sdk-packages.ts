/** Verify packed packages in a consumer with no workspace aliases. Run package builds first. */
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("..", import.meta.url));
const argument = process.argv.indexOf("--scratch");
const scratch = argument === -1 ? undefined : process.argv[argument + 1];
if (!scratch || !isAbsolute(scratch) || resolve(scratch).startsWith(`${resolve(root)}/`))
	throw new Error("Pass --scratch with a new absolute directory outside the workspace");
await mkdir(scratch, { recursive: true });
if ((await readdir(scratch)).length)
	throw new Error("The package-check scratch directory must be empty");
const artifacts = join(scratch, "artifacts");
const consumer = join(scratch, "consumer");
await mkdir(artifacts);
await mkdir(consumer);

async function run(cmd: string[], cwd: string) {
	const child = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	if (code !== 0)
		throw new Error(
			`${cmd.slice(0, 3).join(" ")} failed (${code})\n${(stdout + stderr).slice(-6000)}`,
		);
	return stdout;
}

const names = ["design-system", "sdk", "react", "widget"];
const license = await readFile(join(root, "LICENSE"), "utf8");
const dependencies: Record<string, string> = {};
for (const name of names) {
	const directory = join(root, "packages", name);
	const metadata = JSON.parse(await readFile(join(directory, "package.json"), "utf8")) as {
		name: string;
		version: string;
	};
	await run(
		[process.execPath, "pm", "pack", "--ignore-scripts", "--quiet", "--destination", artifacts],
		directory,
	);
	const filename = `${metadata.name.replace(/^@/, "").replace("/", "-")}-${metadata.version}.tgz`;
	const archive = join(artifacts, filename);
	await stat(archive);
	const entries = new Set((await run(["tar", "-tzf", archive], root)).trim().split("\n"));
	for (const required of [
		"README.md",
		"LICENSE",
		...(["design-system", "widget"].includes(name) ? ["THIRD_PARTY_NOTICES.md"] : []),
	]) {
		if (!entries.has(`package/${required}`))
			throw new Error(`${metadata.name} is missing ${required} in its packed artifact`);
	}
	if ((await run(["tar", "-xOf", archive, "package/LICENSE"], root)) !== license)
		throw new Error(`${metadata.name} must ship the repository MIT license`);
	dependencies[metadata.name] = `file:${archive}`;
}
for (const name of [
	"react",
	"react-dom",
	"typescript",
	"vite",
	"@types/react",
	"@types/react-dom",
]) {
	const metadata = JSON.parse(
		await readFile(join(root, "node_modules", name, "package.json"), "utf8"),
	) as { version: string };
	dependencies[name] = metadata.version;
}
await writeFile(
	join(consumer, "package.json"),
	JSON.stringify(
		{
			private: true,
			type: "module",
			dependencies,
			// Unpublished workspace versions must resolve to these exact packed artifacts transitively.
			overrides: Object.fromEntries(
				Object.entries(dependencies).filter(([name]) => name.startsWith("@vegakey/")),
			),
		},
		null,
		2,
	),
);
const installStarted = performance.now();
await run([process.execPath, "install", "--ignore-scripts"], consumer);
const installMilliseconds = Math.round(performance.now() - installStarted);

await writeFile(
	join(consumer, "index.html"),
	'<!doctype html><html><body><main id="app"></main><script type="module" src="/main.ts"></script></body></html>',
);
await writeFile(
	join(consumer, "main.ts"),
	`
import { createVegakeyWalletSessionClient } from '@vegakey/sdk/wallet-session';
import { defineWalletDeployment } from '@vegakey/sdk/deployments';
import { permissions, sol } from '@vegakey/sdk/passkey-wallet';
import { useVegakeyAccounts } from '@vegakey/react/accounts';
import { useWalletSession } from '@vegakey/react/wallet-session';
import { VegakeyAccountSurface } from '@vegakey/widget';
import '@vegakey/design-system/styles.css';
import '@vegakey/widget/styles.css';
Object.assign(globalThis, { vegakeyConsumer: { createVegakeyWalletSessionClient, defineWalletDeployment, permissions, sol, useVegakeyAccounts, useWalletSession, VegakeyAccountSurface } });
`,
);
await writeFile(
	join(consumer, "tsconfig.json"),
	JSON.stringify({
		compilerOptions: {
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			target: "ES2022",
			module: "ESNext",
			moduleResolution: "Bundler",
			lib: ["ES2023", "DOM", "DOM.Iterable"],
		},
		include: ["*.ts"],
	}),
);
await run(["node", "node_modules/typescript/bin/tsc", "--noEmit"], consumer);
await run(["node", "node_modules/vite/bin/vite.js", "build"], consumer);

await writeFile(
	join(consumer, "imports.mjs"),
	`
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
for (const name of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage'])
  Object.defineProperty(globalThis, name, { configurable: true, get() { throw new Error('Browser global at import: ' + name); } });
for (const name of ['@vegakey/sdk', '@vegakey/sdk/wallet-session', '@vegakey/sdk/deployments', '@vegakey/sdk/agent/wallet', '@vegakey/react', '@vegakey/react/accounts', '@vegakey/react/wallet-session']) {
  if (!Object.keys(await import(name)).length || !Object.keys(require(name)).length) throw new Error('Empty exports: ' + name);
}
// UI dependencies may select their SSR implementation with typeof document.
// Import the widget in an actual server environment where browser globals are absent.
for (const name of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage']) delete globalThis[name];
if (!Object.keys(await import('@vegakey/widget')).length || !Object.keys(require('@vegakey/widget')).length) throw new Error('Empty widget exports');
for (const name of ['@vegakey/sdk/legacy', '@vegakey/sdk/agent', '@vegakey/sdk/agent/node', '@vegakey/sdk/measurement', '@vegakey/sdk/pixel', '@vegakey/sdk/surface', '@vegakey/sdk/popup', '@vegakey/widget/checkout']) {
  try { require.resolve(name); } catch (error) { if (error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') continue; throw error; }
  throw new Error('Removed entrypoint remains exported: ' + name);
}
for (const [name, forbidden] of [['@vegakey/sdk', ['createVegakey', 'createCommerceClient']], ['@vegakey/react', ['VegakeyProvider', 'useVegakey', 'useVegakeyClient']], ['@vegakey/widget', ['VegakeyWidget', 'VegakeyCheckout', 'VegakeyCheckoutLauncher']]]) {
  const module = await import(name);
  for (const key of forbidden) if (key in module) throw new Error('Removed export remains: ' + name + ':' + key);
}
console.log('ESM and CommonJS imports passed without browser globals');
`,
);
await run(["node", "imports.mjs"], consumer);
const assets = join(consumer, "dist", "assets");
const bundles = await Promise.all(
	(await readdir(assets))
		.filter((name) => name.endsWith(".js"))
		.map(async (name) => {
			const bytes = await readFile(join(assets, name));
			return { name, bytes: bytes.byteLength, gzipBytes: gzipSync(bytes).byteLength };
		}),
);
const result = {
	packages: names,
	installMilliseconds,
	checks: [
		"package-readmes-and-license-notices",
		"clean-install",
		"consumer-types",
		"browser-build",
		"node-esm",
		"node-commonjs",
		"browser-global-free-imports",
		"widget-ssr-imports",
	],
	bundles,
};
await writeFile(join(scratch, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
