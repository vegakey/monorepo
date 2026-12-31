import { Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { decodePasskeyWalletState, PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import {
	assertPasskeyPrfBinding,
	createDelegateUnlock,
	createPasskeyWalletPrfRootCredential,
	createPasskeyWalletPrfRootSigner,
	getPasskeyPrfCapabilities,
	selectPasskeyPrfBinding,
	type DelegateUnlock,
	type PasskeyPrfBinding,
	type PasskeyWalletPrfRootAlgorithm,
	type PasskeyWalletPrfRootCredential,
	type PasskeyWalletPrfRootSigner,
} from "@vegakey/sdk/passkey-wallet/keys";
import {
	createPasskeyWalletClient,
	type PasskeyWalletClient,
	type PasskeyWalletTransactionIntent,
} from "@vegakey/sdk/passkey-wallet/client";
import { createPasskeyWalletSponsorshipProxy } from "@vegakey/sdk/passkey-wallet/sponsorship";
import { playgroundLocalnetEnabled } from "./localnet-config";
import {
	createLocalnetInitialFunding,
	type LocalnetInitialFundingRecord,
} from "./localnet-wallet-funding";

export type PrfRootAlgorithm = PasskeyWalletPrfRootAlgorithm;
export interface PrfRootConfiguration {
	programAddress: string;
	genesisHash: string;
	rpcPath: string;
	sponsorshipPath?: string;
}
/** These Ed25519 keys allocate the state account and pay local fees; neither is PQ authority. */
export interface PrfRootRecord {
	version: 1;
	origin: string;
	rpId: string;
	genesisHash: string;
	programAddress: string;
	algorithm: PrfRootAlgorithm;
	walletAddress: string;
	allocationSecret: Uint8Array;
	localPayerSecret: Uint8Array;
	binding: PasskeyPrfBinding;
	credential: PasskeyWalletPrfRootCredential;
}
interface Pending {
	signature: string;
	kind: "initialize" | "activate" | "transfer";
	lastValidBlockHeight: bigint;
	requiredCommitment: "confirmed" | "finalized";
	transaction: Uint8Array;
}
export interface PrfRootSnapshot {
	algorithm: PrfRootAlgorithm;
	walletAddress: string;
	vaultAddress: string;
	balance: bigint;
	state: "retained" | "active";
	pending: {
		signature: string;
		kind: Pending["kind"];
		status: "pending" | "confirmed" | "failed";
	} | null;
}
/** Writes acknowledge strict durable commits. Reads and writes own independent snapshots. */
export interface PrfRootStore {
	read(key: string): Promise<unknown>;
	add(key: string, value: unknown): Promise<void>;
	write(key: string, value: unknown): Promise<void>;
}
type RootClient = Pick<
	PasskeyWalletClient,
	| "walletStateAddress"
	| "vaultAddress"
	| "activate"
	| "getBalance"
	| "sendSol"
	| "reconcileTransaction"
> & {
	/** Read owned chain state and validate this client's immutable root binding. */
	readActive(): Promise<boolean>;
};
export interface PrfRootClientInput {
	config: PrfRootConfiguration;
	record: PrfRootRecord;
	signer: PasskeyWalletPrfRootSigner;
	check(): Promise<void>;
	/** Capture allocation too: the SDK action hook omits initialization transactions. */
	retainSigned(transaction: Uint8Array, conservativeExpiry: bigint): Promise<void>;
	beforeSubmit(intent: PasskeyWalletTransactionIntent): Promise<void>;
	beforeBroadcast(intent: Omit<PasskeyWalletTransactionIntent, "kind">): Promise<void>;
}
export interface PrfRootDependencies {
	enabled: boolean;
	context(): { origin: string; rpId: string };
	configuration(): Promise<PrfRootConfiguration>;
	genesis(config: PrfRootConfiguration): Promise<string>;
	store: PrfRootStore;
	lock<T>(name: string, signal: AbortSignal | undefined, action: () => Promise<T>): Promise<T>;
	capabilities: typeof getPasskeyPrfCapabilities;
	select(input: {
		origin: string;
		rpId: string;
		check(): Promise<void>;
		signal?: AbortSignal;
	}): Promise<PasskeyPrfBinding>;
	unlock(binding: PasskeyPrfBinding, scope: string, check: () => Promise<void>): DelegateUnlock;
	createCredential: typeof createPasskeyWalletPrfRootCredential;
	createSigner: typeof createPasskeyWalletPrfRootSigner;
	client(input: PrfRootClientInput): Promise<RootClient>;
	fundPayer(
		config: PrfRootConfiguration,
		record: PrfRootRecord,
		signal?: AbortSignal,
	): Promise<void>;
	fundVault(
		config: PrfRootConfiguration,
		record: PrfRootRecord,
		vault: string,
		signal?: AbortSignal,
	): Promise<void>;
}
const publicGeneses = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
export function validatePrfRootConfiguration(value: unknown): PrfRootConfiguration {
	if (!value || typeof value !== "object")
		throw new Error("The Localnet configuration is unavailable.");
	const config = value as PrfRootConfiguration;
	if (
		config.rpcPath !== "/__vegakey/localnet/rpc" ||
		(config.sponsorshipPath !== undefined &&
			config.sponsorshipPath !== "/__vegakey/localnet/sponsorship") ||
		typeof config.genesisHash !== "string" ||
		publicGeneses.has(config.genesisHash) ||
		new PublicKey(config.genesisHash).toBase58() !== config.genesisHash ||
		new PublicKey(config.programAddress).toBase58() !== config.programAddress
	)
		throw new Error("PRF root wallets require the configured Localnet deployment.");
	return {
		programAddress: config.programAddress,
		genesisHash: config.genesisHash,
		rpcPath: config.rpcPath,
		...(config.sponsorshipPath ? { sponsorshipPath: config.sponsorshipPath } : {}),
	};
}
function algorithm(value: unknown): asserts value is PrfRootAlgorithm {
	if (value !== PasskeyWalletAlgorithm.MlDsa44 && value !== PasskeyWalletAlgorithm.Falcon512)
		throw new Error("Choose ML-DSA-44 or Falcon-512 for the wallet root.");
}
const fingerprint = (value: unknown) =>
	JSON.stringify(value, (_key, item: unknown) =>
		item instanceof Uint8Array ? Array.from(item) : typeof item === "bigint" ? `${item}n` : item,
	);
const recordKey = (origin: string, signing: PrfRootAlgorithm) =>
	`root-v1:${JSON.stringify([origin, signing])}`;
const scopeFor = (
	record: Pick<
		PrfRootRecord,
		"origin" | "rpId" | "genesisHash" | "programAddress" | "walletAddress" | "algorithm"
	>,
) =>
	JSON.stringify([
		"playground-localnet-pq-root-v1",
		record.origin,
		record.rpId,
		record.genesisHash,
		record.programAddress,
		record.walletAddress,
		record.algorithm,
	]);
function pending(value: unknown): Pending | null {
	if (value === null || value === undefined) return null;
	const saved = value as Pending;
	if (
		!saved ||
		!["initialize", "activate", "transfer"].includes(saved.kind) ||
		!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(saved.signature) ||
		typeof saved.lastValidBlockHeight !== "bigint" ||
		saved.lastValidBlockHeight < 0n ||
		!(saved.transaction instanceof Uint8Array) ||
		(saved.requiredCommitment !== "confirmed" && saved.requiredCommitment !== "finalized")
	)
		throw new Error("The retained root transaction is invalid; its record was kept.");
	const transaction = VersionedTransaction.deserialize(saved.transaction);
	if (base58(transaction.signatures[0]!) !== saved.signature)
		throw new Error("The retained root transaction signature changed.");
	return saved;
}
function base58(bytes: Uint8Array): string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let value = 0n;
	for (const byte of bytes) value = value * 256n + BigInt(byte);
	let encoded = "";
	while (value) {
		encoded = alphabet[Number(value % 58n)] + encoded;
		value /= 58n;
	}
	for (const byte of bytes) {
		if (byte) break;
		encoded = `1${encoded}`;
	}
	return encoded;
}

export function createPrfRootWalletWorkbench(deps: PrfRootDependencies) {
	async function action<T>(
		signing: PrfRootAlgorithm,
		signal: AbortSignal | undefined,
		operation: (
			config: PrfRootConfiguration,
			key: string,
			check: () => Promise<void>,
		) => Promise<T>,
	) {
		if (!deps.enabled) throw new Error("Run just playground-localnet to use PRF root wallets.");
		algorithm(signing);
		const context = deps.context();
		return deps.lock(`vegakey-prf-root:${context.origin}:${signing}`, signal, async () => {
			const config = validatePrfRootConfiguration(await deps.configuration());
			const check = async () => {
				signal?.throwIfAborted();
				if (
					fingerprint(deps.context()) !== fingerprint(context) ||
					fingerprint(validatePrfRootConfiguration(await deps.configuration())) !==
						fingerprint(config) ||
					(await deps.genesis(config)) !== config.genesisHash
				)
					throw new Error(
						"The root wallet origin or Localnet deployment changed. Reopen the workbench.",
					);
				signal?.throwIfAborted();
			};
			await check();
			return operation(config, recordKey(context.origin, signing), check);
		});
	}
	async function open(
		config: PrfRootConfiguration,
		key: string,
		saved: unknown,
		signing: PrfRootAlgorithm,
		check: () => Promise<void>,
	) {
		const record = structuredClone(saved) as PrfRootRecord;
		const context = deps.context();
		if (
			!record ||
			record.version !== 1 ||
			record.algorithm !== signing ||
			record.origin !== context.origin ||
			record.rpId !== context.rpId ||
			record.genesisHash !== config.genesisHash ||
			record.programAddress !== config.programAddress ||
			!(record.allocationSecret instanceof Uint8Array) ||
			record.allocationSecret.length !== 64 ||
			!(record.localPayerSecret instanceof Uint8Array) ||
			record.localPayerSecret.length !== 64 ||
			(await Keypair.fromSecretKey(record.allocationSecret)).publicKey.toBase58() !==
				record.walletAddress ||
			record.credential?.algorithm !== signing
		)
			throw new Error("The saved root does not match this wallet or Localnet deployment.");
		assertPasskeyPrfBinding(record.binding, context);
		const expected = fingerprint(record);
		const custody = async () => {
			await check();
			if (fingerprint(await deps.store.read(key)) !== expected)
				throw new Error("The saved root custody changed. Reopen the workbench.");
		};
		const scope = scopeFor(record);
		const signer = deps.createSigner({
			credential: record.credential,
			scope,
			unlock: deps.unlock(record.binding, scope, custody),
			check: custody,
		});
		const pendingKey = `${key}:pending`;
		let client: RootClient;
		async function reconcile() {
			await custody();
			const retained = pending(await deps.store.read(pendingKey));
			if (!retained) return null;
			const status = await client.reconcileTransaction(retained);
			return { signature: retained.signature, kind: retained.kind, status };
		}
		async function retainSigned(transaction: Uint8Array, conservativeExpiry: bigint) {
			await custody();
			// Only confirmed allocation can advance to activation within this same explicit call.
			const old = await reconcile();
			if (old) {
				if (old.kind !== "initialize" || old.status !== "confirmed")
					throw new Error("Check the retained root transaction before continuing.");
				await deps.store.write(pendingKey, null);
			}
			const tx = VersionedTransaction.deserialize(transaction);
			await deps.store.write(pendingKey, {
				signature: base58(tx.signatures[0]!),
				kind: "initialize",
				lastValidBlockHeight: conservativeExpiry,
				requiredCommitment: "confirmed",
				transaction: transaction.slice(),
			} satisfies Pending);
		}
		client = await deps.client({
			config,
			record: structuredClone(record),
			signer,
			check: custody,
			retainSigned,
			beforeSubmit: async (intent) => {
				await custody();
				if (intent.kind !== "activate" && intent.kind !== "transfer")
					throw new Error("Only root activation and owner transfers are supported here.");
				const old = pending(await deps.store.read(pendingKey));
				if (old && old.signature !== intent.signature)
					throw new Error("The retained transaction changed before broadcast.");
				await deps.store.write(pendingKey, { ...intent, kind: intent.kind } satisfies Pending);
			},
			beforeBroadcast: async (intent) => {
				await custody();
				const retained = pending(await deps.store.read(pendingKey));
				if (
					!retained ||
					retained.signature !== intent.signature ||
					fingerprint(retained.transaction) !== fingerprint(intent.transaction)
				)
					throw new Error("The retained root transaction changed before broadcast.");
				// This also replaces the conservative allocation expiry with exact SDK metadata.
				const exact = {
					...retained,
					lastValidBlockHeight: intent.lastValidBlockHeight,
					requiredCommitment: intent.requiredCommitment,
				};
				await deps.store.write(pendingKey, exact);
				await custody();
				if (fingerprint(await deps.store.read(pendingKey)) !== fingerprint(exact))
					throw new Error("The retained root transaction changed before broadcast.");
			},
		});
		if (client.walletStateAddress !== record.walletAddress)
			throw new Error("The client selected a different root wallet.");
		async function snapshot(): Promise<PrfRootSnapshot> {
			await custody();
			return {
				algorithm: signing,
				walletAddress: client.walletStateAddress,
				vaultAddress: client.vaultAddress,
				balance: await client.getBalance(),
				state: (await client.readActive()) ? "active" : "retained",
				pending: await reconcile(),
			};
		}
		async function assertClear() {
			if (await reconcile())
				throw new Error(
					"Check and acknowledge the retained root transaction before signing again.",
				);
		}
		return { record, client, custody, snapshot, assertClear, pendingKey, reconcile };
	}
	return {
		refresh: (signing: PrfRootAlgorithm, signal?: AbortSignal) =>
			action(signing, signal, async (config, key, check) => {
				const saved = await deps.store.read(key);
				return saved === undefined || saved === null
					? null
					: (await open(config, key, saved, signing, check)).snapshot();
			}),
		createOrResume: (signing: PrfRootAlgorithm, signal?: AbortSignal) =>
			action(signing, signal, async (config, key, check) => {
				let saved = await deps.store.read(key);
				if (saved === undefined || saved === null) {
					if ((await deps.capabilities()).prf === "unsupported")
						throw new Error(
							"This browser reports WebAuthn PRF is unsupported. Use a PRF-capable browser.",
						);
					const empty = async () => {
						await check();
						if (await deps.store.read(key))
							throw new Error("A root wallet was created in another window.");
					};
					const context = deps.context();
					const binding = await deps.select({
						...context,
						check: empty,
						...(signal ? { signal } : {}),
					});
					await empty();
					assertPasskeyPrfBinding(binding, context);
					const wallet = await Keypair.generate();
					const payer = await Keypair.generate();
					const identity = {
						...context,
						genesisHash: config.genesisHash,
						programAddress: config.programAddress,
						walletAddress: wallet.publicKey.toBase58(),
						algorithm: signing,
					};
					const scope = scopeFor(identity);
					const credential = await deps.createCredential({
						algorithm: signing,
						scope,
						unlock: deps.unlock(binding, scope, empty),
						check: empty,
						...(signal ? { signal } : {}),
					});
					await empty();
					saved = {
						version: 1,
						...identity,
						allocationSecret: wallet.secretKey,
						localPayerSecret: payer.secretKey,
						binding,
						credential,
					} satisfies PrfRootRecord;
					await deps.store.add(key, saved);
				}
				const root = await open(config, key, saved, signing, check);
				await root.assertClear();
				await deps.fundPayer(config, root.record, signal);
				await root.custody();
				const signature = await root.client.activate(signal);
				signal?.throwIfAborted();
				if (signature) {
					const retained = pending(await deps.store.read(root.pendingKey));
					if (!retained || retained.signature !== signature)
						throw new Error("Activation did not match its durable transaction.");
					await deps.store.write(root.pendingKey, null);
				}
				return root.snapshot();
			}),
		transfer: (
			signing: PrfRootAlgorithm,
			supplied: { recipient: string; amount: string },
			signal?: AbortSignal,
		) => {
			const input = { recipient: supplied.recipient, amount: supplied.amount };
			return action(signing, signal, async (config, key, check) => {
				if (
					new PublicKey(input.recipient).toBase58() !== input.recipient ||
					!/^(0|[1-9]\d*)(\.\d{1,9})?$/.test(input.amount) ||
					!/[1-9]/.test(input.amount)
				)
					throw new Error("Enter a valid recipient and positive SOL amount.");
				const root = await open(config, key, await deps.store.read(key), signing, check);
				await root.assertClear();
				if (!(await root.client.readActive()))
					throw new Error("Resume activation before sending a root transaction.");
				await root.custody();
				const signature = await root.client.sendSol({ ...input, signal });
				signal?.throwIfAborted();
				const retained = pending(await deps.store.read(root.pendingKey));
				if (!retained || retained.signature !== signature)
					throw new Error("The owner transfer did not match its durable transaction.");
				await deps.store.write(root.pendingKey, null);
				return { signature, snapshot: await root.snapshot() };
			});
		},
		acknowledge: (signing: PrfRootAlgorithm, signature: string, signal?: AbortSignal) =>
			action(signing, signal, async (config, key, check) => {
				const root = await open(config, key, await deps.store.read(key), signing, check);
				const result = await root.reconcile();
				if (!result || result.signature !== signature || result.status === "pending")
					throw new Error("The transaction is still pending or changed; its record was kept.");
				signal?.throwIfAborted();
				await deps.store.write(root.pendingKey, null);
				return root.snapshot();
			}),
		fund: (signing: PrfRootAlgorithm, signal?: AbortSignal) =>
			action(signing, signal, async (config, key, check) => {
				const root = await open(config, key, await deps.store.read(key), signing, check);
				await root.assertClear();
				await deps.fundVault(config, root.record, root.client.vaultAddress, signal);
				return root.snapshot();
			}),
	};
}
export type PrfRootWalletWorkbench = ReturnType<typeof createPrfRootWalletWorkbench>;

async function accessPrfRootStore(
	key: string,
	operation: "read" | "add" | "write",
	supplied?: unknown,
) {
	const value = structuredClone(supplied);
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open("vegakey-playground-prf-roots", 1);
		let unavailable = false;
		request.addEventListener("upgradeneeded", () => request.result.createObjectStore("roots"), {
			once: true,
		});
		request.addEventListener(
			"success",
			() => {
				if (unavailable) request.result.close();
				else resolve(request.result);
			},
			{ once: true },
		);
		request.addEventListener("error", () => reject(request.error), { once: true });
		request.addEventListener(
			"blocked",
			() => {
				unavailable = true;
				reject(new Error("Close other tabs to open root wallet storage."));
			},
			{ once: true },
		);
	});
	try {
		return await new Promise<unknown>((resolve, reject) => {
			const tx = database.transaction("roots", operation === "read" ? "readonly" : "readwrite", {
				durability: "strict",
			});
			let result: unknown;
			tx.addEventListener("complete", () => resolve(result), { once: true });
			const failed = () => reject(tx.error ?? new Error("Root wallet storage did not commit."));
			tx.addEventListener("abort", failed, { once: true });
			tx.addEventListener("error", failed, { once: true });
			if (operation !== "read" && tx.durability !== "strict") {
				tx.abort();
				return;
			}
			const store = tx.objectStore("roots");
			const request =
				operation === "read"
					? store.get(key)
					: operation === "add"
						? store.add(value, key)
						: store.put(value, key);
			request.addEventListener(
				"success",
				() => {
					result = request.result;
				},
				{ once: true },
			);
		});
	} finally {
		database.close();
	}
}
export function createIndexedDBPrfRootStore(): PrfRootStore {
	return {
		read: (key) => accessPrfRootStore(key, "read"),
		add: async (key, value) => {
			await accessPrfRootStore(key, "add", value);
		},
		write: async (key, value) => {
			await accessPrfRootStore(key, "write", value);
		},
	};
}

let workbench: PrfRootWalletWorkbench | undefined;
export function getPrfRootWalletWorkbench(): PrfRootWalletWorkbench {
	return (workbench ??= createBrowserWorkbench());
}
function createBrowserWorkbench() {
	const store = createIndexedDBPrfRootStore();
	async function fund(
		config: PrfRootConfiguration,
		address: PublicKey,
		key: string,
		amount: number,
		signal?: AbortSignal,
	) {
		const connection = rpc(config);
		const funding = createLocalnetInitialFunding(
			{
				read: async () => (await store.read(key)) as LocalnetInitialFundingRecord | undefined,
				write: (record) => store.write(key, record),
			},
			{
				walletExists: async () => false,
				getBalance: () => connection.getBalance(address),
				requestAirdrop: () => connection.requestAirdrop(address, amount),
				getStatus: async (signature) => {
					const status = (
						await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })
					).value[0];
					return status?.confirmationStatus === "confirmed" ||
						status?.confirmationStatus === "finalized"
						? status.err
							? "failed"
							: "confirmed"
						: "pending";
				},
			},
		);
		signal?.throwIfAborted();
		await funding.prepare();
		await funding.fund();
		signal?.throwIfAborted();
	}
	return createPrfRootWalletWorkbench({
		enabled: playgroundLocalnetEnabled,
		context: () => ({ origin: location.origin, rpId: location.hostname }),
		configuration: async () => {
			const response = await fetch("/__vegakey/localnet/config", {
				cache: "no-store",
				signal: AbortSignal.timeout(5000),
			});
			if (!response.ok)
				throw new Error("Run just playground-localnet to start the local deployment.");
			return validatePrfRootConfiguration(await response.json());
		},
		genesis: (config) => rpc(config).getGenesisHash(),
		store,
		lock: async (name, signal, action) => {
			if (!navigator.locks) throw new Error("PRF root wallets require browser Web Locks.");
			return navigator.locks.request(
				name,
				{ mode: "exclusive", ...(signal ? { signal } : {}) },
				action,
			);
		},
		capabilities: getPasskeyPrfCapabilities,
		select: (input) => selectPasskeyPrfBinding({ ...input, credentials: navigator.credentials }),
		unlock: (binding, scope, check) =>
			createDelegateUnlock({
				...binding,
				scope,
				credentials: navigator.credentials,
				check,
				beforePrompt: check,
				afterPrompt: check,
			}),
		createCredential: createPasskeyWalletPrfRootCredential,
		createSigner: createPasskeyWalletPrfRootSigner,
		client: async ({
			config,
			record,
			signer,
			check,
			beforeSubmit,
			beforeBroadcast,
			retainSigned,
		}) => {
			const connection = rpc(config);
			const payer = await Keypair.fromSecretKey(record.localPayerSecret);
			const remote = config.sponsorshipPath
				? await createPasskeyWalletSponsorshipProxy({
						network: "localnet",
						url: new URL(config.sponsorshipPath, location.origin).href,
					})
				: undefined;
			const domain = new Uint8Array(
				await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scopeFor(record))),
			);
			const client = await createPasskeyWalletClient({
				rpcUrl: new URL(config.rpcPath, location.origin).href,
				transactionVersion: 1,
				programAddress: config.programAddress,
				genesisHash: config.genesisHash,
				wallet: await Keypair.fromSecretKey(record.allocationSecret),
				domain,
				rpId: record.rpId,
				origin: record.origin,
				...signer,
				sponsor: {
					address: remote?.address ?? payer.publicKey.toBase58(),
					signTransaction: async (wire, signal) => {
						await check();
						const expiry = (await connection.getBlockHeight("confirmed")) + 300n;
						let signed: Uint8Array;
						if (remote) signed = await remote.signTransaction(wire, signal);
						else {
							const transaction = VersionedTransaction.deserialize(wire);
							await transaction.sign([payer]);
							signed = transaction.serialize();
						}
						await retainSigned(signed, expiry);
						return signed;
					},
				},
				beforeTransactionSubmit: beforeSubmit,
				beforeTransactionSend: beforeBroadcast,
			});
			return {
				...client,
				readActive: async () => {
					await check();
					const info = await connection.getAccountInfo(
						new PublicKey(record.walletAddress),
						"confirmed",
					);
					if (!info) return false;
					if (info.owner.toBase58() !== config.programAddress)
						throw new Error("The root wallet state has an unexpected owner.");
					// getWalletState validates the SDK's pinned algorithm, root identity, domain, RP and origins.
					await client.getWalletState();
					await check();
					return decodePasskeyWalletState(info.data).activated;
				},
			};
		},
		fundPayer: async (config, record, signal) => {
			if (config.sponsorshipPath) return;
			const address = (await Keypair.fromSecretKey(record.localPayerSecret)).publicKey;
			if ((await rpc(config).getBalance(address)) >= 1_000_000_000n) return;
			await fund(config, address, `payer-funding:${scopeFor(record)}`, 1_000_000_000, signal);
		},
		fundVault: async (config, record, vault, signal) =>
			fund(
				config,
				new PublicKey(vault),
				`vault-funding:${scopeFor(record)}`,
				1_000_000_000,
				signal,
			),
	});
}
function rpc(config: PrfRootConfiguration) {
	return new Connection(new URL(config.rpcPath, location.origin).href, "confirmed");
}
