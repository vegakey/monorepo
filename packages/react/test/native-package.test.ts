// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import type { Options } from "tsup";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import type { VegakeyAccountClient, VegakeyAccountClientOptions } from "../src/native";

// Use the repository build tool's dependency, including isolated Bun installs.
const require = createRequire(import.meta.url);
const buildRequire = createRequire(require.resolve("tsup"));
type BuildOptions = Parameters<NonNullable<Options["esbuildOptions"]>>[0];
const { build, stop } = buildRequire("esbuild") as {
	build(options: BuildOptions): Promise<{
		outputFiles: { text: string }[];
		metafile: { inputs: Record<string, unknown> };
	}>;
	stop(): void;
};
const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
afterAll(stop);

function throwOnBrowserAccess(): never {
	throw new Error("A browser default was accessed");
}

describe("native package artifacts", () => {
	it.each([false, true])("loads the built native API without DOM (CommonJS: %s)", (commonjs) => {
		const load = commonjs
			? `const api = require('@vegakey/react/native');`
			: `const api = await import('@vegakey/react/native');`;
		const script = `
			if (typeof window !== 'undefined' || typeof document !== 'undefined') throw Error('DOM present');
			${load}
			if (typeof api.createVegakeyAccountClient !== 'function' || typeof api.useSignIn !== 'function') throw Error('Missing native API');
			try { api.createVegakeyAccountClient({}); throw Error('Chose implicit adapters'); }
			catch (error) { if (error.code !== 'INVALID_INPUT') throw error; }
		`;
		expect(() =>
			execFileSync(
				process.execPath,
				["--input-type=" + (commonjs ? "commonjs" : "module"), "-e", script],
				{ cwd: packageDirectory, stdio: "pipe" },
			),
		).not.toThrow();
	});

	it("resolves the root react-native condition to the native API", () => {
		const output = execFileSync(
			process.execPath,
			[
				"--conditions=react-native",
				"--input-type=module",
				"-e",
				`
			const root = await import('@vegakey/react');
			const native = await import('@vegakey/react/native');
			if (root.createVegakeyAccountClient !== native.createVegakeyAccountClient) throw Error('Wrong root condition');
			console.log('native condition resolved');
		`,
			],
			{ cwd: packageDirectory, encoding: "utf8" },
		);
		expect(output).toContain("native condition resolved");
	});

	it("preserves web root exports when browser and native conditions are both enabled", () => {
		expect(() =>
			execFileSync(
				process.execPath,
				[
					"--conditions=browser",
					"--conditions=react-native",
					"--input-type=module",
					"-e",
					`
			const api = await import('@vegakey/react');
			if (typeof api.useTransfer !== 'function') throw Error('Web root was replaced');
		`,
				],
				{ cwd: packageDirectory, stdio: "pipe" },
			),
		).not.toThrow();
	});

	it.each(["@vegakey/react/native", "@vegakey/react"])(
		"bundles %s under native conditions without browser runtime graphs",
		async (entrypoint) => {
			const result = await build({
				absWorkingDir: packageDirectory,
				stdin: {
					contents: `import * as native from '${entrypoint}'; globalThis.nativeApi = native;`,
					loader: "js",
					resolveDir: packageDirectory,
				},
				bundle: true,
				format: "iife",
				platform: "neutral",
				conditions: ["react-native"],
				mainFields: ["react-native", "module", "main"],
				target: "es2022",
				write: false,
				metafile: true,
				// Published exports, not workspace source aliases; include every native export.
				tsconfigRaw: {},
				define: { "process.env.NODE_ENV": '"production"' },
				logLevel: "silent",
			});
			const inputs = Object.keys(result.metafile.inputs);
			expect(inputs.some((path) => path.endsWith("dist/native.js"))).toBe(true);
			expect(
				inputs.filter((path) =>
					/react-dom|@base-ui|packages\/widget|design-system|wallet-standard|wallet-session|wallet\/discovery|hosted\/transport/.test(
						path,
					),
				),
			).toEqual([]);
			expect(
				inputs.filter((path) => !path.includes("node_modules/") && /(?:^|\/)src\//.test(path)),
			).toEqual([]);
			const sandbox: Record<string, unknown> = {
				console,
				setTimeout,
				clearTimeout,
				TextEncoder,
				TextDecoder,
				Uint8Array,
			};
			for (const name of [
				"window",
				"document",
				"navigator",
				"localStorage",
				"sessionStorage",
				"PublicKeyCredential",
			])
				Object.defineProperty(sandbox, name, { get: throwOnBrowserAccess });
			runInNewContext(result.outputFiles[0]!.text, sandbox);
			const native = sandbox.nativeApi as {
				createVegakeyAccountClient: (input: VegakeyAccountClientOptions) => VegakeyAccountClient;
				useSignIn: unknown;
			};
			expect(native.useSignIn).toBeTypeOf("function");
			expect(() => native.createVegakeyAccountClient({} as VegakeyAccountClientOptions)).toThrow(
				"trusted account provider and a passkey adapter",
			);
			const activeSession = {
				id: "native-session",
				account: {
					id: "account",
					address: "11111111111111111111111111111111",
					chain: "solana:devnet" as const,
				},
				expiresAt: Date.now() + 60_000,
			};
			const client = native.createVegakeyAccountClient({
				provider: {
					async beginPasskey({ mode }) {
						return { id: "challenge", mode, options: {}, expiresAt: Date.now() + 60_000 };
					},
					async completePasskey() {
						return activeSession;
					},
					async restoreSession() {
						return activeSession;
					},
					async signOut() {},
				},
				passkeys: {
					async get() {
						return { nativeCredential: true };
					},
					async create() {
						return { nativeCredential: true };
					},
				},
			});
			try {
				await client.signIn();
				expect(client.getState().session?.id).toBe("native-session");
				await client.signOut();
				await client.createAccount();
				await client.restore();
				expect(client.getState().status).toBe("signed-in");
			} finally {
				client.close();
			}
		},
	);

	it("typechecks a consumer with ES2022 libraries and no DOM or Node ambient types", () => {
		const filename = join(packageDirectory, "native-consumer.ts");
		const source = `
			import { createVegakeyAccountClient, VegakeyAccountsProvider, useSignIn, type VegakeyAccountProvider, type VegakeyPasskeyAdapter } from '@vegakey/react/native';
			import { createVegakeyAccountClient as fromRoot } from '@vegakey/react';
			declare const provider: VegakeyAccountProvider;
			declare const passkeys: VegakeyPasskeyAdapter;
			const client = createVegakeyAccountClient({provider, passkeys});
			const same: typeof createVegakeyAccountClient = fromRoot;
			const props: Parameters<typeof VegakeyAccountsProvider>[0] = {client, children: null};
			type SignIn = ReturnType<typeof useSignIn>;
			// @ts-expect-error Native clients require an explicit passkey adapter.
			createVegakeyAccountClient({provider});
		`;
		const options: ts.CompilerOptions = {
			noEmit: true,
			strict: true,
			skipLibCheck: false,
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			target: ts.ScriptTarget.ES2022,
			lib: ["lib.es2022.d.ts"],
			types: [],
			customConditions: ["react-native"],
		};
		const host = ts.createCompilerHost(options);
		const getSourceFile = host.getSourceFile.bind(host);
		host.getSourceFile = (path, languageVersion, ...rest) =>
			path === filename
				? ts.createSourceFile(path, source, languageVersion)
				: getSourceFile(path, languageVersion, ...rest);
		const program = ts.createProgram([filename], options, host);
		expect(
			ts
				.getPreEmitDiagnostics(program)
				.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
		).toEqual([]);
	});
});
