import { Cause, Effect, Exit } from "effect";
import * as z from "zod";

export type Environment = Readonly<Record<string, string | undefined>>;

export class EnvironmentValidationError extends Error {
	constructor(service: string, error: z.ZodError) {
		const issues = error.issues.map((issue) => {
			const path = issue.path.length > 0 ? issue.path.join(".") : "environment";
			return `${path} ${issue.message}`;
		});
		super(`Invalid ${service} environment:\n${issues.map((issue) => `- ${issue}`).join("\n")}`);
		Object.defineProperty(this, "name", {
			configurable: true,
			value: "EnvironmentValidationError",
		});
	}
}

/** Decode an environment without ever including configured values in the error channel. */
export function decodeEnvironment<T>(
	schema: z.ZodType<T>,
	environment: Environment,
	service: string,
): Effect.Effect<T, EnvironmentValidationError> {
	return Effect.suspend(() => {
		const result = schema.safeParse(environment);
		return result.success
			? Effect.succeed(result.data)
			: Effect.fail(new EnvironmentValidationError(service, result.error));
	});
}

/** Compatibility boundary for synchronous config resolvers and their unit tests. */
export function parseEnvironment<T>(
	schema: z.ZodType<T>,
	environment: Environment,
	service: string,
): T {
	const result = schema.safeParse(environment);
	if (!result.success) throw new EnvironmentValidationError(service, result.error);
	return result.data;
}

export const environmentString = z.string({ error: "is required" }).trim().min(1, "is required");

export const optionalEnvironmentString = z.preprocess(
	(value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
	z.string().trim().min(1).optional(),
);

export function secret(minimum = 32, maximum = 4_096) {
	return z
		.string({ error: "is required" })
		.trim()
		.min(minimum, `must be at least ${minimum} characters`)
		.max(maximum, `must be at most ${maximum} characters`);
}

export function optionalSecret(minimum = 32, maximum = 4_096) {
	return z.preprocess(
		(value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
		secret(minimum, maximum).optional(),
	);
}

export const environmentBoolean = z.preprocess(
	(value) => (value === "" || value === undefined ? undefined : value),
	z
		.enum(["true", "false", "1", "0"], {
			error: "must be true, false, 1, or 0",
		})
		.optional()
		.transform((value) => value === "true" || value === "1"),
);

export function environmentInteger(defaultValue: number, minimum: number, maximum: number) {
	return z.preprocess(
		(value) => (value === "" || value === undefined ? defaultValue : value),
		z.coerce
			.number()
			.int()
			.min(minimum, `must be at least ${minimum}`)
			.max(maximum, `must be at most ${maximum}`),
	);
}

export const databaseSsl = z.preprocess(
	(value) => (value === "" || value === undefined ? "disable" : value),
	z
		.enum(["disable", "require", "no-verify"], {
			error: 'must be "disable", "require", or "no-verify"',
		})
		.transform((value) => {
			switch (value) {
				case "disable":
					return undefined;
				case "require":
					return { rejectUnauthorized: true } as const;
				case "no-verify":
					return { rejectUnauthorized: false } as const;
			}
		}),
);

export function promiseEffect<A>(operation: () => Promise<A>): Effect.Effect<A, Error> {
	return Effect.tryPromise({
		try: operation,
		catch: (error) => (error instanceof Error ? error : new Error(String(error))),
	});
}

/** Keep executable failures readable instead of exposing Effect causes through top-level await. */
export async function runServiceMain(
	service: string,
	operation: () => Promise<void>,
): Promise<void> {
	try {
		await operation();
	} catch (error) {
		const message =
			error instanceof Error
				? error.message
				: typeof error === "string"
					? error
					: "Unknown service failure.";
		console.error(`${service} failed:\n${message}`);
		process.exitCode = 1;
	}
}

export interface ManagedServiceOptions<Service, ErrorType> {
	readonly acquire: Effect.Effect<Service, ErrorType>;
	readonly release: (service: Service) => Promise<void>;
	readonly start: (service: Service) => void;
	readonly stopped?: ((signal: NodeJS.Signals) => void) | undefined;
	readonly stopping?: ((signal: NodeJS.Signals) => void) | undefined;
}

/** Run a process resource in an Effect scope and release it exactly once on SIGINT or SIGTERM. */
export async function runManagedService<Service, ErrorType>(
	options: ManagedServiceOptions<Service, ErrorType>,
): Promise<void> {
	const program = Effect.scoped(
		Effect.gen(function* () {
			const service = yield* Effect.acquireRelease(options.acquire, (resource) =>
				Effect.promise(() => options.release(resource)),
			);
			yield* Effect.sync(() => options.start(service));
			const signal = yield* terminationSignal;
			yield* Effect.sync(() => options.stopping?.(signal));
			return signal;
		}),
	);
	const exit = await Effect.runPromiseExit(program);
	if (Exit.isFailure(exit)) {
		const error = Cause.squash(exit.cause);
		throw error instanceof Error ? error : new Error(String(error));
	}
	options.stopped?.(exit.value);
}

const terminationSignal = Effect.async<NodeJS.Signals>((resume) => {
	let received = false;
	const finish = (signal: NodeJS.Signals) => {
		if (received) return;
		received = true;
		resume(Effect.succeed(signal));
	};
	const interrupt = () => finish("SIGINT");
	const terminate = () => finish("SIGTERM");
	process.once("SIGINT", interrupt);
	process.once("SIGTERM", terminate);
	return Effect.sync(() => {
		process.off("SIGINT", interrupt);
		process.off("SIGTERM", terminate);
	});
});

export { Effect, z };
