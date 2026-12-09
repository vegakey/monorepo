// @vitest-environment node

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { Options } from "tsup";
import { afterAll, describe, expect, it } from "vitest";

// Use the existing build tool's esbuild dependency, including isolated Bun installs.
const require = createRequire(import.meta.url);
const buildRequire = createRequire(require.resolve("tsup"));
type BuildOptions = Parameters<NonNullable<Options["esbuildOptions"]>>[0];
interface BundleResult {
	outputFiles: { path: string; text: string }[];
	metafile: {
		inputs: Record<string, unknown>;
		outputs: Record<
			string,
			{
				inputs: Record<string, { bytesInOutput: number }>;
				imports: { path: string; kind: string }[];
			}
		>;
	};
}
const { build, stop } = buildRequire("esbuild") as {
	build(options: BuildOptions): Promise<BundleResult>;
	stop(): void;
};
const packageDirectory = fileURLToPath(new URL("../", import.meta.url));

afterAll(stop);

async function bundle(contents: string) {
	const result = await build({
		absWorkingDir: packageDirectory,
		stdin: { contents, loader: "js", resolveDir: packageDirectory },
		bundle: true,
		format: "esm",
		splitting: true,
		outdir: "tree-shaking-output",
		platform: "browser",
		target: "es2022",
		treeShaking: true,
		minify: false,
		write: false,
		metafile: true,
		// Exercise the published package exports, never the repository source aliases.
		tsconfigRaw: {},
		logLevel: "silent",
	});
	const entryOutput = Object.entries(result.metafile.outputs).find(([path]) =>
		path.endsWith("stdin.js"),
	);
	expect(entryOutput).toBeDefined();
	const eager = new Set<string>();
	const visit = (path: string) => {
		if (eager.has(path)) return;
		eager.add(path);
		for (const dependency of result.metafile.outputs[path]!.imports) {
			if (dependency.kind !== "dynamic-import" && result.metafile.outputs[dependency.path])
				visit(dependency.path);
		}
	};
	visit(entryOutput![0]);
	const eagerFiles = result.outputFiles.filter((file) =>
		[...eager].some((path) => file.path.endsWith(`/${path}`)),
	);
	const code = eagerFiles.map((file) => file.text).join("\n");
	expect(code).toBeDefined();
	const inputs = Object.keys(result.metafile.inputs);
	expect(inputs.some((path) => /(?:^|\/)dist\//.test(path))).toBe(true);
	expect(
		inputs.filter((path) => !path.includes("node_modules/") && /(?:^|\/)src\//.test(path)),
	).toEqual([]);
	const retainedInputs = [...eager].flatMap((path) =>
		Object.entries(result.metafile.outputs[path]!.inputs)
			.filter(([, input]) => input.bytesInOutput > 0)
			.map(([inputPath]) => inputPath),
	);
	return {
		code: code!,
		retainedInputs,
		lazyCode: result.outputFiles
			.filter((file) => !eagerFiles.includes(file))
			.map((file) => file.text)
			.join("\n"),
	};
}

function expectNoLegacyDependencies(result: Awaited<ReturnType<typeof bundle>>) {
	expect(result.retainedInputs.filter((path) => path.includes("node_modules/"))).toEqual([]);
	expect(result.code).not.toMatch(
		/@solana|@wallet-standard|react(?:-dom)?\/|createVegakeyAccountClient|createBrowserPasskeyAdapter|createVegakeyClient|createVegakeyStore|wallet-standard:|solana:mainnet/,
	);
	expect(result.code).not.toMatch(
		/createVegakeyApprovalService|verifyVegakeyApprovalReceipt|createVegakeyApprovalMemoryStoreForTesting|vegakey-approval\+jwt|Ceremony expired during signing|A transactional durable store is required/,
	);
}

describe("built SDK tree shaking (run the SDK build first)", () => {
	it("accepts PublicKey mint inputs without retaining web3.js at runtime", async () => {
		const result = await bundle(
			'export { exactMints, permissions } from "@vegakey/sdk/passkey-wallet";',
		);
		expect(result.code).toContain("exactMints");
		expectNoLegacyDependencies(result);
	});
	it("exports the signing algorithm enum without retaining adapters or crypto", async () => {
		const result = await bundle(
			'export { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";',
		);
		expect(result.code).toContain("ml-dsa-44");
		expect(result.code).toContain("falcon-512");
		expectNoLegacyDependencies(result);
		expect(result.code).not.toMatch(
			/ALGORITHM_ADAPTERS|prepareVerifyingKey|validatePublicKey|decodePasskeyWalletState/,
		);
	});
	it("bundles native wallet sessions for browsers without Node key storage or server authority", async () => {
		const result = await bundle(
			'export { createVegakeyWalletSessionClient } from "@vegakey/sdk/wallet-session";',
		);
		expect(result.code).toContain("createVegakeyWalletSessionClient");
		expect(
			(result.code + result.lazyCode).match(
				/node:crypto|node:fs|node:path|\bcreatePrivateKey\b|createAccountWalletDeviceService|vegakey_account_wallet_device/g,
			),
		).toBeNull();
	});
	it("defers canonical transaction parsing until sponsorship signing", async () => {
		const result = await bundle(
			'export { createPasskeyWalletSponsorship } from "@vegakey/sdk/passkey-wallet/sponsorship";',
		);
		expect(result.code).toContain("getPayerSigner");
		expect(result.code).toContain("signer_key");
		expect(result.lazyCode).toContain("VersionedTransaction");
		expect(result.code).toContain("import(");
		expect(result.retainedInputs.filter((path) => path.includes("node_modules/"))).toEqual([]);
		expect(result.code).not.toMatch(
			/@solana|@noble|createPasskeyWalletClient|createPasskeyWalletChallenge|signAndSendTransaction|sendRawTransaction|node:crypto/,
		);
	});

	it("keeps the authenticated helper outside the proxy bundle", async () => {
		const result = await bundle(
			'export { createPasskeyWalletSponsorshipProxy } from "@vegakey/sdk/passkey-wallet/sponsorship";',
		);
		expect(result.code).toContain("getPayerSigner");
		expect(result.code).not.toMatch(
			/authenticationKey|Sponsorship authentication keys are server-only|x-api-key/,
		);
		expect(result.retainedInputs.filter((path) => path.includes("node_modules/"))).toEqual([]);
	});

	it("keeps ML-DSA wallet challenge construction independent of transports and crypto libraries", async () => {
		const result = await bundle(
			'export { createPasskeyWalletChallenge } from "@vegakey/sdk/passkey-wallet";',
		);
		expect(result.code).toContain("vegakey-passkey-wallet-v1");
		expect(result.retainedInputs.filter((path) => path.includes("node_modules/"))).toEqual([]);
		expect(result.code).not.toMatch(
			/@solana|@noble|react|node:crypto|navigator|credentials\.get|requestPasskeyWalletAssertion|createPasskeyWalletSessionTransferInstruction|decodePasskeyWalletState|createVegakeyHostedSession/,
		);
	});

	it("keeps an inline activation builder independent of wallet transports and browser assertions", async () => {
		const result = await bundle(
			'export { createPasskeyWalletInlineActivateInstruction } from "@vegakey/sdk/passkey-wallet";',
		);
		expect(result.code).toContain("createPasskeyWalletInlineActivateInstruction");
		expect(
			result.retainedInputs.filter(
				(path) => path.includes("node_modules/") && !path.includes("@noble/hashes/"),
			),
		).toEqual([]);
		expect(result.code).not.toMatch(
			/@solana|react|node:crypto|navigator|credentials\.get|requestPasskeyWalletAssertion|createPasskeyWalletChallenge|decodePasskeyWalletState|sendRawTransaction/,
		);
	});

	it.each(["@vegakey/sdk", "@vegakey/sdk/hosted"])(
		"keeps a used hosted factory from %s isolated",
		async (entrypoint) => {
			const result = await bundle(
				`export { createVegakeyAccounts } from ${JSON.stringify(entrypoint)};`,
			);
			expect(result.code).toContain("createVegakeyAccounts");
			expectNoLegacyDependencies(result);
			expect(result.code).not.toMatch(
				/createVegakeyApprovalServer|verifyReceipt|importJWK|createPublicKey|BEGIN (?:PUBLIC|PRIVATE) KEY|node:crypto|vegakey\.approval\.request\/v1/,
			);
		},
	);

	it.each([
		["signVegakeyMessage", "signMessage"],
		["requestVegakeyApproval", "approveAction"],
		["createVegakeyGrant", "createGrant"],
	])("keeps standalone %s independent of the hosted client", async (name, operation) => {
		const result = await bundle(`export { ${name} } from "@vegakey/sdk/hosted";`);
		expect(result.code).toContain(name);
		expect(result.code).toContain(JSON.stringify(operation));
		expectNoLegacyDependencies(result);
		expect(result.code).not.toMatch(
			/createVegakeyAccounts|createHostedTransport|createVegakeyApprovalServer|window\.open|addEventListener|\/flows/,
		);
		for (const other of ["signVegakeyMessage", "requestVegakeyApproval", "createVegakeyGrant"]) {
			if (other !== name) expect(result.code).not.toContain(other);
		}
	});

	it("composes a message-only client with the complete hosted lifecycle", async () => {
		const messageClient = await bundle(`
			import { createVegakeyHostedSession, signVegakeyMessage } from "@vegakey/sdk/hosted";
			export function createMessageClient(options) {
				const session = createVegakeyHostedSession(options);
				return {
					...session,
					messages: { sign: (input) => signVegakeyMessage(session, input) }
				};
			}
		`);
		expectNoLegacyDependencies(messageClient);
		for (const retained of [
			"createVegakeyHostedSession",
			"signVegakeyMessage",
			"signIn:",
			"restore()",
			"signOut()",
			"getState()",
			"subscribe(listener)",
			"close()",
		]) {
			expect(messageClient.code).toContain(retained);
		}
		expect(messageClient.code).not.toMatch(
			/createVegakeyAccounts|requestVegakeyApproval|createVegakeyGrant|listGrants|get grants\(|get approvals\(|createVegakeyApprovalServer/,
		);
		const fullClient = await bundle('export { createVegakeyAccounts } from "@vegakey/sdk/hosted";');
		expect(Buffer.byteLength(messageClient.code)).toBeLessThan(Buffer.byteLength(fullClient.code));
	});

	it("keeps protocol hashing independent of browser flows and server verification", async () => {
		const result = await bundle(
			'export { digestVegakeyApprovalRequest } from "@vegakey/sdk/approvals";',
		);
		expect(result.code).toContain("digestVegakeyApprovalRequest");
		expect(result.code).toContain("vegakey.approval.request/v1");
		expect(result.code).toContain('"SHA-256"');
		expectNoLegacyDependencies(result);
		expect(result.code).not.toMatch(
			/createVegakeyAccounts|createHostedTransport|window\.open|addEventListener|\/flows|createVegakeyApprovalServer|verifyVegakeyWebAuthn|subtle\.verify|subtle\.importKey|verifyReceipt|credentialPublicKey|deriveVegakeyApprovalChallenge/,
		);
	});

	it("keeps verification code outside the entire public protocol entrypoint", async () => {
		const result = await bundle('export * from "@vegakey/sdk/approvals";');
		expect(result.code).toContain("digestVegakeyApprovalRequest");
		expect(result.code).toContain("deriveVegakeyApprovalChallenge");
		expectNoLegacyDependencies(result);
		expect(result.code).not.toMatch(
			/verifyVegakeyWebAuthn|subtle\.verify|subtle\.importKey|createVegakeyApprovalServer|createVegakeyHostedSession|createHostedTransport|window\.open/,
		);
	});

	it.each([
		"@vegakey/sdk",
		"@vegakey/sdk/hosted",
		"@vegakey/sdk/approvals",
		"@vegakey/sdk/server",
		"@vegakey/sdk/wallet",
		"@vegakey/sdk/passkey-wallet",
		"@vegakey/sdk/passkey-wallet/sponsorship",
	])("drops the unused %s module and its initialization", async (entrypoint) => {
		const marker = "globalThis.__vegakeyTreeShakingProbe = true;";
		const result = await bundle(`import ${JSON.stringify(entrypoint)};\n${marker}`);
		expect(result.code.trim()).toBe(`// <stdin>\n${marker}`);
		expect(result.retainedInputs).toEqual(["<stdin>"]);
	});

	it("imports built entrypoints without reading browser globals", () => {
		const script = `
			for (const name of ["window", "document", "navigator", "localStorage", "sessionStorage"]) {
				Object.defineProperty(globalThis, name, {
					configurable: true,
					get() { throw new Error("Browser global read during import: " + name); }
				});
			}
			for (const entrypoint of ["@vegakey/sdk", "@vegakey/sdk/hosted", "@vegakey/sdk/approvals", "@vegakey/sdk/server", "@vegakey/sdk/wallet", "@vegakey/sdk/wallet-session", "@vegakey/sdk/passkey-wallet", "@vegakey/sdk/passkey-wallet/sponsorship"]) {
				const exports = await import(entrypoint);
				if (!Object.keys(exports).length) throw new Error("Empty entrypoint: " + entrypoint);
			}
			process.stdout.write("imported");
		`;
		expect(
			execFileSync("node", ["--input-type=module", "--eval", script], {
				cwd: packageDirectory,
				encoding: "utf8",
			}),
		).toBe("imported");
	});
});
