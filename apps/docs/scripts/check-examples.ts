import { readFile, readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import ts from "typescript";
import { docsRoot, inventory, parseMdx, type MdxNode } from "./inventory";

/** Extract a whole maintained file, or named top-level declarations in order. */
export function excerpt(source: string, selector?: string): string {
	if (!selector) return source.trim();
	const file = ts.createSourceFile("example.ts", source, ts.ScriptTarget.Latest, true);
	return selector
		.split(",")
		.map((name) => {
			const declaration = file.statements.find(
				(statement) =>
					"name" in statement &&
					statement.name &&
					ts.isIdentifier(statement.name as ts.Node) &&
					(statement.name as ts.Identifier).text === name,
			);
			if (!declaration) throw new Error(`No top-level declaration named ${name}`);
			return declaration.getText(file);
		})
		.join("\n\n");
}

export async function checkExamples() {
	const exampleRoot = join(docsRoot, "examples");
	const maintained = (await readdir(exampleRoot)).filter((name) => name.endsWith(".ts"));
	const referenced = new Set<string>();
	let checked = 0;
	for (const page of (await inventory()).filter((entry) => entry.source.endsWith(".mdx"))) {
		const raw = await readFile(join(docsRoot, page.source), "utf8");
		const tree = await parseMdx(raw, page.source, page.path.slice(1) || "index");
		async function visit(node: MdxNode): Promise<void> {
			const children = node.children ?? [];
			for (let index = 0; index < children.length; index++) {
				const child = children[index]!;
				// The marker is a single MDX comment, not visible product content.
				const marker =
					child.type === "mdxFlowExpression" || child.type === "mdxTextExpression"
						? /^\s*\/\*\s*docs-example:\s*(\S+)\s*\*\/\s*$/.exec(child.value ?? "")
						: null;
				if (marker) {
					const reference = marker[1]!;
					const [path, selector] = reference.split("#");
					const file = resolve(docsRoot, path!);
					if (!file.startsWith(exampleRoot + sep))
						throw new Error(`${page.source}: invalid example path ${reference}`);
					const code = children[index + 1];
					if (code?.type !== "code" || !["ts", "tsx", "typescript"].includes(code.lang ?? ""))
						throw new Error(
							`${page.source}:${child.position?.start.line}: ${reference} must immediately precede a TypeScript fence`,
						);
					const expected = excerpt(await readFile(file, "utf8"), selector);
					if (code.value?.trim() !== expected)
						throw new Error(
							`${page.source}:${code.position?.start.line}: published fence differs from ${reference}`,
						);
					referenced.add(file);
					checked++;
				}
				await visit(child);
			}
		}
		await visit(tree);
	}
	for (const name of maintained)
		if (!referenced.has(join(exampleRoot, name)))
			throw new Error(
				`examples/${name}: no published docs-example excerpt; add a hidden MDX marker and matching fence`,
			);
	console.log(
		`Published examples validated: ${checked} excerpts from ${maintained.length} typechecked source files.`,
	);
}

if (import.meta.main)
	await checkExamples().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	});
