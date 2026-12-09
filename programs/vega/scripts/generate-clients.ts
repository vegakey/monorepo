import { createFromJson } from "codama";
import { renderVisitor as js } from "@codama/renderers-js";
import { renderVisitor as rust } from "@codama/renderers-rust";
import { readFile, mkdir, cp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { adaptClients } from "./lib/adapt-clients";
import { compareTree, temporary } from "./lib/files";
const base = fileURLToPath(new URL("../", import.meta.url));
export async function generateClients(check = false) {
	// Always consume the committed IDL. AST changes reach clients through generate-idl.
	const codama = createFromJson(await readFile(join(base, "idl/passkey_wallet.json"), "utf8"));
	async function render(output: string) {
		await mkdir(join(output, "clients/rust"), { recursive: true });
		await codama.accept(
			js(join(output, "clients/typescript"), {
				syncPackageJson: false,
				formatCode: true,
				internalNodes: (codama.getRoot().program.definedTypes ?? [])
					.filter((t) => t.name.endsWith("EventRecord"))
					.map((t) => t.name),
			}),
		);
		await temporary(async (rustStage) => {
			codama.accept(
				rust(rustStage, { syncCargoToml: false, anchorTraits: false, formatCode: false }),
			);
			const target = join(output, "clients/rust/src/generated");
			await rm(target, { recursive: true, force: true });
			await mkdir(join(output, "clients/rust/src"), { recursive: true });
			await cp(join(rustStage, "src/generated"), target, { recursive: true });
		});
		await adaptClients(output, codama.getRoot());
		execFileSync(
			process.execPath,
			[
				join(base, "../../node_modules/oxfmt/bin/oxfmt"),
				"--write",
				join(output, "clients/typescript/src/generated"),
			],
			{ stdio: "pipe" },
		);
		execFileSync(
			"rustfmt",
			["--edition", "2021", join(output, "clients/rust/src/generated/mod.rs")],
			{ stdio: "pipe" },
		);
	}
	if (check)
		await temporary(async (output) => {
			await render(output);
			await compareTree(
				join(output, "clients/typescript/src/generated"),
				join(base, "clients/typescript/src/generated"),
			);
			await compareTree(
				join(output, "clients/rust/src/generated"),
				join(base, "clients/rust/src/generated"),
			);
		});
	else await render(base);
}
if (import.meta.main) await generateClients(process.argv.includes("--check"));
