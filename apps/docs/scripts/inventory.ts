import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const docsRoot = fileURLToPath(new URL("../", import.meta.url));
// Keep this aligned with holocron({ pagesDir }) in vite.config.ts.
const pagesDir = join(docsRoot, "content/accounts");
const require = createRequire(import.meta.url);
const holocronRoot = dirname(require.resolve("@holocron.so/vite/package.json"));

export interface MdxNode {
	type: string;
	value?: string;
	lang?: string | null;
	attributes?: { type: string; name?: string; value?: unknown }[];
	children?: MdxNode[];
	position?: { start: { line: number } };
}
export interface Page {
	path: string;
	source: string;
	explicitIds: { id: string; line?: number }[];
}
interface Tab {
	tab: string;
	mcp?: string;
	openapi?: string | string[];
}
interface Provider {
	generate(context: {
		tab: Tab;
		projectRoot: string;
		pagesDir: string;
		publicDir: string;
	}): Promise<{ mdxContent: Record<string, string> }>;
}

// Use the pinned renderer's parser and generators: selective navigation, custom
// endpoint hrefs and MCP slugs must follow the same rules as the production build.
// Dynamic module URLs keep Holocron's internal source outside this tsc project.
async function holocronModule(path: string): Promise<Record<string, unknown>> {
	return import(pathToFileURL(join(holocronRoot, "src", path)).href);
}

async function walk(directory: string): Promise<string[]> {
	const entries = await readdir(directory, { withFileTypes: true });
	const files = await Promise.all(
		entries.map((entry) => {
			const path = join(directory, entry.name);
			return entry.isDirectory() ? walk(path) : Promise.resolve([path]);
		}),
	);
	return files.flat();
}

function explicitIds(node: MdxNode): Page["explicitIds"] {
	const ids: Page["explicitIds"] = [];
	function visit(current: MdxNode) {
		if (current.type === "mdxJsxFlowElement" || current.type === "mdxJsxTextElement") {
			for (const attribute of current.attributes ?? []) {
				if (attribute.type === "mdxJsxAttribute" && attribute.name === "id") {
					if (typeof attribute.value !== "string")
						throw new Error("Docs audit requires explicit MDX ids to be string literals.");
					ids.push({
						id: attribute.value,
						...(current.position ? { line: current.position.start.line } : {}),
					});
				}
			}
		}
		for (const child of current.children ?? []) visit(child);
	}
	visit(node);
	return ids;
}

async function localContract(source: string): Promise<void> {
	// The audit never contacts remote MCP servers or follows remote OpenAPI refs.
	if (source.includes(":") || source.startsWith("//"))
		throw new Error(`Docs audit requires a local contract: ${source}`);
	let raw: string;
	try {
		raw = await readFile(join(pagesDir, source), "utf8");
	} catch {
		raw = await readFile(join(docsRoot, source), "utf8");
	}
	const check = (value: unknown): void => {
		if (!value || typeof value !== "object") return;
		for (const [key, child] of Object.entries(value)) {
			if (key === "$ref" && typeof child === "string" && !child.startsWith("#"))
				throw new Error(`${source}: docs audit requires in-document $ref, got ${child}`);
			check(child);
		}
	};
	check(JSON.parse(raw));
}

export async function parseMdx(raw: string, source: string, slug: string): Promise<MdxNode> {
	const { processMdx } = (await holocronModule("lib/mdx-processor.ts")) as unknown as {
		processMdx(
			raw: string,
			library: string,
			source: string,
			options: { slug: string },
		): Error | { mdast: MdxNode };
	};
	const parsed = processMdx(raw, "fontawesome", source, { slug });
	if (parsed instanceof Error) throw parsed;
	return parsed.mdast;
}

export async function inventory(): Promise<Page[]> {
	const pages = new Map<string, Page>();
	function add(slug: string, source: string, ids: Page["explicitIds"]) {
		const path = slug === "index" ? "/" : `/${slug}`;
		if (pages.has(path)) throw new Error(`Duplicate published route ${path}: ${source}`);
		pages.set(path, { path, source, explicitIds: ids });
	}
	for (const file of (await walk(pagesDir)).filter((path) => path.endsWith(".mdx")).toSorted()) {
		const slug = relative(pagesDir, file).slice(0, -4);
		const source = relative(docsRoot, file);
		const parsed = await parseMdx(await readFile(file, "utf8"), source, slug);
		add(slug, source, explicitIds(parsed));
	}
	const { readConfig } = (await holocronModule("config.ts")) as unknown as {
		readConfig(options: { root: string }): { navigation: { tabs: Tab[] } };
	};
	const config = readConfig({ root: docsRoot });
	for (const tab of config.navigation.tabs) {
		for (const kind of ["mcp", "openapi"] as const) {
			const sources = tab[kind];
			if (!sources) continue;
			for (const source of Array.isArray(sources) ? sources : [sources])
				await localContract(source);
			const module = await holocronModule(`lib/${kind}/provider.ts`);
			const provider = module[`${kind}Provider`] as Provider;
			const generated = await provider.generate({
				tab,
				projectRoot: docsRoot,
				pagesDir,
				publicDir: join(docsRoot, "public"),
			});
			if (Object.keys(generated.mdxContent).length === 0)
				throw new Error(`No generated routes for ${kind} tab ${tab.tab}`);
			for (const slug of Object.keys(generated.mdxContent))
				add(slug, `${kind} tab ${tab.tab} (${String(sources)})`, []);
		}
	}
	if (!pages.size) throw new Error("Docs audit found no published pages.");
	return [...pages.values()];
}
