import { describe, expect, it } from "vitest";
import {
	canonicalVegakeyJson,
	decodeBase64Url,
	decodeUtf8,
	deriveVegakeyApprovalChallenge,
	digestVegakeyApprovalRequest,
	encodeBase64Url,
	escapeVegakeyApprovalText,
	parseVegakeyJson,
	utf8,
	webAuthnDerToP1363,
} from "../src/approvals/protocol";

describe("approval protocol v1", () => {
	it("canonicalizes UTF-16 keys and exact UTF-8 bytes with a stable domain-separated vector", async () => {
		expect(canonicalVegakeyJson({ z: [3, "é", "\n"], a: { b: true, a: null } })).toBe(
			'{"a":{"a":null,"b":true},"z":[3,"é","\\n"]}',
		);
		expect(await digestVegakeyApprovalRequest("{}")).toBe(
			"eiEET8SA6MaCqUT4_Dc1y3SslxiGWYyNTIJ563UQOEU",
		);
		const digest = await digestVegakeyApprovalRequest("{}");
		expect(
			await deriveVegakeyApprovalChallenge(digest, encodeBase64Url(new Uint8Array(32))),
		).not.toBe(digest);
		expect(await digestVegakeyApprovalRequest('{"message":"a\\n"}')).not.toBe(
			await digestVegakeyApprovalRequest('{"message":"a"}'),
		);
	});
	it("rejects duplicate keys at every nesting level and Unicode aliases", () => {
		for (const json of [
			'{"x":1,"x":2}',
			'{"a":{"x":1,"\\u0078":2}}',
			'{"x":"\\ud800"}',
			"[1,]",
			'{"x":9007199254740993}',
			'{"x":1.5}',
			'{"x":true}garbage',
		])
			expect(() => parseVegakeyJson(json)).toThrow();
		expect(() => canonicalVegakeyJson({ x: undefined })).toThrow();
		expect(() => canonicalVegakeyJson({ x: NaN })).toThrow();
		const sparse: number[] = [];
		sparse.length = 2;
		expect(() => canonicalVegakeyJson(sparse)).toThrow();
		expect(() =>
			canonicalVegakeyJson({
				get x() {
					throw new Error("must not run");
				},
			}),
		).toThrow("accessors");
	});
	it("round trips unpadded canonical base64url and rejects alternate encodings", () => {
		for (let n = 0; n < 128; n++) {
			const bytes = globalThis.crypto.getRandomValues(new Uint8Array(n));
			expect(decodeBase64Url(encodeBase64Url(bytes))).toEqual(bytes);
		}
		for (const input of ["Zg=", "Zg==", "Zh", "a", "ab+/"])
			expect(() => decodeBase64Url(input)).toThrow();
		expect(decodeUtf8(decodeBase64Url(encodeBase64Url(utf8("é\r\n"))))).toBe("é\r\n");
		expect(() => decodeUtf8(new Uint8Array([0xff]))).toThrow();
	});
	it("rejects nonminimal, negative and trailing DER signatures", () => {
		const valid = new Uint8Array([0x30, 6, 2, 1, 1, 2, 1, 2]);
		expect(webAuthnDerToP1363(valid)).toHaveLength(64);
		for (const bytes of [
			[0x30, 7, 2, 2, 0, 1, 2, 1, 2],
			[0x30, 6, 2, 1, 0x80, 2, 1, 2],
			[0x30, 6, 2, 1, 0, 2, 1, 2],
			[...valid, 0],
		])
			expect(() => webAuthnDerToP1363(new Uint8Array(bytes))).toThrow();
	});
	it("escapes control and bidi characters without normalizing visible content", () => {
		expect(escapeVegakeyApprovalText("a\r\n\u202eb")).toBe("a\\u000d\\u000a\\u202eb");
	});
});
