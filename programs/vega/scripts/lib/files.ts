import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
export async function files(root: string, prefix = ""): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
		const name = join(prefix, entry.name);
		if (entry.isDirectory())
			for (const [key, value] of await files(root, name)) out.set(key, value);
		else out.set(name, await readFile(join(root, name), "utf8"));
	}
	return out;
}
export async function compareTree(expected: string, actual: string) {
	const a = await files(expected),
		b = await files(actual);
	const stale = [...new Set([...a.keys(), ...b.keys()])].filter(
		(path) => a.get(path) !== b.get(path),
	);
	if (stale.length) throw new Error(`Stale generated files in ${actual}:\n${stale.join("\n")}`);
}
export async function checkOrWrite(path: string, text: string, check: boolean) {
	if (check) {
		if ((await readFile(path, "utf8").catch(() => "")) !== text)
			throw new Error(`Stale generated file: ${path}`);
	} else {
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, text);
	}
}
export async function temporary<T>(fn: (dir: string) => Promise<T>): Promise<T> {
	const parent = process.env.VEGAKEY_CODEGEN_TMPDIR ?? tmpdir();
	await mkdir(parent, { recursive: true });
	const dir = await mkdtemp(join(parent, "vegakey-codegen-"));
	try {
		return await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
