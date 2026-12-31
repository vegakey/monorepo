import { useCallback, useEffect, useRef, useState } from "react";

export interface VegakeyAction<Input extends unknown[], Data> {
	execute(...input: Input): Promise<Data>;
	isPending: boolean;
	error: unknown;
	data: Data | undefined;
	/** Clears presentation state. Does not cancel, repeat or undo an operation. */
	reset(): void;
}

/** Calls run synchronously so a user gesture can reserve an approval popup. */
export function useAction<Input extends unknown[], Data>(
	owner: object,
	run: (...input: Input) => Promise<Data>,
): VegakeyAction<Input, Data> {
	const generation = useRef(0);
	const active = useRef(false);
	const [result, setResult] = useState<{
		owner: object;
		isPending: boolean;
		error: unknown;
		data: Data | undefined;
	}>({ owner, isPending: false, error: undefined, data: undefined });
	useEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
			generation.current++;
		};
	}, [owner]);
	const reset = useCallback(() => {
		generation.current++;
		setResult({ owner, isPending: false, error: undefined, data: undefined });
	}, [owner]);
	const execute = useCallback(
		(...input: Input): Promise<Data> => {
			const request = ++generation.current;
			setResult({ owner, isPending: true, error: undefined, data: undefined });
			let promise: Promise<Data>;
			try {
				promise = run(...input);
			} catch (error) {
				promise = Promise.reject(error);
			}
			return promise.then(
				(data) => {
					if (active.current && request === generation.current)
						setResult({ owner, isPending: false, error: undefined, data });
					return data;
				},
				(error: unknown) => {
					if (active.current && request === generation.current)
						setResult({ owner, isPending: false, error, data: undefined });
					throw error;
				},
			);
		},
		[owner, run],
	);
	return {
		execute,
		reset,
		...(result.owner === owner
			? { isPending: result.isPending, error: result.error, data: result.data }
			: {
					isPending: false,
					error: undefined,
					data: undefined,
				}),
	};
}
