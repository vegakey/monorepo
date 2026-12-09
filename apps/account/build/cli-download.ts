import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Plugin } from "vite";

const execFileAsync = promisify(execFile);
const cliRoot = fileURLToPath(new URL("../../../crates/cli/", import.meta.url));
export const CLI_TARGETS = [
	"aarch64-apple-darwin",
	"x86_64-apple-darwin",
	"aarch64-unknown-linux-gnu",
	"x86_64-unknown-linux-gnu",
	"aarch64-unknown-linux-musl",
	"x86_64-unknown-linux-musl",
] as const;
type Artifact = { target: string; bytes: Buffer };

/** Only advertise targets actually supplied by this build. No host binary aliases. */
export function installer(
	artifacts: readonly Artifact[],
	downloadOrigin = "https://vegakey.org",
): string {
	// Quote the origin as literal shell data before using it in an expansion.
	const quotedOrigin = "'" + downloadOrigin.replaceAll("'", "'\\''") + "'";
	const checksums = artifacts
		.map(
			({ target, bytes }) =>
				`  ${target}) checksum=${createHash("sha256").update(bytes).digest("hex")} ;;`,
		)
		.join("\n");
	return `#!/bin/sh
set -eu
fail() { printf '%s\\n' "$*" >&2; exit 1; }
case "$(uname -s)" in
  Darwin) platform=apple-darwin ;;
  Linux)
    platform=unknown-linux-gnu
    if ldd --version 2>&1 | grep -qi musl; then platform=unknown-linux-musl; fi
    ;;
  *) fail "Vega supports macOS and Linux. This operating system is unavailable." ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=aarch64 ;;
  x86_64|amd64) arch=x86_64 ;;
  *) fail "This processor is unavailable for Vega." ;;
esac
target="$arch-$platform"
case "$target" in
${checksums}
  *) fail "This release does not include Vega for $target." ;;
esac
command -v curl >/dev/null 2>&1 || fail "Install curl and try again."
install_dir="\${VEGA_INSTALL_DIR:-$HOME/.local/bin}"
mkdir -p "$install_dir"
tmp_dir=$(mktemp -d "$install_dir/.vega-install.XXXXXXXX")
trap 'rm -rf "$tmp_dir"' 0
trap 'exit 1' 1 2 3 15
default_base_url=${quotedOrigin}
base_url="\${VEGA_DOWNLOAD_BASE_URL:-$default_base_url}"
curl -fsSL --retry 2 --connect-timeout 15 --max-time 300 "$base_url/downloads/vega-$target" -o "$tmp_dir/vega" || fail "Vega download failed. Your installed CLI has not changed."
[ -s "$tmp_dir/vega" ] || fail "Vega download is empty. Your installed CLI has not changed."
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(LC_ALL=C sha256sum "$tmp_dir/vega")
elif command -v shasum >/dev/null 2>&1; then
  actual=$(LC_ALL=C shasum -a 256 "$tmp_dir/vega")
else
  fail "Install sha256sum or shasum and try again."
fi
actual=\${actual%% *}
[ "$actual" = "$checksum" ] || fail "Vega checksum did not match. Your installed CLI has not changed."
chmod 755 "$tmp_dir/vega"
[ ! -d "$install_dir/vega" ] || fail "The install destination is a directory."
mv -f "$tmp_dir/vega" "$install_dir/vega"
printf 'Installed Vega at %s/vega\\n' "$install_dir"
case ":$PATH:" in
  *":$install_dir:"*) ;;
  *) printf 'Add %s to PATH to run vega.\\n' "$install_dir" ;;
esac
`;
}

async function loadArtifacts(): Promise<Artifact[]> {
	const artifactDirectory = process.env.VEGA_CLI_ARTIFACT_DIR?.trim();
	if (artifactDirectory) {
		const results = await Promise.allSettled(
			CLI_TARGETS.map(async (target): Promise<Artifact> => {
				const bytes = await readFile(join(resolve(artifactDirectory), `vega-${target}`));
				if (!bytes.length) throw new Error(`Empty Vega artifact: ${target}`);
				return { target, bytes };
			}),
		);
		const artifacts: Artifact[] = [];
		const errors: unknown[] = [];
		for (const result of results) {
			if (result.status === "fulfilled") artifacts.push(result.value);
			else if ((result.reason as NodeJS.ErrnoException).code !== "ENOENT")
				errors.push(result.reason);
		}
		if (errors.length) throw new AggregateError(errors, "Could not read Vega release artifacts");
		if (!artifacts.length)
			throw new Error("VEGA_CLI_ARTIFACT_DIR contains no supported vega-<rust-target> binaries");
		return artifacts;
	}
	// Cargo's incremental cache avoids recompiling unchanged sources across runs.
	// Keep the target directory explicit even when the parent shell overrides it.
	const { stdout } = await execFileAsync("rustc", ["-vV"]);
	const target = /^host: (.+)$/m.exec(stdout)?.[1];
	if (!target || !CLI_TARGETS.includes(target as (typeof CLI_TARGETS)[number])) {
		throw new Error(`No Vega distribution target for this Rust host: ${target ?? "unknown"}`);
	}
	await execFileAsync(
		"cargo",
		[
			"build",
			"--release",
			"--locked",
			"--target",
			target,
			"--manifest-path",
			join(cliRoot, "Cargo.toml"),
		],
		{
			cwd: cliRoot,
			env: {
				...process.env,
				CARGO_TARGET_DIR: join(cliRoot, "target"),
				CARGO_BUILD_TARGET: undefined,
			},
			maxBuffer: 10 * 1024 * 1024,
		},
	);
	return [{ target, bytes: await readFile(join(cliRoot, `target/${target}/release/vega`)) }];
}

/** Dev stays lazy. Static builds emit the installer and every real supplied target. */
export function cliDownload(): Plugin {
	let assets: Promise<Map<string, Buffer>> | undefined;
	let availableArtifacts: Artifact[] = [];
	const getAssets = () =>
		(assets ??= loadArtifacts().then((artifacts) => {
			availableArtifacts = artifacts;
			return new Map([
				["/install.sh", Buffer.from(installer(artifacts))],
				...artifacts.map(({ target, bytes }): [string, Buffer] => [
					`/downloads/vega-${target}`,
					bytes,
				]),
			]);
		}));
	return {
		name: "vega-cli-download",
		configureServer(server) {
			server.middlewares.use((request, response, next) => {
				const path = request.url?.split("?", 1)[0] ?? "";
				if (path !== "/install.sh" && !path.startsWith("/downloads/vega-")) return next();
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { Allow: "GET, HEAD" });
					response.end();
					return;
				}
				void getAssets()
					.then((files) => {
						let bytes = files.get(path);
						if (path === "/install.sh") {
							const protocol =
								request.headers["x-forwarded-proto"] === "https" || server.config.server.https
									? "https"
									: "http";
							const origin = new URL(`${protocol}://${request.headers.host ?? "localhost"}`).origin;
							bytes = Buffer.from(installer(availableArtifacts, origin));
						}
						if (!bytes) {
							response.writeHead(404);
							response.end("Vega target unavailable");
							return;
						}
						response.writeHead(200, {
							"Content-Type":
								path === "/install.sh"
									? "text/x-shellscript; charset=utf-8"
									: "application/octet-stream",
							"Content-Length": bytes.length,
							"Cache-Control": "no-store",
							"X-Content-Type-Options": "nosniff",
						});
						response.end(request.method === "HEAD" ? undefined : bytes);
					})
					.catch((error: unknown) => next(error));
			});
		},
		async generateBundle() {
			for (const [path, bytes] of await getAssets()) {
				this.emitFile({ type: "asset", fileName: path.slice(1), source: bytes });
			}
		},
	};
}
