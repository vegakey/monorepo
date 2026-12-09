// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { SecretKey } from "@blueshift-gg/solana-winternitz/hazmat";
import { Signature, VerifyingKey } from "@blueshift-gg/solana-winternitz";
import { sha256 } from "@noble/hashes/sha2.js";
import {
	createWinternitzDelegateCredential,
	createWinternitzDelegateSigner,
	type WinternitzDelegateLock,
	type WinternitzDelegateRecord,
	type WinternitzDelegateStore,
} from "../src/passkey-wallet/winternitz";

function fixture() {
	const records = new Map<string, WinternitzDelegateRecord>();
	let failWrite = 0;
	let writes = 0;
	let afterWrite: (() => void) | undefined;
	const store: WinternitzDelegateStore = {
		read: async (handle) => structuredClone(records.get(handle) ?? null),
		create: async (handle, record) => {
			if (records.has(handle)) throw new Error("duplicate");
			records.set(handle, structuredClone(record));
		},
		write: async (handle, record) => {
			writes++;
			if (writes === failWrite) throw new Error("disk failed");
			records.set(handle, structuredClone(record));
			afterWrite?.();
		},
	};
	let queue = Promise.resolve();
	const lock: WinternitzDelegateLock = async (_name, signal, action) => {
		const previous = queue;
		let release!: () => void;
		queue = new Promise<void>((resolve) => {
			release = resolve;
		});
		await previous;
		try {
			signal?.throwIfAborted();
			return await action();
		} finally {
			release();
		}
	};
	let chain: Uint8Array = new Uint8Array();
	async function create() {
		const key = await createWinternitzDelegateCredential({ store, lock });
		chain = key.publicKey;
		const signer = () =>
			createWinternitzDelegateSigner({
				...key,
				store,
				lock,
				getCurrentPublicKey: async () => chain.slice(),
			});
		return { key, signer };
	}
	return {
		records,
		store,
		lock,
		create,
		setChain: (value: Uint8Array) => {
			chain = value;
		},
		fail: (write: number) => {
			failWrite = write;
		},
		afterWrite: (action: () => void) => {
			afterWrite = action;
		},
	};
}
const message = (byte: number) => new Uint8Array(69).fill(byte);
afterEach(() => vi.restoreAllMocks());

describe("durable Winternitz browser delegate", () => {
	it("persists creation before exposing a handle and keeps secrets out of the credential", async () => {
		const f = fixture();
		const { key } = await f.create();
		expect(Object.keys(key).toSorted()).toEqual(["keyHandle", "publicKey"]);
		expect(f.records.get(key.keyHandle)?.initialPublicKey).toEqual(key.publicKey);
		await expect(
			createWinternitzDelegateCredential({
				store: {
					...f.store,
					create: async () => {
						throw new Error("disk failed");
					},
				},
				lock: f.lock,
			}),
		).rejects.toThrow("disk failed");
	});

	it("commits a burn and successor before raw signing then saves an independently verifiable proof", async () => {
		const f = fixture();
		const { key, signer } = await f.create();
		const rawSign = SecretKey.prototype.signAt;
		const spy = vi
			.spyOn(SecretKey.prototype, "signAt")
			.mockImplementation(function (this: SecretKey, leaf, digest, fill) {
				const record = f.records.get(key.keyHandle)!;
				expect(record.secret).toBeUndefined();
				expect(record.pending?.proof).toBeUndefined();
				expect(record.pending?.nextSecret.secrets.length).toBeGreaterThan(0);
				return rawSign.call(this, leaf, digest, fill);
			});
		const proof = await signer()(message(1));
		expect(proof).toHaveLength(890);
		expect(f.records.get(key.keyHandle)?.pending?.proof).toEqual(proof);
		const domain = new TextEncoder().encode("vegakey-winternitz-delegate-v1");
		const preimage = new Uint8Array(domain.length + 69 + 41);
		preimage.set(domain);
		preimage.set(message(1), domain.length);
		preimage.set(proof.subarray(0, 41), domain.length + 69);
		expect(() =>
			VerifyingKey.fromBytes(key.publicKey).verify(
				sha256(preimage),
				Signature.fromBytes(proof.subarray(41)),
			),
		).not.toThrow();
		expect(spy).toHaveBeenCalledOnce();
	});

	it("serializes two instances sharing storage, returns exact retry and refuses another message", async () => {
		const f = fixture();
		const { signer } = await f.create();
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		const first = signer(),
			stale = signer();
		const [proof, retry] = await Promise.all([first(message(1)), stale(message(1))]);
		expect(retry).toEqual(proof);
		await expect(stale(message(2))).rejects.toThrow("different message");
		expect(spy).toHaveBeenCalledOnce();
	});

	it("advances only after chain current equals the saved successor and retains history against rollback", async () => {
		const f = fixture();
		const { key, signer } = await f.create();
		const stale = signer();
		const proof = await stale(message(1));
		f.setChain(proof.slice(0, 41));
		const nextProof = await signer()(message(2));
		expect(nextProof).not.toEqual(proof);
		expect(f.records.get(key.keyHandle)?.history).toHaveLength(1);
		expect(f.records.get(key.keyHandle)?.initialPublicKey).toEqual(key.publicKey);
		f.setChain(key.publicKey);
		await expect(stale(message(3))).rejects.toThrow("Revoke this grant");
	});

	it("refuses a stale message after chain advancement without spending the successor", async () => {
		const f = fixture();
		const { key, signer } = await f.create();
		const proof = await signer()(message(1));
		f.setChain(proof.slice(0, 41));
		await expect(signer()(message(1))).rejects.toThrow("already advanced");
		expect(f.records.get(key.keyHandle)?.pending).toBeUndefined();
		expect(f.records.get(key.keyHandle)?.secret).toBeDefined();
	});

	it("never signs when reservation persistence fails", async () => {
		const f = fixture();
		const { signer } = await f.create();
		f.fail(1);
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		await expect(signer()(message(1))).rejects.toThrow("disk failed");
		expect(spy).not.toHaveBeenCalled();
	});

	it("burns permanently when proof persistence fails after raw signing", async () => {
		const f = fixture();
		const { signer } = await f.create();
		f.fail(2);
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		await expect(signer()(message(1))).rejects.toThrow("disk failed");
		await expect(signer()(message(1))).rejects.toThrow("Revoke this grant");
		await expect(signer()(message(2))).rejects.toThrow("Revoke this grant");
		expect(spy).toHaveBeenCalledOnce();
	});

	it("treats a lost reservation commit acknowledgement as burnt without raw signing", async () => {
		const f = fixture();
		const { key } = await f.create();
		const store = {
			...f.store,
			write: async (id: string, record: WinternitzDelegateRecord) => {
				await f.store.write(id, record);
				throw new Error("commit acknowledgement lost");
			},
		};
		const make = () =>
			createWinternitzDelegateSigner({
				...key,
				store,
				lock: f.lock,
				getCurrentPublicKey: async () => key.publicKey,
			});
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		await expect(make()(message(1))).rejects.toThrow("acknowledgement lost");
		await expect(make()(message(1))).rejects.toThrow("Revoke this grant");
		expect(spy).not.toHaveBeenCalled();
	});

	it("returns only the exact saved proof after a lost proof commit acknowledgement", async () => {
		const f = fixture();
		const { key } = await f.create();
		const store = {
			...f.store,
			write: async (id: string, record: WinternitzDelegateRecord) => {
				await f.store.write(id, record);
				if (record.pending?.proof) throw new Error("commit acknowledgement lost");
			},
		};
		const make = () =>
			createWinternitzDelegateSigner({
				...key,
				store,
				lock: f.lock,
				getCurrentPublicKey: async () => key.publicKey,
			});
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		await expect(make()(message(1))).rejects.toThrow("acknowledgement lost");
		expect(await make()(message(1))).toEqual(f.records.get(key.keyHandle)?.pending?.proof);
		await expect(make()(message(2))).rejects.toThrow("different message");
		expect(spy).toHaveBeenCalledOnce();
	});

	it("burns permanently on salt failure or crash after the reservation", async () => {
		const f = fixture();
		const { signer } = await f.create();
		const spy = vi.spyOn(SecretKey.prototype, "signAt").mockImplementation(() => {
			throw new Error("salt failed");
		});
		await expect(signer()(message(1))).rejects.toThrow("salt failed");
		await expect(signer()(message(1))).rejects.toThrow("Revoke this grant");
		expect(spy).toHaveBeenCalledOnce();
	});

	it("fails closed when aborted after burn and never enters raw signing", async () => {
		const f = fixture();
		const { signer } = await f.create();
		const abort = new AbortController();
		f.afterWrite(() => abort.abort());
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		await expect(signer()(message(1), abort.signal)).rejects.toThrow();
		await expect(signer()(message(1))).rejects.toThrow("Revoke this grant");
		expect(spy).not.toHaveBeenCalled();
	});

	it("can recover an exact committed proof after aborting before return", async () => {
		const f = fixture();
		const { key, signer } = await f.create();
		const abort = new AbortController();
		f.afterWrite(() => {
			if (f.records.get(key.keyHandle)?.pending?.proof) abort.abort();
		});
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		await expect(signer()(message(1), abort.signal)).rejects.toThrow();
		expect(await signer()(message(1))).toEqual(f.records.get(key.keyHandle)?.pending?.proof);
		expect(spy).toHaveBeenCalledOnce();
	});

	it("rejects missing, foreign or unknown chain state without fallback", async () => {
		const f = fixture();
		const { key, signer } = await f.create();
		f.setChain(new Uint8Array(41).fill(8));
		await expect(signer()(message(1))).rejects.toThrow("Revoke this grant");
		f.setChain(key.publicKey);
		f.records.get(key.keyHandle)!.keyHandle = "foreign";
		await expect(signer()(message(1))).rejects.toThrow("Revoke this grant");
		f.records.clear();
		await expect(signer()(message(1))).rejects.toThrow("Revoke this grant");
	});
});
