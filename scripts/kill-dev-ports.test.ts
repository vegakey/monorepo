import { describe, expect, test } from "bun:test";
import { killDevelopmentPorts } from "./kill-dev-ports";

const root = new URL("..", import.meta.url).pathname;

interface Listener {
	readonly command: string;
	readonly ports: readonly number[];
	readonly cwd?: string;
	readonly parent?: number;
}

function harness(
	options: {
		readonly listeners?: Readonly<Record<number, Listener>>;
		readonly docker?: readonly {
			readonly ID: string;
			readonly Names: string;
			readonly Ports: string;
		}[];
		readonly executeOverrides?: Readonly<Record<string, string | Error>>;
		readonly dryRun?: boolean;
	} = {},
) {
	const killed: number[] = [];
	const executed: { argv: readonly string[]; required: boolean | undefined }[] = [];
	const logs: string[] = [];
	const listeners = options.listeners ?? {};
	const execute = (argv: readonly string[], required?: boolean): string => {
		executed.push({ argv, required });
		const key = argv.join(" ");
		const override = options.executeOverrides?.[key];
		if (override instanceof Error) throw override;
		if (typeof override === "string") return override;
		if (key === "lsof -nP -iTCP -sTCP:LISTEN -t") return `${Object.keys(listeners).join("\n")}\n`;
		if (argv[0] === "lsof" && argv.includes("-Fpcn")) {
			const pid = Number(argv[argv.indexOf("-p") + 1]);
			const listener = listeners[pid];
			return listener
				? `p${pid}\nc${listener.command}\n${listener.ports.map((port) => `n127.0.0.1:${port}`).join("\n")}\n`
				: "";
		}
		if (argv[0] === "lsof" && argv.includes("-Fn")) {
			const pid = Number(argv[argv.indexOf("-p") + 1]);
			const listener = listeners[pid];
			return listener?.cwd ? `p${pid}\nn${listener.cwd}/cwd\n` : "";
		}
		if (argv[0] === "ps" && argv[1] === "-o" && argv[2] === "ppid=") {
			const pid = Number(argv.at(-1));
			return String(listeners[pid]?.parent ?? 1);
		}
		if (argv[0] === "ps" && argv[1] === "-o" && argv[2] === "command=") {
			const pid = Number(argv.at(-1));
			return listeners[pid]?.command ?? "";
		}
		if (key === "docker ps --format {{json .}}")
			return (options.docker ?? []).map((entry) => JSON.stringify(entry)).join("\n");
		return "";
	};
	killDevelopmentPorts({
		dryRun: options.dryRun ?? false,
		execute,
		kill: (pid) => killed.push(pid),
		log: (message) => logs.push(message),
		which: (name) => name,
	});
	return { executed, killed, logs };
}

const docker = (ID: string, Names: string, Ports: string) => ({ ID, Names, Ports });

describe("killDevelopmentPorts", () => {
	test("stops stale sponsorship container published on 8083 without native listeners", () => {
		const result = harness({
			docker: [docker("old", "vegakey-sponsorship-old", "0.0.0.0:8083->8083/tcp")],
		});
		expect(result.killed).toEqual([]);
		expect(result.executed).toContainEqual({
			argv: ["docker", "stop", "--time", "2", "old"],
			required: true,
		});
	});

	test("dry run reports native and Docker targets without killing or stopping", () => {
		const result = harness({
			dryRun: true,
			listeners: { 101: { command: "bun", ports: [5173], cwd: root } },
			docker: [docker("dry", "vegakey-sponsorship-dry", "0.0.0.0:8083->8083/tcp")],
		});
		expect(result.killed).toEqual([]);
		expect(result.executed.some(({ argv }) => argv[0] === "docker" && argv[1] === "stop")).toBe(
			false,
		);
		expect(result.logs.some((message) => /Would/.test(message))).toBe(true);
	});

	test.each([4191, 5173, 8082, 8083, 8788, 8899, 8900, 18488])(
		"selects service port %i outside the workspace",
		(port) => {
			const result = harness({
				listeners: { 102: { command: "node server.js", ports: [port], cwd: "/tmp" } },
			});
			expect(result.killed).toContain(102);
		},
	);

	test("selects a dynamic listener rooted in the workspace", () => {
		const result = harness({
			listeners: { 103: { command: "just dev", ports: [9412], cwd: root } },
		});
		expect(result.killed).toContain(103);
	});

	test("excludes shared proxies, Docker runtime processes, database and unrelated containers", () => {
		const result = harness({
			listeners: {
				110: { command: "portless proxy start", ports: [5173], cwd: root },
				111: { command: "OrbStack", ports: [8083, 55432, 4422], cwd: root },
				114: { command: "com.docker.backend", ports: [8083], cwd: root },
				112: { command: "docker-proxy", ports: [5173], cwd: root },
				113: { command: "postgres", ports: [5432], cwd: "/var/lib/postgresql" },
			},
			docker: [
				docker("db", "postgres", "0.0.0.0:5432->5432/tcp"),
				docker("other", "unrelated", "0.0.0.0:5432->5432/tcp"),
			],
		});
		expect(result.killed).toEqual([]);
		expect(result.executed.some(({ argv }) => argv[0] === "docker" && argv[1] === "stop")).toBe(
			false,
		);
	});

	test("stops containers publishing a reserved host port without matching internal database ports", () => {
		const result = harness({
			docker: [
				docker("raw", "old-kora", "127.0.0.1:8083->8080/tcp"),
				docker("db", "vegakey-accounts-postgres-1", "127.0.0.1:55432->8083/tcp"),
			],
		});
		expect(result.executed.filter(({ argv }) => argv[1] === "stop")).toEqual([
			{ argv: ["docker", "stop", "--time", "2", "raw"], required: true },
		]);
	});

	test("keeps the calling process protected when it parents a listener", () => {
		const result = harness({
			listeners: {
				120: { command: "just dev", ports: [8082], cwd: root, parent: process.pid },
			},
		});
		expect(result.killed).toEqual([120]);
	});

	test("stops named sponsorship containers on custom ports", () => {
		const result = harness({
			docker: [docker("custom", "vegakey-sponsorship-test", "0.0.0.0:19123->19123/tcp")],
		});
		expect(result.executed).toContainEqual({
			argv: ["docker", "stop", "--time", "2", "custom"],
			required: true,
		});
	});

	test("propagates a Docker stop failure", () => {
		const failure = new Error("docker stop failed");
		expect(() =>
			harness({
				docker: [docker("broken", "vegakey-sponsorship-broken", "0.0.0.0:8083->8083/tcp")],
				executeOverrides: { "docker stop --time 2 broken": failure },
			}),
		).toThrow(failure);
	});
});
