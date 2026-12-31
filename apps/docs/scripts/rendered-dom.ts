import { createRequire } from "node:module";

// jsdom is an existing repository devDependency. Its parser follows HTML rules
// for raw script text and entities; scripts and resource loading stay disabled.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
	JSDOM: new (
		html: string,
		options: { url: string },
	) => {
		window: { document: Document; close(): void };
	};
};

export interface RenderedPage {
	ids: Set<string>;
	links: { href: string; target: string }[];
}

export function parseRenderedHtml(html: string, url: string): RenderedPage {
	const dom = new JSDOM(html, { url });
	try {
		const document = dom.window.document;
		const ids = new Set<string>();
		// Template content is inert and is not part of document.querySelectorAll.
		// RSC payloads in script text likewise cannot contribute ids or links.
		for (const element of document.querySelectorAll("[id], a[name]")) {
			const id = element.getAttribute("id");
			const name = element.tagName === "A" ? element.getAttribute("name") : null;
			if (id) ids.add(id);
			if (name) ids.add(name);
		}
		const links: RenderedPage["links"] = [];
		for (const element of document.querySelectorAll("a[href], area[href]")) {
			const href = element.getAttribute("href")!;
			links.push({ href, target: new URL(href, document.baseURI).href });
		}
		return { ids, links };
	} finally {
		dom.window.close();
	}
}
