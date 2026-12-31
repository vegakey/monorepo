import {
	resolveWalletDeployment,
	assertWalletDeploymentSupports,
	type WalletDeploymentConfiguration,
} from "./wallet-deployment";
import { validateNativeWalletRequestPolicy } from "./passkey-wallet/permission-policy";
import {
	buildNativeWalletTokenTransfer,
	type NativeWalletTokenTransferInput,
} from "./wallet-session-token";
import {
	NativeWalletSessionError,
	type NativeWalletOperationState,
	type NativeWalletOperationHandle,
} from "./wallet-session-operations";
export {
	NativeWalletSessionError,
	type NativeWalletOperationState,
	type NativeWalletOperationHandle,
} from "./wallet-session-operations";
export type { NativeWalletTokenTransferInput } from "./wallet-session-token";
import { PasskeyWalletAlgorithm } from "./passkey-wallet";
/** Explicit browser-held native delegates. Account cookies never authorize these operations. */
import {
	Connection,
	PublicKey,
	SystemProgram,
	TransactionInstruction,
	VersionedTransaction,
} from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";
import type { AgentWalletBinding } from "./agent-wallet";
import {
	decodePasskeyWalletPermissionPolicy,
	derivePasskeyWalletPermissionAddresses,
	encodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	type PasskeyWalletPermissionPolicy,
} from "./passkey-wallet/permissions";
import { getPasskeyWalletAlgorithmAdapter } from "./passkey-wallet";
import { isPasskeyWalletRpOrigin, validatePasskeyWalletEndpoint } from "./passkey-wallet/endpoint";
import {
	createPasskeyWalletClient,
	type PasskeyWalletClientOptions,
	type PasskeyWalletPermissionSnapshot,
	type PasskeyWalletTransactionIntent,
} from "./passkey-wallet-client";
import {
	createNativeWalletSessionStore,
	type NativeWalletSessionStore,
} from "./wallet-session-storage";
import {
	createWalletSessionDeviceTransport,
	waitForWalletSessionDevice,
	validateWalletSessionDeviceChallenge,
	WalletSessionDeviceError,
	type WalletSessionDeviceChallenge,
	type WalletSessionDeviceTransport,
} from "./wallet-session-device";

export type NativeWalletGrantBinding = AgentWalletBinding;
export interface NativeWalletApprovalResult {
	/** Confirmed by the approval service. This is identity context, never a credential. */
	accountId: string;
	binding: NativeWalletGrantBinding;
}
export interface NativeWalletApprovalPopup {
	readonly closed: boolean;
	navigate(url: string): void;
	close(): void;
}
export interface NativeWalletSessionJournal extends PasskeyWalletTransactionIntent {
	operationId: string;
}
interface NativeWalletOperation {
	fingerprint: string;
	kind?: "activateSigner" | "execute";
	status: "prepared" | "signed" | "confirmed" | "failed";
	signature?: string;
}
/** CryptoKeys use IndexedDB structured cloning. The private key must never be extractable. */
export interface NativeWalletSessionRecord {
	version: 1;
	key: CryptoKeyPair;
	publicKey: string;
	approval?: NativeWalletApprovalResult;
	/** Private delivery proof. Never expose through getState, URLs or callbacks. */
	challenge?: WalletSessionDeviceChallenge;
	requestedPolicy?: string;
	deliveryId?: string;
	journal?: NativeWalletSessionJournal;
	operations: Record<string, NativeWalletOperation>;
}
export interface NativeWalletSessionState {
	status: "disconnected" | "pending" | "active" | "expired" | "revoked" | "unavailable";
	accountId?: string;
	/** System-owned PDA that receives and holds wallet assets. */
	vaultAddress?: string;
	/** Program-owned wallet state account. Never use this as a receive address. */
	walletStateAddress?: string;
	binding?: NativeWalletGrantBinding;
	/** Current finalized policy observation. This does not authorize an arbitrary instruction. */
	snapshot?: PasskeyWalletPermissionSnapshot;
	needsReconciliation?: boolean;
	operation?: NativeWalletOperationState;
	authorization?: {
		stage: "awaiting" | "committed" | "terminal";
		recoveryAction: "restore" | "restart" | "revoke";
	};
	closed: boolean;
}
type FeePayer =
	| {
			payer: NonNullable<PasskeyWalletClientOptions["payer"]>;
			sponsor?: never;
			sponsorship?: never;
	  }
	| {
			payer?: never;
			sponsor: NonNullable<PasskeyWalletClientOptions["sponsor"]>;
			sponsorship?: never;
	  }
	| {
			payer?: never;
			sponsor?: never;
			sponsorship: NonNullable<PasskeyWalletClientOptions["sponsorship"]>;
	  };
export type NativeWalletSessionOptions = FeePayer &
	WalletDeploymentConfiguration & {
		/** A stable application/key slot. Use another slot to connect another account or grant. */
		scope: string;
		name: string;
		accountOrigin: string;
		/** Immutable wallet assertion origin, usually the account portal. This is independent of the requesting page origin. */
		origin: string;
		expectedAccountId?: string;
		approval?: WalletSessionDeviceTransport;
		/** Bounds a polling invocation without deleting a resumable challenge. */
		timeoutMs?: number;
		store?: NativeWalletSessionStore<NativeWalletSessionRecord>;
		/** Called synchronously from authorize, before key generation, storage or HTTP. */
		openPopup?: () => NativeWalletApprovalPopup;
	};

function fail(message: string): never {
	throw new Error(message);
}
function base64(value: Uint8Array): string {
	return btoa(String.fromCharCode(...value));
}
function bytes(value: string, length?: number): Uint8Array {
	if (typeof value !== "string" || value.length > 8192) fail("Invalid native wallet encoding.");
	const decoded = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
	if (base64(decoded) !== value || (length !== undefined && decoded.length !== length))
		fail("Invalid native wallet encoding.");
	return decoded;
}
function equal(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
function canonicalAddress(value: string): string {
	if (typeof value !== "string" || new PublicKey(value).toBase58() !== value)
		fail("Invalid native wallet address.");
	return value;
}
function hex(value: Uint8Array): string {
	return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function copy<T>(value: T): T {
	return structuredClone(value);
}
function derInteger(part: Uint8Array) {
	let start = 0;
	while (start < part.length - 1 && part[start] === 0) start++;
	const value = part.slice(start);
	return value[0]! & 128 ? Uint8Array.of(0, ...value) : value;
}
function signatureDer(raw: Uint8Array): Uint8Array {
	if (raw.length !== 64) fail("Invalid P-256 software signature.");
	const r = derInteger(raw.slice(0, 32)),
		s = derInteger(raw.slice(32));
	return Uint8Array.of(48, 4 + r.length + s.length, 2, r.length, ...r, 2, s.length, ...s);
}
async function keyPublic(key: CryptoKeyPair): Promise<string> {
	if (
		key.privateKey.type !== "private" ||
		key.privateKey.extractable ||
		key.privateKey.algorithm.name !== "ECDSA" ||
		(key.privateKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" ||
		!key.privateKey.usages.includes("sign")
	)
		fail("A non-extractable P-256 delegate is required.");
	const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key.publicKey));
	if (raw.length !== 65 || raw[0] !== 4) fail("Invalid P-256 delegate public key.");
	const challenge = crypto.getRandomValues(new Uint8Array(32));
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		key.privateKey,
		challenge,
	);
	if (
		!(await crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			key.publicKey,
			signature,
			challenge,
		))
	)
		fail("Delegate private key does not match its public key.");
	return base64(Uint8Array.of(2 | (raw[64]! & 1), ...raw.slice(1, 33)));
}

/** Validate the public wire contract without importing Node-only agent key helpers. */
export async function validateNativeWalletGrantBinding(
	input: NativeWalletGrantBinding,
): Promise<NativeWalletGrantBinding> {
	const w = input.wallet;
	// Project only public binding fields, including when delivery also contains account metadata.
	const binding: NativeWalletGrantBinding = {
		version: input.version,
		name: input.name,
		publicKey: input.publicKey,
		signerAddress: input.signerAddress,
		policyAddress: input.policyAddress,
		policyBase64: input.policyBase64,
		policyHash: input.policyHash,
		wallet: {
			walletAddress: w.walletAddress,
			address: w.address,
			programAddress: w.programAddress,
			genesisHash: w.genesisHash,
			domain: w.domain,
			publicKey: w.publicKey,
			algorithm: w.algorithm,
			rpId: w.rpId,
			origins: [...w.origins],
			network: w.network,
		},
	};
	if (binding.version !== 1 || !binding.name || binding.name.length > 80)
		fail("Invalid native delegate request.");
	getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Es256).validatePublicKey(
		bytes(binding.publicKey, 33),
	);
	if (
		w.algorithm !== PasskeyWalletAlgorithm.Es256 &&
		w.algorithm !== PasskeyWalletAlgorithm.MlDsa44
	)
		fail("Unsupported native root.");
	getPasskeyWalletAlgorithmAdapter(w.algorithm).validatePublicKey(bytes(w.publicKey));
	if (!bytes(w.domain, 32).some(Boolean)) fail("Invalid native deployment domain.");
	for (const address of [
		w.walletAddress,
		w.address,
		w.programAddress,
		w.genesisHash,
		binding.signerAddress,
		binding.policyAddress,
	])
		canonicalAddress(address);
	if (
		!["localnet", "devnet", "testnet"].includes(w.network) ||
		!w.rpId ||
		!Array.isArray(w.origins) ||
		w.origins.length < 1 ||
		w.origins.length > 8 ||
		new Set(w.origins).size !== w.origins.length
	)
		fail("Invalid native wallet origin policy.");
	for (const origin of w.origins) {
		if (!isPasskeyWalletRpOrigin(origin, w.rpId)) fail("Invalid native wallet RP binding.");
	}
	const encoded = bytes(binding.policyBase64),
		policy = decodePasskeyWalletPermissionPolicy(encoded);
	if (
		policy.mode === "full-execution" ||
		policy.maxTransactions === 0n ||
		!equal(encoded, encodePasskeyWalletPermissionPolicy(policy)) ||
		binding.policyHash !== hex(await hashPasskeyWalletPermissionPolicy(encoded))
	)
		fail("Invalid native scoped policy.");
	const pdas = await derivePasskeyWalletPermissionAddresses({
		programAddress: new PublicKey(w.programAddress).toBytes(),
		walletAddress: new PublicKey(w.walletAddress).toBytes(),
		signerAddress: new PublicKey(binding.signerAddress).toBytes(),
	});
	if (new PublicKey(pdas.policyAddress).toBase58() !== binding.policyAddress)
		fail("Native policy address does not match the wallet and signer.");
	return binding;
}

function reservePopup(accountOrigin: string): NativeWalletApprovalPopup {
	const popup = globalThis.window?.open("about:blank", "_blank", "popup,width=448,height=640");
	if (!popup) fail("Allow popups to review native wallet access.");
	popup.opener = null;
	return {
		get closed() {
			return popup.closed;
		},
		navigate(url) {
			if (new URL(url).origin !== accountOrigin) fail("Invalid native approval origin.");
			popup.location.replace(url);
		},
		close() {
			popup.close();
		},
	};
}

function operationState(record: NativeWalletSessionRecord, id: string): NativeWalletOperationState {
	const operation = record.operations[id];
	if (!operation)
		throw new NativeWalletSessionError("OPERATION_NOT_FOUND", "prepared", "review", id);
	return {
		operationId: id,
		kind:
			operation.kind ??
			(operation.fingerprint.startsWith('["activateSigner"') ? "activateSigner" : "execute"),
		stage: operation.status,
		outcome:
			operation.status === "confirmed" || operation.status === "failed"
				? operation.status
				: "pending",
		...(operation.signature ? { signature: operation.signature } : {}),
	};
}

/** Native authority persists according to its on-chain policy, independently of cookie sign-out. */
export function createVegakeyWalletSessionClient(inputOptions: NativeWalletSessionOptions) {
	const options = { ...inputOptions, ...resolveWalletDeployment(inputOptions) };
	if (options.deployment)
		assertWalletDeploymentSupports(options.deployment, {
			policyVersion: 3,
			transactionVersion: 1,
			algorithm: "es256",
		});
	validatePasskeyWalletEndpoint(options.accountOrigin);
	validatePasskeyWalletEndpoint(options.origin);
	validatePasskeyWalletEndpoint(options.rpcUrl);
	if (
		!options.scope ||
		!options.name ||
		options.name.length > 80 ||
		new URL(options.origin).origin !== options.origin ||
		new URL(options.accountOrigin).origin !== options.accountOrigin ||
		(options.timeoutMs !== undefined &&
			(!Number.isFinite(options.timeoutMs) ||
				options.timeoutMs < 1 ||
				options.timeoutMs > 900_000)) ||
		[options.payer, options.sponsor, options.sponsorship].filter(Boolean).length !== 1
	)
		fail("Invalid native wallet configuration.");
	canonicalAddress(options.genesisHash);
	canonicalAddress(options.programAddress);
	const store = options.store ?? createNativeWalletSessionStore<NativeWalletSessionRecord>();
	const approval =
		options.approval ??
		createWalletSessionDeviceTransport({ accountOrigin: options.accountOrigin });
	const scope = JSON.stringify([
		options.origin,
		options.accountOrigin,
		options.scope,
		options.genesisHash,
		options.programAddress,
	]);
	let state: NativeWalletSessionState = { status: "disconnected", closed: false };
	let generation = 0,
		pending = false;
	let expiryTimer: ReturnType<typeof setTimeout> | undefined;
	let controller: AbortController | undefined;
	let idle: Promise<void> = Promise.resolve();
	const listeners = new Set<() => void>();
	const waitControllers = new Set<AbortController>();
	const publish = (next: NativeWalletSessionState) => {
		if (next.status !== "active") {
			clearTimeout(expiryTimer);
			expiryTimer = undefined;
		}
		state = copy(next);
		for (const listener of listeners) {
			try {
				listener();
			} catch {
				/* Observer only. */
			}
		}
	};
	const current = (epoch: number, signal?: AbortSignal) => {
		signal?.throwIfAborted();
		if (state.closed || epoch !== generation) fail("The native wallet session changed.");
	};
	const pin = (confirmed: NativeWalletApprovalResult, publicKey: string) => {
		const b = confirmed.binding;
		if (options.deployment)
			assertWalletDeploymentSupports(options.deployment, {
				network: b.wallet.network,
				algorithm: b.wallet.algorithm === PasskeyWalletAlgorithm.Es256 ? "es256" : "ml-dsa-44",
			});
		if (
			!confirmed.accountId ||
			(options.expectedAccountId && confirmed.accountId !== options.expectedAccountId) ||
			b.publicKey !== publicKey ||
			b.wallet.genesisHash !== options.genesisHash ||
			b.wallet.programAddress !== options.programAddress ||
			!b.wallet.origins.includes(options.origin)
		)
			fail("The native account, delegate or deployment does not match this session.");
	};
	async function readRecord(): Promise<NativeWalletSessionRecord | null> {
		const record = await store.read(scope);
		if (!record) return null;
		if (
			record.version !== 1 ||
			record.publicKey !== (await keyPublic(record.key)) ||
			!record.operations
		)
			fail("Invalid retained native wallet session.");
		if (
			Object.keys(record.operations).length > 1024 ||
			Object.entries(record.operations).some(
				([id, operation]) =>
					!id ||
					id.length > 128 ||
					["__proto__", "constructor", "prototype"].includes(id) ||
					!operation ||
					typeof operation.fingerprint !== "string" ||
					!["prepared", "signed", "confirmed", "failed"].includes(operation.status),
			)
		)
			fail("Invalid retained native operation history.");
		if (record.approval) {
			record.approval.binding = await validateNativeWalletGrantBinding(record.approval.binding);
			pin(record.approval, record.publicKey);
		}
		if (record.challenge)
			record.challenge = validateWalletSessionDeviceChallenge(
				record.challenge,
				options.accountOrigin,
			);
		if (record.journal) {
			const journal = record.journal,
				transaction = VersionedTransaction.deserialize(journal.transaction);
			if (
				!record.approval ||
				!Object.hasOwn(record.operations, journal.operationId) ||
				!["activateSigner", "execute"].includes(journal.kind) ||
				typeof journal.lastValidBlockHeight !== "bigint" ||
				journal.lastValidBlockHeight < 0n ||
				(journal.requiredCommitment !== undefined && journal.requiredCommitment !== "finalized") ||
				transaction.version !== 1 ||
				journal.transaction.length > 4096 ||
				!equal(transaction.serialize(), journal.transaction) ||
				getBase58Decoder().decode(transaction.signatures[0]!) !== journal.signature
			)
				fail("Invalid retained signed native transaction.");
			const message = transaction.message.serialize();
			const valid = await Promise.all(
				transaction.signatures.map((signature, index) =>
					transaction.message.staticAccountKeys[index]!.verifySignature(signature, message),
				),
			);
			if (!valid.length || valid.some((value) => !value))
				fail("Invalid retained native signatures.");
		}
		return record;
	}
	function assertSnapshot(
		record: NativeWalletSessionRecord,
		snapshot: PasskeyWalletPermissionSnapshot | null,
	) {
		const binding = record.approval!.binding;
		if (
			!snapshot ||
			snapshot.signer.signerAddress !== binding.signerAddress ||
			snapshot.signer.algorithm !== PasskeyWalletAlgorithm.Es256 ||
			!snapshot.signer.publicKey ||
			!equal(snapshot.signer.publicKey, bytes(record.publicKey, 33)) ||
			snapshot.policyAddress !== binding.policyAddress ||
			!snapshot.signer.policyAddress ||
			new PublicKey(snapshot.signer.policyAddress).toBase58() !== binding.policyAddress ||
			hex(snapshot.permission.policyHash) !== binding.policyHash ||
			!equal(
				encodePasskeyWalletPermissionPolicy(snapshot.permission.policy),
				bytes(binding.policyBase64),
			)
		)
			fail("Finalized native grant does not match the retained delegate and policy.");
		return snapshot;
	}
	async function connect(record: NativeWalletSessionRecord, epoch: number, signal?: AbortSignal) {
		if (!record.approval) fail("Approve native wallet access first.");
		const w = record.approval.binding.wallet;
		const connection = new Connection(options.rpcUrl, "finalized");
		if (
			(await waitForWalletSessionDevice(
				() => connection.getGenesisHash(),
				signal ?? new AbortController().signal,
			)) !== options.genesisHash
		)
			fail("Native RPC genesis mismatch.");
		current(epoch, signal);
		const client = await createPasskeyWalletClient({
			rpcUrl: options.rpcUrl,
			genesisHash: w.genesisHash,
			programAddress: w.programAddress,
			wallet: new PublicKey(w.walletAddress),
			domain: bytes(w.domain, 32),
			rpId: w.rpId,
			origin: options.origin,
			allowedOrigins: w.origins,
			publicKey: bytes(w.publicKey),
			algorithm: w.algorithm,
			...(options.payer
				? { payer: options.payer }
				: options.sponsor
					? { sponsor: options.sponsor }
					: options.sponsorship
						? { sponsorship: options.sponsorship }
						: fail("Configure a native fee payer.")),
			requestAssertion: async () => fail("The delegate cannot authorize root operations."),
			beforeTransactionSubmit: async (intent) => {
				current(epoch, signal);
				if (
					!activeOperation ||
					record.journal ||
					(intent.kind !== "activateSigner" && intent.kind !== "execute") ||
					intent.requiredCommitment !== "finalized"
				)
					fail("Unexpected native wallet transaction.");
				record.journal = {
					...intent,
					transaction: intent.transaction.slice(),
					operationId: activeOperation,
				};
				record.operations[activeOperation] = {
					...record.operations[activeOperation]!,
					status: "signed",
					signature: intent.signature,
				};
				await store.write(scope, record);
				publishOperation(record, activeOperation);
				current(epoch, signal);
			},
		});
		if (client.vaultAddress !== w.address || client.walletStateAddress !== w.walletAddress)
			fail("Derived native vault does not match the approved wallet.");
		const signer = {
			signerAddress: record.approval.binding.signerAddress,
			algorithm: PasskeyWalletAlgorithm.Es256,
			publicKey: bytes(record.publicKey, 33),
			/** Software-delegate proof. Synthesized flags do not establish authenticator UP/UV. */
			requestAssertion: async (
				input: Parameters<NonNullable<PasskeyWalletClientOptions["requestAssertion"]>>[0],
			) => {
				current(epoch, input.signal);
				if (
					input.rpId !== w.rpId ||
					input.origin !== options.origin ||
					input.challenge.length !== 32 ||
					(input.algorithm !== undefined && input.algorithm !== PasskeyWalletAlgorithm.Es256)
				)
					fail("Delegate challenge mismatch.");
				const authenticatorData = new Uint8Array(37);
				authenticatorData.set(
					new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(w.rpId))),
				);
				authenticatorData[32] = 5;
				const challenge = base64(input.challenge)
					.replace(/\+/g, "-")
					.replace(/\//g, "_")
					.replace(/=+$/, "");
				const clientDataJSON = new TextEncoder().encode(
					JSON.stringify({
						type: "webauthn.get",
						challenge,
						origin: options.origin,
						crossOrigin: false,
					}),
				);
				const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientDataJSON));
				const payload = Uint8Array.of(...authenticatorData, ...hash);
				const signature = signatureDer(
					new Uint8Array(
						await crypto.subtle.sign(
							{ name: "ECDSA", hash: "SHA-256" },
							record.key.privateKey,
							payload,
						),
					),
				);
				current(epoch, input.signal);
				return { authenticatorData, clientDataJSON, signature };
			},
		};
		return { client, signer };
	}
	function show(record: NativeWalletSessionRecord, snapshot: PasskeyWalletPermissionSnapshot) {
		clearTimeout(expiryTimer);
		expiryTimer = undefined;
		const p = snapshot.permission.policy;
		const status =
			snapshot.signer.status === "revoked" || snapshot.permission.status === "revoked"
				? "revoked"
				: snapshot.chainTime >= p.validUntil
					? "expired"
					: snapshot.signer.status === "pending"
						? "pending"
						: snapshot.executable
							? "active"
							: "unavailable";
		publish({
			status,
			accountId: record.approval!.accountId,
			vaultAddress: record.approval!.binding.wallet.address,
			walletStateAddress: record.approval!.binding.wallet.walletAddress,
			binding: record.approval!.binding,
			snapshot,
			...(state.operation && Object.hasOwn(record.operations, state.operation.operationId)
				? { operation: operationState(record, state.operation.operationId) }
				: {}),
			...(record.journal ? { needsReconciliation: true } : {}),
			closed: false,
		});
		if (status === "active" && state.status === "active" && !state.closed) {
			const deadline = Date.now() + Number(p.validUntil - snapshot.chainTime) * 1000;
			const expire = () => {
				if (state.status !== "active") return;
				if (Date.now() < deadline) {
					expiryTimer = setTimeout(expire, Math.min(deadline - Date.now(), 2_147_483_647));
					return;
				}
				publish({ ...state, status: "expired" });
			};
			// This view timer starts from observed chain time. Every mutation still reads current chain authority.
			expiryTimer = setTimeout(expire, Math.min(deadline - Date.now(), 2_147_483_647));
		}
	}
	async function locked<T>(
		action: (epoch: number, signal: AbortSignal) => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		if (state.closed || pending)
			fail("A native wallet operation is unavailable or already in progress.");
		pending = true;
		let releaseIdle!: () => void;
		idle = new Promise<void>((resolve) => {
			releaseIdle = resolve;
		});
		const owner = new AbortController(),
			epoch = generation;
		controller = owner;
		const combined = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal;
		try {
			return await store.withLock(scope, async () => {
				current(epoch, combined);
				return action(epoch, combined);
			});
		} finally {
			releaseIdle();
			if (controller === owner) {
				controller = undefined;
				pending = false;
			}
		}
	}
	let activeOperation: string | undefined;
	const operationStates = new Map<string, NativeWalletOperationState>();
	const inFlight = new Map<string, Promise<unknown>>();
	function getOperationState(id: string): NativeWalletOperationState {
		const operation = operationStates.get(id);
		if (!operation)
			throw new NativeWalletSessionError("OPERATION_NOT_FOUND", "prepared", "review", id);
		return operation;
	}

	function publishOperation(record: NativeWalletSessionRecord, id: string) {
		const operation = operationState(record, id);
		operationStates.set(id, operation);
		publish({ ...state, operation, needsReconciliation: Boolean(record.journal) });
	}
	async function refresh(record: NativeWalletSessionRecord, epoch: number, signal?: AbortSignal) {
		const { client } = await connect(record, epoch, signal);
		const snapshot = assertSnapshot(
			record,
			await client.getPermissionGrant({
				signerAddress: record.approval!.binding.signerAddress,
				...(signal ? { signal } : {}),
			}),
		);
		current(epoch, signal);
		show(record, snapshot);
	}
	function handle(id: string): NativeWalletOperationHandle {
		const reconcile = (input: { signal?: AbortSignal } = {}) =>
			locked(async (epoch, signal) => {
				const record = await readRecord();
				if (!record || !Object.hasOwn(record.operations, id))
					throw new NativeWalletSessionError("OPERATION_NOT_FOUND", "prepared", "review", id);
				if (record.journal?.operationId === id) await reconcileRecord(record, epoch, signal);
				else if (record.operations[id]!.status === "prepared") {
					// The submission hook must persist a signed journal before any broadcast.
					// An interrupted preparation with no journal is terminal and is never retried.
					record.operations[id] = { ...record.operations[id]!, status: "failed" };
					await store.write(scope, record);
				}
				await refresh(record, epoch, signal);
				publishOperation(record, id);
				return copy(getOperationState(id));
			}, input.signal).catch((error) => {
				if (error instanceof NativeWalletSessionError) throw error;
				throw new NativeWalletSessionError(
					"RECONCILIATION_UNAVAILABLE",
					getOperationState(id).stage,
					"reconcile",
					id,
					error,
					handle(id),
				);
			});
		return {
			operationId: id,
			getState: () => copy(getOperationState(id)),
			reconcile,
			async wait(input = {}) {
				const timeout = input.timeoutMs ?? 60_000,
					interval = input.pollIntervalMs ?? 1_000;
				if (
					!Number.isFinite(timeout) ||
					timeout < 1 ||
					timeout > 900_000 ||
					!Number.isFinite(interval) ||
					interval < 1 ||
					interval > 60_000
				)
					throw new NativeWalletSessionError(
						"INVALID_WAIT_OPTIONS",
						getOperationState(id).stage,
						"review",
						id,
					);
				const owner = new AbortController();
				waitControllers.add(owner);
				let timedOut = false;
				const combined = input.signal
					? AbortSignal.any([input.signal, owner.signal])
					: owner.signal;
				const timer = setTimeout(() => {
					timedOut = true;
					owner.abort(new Error("Operation wait timed out."));
				}, timeout);
				try {
					const running = inFlight.get(id)?.catch(() => {});
					if (running) await waitForWalletSessionDevice(() => running, combined, timeout);
					if (pending) await waitForWalletSessionDevice(() => idle, combined, timeout);
					while (true) {
						combined.throwIfAborted();
						const next = await waitForWalletSessionDevice(
							(bounded) => reconcile({ signal: bounded }),
							combined,
							timeout,
						);
						if (next.outcome !== "pending") return next;
						await new Promise<void>((resolve, reject) => {
							const abort = () => {
								clearTimeout(delay);
								reject(combined.reason);
							};
							const delay = setTimeout(() => {
								combined.removeEventListener("abort", abort);
								resolve();
							}, interval);
							combined.addEventListener("abort", abort, { once: true });
							if (combined.aborted) abort();
						});
					}
				} catch (error) {
					if (combined.aborted)
						throw new NativeWalletSessionError(
							timedOut ? "OPERATION_PENDING" : "OPERATION_WAIT_ABORTED",
							getOperationState(id).stage,
							"reconcile",
							id,
							error,
							handle(id),
						);
					throw error;
				} finally {
					clearTimeout(timer);
					waitControllers.delete(owner);
				}
			},
		};
	}
	async function startOperation(id: string, run: (prepared: () => void) => Promise<unknown>) {
		let ready!: () => void, reject!: (error: unknown) => void;
		const durable = new Promise<void>((resolve, rejectReady) => {
			ready = resolve;
			reject = rejectReady;
		});
		const running = run(ready);
		inFlight.set(id, running);
		void running.then(ready, reject).finally(() => {
			if (inFlight.get(id) === running) inFlight.delete(id);
		});
		await durable;
		return handle(id);
	}
	async function acknowledge(
		record: NativeWalletSessionRecord,
		epoch: number,
		signal: AbortSignal,
	) {
		if (!record.challenge || !record.deliveryId) return;
		await waitForWalletSessionDevice(
			(boundedSignal) => approval.acknowledge(record.challenge!, record.deliveryId!, boundedSignal),
			signal,
		);
		current(epoch, signal);
		delete record.challenge;
		delete record.deliveryId;
		await store.write(scope, record);
	}
	function authorizationError(error: unknown): NativeWalletSessionError {
		const code =
			error instanceof WalletSessionDeviceError ? error.code : "AUTHORIZATION_UNRESOLVED";
		const stage =
			error instanceof WalletSessionDeviceError && error.stage
				? error.stage
				: code === "device_approval_committed"
					? "committed"
					: ["device_denied", "device_canceled", "wallet_fresh_approval_required"].includes(code)
						? "terminal"
						: "committed";
		const recovery = stage === "awaiting" || stage === "terminal" ? "restart" : "restore";
		publish({ ...state, authorization: { stage, recoveryAction: recovery } });
		return new NativeWalletSessionError(code, stage, recovery, undefined, error);
	}
	async function cancelAuthorization(input: { signal?: AbortSignal } = {}) {
		if (pending) {
			++generation;
			controller?.abort();
			await idle;
		}
		return locked(async (epoch, signal) => {
			const record = await readRecord();
			if (record?.approval || record?.journal)
				throw new NativeWalletSessionError("AUTHORIZATION_COMMITTED", "committed", "revoke");
			if (!record?.challenge) return;
			if (!approval.cancel)
				throw new NativeWalletSessionError("CANCELLATION_UNSUPPORTED", "committed", "restore");
			try {
				await waitForWalletSessionDevice(
					(bounded) => approval.cancel!(record.challenge!, bounded),
					signal,
				);
			} catch (error) {
				const safe =
					error instanceof WalletSessionDeviceError &&
					(["device_canceled", "device_denied", "wallet_fresh_approval_required"].includes(
						error.code,
					) ||
						(error.code === "device_expired" && error.stage === "awaiting"));
				if (!safe) throw authorizationError(error);
			}
			current(epoch, signal);
			delete record.challenge;
			delete record.requestedPolicy;
			await store.write(scope, record);
			publish({
				status: "disconnected",
				closed: false,
				authorization: { stage: "terminal", recoveryAction: "restart" },
			});
		}, input.signal);
	}
	async function receive(
		record: NativeWalletSessionRecord,
		epoch: number,
		signal: AbortSignal,
		popup?: NativeWalletApprovalPopup,
	) {
		const challenge = record.challenge;
		if (!challenge) fail("No retained native approval request.");
		let interval = challenge.interval;
		const deadline = Date.now() + (options.timeoutMs ?? 120_000);
		while (true) {
			current(epoch, signal);
			// One final bounded status read after popup closure can recover an already committed result.
			const closed = popup?.closed;
			const remaining = deadline - Date.now();
			if (remaining <= 0)
				fail("Native approval is still pending. Restore to check the retained request.");
			let result;
			try {
				result = await waitForWalletSessionDevice(
					(boundedSignal) => approval.poll(challenge, boundedSignal),
					signal,
					Math.min(15_000, remaining),
				);
			} catch (error) {
				if (
					!(error instanceof WalletSessionDeviceError) ||
					error.code !== "device_slow_down" ||
					closed
				)
					throw authorizationError(error);
				interval = Math.max(interval, error.retryAfter ?? interval + 1);
			}
			current(epoch, signal);
			if (result?.status === "confirmed") {
				const binding = await validateNativeWalletGrantBinding(result.result);
				validateNativeWalletRequestPolicy(
					decodePasskeyWalletPermissionPolicy(bytes(binding.policyBase64)),
				);
				const received = { accountId: result.result.wallet.accountId, binding };
				pin(received, record.publicKey);
				if (record.requestedPolicy && binding.policyBase64 !== record.requestedPolicy)
					fail("The approved native policy changed.");
				record.approval = received;
				const { client } = await connect(record, epoch, signal);
				const snapshot = assertSnapshot(
					record,
					await client.getPermissionGrant({ signerAddress: binding.signerAddress, signal }),
				);
				current(epoch, signal);
				record.deliveryId = result.deliveryId;
				await store.write(scope, record);
				current(epoch, signal);
				// Durable import precedes acknowledgement. A lost ack remains resumable and idempotent.
				await acknowledge(record, epoch, signal);
				current(epoch, signal);
				show(record, snapshot);
				current(epoch, signal);
				return copy(received);
			}
			if (result?.status === "pending") interval = result.interval;
			if (closed) fail("Native approval closed. Restore to check the retained request.");
			if (popup?.closed) continue;
			if (Date.now() >= deadline)
				fail("Native approval is still pending. Restore to check the retained request.");
			await new Promise<void>((resolve, reject) => {
				const onAbort = () => {
					clearTimeout(timer);
					reject(signal.reason);
				};
				const timer = setTimeout(
					() => {
						signal.removeEventListener("abort", onAbort);
						resolve();
					},
					Math.min(Math.min(60, interval) * 1000, Math.max(1, deadline - Date.now())),
				);
				signal.addEventListener("abort", onAbort, { once: true });
			});
		}
	}
	async function reconcileRecord(
		record: NativeWalletSessionRecord,
		epoch: number,
		signal?: AbortSignal,
	) {
		const journal = record.journal;
		if (!journal) return null;
		const { client } = await connect(record, epoch, signal);
		const outcome = await client.reconcileTransaction({
			signature: journal.signature,
			lastValidBlockHeight: journal.lastValidBlockHeight,
			requiredCommitment: journal.requiredCommitment ?? "finalized",
			...(signal ? { signal } : {}),
		});
		current(epoch, signal);
		if (outcome !== "pending") {
			const operation = record.operations[journal.operationId];
			if (!operation) fail("Native journal has no retained operation.");
			const terminal = { ...operation, status: outcome, signature: journal.signature };
			const next = {
				...record,
				operations: { ...record.operations, [journal.operationId]: terminal },
			};
			delete next.journal;
			// Retain the exact in-memory journal until terminal persistence succeeds too.
			await store.write(scope, next);
			record.operations = next.operations;
			delete record.journal;
		}
		publishOperation(record, journal.operationId);
		return { signature: journal.signature, outcome };
	}
	async function mutation(
		kind: "activateSigner" | "execute",
		operationId: string,
		instructions: readonly TransactionInstruction[],
		signal?: AbortSignal,
		prepared?: () => void,
	) {
		if (
			!operationId ||
			operationId.length > 128 ||
			["__proto__", "constructor", "prototype"].includes(operationId)
		)
			fail("Provide a unique native operation ID of at most 128 characters.");
		// Copy before any asynchronous work so a caller cannot mutate the approved instruction.
		const calls = instructions.map(
			(ix) =>
				new TransactionInstruction({
					programId: new PublicKey(ix.programId.toBytes()),
					keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey.toBytes()) })),
					data: ix.data.slice(),
				}),
		);
		const copied = calls.map((ix) => ({
			programId: ix.programId.toBase58(),
			keys: ix.keys.map((k) => ({
				pubkey: k.pubkey.toBase58(),
				isSigner: k.isSigner,
				isWritable: k.isWritable,
			})),
			data: base64(ix.data),
		}));
		const fingerprint = JSON.stringify([kind, copied]);
		return locked(async (epoch, combined) => {
			const record = await readRecord();
			if (!record?.approval) fail("Approve native wallet access first.");
			const unresolved =
				record.journal?.operationId ??
				Object.keys(record.operations).find((id) =>
					["prepared", "signed"].includes(record.operations[id]!.status),
				);
			if (unresolved)
				throw new NativeWalletSessionError(
					"OPERATION_UNRESOLVED",
					record.journal ? "signed" : "prepared",
					"reconcile",
					unresolved,
					new Error("Reconcile the retained operation before another operation."),
				);
			const previous = Object.hasOwn(record.operations, operationId)
				? record.operations[operationId]
				: undefined;
			if (previous && previous.fingerprint !== fingerprint)
				throw new NativeWalletSessionError(
					"OPERATION_ID_CONFLICT",
					"prepared",
					"review",
					operationId,
					new Error("Native operation ID was used for another action."),
				);
			if (previous?.status === "confirmed") {
				publishOperation(record, operationId);
				prepared?.();
				return previous.signature;
			}
			if (previous?.status === "prepared" || previous?.status === "signed")
				throw new NativeWalletSessionError(
					"OPERATION_UNRESOLVED",
					previous.status,
					"reconcile",
					operationId,
				);
			if (previous?.status === "failed")
				throw new NativeWalletSessionError(
					"OPERATION_FAILED",
					"failed",
					"review",
					operationId,
					new Error("This native operation failed. Review before using a new operation ID."),
				);
			if (!previous && Object.keys(record.operations).length >= 1024)
				fail("Native operation history is full. Use another key slot.");
			const { client, signer } = await connect(record, epoch, combined);
			const snapshot = assertSnapshot(
				record,
				await client.getPermissionGrant({ signerAddress: signer.signerAddress, signal: combined }),
			);
			current(epoch, combined);
			if (kind === "execute" && !snapshot.executable)
				fail("The native grant cannot execute this action.");
			if (
				calls.some(
					(ix) =>
						ix.data[0] === 12 &&
						[
							"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
							"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
						].includes(ix.programId.toBase58()),
				)
			) {
				const assessment = await client.preflight({
					authority: record.approval.binding.wallet.address,
					signer,
					instructions: calls,
					signal: combined,
				});
				if (!assessment.allowed)
					throw new NativeWalletSessionError(
						assessment.reason ?? "PREFLIGHT_DENIED",
						"prepared",
						"review",
						operationId,
					);
			}
			record.operations[operationId] = { fingerprint, kind, status: "prepared" };
			await store.write(scope, record);
			current(epoch, combined);
			publishOperation(record, operationId);
			prepared?.();
			activeOperation = operationId;
			try {
				const signature =
					kind === "activateSigner"
						? await client.activateSigner({ ...signer, signal: combined })
						: await client.execute({
								authority: record.approval.binding.wallet.address,
								authorization: { kind: "grant", proof: { kind: "signature", signer } },
								instructions: calls,
								signal: combined,
							});
				current(epoch, combined);
				if (record.journal) {
					const outcome = await reconcileRecord(record, epoch, combined);
					if (outcome?.outcome !== "confirmed")
						fail("The signed native operation still needs reconciliation.");
				} else {
					record.operations[operationId] = {
						fingerprint,
						kind,
						status: "confirmed",
						...(signature ? { signature } : {}),
					};
					await store.write(scope, record);
				}
				const latest = assertSnapshot(
					record,
					await client.getPermissionGrant({
						signerAddress: signer.signerAddress,
						signal: combined,
					}),
				);
				current(epoch, combined);
				show(record, latest);
				publishOperation(record, operationId);
				current(epoch, combined);
				return signature;
			} catch (error) {
				const retained = record.operations[operationId];
				const terminal = retained?.status === "confirmed" || retained?.status === "failed";
				if (!record.journal && !terminal) {
					record.operations[operationId] = { fingerprint, kind, status: "failed" };
					await store.write(scope, record);
				}
				if (!state.closed && epoch === generation) publishOperation(record, operationId);
				throw new NativeWalletSessionError(
					record.journal
						? "TRANSACTION_UNRESOLVED"
						: terminal
							? "OPERATION_REFRESH_UNAVAILABLE"
							: "OPERATION_FAILED",
					record.journal ? "signed" : terminal ? retained.status : "failed",
					record.journal || terminal ? "reconcile" : "review",
					operationId,
					error,
				);
			} finally {
				activeOperation = undefined;
			}
		}, signal).catch((error) => {
			if (error instanceof NativeWalletSessionError) throw error;
			throw new NativeWalletSessionError(
				"OPERATION_UNAVAILABLE",
				"prepared",
				"review",
				operationId,
				error,
			);
		});
	}
	async function transfer(
		input: {
			operationId: string;
			recipient: string;
			lamports: bigint;
			signal?: AbortSignal;
		},
		prepared?: () => void,
	) {
		input = { ...input };
		const epoch = generation;
		if (input.lamports <= 0n || input.lamports > 0xffff_ffff_ffff_ffffn)
			fail("Invalid native SOL amount.");
		const record = await readRecord();
		current(epoch, input.signal);
		if (!record?.approval) fail("Approve native wallet access first.");
		return mutation(
			"execute",
			input.operationId,
			[
				SystemProgram.transfer({
					fromPubkey: new PublicKey(record.approval.binding.wallet.address),
					toPubkey: new PublicKey(canonicalAddress(input.recipient)),
					lamports: input.lamports,
				}),
			],
			input.signal,
			prepared,
		);
	}
	function authorize(
		input: { policy?: PasskeyWalletPermissionPolicy; signal?: AbortSignal } = {},
		reservedPopup?: NativeWalletApprovalPopup,
	) {
		if (state.closed || pending || input.signal?.aborted)
			return Promise.reject(new Error("Native approval is unavailable."));
		const initialGeneration = generation;
		let policyBase64: string | undefined;
		try {
			policyBase64 = input.policy
				? base64(
						encodePasskeyWalletPermissionPolicy(validateNativeWalletRequestPolicy(input.policy)),
					)
				: undefined;
		} catch (error) {
			reservedPopup?.close();
			return Promise.reject(error);
		}
		const popup = reservedPopup ?? options.openPopup?.() ?? reservePopup(options.accountOrigin);
		return Promise.resolve()
			.then(() => {
				current(initialGeneration, input.signal);
				return locked(async (epoch, signal) => {
					let record = await readRecord();
					if (record?.journal || record?.approval)
						fail("Restore this native grant or use another key slot.");
					if (!record) {
						const key = await crypto.subtle.generateKey(
							{ name: "ECDSA", namedCurve: "P-256" },
							false,
							["sign", "verify"],
						);
						const publicKey = await keyPublic(key);
						current(epoch, signal);
						record = { version: 1, key, publicKey, operations: {} };
						await store.write(scope, record);
					}
					current(epoch, signal);
					if (record.challenge) {
						if (policyBase64 !== record.requestedPolicy)
							fail("Resume the original native policy before changing this request.");
					} else {
						const challenge = validateWalletSessionDeviceChallenge(
							await waitForWalletSessionDevice(
								(boundedSignal) =>
									approval.start({
										request: { version: 1, name: options.name, publicKey: record.publicKey },
										...(policyBase64 ? { policyBase64 } : {}),
										signal: boundedSignal,
									}),
								signal,
							),
							options.accountOrigin,
						);
						current(epoch, signal);
						record.challenge = challenge;
						if (policyBase64) record.requestedPolicy = policyBase64;
						await store.write(scope, record);
					}
					current(epoch, signal);
					if (new URL(record.challenge.verificationUriComplete).origin !== options.accountOrigin)
						fail("Invalid native approval origin.");
					popup.navigate(record.challenge.verificationUriComplete);
					return receive(record, epoch, signal, popup);
				}, input.signal);
			})
			.finally(() => popup.close());
	}
	const api = {
		/** Explicit review only. The popup is reserved before the first await. No automatic activation. */
		authorize(input: { policy?: PasskeyWalletPermissionPolicy; signal?: AbortSignal } = {}) {
			return authorize(input);
		},
		restore(input: { signal?: AbortSignal; readOnly?: boolean } = {}) {
			return locked(async (epoch, signal) => {
				publish({ status: "disconnected", closed: false });
				const record = await readRecord();
				if (record?.challenge && !record.approval) {
					if (input.readOnly) {
						current(epoch, signal);
						publish({ status: "pending", closed: false });
						return null;
					}
					return receive(record, epoch, signal);
				}
				if (!record?.approval) {
					current(epoch, signal);
					publish({ status: "disconnected", closed: false });
					return null;
				}
				const { client } = await connect(record, epoch, signal);
				const snapshot = assertSnapshot(
					record,
					await client.getPermissionGrant({
						signerAddress: record.approval.binding.signerAddress,
						signal,
					}),
				);
				current(epoch, signal);
				if (!input.readOnly) await acknowledge(record, epoch, signal);
				current(epoch, signal);
				show(record, snapshot);
				if (record.journal) publishOperation(record, record.journal.operationId);
				current(epoch, signal);
				return copy(record.approval);
			}, input.signal);
		},
		activate(input: { operationId: string; signal?: AbortSignal }) {
			return mutation("activateSigner", input.operationId, [], input.signal);
		},
		execute(input: {
			operationId: string;
			instructions: readonly TransactionInstruction[];
			signal?: AbortSignal;
		}) {
			return mutation("execute", input.operationId, input.instructions, input.signal);
		},
		/** Exact native SOL base units. Use transferToken for explicit existing token accounts. */
		transfer(input: {
			operationId: string;
			recipient: string;
			lamports: bigint;
			signal?: AbortSignal;
		}) {
			return transfer(input);
		},
		/** Read exact history only. Never resubmits a wire or obtains a replacement proof. */
		reconcile(input: { signal?: AbortSignal } = {}) {
			return locked(async (epoch, signal) => {
				const record = await readRecord();
				const result = record?.approval ? await reconcileRecord(record, epoch, signal) : null;
				current(epoch, signal);
				if (record?.approval) await refresh(record, epoch, signal);
				current(epoch, signal);
				return result;
			}, input.signal);
		},
		getState: () => copy(state),
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		/** Clears the local view. Keys, approved bindings and unresolved journals remain recoverable. */
		disconnect() {
			++generation;
			controller?.abort();
			for (const owner of waitControllers) owner.abort();
			publish({ status: "disconnected", closed: state.closed });
		},
		close() {
			++generation;
			controller?.abort();
			for (const owner of waitControllers) owner.abort();
			publish({ status: "disconnected", closed: true });
			listeners.clear();
		},
	};
	return Object.assign(api, {
		cancelAuthorization,
		restartAuthorization(
			input: { policy?: PasskeyWalletPermissionPolicy; signal?: AbortSignal } = {},
		) {
			const snapshot = {
				...input,
				...(input.policy ? { policy: validateNativeWalletRequestPolicy(input.policy) } : {}),
			};
			const popup = options.openPopup?.() ?? reservePopup(options.accountOrigin);
			let delegated = false;
			return cancelAuthorization(input)
				.then(() => {
					delegated = true;
					return authorize(snapshot, popup);
				})
				.finally(() => {
					if (!delegated) popup.close();
				});
		},
		operations: {
			activate(input: { operationId: string; signal?: AbortSignal }) {
				return startOperation(input.operationId, (ready) =>
					mutation("activateSigner", input.operationId, [], input.signal, ready),
				);
			},
			execute(input: {
				operationId: string;
				instructions: readonly TransactionInstruction[];
				signal?: AbortSignal;
			}) {
				return startOperation(input.operationId, (ready) =>
					mutation("execute", input.operationId, input.instructions, input.signal, ready),
				);
			},
			transfer(input: {
				operationId: string;
				recipient: string;
				lamports: bigint;
				signal?: AbortSignal;
			}) {
				return startOperation(input.operationId, (ready) => transfer(input, ready));
			},
			async get(id: string) {
				const record = await readRecord();
				if (!record || !Object.hasOwn(record.operations, id)) return null;
				operationStates.set(id, operationState(record, id));
				return handle(id);
			},
		},
		preflight(input: { instructions: readonly TransactionInstruction[]; signal?: AbortSignal }) {
			const instructions = input.instructions.map(
				(ix) =>
					new TransactionInstruction({
						programId: new PublicKey(ix.programId.toBytes()),
						keys: ix.keys.map((key) => ({ ...key, pubkey: new PublicKey(key.pubkey.toBytes()) })),
						data: ix.data.slice(),
					}),
			);
			return locked(async (epoch, signal) => {
				const record = await readRecord();
				if (!record?.approval) fail("Approve native wallet access first.");
				const unresolved =
					record.journal?.operationId ??
					Object.keys(record.operations).find((id) =>
						["prepared", "signed"].includes(record.operations[id]!.status),
					);
				if (unresolved) {
					operationStates.set(unresolved, operationState(record, unresolved));
					throw new NativeWalletSessionError(
						"NEEDS_RECONCILIATION",
						record.journal ? "signed" : "prepared",
						"reconcile",
						unresolved,
						undefined,
						handle(unresolved),
					);
				}
				const { client, signer } = await connect(record, epoch, signal);
				return client.preflight({
					authority: record.approval.binding.wallet.address,
					signer,
					instructions,
					signal,
				});
			}, input.signal);
		},
		async transferToken(
			input: NativeWalletTokenTransferInput & { operationId: string; signal?: AbortSignal },
		) {
			input = { ...input };
			const record = await readRecord();
			if (!record?.approval) fail("Approve native wallet access first.");
			const instruction = buildNativeWalletTokenTransfer(
				input,
				record.approval.binding.wallet.address,
			);
			return mutation("execute", input.operationId, [instruction], input.signal);
		},
	});
}
