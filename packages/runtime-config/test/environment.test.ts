import { describe, expect, it, vi } from "vitest";

import {
	environmentBoolean,
	environmentInteger,
	parseEnvironment,
	promiseEffect,
	runManagedService,
	runServiceMain,
	secret,
	z,
} from "../src";

describe("runtime environment decoding", () => {
	it("decodes typed values once at the executable boundary", () => {
		expect(
			parseEnvironment(
				z.object({
					ENABLED: environmentBoolean,
					PORT: environmentInteger(8_000, 1, 65_535),
					TOKEN: secret(),
				}),
				{
					ENABLED: "true",
					PORT: "8788",
					TOKEN: "a-secret-value-that-is-at-least-32-characters",
				},
				"test service",
			),
		).toEqual({
			ENABLED: true,
			PORT: 8_788,
			TOKEN: "a-secret-value-that-is-at-least-32-characters",
		});
	});

	it("names invalid secrets without including their values", () => {
		const configuredValue = "short-and-sensitive";
		let caught: Error | undefined;
		let message = "";
		try {
			parseEnvironment(
				z.object({ SERVICE_TOKEN: secret() }),
				{ SERVICE_TOKEN: configuredValue },
				"test service",
			);
		} catch (error) {
			if (error instanceof Error) caught = error;
			message = caught?.message ?? String(error);
		}

		expect(message).toContain("SERVICE_TOKEN must be at least 32 characters");
		expect(message).not.toContain(configuredValue);
		expect(Object.keys(caught ?? {})).toEqual([]);
	});

	it("rejects with the original startup error instead of an Effect cause wrapper", async () => {
		const startupError = new Error("database startup failed");

		await expect(
			runManagedService({
				acquire: promiseEffect(async () => {
					throw startupError;
				}),
				release: async () => undefined,
				start: () => undefined,
			}),
		).rejects.toBe(startupError);
	});

	it("logs a concise service failure without inspecting Effect internals", async () => {
		const previousExitCode = process.exitCode;
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			process.exitCode = undefined;
			await runServiceMain("Vegakey worker", async () => {
				throw new Error("Invalid worker environment:\n- DATABASE_URL is required");
			});

			expect(error).toHaveBeenCalledWith(
				"Vegakey worker failed:\nInvalid worker environment:\n- DATABASE_URL is required",
			);
			expect(process.exitCode).toBe(1);
		} finally {
			error.mockRestore();
			process.exitCode = previousExitCode;
		}
	});
});
