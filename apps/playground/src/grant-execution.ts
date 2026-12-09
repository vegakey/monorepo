import {
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import {
	PasskeyWalletAlgorithm,
	createPasskeyWalletNativeExecuteInstruction,
	createPasskeyWalletNativeBatchExecuteInstruction,
	type PasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";
import type {
	PasskeyWalletNativeAuthoritySigner,
	PasskeyWalletTransactionIntent,
} from "@vegakey/sdk/passkey-wallet/client";
import type { VegakeyEmailUser } from "@vegakey/widget";
import {
	createAccountProgramGrantDependencies,
	accountGrantExecutionBindings,
	type AccountProgramGrantDependencies,
	type AccountProgramGrantResult,
} from "./account-program-grant";
import { withGrantExecutionContext, type GrantExecutionContext } from "./grant-execution-context";
import { base64 } from "./account-program-grant-credential";
import {
	notifyAccountProgramGrantChanged,
	subscribeAccountProgramGrantChanged,
} from "./account-program-grant-notifications";
import type { PlaygroundGrantOptions } from "./grant-examples";
import {
	listSavedGrantBurners,
	type GrantBurnerKeypair,
	type GrantBurnerListInput,
} from "./grant-burner-catalog";
export type { GrantBurnerKeypair } from "./grant-burner-catalog";
import {
	listSavedGrantExecutionAccounts,
	type GrantExecutionAccount,
	type GrantExecutionAccountListInput,
} from "./grant-execution-catalog";
export type {
	GrantExecutionAccount,
	GrantExecutionAccountListInput,
} from "./grant-execution-catalog";
import {
	derivePlaygroundGrantAuthority,
	wrapPlaygroundNativeInstruction,
} from "../../../programs/playground-grant-caller/client";

export interface GrantExecutionInput {
	options: PlaygroundGrantOptions;
	expectedIdentity?: VegakeyEmailUser;
	signerAddress?: string;
	signal: AbortSignal;
}
export interface GrantExecutionSnapshot {
	signerAddress: string;
	walletAddress: string;
	vaultAddress: string;
	authority: { kind: "browser" | "wallet" | "program"; address?: string; algorithm?: string };
	status: string;
	policy: PasskeyWalletPermissionPolicy;
	sequence: bigint;
	walletNonce: bigint;
	remainingNative: bigint;
	remainingTransactions: bigint | null;
	chainTime: bigint;
	controlEpoch: bigint;
	observedSlot: bigint;
	balanceLamports: bigint;
	executable: boolean;
	pendingSignature?: string;
	/** A retained receipt reconciled by an explicit read. No new transaction was signed. */
	receipt?: GrantExecutionOutcome;
}
export interface GrantExecutionOutcome {
	status: "client-blocked" | "simulation-rejected" | "submitted" | "finalized" | "unknown";
	message: string;
	signature?: string;
	logs: readonly string[];
	before?: GrantExecutionSnapshot;
	after?: GrantExecutionSnapshot;
	cpiPrograms: readonly string[];
}
export interface GrantExecutionSubmitInput extends GrantExecutionInput {
	mode: "single" | "batch";
	recipient: string;
	amountSol: string;
	scenario: "valid" | "over-budget" | "wrong-recipient" | "stale" | "wrong-signer";
}
export interface GrantExecutionDependencies extends AccountProgramGrantDependencies {
	/** External wallets add their enrolled signature without submitting or changing the message. */
	authoritySigner?: Keypair | PasskeyWalletNativeAuthoritySigner;
}
let demoWallet: Keypair | undefined;
let demoPayer: Keypair | undefined;
let programSetup: { address: string; caller: string; wallet: string; genesis: string } | undefined;
let externalWallet: PasskeyWalletNativeAuthoritySigner | undefined;
export function setGrantExecutionWalletSigner(
	signer: PasskeyWalletNativeAuthoritySigner | undefined,
): void {
	externalWallet = signer;
}
export function getLocalGrantExecutionWallet(): { address: string } | null {
	return demoWallet ? { address: demoWallet.publicKey.toBase58() } : null;
}
/** This key exists only in this page's memory. It is never exported or persisted. */
export async function prepareLocalGrantExecutionWallet(
	network: string,
): Promise<{ address: string }> {
	if (network !== "localnet") throw new Error("The demo wallet is available on Localnet only.");
	await prepareLocalPayer(network, new AbortController().signal);
	demoWallet ??= await Keypair.generate();
	return { address: demoWallet.publicKey.toBase58() };
}
export const subscribeGrantExecution = subscribeAccountProgramGrantChanged;
export function announceGrantCreated(
	_result: AccountProgramGrantResult,
	_identity?: { id: string },
): void {
	notifyAccountProgramGrantChanged();
}
const equal = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((v, i) => v === b[i]);
const U64_MAX = (1n << 64n) - 1n;
const message = (error: unknown) =>
	error instanceof Error ? error.message : "The operation did not return an outcome.";
function cpi(logs: readonly string[]): string[] {
	return [
		...new Set(
			logs.flatMap((line) => {
				const m = /^Program (\w+) invoke \[(\d+)\]$/.exec(line);
				return m && Number(m[2]) >= 2 ? [m[1]!] : [];
			}),
		),
	];
}
function outcome(
	status: GrantExecutionOutcome["status"],
	text: string,
	fields: Partial<GrantExecutionOutcome> = {},
): GrantExecutionOutcome {
	const logs = fields.logs ?? [];
	return { status, message: text, logs, cpiPrograms: cpi(logs), ...fields };
}
function amount(value: string): bigint {
	if (!/^(0|[1-9]\d*)(\.\d{1,9})?$/.test(value))
		throw new Error("Enter a positive SOL amount with at most nine decimal places.");
	const [whole, fraction = ""] = value.split(".");
	const n = BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"));
	if (n <= 0n || n > U64_MAX) throw new Error("The SOL amount is outside the supported range.");
	return n;
}
function recipient(value: string): PublicKey {
	const key = new PublicKey(value);
	if (key.toBase58() !== value) throw new Error("Enter a canonical recipient address.");
	return key;
}
function base58(bytes: Uint8Array): string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let n = 0n;
	for (const byte of bytes) n = n * 256n + BigInt(byte);
	let out = "";
	while (n) {
		out = alphabet[Number(n % 58n)] + out;
		n /= 58n;
	}
	for (const byte of bytes) {
		if (byte) break;
		out = "1" + out;
	}
	return out;
}
async function snapshot(context: GrantExecutionContext): Promise<GrantExecutionSnapshot | null> {
	const value = await context.snapshot();
	if (!value) return null;
	const balance = await context.rpc("getBalance", [
		context.bound.address,
		{ commitment: "finalized", minContextSlot: Number(value.observedSlot) },
	]);
	await context.check();
	if (
		!Number.isSafeInteger(balance?.value) ||
		balance.value < 0 ||
		!Number.isSafeInteger(balance?.context?.slot) ||
		BigInt(balance.context.slot) < value.observedSlot
	)
		throw new Error("RPC returned an invalid vault balance.");
	const native = context.saved.options.authority;
	const permission = value.permission;
	const status =
		value.signer.status !== "active"
			? value.signer.status
			: permission.status !== "active"
				? permission.status
				: value.controlEpoch !== permission.enrollmentEpoch
					? "revoked"
					: value.chainTime >= permission.policy.validUntil
						? "expired"
						: value.chainTime < permission.policy.validFrom
							? "pending"
							: permission.remainingTransactions === 0n ||
								  permission.sequence === U64_MAX ||
								  value.walletNonce === U64_MAX ||
								  !value.executable
								? "exhausted"
								: "active";
	return {
		signerAddress: context.signerAddress,
		walletAddress: context.bound.walletAddress,
		vaultAddress: context.bound.address,
		authority: native
			? {
					kind: programSetup?.address === native.address ? "program" : "wallet",
					address: native.address,
				}
			: { kind: "browser", algorithm: context.saved.options.signing },
		status,
		policy: value.permission.policy,
		sequence: value.permission.sequence,
		walletNonce: value.walletNonce,
		remainingNative: value.permission.remainingNative,
		remainingTransactions: value.permission.remainingTransactions,
		chainTime: value.chainTime,
		controlEpoch: value.controlEpoch,
		observedSlot: value.observedSlot,
		balanceLamports: BigInt(balance.value),
		executable: value.executable,
		...(context.pending && !context.recoveredIntent
			? { pendingSignature: context.pending.signature }
			: {}),
	};
}
async function transactionLogs(
	context: GrantExecutionContext,
	signature: string,
): Promise<readonly string[]> {
	const tx = await context.rpc("getTransaction", [
		signature,
		{ commitment: "finalized", maxSupportedTransactionVersion: 1 },
	]);
	await context.check();
	return Array.isArray(tx?.meta?.logMessages)
		? tx.meta.logMessages.filter((v: unknown): v is string => typeof v === "string")
		: [];
}
async function finish(
	context: GrantExecutionContext,
	signature: string,
	before: GrantExecutionSnapshot | undefined,
	includeSelected = true,
	clearReceipt = true,
): Promise<GrantExecutionOutcome> {
	const intent = context.pending;
	const state = intent
		? await context.client.reconcileTransaction({
				signature: intent.signature,
				lastValidBlockHeight: intent.lastValidBlockHeight,
				requiredCommitment: "finalized",
				signal: context.signal,
			})
		: "confirmed";
	await context.check();
	if (state === "pending")
		return outcome(
			"unknown",
			"The signed transaction is retained until its final outcome is established.",
			{ signature, ...(before ? { before } : {}) },
		);
	// Read evidence before clearing the durable receipt. A read failure must never turn a retry into another transfer.
	const [afterRead, logsRead] = await Promise.allSettled([
		includeSelected ? snapshot(context) : Promise.resolve(null),
		transactionLogs(context, signature),
	]);
	let retained = afterRead.status === "rejected" || logsRead.status === "rejected";
	if (!retained && intent && clearReceipt) {
		try {
			await context.clearIntent(intent.signature);
		} catch {
			retained = true;
		}
	}
	// Clear performs its own fresh identity check. If that check fails after a durable
	// write, still return the already established public transaction receipt.
	let presentationSafe = true;
	try {
		await context.check();
	} catch {
		presentationSafe = false;
	}
	let after = afterRead.status === "fulfilled" ? afterRead.value : null;
	if (after && !retained) {
		const { pendingSignature: _pending, ...cleared } = after;
		after = cleared;
	}
	const logs = logsRead.status === "fulfilled" ? logsRead.value : [];
	if (clearReceipt) notifyAccountProgramGrantChanged();
	return outcome(
		"finalized",
		state === "failed"
			? "The submitted transaction failed onchain."
			: retained
				? "The transaction reached finality. Its receipt is retained because refreshing the evidence did not complete."
				: "The transaction reached finality.",
		{
			signature,
			logs: presentationSafe ? logs : [],
			...(presentationSafe && before ? { before } : {}),
			...(presentationSafe && after ? { after } : {}),
		},
	);
}
async function recoverError(
	error: unknown,
	context: GrantExecutionContext | undefined,
	before: GrantExecutionSnapshot | undefined,
): Promise<GrantExecutionOutcome> {
	const retained = context?.pending;
	if (retained) {
		try {
			return await finish(context!, retained.signature, before);
		} catch {
			return outcome("unknown", message(error), {
				signature: retained.signature,
				...(before ? { before } : {}),
			});
		}
	}
	const record = error as { logs?: unknown; signature?: unknown; pending?: boolean };
	const logs = Array.isArray(record?.logs)
		? record.logs.filter((v): v is string => typeof v === "string")
		: message(error).startsWith("Wallet simulation failed:")
			? message(error)
					.split("\n")
					.flatMap((v, i) =>
						i === 0 ? (v.includes("Program ") ? [v.slice(v.indexOf("Program "))] : []) : [v],
					)
			: [];
	return outcome(
		record?.pending
			? "unknown"
			: logs.length || message(error).startsWith("Wallet simulation failed:")
				? "simulation-rejected"
				: "client-blocked",
		message(error),
		{
			logs,
			...(typeof record?.signature === "string" ? { signature: record.signature } : {}),
			...(before ? { before } : {}),
		},
	);
}
async function nativeInstruction(
	context: GrantExecutionContext,
	calls: readonly TransactionInstruction[],
	before: GrantExecutionSnapshot,
	scenario: GrantExecutionSubmitInput["scenario"],
) {
	const grant = await context.snapshot();
	if (!grant || !("authorityAddress" in grant.signer))
		throw new Error("A native grant is required.");
	const actions = calls.map((call) => ({
		targetProgram: call.programId.toBytes(),
		accounts: call.keys.map((key) => ({
			address: key.pubkey.toBytes(),
			isWritable: key.isWritable,
			isSigner: key.isSigner,
		})),
		data: Uint8Array.from(call.data),
	}));
	const fields = {
		programAddress: new PublicKey(context.bound.programAddress).toBytes(),
		walletAddress: new PublicKey(context.bound.walletAddress).toBytes(),
		signerAddress: new PublicKey(context.signerAddress).toBytes(),
		authorityAddress: grant.signer.authorityAddress,
		policyAddress: new PublicKey(grant.policyAddress).toBytes(),
		controlAddress: new PublicKey(grant.controlAddress).toBytes(),
		vaultAddress: new PublicKey(context.bound.address).toBytes(),
		sequence:
			scenario === "stale" ? (before.sequence === 0n ? 1n : before.sequence - 1n) : before.sequence,
		expiry: before.chainTime + 300n,
	};
	const value =
		actions.length === 1
			? createPasskeyWalletNativeExecuteInstruction({ ...fields, action: actions[0]! })
			: await createPasskeyWalletNativeBatchExecuteInstruction({
					...fields,
					action: { instructions: actions },
				});
	return new TransactionInstruction({
		programId: new PublicKey(value.programAddress),
		keys: value.accounts.map((key) => ({
			pubkey: new PublicKey(key.address),
			isSigner: key.isSigner,
			isWritable: key.isWritable,
		})),
		data: Uint8Array.from(value.data),
	});
}
async function rawNative(
	context: GrantExecutionContext,
	calls: readonly TransactionInstruction[],
	before: GrantExecutionSnapshot,
	input: GrantExecutionSubmitInput,
	signer: Keypair | PasskeyWalletNativeAuthoritySigner | undefined,
): Promise<GrantExecutionOutcome> {
	if (context.bound.network !== "localnet")
		throw new Error("Program caller and raw failure simulations are available on Localnet only.");
	let instruction = await nativeInstruction(context, calls, before, input.scenario);
	const program = programSetup?.address === context.saved.options.authority?.address;
	if (program) {
		if (
			programSetup!.wallet !== context.bound.walletAddress ||
			programSetup!.genesis !== context.bound.genesisHash
		)
			throw new Error("Prepare the program for this wallet again.");
		instruction = new TransactionInstruction(
			await wrapPlaygroundNativeInstruction(instruction, new PublicKey(programSetup!.caller)),
		);
	}
	if (!demoPayer)
		throw new Error("Prepare the Localnet program test payer before running signed simulations.");
	const latest = await context.rpc("getLatestBlockhash", [
		{ commitment: "confirmed", minContextSlot: Number(before.observedSlot) },
	]);
	if (
		typeof latest?.value?.blockhash !== "string" ||
		!Number.isSafeInteger(latest.value.lastValidBlockHeight)
	)
		throw new Error("RPC returned an invalid blockhash.");
	if (input.scenario === "wrong-signer") {
		if (program) {
			const wrong = await Keypair.generate();
			instruction.keys[2] = { ...instruction.keys[2]!, pubkey: wrong.publicKey };
		} else {
			const wrong = await Keypair.generate();
			instruction.keys[1] = { ...instruction.keys[1]!, pubkey: wrong.publicKey };
			signer = wrong;
		}
	}
	let transaction = new VersionedTransaction(
		new TransactionMessage({
			payerKey: demoPayer.publicKey,
			recentBlockhash: latest.value.blockhash,
			instructions: [instruction],
		}).compileToV1Message({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
			priorityFeeLamports: 0n,
		}),
	);
	await transaction.sign([demoPayer, ...(!program && signer instanceof Keypair ? [signer] : [])]);
	if (!program && signer && !(signer instanceof Keypair)) {
		const original = transaction.message.serialize();
		const retained = transaction.signatures.map((v) => v.slice());
		const signed = await signer.signTransaction(transaction.serialize(), context.signal);
		transaction = VersionedTransaction.deserialize(signed);
		if (
			transaction.version !== 1 ||
			!equal(original, transaction.message.serialize()) ||
			retained.some((v, i) => v.some(Boolean) && !equal(v, transaction.signatures[i]!))
		)
			throw new Error("The wallet must retain the exact transaction and existing signatures.");
	}
	const bytes = transaction.serialize();
	if (bytes.length > 4096) throw new Error("The transaction exceeds 4096 bytes.");
	const verified = await Promise.all(
		transaction.signatures.map((v, i) =>
			transaction.message.staticAccountKeys[i]!.verifySignature(v, transaction.message.serialize()),
		),
	);
	if (verified.some((v) => !v))
		throw new Error("Transaction contains an invalid authority or payer signature.");
	await context.check();
	const simulation = await context.rpc("simulateTransaction", [
		base64(bytes),
		{
			encoding: "base64",
			sigVerify: true,
			commitment: "confirmed",
			minContextSlot: Number(before.observedSlot),
		},
	]);
	const logs: Array<string> = Array.isArray(simulation?.value?.logs)
		? simulation.value.logs.filter((v: unknown): v is string => typeof v === "string")
		: [];
	if (simulation?.value?.err)
		return outcome(
			"simulation-rejected",
			`Program rejected the signed simulation: ${JSON.stringify(simulation.value.err)}`,
			{ before, logs, ...(await snapshot(context).then((after) => (after ? { after } : {}))) },
		);
	if (input.scenario !== "valid")
		return outcome(
			"client-blocked",
			"The failure scenario was accepted in simulation. Nothing was submitted.",
			{ before, logs },
		);
	const signature = base58(transaction.signatures[0]!);
	const intent: PasskeyWalletTransactionIntent = {
		kind: "execute",
		signature,
		lastValidBlockHeight: BigInt(latest.value.lastValidBlockHeight),
		requiredCommitment: "finalized",
		transaction: bytes,
	};
	await context.journal(intent);
	const current = await snapshot(context);
	if (
		!current ||
		!current.executable ||
		current.sequence !== before.sequence ||
		current.controlEpoch !== before.controlEpoch ||
		current.walletNonce === U64_MAX
	)
		throw new Error(
			"The grant changed before broadcast. Retain the signed transaction for recovery.",
		);
	await context.check();
	const sent = await context.rpc("sendTransaction", [
		base64(bytes),
		{ encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 0 },
	]);
	if (sent !== signature) throw new Error("RPC returned a different transaction signature.");
	// A newly broadcast caller transaction needs time to reach a finalized bank.
	for (let attempt = 0; attempt < 40; attempt++) {
		const status = await context.client.reconcileTransaction({
			signature,
			lastValidBlockHeight: intent.lastValidBlockHeight,
			requiredCommitment: "finalized",
			signal: context.signal,
		});
		await context.check();
		if (status !== "pending") break;
		await new Promise<void>((resolve) => setTimeout(resolve, 250));
	}
	return finish(context, signature, before);
}
export function createGrantExecutionService(deps: GrantExecutionDependencies) {
	return {
		listGrants(input: GrantExecutionAccountListInput) {
			return listSavedGrantExecutionAccounts(deps, input);
		},
		listBurners(input: GrantBurnerListInput) {
			return listSavedGrantBurners(deps, input);
		},
		refresh(input: GrantExecutionInput) {
			return withGrantExecutionContext(deps, input, "read", async (context) => {
				if (!context.recoveredIntent) return snapshot(context);
				const recovered = context.recoveredIntent;
				const receipt = await finish(
					context,
					recovered.intent.signature,
					undefined,
					recovered.signerAddress === context.signerAddress,
					false,
				);
				const current = receipt.after ?? (await snapshot(context));
				return current ? { ...current, receipt } : null;
			});
		},
		async submit(input: GrantExecutionSubmitInput): Promise<GrantExecutionOutcome> {
			input = Object.freeze({ ...input, options: structuredClone(input.options) });
			let before: GrantExecutionSnapshot | undefined;
			let receipt: GrantExecutionOutcome | undefined;
			try {
				const result = await withGrantExecutionContext(deps, input, "execute", async (context) => {
					try {
						const recovered = context.recoveredIntent;
						if (recovered)
							return (receipt = await finish(
								context,
								recovered.intent.signature,
								undefined,
								recovered.signerAddress === context.signerAddress,
							));
						before = (await snapshot(context)) ?? undefined;
						if (!before) throw new Error("The selected grant is missing.");
						if (!before.executable || before.walletNonce === U64_MAX)
							throw new Error("The selected grant is revoked, expired or exhausted.");
						if (
							input.scenario !== "valid" &&
							context.saved.options.signing === PasskeyWalletAlgorithm.Winternitz &&
							!context.saved.options.authority
						)
							throw new Error(
								"Negative scenarios are blocked before consuming a Winternitz one-time key.",
							);
						let total = amount(input.amountSol);
						let target = recipient(input.recipient);
						if (input.scenario === "over-budget") {
							if (
								before.policy.mode !== "direct-transfers" ||
								before.policy.nativeSol.kind !== "capped"
							)
								throw new Error("This policy has no native SOL cap to exceed.");
							total = before.remainingNative + 1n;
						}
						if (input.scenario === "wrong-recipient") {
							if (
								before.policy.mode !== "direct-transfers" ||
								before.policy.recipients.kind !== "owners"
							)
								throw new Error("This policy has no fixed recipient restriction.");
							const allowed = before.policy.recipients.addresses.map((v) =>
								new PublicKey(v).toBase58(),
							);
							if (allowed.includes(target.toBase58()))
								target = (await Keypair.generate()).publicKey;
						}
						if (input.mode === "batch" && total > U64_MAX / 2n)
							throw new Error("The batch amount exceeds the supported range.");
						const parts = input.mode === "batch" ? [total, total] : [total];
						if (before.policy.mode === "direct-transfers") {
							if (
								before.policy.nativeSol.kind === "capped" &&
								parts.reduce((sum, value) => sum + value, 0n) > before.remainingNative &&
								!context.saved.options.authority
							)
								throw new Error("The transfer exceeds the remaining SOL budget.");
							if (
								before.policy.recipients.kind === "owners" &&
								!before.policy.recipients.addresses.some((value) =>
									equal(value, target.toBytes()),
								) &&
								!context.saved.options.authority
							)
								throw new Error("The recipient is outside the approved policy.");
						}
						const calls = parts.map((lamports) =>
							SystemProgram.transfer({
								fromPubkey: new PublicKey(context.bound.address),
								toPubkey: target,
								lamports,
							}),
						);
						if (context.saved.options.authority) {
							const wanted = context.saved.options.authority.address;
							const signer =
								deps.authoritySigner ??
								(demoWallet?.publicKey.toBase58() === wanted
									? demoWallet
									: externalWallet?.address === wanted
										? externalWallet
										: undefined);
							const isProgram = programSetup?.address === wanted;
							if (input.scenario !== "valid" || isProgram) {
								if (!isProgram && !signer)
									throw new Error(
										"Connect the enrolled wallet or prepare its Localnet demo key in this page.",
									);
								return (receipt = await rawNative(context, calls, before, input, signer));
							}
							if (!signer)
								throw new Error(
									"Connect the enrolled wallet or prepare its Localnet demo key in this page.",
								);
							const signature = await context.client.execute({
								authorization: {
									kind: "grant",
									proof: {
										kind: "native",
										signerAddress: context.signerAddress,
										authoritySigner: signer,
									},
								},
								instructions: calls,
								authority: context.bound.address,
								signal: input.signal,
							});
							return (receipt = await finish(context, signature, before));
						}
						if (input.scenario === "stale" || input.scenario === "wrong-signer")
							throw new Error(
								"This negative scenario is available for native wallet and program authorities.",
							);
						// Evaluate failures before prompting any credential. The SDK repeats its authoritative checks.
						if (input.scenario !== "valid") {
							const assessment = await context.client.preflight({
								signer: context.configuration(),
								instructions: calls,
								authority: context.bound.address,
								signal: input.signal,
							});
							if (!assessment.allowed)
								return outcome(
									"client-blocked",
									assessment.message ?? "The policy rejected this transfer.",
									{ before },
								);
							return outcome(
								"client-blocked",
								"The requested failure is permitted by this policy. Nothing was signed.",
								{ before },
							);
						}
						const signature = await context.client.execute({
							authorization: {
								kind: "grant",
								proof: { kind: "signature", signer: context.configuration() },
							},
							instructions: calls,
							authority: context.bound.address,
							signal: input.signal,
						});
						return (receipt = await finish(context, signature, before));
					} catch (error) {
						return (receipt = await recoverError(error, context, before));
					}
				});
				return result ?? outcome("client-blocked", "No completed grant matches these settings.");
			} catch (error) {
				if (receipt?.signature)
					return outcome(
						receipt.status,
						"The transaction outcome is known, but the account changed while returning its receipt. Refresh before continuing.",
						{ signature: receipt.signature },
					);
				return recoverError(error, undefined, before);
			}
		},
		async revoke(input: GrantExecutionInput): Promise<GrantExecutionOutcome> {
			input = Object.freeze({ ...input, options: structuredClone(input.options) });
			let before: GrantExecutionSnapshot | undefined;
			let receipt: GrantExecutionOutcome | undefined;
			try {
				return (
					(await withGrantExecutionContext(deps, input, "revoke", async (context) => {
						try {
							if (context.recoveredIntent)
								return (receipt = await finish(
									context,
									context.recoveredIntent.intent.signature,
									undefined,
									context.recoveredIntent.signerAddress === context.signerAddress,
								));
							before = (await snapshot(context)) ?? undefined;
							const signature = await context.client.revokeSigner({
								signerAddress: context.signerAddress,
								signal: input.signal,
							});
							if (!signature)
								return outcome("finalized", "The grant is already revoked.", {
									...(before ? { before, after: before } : {}),
								});
							return (receipt = await finish(context, signature, before));
						} catch (error) {
							return (receipt = await recoverError(error, context, before));
						}
					})) ?? outcome("client-blocked", "No completed grant matches these settings.")
				);
			} catch (error) {
				if (receipt?.signature)
					return outcome(
						receipt.status,
						"The transaction outcome is known, but the account changed while returning its receipt. Refresh before continuing.",
						{ signature: receipt.signature },
					);
				return recoverError(error, undefined, before);
			}
		},
	};
}
let defaultService: ReturnType<typeof createGrantExecutionService> | undefined;
async function service() {
	return (defaultService ??= createGrantExecutionService(
		await createAccountProgramGrantDependencies(),
	));
}
export async function refreshGrantExecution(input: GrantExecutionInput) {
	return (await service()).refresh(input);
}
export async function listGrantBurnerKeypairs(
	input: GrantBurnerListInput,
): Promise<readonly GrantBurnerKeypair[]> {
	return (await service()).listBurners(input);
}
export async function listGrantExecutionAccounts(
	input: GrantExecutionAccountListInput,
): Promise<readonly GrantExecutionAccount[]> {
	return (await service()).listGrants(input);
}
export async function submitGrantExecution(input: GrantExecutionSubmitInput) {
	return (await service()).submit(input);
}
export async function revokeGrantExecution(input: GrantExecutionInput) {
	return (await service()).revoke(input);
}
/** An explicit setup action funds only this page's memory-only Localnet fee payer. */
async function prepareLocalPayer(network: string, signal: AbortSignal) {
	if (network !== "localnet") throw new Error("The demo payer is available on Localnet only.");
	const deps = await createAccountProgramGrantDependencies();
	if (deps.network !== network) throw new Error("The playground network changed.");
	const identity = await deps.getSession(signal);
	if (!identity) throw new Error("Sign in before preparing a demo authority.");
	const bound = accountGrantExecutionBindings.binding(
		await deps.getWallet({ expectedIdentity: identity, signal }),
		network,
		deps.origin,
	);
	if (bound.accountId !== identity.id) throw new Error("Your account changed.");
	const pinned = accountGrantExecutionBindings.bindingKey(bound);
	const check = async () => {
		signal.throwIfAborted();
		if ((await deps.getSession(signal))?.id !== identity.id)
			throw new Error("Your account changed.");
		const wallet = accountGrantExecutionBindings.binding(
			await deps.getWallet({ expectedIdentity: identity, signal }),
			network,
			deps.origin,
		);
		if (accountGrantExecutionBindings.bindingKey(wallet) !== pinned)
			throw new Error("Your wallet changed.");
		signal.throwIfAborted();
	};
	const response = await deps.fetch("/__vegakey/localnet/config", { signal, cache: "no-store" });
	if (!response.ok) throw new Error("Localnet configuration is unavailable.");
	const local = await response.json();
	if (
		local.rpcPath !== "/__vegakey/localnet/rpc" ||
		local.genesisHash !== bound.genesisHash ||
		local.programAddress !== bound.programAddress
	)
		throw new Error("Localnet deployment changed.");
	const rpcUrl = new URL(local.rpcPath, deps.origin).href;
	const genesisResponse = await deps.fetch(rpcUrl, {
		signal,
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash", params: [] }),
	});
	if (!genesisResponse.ok || (await genesisResponse.json()).result !== bound.genesisHash)
		throw new Error("The Localnet RPC genesis does not match this wallet.");
	await check();
	const connection = deps.connection(rpcUrl, signal);
	demoPayer ??= await Keypair.generate();
	if ((await connection.getBalance(demoPayer.publicKey)) < 10_000_000) {
		await check();
		const signature = await connection.requestAirdrop(demoPayer.publicKey, 100_000_000);
		let confirmed = false;
		// Confirmation is causal: each read observes the exact faucet signature.
		for (let attempt = 0; attempt < 40; attempt++) {
			await check();
			const status = (await connection.getSignatureStatuses([signature])).value[0];
			if (status?.err) throw new Error("The Localnet test payer funding failed.");
			if (status?.confirmationStatus === "finalized") {
				confirmed = true;
				break;
			}
			await new Promise<void>((resolve) => setTimeout(resolve, 250));
		}
		if (!confirmed)
			throw new Error(
				"The Localnet test payer funding is still confirming. Prepare again before submitting.",
			);
	}
	await check();
	return { deps, bound, check };
}
/** The caller is permissionless. The explicit setup button also funds a test fee payer. */
export async function prepareLocalGrantExecutionProgram(
	network: string,
	signal: AbortSignal = new AbortController().signal,
): Promise<{ address: string }> {
	const { deps, bound, check } = await prepareLocalPayer(network, signal);
	const response = await deps.fetch("/__vegakey/localnet/grant-caller/config", {
		signal,
		cache: "no-store",
	});
	if (!response.ok) throw new Error("The Localnet caller deployment is not available.");
	const config = await response.json();
	if (
		config.walletProgramAddress !== bound.programAddress ||
		config.genesisHash !== bound.genesisHash ||
		config.permissionless !== true ||
		!/^[a-f0-9]{64}$/.test(config.sha256)
	)
		throw new Error("The program caller deployment does not match this wallet.");
	const caller = new PublicKey(config.programAddress);
	const address = (
		await derivePlaygroundGrantAuthority(new PublicKey(bound.walletAddress), caller)
	).toBase58();
	await check();
	programSetup = {
		address,
		caller: caller.toBase58(),
		wallet: bound.walletAddress,
		genesis: bound.genesisHash,
	};
	return { address };
}
