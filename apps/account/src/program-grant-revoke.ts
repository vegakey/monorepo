import { performAccountWalletAssertion, sameVegakeyAccount } from "@vegakey/widget";
import type { AccountService } from "./account-service";
import type {
	ProgramGrant,
	ProgramGrantsResult,
	ProgramGrantsService,
} from "./program-grants-service";

type Target = Pick<ProgramGrant, "signerAddress" | "policyAddress" | "grantId" | "policyHash">;
export interface ProgramGrantRevokeDependencies {
	assertion?: typeof performAccountWalletAssertion;
	wait?: (signal: AbortSignal) => Promise<void>;
	attempts?: number;
}
const unavailable = () =>
	new Error("Grant revocation could not be confirmed. Try again to check its result.");
function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw unavailable();
	return value as Record<string, unknown>;
}
function matches(value: unknown, target: Target): boolean {
	const row = object(value);
	return ["signerAddress", "policyAddress", "grantId", "policyHash"].every(
		(key) => row[key] === target[key as keyof Target],
	);
}
async function wait(signal: AbortSignal) {
	signal.throwIfAborted();
	await new Promise<void>((resolve, reject) => {
		const cancel = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", cancel);
			resolve();
		}, 1_000);
		signal.addEventListener("abort", cancel, { once: true });
		if (signal.aborted) cancel();
	});
}

/** The server owns approved intents and signed wires, including after a lost browser response. */
export function createProgramGrantRevoker(
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
	identity: Pick<AccountService, "getSession">,
	parse: (value: unknown, accountId: string) => Promise<ProgramGrantsResult>,
	dependencies: ProgramGrantRevokeDependencies = {},
): NonNullable<ProgramGrantsService["revoke"]> {
	let working = false;
	return async ({ expectedIdentity, grant, signal }) => {
		const accountId = expectedIdentity.id ?? "";
		if (!accountId) throw unavailable();
		if (working) throw new Error("A grant revocation is already in progress.");
		working = true;
		const expected = { ...expectedIdentity };
		const authority = { ...grant };
		const target: Target = {
			signerAddress: grant.signerAddress,
			policyAddress: grant.policyAddress,
			grantId: grant.grantId,
			policyHash: grant.policyHash,
		};
		async function checkIdentity() {
			signal.throwIfAborted();
			const current = await identity.getSession();
			signal.throwIfAborted();
			if (!current || !expected.id || !sameVegakeyAccount(current, expected))
				throw new Error("Your account changed. Reload your grants before approving.");
		}
		async function request(path: string, body?: Record<string, unknown>) {
			await checkIdentity();
			const response = await fetcher(`/api/v1/account/wallet/grants/${path}`, {
				method: body ? "POST" : "GET",
				credentials: "include",
				cache: "no-store",
				referrerPolicy: "same-origin",
				signal,
				...(body
					? {
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ ...body, expectedAccountId: expected.id }),
						}
					: {}),
			});
			signal.throwIfAborted();
			if (!response.ok) {
				let message: string | undefined;
				try {
					const error = object(object(await response.json()).error);
					if (typeof error.message === "string") message = error.message;
				} catch {
					/* Keep the recovery message when no error body is available. */
				}
				throw new Error(message ?? unavailable().message);
			}
			const result = object(await response.json());
			await checkIdentity();
			return result;
		}
		const query = (id?: string) =>
			`revoke?expectedAccountId=${encodeURIComponent(accountId)}${id ? `&operationId=${encodeURIComponent(id)}` : `&signerAddress=${encodeURIComponent(target.signerAddress)}`}`;
		async function confirmed(result: Record<string, unknown>) {
			if (
				!matches(result.target, target) ||
				typeof result.signature !== "string" ||
				!result.signature
			)
				throw unavailable();
			if (typeof result.finalizedSlot !== "string" || !/^(0|[1-9]\d*)$/.test(result.finalizedSlot))
				throw unavailable();
			const snapshot = await parse(result.snapshot, accountId);
			if (
				snapshot.state !== "available" ||
				BigInt(snapshot.observedSlot) < BigInt(result.finalizedSlot)
			)
				throw unavailable();
			const revoked = snapshot.grants.find((row) => row.signerAddress === target.signerAddress);
			if (
				!revoked ||
				!matches(revoked, target) ||
				(authority.authorityKind === "native"
					? revoked.authorityKind !== "native" ||
						revoked.authorityAddress !== authority.authorityAddress
					: revoked.authorityKind === "native" || revoked.algorithm !== authority.algorithm) ||
				revoked.signerStatus !== "revoked" ||
				revoked.grantStatus !== "revoked"
			)
				throw unavailable();
			await checkIdentity();
			return snapshot;
		}
		try {
			// A server read discovers an approved action even when its POST response was lost.
			let result = await request(query());
			if (result.status === "pending") {
				if (!matches(result.target, target))
					throw new Error("Check the pending grant revocation before approving another.");
			} else if (result.status === "confirmed" && matches(result.target, target)) {
				return await confirmed(result);
			} else {
				if (!["none", "awaiting", "failed", "confirmed"].includes(String(result.status)))
					throw unavailable();
				const options = await request("revoke-options", target);
				if (typeof options.operationId !== "string" || !options.operationId) throw unavailable();
				const response = await (dependencies.assertion ?? performAccountWalletAssertion)(
					options.publicKey,
					{ signal },
				);
				await checkIdentity();
				result = await request("revoke", { operationId: options.operationId, response });
				if (result.operationId !== options.operationId) throw unavailable();
			}
			const operationId = result.operationId;
			if (typeof operationId !== "string" || !operationId || !matches(result.target, target))
				throw unavailable();
			for (let attempt = 0; attempt < (dependencies.attempts ?? 60); attempt++) {
				if (result.status === "confirmed") return await confirmed(result);
				if (result.status === "failed")
					throw new Error("Grant revocation failed. Review the grant and approve again.");
				if (result.status !== "pending") throw unavailable();
				result = await request("revoke/reconcile", { operationId });
				if (result.operationId !== operationId || !matches(result.target, target))
					throw unavailable();
				if (result.status === "pending") {
					await (dependencies.wait ?? wait)(signal);
					result = await request(query(operationId));
					if (result.operationId !== operationId || !matches(result.target, target))
						throw unavailable();
				}
			}
			throw unavailable();
		} finally {
			working = false;
		}
	};
}
