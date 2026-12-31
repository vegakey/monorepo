import * as Railway from "@alchemy.run/railway";
import { GraphQLLive } from "@distilled.cloud/railway";
import * as Command from "alchemy/Command";
import * as Provider from "alchemy/Provider";
import { Random, RandomProvider } from "alchemy/Random";
import type { ResourceLike } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

export interface RailwayProjectProviderOptions {
	token: string | Redacted.Redacted<string>;
	workspaceId: string;
}

/** This stack supports scoped planning and deployment without global discovery or deletion. */
export function projectTokenProviders({ token, workspaceId }: RailwayProjectProviderOptions) {
	const config = {
		token: typeof token === "string" ? Redacted.make(token) : token,
		tokenKind: "project" as const,
		apiBaseUrl: Railway.DEFAULT_API_BASE_URL,
	};
	if (!Redacted.value(config.token).trim()) throw new Error("Railway project token is required.");
	if (!workspaceId.trim()) throw new Error("Railway workspace ID is required.");

	return Layer.effect(
		Railway.Providers,
		Provider.collection([
			Railway.Project,
			Railway.Service,
			Railway.Postgres,
			Railway.Volume,
			Railway.CustomDomain,
			Random,
		]).pipe(Effect.map(deploymentOnlyRailwayCollection)),
	).pipe(
		Layer.provide(
			Layer.mergeAll(
				Railway.ProjectProvider(),
				Railway.ServiceProvider(),
				Railway.PostgresProvider(),
				Railway.VolumeProvider(),
				Railway.CustomDomainProvider(),
				RandomProvider(),
			),
		),
		Layer.provideMerge(Layer.mergeAll(Railway.MountVolumeLive, Railway.ConnectPostgresHttp)),
		// Uploads read RailwayEnvironment while GraphQL reads Credentials.
		// Supply both directly so neither path resolves account credentials or a workspace.
		Layer.provideMerge(
			Layer.succeed(Railway.RailwayEnvironment, Effect.succeed({ ...config, workspaceId })),
		),
		Layer.provideMerge(GraphQLLive),
		Layer.provideMerge(Railway.CredentialsFromToken(config)),
		Layer.provideMerge(FetchHttpClient.layer),
		Layer.provideMerge(Command.providers()),
		Layer.orDie,
	);
}

/** @internal Keep global inventory and teardown outside the scoped deployment contract. */
export function deploymentOnlyRailwayCollection(
	collection: Provider.ProviderCollectionService,
): Provider.ProviderCollectionService {
	const providers = Object.fromEntries(
		Object.entries(collection.providers).map(([type, provider]) => [
			type,
			type.startsWith("Railway.")
				? {
						...provider,
						list: () =>
							Effect.die(
								new Error(`Global discovery is disabled for ${type} with a project token.`),
							),
						// Postgres teardown deletes the whole service and volumes are deleted by ID.
						// Block all Railway teardown until an environment-safe lifecycle is reviewed.
						delete: () =>
							Effect.die(new Error(`Deletion is disabled for ${type} in this development stack.`)),
					}
				: provider,
		]),
	);
	return {
		...collection,
		providers,
		get: <R extends ResourceLike>(service: string) =>
			providers[service] as Provider.ProviderService<R> | undefined,
	};
}
