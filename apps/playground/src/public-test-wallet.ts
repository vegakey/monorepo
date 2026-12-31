import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import { resolvePlaygroundRpcUrl } from "../network-environment";
import { withFetchProperties } from "./fetch-transport";

/** Stable IndexedDB names for same-origin browser verification. */
export const PLAYGROUND_DEVNET_WALLET_STORAGE = Object.freeze({
	database: "vegakey-playground-devnet",
	version: 1,
	store: "wallet",
	key: "devnet-v1",
});
export const PLAYGROUND_TESTNET_WALLET_STORAGE = Object.freeze({
	database: "vegakey-playground-testnet",
	version: 1,
	store: "wallet",
	key: "testnet-v1",
});

// Only these two public test networks can supply a signing profile. Endpoint,
// credentials and mutation namespace always move together.
const PROFILES = Object.freeze({
	devnet: Object.freeze({
		label: "Devnet",
		endpoint: resolvePlaygroundRpcUrl("devnet", import.meta.env.DEV),
		storage: PLAYGROUND_DEVNET_WALLET_STORAGE,
		mutationLock: "vegakey-playground-devnet-mutation",
	}),
	testnet: Object.freeze({
		label: "Testnet",
		endpoint: "https://api.testnet.solana.com",
		storage: PLAYGROUND_TESTNET_WALLET_STORAGE,
		mutationLock: "vegakey-playground-testnet-mutation",
	}),
});
type Profile = (typeof PROFILES)[keyof typeof PROFILES];
const LAMPORTS_PER_SOL = 1_000_000_000n;
const CONFIRMATION_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 1_000;
const RPC_TIMEOUT_MS = 15_000;
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A browser-local test wallet. It does not establish an account session. */
export interface PlaygroundPublicTestWallet {
	readonly address: string;
	readonly network: "devnet" | "testnet";
	getBalance(): Promise<bigint>;
	requestAirdrop(): Promise<string>;
	sendSol(input: {
		recipient: string;
		amount: string;
		signal?: AbortSignal | undefined;
		onApproved?: (() => void) | undefined;
	}): Promise<string>;
}

/** Each entrypoint owns its initialization cache and retry state. */
export function createPublicTestWalletGetter(network: keyof typeof PROFILES) {
	if (!Object.hasOwn(PROFILES, network))
		throw new Error("Only Devnet and Testnet browser wallets are supported.");
	const profile = PROFILES[network];
	let initialization: Promise<PlaygroundPublicTestWallet> | undefined;
	return (): Promise<PlaygroundPublicTestWallet> => {
		if (!initialization) {
			initialization = initialize(profile, network).catch((error: unknown) => {
				initialization = undefined;
				throw error;
			});
		}
		return initialization;
	};
}

async function initialize(
	profile: Profile,
	network: keyof typeof PROFILES,
): Promise<PlaygroundPublicTestWallet> {
	const { label } = profile;
	const keypair = await loadKeypair(profile);
	const endpoint = profile.endpoint.startsWith("/")
		? new URL(profile.endpoint, location.origin).href
		: profile.endpoint;
	const connection = new Connection(endpoint, {
		commitment: "confirmed",
		// A transport retry could duplicate an airdrop request. Submission is always once.
		disableRetryOnRateLimit: true,
		fetch: withFetchProperties(async (url, options) => {
			const timeout = AbortSignal.timeout(RPC_TIMEOUT_MS);
			const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
			return fetch(url, { ...options, signal });
		}),
	});
	const mutationLock = `${profile.mutationLock}:${keypair.publicKey.toBase58()}`;
	let busy = false;

	async function mutate<T>(request: () => Promise<T>): Promise<T> {
		if (busy)
			throw new Error(`A ${label} wallet action is already in progress. Wait for its result.`);
		busy = true;
		try {
			// Web Locks extends the guard to every same-origin popup and tab.
			if (!navigator.locks) {
				throw new Error(`This browser needs Web Locks support to safely send ${label} SOL.`);
			}
			return await navigator.locks.request(mutationLock, { ifAvailable: true }, async (lock) => {
				if (!lock) {
					throw new Error(`A ${label} wallet action is already in progress in another window.`);
				}
				return request();
			});
		} finally {
			busy = false;
		}
	}

	async function confirm(signature: string): Promise<string> {
		const deadline = Date.now() + CONFIRMATION_TIMEOUT_MS;
		while (Date.now() < deadline) {
			let response: Awaited<ReturnType<Connection["getSignatureStatuses"]>>;
			try {
				response = await connection.getSignatureStatuses([signature], {
					searchTransactionHistory: true,
				});
			} catch (cause) {
				throw pending(label, signature, "Confirmation could not be read", cause);
			}
			const status = response.value[0];
			if (status) {
				if (status.err !== null) {
					const detail = JSON.stringify(status.err, (_key, value: unknown) =>
						typeof value === "bigint" ? value.toString() : value,
					);
					throw new Error(`${label} transaction ${signature} failed: ${detail}.`);
				}
				if (
					status.confirmationStatus === "confirmed" ||
					status.confirmationStatus === "finalized"
				) {
					return signature;
				}
			}
			await new Promise<void>((resolve) =>
				setTimeout(resolve, Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now()))),
			);
		}
		throw pending(label, signature, "Confirmation timed out");
	}

	return Object.freeze({
		address: keypair.publicKey.toBase58(),
		network,
		getBalance: () => connection.getBalance(keypair.publicKey, "confirmed"),
		requestAirdrop: () =>
			mutate(async () => {
				let signature: string;
				try {
					signature = await connection.requestAirdrop(
						keypair.publicKey,
						Number(LAMPORTS_PER_SOL),
						"confirmed",
					);
				} catch (cause) {
					throw new Error(
						`${label} airdrop request failed. The public faucet may be rate limited. ${errorMessage(cause)}`,
						{ cause },
					);
				}
				assertSignature(signature, label);
				return confirm(signature);
			}),
		sendSol: (input: Parameters<PlaygroundPublicTestWallet["sendSol"]>[0]) =>
			mutate(async () => {
				assertNotAborted(input.signal, label);
				const amount = parseAmount(input.amount);
				let recipient: PublicKey;
				try {
					recipient = new PublicKey(input.recipient);
				} catch {
					throw new Error("Enter a valid Solana recipient address.");
				}
				if (recipient.equals(keypair.publicKey)) {
					throw new Error(`Choose a recipient other than this ${label} wallet.`);
				}
				const { blockhash } = await connection.getLatestBlockhash("confirmed");
				assertNotAborted(input.signal, label);
				const transaction = new VersionedTransaction(
					new TransactionMessage({
						payerKey: keypair.publicKey,
						recentBlockhash: blockhash,
						instructions: [
							SystemProgram.transfer({
								fromPubkey: keypair.publicKey,
								toPubkey: recipient,
								lamports: amount,
							}),
						],
					}).compileToV1Message({
						computeUnitLimit: 1_400_000,
						loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
						priorityFeeLamports: 0n,
					}),
				);
				if (transaction.serialize().length > 4096)
					throw new Error("Solana v1 transactions must fit 4,096 bytes.");
				await transaction.sign([keypair]);
				assertNotAborted(input.signal, label);
				const signature = encodeBase58(transaction.signatures[0]!);
				const wire = transaction.serialize();
				// Check cancellation immediately before the single submission.
				input.onApproved?.();
				assertNotAborted(input.signal, label);
				let returned: string;
				try {
					returned = await connection.sendRawTransaction(wire, {
						skipPreflight: false,
						preflightCommitment: "confirmed",
						maxRetries: 0n,
					});
				} catch (cause) {
					throw pending(label, signature, "Submission did not return a result", cause);
				}
				if (returned !== signature) {
					throw pending(label, signature, "The RPC returned an unexpected transaction signature");
				}
				// Once submitted, closing the UI cannot cancel an on-chain transfer.
				return confirm(signature);
			}),
	});
}

function parseAmount(value: string): bigint {
	if (!/^(0|[1-9]\d*)(?:\.\d{1,9})?$/.test(value)) {
		throw new Error("Enter a SOL amount with up to 9 decimal places.");
	}
	const [whole, fraction = ""] = value.split(".");
	const lamports = BigInt(whole!) * LAMPORTS_PER_SOL + BigInt(fraction.padEnd(9, "0"));
	if (lamports <= 0n) throw new Error("Enter a SOL amount greater than zero.");
	if (lamports > 18_446_744_073_709_551_615n) {
		throw new Error("The SOL amount exceeds the transfer limit.");
	}
	return lamports;
}

function assertNotAborted(signal: AbortSignal | undefined, label: string): void {
	if (signal?.aborted)
		throw new DOMException(`${label} transfer cancelled before submission.`, "AbortError");
}

function pending(label: string, signature: string, reason: string, cause?: unknown): Error {
	return new Error(
		`${reason}. ${label} transaction ${signature} may still complete. Check this signature before sending again.${cause ? ` ${errorMessage(cause)}` : ""}`,
		{ cause },
	);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : "The RPC request did not complete.";
}

function assertSignature(signature: string, label: string): void {
	if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
		throw new Error(`The ${label} faucet returned an invalid transaction signature.`);
	}
	let value = 0n;
	for (const character of signature) value = value * 58n + BigInt(BASE58.indexOf(character));
	let length = 0;
	for (let remainder = value; remainder > 0n; remainder >>= 8n) length += 1;
	length += signature.match(/^1*/)?.[0].length ?? 0;
	if (length !== 64 || value === 0n) {
		throw new Error(`The ${label} faucet returned an invalid transaction signature.`);
	}
}

function encodeBase58(bytes: Uint8Array): string {
	let value = 0n;
	for (const byte of bytes) value = (value << 8n) + BigInt(byte);
	let result = "";
	while (value > 0n) {
		result = BASE58[Number(value % 58n)]! + result;
		value /= 58n;
	}
	for (const byte of bytes) {
		if (byte !== 0) break;
		result = `1${result}`;
	}
	return result;
}

async function loadKeypair(profile: Profile): Promise<Keypair> {
	const { label, storage } = profile;
	if (!globalThis.indexedDB) {
		throw new Error(`Allow IndexedDB storage to keep this browser's ${label} wallet.`);
	}
	// Generate the candidate and open storage together. Both must finish before
	// starting the readwrite transaction so its get/add cannot auto-commit early.
	const [candidateResult, databaseResult] = await Promise.allSettled([
		Keypair.generate(),
		new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(storage.database, storage.version);
			let blocked = false;
			request.addEventListener(
				"upgradeneeded",
				() => request.result.createObjectStore(storage.store),
				{
					once: true,
				},
			);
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
						new Error(`The ${label} wallet storage could not be opened.`, { cause: request.error }),
					),
				{ once: true },
			);
			request.addEventListener(
				"blocked",
				() => {
					blocked = true;
					reject(new Error(`Close other playground windows to open ${label} wallet storage.`));
				},
				{ once: true },
			);
		}),
	]);
	if (databaseResult.status === "rejected") throw databaseResult.reason;
	const database = databaseResult.value;
	try {
		if (candidateResult.status === "rejected") throw candidateResult.reason;
		const candidate = candidateResult.value;
		const secret = await new Promise<Uint8Array>((resolve, reject) => {
			const transaction = database.transaction(storage.store, "readwrite");
			const store = transaction.objectStore(storage.store);
			const request = store.get(storage.key);
			let bytes: Uint8Array;
			let invalid = false;
			request.addEventListener(
				"success",
				() => {
					const saved: unknown = request.result;
					if (saved === undefined) {
						bytes = candidate.secretKey;
						store.add(bytes, storage.key);
					} else if (saved instanceof Uint8Array && saved.length === 64) {
						bytes = Uint8Array.from(saved);
					} else {
						invalid = true;
						transaction.abort();
					}
				},
				{ once: true },
			);
			transaction.addEventListener("complete", () => resolve(bytes!), { once: true });
			const onFailure = () =>
				reject(
					new Error(
						invalid
							? `The stored ${label} wallet is invalid. Its destination was not replaced.`
							: `The ${label} wallet could not be saved. Allow IndexedDB storage and retry.`,
						{ cause: transaction.error },
					),
				);
			transaction.addEventListener("abort", onFailure, { once: true });
			transaction.addEventListener("error", onFailure, { once: true });
		});
		try {
			return await Keypair.fromSecretKey(secret);
		} catch {
			throw new Error(`The stored ${label} wallet is invalid. Its destination was not replaced.`);
		}
	} finally {
		database.close();
	}
}
