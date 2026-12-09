const key = "vegakey-playground-grant-changed";
const event = "vegakey:grant-changed";

/** A refresh hint only. Readers must establish identity and read finalized grant state. */
export function notifyAccountProgramGrantChanged(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new Event(event));
	try {
		localStorage.setItem(key, crypto.randomUUID());
	} catch {
		// Same-document refresh remains available when cross-window storage is blocked.
	}
}

export function subscribeAccountProgramGrantChanged(listener: () => void): () => void {
	if (typeof window === "undefined") return () => {};
	const changed = (value: StorageEvent) => {
		if (value.key === key) listener();
	};
	window.addEventListener(event, listener);
	window.addEventListener("storage", changed);
	return () => {
		window.removeEventListener(event, listener);
		window.removeEventListener("storage", changed);
	};
}
