import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

/** Stop a detached launcher and its recipe processes, even if the launcher exits first. */
export async function stopProcess(child: ChildProcess, timeoutMs = 3_000): Promise<void> {
	if (!child.pid) return;
	const signal = (value: NodeJS.Signals | 0): boolean => {
		try {
			process.kill(-child.pid!, value);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			return false;
		}
	};
	const exited =
		child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : once(child, "exit");
	const deadline = Date.now() + timeoutMs;
	signal("SIGTERM");
	while (signal(0) && Date.now() < deadline) await delay(25);
	signal("SIGKILL");
	await exited;
}
