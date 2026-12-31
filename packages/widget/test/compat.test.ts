import { describe, expect, it } from "vitest";
import * as root from "../src";
import * as react from "../src/react";

describe("@vegakey/widget React entrypoint", () => {
	it("exports the active account renderer from the package root", () => {
		expect(root.VegakeyAccountSurface).toBe(react.VegakeyAccountSurface);
		expect(root.VegakeyAccountButton).toBe(react.VegakeyAccountButton);
		expect(root).not.toHaveProperty("VegakeyWidget");
		expect(root).not.toHaveProperty("VegakeyCheckoutSurface");
	});
});
