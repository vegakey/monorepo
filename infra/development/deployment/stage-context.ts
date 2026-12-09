import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const trees = [
	"patches",
	"packages",
	"crates/cli",
	"apps/account",
	"apps/playground",
	"apps/docs",
	"servers",
	"scripts",
	"infra/development",
	"programs/vega/src",
	"programs/vega/clients/rust",
];
const files = new Set([
	"package.json",
	"justfile",
	"bun.lock",
	"examples/shared/server.ts",
	"examples/shared/sponsorship-policy.ts",
	"programs/vega/Cargo.toml",
	"programs/vega/Cargo.lock",
	"programs/vega/target/deploy/vegakey_passkey_wallet.so",
	"programs/playground-grant-caller/client.ts",
	"programs/playground-grant-caller/scripts/local.ts",
]);
const generated = new Set([
	"node_modules",
	"dist",
	".git",
	".alchemy",
	".surfpool",
	".next",
	".astro",
	".blume",
	".blume-verify",
	".turbo",
	"coverage",
	"test-results",
	"playwright-report",
	"logs",
	".cache",
	"build",
	"cli-artifacts",
	".ssh",
	".aws",
	".npmrc",
	".netrc",
]);

function contains(parent: string, child: string): boolean {
	const path = relative(parent, child);
	return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function included(path: string): boolean {
	const parts = path.split("/");
	// This directory contains Vite source, not generated output. Admit only the
	// imported plugin while keeping every other build directory excluded.
	const accountBuildSource =
		path === "apps/account/build" || path === "apps/account/build/cli-download.ts";
	if (
		parts.some(
			(part) => generated.has(part) || part.startsWith(".env") || part.startsWith(".vite"),
		) &&
		!accountBuildSource
	)
		return false;
	if (
		parts.some(
			(part) =>
				/(?:^|[._-])(?:keypairs?|payer|private[-_]?keys?|secrets?)(?:[._-]|$)/i.test(part) ||
				/^id(?:\.json|_(?:rsa|ed25519|ecdsa)(?:\.|$))/.test(part) ||
				/\.(?:log|pem|key|p12|pfx)$/i.test(part),
		)
	)
		return false;
	if (files.has(path) || (!path.includes("/") && /^tsconfig.*\.json$/.test(path))) return true;
	// Only this public artifact is admitted from the generated program target tree.
	if (parts.includes("target")) return [...files].some((file) => file.startsWith(`${path}/`));
	return (
		trees.some(
			(tree) => path === tree || path.startsWith(`${tree}/`) || tree.startsWith(`${path}/`),
		) || [...files].some((file) => file.startsWith(`${path}/`))
	);
}

async function canonicalDestination(path: string): Promise<string> {
	try {
		return await realpath(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		const parent = dirname(path);
		if (parent === path) throw error;
		return join(await canonicalDestination(parent), relative(parent, path));
	}
}

/** Materialize an allowlisted Docker context in a new or empty external directory. */
export async function stageDevelopmentContext(
	sourceRoot: string,
	destination: string,
	cliArtifactDirectory?: string,
): Promise<void> {
	const source = await realpath(sourceRoot);
	if (!(await lstat(source)).isDirectory()) throw new Error("Context source must be a directory");
	const requested = resolve(destination);
	const target = await canonicalDestination(requested);
	if (contains(source, target) || contains(target, source))
		throw new Error("Context destination must be outside the source tree");
	try {
		const stat = await lstat(requested);
		if (stat.isSymbolicLink() || !stat.isDirectory())
			throw new Error("Context destination must be a directory without symlinks");
		// Requiring an empty destination also prevents pre-existing nested links from
		// redirecting writes or leaking unrelated files into the hashed context.
		if ((await readdir(target)).length)
			throw new Error("Context destination must be empty (no existing files or symlinks)");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	await mkdir(target, { recursive: true });

	async function copy(directory: string, prefix = ""): Promise<void> {
		for (const name of await readdir(directory)) {
			const path = prefix ? `${prefix}/${name}` : name;
			if (!included(path)) continue;
			const input = join(directory, name);
			const output = join(target, path);
			const stat = await lstat(input);
			if (stat.isSymbolicLink())
				throw new Error(`Included context path must not be a symlink: ${path}`);
			if (stat.isDirectory()) {
				await mkdir(output);
				await copy(input, path);
			} else if (stat.isFile()) {
				const file = await open(input, constants.O_RDONLY | constants.O_NOFOLLOW);
				try {
					await writeFile(output, await file.readFile(), { flag: "wx", mode: stat.mode });
				} finally {
					await file.close();
				}
			} else {
				throw new Error(`Included context path must be a regular file or directory: ${path}`);
			}
		}
	}
	await copy(source);
	const artifactOutput = join(target, "infra/development/cli-artifacts");
	await mkdir(artifactOutput, { recursive: true });
	if (cliArtifactDirectory) {
		const requestedArtifacts = resolve(cliArtifactDirectory);
		const metadata = await lstat(requestedArtifacts);
		if (metadata.isSymbolicLink() || !metadata.isDirectory())
			throw new Error("CLI artifact directory must be a directory without symlinks");
		const artifacts = await realpath(requestedArtifacts);
		if (contains(source, artifacts) || contains(target, artifacts))
			throw new Error("CLI artifact directory must be outside the source and staged context");
		let copied = 0;
		// Never enumerate or copy arbitrary release-directory contents. These are
		// the only public binary filenames understood by the account installer.
		for (const triple of [
			"aarch64-apple-darwin",
			"x86_64-apple-darwin",
			"aarch64-unknown-linux-gnu",
			"x86_64-unknown-linux-gnu",
			"aarch64-unknown-linux-musl",
			"x86_64-unknown-linux-musl",
		]) {
			const name = `vega-${triple}`;
			let file;
			try {
				file = await open(
					join(artifacts, name),
					constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
				);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
				throw error;
			}
			try {
				const artifactStat = await file.stat();
				if (
					!artifactStat.isFile() ||
					artifactStat.size < 32 ||
					artifactStat.size > 128 * 1024 * 1024
				)
					throw new Error(`Invalid public CLI artifact: ${name}`);
				const bytes = await file.readFile();
				const arm = triple.startsWith("aarch64-");
				const matchesTarget = triple.includes("apple-darwin")
					? bytes.readUInt32LE(0) === 0xfeedfacf &&
						bytes.readUInt32LE(4) === (arm ? 0x0100000c : 0x01000007)
					: bytes.subarray(0, 6).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1])) &&
						bytes.readUInt16LE(18) === (arm ? 183 : 62);
				if (!matchesTarget) throw new Error(`CLI artifact target differs from filename: ${name}`);
				await writeFile(join(artifactOutput, name), bytes, { flag: "wx", mode: 0o755 });
				copied++;
			} finally {
				await file.close();
			}
		}
		if (!copied) throw new Error("CLI artifact directory contains no supported public binaries");
	}
}
