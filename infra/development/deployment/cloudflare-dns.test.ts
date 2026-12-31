import { describe, expect, test } from "bun:test";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { Credentials } from "@alchemy.run/cloudflare/Credentials";
import {
	RecordList,
	RecordListProvider,
	type RecordListAttributes,
	type RecordListProps,
} from "@alchemy.run/cloudflare/DNS/RecordList";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const zone = "a".repeat(32);
const records: RecordListProps["records"] = [
	{ name: "vegakey.org", type: "CNAME", value: "account.up.railway.app", ttl: 300 },
	{ name: "v4.vegakey.org", type: "A", value: "192.0.2.1", ttl: 300 },
	{ name: "v6.vegakey.org", type: "AAAA", value: "2001:db8::1", ttl: 300 },
	{ name: "_verify.vegakey.org", type: "TXT", value: "verification-token", ttl: 300 },
];

type LiveRecord = {
	id: string;
	name: string;
	type: string;
	content: string;
	ttl: number;
	proxied?: boolean;
};

// Exercise the real provider and distilled serializer against an in-memory API.
// This HttpClient handles every request and has no network implementation.
function fixture(providerLayer = RecordListProvider()) {
	const live: LiveRecord[] = [];
	const writes: { method: string; body: Omit<LiveRecord, "id"> }[] = [];
	const client = HttpClient.make((request, url) =>
		Effect.sync(() => {
			expect(url.hostname).toBe("cloudflare.invalid");
			expect(url.pathname).toStartWith(`/client/v4/zones/${zone}/dns_records`);
			let result: LiveRecord | LiveRecord[];
			if (request.method === "GET") {
				result = live.filter(
					(record) =>
						record.name === url.searchParams.get("name.exact") &&
						record.type === url.searchParams.get("type"),
				);
			} else {
				if (request.body._tag !== "Uint8Array") throw new Error("Expected JSON request body");
				const body = JSON.parse(new TextDecoder().decode(request.body.body)) as Omit<
					LiveRecord,
					"id"
				>;
				writes.push({ method: request.method, body });
				if (request.method === "POST") {
					result = { ...body, id: String(live.length + 1) };
					live.push(result);
				} else if (request.method === "PUT") {
					const existing = live.find((record) => record.id === url.pathname.split("/").at(-1));
					if (!existing) throw new Error("Updated an unknown record");
					Object.assign(existing, body);
					result = existing;
				} else {
					throw new Error(`Unexpected write: ${request.method}`);
				}
			}
			return HttpClientResponse.fromWeb(
				request,
				Response.json({
					success: true,
					errors: [],
					messages: [],
					result,
					result_info: {
						page: 1,
						per_page: 100,
						count: live.length,
						total_count: live.length,
						total_pages: 1,
					},
				}),
			);
		}),
	);
	const reconcile = (news: RecordListProps, output?: RecordListAttributes) =>
		Effect.runPromise(
			Effect.gen(function* () {
				const provider = yield* RecordList.Provider;
				return yield* provider.reconcile({
					id: "installerDNS",
					fqn: "dev/installerDNS",
					instanceId: "test",
					news,
					olds: undefined,
					output,
					bindings: [],
					session: { note: () => Effect.void } as never,
				});
			}).pipe(
				Effect.provide(providerLayer),
				Effect.provideService(
					CloudflareEnvironment,
					Effect.succeed({
						type: "apiToken",
						apiToken: Redacted.make("test-only"),
						accountId: "test-account",
						source: { type: "env" },
					}),
				),
				Effect.provideService(
					Credentials,
					Effect.succeed({
						type: "apiToken",
						apiToken: Redacted.make("test-only"),
						apiBaseUrl: "https://cloudflare.invalid/client/v4",
					}),
				),
				Effect.provideService(HttpClient.HttpClient, client),
			),
		);
	return { live, writes, reconcile };
}

// Bun resolves the public export to src; also check the default JS export used
// by other runtimes so the committed dependency patch cannot leave it behind.
const compiled = (await import(
	new URL(
		"../../lib/DNS/RecordList.js",
		import.meta.resolve("@alchemy.run/cloudflare/DNS/RecordList"),
	).href
)) as typeof import("@alchemy.run/cloudflare/DNS/RecordList");

for (const [runtime, layer] of [
	["source", RecordListProvider],
	["compiled", compiled.RecordListProvider],
] as const) {
	describe(`Cloudflare DNS RecordList proxy option (${runtime})`, () => {
		test("defaults to DNS-only and clears existing proxy drift", async () => {
			const f = fixture(layer());
			const output = await f.reconcile({ zone, records });
			expect(f.writes).toHaveLength(4);
			for (const { body } of f.writes) {
				expect(body.ttl).toBe(300);
				if (body.type === "TXT") expect(body).not.toHaveProperty("proxied");
				else expect(body.proxied).toBe(false);
			}
			f.live[0]!.proxied = true;
			f.writes.length = 0;
			await f.reconcile({ zone, records }, output);
			expect(f.writes).toHaveLength(1);
			expect(f.writes[0]!.body.proxied).toBe(false);
		});

		test("opt-in creates proxied addresses and CNAME, leaves TXT alone, and is idempotent", async () => {
			const f = fixture(layer());
			const news = { zone, records, proxied: true };
			const output = await f.reconcile(news);
			expect(f.writes).toHaveLength(4);
			for (const { body } of f.writes) {
				if (body.type === "TXT") {
					expect(body).not.toHaveProperty("proxied");
					expect(body.ttl).toBe(300);
				} else {
					expect(body.proxied).toBe(true);
					expect(body.ttl).toBe(1);
				}
			}
			f.writes.length = 0;
			await f.reconcile(news, output);
			expect(f.writes).toEqual([]);
		});

		test("updates old state in place, handles a changed CNAME target, and can disable proxying", async () => {
			const f = fixture(layer());
			const initial = await f.reconcile({ zone, records });
			const oldState = {
				records: initial.records.map(({ proxied: _proxied, ...record }) => record),
			};
			f.live[0]!.content = "previous.up.railway.app";
			f.live[3]!.ttl = 60;
			f.writes.length = 0;
			const output = await f.reconcile({ zone, records, proxied: true }, oldState);
			expect(f.writes).toHaveLength(4);
			expect(f.writes.every(({ method }) => method === "PUT")).toBe(true);
			for (const { body } of f.writes) {
				if (body.type === "TXT") expect(body).not.toHaveProperty("proxied");
				else expect(body.proxied).toBe(true);
			}
			expect(f.live[0]!.content).toBe("account.up.railway.app");
			f.writes.length = 0;
			await f.reconcile({ zone, records, proxied: true }, output);
			expect(f.writes).toEqual([]);
			await f.reconcile({ zone, records, proxied: false }, output);
			expect(f.writes).toHaveLength(3);
			expect(f.writes.every(({ body }) => body.proxied === false && body.ttl === 300)).toBe(true);
		});
	});
}
