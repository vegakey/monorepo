import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { withFetchProperties } from "./fetch-transport";
import {
	createPasskeyWalletClient,
	type PasskeyWalletClient,
} from "@vegakey/sdk/passkey-wallet/client";
import { createPasskeyWalletSponsorshipProxy } from "@vegakey/sdk/passkey-wallet/sponsorship";
import {
	decodePasskeyWalletPermissionPolicy,
	encodePasskeyWalletPermissionPolicy,
	type PasskeyWalletPermissionPolicyV3,
} from "@vegakey/sdk/passkey-wallet";
import type { VegakeyDevnetWallet } from "@vegakey/widget";
import { playgroundLocalnetEnabled } from "./localnet-config";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";
import {
	createIndexedDBInitialFundingStore,
	createLocalnetInitialFunding,
	localnetInitialFundingStorageKey,
} from "./localnet-wallet-funding";
import {
	localnetApprovalRequest,
	localnetDelegateStorageKey,
	localnetNativePolicy,
	localnetNativeSession,
	matchesLocalnetSession,
	validateLocalnetApprovalRequest,
	type LocalnetApprovalRequest,
	type LocalnetSessionSnapshot,
} from "./localnet-session-policy";
import {
	createIndexedDBTransactionStore,
	createLocalnetTransactionJournal,
	localnetTransactionStorageKey,
	type LocalnetPendingTransaction,
} from "./localnet-transaction-journal";

export type { LocalnetApprovalRequest } from "./localnet-session-policy";
export type { LocalnetPendingTransaction } from "./localnet-transaction-journal";

export interface LocalnetApprovalWallet extends VegakeyDevnetWallet {
	getSession(signal?: AbortSignal): Promise<LocalnetSessionSnapshot>;
	getApprovalRequest(signal?: AbortSignal): Promise<LocalnetApprovalRequest>;
	/** The host must verify its request-bound browser assertion before calling this software root. */
	approveSession(request: LocalnetApprovalRequest, signal?: AbortSignal): Promise<void>;
	restoreSession(signal?: AbortSignal): Promise<boolean>;
	revokeSession(signal?: AbortSignal): Promise<void>;
	getPendingTransaction(signal?: AbortSignal): Promise<LocalnetPendingTransaction | null>;
	acknowledgeTransaction(signature: string, signal?: AbortSignal): Promise<void>;
}

type Configuration = {
	programAddress: string;
	genesisHash: string;
	rpcPath: string;
	sponsorshipPath?: string;
};
const DATABASE = "vegakey-playground-localnet";
const STORE = "credentials";
const PUBLIC_NETWORKS = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
let initialization: Promise<LocalnetApprovalWallet> | undefined;

/** Software ML-DSA keys exercise the real program only on an explicit local Surfnet. */
export function getPlaygroundLocalnetWallet(): Promise<LocalnetApprovalWallet> {
	if (!playgroundLocalnetEnabled)
		return Promise.reject(new Error("Start just playground-localnet to use Surfpool."));
	initialization ??= initialize().catch((error: unknown) => {
		initialization = undefined;
		throw error;
	});
	return initialization;
}

async function initialize(): Promise<LocalnetApprovalWallet> {
	const response = await fetch("/__vegakey/localnet/config", {
		cache: "no-store",
		signal: AbortSignal.timeout(5000),
	});
	if (!response.ok) throw new Error("Start just program-localnet, then reopen the wallet.");
	const config = (await response.json()) as Configuration;
	if (
		config.rpcPath !== "/__vegakey/localnet/rpc" ||
		(config.sponsorshipPath !== undefined &&
			config.sponsorshipPath !== "/__vegakey/localnet/sponsorship") ||
		typeof config.genesisHash !== "string" ||
		PUBLIC_NETWORKS.has(config.genesisHash)
	) {
		throw new Error("The local wallet requires an offline Surfpool network.");
	}
	if (
		new PublicKey(config.programAddress).toBase58() !== config.programAddress ||
		new PublicKey(config.genesisHash).toBase58() !== config.genesisHash
	) {
		throw new Error("The local program configuration contains an invalid address.");
	}
	if (!navigator.locks)
		throw new Error("Use a browser with Web Locks support for the local wallet.");
	const lockName = `vegakey-localnet:${config.programAddress}`;
	let fundInBackground: (() => Promise<void>) | undefined;
	const adapter = await navigator.locks.request(lockName, async () => {
		const secret = await loadCredentials(config, !config.sponsorshipPath);
		const localPayerSecret = secret.slice(0, 64);
		const payer = config.sponsorshipPath
			? undefined
			: await Keypair.fromSecretKey(
					localPayerSecret.some((byte) => byte !== 0)
						? localPayerSecret
						: await loadDelegate(`payer:${config.programAddress}`),
				);
		const wallet = await Keypair.fromSecretKey(secret.slice(64, 128));
		const sponsor = config.sponsorshipPath
			? await createPasskeyWalletSponsorshipProxy({
					network: "localnet",
					url: new URL(config.sponsorshipPath, location.origin).href,
				})
			: undefined;
		const keys = ml_dsa44.keygen(secret.slice(128));
		const rpcUrl = new URL(config.rpcPath, location.origin).href;
		const connection = new Connection(rpcUrl, {
			commitment: "confirmed",
			disableRetryOnRateLimit: true,
			fetch: withFetchProperties((url, options) =>
				fetch(url, {
					...options,
					signal: options?.signal
						? AbortSignal.any([options.signal, AbortSignal.timeout(15000)])
						: AbortSignal.timeout(15000),
				}),
			),
		});
		async function fundPayer(signal?: AbortSignal): Promise<void> {
			signal?.throwIfAborted();
			if (!payer) return;
			const balance = await connection.getBalance(payer.publicKey);
			signal?.throwIfAborted();
			if (balance >= 1_000_000_000n) return;
			signal?.throwIfAborted();
			const signature = await connection.requestAirdrop(payer.publicKey, 5_000_000_000);
			const deadline = Date.now() + 15000;
			while (Date.now() < deadline) {
				const status = (await connection.getSignatureStatuses([signature])).value[0];
				if (status?.err) throw new Error(`Local payer funding failed: ${signature}.`);
				if (
					status?.confirmationStatus === "confirmed" ||
					status?.confirmationStatus === "finalized"
				) {
					signal?.throwIfAborted();
					return;
				}
				await new Promise<void>((resolve) => setTimeout(resolve, 250));
			}
			throw new Error(`Local payer funding is pending: ${signature}. Check it before retrying.`);
		}
		const domain = new Uint8Array(
			await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(`vegakey-localnet-v1:${location.origin}:${config.programAddress}`),
			),
		);
		const journal = createLocalnetTransactionJournal(
			createIndexedDBTransactionStore(
				openCredentialsDatabase,
				STORE,
				localnetTransactionStorageKey(
					location.origin,
					config.genesisHash,
					config.programAddress,
					wallet.publicKey.toBase58(),
				),
			),
			(input) => client.reconcileTransaction(input),
		);
		const client: PasskeyWalletClient = await createPasskeyWalletClient({
			rpcUrl,
			transactionVersion: 1,
			programAddress: config.programAddress,
			genesisHash: config.genesisHash,
			...(sponsor ? { sponsor } : { payer: payer! }),
			wallet,
			domain,
			rpId: location.hostname,
			origin: location.origin,
			publicKey: keys.publicKey,
			beforeTransactionSubmit: async (intent) => {
				if (
					intent.kind !== "activate" &&
					intent.kind !== "enrollScopedSigner" &&
					intent.kind !== "revokeScopedSigners" &&
					intent.kind !== "execute"
				)
					throw new Error("This wallet does not support the requested transaction.");
				await journal.beforeSubmit({
					signature: intent.signature,
					kind: intent.kind,
					lastValidBlockHeight: intent.lastValidBlockHeight,
					requiredCommitment: intent.requiredCommitment,
				});
			},
			signAssertion: async (message, signal) => {
				signal?.throwIfAborted();
				return ml_dsa44.sign(message, keys.secretKey);
			},
		});
		const initialFunding = createLocalnetInitialFunding(
			createIndexedDBInitialFundingStore(
				openCredentialsDatabase,
				STORE,
				localnetInitialFundingStorageKey(
					location.origin,
					config.genesisHash,
					config.programAddress,
					client.walletStateAddress,
				),
			),
			{
				walletExists: async () => (await connection.getAccountInfo(wallet.publicKey)) !== null,
				getBalance: () => connection.getBalance(new PublicKey(client.vaultAddress)),
				requestAirdrop: async () => {
					return connection.requestAirdrop(
						new PublicKey(client.vaultAddress),
						1_000_000_000,
						"confirmed",
					);
				},
				getStatus: async (signature) => {
					const status = (
						await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })
					).value[0];
					if (
						status?.confirmationStatus !== "confirmed" &&
						status?.confirmationStatus !== "finalized"
					)
						return "pending";
					return status.err ? "failed" : "confirmed";
				},
			},
		);
		if (await journal.hasPending()) {
			// Reload may read an existing wallet while an earlier action awaits acknowledgement.
			await client.getWalletState();
		} else {
			await fundPayer();
			await client.initialize();
		}
		fundInBackground = async () => {
			await navigator.locks.request(lockName, async () => {
				await journal.assertClear();
				await initialFunding.prepare();
				await initialFunding.fund();
			});
		};
		const delegateStorageKey = localnetDelegateStorageKey(location.origin, {
			genesisHash: config.genesisHash,
			programAddress: config.programAddress,
			walletAddress: client.walletStateAddress,
		});
		const delegate = await Keypair.fromSecretKey(await loadDelegate(delegateStorageKey));
		const binding = Object.freeze({
			genesisHash: config.genesisHash,
			programAddress: config.programAddress,
			walletAddress: client.walletStateAddress,
			sessionKey: delegate.publicKey.toBase58(),
			recipient: PLAYGROUND_SEND_RECIPIENT,
		});
		const nativeStorageKey = `native-grant-v1:${delegateStorageKey}`;
		const readNativeRecord = () => nativeGrantRecord(nativeStorageKey);
		async function readSession(signal?: AbortSignal): Promise<LocalnetSessionSnapshot> {
			const observed = await client.getWalletState(signal);
			const base: LocalnetSessionSnapshot = {
				programAddress: observed.programAddress,
				genesisHash: observed.genesisHash,
				walletAddress: observed.walletStateAddress,
				nonce: observed.nonce,
				chainTime: observed.chainTime,
				observedSlot: observed.observedSlot,
				status: "none",
			};
			const retained = await readNativeRecord();
			if (!retained || !retained.activated || retained.revoked) return base;
			const signer = await Keypair.fromSecretKey(retained.signerSecret);
			return localnetNativeSession(
				base,
				await client.getNativePermissionGrant({
					signerAddress: signer.publicKey.toBase58(),
					...(signal ? { signal } : {}),
				}),
				binding,
				{
					signerAddress: signer.publicKey.toBase58(),
					deadline: retained.deadline,
					policy: retained.policy,
					...(retained.grantId === undefined ? {} : { grantId: retained.grantId }),
				},
			);
		}
		async function withWalletLock<T>(
			operation: () => Promise<T>,
			signal?: AbortSignal,
		): Promise<T> {
			signal?.throwIfAborted();
			return navigator.locks.request(lockName, { ifAvailable: true }, async (lock) => {
				if (!lock)
					throw new Error(
						"A local wallet action is running in another window. Wait for its result.",
					);
				signal?.throwIfAborted();
				return operation();
			});
		}
		async function mutate<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
			return withWalletLock(async () => {
				// Even approval reuse must not bypass an unresolved action from before reload.
				await journal.assertClear(signal);
				await fundPayer(signal);
				return operation();
			}, signal);
		}
		return Object.freeze({
			address: client.vaultAddress,
			network: "localnet" as const,
			getBalance: () => client.getBalance(),
			getSession: (signal?: AbortSignal) => readSession(signal),
			getPendingTransaction: (signal?: AbortSignal) => journal.getPending(signal),
			acknowledgeTransaction: (signature: string, signal?: AbortSignal) =>
				withWalletLock(() => journal.acknowledge(signature, signal), signal),
			getApprovalRequest: async (signal?: AbortSignal) => {
				const snapshot = await readSession(signal);
				const retained = await readNativeRecord();
				const request = localnetApprovalRequest(snapshot, binding);
				// An interrupted enrollment must resume the original immutable policy.
				return retained && !retained.revoked
					? Object.freeze({ ...request, deadline: retained.deadline })
					: request;
			},
			restoreSession: async (signal?: AbortSignal) =>
				matchesLocalnetSession(await readSession(signal), binding),
			approveSession: (review: LocalnetApprovalRequest, signal?: AbortSignal) => {
				// Capture the exact reviewed values before waiting for a lock or RPC.
				const request = Object.freeze({ ...review });
				return mutate(async () => {
					const current = await readSession(signal);
					validateLocalnetApprovalRequest(request, current, binding);
					let retained = await readNativeRecord();
					if (retained && !retained.revoked && retained.deadline !== request.deadline)
						throw new Error("Revoke the retained local grant before reviewing a new expiry.");
					if (retained && !retained.revoked) {
						const expected = encodePasskeyWalletPermissionPolicy(
							localnetNativePolicy(request.recipient, request.deadline),
						);
						if (
							retained.policy.length !== expected.length ||
							retained.policy.some((byte, index) => byte !== expected[index])
						)
							throw new Error(
								"The retained native grant does not match the reviewed local policy.",
							);
					}
					if (!retained || retained.revoked) {
						retained = {
							signerSecret: (await Keypair.generate()).secretKey,
							deadline: request.deadline,
							activated: false,
							revoked: false,
							policy: encodePasskeyWalletPermissionPolicy(
								localnetNativePolicy(request.recipient, request.deadline),
							),
						};
						// Save before the first root action. Uncertain outcomes retain this exact key/policy.
						await nativeGrantRecord(nativeStorageKey, retained);
					}
					await journal.runOptionalConfirmedAction(() => client.activate(signal));
					if (!retained.activated) {
						retained = { ...retained, activated: true };
						await nativeGrantRecord(nativeStorageKey, retained);
					}
					const signer = await Keypair.fromSecretKey(retained.signerSecret);
					const enrollmentRecord = retained;
					let grantId: bigint | undefined;
					await journal.runOptionalConfirmedAction(async () => {
						const result = await client.createGrant({
							kind: "native",
							signer,
							authorityAddress: binding.sessionKey,
							policy: decodePasskeyWalletPermissionPolicy(
								enrollmentRecord.policy,
							) as PasskeyWalletPermissionPolicyV3,
							...(signal ? { signal } : {}),
						});
						grantId = result.permission.grantId;
						if (enrollmentRecord.grantId !== undefined && enrollmentRecord.grantId !== grantId)
							throw new Error("The retained local native grant identifier changed.");
						return result.enrollmentSignature;
					});
					if (retained.grantId === undefined && grantId !== undefined) {
						retained = { ...retained, grantId };
						await nativeGrantRecord(nativeStorageKey, retained);
					}
					if (!matchesLocalnetSession(await readSession(signal), binding, request))
						throw new Error("The confirmed local session does not match the reviewed policy.");
				}, signal);
			},
			revokeSession: (signal?: AbortSignal) =>
				withWalletLock(async () => {
					await journal.reconcileForSignOut(signal);
					await journal.assertClear(signal);
					const retained = await readNativeRecord();
					if (retained && !retained.revoked) {
						const signer = await Keypair.fromSecretKey(retained.signerSecret);
						if (retained.activated) {
							const signerAddress = signer.publicKey.toBase58();
							const native = await client.getNativePermissionGrant({
								signerAddress,
								...(signal ? { signal } : {}),
							});
							if (native && native.signer.status !== "revoked") {
								await fundPayer(signal);
								await journal.runOptionalConfirmedAction(() =>
									client.revokeScopedSigners({
										signerAddresses: [signerAddress],
										...(signal ? { signal } : {}),
									}),
								);
							}
							const after = await client.getNativePermissionGrant({
								signerAddress,
								...(signal ? { signal } : {}),
							});
							if (after && after.signer.status !== "revoked")
								throw new Error("The local native grant is still present after revocation.");
						}
						await nativeGrantRecord(nativeStorageKey, { ...retained, revoked: true });
					}
				}, signal),
			requestAirdrop: () => mutate(() => client.requestAirdrop()),
			sendSol: (input: Parameters<VegakeyDevnetWallet["sendSol"]>[0]) =>
				mutate(async () => {
					const current = await readSession(input.signal);
					if (current.status !== "active" || !matchesLocalnetSession(current, binding))
						throw new Error("Approve Localnet access before sending SOL.");
					const retained = await readNativeRecord();
					if (!retained || retained.revoked) throw new Error("The local native grant is missing.");
					const signer = await Keypair.fromSecretKey(retained.signerSecret);
					if (input.recipient !== binding.recipient)
						throw new Error("The transfer recipient does not match the local grant.");
					if (!/^(0|[1-9]\d*)(?:\.\d{1,9})?$/.test(input.amount))
						throw new Error("Enter a SOL amount with up to 9 decimal places.");
					const [whole, fraction = ""] = input.amount.split(".");
					const lamports = BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"));
					if (lamports <= 0n || lamports > current.remainingLamports)
						throw new Error("The transfer exceeds the remaining local grant budget.");
					input.onApproved?.();
					input.signal?.throwIfAborted();
					return journal.runConfirmedAction(() =>
						client.execute({
							authority: client.vaultAddress,
							authorization: {
								kind: "grant",
								proof: {
									kind: "native",
									signerAddress: signer.publicKey.toBase58(),
									authoritySigner: delegate,
								},
							},
							instructions: [
								SystemProgram.transfer({
									fromPubkey: new PublicKey(client.vaultAddress),
									toPubkey: new PublicKey(input.recipient),
									lamports,
								}),
							],
							signal: input.signal,
						}),
					);
				}, input.signal),
		});
	});
	// Account creation returns before faucet work starts. A later reopen retries recovery.
	setTimeout(() => {
		void fundInBackground?.().catch(() => undefined);
	}, 0);
	return adapter;
}

type NativeGrantRecord = {
	readonly signerSecret: Uint8Array;
	readonly deadline: bigint;
	readonly policy: Uint8Array;
	readonly activated: boolean;
	readonly revoked: boolean;
	readonly grantId?: bigint;
};

/** Reads never generate a key. Only explicit owner-approved enrollment can create a record. */
async function nativeGrantRecord(
	key: string,
	replacement?: NativeGrantRecord,
): Promise<NativeGrantRecord | undefined> {
	function validate(value: unknown): NativeGrantRecord {
		if (!value || typeof value !== "object")
			throw new Error("Invalid local native grant record. Existing records were retained.");
		const record = value as NativeGrantRecord;
		if (
			!(record.signerSecret instanceof Uint8Array) ||
			record.signerSecret.length !== 64 ||
			typeof record.deadline !== "bigint" ||
			record.deadline <= 0n ||
			!(record.policy instanceof Uint8Array) ||
			typeof record.activated !== "boolean" ||
			typeof record.revoked !== "boolean" ||
			(record.grantId !== undefined && (typeof record.grantId !== "bigint" || record.grantId < 0n))
		)
			throw new Error("Invalid local native grant record. Existing records were retained.");
		const policy = decodePasskeyWalletPermissionPolicy(record.policy);
		if (policy.validUntil !== record.deadline)
			throw new Error(
				"The saved local native grant expiry changed. Existing records were retained.",
			);
		return structuredClone(record);
	}
	const database = await openCredentialsDatabase();
	try {
		return await new Promise<NativeGrantRecord | undefined>((resolve, reject) => {
			const transaction = database.transaction(STORE, replacement ? "readwrite" : "readonly");
			const store = transaction.objectStore(STORE);
			const request = store.get(key);
			let result: NativeGrantRecord | undefined;
			let failure: unknown;
			request.addEventListener(
				"success",
				() => {
					try {
						result = request.result === undefined ? undefined : validate(request.result);
						if (replacement) {
							const next = validate(replacement);
							if (
								result &&
								!result.revoked &&
								(result.deadline !== next.deadline ||
									result.signerSecret.some((byte, index) => byte !== next.signerSecret[index]) ||
									result.policy.length !== next.policy.length ||
									result.policy.some((byte, index) => byte !== next.policy[index]) ||
									(result.grantId !== undefined && result.grantId !== next.grantId) ||
									(result.activated && !next.activated))
							)
								throw new Error(
									"The retained local native grant cannot be replaced before revocation.",
								);
							store.put(next, key);
							result = next;
						}
					} catch (cause) {
						failure = cause;
						transaction.abort();
					}
				},
				{ once: true },
			);
			transaction.addEventListener("complete", () => resolve(result), { once: true });
			const failed = () =>
				reject(
					failure ??
						new Error(
							"The local native grant could not be saved. Existing records were retained.",
							{ cause: transaction.error },
						),
				);
			transaction.addEventListener("abort", failed, { once: true });
			transaction.addEventListener("error", failed, { once: true });
		});
	} finally {
		database.close();
	}
}

async function loadCredentials(config: Configuration, localPayer: boolean): Promise<Uint8Array> {
	if (!globalThis.indexedDB)
		throw new Error("Allow IndexedDB storage for the local software wallet.");
	const candidate = new Uint8Array(160);
	// Keep the existing record layout. Sponsored wallets leave the legacy payer slot empty.
	const wallet = await Keypair.generate();
	if (localPayer) candidate.set((await Keypair.generate()).secretKey);
	candidate.set(wallet.secretKey, 64);
	crypto.getRandomValues(candidate.subarray(128));
	const database = await openCredentialsDatabase();
	try {
		return (await storedSecret(database, config.programAddress, 160, candidate, (store) => {
			// Commit eligibility with the new keys, without a separate funding read before creation.
			store.add(
				{ state: "ready" },
				localnetInitialFundingStorageKey(
					location.origin,
					config.genesisHash,
					config.programAddress,
					wallet.publicKey.toBase58(),
				),
			);
		}))!;
	} finally {
		database.close();
	}
}

async function loadDelegate(key: string): Promise<Uint8Array> {
	const database = await openCredentialsDatabase();
	try {
		// Read before generating: existing delegates, including corrupt records, are never replaced.
		const existing = await storedSecret(database, key, 64);
		if (existing) return existing;
		const candidate = (await Keypair.generate()).secretKey;
		// Re-read and add in one transaction so concurrent creators retain the same key.
		return (await storedSecret(database, key, 64, candidate))!;
	} finally {
		database.close();
	}
}

async function openCredentialsDatabase(): Promise<IDBDatabase> {
	if (!globalThis.indexedDB)
		throw new Error("Allow IndexedDB storage for the local software wallet.");
	return new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DATABASE, 1);
		let blocked = false;
		request.addEventListener("upgradeneeded", () => request.result.createObjectStore(STORE), {
			once: true,
		});
		request.addEventListener(
			"success",
			() => {
				if (blocked) request.result.close();
				else resolve(request.result);
			},
			{ once: true },
		);
		request.addEventListener(
			"error",
			() =>
				reject(
					new Error("The local wallet storage could not be opened.", { cause: request.error }),
				),
			{ once: true },
		);
		request.addEventListener(
			"blocked",
			() => {
				blocked = true;
				reject(new Error("Close other playground tabs and retry opening the local wallet."));
			},
			{ once: true },
		);
	});
}

function storedSecret(
	database: IDBDatabase,
	key: string,
	length: number,
	candidate?: Uint8Array,
	onCreate?: (store: IDBObjectStore) => void,
): Promise<Uint8Array | undefined> {
	return new Promise<Uint8Array | undefined>((resolve, reject) => {
		const transaction = database.transaction(STORE, candidate ? "readwrite" : "readonly");
		const store = transaction.objectStore(STORE);
		const request = store.get(key);
		let result: Uint8Array | undefined;
		request.addEventListener(
			"success",
			() => {
				const stored: unknown = request.result;
				if (stored === undefined) {
					result = candidate;
					if (result) {
						store.add(result, key);
						onCreate?.(store);
					}
				} else if (stored instanceof Uint8Array && stored.length === length)
					result = new Uint8Array(stored);
				else transaction.abort();
			},
			{ once: true },
		);
		transaction.addEventListener("complete", () => resolve(result), { once: true });
		const failed = () =>
			reject(
				new Error(
					"The local wallet credentials could not be read or saved. Existing keys were retained.",
					{ cause: transaction.error },
				),
			);
		transaction.addEventListener("abort", failed, { once: true });
		transaction.addEventListener("error", failed, { once: true });
	});
}
