// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { PasskeyWalletAssertion, PasskeyWalletAuthorization } from "../src/passkey-wallet";
import {
	createRecoveryCoordinator,
	PasskeyWalletAuthorizationConfirmedError,
	PasskeyWalletAuthorizationRecoveryError,
} from "../src/passkey-wallet/recovery";
import type { PasskeyWalletRecoveryRecord } from "../src/passkey-wallet/recovery-store";
import { prepareSoftwareApproval } from "../src/passkey-wallet/software-approval";
import { recoveryFixture } from "./recovery-fixture";

const authorization: PasskeyWalletAuthorization = {
	programAddress: new Uint8Array(32).fill(1),
	walletAddress: new Uint8Array(32).fill(2),
	domain: new Uint8Array(32).fill(3),
	nonce: 1n,
	expiry: 500n,
	kind: 40,
	action: new Uint8Array(33).fill(4),
};
const approval = {
	signerAddress: "signer",
	binding: "key-binding",
	authorization,
	template: Uint8Array.of(5),
};
const assertion: PasskeyWalletAssertion = {
	authenticatorData: new Uint8Array(37),
	clientDataJSON: Uint8Array.of(6),
	signature: Uint8Array.of(7),
};
const intent = {
	signature: "signature",
	transaction: Uint8Array.of(8, 9),
	lastValidBlockHeight: 100n,
	requiredCommitment: "confirmed" as const,
};
function fixture() {
	const options = recoveryFixture();
	const reconcile = vi.fn(async () => "pending" as "pending" | "confirmed" | "failed" | "expired");
	const input = { scope: "bound-wallet", options, reconcile };
	return { options, reconcile, input, recovery: createRecoveryCoordinator(input) };
}
function software(recovery: ReturnType<typeof createRecoveryCoordinator>, retryId?: string) {
	return {
		authorization,
		rpIdHash: new Uint8Array(32),
		origin: "https://wallet.example",
		sign: vi.fn(async () => Uint8Array.of(7)),
		encode: vi.fn(
			async (value: PasskeyWalletAuthorization, proof: PasskeyWalletAssertion) =>
				new Uint8Array([
					...value.action,
					...proof.authenticatorData,
					...proof.clientDataJSON,
					...proof.signature,
				]),
		),
		oneTime: {
			recovery,
			retryId,
			signerAddress: "signer",
			binding: "key-binding",
			signatureSize: 1,
			preview: vi.fn(async (content: Uint8Array) => content.slice()),
		},
	};
}

it.each([false, true])(
	"serializes reconciliation with an active producer (same instance: %s)",
	async (sameInstance) => {
		const f = fixture();
		const consumer = sameInstance ? f.recovery : createRecoveryCoordinator(f.input);
		let release!: () => void;
		const pause = new Promise<void>((resolve) => {
			release = resolve;
		});
		let ready!: (id: string) => void;
		const created = new Promise<string>((resolve) => {
			ready = resolve;
		});
		const operation = f.recovery.exclusive(async () => {
			const { id } = await f.recovery.beginAuthorization(approval);
			await f.recovery.beforeSubmit(intent, "attempt");
			ready(id);
			await pause;
			f.recovery.endAuthorization();
		});
		const id = await created;
		const reconciliation = consumer.reconcile(id);
		await new Promise<void>((resolve) => setImmediate(resolve));
		try {
			expect(f.reconcile).not.toHaveBeenCalled();
			expect(await consumer.get(id)).toMatchObject({ status: "pending" });
		} finally {
			release();
		}
		await operation;
		await expect(reconciliation).resolves.toMatchObject({ status: "pending" });
		expect(f.reconcile).toHaveBeenCalledOnce();
	},
);

it("commits authorization before invoking the one-time signer and prevents signing if commit fails", async () => {
	const f = fixture();
	const input = software(f.recovery);
	f.options.store.beforeCommit = () => {
		throw new Error("disk full");
	};
	await expect(f.recovery.exclusive(() => prepareSoftwareApproval(input))).rejects.toThrow(
		"disk full",
	);
	expect(input.sign).not.toHaveBeenCalled();
	f.options.store.beforeCommit = undefined;
	input.sign.mockImplementation(async () => {
		const records = f.options.store.snapshots();
		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({ type: "authorization", data: { transactions: [] } });
		return Uint8Array.of(7);
	});
	await f.recovery.exclusive(() => prepareSoftwareApproval(input));
	expect(input.sign).toHaveBeenCalledOnce();
});

it("checks the inline envelope before creating durable state or signing", async () => {
	const f = fixture();
	const input = software(f.recovery);
	input.oneTime.preview.mockRejectedValueOnce(new Error("inline transaction too large"));
	await expect(f.recovery.exclusive(() => prepareSoftwareApproval(input))).rejects.toThrow(
		"too large",
	);
	expect(f.options.store.snapshots()).toEqual([]);
	expect(input.sign).not.toHaveBeenCalled();
});

it("retains the exact signed bytes and validity across reloads without exposing them in summaries", async () => {
	const f = fixture();
	const { id } = await f.recovery.beginAuthorization(approval);
	await f.recovery.saveAssertion(assertion);
	await f.recovery.beforeDisclosure({ ...intent, transaction: Uint8Array.of(1) }, "attempt");
	await f.recovery.beforeSubmit(intent, "attempt");
	intent.transaction[0] = 255;
	try {
		const recreated = createRecoveryCoordinator(f.input);
		const retained = await recreated.authorization(id);
		expect(retained.transactions).toEqual([
			{
				...intent,
				transaction: Uint8Array.of(8, 9),
				role: "authorization",
				outcome: "pending",
				attemptId: "attempt",
			},
		]);
		retained.transactions[0]!.transaction[0] = 254;
		expect((await recreated.authorization(id)).transactions[0]!.transaction).toEqual(
			Uint8Array.of(8, 9),
		);
		const publicRecord = await recreated.get(id);
		expect(publicRecord.transactions[0]).not.toHaveProperty("transaction");
		expect(publicRecord.transactions[0]).not.toHaveProperty("attemptId");
		expect(publicRecord).not.toHaveProperty("assertion");
	} finally {
		intent.transaction[0] = 8;
	}
});

it.each(["signature", "wire", "height", "commitment"])(
	"never replaces a signed attempt after %s changes",
	async (change) => {
		const f = fixture();
		const { id } = await f.recovery.beginAuthorization(approval);
		await f.recovery.beforeSubmit(intent, "attempt");
		const changed = {
			...intent,
			...(change === "signature" ? { signature: "other" } : {}),
			...(change === "wire" ? { transaction: Uint8Array.of(10) } : {}),
			...(change === "height" ? { lastValidBlockHeight: 101n } : {}),
			...(change === "commitment" ? { requiredCommitment: "finalized" as const } : {}),
		};
		await expect(f.recovery.beforeSubmit(changed, "attempt")).rejects.toThrow(
			"different signed bytes or validity",
		);
		expect((await f.recovery.authorization(id)).transactions[0]).toMatchObject(intent);
	},
);

it("reconciles an unknown submission before reusing its saved assertion, then retains every attempt", async () => {
	const f = fixture();
	const input = software(f.recovery);
	const prepared = await f.recovery.exclusive(() => prepareSoftwareApproval(input));
	const id = prepared.recoveryId!;
	await f.recovery.beforeSubmit(intent, "attempt");
	f.recovery.endAuthorization();
	const recreated = createRecoveryCoordinator(f.input);
	const retry = software(recreated, id);
	retry.authorization = { ...authorization, expiry: 510n, nonce: 2n };
	await expect(recreated.exclusive(() => prepareSoftwareApproval(retry))).rejects.toThrow(
		"may still land",
	);
	expect(retry.sign).not.toHaveBeenCalled();
	f.reconcile.mockResolvedValue("expired");
	const retried = await recreated.exclusive(() => prepareSoftwareApproval(retry));
	expect(retried.authorization).toEqual(authorization);
	expect(retried.assertion).toEqual(prepared.assertion);
	expect(retry.sign).not.toHaveBeenCalled();
	await recreated.beforeSubmit({ ...intent, signature: "retry-signature" }, "second-attempt");
	expect((await recreated.authorization(id)).transactions).toMatchObject([
		{ signature: "signature", outcome: "expired" },
		{ signature: "retry-signature", outcome: "pending" },
	]);
});

it.each(["signer", "binding", "template"])(
	"rejects changed %s before attempting reconciliation",
	async (change) => {
		const f = fixture();
		const { id } = await f.recovery.beginAuthorization(approval);
		await f.recovery.beforeSubmit(intent, "attempt");
		f.recovery.endAuthorization();
		const recreated = createRecoveryCoordinator(f.input);
		await expect(
			recreated.exclusive(() =>
				recreated.beginAuthorization(
					{
						...approval,
						...(change === "signer" ? { signerAddress: "other" } : {}),
						...(change === "binding" ? { binding: "other" } : {}),
						...(change === "template" ? { template: Uint8Array.of(99) } : {}),
					},
					id,
				),
			),
		).rejects.toThrow("exact requested intent");
		expect(f.reconcile).not.toHaveBeenCalled();
	},
);

it("keeps a pending record when completion persistence fails and acknowledges reconciled confirmation", async () => {
	const f = fixture();
	const { id } = await f.recovery.beginAuthorization(approval);
	await f.recovery.beforeSubmit(intent, "attempt");
	f.options.store.beforeCommit = () => {
		throw new Error("completion failure");
	};
	await expect(f.recovery.confirmed(intent.signature, "confirmed")).resolves.toBeUndefined();
	expect(await f.recovery.get(id)).toMatchObject({ status: "pending" });
	f.options.store.beforeCommit = undefined;
	f.reconcile.mockResolvedValue("confirmed");
	const recreated = createRecoveryCoordinator(f.input);
	await expect(
		recreated.exclusive(() => recreated.beginAuthorization(approval, id)),
	).rejects.toBeInstanceOf(PasskeyWalletAuthorizationConfirmedError);
	expect(await recreated.get(id)).toMatchObject({ status: "confirmed" });
});

it("ignores historical record types without hiding active authorization or bypassing explicit retry", async () => {
	const f = fixture();
	await f.options.store.create({
		version: 1,
		id: "historical",
		scope: f.input.scope,
		type: "payload",
		data: { transactions: [] },
	} as unknown as PasskeyWalletRecoveryRecord);
	const { id } = await f.recovery.beginAuthorization(approval);
	f.recovery.endAuthorization();
	const recreated = createRecoveryCoordinator(f.input);
	expect(await recreated.list()).toMatchObject([{ id, type: "authorization" }]);
	await expect(
		recreated.exclusive(() => recreated.beginAuthorization(approval)),
	).rejects.toMatchObject({ name: "PasskeyWalletAuthorizationRecoveryError", recoveryId: id });
	await expect(recreated.get("historical")).rejects.toThrow("missing or belongs");
});

it("refuses to overwrite the retained one-time assertion", async () => {
	const f = fixture();
	const { id } = await f.recovery.beginAuthorization(approval);
	await f.recovery.saveAssertion(assertion);
	await expect(
		f.recovery.saveAssertion({ ...assertion, signature: Uint8Array.of(10) }),
	).rejects.toThrow("different assertion");
	expect((await f.recovery.authorization(id)).assertion).toEqual(assertion);
});

it("wraps a signer failure with the durable recovery ID and refuses an implicit replacement", async () => {
	const f = fixture();
	const input = software(f.recovery);
	input.sign.mockRejectedValueOnce(new Error("unknown signing outcome"));
	await expect(f.recovery.exclusive(() => prepareSoftwareApproval(input))).rejects.toBeInstanceOf(
		PasskeyWalletAuthorizationRecoveryError,
	);
	f.recovery.endAuthorization();
	const id = (await f.recovery.list())[0]!.id;
	await expect(f.recovery.exclusive(() => prepareSoftwareApproval(input))).rejects.toMatchObject({
		recoveryId: id,
	});
	expect(input.sign).toHaveBeenCalledOnce();
});
