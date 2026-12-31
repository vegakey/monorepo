import { describe, expect, test } from "bun:test";
import type * as Provider from "alchemy/Provider";
import type { ResourceLike } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { deploymentOnlyRailwayCollection } from "./railway-providers";

function fixture() {
	const calls: string[] = [];
	const provider: Provider.ProviderService = {
		list: () =>
			Effect.sync(() => {
				calls.push("list");
				return [];
			}),
		delete: () =>
			Effect.sync(() => {
				calls.push("delete");
			}),
		reconcile: () => Effect.succeed({}),
		read: () => Effect.succeed({}),
		lookup: () => Effect.succeed({}),
	};
	const providers = Object.fromEntries(
		["Project", "Service", "Postgres", "Volume", "CustomDomain"].map((type) => [
			`Railway.${type}`,
			provider,
		]),
	);
	providers["Alchemy.Random"] = provider;
	const collection: Provider.ProviderCollectionService = {
		kind: "ProviderCollection",
		providers,
		get: <R extends ResourceLike>(type: string) =>
			providers[type] as Provider.ProviderService<R> | undefined,
	};
	return { calls, provider, collection, scoped: deploymentOnlyRailwayCollection(collection) };
}

describe("project token deployment boundary", () => {
	test("global discovery fails before invoking any Railway provider", async () => {
		const { calls, scoped } = fixture();
		for (const [type, provider] of Object.entries(scoped.providers)) {
			if (!type.startsWith("Railway.")) continue;
			await expect(Effect.runPromise(provider.list())).rejects.toThrow(
				"Global discovery is disabled",
			);
			expect(scoped.get(type)).toBe(provider);
		}
		expect(calls).toEqual([]);
	});

	test("teardown fails before invoking ID-only or other Railway deletion", async () => {
		const { calls, scoped } = fixture();
		for (const [type, provider] of Object.entries(scoped.providers)) {
			if (!type.startsWith("Railway.")) continue;
			await expect(
				Effect.runPromise(
					provider.delete({
						id: "test",
						fqn: "test",
						instanceId: "test",
						olds: undefined,
						output: {},
						bindings: [],
						// Rejection must happen before a deletion can use the engine's session.
						session: undefined as never,
					}),
				),
			).rejects.toThrow("Deletion is disabled");
		}
		expect(calls).toEqual([]);
	});

	test("preserves deployment methods, original providers and local Random cleanup", () => {
		const { provider, collection, scoped } = fixture();
		const postgres = scoped.get("Railway.Postgres")!;
		expect(postgres.lookup).toBe(provider.lookup);
		expect(postgres.read).toBe(provider.read);
		expect(postgres.reconcile).toBe(provider.reconcile);
		expect(collection.get("Railway.Postgres")).toBe(provider);
		expect(scoped.get("Alchemy.Random")).toBe(provider);
		expect(scoped.get("Missing")).toBeUndefined();
	});
});
