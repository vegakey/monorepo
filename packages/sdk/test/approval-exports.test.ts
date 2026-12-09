import { describe, expect, it } from "vitest";
import * as approvals from "../src/approvals";
import * as server from "../src/server";

const publicProtocolExports = [
	"VegakeyApprovalError",
	"VEGAKEY_APPROVAL_LIMITS",
	"canonicalVegakeyJson",
	"parseVegakeyJson",
	"encodeBase64Url",
	"decodeBase64Url",
	"decodeUtf8",
	"randomVegakeyId",
	"digestVegakeyApprovalRequest",
	"deriveVegakeyApprovalChallenge",
	"validateP256PublicKey",
	"publicVegakeyP256Key",
	"validateVegakeyAction",
	"validateVegakeyPolicy",
	"validateVegakeyRequest",
	"validateWebAuthnAssertion",
	"webAuthnDerToP1363",
	"escapeVegakeyApprovalText",
] as const;

describe("public approval entrypoints", () => {
	it("exports the portable protocol API explicitly", () => {
		expect(Object.keys(approvals).sort()).toEqual([...publicProtocolExports].sort());
		for (const name of publicProtocolExports) expect(server[name]).toBe(approvals[name]);
	});

	it.each([
		"approvalAssert",
		"assertUnicode",
		"object",
		"exactKeys",
		"textField",
		"timestamp",
		"utf8",
		"sha256",
		"concatBytes",
	])("keeps the internal %s helper out of both entrypoints", (name) => {
		expect(approvals).not.toHaveProperty(name);
		expect(server).not.toHaveProperty(name);
	});

	it("keeps trusted service APIs on the server entrypoint", () => {
		for (const name of [
			"createVegakeyApprovalService",
			"createVegakeyApprovalServer",
			"createVegakeyApprovalMemoryStoreForTesting",
			"verifyVegakeyApprovalReceipt",
			"canonicalVegakeyAgentAuthorization",
			"VegakeyApprovalTransportError",
		]) {
			expect(server).toHaveProperty(name);
			expect(approvals).not.toHaveProperty(name);
		}
	});
});
