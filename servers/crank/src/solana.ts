import { Buffer } from "node:buffer";
import {
	Connection,
	PublicKey,
	SYSVAR_CLOCK_PUBKEY,
	SystemProgram,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
	type AccountInfo,
	type Keypair,
	type SignatureStatus,
} from "@solana/web3.js";
import {
	createPasskeyWalletCloseExpiredPolicyInstruction,
	decodePasskeyWalletNativeAuthorityState,
	decodePasskeyWalletPermissionPolicy,
	decodePasskeyWalletSignerState,
	decodePasskeyWalletState,
	derivePasskeyWalletPermissionAddresses,
	getPasskeyWalletVaultSeeds,
	hashPasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";

export interface Candidate {
	walletAddress: string;
	signerAddress: string;
	policyAddress: string;
	validUntil: string;
}

/** Public data only. Persist this activity result before calling settleClosure. */
export interface PreparedClosure {
	programAddress: string;
	genesisHash: string;
	payerAddress: string;
	candidate: Candidate;
	signature: string;
	wireBase64: string;
	blockhash: string;
	lastValidBlockHeight: string;
	/** Finalized account context observed during preparation, never a processed tip. */
	observedSlot: string;
}

export type ClosureOutcome =
	| { state: "pending" }
	| {
			state: "closed" | "already-closed" | "expired" | "failed";
			signature: string;
			reason?: string;
	  };

export type CrankRpc = Pick<
	Connection,
	| "getGenesisHash"
	| "getProgramAccounts"
	| "getAccountInfoAndContext"
	| "getMultipleAccountsInfoAndContext"
	| "getLatestBlockhash"
	| "getSignatureStatuses"
	| "getBlockHeight"
	| "isBlockhashValid"
	| "sendRawTransaction"
>;

const magic = Buffer.from("VGGRT001");
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const equal = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));
const nonzero = (bytes: Uint8Array) => bytes.some(Boolean);

// Avoid a separate base58 dependency for the transaction's 64-byte signature.
function base58(bytes: Uint8Array): string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let value = 0n;
	for (const byte of bytes) value = value * 256n + BigInt(byte);
	let result = "";
	while (value > 0n) {
		result = alphabet[Number(value % 58n)] + result;
		value /= 58n;
	}
	for (const byte of bytes) {
		if (byte !== 0) break;
		result = "1" + result;
	}
	return result;
}

function chainTime(account: AccountInfo<Uint8Array> | null): bigint {
	if (!account || account.data.length !== 40) throw new Error("Clock sysvar is unavailable.");
	return view(account.data).getBigInt64(32, true);
}

function owned(account: AccountInfo<Uint8Array> | null | undefined, program: PublicKey) {
	return !!account && account.owner.equals(program) && !account.executable;
}

export function createSolanaCrank(options: {
	rpcUrl: string;
	programAddress: string;
	expectedGenesisHash: string;
	payer: Keypair;
	maxPoliciesPerRun: number;
	/** Allows isolated RPC tests. Production uses the full RPC at rpcUrl. */
	connection?: CrankRpc;
}) {
	if (!Number.isSafeInteger(options.maxPoliciesPerRun) || options.maxPoliciesPerRun < 1)
		throw new Error("maxPoliciesPerRun must be a positive safe integer.");
	if (!options.expectedGenesisHash) throw new Error("Expected genesis hash is required.");
	const program = new PublicKey(options.programAddress);
	const rpc =
		options.connection ??
		new Connection(options.rpcUrl, {
			commitment: "finalized",
			disableRetryOnRateLimit: true,
			fetch: Object.assign(
				(url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
					fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }),
				fetch,
			),
		});
	async function verifyGenesis() {
		if ((await rpc.getGenesisHash()) !== options.expectedGenesisHash)
			throw new Error("RPC genesis does not match the configured deployment.");
	}

	// These are cleanup selectors, not an authority decoder. The program checks all
	// counters and bindings again at execution. Marker 4 is a native authority.
	async function candidateFromAccount(
		policy: PublicKey,
		account: AccountInfo<Uint8Array>,
	): Promise<Candidate | null> {
		const data = account.data;
		if (
			!owned(account, program) ||
			data.length !== 1536 ||
			!equal(data.subarray(0, 8), magic) ||
			data[8] !== 1 ||
			(data[9] !== 1 && data[9] !== 2) ||
			data[11]! > 4 ||
			data[14]! > 1 ||
			data[15] !== 0 ||
			nonzero(data.subarray(120, 128)) ||
			nonzero(data.subarray(240, 256))
		)
			return null;
		const length = view(data).getUint16(12, true);
		if (length < 26 || length > 1280 || nonzero(data.subarray(256 + length))) return null;
		const wallet = new PublicKey(data.subarray(16, 48));
		const signer = new PublicKey(data.subarray(56, 88));
		if (!nonzero(wallet.toBytes()) || !nonzero(signer.toBytes())) return null;
		const derived = await derivePasskeyWalletPermissionAddresses({
			programAddress: program.toBytes(),
			walletAddress: wallet.toBytes(),
			signerAddress: signer.toBytes(),
		});
		if (!equal(policy.toBytes(), derived.policyAddress) || data[10] !== derived.policyBump)
			return null;
		const encoded = data.slice(256, 256 + length);
		try {
			const decoded = decodePasskeyWalletPermissionPolicy(encoded);
			const flags = decoded.maxTransactions === 0n ? 0 : 1;
			const validCounter = (offset: number, limit: bigint) => {
				const value = view(data).getBigUint64(offset, true);
				return limit === 0n ? value === 0n : value <= limit;
			};
			const nativeLimit =
				decoded.mode === "direct-transfers" && decoded.nativeSol.kind === "capped"
					? decoded.nativeSol.total
					: 0n;
			const tokenRules =
				decoded.mode === "direct-transfers" && decoded.tokens.kind === "exact"
					? decoded.tokens.rules
					: [];
			if (
				data[14] !== flags ||
				!validCounter(112, decoded.maxTransactions) ||
				!validCounter(128, nativeLimit) ||
				Array.from({ length: 8 }, (_, i) => i).some(
					(i) => !validCounter(136 + i * 8, tokenRules[i]?.totalRawAmount ?? 0n),
				) ||
				decoded.validFrom !== view(data).getBigInt64(88, true) ||
				decoded.validUntil !== view(data).getBigInt64(96, true) ||
				!equal(await hashPasskeyWalletPermissionPolicy(encoded), data.subarray(200, 232))
			)
				return null;
		} catch (error) {
			if (error instanceof TypeError || error instanceof RangeError) return null;
			throw error;
		}
		return {
			walletAddress: wallet.toBase58(),
			signerAddress: signer.toBase58(),
			policyAddress: policy.toBase58(),
			validUntil: view(data).getBigInt64(96, true).toString(),
		};
	}

	async function discoverExpiredPolicies(): Promise<Candidate[]> {
		await verifyGenesis();
		// No wallet filter or lookback: old policies across every wallet qualify.
		// Hosted gateways may forbid this global scan; use a full validator RPC.
		const scan = await rpc.getProgramAccounts(program, {
			commitment: "finalized",
			withContext: true,
			filters: [
				{ dataSize: 1536 },
				{ memcmp: { offset: 0, bytes: magic.toString("base64"), encoding: "base64" } },
			],
		});
		const clock = await rpc.getAccountInfoAndContext(SYSVAR_CLOCK_PUBKEY, {
			commitment: "finalized",
			minContextSlot: scan.context.slot,
		});
		if (clock.context.slot < scan.context.slot)
			throw new Error("Clock context predates policy scan.");
		const now = chainTime(clock.value);
		const candidates: Candidate[] = [];
		for (const { pubkey, account } of scan.value) {
			const candidate = await candidateFromAccount(pubkey, account);
			if (candidate && BigInt(candidate.validUntil) <= now) candidates.push(candidate);
		}
		candidates.sort((a, b) => {
			const expiry = BigInt(a.validUntil) - BigInt(b.validUntil);
			return expiry < 0n
				? -1
				: expiry > 0n
					? 1
					: a.policyAddress < b.policyAddress
						? -1
						: a.policyAddress > b.policyAddress
							? 1
							: 0;
		});
		return candidates.slice(0, options.maxPoliciesPerRun);
	}

	async function prepareClosure(candidate: Candidate): Promise<PreparedClosure | null> {
		await verifyGenesis();
		const policy = new PublicKey(candidate.policyAddress);
		const snapshot = await rpc.getAccountInfoAndContext(policy, "finalized");
		if (!snapshot.value) return null;
		const current = await candidateFromAccount(policy, snapshot.value);
		if (
			!current ||
			current.walletAddress !== candidate.walletAddress ||
			current.signerAddress !== candidate.signerAddress ||
			current.validUntil !== candidate.validUntil
		)
			return null;
		const wallet = new PublicKey(current.walletAddress);
		const signer = new PublicKey(current.signerAddress);
		const [vault, vaultBump] = await PublicKey.findProgramAddress(
			[...getPasskeyWalletVaultSeeds(wallet.toBytes())],
			program,
		);
		const records = await rpc.getMultipleAccountsInfoAndContext(
			[wallet, signer, vault, SYSVAR_CLOCK_PUBKEY],
			{ commitment: "finalized", minContextSlot: snapshot.context.slot },
		);
		if (records.context.slot < snapshot.context.slot) throw new Error("Binding context is stale.");
		const [parent, record, vaultAccount, clock] = records.value;
		if (chainTime(clock ?? null) < BigInt(current.validUntil)) return null;
		if (!owned(parent, program) || !owned(record, program)) return null;
		if (
			vaultAccount &&
			(!vaultAccount.owner.equals(SystemProgram.programId) ||
				vaultAccount.executable ||
				vaultAccount.data.length !== 0)
		)
			return null;
		const protectedAddresses = [wallet, signer, policy, vault, program];
		if (new Set(protectedAddresses.map((address) => address.toBase58())).size !== 5) return null;
		if (protectedAddresses.some((address) => address.equals(options.payer.publicKey))) return null;
		try {
			const walletState = decodePasskeyWalletState(parent!.data);
			// A busy wallet is retried on the next pass without paying for a failure.
			if (walletState.busy || walletState.vaultBump !== vaultBump) return null;
			const state = (
				record!.data[12] === 4
					? decodePasskeyWalletNativeAuthorityState
					: decodePasskeyWalletSignerState
			)(record!.data, {
				walletAddress: wallet.toBytes(),
				walletState,
			});
			if (
				!state.policyAddress ||
				!equal(state.policyAddress, policy.toBytes()) ||
				record!.data[12] !== snapshot.value.data[11] ||
				!equal(record!.data.subarray(24, 288), parent!.data.subarray(24, 288))
			)
				return null;
			if (
				"authorityAddress" in state &&
				protectedAddresses.some((address) => equal(address.toBytes(), state.authorityAddress))
			)
				return null;
		} catch (error) {
			if (error instanceof TypeError || error instanceof RangeError) return null;
			throw error;
		}
		const built = createPasskeyWalletCloseExpiredPolicyInstruction({
			programAddress: program.toBytes(),
			walletAddress: wallet.toBytes(),
			signerAddress: signer.toBytes(),
			policyAddress: policy.toBytes(),
			vaultAddress: vault.toBytes(),
		});
		const latest = await rpc.getLatestBlockhash("finalized");
		const instruction = new TransactionInstruction({
			programId: program,
			keys: built.accounts.map((account) => ({
				pubkey: new PublicKey(account.address),
				isSigner: account.isSigner,
				isWritable: account.isWritable,
			})),
			data: built.data,
		});
		const message = new TransactionMessage({
			payerKey: options.payer.publicKey,
			recentBlockhash: latest.blockhash,
			instructions: [instruction],
		}).compileToV1Message({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
			priorityFeeLamports: 0n,
		});
		const transaction = new VersionedTransaction(message);
		await transaction.sign([options.payer]);
		return {
			programAddress: program.toBase58(),
			genesisHash: options.expectedGenesisHash,
			payerAddress: options.payer.publicKey.toBase58(),
			candidate: { ...current },
			signature: base58(transaction.signatures[0]!),
			wireBase64: Buffer.from(transaction.serialize()).toString("base64"),
			blockhash: latest.blockhash,
			lastValidBlockHeight: latest.lastValidBlockHeight.toString(),
			observedSlot: records.context.slot.toString(),
		};
	}

	async function settleClosure(prepared: PreparedClosure): Promise<ClosureOutcome> {
		if (
			prepared.programAddress !== program.toBase58() ||
			prepared.genesisHash !== options.expectedGenesisHash ||
			prepared.payerAddress !== options.payer.publicKey.toBase58()
		)
			throw new Error("Persisted transaction belongs to a different deployment or payer.");
		await verifyGenesis();
		const wire = Buffer.from(prepared.wireBase64, "base64");
		const transaction = VersionedTransaction.deserialize(wire);
		if (
			base58(transaction.signatures[0]!) !== prepared.signature ||
			transaction.message.recentBlockhash !== prepared.blockhash
		)
			throw new Error("Persisted transaction does not match its signature or blockhash.");
		const signature = prepared.signature;
		const policy = new PublicKey(prepared.candidate.policyAddress);
		const wallet = new PublicKey(prepared.candidate.walletAddress);
		const signer = new PublicKey(prepared.candidate.signerAddress);
		const [vault] = await PublicKey.findProgramAddress(
			[...getPasskeyWalletVaultSeeds(wallet.toBytes())],
			program,
		);
		const expectedAccounts = [wallet, signer, policy, vault];
		const decoded = TransactionMessage.decompile(transaction.message);
		const instruction = decoded.instructions[0];
		if (
			transaction.message.version !== 1 ||
			transaction.signatures.length !== 1 ||
			!decoded.payerKey.equals(options.payer.publicKey) ||
			decoded.instructions.length !== 1 ||
			!instruction ||
			!instruction.programId.equals(program) ||
			!equal(instruction.data, Uint8Array.of(22)) ||
			instruction.keys.length !== 4 ||
			instruction.keys.some(
				(key, i) =>
					!key.pubkey.equals(expectedAccounts[i]!) || key.isSigner || key.isWritable !== (i !== 1),
			)
		)
			throw new Error("Persisted transaction does not match the cleanup instruction.");
		function finalOutcome(status: SignatureStatus | null): ClosureOutcome | null {
			if (!status) return null;
			if (status.confirmationStatus !== "finalized") return { state: "pending" };
			return status.err
				? { state: "failed", signature, reason: JSON.stringify(status.err) }
				: { state: "closed", signature };
		}
		async function readStatus() {
			return rpc.getSignatureStatuses([signature], { searchTransactionHistory: true });
		}
		async function missing() {
			// Signature-status response context is the RPC's processed tip even when
			// the status itself is finalized. It cannot gate a finalized account read.
			const minContextSlot = BigInt(prepared.observedSlot);
			const account = await rpc.getAccountInfoAndContext(policy, {
				commitment: "finalized",
				minContextSlot,
			});
			if (account.context.slot < minContextSlot) throw new Error("Policy context is stale.");
			return account.value === null;
		}
		const initial = await readStatus();
		const outcome = finalOutcome(initial.value[0] ?? null);
		if (outcome) return outcome;
		if (await missing()) return { state: "already-closed", signature };
		const height = await rpc.getBlockHeight("finalized");
		if (height > BigInt(prepared.lastValidBlockHeight)) {
			// The history read must follow the finalized expiry observation. A landed
			// processed/confirmed transaction still waits for finality after expiry.
			const repeated = await readStatus();
			const final = finalOutcome(repeated.value[0] ?? null);
			if (final) return final;
			if (await missing()) return { state: "already-closed", signature };
			return { state: "expired", signature };
		}
		const valid = await rpc.isBlockhashValid(transaction.message.recentBlockhash, {
			commitment: "finalized",
		});
		if (!valid.value) return { state: "pending" };
		// Never rebuild here. A lost response throws so the next activity attempt
		// reconciles this exact signature and may resend these identical bytes.
		const sent = await rpc.sendRawTransaction(wire, {
			skipPreflight: false,
			preflightCommitment: "finalized",
			maxRetries: 0n,
		});
		if (sent !== signature) throw new Error("RPC returned a different transaction signature.");
		return { state: "pending" };
	}

	return { discoverExpiredPolicies, prepareClosure, settleClosure };
}
