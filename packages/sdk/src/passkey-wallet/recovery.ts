import type { PasskeyWalletAssertion, PasskeyWalletAuthorization } from "../passkey-wallet";
import type { PasskeyWalletTransactionIntent } from "../passkey-wallet-client";
import {
	browserPasskeyWalletRecoveryLock,
	createPasskeyWalletRecoveryStore,
	type PasskeyWalletRecoveryOptions,
	type PasskeyWalletRecoveryRecord,
} from "./recovery-store";

export type RecoveryTransaction = Omit<
	PasskeyWalletTransactionIntent,
	"kind" | "signature" | "requiredCommitment"
> & {
	requiredCommitment: "confirmed" | "finalized";
	signature: string | null;
	attemptId?: string;
	role: "authorization";
	outcome: "pending" | "confirmed" | "failed" | "expired";
};
type Common = { transactions: RecoveryTransaction[] };
type Authorization = Common & {
	signerAddress: string;
	binding: string;
	authorization: PasskeyWalletAuthorization;
	template: Uint8Array;
	assertion?: PasskeyWalletAssertion;
};
/** Public recovery status omits assertions and signed transaction bytes. */
export type PasskeyWalletRecovery = {
	readonly id: string;
	readonly type: "authorization";
	readonly signerAddress: string;
	readonly nonce: bigint;
	readonly expiry: bigint;
	readonly kind: number;
	readonly status: "pending" | "confirmed";
	readonly transactions: readonly {
		readonly signature: string | null;
		readonly role: RecoveryTransaction["role"];
		readonly outcome: RecoveryTransaction["outcome"];
		readonly lastValidBlockHeight: bigint;
		readonly requiredCommitment: "confirmed" | "finalized";
	}[];
};
export class PasskeyWalletAuthorizationConfirmedError extends Error {
	constructor(
		readonly recoveryId: string,
		readonly signature: string,
	) {
		super(
			`Authorization ${recoveryId} already confirmed as ${signature}; do not execute it again.`,
		);
		this.name = "PasskeyWalletAuthorizationConfirmedError";
	}
}
export class PasskeyWalletAuthorizationRecoveryError extends Error {
	constructor(
		readonly recoveryId: string,
		cause?: unknown,
	) {
		super(
			`Winternitz authorization ${recoveryId} is retained. Reconcile it, then retry the exact operation with signer.authorizationRecoveryId; never replace or reuse the burned key.`,
			{ cause },
		);
		this.name = "PasskeyWalletAuthorizationRecoveryError";
	}
}
function same(left: Uint8Array, right: Uint8Array) {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}
function summary(record: PasskeyWalletRecoveryRecord): PasskeyWalletRecovery {
	const approval = record.data as Authorization;
	return {
		id: record.id,
		transactions: approval.transactions.map(
			({ signature, role, outcome, lastValidBlockHeight, requiredCommitment }) => ({
				signature,
				role,
				outcome,
				lastValidBlockHeight,
				requiredCommitment,
			}),
		),
		type: "authorization",
		signerAddress: approval.signerAddress,
		nonce: approval.authorization.nonce,
		expiry: approval.authorization.expiry,
		kind: approval.authorization.kind,
		status: approval.transactions.some((tx) => tx.outcome === "confirmed")
			? "confirmed"
			: "pending",
	};
}

/** Internal coordinator. All mutation/consumer lifetimes run under the same wallet recovery lock. */
export function createRecoveryCoordinator(input: {
	scope: string;
	options?: PasskeyWalletRecoveryOptions | undefined;
	reconcile(
		transaction: RecoveryTransaction,
	): Promise<"pending" | "confirmed" | "failed" | "expired">;
}) {
	const store = input.options?.store ?? createPasskeyWalletRecoveryStore();
	const lock = input.options?.lock ?? browserPasskeyWalletRecoveryLock;
	let authorizationId: string | undefined;
	async function exclusive<T>(action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		return lock(`vegakey-recovery:${input.scope}`, signal, action);
	}
	async function read(id: string) {
		const record = structuredClone(await store.read(id));
		if (
			!record ||
			record.version !== 1 ||
			record.id !== id ||
			record.scope !== input.scope ||
			record.type !== "authorization" ||
			!Array.isArray((record.data as Common)?.transactions)
		)
			throw new Error(
				"Recovery record is missing or belongs to another wallet, payer or deployment",
			);
		return record;
	}
	async function records() {
		const values = await store.list(input.scope);
		// Unrelated historical records must not hide retained authorizations.
		return Promise.all(
			values.filter((record) => record.type === "authorization").map((record) => read(record.id)),
		);
	}
	async function persist(record: PasskeyWalletRecoveryRecord) {
		await store.write(structuredClone(record));
	}
	async function reconcileRecord(record: PasskeyWalletRecoveryRecord) {
		const data = record.data as Common;
		for (const tx of data.transactions) {
			if (tx.outcome === "pending") tx.outcome = await input.reconcile(tx);
		}
		await persist(record);
		return record;
	}
	async function settle(record: PasskeyWalletRecoveryRecord) {
		await reconcileRecord(record);
		if ((record.data as Common).transactions.some((tx) => tx.outcome === "pending"))
			throw new Error(
				`Recovery ${record.id} has a transaction that may still land; reconcile before retrying`,
			);
	}
	async function track(
		intent: Omit<PasskeyWalletTransactionIntent, "kind" | "signature"> & {
			signature: string | null;
		},
		attemptId: string,
	) {
		if (!authorizationId) return;
		const record = await read(authorizationId);
		const transactions = (record.data as Authorization).transactions;
		const existing = transactions.findIndex((tx) => tx.attemptId === attemptId);
		const previous = transactions[existing];
		if (
			previous &&
			(previous.lastValidBlockHeight !== intent.lastValidBlockHeight ||
				previous.requiredCommitment !== intent.requiredCommitment ||
				(previous.signature !== null &&
					(previous.signature !== intent.signature ||
						!same(previous.transaction, intent.transaction))))
		)
			throw new Error(
				"Recovery transaction attempt already has different signed bytes or validity",
			);
		const transaction: RecoveryTransaction = {
			...structuredClone(intent),
			attemptId,
			role: "authorization",
			outcome: previous?.outcome ?? "pending",
		};
		if (existing === -1) transactions.push(transaction);
		else transactions[existing] = transaction;
		await persist(record);
	}

	return {
		exclusive,
		list: async () => (await records()).map(summary),
		get: async (id: string) => summary(await read(id)),
		reconcile: (id: string) =>
			exclusive(async () => summary(await reconcileRecord(await read(id)))),
		async authorization(id: string) {
			return structuredClone((await read(id)).data as Authorization);
		},
		async beginAuthorization(value: Omit<Authorization, "transactions">, retryId?: string) {
			let record: PasskeyWalletRecoveryRecord;
			if (retryId) {
				record = await read(retryId);
				const retained = record.data as Authorization;
				if (
					retained.signerAddress !== value.signerAddress ||
					retained.binding !== value.binding ||
					!same(retained.template, value.template)
				)
					throw new Error("Recovery authorization does not match the exact requested intent");
				await settle(record);
				const confirmed = retained.transactions.find((tx) => tx.outcome === "confirmed");
				if (confirmed?.signature)
					throw new PasskeyWalletAuthorizationConfirmedError(record.id, confirmed.signature);
			} else {
				for (const existing of await records()) {
					const data = existing.data as Authorization;
					if (
						data.binding === value.binding &&
						!data.transactions.some((tx) => tx.outcome === "confirmed")
					)
						throw new PasskeyWalletAuthorizationRecoveryError(existing.id);
				}
				record = {
					version: 1,
					id: crypto.randomUUID(),
					scope: input.scope,
					type: "authorization",
					data: { ...structuredClone(value), transactions: [] } satisfies Authorization,
				};
				await store.create(structuredClone(record));
			}
			authorizationId = record.id;
			return {
				id: record.id,
				assertion: structuredClone((record.data as Authorization).assertion),
			};
		},
		async saveAssertion(assertion: PasskeyWalletAssertion) {
			if (!authorizationId) return;
			const record = await read(authorizationId);
			const retained = (record.data as Authorization).assertion;
			if (
				retained &&
				(!same(retained.authenticatorData, assertion.authenticatorData) ||
					!same(retained.clientDataJSON, assertion.clientDataJSON) ||
					!same(retained.signature, assertion.signature))
			)
				throw new Error("Recovery authorization already has a different assertion");
			(record.data as Authorization).assertion = structuredClone(assertion);
			await persist(record);
		},
		endAuthorization() {
			authorizationId = undefined;
		},
		async beforeDisclosure(
			intent: Omit<PasskeyWalletTransactionIntent, "kind" | "signature">,
			attemptId: string,
		) {
			await track({ ...intent, signature: null }, attemptId);
		},
		async beforeSubmit(intent: Omit<PasskeyWalletTransactionIntent, "kind">, attemptId: string) {
			await track(intent, attemptId);
		},
		async confirmed(signature: string, observedCommitment: "confirmed" | "finalized") {
			// A failed status write leaves a durable pending intent for reconciliation. It
			// must never turn a confirmed action into an apparent retryable failure.
			for (const id of [authorizationId]) {
				if (!id) continue;
				try {
					const record = await read(id);
					for (const tx of (record.data as Common).transactions)
						if (
							tx.signature === signature &&
							(tx.requiredCommitment !== "finalized" || observedCommitment === "finalized")
						)
							tx.outcome = "confirmed";
					await persist(record);
				} catch {
					/* retained intent remains recoverable */
				}
			}
		},
	};
}
