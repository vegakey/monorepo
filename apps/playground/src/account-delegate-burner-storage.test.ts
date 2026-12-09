// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WinternitzDelegateRecord } from "@vegakey/sdk/passkey-wallet";
import { createBurnerWinternitzStore } from "./account-delegate-burner";
import { createProtectedWinternitzStore } from "./account-program-grant-storage";

/** Event-driven IDB boundary: the write request and transaction commit are separate. */
function indexedDBBoundary(durability = "strict") {
	const names: string[] = [];
	const pending: (() => void)[] = [];
	const values = new Map<string, unknown>();
	const transactions: { mode: string; options: unknown }[] = [];
	vi.stubGlobal("indexedDB", {
		open(name: string) {
			names.push(name);
			const request = new EventTarget() as EventTarget & { result: unknown };
			request.result = {
				transaction(_store: string, mode: string, options: unknown) {
					transactions.push({ mode, options });
					let aborted = false;
					let write: (() => void) | undefined;
					const tx = Object.assign(new EventTarget(), {
						durability,
						error: null as Error | null,
						abort() {
							aborted = true;
							tx.dispatchEvent(new Event("abort"));
						},
						objectStore() {
							return {
								add(record: unknown, handle: string) {
									if (values.has(`${name}:${handle}`)) {
										tx.error = new Error("duplicate key");
										queueMicrotask(() => tx.abort());
									} else {
										const copy = structuredClone(record);
										write = () => values.set(`${name}:${handle}`, copy);
									}
								},
								put(record: unknown, handle: string) {
									const copy = structuredClone(record);
									write = () => values.set(`${name}:${handle}`, copy);
								},
								get(handle: string) {
									return { result: structuredClone(values.get(`${name}:${handle}`)) };
								},
							};
						},
					});
					pending.push(() => {
						if (aborted) return;
						write?.();
						tx.dispatchEvent(new Event("complete"));
					});
					return tx;
				},
			};
			queueMicrotask(() => request.dispatchEvent(new Event("success")));
			return request;
		},
	});
	return { names, pending, values, transactions };
}
async function turn() {
	await Promise.resolve();
	await Promise.resolve();
}
const record = {
	version: 1,
	keyHandle: "burner-1",
	secret: { secrets: Uint8Array.of(8) },
} as WinternitzDelegateRecord;
afterEach(() => vi.unstubAllGlobals());

describe("durable burner journal boundary", () => {
	it("does not expose a created key or a burned reservation before its strict transaction commits", async () => {
		const f = indexedDBBoundary();
		const store = createBurnerWinternitzStore();
		let complete = false;
		const creation = store.create("burner-1", record).then(() => {
			complete = true;
		});
		await turn();
		expect(complete).toBe(false);
		expect(f.values.size).toBe(0);
		expect(f.transactions[0]).toEqual({ mode: "readwrite", options: { durability: "strict" } });
		f.pending.shift()!();
		await creation;
		const reserved = {
			...record,
			secret: undefined,
			pending: { message: Uint8Array.of(1) },
		} as unknown as WinternitzDelegateRecord;
		complete = false;
		const reservation = store.write("burner-1", reserved).then(() => {
			complete = true;
		});
		await turn();
		expect(complete).toBe(false);
		expect(f.values.get(`${f.names[0]}:burner-1`)).toEqual(record);
		f.pending.shift()!();
		await reservation;
		expect(f.values.get(`${f.names[0]}:burner-1`)).toEqual(reserved);
	});

	it("fails closed when strict durability is unavailable", async () => {
		const f = indexedDBBoundary("relaxed");
		await expect(createBurnerWinternitzStore().create("burner-1", record)).rejects.toThrow(
			"Strict durable storage",
		);
		for (const finish of f.pending) finish();
		expect(f.values.size).toBe(0);
	});

	it("rejects duplicate creation without resetting an existing one-time journal", async () => {
		const f = indexedDBBoundary();
		const store = createBurnerWinternitzStore();
		const first = store.create("burner-1", record);
		await turn();
		f.pending.shift()!();
		await first;
		const reset = store.create("burner-1", { ...record, history: [] });
		await expect(reset).rejects.toThrow("duplicate key");
		for (const finish of f.pending) finish();
		expect(f.values.get(`${f.names[0]}:burner-1`)).toEqual(record);
	});

	it("cannot read an encrypted journal through the burner store even with the same handle", async () => {
		const f = indexedDBBoundary();
		const protectedStore = createProtectedWinternitzStore();
		const ciphertext = {
			version: 1 as const,
			iv: new Uint8Array(12),
			ciphertext: new Uint8Array(32),
		};
		const encryptedWrite = protectedStore.create("burner-1", ciphertext);
		await turn();
		f.pending.shift()!();
		await encryptedWrite;
		const read = createBurnerWinternitzStore().read("burner-1");
		await turn();
		f.pending.shift()!();
		expect(await read).toBeNull();
		expect(f.names).toEqual([
			"vegakey-playground-protected-winternitz",
			"vegakey-playground-burner-winternitz",
		]);
		expect(f.values.get(`${f.names[0]}:burner-1`)).toEqual(ciphertext);
	});
});
