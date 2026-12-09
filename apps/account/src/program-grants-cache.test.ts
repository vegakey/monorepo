import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	cacheProgramGrantsSnapshot,
	clearProgramGrantsSnapshots,
	getProgramGrantsSnapshot,
} from "./program-grants-cache";
import type { ProgramGrantsResult, ProgramGrantsService } from "./program-grants-service";
import { programSnapshot, programUser as user } from "./program-grants.test-fixtures";

const TTL = 5 * 60 * 1_000;
function service(): ProgramGrantsService {
	return { load: vi.fn<ProgramGrantsService["load"]>() };
}

describe("program grants display snapshots", () => {
	beforeEach(() => {
		clearProgramGrantsSnapshots();
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
	});
	afterEach(() => {
		clearProgramGrantsSnapshots();
		vi.useRealTimers();
	});

	it("retains an empty successful snapshot as the same immutable reference without loading", () => {
		const reader = service();
		const result = Object.freeze({
			...programSnapshot(Object.freeze([])),
			wallet: Object.freeze({ ...programSnapshot().wallet }),
		});
		expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
		cacheProgramGrantsSnapshot(reader, user, result);
		expect(getProgramGrantsSnapshot(reader, user)).toBe(result);
		expect(getProgramGrantsSnapshot(reader, user)).toBe(result);
		expect(reader.load).not.toHaveBeenCalled();
	});

	it("uses stable IDs and normalized email while ignoring display names and user object identity", () => {
		const reader = service();
		const result = programSnapshot();
		cacheProgramGrantsSnapshot(reader, user, result);
		expect(
			getProgramGrantsSnapshot(reader, {
				...user,
				name: "Updated name",
				email: "  PERSON@EXAMPLE.TEST ",
			}),
		).toBe(result);
		expect(getProgramGrantsSnapshot(reader, { ...user, id: "other-account" })).toBeUndefined();
		expect(getProgramGrantsSnapshot(reader, { ...user, id: ` ${user.id}` })).toBeUndefined();
		expect(getProgramGrantsSnapshot(reader, { ...user, email: "other@test.dev" })).toBeUndefined();
		expect(getProgramGrantsSnapshot(reader, { ...user, email: null })).toBeUndefined();
		expect(
			getProgramGrantsSnapshot(reader, { name: user.name, email: user.email }),
		).toBeUndefined();
	});

	it("isolates service implementations even for the same account", () => {
		const first = service();
		const second = service();
		const original = programSnapshot();
		const updated = { ...original, observedSlot: "1" };
		cacheProgramGrantsSnapshot(first, user, original);
		expect(getProgramGrantsSnapshot(second, user)).toBeUndefined();
		cacheProgramGrantsSnapshot(second, user, updated);
		expect(getProgramGrantsSnapshot(first, user)).toBe(original);
		expect(getProgramGrantsSnapshot(second, user)).toBe(updated);
	});

	it("supports passkey-only accounts with a stable ID and no email", () => {
		const reader = service();
		const passkeyUser = { ...user, email: null };
		const result = programSnapshot();
		cacheProgramGrantsSnapshot(reader, passkeyUser, result);
		expect(getProgramGrantsSnapshot(reader, { ...passkeyUser })).toBe(result);
		expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
	});

	it("does not retain mismatched account results or identities without a stable ID", () => {
		const reader = service();
		const result = programSnapshot();
		cacheProgramGrantsSnapshot(reader, user, { ...result, accountId: "other" });
		expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
		for (const legacyUser of [
			{ name: user.name, email: user.email },
			{ ...user, id: "" },
			{ ...user, id: " " },
		]) {
			cacheProgramGrantsSnapshot(reader, legacyUser, result);
			expect(getProgramGrantsSnapshot(reader, legacyUser)).toBeUndefined();
		}
		cacheProgramGrantsSnapshot(reader, { ...user, email: " " }, result);
		expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
	});

	it.each(["pending", "unbound"] as const)(
		"does not cache %s and removes a prior available snapshot",
		(state) => {
			const reader = service();
			cacheProgramGrantsSnapshot(reader, user, programSnapshot());
			cacheProgramGrantsSnapshot(reader, user, {
				accountId: user.id,
				checkedAt: Date.now(),
				state,
			});
			expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
		},
	);

	it("has no failed or aborted load representation and leaves successful display data intact", () => {
		const reader = service();
		const result = programSnapshot();
		cacheProgramGrantsSnapshot(reader, user, result);
		for (const state of ["error", "aborted"]) {
			// Even an untyped caller cannot store a failure as an available snapshot.
			cacheProgramGrantsSnapshot(reader, user, {
				accountId: user.id,
				state,
			} as unknown as ProgramGrantsResult);
		}
		expect(getProgramGrantsSnapshot(reader, user)).toBe(result);
		expect(reader.load).not.toHaveBeenCalled();
	});

	it("expires after five minutes from insertion without extending lifetime on reads", () => {
		const reader = service();
		const result = { ...programSnapshot(), checkedAt: 0 };
		cacheProgramGrantsSnapshot(reader, user, result);
		vi.advanceTimersByTime(TTL - 1);
		expect(getProgramGrantsSnapshot(reader, user)).toBe(result);
		vi.advanceTimersByTime(1);
		expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
	});

	it("replaces a snapshot and starts a new lifetime only after another successful load", () => {
		const reader = service();
		cacheProgramGrantsSnapshot(reader, user, programSnapshot());
		vi.advanceTimersByTime(TTL - 1);
		const updated = { ...programSnapshot(), observedSlot: "2" };
		cacheProgramGrantsSnapshot(reader, user, updated);
		vi.advanceTimersByTime(TTL - 1);
		expect(getProgramGrantsSnapshot(reader, user)).toBe(updated);
		vi.advanceTimersByTime(1);
		expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
	});

	it("retains the four most recently saved accounts per service", () => {
		const reader = service();
		const users = Array.from({ length: 5 }, (_, index) => ({ ...user, id: `account-${index}` }));
		for (const identity of users.slice(0, 4))
			cacheProgramGrantsSnapshot(reader, identity, {
				...programSnapshot(),
				accountId: identity.id,
			});
		const refreshed = { ...programSnapshot(), accountId: users[0]!.id };
		cacheProgramGrantsSnapshot(reader, users[0]!, refreshed);
		cacheProgramGrantsSnapshot(reader, users[4]!, {
			...programSnapshot(),
			accountId: users[4]!.id,
		});
		expect(getProgramGrantsSnapshot(reader, users[0]!)).toBe(refreshed);
		expect(getProgramGrantsSnapshot(reader, users[1]!)).toBeUndefined();
		for (const identity of users.slice(2))
			expect(getProgramGrantsSnapshot(reader, identity)?.accountId).toBe(identity.id);
	});

	it("drops snapshots when the local clock moves backwards", () => {
		const reader = service();
		cacheProgramGrantsSnapshot(reader, user, programSnapshot());
		vi.setSystemTime(Date.now() - 1);
		expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
	});

	it("clears all services and accounts without preventing later successful writes", () => {
		const readers = [service(), service()];
		for (const reader of readers) cacheProgramGrantsSnapshot(reader, user, programSnapshot());
		clearProgramGrantsSnapshots();
		for (const reader of readers) expect(getProgramGrantsSnapshot(reader, user)).toBeUndefined();
		const result = programSnapshot();
		cacheProgramGrantsSnapshot(readers[0]!, user, result);
		expect(getProgramGrantsSnapshot(readers[0]!, user)).toBe(result);
	});
});
