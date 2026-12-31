function freeze(item: unknown): void {
	if (item && typeof item === "object" && !Object.isFrozen(item)) {
		Object.freeze(item);
		for (const child of Object.values(item)) freeze(child);
	}
}
export function immutable<T>(value: T): T {
	const copy = structuredClone(value);
	freeze(copy);
	return copy;
}
