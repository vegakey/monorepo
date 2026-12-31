import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import "./preflight";
import { stageDevelopmentContext } from "../deployment/stage-context";
import { resolveRailwayTarget } from "../deployment/railway-target";

const action = process.argv[2];
if (action !== "plan" && action !== "deploy") throw new Error("Choose plan or deploy.");
const target = await resolveRailwayTarget(process.env);
console.log("Railway development target verified.");
const root = fileURLToPath(new URL("../../..", import.meta.url));
// Alchemy resolves its entrypoint and local state from the package root.
const cwd = fileURLToPath(new URL("..", import.meta.url));
const build = Bun.spawn(["just", "development-infra-build-program"], {
	cwd,
	stdout: "inherit",
	stderr: "inherit",
});
if ((await build.exited) !== 0) process.exit(1);
const context = await mkdtemp(
	join(process.env.VEGAKEY_DEPLOY_SCRATCH || tmpdir(), "vegakey-deploy-"),
);
try {
	await stageDevelopmentContext(
		root,
		context,
		process.env.VEGA_CLI_ARTIFACT_DIR?.trim() || undefined,
	);
	const command = Bun.spawn(
		[
			"alchemy",
			action,
			"--config",
			"alchemy.run.ts",
			"--stage",
			"dev",
			"--no-input",
			...(action === "deploy" ? ["--yes"] : []),
			...(process.env.VEGAKEY_DEPLOY_ADOPT_CREATED === "true" ? ["--adopt"] : []),
			"--env-file",
			"/dev/null",
		],
		{
			cwd,
			env: {
				...process.env,
				CI: "true",
				VEGAKEY_DEPLOY_CONTEXT: context,
				VEGAKEY_DEPLOY_RAILWAY_PROJECT_ID: target.projectId,
				VEGAKEY_DEPLOY_RAILWAY_ENVIRONMENT_ID: target.environmentId,
				VEGAKEY_DEPLOY_RAILWAY_WORKSPACE_ID: target.workspaceId,
			},
			stdout: "inherit",
			stderr: "inherit",
		},
	);
	const forward = () => command.kill("SIGTERM");
	process.once("SIGINT", forward);
	process.once("SIGTERM", forward);
	const code = await command.exited;
	process.removeListener("SIGINT", forward);
	process.removeListener("SIGTERM", forward);
	process.exitCode = code;
} finally {
	await rm(context, { recursive: true, force: true });
}
