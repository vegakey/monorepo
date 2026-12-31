import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

import { describe, expect, it } from "vitest";

const widgetSource = join(process.cwd(), "packages/widget/src");
const dynamicAccountVariables = new Set([
	"account-background",
	"account-control-corner-shape",
	"account-content-top-inset",
	"account-inner-radius",
	"account-radius",
]);

describe("widget StyleX variables", () => {
	it("imports typed variables instead of referencing compatibility CSS properties", () => {
		const offenders = stylexFiles(widgetSource).filter((file) => {
			const source = readFileSync(file, "utf8");
			const variables = source.matchAll(/var\(--vegakey-([a-z0-9-]+)/g);
			return [...variables].some(
				([, variable]) => variable === undefined || !dynamicAccountVariables.has(variable),
			);
		});

		expect(offenders).toEqual([]);
	});
});

function stylexFiles(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) return stylexFiles(path);
		return entry.name.endsWith(".stylex.ts") && extname(path) === ".ts" ? [path] : [];
	});
}
