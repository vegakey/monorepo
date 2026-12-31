import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWalletIdl } from "./lib/wallet-idl";
import { checkOrWrite } from "./lib/files";
export const idlText = () =>
	execFileSync(
		process.execPath,
		[
			fileURLToPath(new URL("../../../node_modules/oxfmt/bin/oxfmt", import.meta.url)),
			"--stdin-filepath",
			"programs/vega/idl/passkey_wallet.json",
		],
		{ input: JSON.stringify(createWalletIdl(), null, "\t") + "\n", encoding: "utf8" },
	);
export async function generateIdl(check = false) {
	await checkOrWrite(
		fileURLToPath(new URL("../idl/passkey_wallet.json", import.meta.url)),
		idlText(),
		check,
	);
}
if (import.meta.main) await generateIdl(process.argv.includes("--check"));
