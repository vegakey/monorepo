// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
	createLocalnetTransactionJournal,
	LocalnetTransactionRecoveryError,
	localnetTransactionStorageKey,
	type LocalnetPendingTransaction,
	type LocalnetTransactionRecord,
	type LocalnetTransactionStore,
} from "./localnet-transaction-journal";

const action: LocalnetTransactionRecord = {
	signature: "2".repeat(88),
	kind: "transfer",
	lastValidBlockHeight: 1234n,
};

/** Shared persistence survives journal instances, like the browser's IndexedDB store. */
function persistedStore() {
	let saved: LocalnetTransactionRecord | null = null;
	const store: LocalnetTransactionStore = {
		read: vi.fn(async () => saved),
		add: vi.fn(async (record) => {
			if (saved) throw new Error("Previous record retained");
			saved = { ...record };
		}),
		remove: vi.fn(async (record) => {
			if (
				!saved ||
				saved.signature !== record.signature ||
				saved.kind !== record.kind ||
				saved.lastValidBlockHeight !== record.lastValidBlockHeight ||
				saved.requiredCommitment !== record.requiredCommitment
			)
				throw new Error("Changed record retained");
			saved = null;
		}),
	};
	return {
		store,
		replace: (record: LocalnetTransactionRecord) => {
			saved = record;
		},
	};
}

describe("Localnet durable transaction journal", () => {
	it.each([
		["enrollScopedSigner", "grant"],
		["revokeScopedSigners", "revoke"],
		["execute", "transfer"],
	] as const)(
		"retains native %s intents and finality while projecting %s for account activity",
		async (kind, displayKind) => {
			const { store } = persistedStore();
			const reconcile = vi.fn(async () => "confirmed" as const);
			const journal = createLocalnetTransactionJournal(store, reconcile);
			const record = { ...action, kind, requiredCommitment: "finalized" as const };
			await journal.beforeSubmit(record);
			expect(await journal.getPending()).toEqual({
				signature: action.signature,
				kind: displayKind,
				status: "confirmed",
			});
			expect(await store.read()).toEqual(record);
			expect(reconcile).toHaveBeenCalledWith(
				expect.objectContaining({ requiredCommitment: "finalized" }),
			);
		},
	);

	it.each(["acknowledge", "sign-out"])(
		"clears in-memory interrupted intent after %s so an idempotent activation can resume",
		async (path) => {
			const { store } = persistedStore();
			const journal = createLocalnetTransactionJournal(store, async () => "confirmed");
			await expect(
				journal.runOptionalConfirmedAction(async () => {
					await journal.beforeSubmit({ ...action, kind: "activate" });
					throw new Error("Confirmation unavailable");
				}),
			).rejects.toThrow("Confirmation unavailable");
			if (path === "acknowledge") await journal.acknowledge(action.signature);
			else await journal.reconcileForSignOut();
			await expect(
				journal.runOptionalConfirmedAction(async () => undefined),
			).resolves.toBeUndefined();
		},
	);
	it("persists before broadcast and clears only the exact successful action", async () => {
		const { store } = persistedStore();
		const journal = createLocalnetTransactionJournal(store, vi.fn());
		const broadcast = vi.fn(async () => {
			await journal.beforeSubmit(action);
			expect(await store.read()).toEqual(action);
			return action.signature;
		});
		await expect(journal.runConfirmedAction(broadcast)).resolves.toBe(action.signature);
		expect(await store.read()).toBeNull();
		expect(broadcast).toHaveBeenCalledOnce();
	});

	it.each(["unknown", "confirmed cancellation", "failed action"])(
		"retains %s for explicit acknowledgement across reload",
		async (reason) => {
			const { store } = persistedStore();
			const first = createLocalnetTransactionJournal(store, vi.fn());
			await expect(
				first.runConfirmedAction(async () => {
					await first.beforeSubmit(action);
					throw new Error(reason);
				}),
			).rejects.toThrow(reason);
			const reloaded = createLocalnetTransactionJournal(
				store,
				vi.fn(async () => "pending" as const),
			);
			await expect(reloaded.assertClear()).rejects.toThrow(
				`Open Manage account to check transaction ${action.signature}`,
			);
			await expect(reloaded.getPending()).resolves.toEqual({
				signature: action.signature,
				kind: "transfer",
				status: "pending",
			});
			expect(await store.read()).toEqual(action);
		},
	);

	it("does not broadcast when durable saving fails", async () => {
		const { store } = persistedStore();
		vi.mocked(store.add).mockRejectedValue(new Error("Disk unavailable"));
		const journal = createLocalnetTransactionJournal(store, vi.fn());
		const broadcast = vi.fn();
		await expect(
			journal.runConfirmedAction(async () => {
				await journal.beforeSubmit(action);
				broadcast();
				return action.signature;
			}),
		).rejects.toThrow("Disk unavailable");
		expect(broadcast).not.toHaveBeenCalled();
	});

	it("does not replace an existing action during another submission", async () => {
		const { store } = persistedStore();
		const journal = createLocalnetTransactionJournal(store, vi.fn());
		await journal.beforeSubmit(action);
		await expect(journal.beforeSubmit({ ...action, signature: "3".repeat(88) })).rejects.toThrow(
			"retained",
		);
		expect(await store.read()).toEqual(action);
	});

	it.each(["pending", "confirmed", "failed"] as const)(
		"checking %s never clears its durable record",
		async (status) => {
			const { store } = persistedStore();
			const reconcile = vi.fn(async () => status);
			const journal = createLocalnetTransactionJournal(store, reconcile);
			await journal.beforeSubmit(action);
			await expect(journal.getPending()).resolves.toEqual({
				signature: action.signature,
				kind: action.kind,
				status,
			});
			expect(reconcile).toHaveBeenCalledWith({
				signature: action.signature,
				lastValidBlockHeight: action.lastValidBlockHeight,
				signal: undefined,
			});
			await expect(journal.assertClear()).rejects.toThrow("Open Manage account");
			expect(store.remove).not.toHaveBeenCalled();
		},
	);

	it("pending acknowledgement rejects and keeps mutations blocked", async () => {
		const { store } = persistedStore();
		const journal = createLocalnetTransactionJournal(
			store,
			vi.fn(async () => "pending" as const),
		);
		await journal.beforeSubmit(action);
		await expect(journal.acknowledge(action.signature)).rejects.toThrow("still pending");
		await expect(journal.assertClear()).rejects.toThrow();
	});

	it.each(["confirmed", "failed"] as const)(
		"explicit acknowledgement rechecks %s before unblocking",
		async (status) => {
			const { store } = persistedStore();
			const reconcile = vi.fn(async () => status);
			const journal = createLocalnetTransactionJournal(store, reconcile);
			await journal.beforeSubmit(action);
			await journal.acknowledge(action.signature);
			expect(reconcile).toHaveBeenCalledOnce();
			await expect(journal.assertClear()).resolves.toBeUndefined();
		},
	);

	it("refuses acknowledgement for a different signature without reconciliation", async () => {
		const { store } = persistedStore();
		const reconcile = vi.fn();
		const journal = createLocalnetTransactionJournal(store, reconcile);
		await journal.beforeSubmit(action);
		await expect(journal.acknowledge("3".repeat(88))).rejects.toThrow("changed");
		expect(reconcile).not.toHaveBeenCalled();
		expect(await store.read()).toEqual(action);
	});

	it("retains an action replaced during reconciliation instead of clearing a successor", async () => {
		const { store, replace } = persistedStore();
		const successor = { ...action, lastValidBlockHeight: action.lastValidBlockHeight + 1n };
		const journal = createLocalnetTransactionJournal(store, async () => {
			replace(successor);
			return "confirmed";
		});
		await journal.beforeSubmit(action);
		await expect(journal.acknowledge(action.signature)).rejects.toThrow("Changed record retained");
		expect(await store.read()).toEqual(successor);
	});

	it("retains the record if reconciliation or durable deletion fails", async () => {
		const { store } = persistedStore();
		const reconcile = vi
			.fn<() => Promise<LocalnetPendingTransaction["status"]>>()
			.mockRejectedValueOnce(new Error("RPC unavailable"))
			.mockResolvedValue("confirmed");
		const journal = createLocalnetTransactionJournal(store, reconcile);
		await journal.beforeSubmit(action);
		await expect(journal.acknowledge(action.signature)).rejects.toThrow("RPC unavailable");
		vi.mocked(store.remove).mockRejectedValue(new Error("Storage unavailable"));
		await expect(journal.acknowledge(action.signature)).rejects.toThrow("Storage unavailable");
		expect(await store.read()).toEqual(action);
	});

	it("cancellation after a terminal read cannot acknowledge the action", async () => {
		const { store } = persistedStore();
		const controller = new AbortController();
		const journal = createLocalnetTransactionJournal(store, async () => {
			controller.abort();
			return "confirmed";
		});
		await journal.beforeSubmit(action);
		await expect(journal.acknowledge(action.signature, controller.signal)).rejects.toThrow();
		expect(await store.read()).toEqual(action);
	});

	it("does not clear a different signature returned by an action", async () => {
		const { store } = persistedStore();
		const journal = createLocalnetTransactionJournal(store, vi.fn());
		await journal.beforeSubmit(action);
		await expect(journal.runConfirmedAction(async () => "3".repeat(88))).rejects.toThrow(
			"does not match",
		);
		expect(await store.read()).toEqual(action);
	});

	it("keeps setup failures without an action broadcast out of the durable journal", async () => {
		const { store } = persistedStore();
		const journal = createLocalnetTransactionJournal(store, vi.fn());
		await expect(
			journal.runConfirmedAction(async () => {
				throw new Error("Setup transaction unknown");
			}),
		).rejects.toThrow("Setup transaction unknown");
		expect(await journal.hasPending()).toBe(false);
	});

	it("normal success cannot delete a changed record with the same signature", async () => {
		const { store, replace } = persistedStore();
		const journal = createLocalnetTransactionJournal(store, vi.fn());
		const changed = { ...action, kind: "grant" as const };
		await expect(
			journal.runConfirmedAction(async () => {
				await journal.beforeSubmit(action);
				replace(changed);
				return action.signature;
			}),
		).rejects.toThrow("Changed record retained");
		expect(await store.read()).toEqual(changed);
	});

	it("separates journals by origin, genesis, program and wallet", () => {
		const keys = new Set([
			localnetTransactionStorageKey("origin", "genesis", "program", "wallet"),
			localnetTransactionStorageKey("other", "genesis", "program", "wallet"),
			localnetTransactionStorageKey("origin", "other", "program", "wallet"),
			localnetTransactionStorageKey("origin", "genesis", "other", "wallet"),
			localnetTransactionStorageKey("origin", "genesis", "program", "other"),
		]);
		expect(keys.size).toBe(5);
	});
});

describe("Localnet sign-out journal reconciliation", () => {
	it.each(
		(["grant", "revoke", "transfer", "activate"] as const).flatMap((kind) =>
			(["confirmed", "failed"] as const).map((status) => ({ kind, status })),
		),
	)("acknowledges a saved $status $kind after reload without replay", async ({ kind, status }) => {
		const { store } = persistedStore();
		const saved = { ...action, kind };
		await createLocalnetTransactionJournal(store, vi.fn()).beforeSubmit(saved);
		const reconcile = vi.fn(async () => status);
		const reloaded = createLocalnetTransactionJournal(store, reconcile);
		await reloaded.reconcileForSignOut();
		expect(reconcile).toHaveBeenCalledExactlyOnceWith({
			signature: saved.signature,
			lastValidBlockHeight: saved.lastValidBlockHeight,
			signal: undefined,
		});
		expect(store.add).toHaveBeenCalledOnce();
		expect(store.remove).toHaveBeenCalledExactlyOnceWith(saved);
		await expect(reloaded.assertClear()).resolves.toBeUndefined();
	});

	it("does not contact the chain when there is no saved action", async () => {
		const { store } = persistedStore();
		const reconcile = vi.fn();
		await createLocalnetTransactionJournal(store, reconcile).reconcileForSignOut();
		expect(reconcile).not.toHaveBeenCalled();
		expect(store.remove).not.toHaveBeenCalled();
	});

	it("retains a pending action and provides a short typed recovery error", async () => {
		const { store } = persistedStore();
		const journal = createLocalnetTransactionJournal(store, async () => "pending");
		await journal.beforeSubmit(action);
		const error = await journal.reconcileForSignOut().catch((cause: unknown) => cause);
		expect(error).toBeInstanceOf(LocalnetTransactionRecoveryError);
		expect(error).toMatchObject({
			signature: action.signature,
			message:
				"A wallet transaction still needs confirmation. Check Account activity before signing out.",
		});
		expect((error as Error).message).not.toContain(action.signature);
		expect(store.remove).not.toHaveBeenCalled();
		await expect(journal.assertClear()).rejects.toThrow("Open Manage account");
	});

	it("retains an unverifiable action and preserves the underlying RPC failure", async () => {
		const { store } = persistedStore();
		const cause = new Error("RPC unavailable");
		const journal = createLocalnetTransactionJournal(store, async () => {
			throw cause;
		});
		await journal.beforeSubmit(action);
		await expect(journal.reconcileForSignOut()).rejects.toMatchObject({
			name: "LocalnetTransactionRecoveryError",
			signature: action.signature,
			cause,
		});
		expect(await store.read()).toEqual(action);
		expect(store.remove).not.toHaveBeenCalled();
	});

	it("preserves native cancellation after a terminal chain result", async () => {
		const { store } = persistedStore();
		const controller = new AbortController();
		const reason = new DOMException("Cancelled", "AbortError");
		const journal = createLocalnetTransactionJournal(store, async () => {
			controller.abort(reason);
			return "confirmed";
		});
		await journal.beforeSubmit(action);
		await expect(journal.reconcileForSignOut(controller.signal)).rejects.toBe(reason);
		expect(await store.read()).toEqual(action);
		expect(store.remove).not.toHaveBeenCalled();
	});

	it("does not read or reconcile when already cancelled", async () => {
		const { store } = persistedStore();
		const controller = new AbortController();
		controller.abort();
		const reconcile = vi.fn();
		const journal = createLocalnetTransactionJournal(store, reconcile);
		await expect(journal.reconcileForSignOut(controller.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(store.read).not.toHaveBeenCalled();
		expect(reconcile).not.toHaveBeenCalled();
	});

	it.each([{ kind: "grant" as const }, { lastValidBlockHeight: 1235n }])(
		"cannot remove a changed record with the same signature (case %#)",
		async (change) => {
			const { store, replace } = persistedStore();
			const successor = { ...action, ...change };
			const journal = createLocalnetTransactionJournal(store, async () => {
				replace(successor);
				return "confirmed";
			});
			await journal.beforeSubmit(action);
			await expect(journal.reconcileForSignOut()).rejects.toMatchObject({
				name: "LocalnetTransactionRecoveryError",
				signature: action.signature,
			});
			expect(await store.read()).toEqual(successor);
		},
	);

	it("fails closed if terminal acknowledgement cannot be saved", async () => {
		const { store } = persistedStore();
		const cause = new Error("Storage unavailable");
		const journal = createLocalnetTransactionJournal(store, async () => "confirmed");
		await journal.beforeSubmit(action);
		vi.mocked(store.remove).mockRejectedValue(cause);
		await expect(journal.reconcileForSignOut()).rejects.toMatchObject({
			name: "LocalnetTransactionRecoveryError",
			cause,
		});
		expect(await store.read()).toEqual(action);
	});

	it("does not reconcile or clear through the ordinary mutation guard", async () => {
		const { store } = persistedStore();
		const reconcile = vi.fn(async () => "confirmed" as const);
		const journal = createLocalnetTransactionJournal(store, reconcile);
		await journal.beforeSubmit(action);
		await expect(journal.assertClear()).rejects.toThrow("Open Manage account");
		expect(reconcile).not.toHaveBeenCalled();
		expect(store.remove).not.toHaveBeenCalled();
	});
});
