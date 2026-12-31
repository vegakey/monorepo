import type { Environment } from "./config";

export interface RailwayTarget {
	projectId: string;
	environmentId: string;
	workspaceId: string;
}

export async function resolveRailwayTarget(env: Environment, request: typeof fetch = fetch) {
	const token = env.RAILWAY_API_TOKEN?.trim();
	if (!token) throw new Error("Set RAILWAY_API_TOKEN to the Vegakey development project token.");
	async function query<T>(query: string, variables = {}): Promise<T> {
		const response = await request("https://backboard.railway.com/graphql/v2", {
			method: "POST",
			headers: { "Project-Access-Token": token!, "Content-Type": "application/json" },
			body: JSON.stringify({ query, variables }),
			signal: AbortSignal.timeout(20_000),
		});
		const body = (await response.json()) as { data?: T; errors?: unknown[] };
		if (!response.ok || body.errors?.length || !body.data)
			throw new Error(
				"Railway project-token verification failed. Check its project and environment access.",
			);
		return body.data;
	}
	const { projectToken } = await query<{
		projectToken: { projectId: string; environmentId: string };
	}>("query { projectToken { projectId environmentId } }");
	if (!projectToken?.projectId || !projectToken.environmentId)
		throw new Error("Railway did not return a project-token scope.");
	const { project } = await query<{
		project: {
			name: string;
			workspaceId: string;
			environments: { edges: { node: { id: string; name: string } }[] };
		};
	}>(
		"query($id: String!) { project(id: $id) { name workspaceId environments { edges { node { id name } } } } }",
		{ id: projectToken.projectId },
	);
	const environment = project?.environments.edges.find(
		({ node }) => node.id === projectToken.environmentId,
	)?.node;
	if (project?.name !== "vegakey" || environment?.name !== "development" || !project.workspaceId)
		throw new Error(
			"This stack only deploys to the existing vegakey project's development environment.",
		);
	if (env.RAILWAY_WORKSPACE_ID?.trim() && env.RAILWAY_WORKSPACE_ID.trim() !== project.workspaceId)
		throw new Error("The project token does not belong to RAILWAY_WORKSPACE_ID.");
	return { ...projectToken, workspaceId: project.workspaceId } satisfies RailwayTarget;
}

export function railwayTargetFromEnvironment(env: Environment): RailwayTarget {
	const projectId = env.VEGAKEY_DEPLOY_RAILWAY_PROJECT_ID;
	const environmentId = env.VEGAKEY_DEPLOY_RAILWAY_ENVIRONMENT_ID;
	const workspaceId = env.VEGAKEY_DEPLOY_RAILWAY_WORKSPACE_ID;
	if (!projectId || !environmentId || !workspaceId)
		throw new Error(
			"Use deploy:dev:plan or deploy:dev to verify the Railway project-token scope first.",
		);
	return { projectId, environmentId, workspaceId };
}
