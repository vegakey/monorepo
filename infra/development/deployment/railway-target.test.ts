import { describe, expect, test } from "bun:test";
import { resolveRailwayTarget } from "./railway-target";

describe("Railway project-token targeting", () => {
	function api(projectName = "vegakey", environmentName = "development") {
		const requests: Request[] = [];
		const request = (async (url, init) => {
			const req = new Request(url, init);
			requests.push(req);
			if (
				req.headers.get("Project-Access-Token") !== "test-token" ||
				req.headers.has("Authorization")
			)
				return Response.json({ errors: [{ message: "Wrong token authentication" }] });
			const { query } = await req.json();
			return Response.json({
				data: query.includes("projectToken")
					? { projectToken: { projectId: "project-id", environmentId: "environment-id" } }
					: {
							project: {
								name: projectName,
								workspaceId: "workspace-id",
								environments: {
									edges: [{ node: { id: "environment-id", name: environmentName } }],
								},
							},
						},
			});
		}) as typeof fetch;
		return { request, requests };
	}
	test("authenticates with the scoped header and resolves the environment from the token", async () => {
		const { request, requests } = api();
		expect(await resolveRailwayTarget({ RAILWAY_API_TOKEN: "test-token" }, request)).toEqual({
			projectId: "project-id",
			environmentId: "environment-id",
			workspaceId: "workspace-id",
		});
		expect(requests).toHaveLength(2);
	});
	test("refuses a valid token for another project or production", async () => {
		for (const [project, environment] of [
			["other", "development"],
			["vegakey", "production"],
		]) {
			await expect(
				resolveRailwayTarget(
					{ RAILWAY_API_TOKEN: "test-token" },
					api(project, environment).request,
				),
			).rejects.toThrow("only deploys");
		}
	});
	test("refuses an unexpected workspace and a rejected token", async () => {
		await expect(
			resolveRailwayTarget(
				{ RAILWAY_API_TOKEN: "test-token", RAILWAY_WORKSPACE_ID: "other" },
				api().request,
			),
		).rejects.toThrow("RAILWAY_WORKSPACE_ID");
		await expect(
			resolveRailwayTarget({ RAILWAY_API_TOKEN: "wrong" }, api().request),
		).rejects.toThrow("verification failed");
	});
});
