import { expect, it } from "vitest";
import { accountPages, accountSurfaceMode, isAccountExperience } from "./account-pages";

it("exposes one authentication experience alongside the direct page previews", () => {
	for (const mode of ["sign-in"] as const) {
		expect(accountPages).toContain(mode);
		expect(isAccountExperience(mode)).toBe(true);
		expect(accountSurfaceMode(mode)).toBe("sign-in");
	}
	expect(accountPages).not.toContain("sign-up");
	expect(isAccountExperience("sign-in-review")).toBe(false);
	expect(accountSurfaceMode("sign-in-review")).toBe("sign-in");
	expect(accountSurfaceMode("receive")).toBe("account");
});
