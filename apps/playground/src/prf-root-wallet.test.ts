// @vitest-environment node
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { describe, expect, it, vi } from "vitest";
import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import {
	createPasskeyWalletPrfRootCredential,
	createPasskeyWalletPrfRootSigner,
} from "@vegakey/sdk/passkey-wallet/keys";
import {
	createPrfRootWalletWorkbench,
	validatePrfRootConfiguration,
	type PrfRootAlgorithm,
	type PrfRootClientInput,
	type PrfRootDependencies,
	type PrfRootRecord,
} from "./prf-root-wallet";

const address = (value: number) => new PublicKey(new Uint8Array(32).fill(value)).toBase58();
const config = {
	programAddress: address(1),
	genesisHash: address(2),
	rpcPath: "/__vegakey/localnet/rpc",
};
const context = { origin: "https://vegakey.test", rpId: "vegakey.test" };
const transfer = { recipient: address(7), amount: "0.001" };
const assertion = new Uint8Array(69).fill(9);
const signing = PasskeyWalletAlgorithm.MlDsa44;

async function fixture() {
	const values = new Map<string, unknown>();
	const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
		"encrypt",
		"decrypt",
	]);
	const events: string[] = [];
	let active = false;
	let unknown = false;
	let initialize = false;
	let chain: string = config.genesisHash;
	let afterUnlock: (() => void) | undefined;
	let afterBroadcast: (() => void) | undefined;
	let beforeBroadcast: (() => void) | undefined;
	let outcome: "pending" | "confirmed" | "failed" = "confirmed";
	let signed = 0;
	const proofs: { signature: Uint8Array; publicKey: Uint8Array; algorithm: PrfRootAlgorithm }[] =
		[];
	const save = (name: string, value: unknown) => values.set(name, structuredClone(value));
	const store = {
		read: vi.fn(async (name: string) => structuredClone(values.get(name))),
		add: vi.fn(async (name: string, value: unknown) => {
			if (values.has(name)) throw new Error("duplicate");
			save(name, value);
			events.push("persist-root");
		}),
		write: vi.fn(async (name: string, value: unknown) => {
			save(name, value);
			if (name.endsWith(":pending") && value) events.push("persist-transaction");
		}),
	};
	async function transaction(
		input: PrfRootClientInput,
		kind: "initialize" | "activate" | "transfer",
		signal?: AbortSignal,
	) {
		if (kind !== "initialize") {
			const proof = await input.signer.signAssertion(assertion, signal);
			proofs.push({
				signature: proof,
				publicKey: input.signer.publicKey,
				algorithm: input.signer.algorithm,
			});
		}
		const payer = await Keypair.fromSecretKey(input.record.localPayerSecret);
		const wire = new VersionedTransaction(
			new TransactionMessage({
				payerKey: payer.publicKey,
				recentBlockhash: address(++signed + 10) as unknown as TransactionMessage["recentBlockhash"],
				instructions: [],
			}).compileToV1Message(),
		);
		await wire.sign([payer]);
		const bytes = wire.serialize();
		await input.retainSigned(bytes, 400n);
		// The pre-broadcast hook supplies the exact SDK signature and expiry metadata.
		const saved = [...values.entries()].find(([name]) => name.endsWith(":pending"))![1] as {
			signature: string;
		};
		if (kind !== "initialize")
			await input.beforeSubmit({
				signature: saved.signature,
				kind,
				lastValidBlockHeight: 100n,
				requiredCommitment: "confirmed",
				transaction: bytes,
			});
		beforeBroadcast?.();
		await input.beforeBroadcast({
			signature: saved.signature,
			lastValidBlockHeight: 100n,
			requiredCommitment: "confirmed",
			transaction: bytes,
		});
		events.push("broadcast");
		afterBroadcast?.();
		if (unknown) throw new Error("unknown broadcast");
		signal?.throwIfAborted();
		return saved.signature;
	}
	const deps: PrfRootDependencies = {
		enabled: true,
		context: () => ({ ...context }),
		configuration: vi.fn(async () => ({ ...config })),
		genesis: vi.fn(async () => chain),
		store,
		lock: vi.fn(async (_name, signal, action) => {
			signal?.throwIfAborted();
			return action();
		}),
		capabilities: vi.fn<PrfRootDependencies["capabilities"]>(async () => ({
			prf: "supported",
			hybridTransport: "unknown",
			passkeyPlatformAuthenticator: "unknown",
		})),
		select: vi.fn<PrfRootDependencies["select"]>(async ({ check }) => {
			await check();
			events.push("select-existing");
			return { version: 1, credentialId: "AQ", ...context };
		}),
		unlock: (_binding, _scope, check) => async (_protection, signal) => {
			await check();
			events.push("unlock");
			afterUnlock?.();
			signal?.throwIfAborted();
			await check();
			return key;
		},
		createCredential: vi.fn(createPasskeyWalletPrfRootCredential),
		createSigner: createPasskeyWalletPrfRootSigner,
		client: vi.fn(async (input) => {
			expect(
				[...values.values()].some(
					(value) => (value as Partial<PrfRootRecord>)?.credential?.purpose === "wallet-root",
				),
			).toBe(true);
			events.push("client");
			return {
				walletStateAddress: input.record.walletAddress,
				vaultAddress: address(4),
				getBalance: async () => 2_000_000_000n,
				readActive: async () => active,
				activate: async (signal?: AbortSignal) => {
					if (active) return undefined;
					if (initialize) await transaction(input, "initialize", signal);
					const signature = await transaction(input, "activate", signal);
					active = true;
					return signature;
				},
				sendSol: vi.fn(async ({ recipient, amount, signal }) => {
					expect({ recipient, amount }).toEqual(transfer);
					return transaction(input, "transfer", signal);
				}),
				reconcileTransaction: async () => outcome,
			};
		}),
		fundPayer: vi.fn(async () => {
			events.push("fund-payer");
		}),
		fundVault: vi.fn(async () => {}),
	};
	return {
		deps,
		values,
		events,
		proofs,
		api: createPrfRootWalletWorkbench(deps),
		setChain: (value: string) => {
			chain = value;
		},
		unknown: (value = true) => {
			unknown = value;
		},
		initialization: () => {
			initialize = true;
		},
		outcome: (value: typeof outcome) => {
			outcome = value;
		},
		afterUnlock: (action: () => void) => {
			afterUnlock = action;
		},
		afterBroadcast: (action: () => void) => {
			afterBroadcast = action;
		},
		beforeBroadcast: (action: () => void) => {
			beforeBroadcast = action;
		},
		record: () =>
			[...values.entries()].find(
				([name]) => !name.endsWith(":active") && !name.endsWith(":pending"),
			)![1] as PrfRootRecord,
	};
}

describe("standalone Localnet PRF PQ root wallet", () => {
	it.each([PasskeyWalletAlgorithm.MlDsa44, PasskeyWalletAlgorithm.Falcon512] as const)(
		"persists encrypted %s authority before client creation and resumes the same wallet",
		async (scheme) => {
			const f = await fixture();
			const created = await f.api.createOrResume(scheme);
			const record = f.record();
			expect(Object.keys(record).toSorted()).toEqual(
				[
					"version",
					"origin",
					"rpId",
					"genesisHash",
					"programAddress",
					"algorithm",
					"walletAddress",
					"allocationSecret",
					"localPayerSecret",
					"binding",
					"credential",
				].toSorted(),
			);
			expect(Object.keys(record.credential)).not.toContain("secretKey");
			expect(record.credential.encryptedSecretKey.ciphertext.length).toBeGreaterThan(16);
			expect(record.credential.purpose).toBe("wallet-root");
			expect(f.events.indexOf("persist-root")).toBeLessThan(f.events.indexOf("client"));
			expect(f.events.indexOf("persist-root")).toBeLessThan(f.events.indexOf("fund-payer"));
			expect(f.events.indexOf("persist-transaction")).toBeLessThan(f.events.indexOf("broadcast"));
			const restored = createPrfRootWalletWorkbench(f.deps);
			expect(await restored.refresh(scheme)).toMatchObject({
				walletAddress: created.walletAddress,
				state: "active",
			});
			const resumed = await restored.createOrResume(scheme);
			expect(resumed.walletAddress).toBe(created.walletAddress);
			expect(f.deps.select).toHaveBeenCalledTimes(1);
			expect(f.deps.createCredential).toHaveBeenCalledTimes(1);
			await restored.transfer(scheme, transfer);
			const implementation = scheme === signing ? ml_dsa44 : falcon512padded;
			expect(f.proofs).toHaveLength(2);
			for (const proof of f.proofs)
				expect(implementation.verify(proof.signature, assertion, proof.publicKey)).toBe(true);
			// The only client authority is the root signer; no grant/delegate API is supplied.
			expect(await restored.refresh(scheme)).toMatchObject({ pending: null });
		},
	);
	it("rejects false PRF before selecting a credential or generating a PQ root", async () => {
		const f = await fixture();
		f.deps.capabilities = vi.fn<PrfRootDependencies["capabilities"]>(async () => ({
			prf: "unsupported",
			hybridTransport: "unknown",
			passkeyPlatformAuthenticator: "unknown",
		}));
		await expect(f.api.createOrResume(signing)).rejects.toThrow(/unsupported/);
		expect(f.deps.select).not.toHaveBeenCalled();
		expect(f.deps.createCredential).not.toHaveBeenCalled();
		expect(f.deps.client).not.toHaveBeenCalled();
	});
	it("rejects chain mismatch before any selection prompt and saved binding mismatch before unlock", async () => {
		const f = await fixture();
		f.setChain(address(3));
		await expect(f.api.createOrResume(signing)).rejects.toThrow(/deployment changed/);
		expect(f.deps.select).not.toHaveBeenCalled();
		f.setChain(config.genesisHash);
		await f.api.createOrResume(signing);
		const record = f.record();
		record.binding = { ...record.binding, rpId: "other.test" };
		f.events.length = 0;
		await expect(f.api.transfer(signing, transfer)).rejects.toThrow(/relying party/);
		expect(f.events).not.toContain("unlock");
	});
	it("rejects custody or chain changes during unlock before persisting or broadcasting owner intent", async () => {
		const f = await fixture();
		await f.api.createOrResume(signing);
		f.events.length = 0;
		f.afterUnlock(() => f.setChain(address(5)));
		await expect(f.api.transfer(signing, transfer)).rejects.toThrow(/deployment changed/);
		expect(f.events).not.toContain("broadcast");
		expect(f.events).not.toContain("persist-transaction");
	});
	it("retains unknown transactions across reload and blocks duplicate prompts until terminal acknowledgement", async () => {
		const f = await fixture();
		await f.api.createOrResume(signing);
		f.unknown();
		f.outcome("pending");
		await expect(f.api.transfer(signing, transfer)).rejects.toThrow(/unknown broadcast/);
		const reload = createPrfRootWalletWorkbench(f.deps);
		const pending = (await reload.refresh(signing))!.pending!;
		expect(pending).toMatchObject({ kind: "transfer", status: "pending" });
		f.events.length = 0;
		await expect(reload.transfer(signing, transfer)).rejects.toThrow(/retained root transaction/);
		expect(f.events).not.toContain("unlock");
		await expect(reload.acknowledge(signing, pending.signature)).rejects.toThrow(/still pending/);
		f.outcome("confirmed");
		expect(await reload.acknowledge(signing, pending.signature)).toMatchObject({ pending: null });
		expect(f.events).not.toContain("broadcast");
	});
	it("keeps encrypted creation when activation prompt is cancelled and resumes without another credential selection", async () => {
		const f = await fixture();
		let unlocks = 0;
		f.afterUnlock(() => {
			if (++unlocks === 2) throw new DOMException("cancel", "AbortError");
		});
		await expect(f.api.createOrResume(signing)).rejects.toThrow("cancel");
		const wallet = f.record().walletAddress;
		expect(f.events).not.toContain("broadcast");
		f.afterUnlock(() => {});
		expect(await createPrfRootWalletWorkbench(f.deps).createOrResume(signing)).toMatchObject({
			walletAddress: wallet,
			state: "active",
		});
		expect(f.deps.select).toHaveBeenCalledTimes(1);
	});
	it("retains a transaction cancelled after broadcast and reconciles it without signing again", async () => {
		const f = await fixture();
		await f.api.createOrResume(signing);
		const controller = new AbortController();
		f.afterBroadcast(() =>
			controller.abort(new DOMException("cancel after broadcast", "AbortError")),
		);
		await expect(f.api.transfer(signing, transfer, controller.signal)).rejects.toThrow(
			"cancel after broadcast",
		);
		const retained = (await createPrfRootWalletWorkbench(f.deps).refresh(signing))!.pending!;
		expect(retained).toMatchObject({ kind: "transfer", status: "confirmed" });
		const proofs = f.proofs.length;
		await f.api.acknowledge(signing, retained.signature);
		expect(f.proofs).toHaveLength(proofs);
		expect((await f.api.refresh(signing))!.pending).toBeNull();
	});
	it.each(["root", "intent"])(
		"rechecks %s custody after simulation and before owner broadcast",
		async (target) => {
			const f = await fixture();
			await f.api.createOrResume(signing);
			f.events.length = 0;
			f.beforeBroadcast(() => {
				if (target === "root") f.record().binding = { ...f.record().binding, credentialId: "Ag" };
				else f.values.set([...f.values.keys()].find((name) => name.endsWith(":pending"))!, null);
			});
			await expect(f.api.transfer(signing, transfer)).rejects.toThrow(/changed/);
			expect(f.events).not.toContain("broadcast");
		},
	);
	it("journals allocation before the SDK action hook and refines its exact expiry before broadcast", async () => {
		const f = await fixture();
		f.initialization();
		f.unknown();
		f.outcome("pending");
		await expect(f.api.createOrResume(signing)).rejects.toThrow("unknown broadcast");
		const value = [...f.values.entries()].find(([name]) => name.endsWith(":pending"))![1];
		expect(value).toMatchObject({ kind: "initialize", lastValidBlockHeight: 100n });
		const reload = createPrfRootWalletWorkbench(f.deps);
		const retained = (await reload.refresh(signing))!.pending!;
		expect(retained).toMatchObject({ kind: "initialize", status: "pending" });
		expect(f.events.indexOf("persist-transaction")).toBeLessThan(f.events.indexOf("broadcast"));
		const prompts = f.events.filter((event) => event === "unlock").length;
		const broadcasts = f.events.filter((event) => event === "broadcast").length;
		await expect(reload.createOrResume(signing)).rejects.toThrow(/retained root transaction/);
		await expect(reload.acknowledge(signing, retained.signature)).rejects.toThrow(/still pending/);
		f.outcome("confirmed");
		expect(await reload.acknowledge(signing, retained.signature)).toMatchObject({
			pending: null,
			state: "retained",
		});
		expect(f.events.filter((event) => event === "unlock")).toHaveLength(prompts);
		expect(f.events.filter((event) => event === "broadcast")).toHaveLength(broadcasts);
		expect(f.deps.createCredential).toHaveBeenCalledTimes(1);
	});
	it("checks custody immediately before allocation broadcast even without an SDK action hook", async () => {
		const f = await fixture();
		f.initialization();
		f.beforeBroadcast(() => {
			f.record().binding = { ...f.record().binding, credentialId: "Ag" };
		});
		await expect(f.api.createOrResume(signing)).rejects.toThrow(/custody changed/);
		expect(f.events).not.toContain("broadcast");
	});
	it("does no payer funding on reload or owner transfers and rejects non-local/public configurations", async () => {
		const f = await fixture();
		await f.api.createOrResume(signing);
		vi.mocked(f.deps.fundPayer).mockClear();
		await f.api.refresh(signing);
		await f.api.transfer(signing, transfer);
		expect(f.deps.fundPayer).not.toHaveBeenCalled();
		for (const value of [
			{ ...config, rpcPath: "https://remote.test" },
			{ ...config, genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" },
		])
			expect(() => validatePrfRootConfiguration(value)).toThrow();
		f.deps.enabled = false;
		await expect(f.api.refresh(signing)).rejects.toThrow(/just playground-localnet/);
	});
});
