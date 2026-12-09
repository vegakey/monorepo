import { fileURLToPath } from "node:url";
import { artifactIdentity } from "../surfpool/runtime";
import { developmentWalletConfig } from "../deployment/wallet-deployment";

async function main() {
	const wallet = developmentWalletConfig(process.env);
	const root = fileURLToPath(new URL("../../..", import.meta.url));
	const version = Bun.spawnSync(["cargo-build-sbf", "--version"], { cwd: root });
	if (version.exitCode !== 0 || !version.stdout.toString().includes("cargo-build-sbf 4.5.0\n")) {
		throw new Error("Install cargo-build-sbf 4.5.0 before building the developer program.");
	}
	const build = Bun.spawn(
		[
			"cargo-build-sbf",
			"--manifest-path",
			"programs/vega/Cargo.toml",
			"--tools-version",
			"v1.57",
			"--arch",
			"v3",
			"--",
			"--locked",
		],
		{ cwd: root, stdout: "inherit", stderr: "inherit" },
	);
	const code = await build.exited;
	if (code !== 0) process.exit(code);
	const binary = new Uint8Array(
		await Bun.file(`${root}/programs/vega/target/deploy/vegakey_passkey_wallet.so`).arrayBuffer(),
	);
	const identity = artifactIdentity(binary);
	if (identity.programAddress !== wallet.programAddress) {
		throw new Error(
			`Built program ${identity.programAddress} differs from deployment pin ${wallet.programAddress}. Review the deployment pin and select a fresh data directory before deploying a changed artifact.`,
		);
	}
	console.log("Verified program artifact.");
}

if (import.meta.main) await main();
