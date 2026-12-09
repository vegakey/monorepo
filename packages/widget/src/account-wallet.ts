import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import type { VegakeyEmailUser } from "./accounts-email";
import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";
import { sameVegakeyAccount, readAccountIdentitySession } from "./account-identity";
import { performAccountWalletAssertion } from "./account-wallet-assertion";

export interface VegakeyProgramWallet {
	readonly accountId: string;
	readonly passkeyId: string;
	readonly credentialId: string;
	/** Stored routing metadata for the exact wallet root. Not proof of key availability. */
	readonly credentialTransports?: readonly AuthenticatorTransport[];
	readonly programAddress: string;
	readonly walletAddress: string;
	readonly address: string;
	readonly genesisHash: string;
	readonly network: "localnet" | "devnet" | "testnet";
	readonly origins: readonly string[];
	readonly rpId: string;
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const WALLET_CONFIRMATION_TIMEOUT_MS = 120_000;
const WALLET_CONFIRMATION_INTERVAL_MS = 1_000;
const WALLET_PENDING_MESSAGE =
	"Your wallet setup is still being confirmed. Wait a moment, then try again with the same passkey.";
const TRANSFER_PENDING_MESSAGE =
	"Your transfer is still being confirmed. Check your account before sending again.";

function waitForWalletPoll(signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", onAbort);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, WALLET_CONFIRMATION_INTERVAL_MS);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

function wallet(value: unknown, accountId: string): VegakeyProgramWallet {
	if (
		!record(value) ||
		value.accountId !== accountId ||
		![
			"passkeyId",
			"credentialId",
			"programAddress",
			"walletAddress",
			"address",
			"genesisHash",
			"rpId",
		].every((key) => typeof value[key] === "string" && value[key]) ||
		!["localnet", "devnet", "testnet"].includes(String(value.network)) ||
		!Array.isArray(value.origins) ||
		!value.origins.length ||
		value.origins.some((origin) => typeof origin !== "string")
	) {
		throw new Error("The account service returned an invalid wallet. Try again.");
	}
	if (
		value.credentialTransports !== undefined &&
		(!Array.isArray(value.credentialTransports) ||
			value.credentialTransports.some(
				(transport) => !["ble", "hybrid", "internal", "nfc", "usb"].includes(transport),
			))
	)
		throw new Error("The account service returned invalid wallet passkey transports. Try again.");
	return value as unknown as VegakeyProgramWallet;
}

function walletState(value: unknown, accountId: string) {
	if (record(value) && value.status === "unbound")
		return { status: "unbound" as const, wallet: null };
	if (
		!record(value) ||
		(value.status !== "ready" && value.status !== "pending" && value.status !== "approval_required")
	)
		throw new Error("The account service returned an invalid wallet status. Try again.");
	return { status: value.status, wallet: wallet(value.wallet, accountId) };
}

function requireReady(value: ReturnType<typeof walletState>): VegakeyProgramWallet {
	if (value.status === "approval_required")
		throw new Error(
			"Your wallet needs a new passkey approval. Try again to approve with the same passkey.",
		);
	if (value.status !== "ready" || !value.wallet)
		throw new Error("Your wallet setup could not be completed. Try again.");
	return value.wallet;
}

function confirmWalletBinding(expected: VegakeyProgramWallet, actual: VegakeyProgramWallet) {
	const fields = [
		"accountId",
		"passkeyId",
		"credentialId",
		"programAddress",
		"walletAddress",
		"address",
		"genesisHash",
		"network",
		"rpId",
	] as const;
	if (
		fields.some((field) => expected[field] !== actual[field]) ||
		expected.origins.length !== actual.origins.length ||
		expected.origins.some((origin, index) => origin !== actual.origins[index])
	)
		throw new Error("Your wallet binding changed. Reload your account and try again.");
}

/** Cookie identity locates the wallet. Native assertions authorize setup and each transfer. */
export function createAccountWalletService(
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
) {
	async function request(
		path: string,
		signal: AbortSignal,
		body?: Record<string, unknown>,
	): Promise<unknown> {
		signal.throwIfAborted();
		const response = await fetcher(`/api/v1/account/${path}`, {
			credentials: "include",
			referrerPolicy: "same-origin",
			cache: "no-store",
			method: body ? "POST" : "GET",
			headers: {
				accept: "application/json",
				...(body ? { "content-type": "application/json" } : {}),
			},
			...(body ? { body: JSON.stringify(body) } : {}),
			signal,
		});
		const value: unknown = await response.json().catch(() => null);
		signal.throwIfAborted();
		if (!response.ok) {
			const error = record(value) && record(value.error) ? value.error : null;
			throw new Error(
				typeof error?.message === "string"
					? error.message
					: "Your wallet is unavailable. Try again.",
			);
		}
		return value;
	}
	async function confirmIdentity(
		expectedIdentity: VegakeyEmailUser,
		signal: AbortSignal,
	): Promise<string> {
		if (!expectedIdentity.id) throw new Error("Sign in again before opening your wallet.");
		const value = await request("session", signal);
		const user = readAccountIdentitySession(value);
		if (!user || !sameVegakeyAccount(expectedIdentity, user))
			throw new Error("Your account changed. Sign in again before opening your wallet.");
		return expectedIdentity.id;
	}
	async function readWallet(input: { expectedIdentity: VegakeyEmailUser; signal: AbortSignal }) {
		const accountId = input.expectedIdentity.id;
		if (!accountId) throw new Error("Sign in again before opening your wallet.");
		// This route validates the cookie and expected account around its wallet work.
		const value = await request(
			`wallet?expectedAccountId=${encodeURIComponent(accountId)}`,
			input.signal,
		);
		return walletState(value, accountId);
	}

	async function settleWallet(
		value: ReturnType<typeof walletState>,
		input: { expectedIdentity: VegakeyEmailUser; signal: AbortSignal },
	) {
		if (value.status === "pending") {
			const bound = value.wallet;
			// GET resumes the retained signed operation. Never prepare another approval here.
			const budget = new AbortController();
			const timer = setTimeout(
				() => budget.abort(new Error(WALLET_PENDING_MESSAGE)),
				WALLET_CONFIRMATION_TIMEOUT_MS,
			);
			const signal = AbortSignal.any([input.signal, budget.signal]);
			try {
				while (value.status === "pending") {
					await waitForWalletPoll(signal);
					value = await readWallet({ expectedIdentity: input.expectedIdentity, signal });
					if (!value.wallet)
						throw new Error(
							"Your wallet binding could not be confirmed. Reload your account and try again.",
						);
					confirmWalletBinding(bound, value.wallet);
				}
				signal.throwIfAborted();
			} catch (cause) {
				input.signal.throwIfAborted();
				if (budget.signal.aborted) throw new Error(WALLET_PENDING_MESSAGE, { cause });
				throw cause;
			} finally {
				clearTimeout(timer);
			}
		}
		return value;
	}
	async function getWallet(input: {
		expectedIdentity: VegakeyEmailUser;
		signal: AbortSignal;
	}): Promise<VegakeyProgramWallet | null> {
		const value = await readWallet(input);
		return value.status === "ready" ? value.wallet : null;
	}
	async function connect(input: {
		expectedIdentity: VegakeyEmailUser;
		signal: AbortSignal;
		/** Target the credential just enrolled. Never create a replacement credential. */
		credentialId?: string;
	}): Promise<VegakeyProgramWallet> {
		const { expectedIdentity, signal } = input;
		if (!expectedIdentity.id) throw new Error("Sign in again before opening your wallet.");
		const accountId = expectedIdentity.id;
		const current = await readWallet(input);
		if (current.wallet && input.credentialId && current.wallet.credentialId !== input.credentialId)
			throw new Error("Your wallet is already secured by its original passkey.");
		// Finish the retained proof before preparing a fresh account approval.
		const existing = (await settleWallet(current, input)).wallet;
		let passkeyId = existing?.passkeyId;
		let credentialId = existing?.credentialId ?? input.credentialId;
		if (!passkeyId) {
			const value = await request("passkeys", signal);
			if (!Array.isArray(value))
				throw new Error("Your wallet passkeys could not be loaded. Try again.");
			const candidate = value.find(
				(key) =>
					record(key) &&
					(key.algorithm === PasskeyWalletAlgorithm.MlDsa44 ||
						key.algorithm === PasskeyWalletAlgorithm.Es256) &&
					typeof key.id === "string" &&
					(!input.credentialId || key.credentialId === input.credentialId),
			);
			passkeyId = record(candidate) ? (candidate.id as string) : undefined;
			if (record(candidate) && typeof candidate.credentialId === "string")
				credentialId = candidate.credentialId;
			if (!passkeyId)
				throw new Error(
					input.credentialId
						? "Your newly created passkey could not be confirmed for this wallet. Reload your account and try again."
						: "Add a device passkey to your account to create your wallet.",
				);
		}
		const options = await request("wallet/connect-options", signal, {
			expectedAccountId: accountId,
			passkeyId,
		});
		if (!record(options) || typeof options.operationId !== "string" || !options.operationId)
			throw new Error("The account service returned invalid wallet approval options.");
		if (
			credentialId &&
			(!record(options.publicKey) ||
				(existing && options.publicKey.rpId !== existing.rpId) ||
				!Array.isArray(options.publicKey.allowCredentials) ||
				options.publicKey.allowCredentials.length !== 1 ||
				!record(options.publicKey.allowCredentials[0]) ||
				options.publicKey.allowCredentials[0].id !== credentialId)
		)
			throw new Error("Your wallet must be approved with its original passkey. Try again.");
		const response = await performAccountWalletAssertion(options.publicKey, { signal });
		const result = await request("wallet/connect", signal, {
			expectedAccountId: accountId,
			operationId: options.operationId,
			response,
		});
		const approved = walletState(result, accountId);
		if (
			!approved.wallet ||
			approved.wallet.passkeyId !== passkeyId ||
			approved.wallet.credentialId !== response.id
		)
			throw new Error("Your wallet must be approved with its original passkey. Try again.");
		if (existing) confirmWalletBinding(existing, approved.wallet);
		const ready = requireReady(await settleWallet(approved, input));
		// Recheck the current browser identity after the native ceremony and all polling.
		await confirmIdentity(expectedIdentity, signal);
		return ready;
	}
	function asWallet(
		bound: VegakeyProgramWallet,
		expectedIdentity: VegakeyEmailUser,
	): VegakeyDevnetWallet {
		const acknowledged = new Set<string>();
		async function readTransfer(signal: AbortSignal, operationId?: string) {
			await confirmIdentity(expectedIdentity, signal);
			const value = await request(
				`wallet/send?expectedAccountId=${encodeURIComponent(bound.accountId)}${operationId ? `&operationId=${encodeURIComponent(operationId)}` : ""}`,
				signal,
			);
			await confirmIdentity(expectedIdentity, signal);
			if (
				!record(value) ||
				!["none", "awaiting", "pending", "confirmed", "failed"].includes(String(value.status))
			)
				throw new Error("Your previous transfer could not be checked. Try again.");
			return value;
		}
		async function reconcileTransfer(operationId: string, signal: AbortSignal) {
			await confirmIdentity(expectedIdentity, signal);
			const value = await request("wallet/send/reconcile", signal, {
				expectedAccountId: bound.accountId,
				operationId,
			});
			await confirmIdentity(expectedIdentity, signal);
			if (
				!record(value) ||
				value.operationId !== operationId ||
				typeof value.status !== "string" ||
				!["pending", "confirmed", "failed"].includes(value.status)
			)
				throw new Error(
					"Your transfer could not be checked. Check your account before sending again.",
				);
			return value;
		}
		async function settleTransfer(value: unknown, operationId: string, inputSignal: AbortSignal) {
			function checked(result: unknown) {
				if (
					!record(result) ||
					result.operationId !== operationId ||
					typeof result.status !== "string" ||
					!["pending", "confirmed", "failed"].includes(result.status)
				)
					throw new Error(
						"Your transfer could not be checked. Check your account before sending again.",
					);
				if (result.status === "failed")
					throw new Error(
						"Your transfer failed. Review your account before approving another transfer.",
					);
				return result;
			}
			let result = checked(value);
			if (result.status === "pending") {
				const budget = new AbortController();
				const timer = setTimeout(
					() => budget.abort(new Error(TRANSFER_PENDING_MESSAGE)),
					WALLET_CONFIRMATION_TIMEOUT_MS,
				);
				const signal = AbortSignal.any([inputSignal, budget.signal]);
				try {
					while (result.status === "pending") {
						await waitForWalletPoll(signal);
						// Advance only the retained approval. GET alone cannot progress its journal.
						result = checked(await readTransfer(signal, operationId));
						if (result.status === "pending")
							result = checked(await reconcileTransfer(operationId, signal));
					}
					signal.throwIfAborted();
				} catch (cause) {
					inputSignal.throwIfAborted();
					if (budget.signal.aborted) throw new Error(TRANSFER_PENDING_MESSAGE, { cause });
					throw cause;
				} finally {
					clearTimeout(timer);
				}
			}
			inputSignal.throwIfAborted();
			if (typeof result.signature !== "string" || !result.signature)
				throw new Error(
					"Your transfer signature could not be confirmed. Check your account before sending again.",
				);
			return result.signature;
		}
		return {
			address: bound.address,
			network: bound.network,
			async getPendingTransaction(signal = AbortSignal.timeout(20_000)) {
				let value = await readTransfer(signal);
				if (value.status === "none" || value.status === "awaiting") return null;
				if (typeof value.operationId !== "string" || !value.operationId)
					throw new Error("Your previous transfer could not be identified. Try again.");
				const operationId = value.operationId;
				if (acknowledged.has(operationId) && value.status !== "pending") return null;
				// One bounded reconciliation per recovery read, using the saved native proof.
				if (value.status === "pending") value = await reconcileTransfer(operationId, signal);
				return {
					kind: "transfer" as const,
					status: value.status as "pending" | "confirmed" | "failed",
					signature: typeof value.signature === "string" ? value.signature : "",
					operationId,
					canResume: value.status === "pending",
				};
			},
			async acknowledgeTransaction(operationId, signal = AbortSignal.timeout(20_000)) {
				const value = await readTransfer(signal, operationId);
				if (
					value.operationId !== operationId ||
					(value.status !== "confirmed" && value.status !== "failed")
				)
					throw new Error("Check this transfer’s final result before continuing.");
				const result = await request("wallet/send/acknowledge", signal, {
					expectedAccountId: bound.accountId,
					operationId,
				});
				await confirmIdentity(expectedIdentity, signal);
				if (
					!record(result) ||
					result.status !== "acknowledged" ||
					result.operationId !== operationId
				)
					throw new Error("Your transfer review could not be saved. Try continuing again.");
				acknowledged.add(operationId);
			},
			async resumeTransaction(operationId, signal = AbortSignal.timeout(120_000)) {
				await reconcileTransfer(operationId, signal);
			},
			async getBalance() {
				const signal = AbortSignal.timeout(20_000);
				if (!expectedIdentity.id) throw new Error("Sign in again before opening your wallet.");
				if (expectedIdentity.id !== bound.accountId)
					throw new Error("Your account changed. Sign in again before opening your wallet.");
				// The balance route checks the expected account and live session around its reads.
				const value = await request(
					`wallet/balance?expectedAccountId=${encodeURIComponent(bound.accountId)}`,
					signal,
				);
				if (
					!record(value) ||
					value.address !== bound.address ||
					value.network !== bound.network ||
					typeof value.lamports !== "string" ||
					!/^\d+$/.test(value.lamports)
				)
					throw new Error("Your wallet balance could not be confirmed. Try again.");
				return BigInt(value.lamports);
			},
			async requestAirdrop() {
				throw new Error("Fund your wallet from another wallet on the same network.");
			},
			async sendSol({ recipient, amount, signal = AbortSignal.timeout(120_000) }) {
				await confirmIdentity(expectedIdentity, signal);
				const options = await request("wallet/send-options", signal, {
					expectedAccountId: bound.accountId,
					recipient,
					amount,
				});
				if (!record(options) || typeof options.operationId !== "string" || !options.operationId)
					throw new Error("Your wallet approval could not be prepared.");
				const response = await performAccountWalletAssertion(options.publicKey, { signal });
				await confirmIdentity(expectedIdentity, signal);
				const result = await request("wallet/send", signal, {
					expectedAccountId: bound.accountId,
					operationId: options.operationId,
					response,
				});
				await confirmIdentity(expectedIdentity, signal);
				const signature = await settleTransfer(result, options.operationId, signal);
				signal.throwIfAborted();
				acknowledged.add(options.operationId);
				return signature;
			},
		};
	}
	return { getWallet, connect, asWallet };
}

export const accountWalletService = createAccountWalletService();
