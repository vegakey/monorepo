import { PasskeyWalletAlgorithm } from "./passkey-wallet";
/** Agent software-key helpers compatible with the native CLI. These proofs do not establish authenticator UP/UV. */
import {
	createHash,
	createPrivateKey,
	createPublicKey,
	ECDH,
	generateKeyPairSync,
	sign,
	type KeyObject,
} from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionInstruction,
} from "@solana/web3.js";
import { sol } from "./passkey-wallet/permission-policy";
import { isPasskeyWalletRpOrigin } from "./passkey-wallet/endpoint";
import {
	decodePasskeyWalletPermissionPolicy,
	derivePasskeyWalletPermissionAddresses,
	encodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
} from "./passkey-wallet/permissions";
import {
	createPasskeyWalletClient,
	type PasskeyWalletClientOptions,
	type PasskeyWalletPermissionSnapshot,
	type PasskeyWalletTransactionIntent,
} from "./passkey-wallet-client";

export interface AgentWalletRequest {
	version: 1;
	name: string;
	publicKey: string;
}
export interface AgentWalletBinding extends AgentWalletRequest {
	signerAddress: string;
	policyAddress: string;
	policyBase64: string;
	policyHash: string;
	wallet: {
		walletAddress: string;
		address: string;
		programAddress: string;
		genesisHash: string;
		domain: string;
		publicKey: string;
		algorithm: PasskeyWalletAlgorithm.Es256 | PasskeyWalletAlgorithm.MlDsa44;
		rpId: string;
		origins: string[];
		network: "localnet" | "devnet" | "testnet";
	};
}
export interface AgentWalletKey extends AgentWalletRequest {
	privateKey: string;
}
export interface AgentWalletJournal {
	signature: string;
	kind: "activateSigner" | "execute";
	lastValidBlockHeight: string;
	transaction: string;
}
export interface AgentWalletState {
	version: 1;
	binding: AgentWalletBinding;
	journal?: AgentWalletJournal;
	lastResult?: { signature: string; outcome: "confirmed" | "failed" };
}
function fail(message: string): never {
	throw new Error(message);
}
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) fail("Expected a JSON object.");
	return value as Record<string, unknown>;
}
function exact(value: unknown, keys: string[]): Record<string, unknown> {
	const r = record(value);
	if (Object.keys(r).toSorted().join("\0") !== keys.toSorted().join("\0"))
		fail("Unexpected or missing JSON fields.");
	return r;
}
function text(value: unknown): string {
	if (typeof value !== "string" || !value || value.length > 8192) fail("Invalid text field.");
	return value;
}
export function agentWalletBase64(value: unknown, length?: number): Uint8Array {
	const encoded = text(value),
		bytes = Buffer.from(encoded, "base64");
	if (bytes.toString("base64") !== encoded || (length !== undefined && bytes.length !== length))
		fail("Invalid canonical base64.");
	return Uint8Array.from(bytes);
}
function address(value: unknown): string {
	const s = text(value);
	if (new PublicKey(s).toBase58() !== s) fail("Invalid canonical address.");
	return s;
}
function compressed(value: unknown): Uint8Array {
	const bytes = agentWalletBase64(value, 33);
	if (bytes[0] !== 2 && bytes[0] !== 3) fail("Expected a compressed P-256 public key.");
	ECDH.convertKey(bytes, "prime256v1");
	return bytes;
}
function same(a: Uint8Array, b: Uint8Array): boolean {
	return Buffer.from(a).equals(Buffer.from(b));
}
export function parseAgentWalletRequest(value: unknown): AgentWalletRequest {
	const r = exact(value, ["version", "name", "publicKey"]);
	if (
		r.version !== 1 ||
		typeof r.name !== "string" ||
		!r.name.trim() ||
		r.name.length > 80 ||
		new TextDecoder().decode(new TextEncoder().encode(r.name)) !== r.name ||
		Array.from(r.name).some(
			(character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
		)
	)
		fail("Invalid v1 agent name.");
	compressed(r.publicKey);
	return { version: 1, name: r.name, publicKey: text(r.publicKey) };
}
export async function parseAgentWalletBinding(value: unknown): Promise<AgentWalletBinding> {
	const r = exact(value, [
		"version",
		"name",
		"publicKey",
		"signerAddress",
		"policyAddress",
		"policyBase64",
		"policyHash",
		"wallet",
	]);
	const request = parseAgentWalletRequest({
		version: r.version,
		name: r.name,
		publicKey: r.publicKey,
	});
	const w = exact(r.wallet, [
		"walletAddress",
		"address",
		"programAddress",
		"genesisHash",
		"domain",
		"publicKey",
		"algorithm",
		"rpId",
		"origins",
		"network",
	]);
	if (
		w.algorithm !== PasskeyWalletAlgorithm.Es256 &&
		w.algorithm !== PasskeyWalletAlgorithm.MlDsa44
	)
		fail("Unsupported root algorithm.");
	if (w.algorithm === PasskeyWalletAlgorithm.Es256) compressed(w.publicKey);
	else agentWalletBase64(w.publicKey, 1312);
	if (!agentWalletBase64(w.domain, 32).some(Boolean)) fail("Invalid deployment domain.");
	if (!["localnet", "devnet", "testnet"].includes(text(w.network))) fail("Unsupported network.");
	const rpId = text(w.rpId);
	if (
		!Array.isArray(w.origins) ||
		!w.origins.length ||
		w.origins.length > 16 ||
		new Set(w.origins).size !== w.origins.length
	)
		fail("Invalid origin allowlist.");
	const origins = w.origins.map((o) => {
		const origin = text(o);
		if (!isPasskeyWalletRpOrigin(origin, rpId)) fail("Invalid RP/origin binding.");
		return origin;
	});
	const policyBytes = agentWalletBase64(r.policyBase64),
		policy = decodePasskeyWalletPermissionPolicy(policyBytes);
	if (policy.mode === "full-execution")
		fail("Full execution grants are unsupported by the agent CLI.");
	if (policy.maxTransactions === 0n) fail("Agent grants require a finite transaction limit.");
	if (!same(policyBytes, encodePasskeyWalletPermissionPolicy(policy)))
		fail("Policy is not canonical.");
	const hash = Buffer.from(await hashPasskeyWalletPermissionPolicy(policyBytes)).toString("hex");
	if (r.policyHash !== hash) fail("Policy hash does not match policy bytes.");
	const wallet: AgentWalletBinding["wallet"] = {
		walletAddress: address(w.walletAddress),
		address: address(w.address),
		programAddress: address(w.programAddress),
		genesisHash: address(w.genesisHash),
		domain: text(w.domain),
		publicKey: text(w.publicKey),
		algorithm: w.algorithm,
		rpId,
		origins,
		network: w.network as AgentWalletBinding["wallet"]["network"],
	};
	const signerAddress = address(r.signerAddress),
		policyAddress = address(r.policyAddress);
	const pdas = await derivePasskeyWalletPermissionAddresses({
		programAddress: new PublicKey(wallet.programAddress).toBytes(),
		walletAddress: new PublicKey(wallet.walletAddress).toBytes(),
		signerAddress: new PublicKey(signerAddress).toBytes(),
	});
	if (new PublicKey(pdas.policyAddress).toBase58() !== policyAddress)
		fail("Policy PDA does not match wallet and signer.");
	return {
		...request,
		signerAddress,
		policyAddress,
		policyBase64: text(r.policyBase64),
		policyHash: hash,
		wallet,
	};
}
function publicBytes(key: KeyObject): Uint8Array {
	const jwk = createPublicKey(key).export({ format: "jwk" });
	if (jwk.crv !== "P-256" || !jwk.x || !jwk.y) fail("Expected a P-256 private key.");
	const y = Buffer.from(jwk.y, "base64url");
	return Uint8Array.of(2 | (y[31]! & 1), ...Buffer.from(jwk.x, "base64url"));
}
export function createAgentWalletKey(name: string): AgentWalletKey {
	const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	return {
		...parseAgentWalletRequest({
			version: 1,
			name,
			publicKey: Buffer.from(publicBytes(keys.privateKey)).toString("base64"),
		}),
		privateKey: keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
	};
}
export function parseAgentWalletKey(value: unknown): AgentWalletKey {
	const r = exact(value, ["version", "name", "publicKey", "privateKey"]),
		request = parseAgentWalletRequest({ version: r.version, name: r.name, publicKey: r.publicKey });
	const privateKey = text(r.privateKey),
		key = createPrivateKey(privateKey);
	if (!same(publicBytes(key), compressed(request.publicKey)))
		fail("Private key does not match the selected agent public key.");
	return { ...request, privateKey };
}
export function agentWalletRequest(key: AgentWalletKey): AgentWalletRequest {
	return { version: 1, name: key.name, publicKey: key.publicKey };
}
/** Deliberately synthesized software-delegate proof. No native user presence is claimed. */
export function createAgentSoftwareAssertion(
	key: AgentWalletKey,
	rpId: string,
	origin: string,
): NonNullable<PasskeyWalletClientOptions["requestAssertion"]> {
	const selected = createPrivateKey(parseAgentWalletKey(key).privateKey);
	return async (input) => {
		input.signal?.throwIfAborted();
		if (input.algorithm !== undefined && input.algorithm !== PasskeyWalletAlgorithm.Es256)
			fail("Expected an ES256 delegate proof.");
		if (input.rpId !== rpId || input.origin !== origin || input.challenge.length !== 32)
			fail("Delegate challenge does not match the imported binding.");
		const authenticatorData = new Uint8Array(37);
		authenticatorData.set(createHash("sha256").update(rpId).digest());
		authenticatorData[32] = 5;
		const clientDataJSON = Buffer.from(
			JSON.stringify({
				type: "webauthn.get",
				challenge: Buffer.from(input.challenge).toString("base64url"),
				origin,
				crossOrigin: false,
			}),
		);
		const payload = Buffer.concat([
			authenticatorData,
			createHash("sha256").update(clientDataJSON).digest(),
		]);
		// The native-assertion callback contract uses DER. The SDK normalizes it to
		// compact low-S when encoding the program authorization.
		const signature = Uint8Array.from(
			sign("sha256", payload, { key: selected, dsaEncoding: "der" }),
		);
		input.signal?.throwIfAborted();
		return { authenticatorData, clientDataJSON: Uint8Array.from(clientDataJSON), signature };
	};
}
export function assertAgentWalletSnapshot(
	binding: AgentWalletBinding,
	snapshot: PasskeyWalletPermissionSnapshot | null,
): asserts snapshot is PasskeyWalletPermissionSnapshot {
	if (
		!snapshot ||
		snapshot.signer.signerAddress !== binding.signerAddress ||
		snapshot.signer.algorithm !== PasskeyWalletAlgorithm.Es256 ||
		!snapshot.signer.publicKey ||
		!same(snapshot.signer.publicKey, compressed(binding.publicKey)) ||
		snapshot.policyAddress !== binding.policyAddress ||
		!snapshot.signer.policyAddress ||
		new PublicKey(snapshot.signer.policyAddress).toBase58() !== binding.policyAddress ||
		Buffer.from(snapshot.permission.policyHash).toString("hex") !== binding.policyHash ||
		!same(
			encodePasskeyWalletPermissionPolicy(snapshot.permission.policy),
			agentWalletBase64(binding.policyBase64),
		)
	)
		fail("Finalized program grant does not match the imported agent binding.");
}
export async function connectAgentWallet(input: {
	key: AgentWalletKey;
	binding: AgentWalletBinding;
	rpc: string;
	payer: Keypair;
	origin?: string;
	/** Recovery must remain possible after policy closure or revocation. */
	reconcileOnly?: boolean;
	beforeTransactionSubmit?: PasskeyWalletClientOptions["beforeTransactionSubmit"];
}) {
	const binding = await parseAgentWalletBinding(input.binding),
		key = parseAgentWalletKey(input.key),
		w = binding.wallet;
	if (key.publicKey !== binding.publicKey)
		fail("Selected agent key does not match the imported grant.");
	const origin = input.origin ?? w.origins[0]!;
	if (!w.origins.includes(origin)) fail("Origin is not in the immutable wallet allowlist.");
	const connection = new Connection(input.rpc, "finalized");
	if ((await connection.getGenesisHash()) !== w.genesisHash)
		fail("RPC genesis does not match the imported deployment.");
	const client = await createPasskeyWalletClient({
		rpcUrl: input.rpc,
		payer: input.payer,
		wallet: new PublicKey(w.walletAddress),
		programAddress: w.programAddress,
		genesisHash: w.genesisHash,
		domain: agentWalletBase64(w.domain, 32),
		rpId: w.rpId,
		origin,
		allowedOrigins: w.origins,
		publicKey: agentWalletBase64(w.publicKey),
		algorithm: w.algorithm,
		requestAssertion: async () => fail("The agent CLI cannot approve root operations."),
		...(input.beforeTransactionSubmit
			? { beforeTransactionSubmit: input.beforeTransactionSubmit }
			: {}),
	});
	if (client.vaultAddress !== w.address || client.walletStateAddress !== w.walletAddress)
		fail("Derived wallet vault does not match the imported binding.");
	const read = async () => {
		const snapshot = await client.getPermissionGrant({ signerAddress: binding.signerAddress });
		assertAgentWalletSnapshot(binding, snapshot);
		return snapshot;
	};
	if (!input.reconcileOnly) await read();
	return {
		client,
		connection,
		read,
		signer: {
			signerAddress: binding.signerAddress,
			algorithm: PasskeyWalletAlgorithm.Es256,
			publicKey: compressed(binding.publicKey),
			requestAssertion: createAgentSoftwareAssertion(key, w.rpId, origin),
		},
	};
}

/** Small bounded JSON reads also reject symlink key/state files. */
export async function readAgentWalletJson(path: string, privateFile = false): Promise<unknown> {
	const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		const info = await handle.stat();
		if (!info.isFile() || info.size > 131072 || (privateFile && (info.mode & 0o077) !== 0))
			fail("Expected a bounded private regular file (mode 600).");
		return JSON.parse(await handle.readFile("utf8")) as unknown;
	} finally {
		await handle.close();
	}
}
async function syncDirectory(path: string) {
	const dir = await open(dirname(path), "r");
	try {
		await dir.sync();
	} finally {
		await dir.close();
	}
}
export async function writeAgentWalletJson(
	path: string,
	value: unknown,
	exclusive = false,
): Promise<void> {
	const target = exclusive ? path : `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
	const handle = await open(target, "wx", 0o600);
	try {
		await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		if (!exclusive) await rename(target, path);
		await syncDirectory(path);
	} catch (error) {
		if (!exclusive) await unlink(target).catch(() => {});
		throw error;
	}
}
/** Fail closed after a crashed owner. Removing a stale lock is an explicit operator action. */
export async function withAgentWalletLock<T>(
	keyPath: string,
	action: (paths: { key: string; state: string }) => Promise<T>,
): Promise<T> {
	// Reject symlink keys before canonicalizing parent directories.
	await readAgentWalletJson(keyPath, true);
	const key = await realpath(resolve(keyPath)),
		lock = `${key}.lock`;
	let handle;
	try {
		handle = await open(lock, "wx", 0o600);
	} catch {
		fail(`Agent wallet is locked. Check the owner before removing ${lock}.`);
	}
	try {
		await handle.writeFile(JSON.stringify({ pid: process.pid }));
		await handle.sync();
		return await action({ key, state: `${key}.state.json` });
	} finally {
		await handle.close();
		await unlink(lock);
	}
}
export function journalAgentWalletIntent(
	input: PasskeyWalletTransactionIntent,
): AgentWalletJournal {
	if (input.kind !== "activateSigner" && input.kind !== "execute")
		fail("Unexpected root or enrollment transaction from agent client.");
	return {
		signature: input.signature,
		kind: input.kind,
		lastValidBlockHeight: input.lastValidBlockHeight.toString(),
		transaction: Buffer.from(input.transaction).toString("base64"),
	};
}
export async function reconcileAgentWallet(
	connection: Pick<Connection, "getSignatureStatuses" | "getBlockHeight">,
	journal: AgentWalletJournal,
): Promise<"pending" | "confirmed" | "failed"> {
	const read = async () => {
		const r = await connection.getSignatureStatuses([journal.signature], {
			searchTransactionHistory: true,
		});
		if (r.value.length !== 1) fail("Invalid transaction status response.");
		return r.value[0];
	};
	let status = await read();
	if (status == null) {
		const height = await connection.getBlockHeight("finalized");
		if (BigInt(height) <= BigInt(journal.lastValidBlockHeight)) return "pending";
		status = await read();
		if (status == null) return "failed";
	}
	if (status.confirmationStatus !== "finalized") return "pending";
	if (status.err === undefined) fail("Invalid finalized transaction status.");
	return status.err === null ? "confirmed" : "failed";
}
export function parseAgentWalletInstructions(value: unknown): TransactionInstruction[] {
	if (!Array.isArray(value) || !value.length || value.length > 255)
		fail("Provide 1..255 instructions.");
	return value.map((item) => {
		const r = exact(item, ["programId", "keys", "dataBase64"]);
		if (!Array.isArray(r.keys) || r.keys.length > 32) fail("Invalid instruction accounts.");
		const data = agentWalletBase64(r.dataBase64 === "" ? "AA==" : r.dataBase64);
		if (data.length > 1024) fail("Instruction data exceeds 1024 bytes.");
		return new TransactionInstruction({
			programId: new PublicKey(address(r.programId)),
			keys: r.keys.map((account) => {
				const k = exact(account, ["pubkey", "isSigner", "isWritable"]);
				if (typeof k.isSigner !== "boolean" || typeof k.isWritable !== "boolean")
					fail("Invalid account privileges.");
				return {
					pubkey: new PublicKey(address(k.pubkey)),
					isSigner: k.isSigner,
					isWritable: k.isWritable,
				};
			}),
			data: r.dataBase64 === "" ? Buffer.alloc(0) : Buffer.from(data),
		});
	});
}
export async function agentWalletPayer(value: unknown): Promise<Keypair> {
	if (
		!Array.isArray(value) ||
		value.length !== 64 ||
		value.some((v) => !Number.isInteger(v) || v < 0 || v > 255)
	)
		fail("Expected a private Solana payer keypair JSON array with 64 bytes.");
	return Keypair.fromSecretKey(Uint8Array.from(value));
}
export function agentWalletSolTransfer(
	vault: string,
	recipient: string,
	amount: string,
): TransactionInstruction {
	const lamports = sol(amount);
	if (lamports === 0n) fail("Transfer amount must be positive.");
	return SystemProgram.transfer({
		fromPubkey: new PublicKey(address(vault)),
		toPubkey: new PublicKey(address(recipient)),
		lamports,
	});
}
