/** Link built workspace artifacts without changing the root dependency lifecycle. */
import { access, lstat, mkdir, readlink, symlink } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
for (const name of ["sdk", "react", "design-system"]) {
	const source = resolve(root, "packages", name);
	await access(resolve(source, name === "design-system" ? "styles.css" : "dist/index.js"));
	const destination = resolve(here, "node_modules/@vegakey", name);
	await mkdir(dirname(destination), { recursive: true });
	const existing = await lstat(destination).catch(() => null);
	if (existing) {
		if (
			!existing.isSymbolicLink() ||
			resolve(dirname(destination), await readlink(destination)) !== source
		)
			throw new Error(
				`Existing ${destination} has another owner. Use its package installation or remove it explicitly.`,
			);
	} else await symlink(relative(dirname(destination), source), destination, "dir");
}
