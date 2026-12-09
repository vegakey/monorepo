import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

interface Listener {
	readonly command: string;
	readonly pid: number;
	readonly ports: readonly number[];
	readonly processTree: readonly number[];
}

export function killDevelopmentPorts({
	dryRun = false,
	execute = run,
	kill = (pid: number) => {
		process.kill(pid, "SIGKILL");
	},
	log = (message: string) => console.log(message),
	which = (name: string) => Bun.which(name),
}: {
	dryRun?: boolean;
	execute?: (command: readonly string[], required?: boolean) => string;
	kill?: (pid: number) => void;
	log?: (message: string) => void;
	which?: (name: string) => string | null;
} = {}): void {
	const lsof = which("lsof");
	const ps = which("ps");
	const docker = which("docker");

	if (!lsof || !ps) {
		throw new Error("The killall command requires `lsof` and `ps` to find local service trees.");
	}

	const repositoryRoot = realpathSync(resolve(import.meta.dir, ".."));
	const protectedPids = processAncestors(process.pid);
	const listenerPids = new Set(
		execute([lsof, "-nP", "-iTCP", "-sTCP:LISTEN", "-t"])
			.split(/\s+/)
			.map(Number)
			.filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid),
	);

	const containers: { id: string; name: string; ports: string }[] = [];
	if (docker) {
		for (const line of execute([docker, "ps", "--format", "{{json .}}"])
			.split("\n")
			.filter(Boolean)) {
			const container = JSON.parse(line) as { ID: string; Names: string; Ports: string };
			const publishedPorts = Array.from(container.Ports.matchAll(/:(\d+)->/g), (match) =>
				Number(match[1]),
			);
			if (
				container.Names.startsWith("vegakey-sponsorship-") ||
				publishedPorts.some((port) => knownServiceName(port) !== undefined)
			)
				containers.push({ id: container.ID, name: container.Names, ports: container.Ports });
		}
	}

	const listeners = Array.from(listenerPids)
		.map(readListener)
		.filter(
			(listener) =>
				!protectedPids.has(listener.pid) &&
				!isPortlessProxy(listener.pid) &&
				!isContainerRuntime(listener) &&
				(processBelongsToVegakeyWorkspace(listener.pid) ||
					listener.ports.some((port) => knownServiceName(port) !== undefined)),
		)
		.toSorted((left, right) => left.pid - right.pid);

	if (listeners.length === 0 && containers.length === 0) {
		log("No Vegakey development services are running.");
		return;
	}

	const killedPids = new Set<number>();
	for (const listener of listeners) {
		const ports = listener.ports.length > 0 ? listener.ports.join(", ") : "unknown port";
		const services = listener.ports
			.map((port) => knownServiceName(port))
			.filter((name): name is string => name !== undefined);
		const label =
			services.length > 0 ? Array.from(new Set(services)).join(" / ") : "Vegakey service";
		const rootPid = listener.processTree.at(-1) ?? listener.pid;
		const action = dryRun ? "Would kill" : "Killed";

		if (!dryRun) {
			for (const pid of listener.processTree.toReversed()) {
				if (killedPids.has(pid)) continue;
				try {
					kill(pid);
					killedPids.add(pid);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ESRCH") continue;
					throw error;
				}
			}
		}

		log(
			`${action} ${label} process tree ${rootPid} → ${listener.pid} on ${ports}: ${listener.command}`,
		);
	}

	for (const container of containers) {
		if (!dryRun) execute([docker!, "stop", "--time", "2", container.id], true);
		log(
			`${dryRun ? "Would stop" : "Stopped"} Docker container ${container.name} on ${container.ports || "host networking"}`,
		);
	}

	function processBelongsToVegakeyWorkspace(pid: number): boolean {
		const output = execute([lsof!, "-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
		const cwd = output
			.split("\n")
			.find((line) => line.startsWith("n"))
			?.slice(1);
		if (!cwd) return false;

		let resolvedCwd: string;
		try {
			resolvedCwd = realpathSync(cwd);
		} catch {
			resolvedCwd = resolve(cwd);
		}

		return resolvedCwd === repositoryRoot || resolvedCwd.startsWith(`${repositoryRoot}${sep}`);
	}

	function readListener(pid: number): Listener {
		const socketOutput = execute([
			lsof!,
			"-a",
			"-nP",
			"-p",
			String(pid),
			"-iTCP",
			"-sTCP:LISTEN",
			"-Fpcn",
		]);
		const ports = Array.from(
			new Set(
				socketOutput
					.split("\n")
					.filter((line) => line.startsWith("n"))
					.map((line) => line.match(/:(\d+)(?:\s|$)/)?.[1])
					.map(Number)
					.filter((port) => Number.isInteger(port) && port > 0),
			),
		).toSorted((left, right) => left - right);
		const command =
			socketOutput
				.split("\n")
				.find((line) => line.startsWith("c"))
				?.slice(1) || "unknown command";

		return { command, pid, ports, processTree: serviceProcessTree(pid) };
	}

	function serviceProcessTree(listenerPid: number): readonly number[] {
		const tree = [listenerPid];
		let parent = parentPid(listenerPid);
		while (
			parent !== undefined &&
			parent > 1 &&
			!protectedPids.has(parent) &&
			processBelongsToVegakeyWorkspace(parent) &&
			isDevelopmentRuntime(parent)
		) {
			tree.push(parent);
			parent = parentPid(parent);
		}
		return tree;
	}

	function processAncestors(startPid: number): ReadonlySet<number> {
		const ancestors = new Set<number>();
		let current: number | undefined = startPid;
		while (current !== undefined && current > 1 && !ancestors.has(current)) {
			ancestors.add(current);
			current = parentPid(current);
		}
		return ancestors;
	}

	function parentPid(pid: number): number | undefined {
		const value = execute([ps!, "-o", "ppid=", "-p", String(pid)]).trim();
		const parent = Number(value);
		return Number.isInteger(parent) && parent > 0 ? parent : undefined;
	}

	function isDevelopmentRuntime(pid: number): boolean {
		const command = execute([ps!, "-o", "command=", "-p", String(pid)]).trim();
		return /(?:^|\/)(?:just|bun|node|npm|pnpm|yarn)(?:\s|$)|next-server|vite/.test(command);
	}

	function isPortlessProxy(pid: number): boolean {
		const command = execute([ps!, "-o", "command=", "-p", String(pid)]).trim();
		return /(?:\/portless\/dist\/cli\.js|\/\.bin\/portless|\bportless)\s+proxy\s+start\b/.test(
			command,
		);
	}

	function isContainerRuntime(listener: Listener): boolean {
		// Docker Desktop and OrbStack share one forwarding process across containers.
		// Stop the selected container rather than killing that shared runtime.
		return (
			/OrbStack|com\.docker|docker-proxy|vpnkit|rootlesskit/i.test(listener.command) ||
			/OrbStack|com\.docker|docker-proxy|vpnkit|rootlesskit/i.test(
				execute([ps!, "-o", "command=", "-p", String(listener.pid)]),
			)
		);
	}
}

const serviceNames = new Map([
	[4191, "Hosted Account"],
	[5173, "Playground / Docs"],
	[8082, "Sponsorship gateway"],
	[8083, "Kora signer"],
	[8788, "Vegakey API"],
	[8899, "Localnet RPC"],
	[8900, "Localnet WebSocket"],
	[18488, "Surfpool Studio API"],
]);

function knownServiceName(port: number): string | undefined {
	return serviceNames.get(port);
}

function run(command: readonly string[], required = false): string {
	try {
		const result = Bun.spawnSync([...command], { stderr: "pipe", stdout: "pipe" });
		if (result.exitCode !== 0) {
			if (required)
				throw new Error(`${command[0]} ${command[1]} failed: ${result.stderr.toString().trim()}`);
			return "";
		}
		return result.stdout.toString();
	} catch (error) {
		if (required) throw error;
		return "";
	}
}

if (import.meta.main) killDevelopmentPorts({ dryRun: Bun.argv.includes("--dry-run") });
