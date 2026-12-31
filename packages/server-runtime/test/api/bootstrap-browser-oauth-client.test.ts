import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn(), createPool: vi.fn() }));
vi.mock("../../src/api/auth", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/api/auth")>()),
	createAuthPool: mocks.createPool,
}));

import { bootstrapBrowserClient } from "../../scripts/bootstrap-browser-oauth-client";

const playground = "https://playground.example.org";
const account = "https://account.example.org";

beforeEach(() => {
	vi.resetAllMocks();
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("DATABASE_URL", "postgres://localhost/bootstrap-test");
	vi.stubEnv("DATABASE_SSL", "disable");
	vi.stubEnv("VEGAKEY_PLAYGROUND_ORIGIN", playground);
	vi.stubEnv("VEGAKEY_ACCOUNT_ORIGIN", account);
	mocks.createPool.mockReturnValue({ query: mocks.query, end: mocks.end });
	mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
	mocks.end.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("browser OAuth deployment bootstrap", () => {
	it.each([
		["VEGAKEY_PLAYGROUND_ORIGIN", undefined],
		["VEGAKEY_ACCOUNT_ORIGIN", undefined],
		["VEGAKEY_ACCOUNT_ORIGIN", " "],
		["VEGAKEY_ACCOUNT_ORIGIN", "http://account.example.org"],
		["VEGAKEY_ACCOUNT_ORIGIN", "http://127.0.0.1:4191"],
		["VEGAKEY_PLAYGROUND_ORIGIN", "https://localhost:5173"],
		["VEGAKEY_ACCOUNT_ORIGIN", "https://[::1]:4191"],
		["VEGAKEY_ACCOUNT_ORIGIN", "https://account.example.org/path"],
		["VEGAKEY_PLAYGROUND_ORIGIN", "https://playground.example.org?query=1"],
		["VEGAKEY_ACCOUNT_ORIGIN", "https://user:password@account.example.org"],
	])("rejects invalid production %s before opening the database", async (name, value) => {
		vi.stubEnv(name!, value);
		await expect(bootstrapBrowserClient()).rejects.toThrow();
		expect(mocks.createPool).not.toHaveBeenCalled();
	});

	it("registers the configured HTTPS client and callback", async () => {
		await bootstrapBrowserClient();
		expect(mocks.query).toHaveBeenCalledTimes(3);
		const parameters = mocks.query.mock.calls[2]?.[1] as unknown[];
		expect(parameters[1]).toBe("vegakey_browser_account");
		expect(parameters[7]).toBe(`${playground}/`);
		expect(JSON.parse(String(parameters[9]))).toEqual([`${account}/oauth/callback`]);
		expect(mocks.end).toHaveBeenCalledOnce();
	});

	it("retains loopback defaults for local development", async () => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("VEGAKEY_PLAYGROUND_ORIGIN", undefined);
		vi.stubEnv("VEGAKEY_ACCOUNT_ORIGIN", undefined);
		await bootstrapBrowserClient();
		const parameters = mocks.query.mock.calls[2]?.[1] as unknown[];
		expect(parameters[7]).toBe("http://127.0.0.1:5173/");
		expect(JSON.parse(String(parameters[9]))).toEqual(["http://127.0.0.1:4191/oauth/callback"]);
	});

	it("accepts configured Portless origins for local development", async () => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("VEGAKEY_PLAYGROUND_ORIGIN", "https://playground.vegakey.localhost");
		vi.stubEnv("VEGAKEY_ACCOUNT_ORIGIN", "https://account.vegakey.localhost");
		await bootstrapBrowserClient();
		const parameters = mocks.query.mock.calls[2]?.[1] as unknown[];
		expect(parameters[7]).toBe("https://playground.vegakey.localhost/");
		expect(JSON.parse(String(parameters[9]))).toEqual([
			"https://account.vegakey.localhost/oauth/callback",
		]);
	});

	it("leaves an existing matching registration unchanged", async () => {
		mocks.query.mockResolvedValueOnce({
			rows: [
				{
					client_id: "vegakey_browser_account",
					uri: `${playground}/`,
					redirect_uris: [`${account}/oauth/callback`],
				},
			],
		});
		await bootstrapBrowserClient();
		expect(mocks.query).toHaveBeenCalledOnce();
		expect(mocks.end).toHaveBeenCalledOnce();
	});

	it.each([
		{ uri: "http://127.0.0.1:5173/", redirect_uris: [`${account}/oauth/callback`] },
		{ uri: `${playground}/`, redirect_uris: ["http://127.0.0.1:4191/oauth/callback"] },
		{
			uri: `${playground}/`,
			redirect_uris: [`${account}/oauth/callback`, "https://other.example/callback"],
		},
		{ uri: `${playground}/`, redirect_uris: null },
	])("rejects a stale registration without rewriting it", async (existing) => {
		mocks.query.mockResolvedValueOnce({
			rows: [{ client_id: "vegakey_browser_account", ...existing }],
		});
		await expect(bootstrapBrowserClient()).rejects.toThrow(/Review and update/);
		expect(mocks.query).toHaveBeenCalledOnce();
		expect(mocks.end).toHaveBeenCalledOnce();
	});

	it("retains the conflicting-name guard and closes the database on failure", async () => {
		mocks.query
			.mockResolvedValueOnce({ rows: [] })
			.mockResolvedValueOnce({ rowCount: 1, rows: [{ client_id: "other-client" }] });
		await expect(bootstrapBrowserClient()).rejects.toThrow(/required fixed client/);
		expect(mocks.query).toHaveBeenCalledTimes(2);
		expect(mocks.end).toHaveBeenCalledOnce();
	});
});
