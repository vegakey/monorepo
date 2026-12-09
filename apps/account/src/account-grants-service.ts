import type { VegakeyHostedGrant } from "@vegakey/sdk/hosted";
import { performApprovalPasskey } from "./approval-browser";

export type AccountGrantStatus = "active" | "expired" | "revoked" | "session-ended";
export interface AccountGrant extends VegakeyHostedGrant {
	status: AccountGrantStatus;
	app: { id: string; name: string | null };
}
export type AccountGrantsResult =
	| {
			state: "available";
			session: { subject: string; expiresAt: number };
			checkedAt: number;
			grants: readonly AccountGrant[];
	  }
	| { state: "signed-out" }
	| { state: "unavailable" };
export interface AccountGrantsService {
	load(options?: { signal?: AbortSignal }): Promise<AccountGrantsResult>;
	signIn(options?: { signal?: AbortSignal }): Promise<AccountGrantsResult>;
}
const invalid = () => new Error("Hosted grant details could not be verified. Try again.");
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
	return value as Record<string, unknown>;
}
function text(value: unknown): string {
	if (typeof value !== "string" || !value) throw invalid();
	return value;
}
function time(value: unknown): number {
	if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 8.64e15)
		throw invalid();
	return value as number;
}
function strings(value: unknown): string[] {
	if (!Array.isArray(value)) throw invalid();
	const items = value.map(text);
	if (new Set(items).size !== items.length) throw invalid();
	return items;
}
function parse(value: unknown): AccountGrantsResult {
	const body = record(value);
	if (body.state === "signed-out") return { state: "signed-out" };
	if (body.state !== "available") throw invalid();
	const session = record(body.session);
	const subject = text(session.subject);
	const checkedAt = time(body.checkedAt);
	const expiresAt = time(session.expiresAt);
	if (expiresAt <= checkedAt || !Array.isArray(body.grants)) throw invalid();
	const ids = new Set<string>();
	const grants = body.grants.map((item): AccountGrant => {
		const grant = record(item);
		const app = record(grant.app);
		const agent = record(grant.agent);
		const key = record(agent.publicKey);
		const policy = record(grant.policy);
		const id = text(grant.id);
		const status = grant.status as AccountGrantStatus;
		const scopes = strings(policy.scopes);
		if (
			ids.has(id) ||
			grant.subject !== subject ||
			app.id !== grant.audience ||
			!["active", "expired", "revoked", "session-ended"].includes(status) ||
			scopes.some((scope) => scope !== "account:read" && scope !== "transactions:prepare") ||
			key.kty !== "EC" ||
			key.crv !== "P-256" ||
			(app.name !== null && typeof app.name !== "string")
		)
			throw invalid();
		ids.add(id);
		const issuedAt = time(grant.issuedAt);
		const deadline = time(grant.expiresAt);
		const revokedAt = grant.revokedAt === undefined ? undefined : time(grant.revokedAt);
		if (
			deadline <= issuedAt ||
			(status === "active" && (deadline <= checkedAt || revokedAt !== undefined)) ||
			(status === "expired" && deadline > checkedAt) ||
			(status === "revoked" && revokedAt === undefined)
		)
			throw invalid();
		return {
			id,
			requestId: text(grant.requestId),
			subject,
			audience: text(grant.audience),
			sessionId: text(grant.sessionId),
			issuedAt,
			expiresAt: deadline,
			...(revokedAt === undefined ? {} : { revokedAt }),
			status,
			app: { id: text(app.id), name: app.name as string | null },
			agent: {
				id: text(agent.id),
				name: text(agent.name),
				publicKey: { kty: "EC", crv: "P-256", x: text(key.x), y: text(key.y) },
			},
			policy: {
				scopes: scopes as AccountGrant["policy"]["scopes"],
				resources: strings(policy.resources),
				dataFields: strings(policy.dataFields),
			},
		};
	});
	return { state: "available", session: { subject, expiresAt }, checkedAt, grants };
}

/** The dedicated hosted cookie selects ownership. No account ID or subject can be supplied. */
export function createAccountGrantsService(
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = globalThis.fetch,
	passkey: typeof performApprovalPasskey = performApprovalPasskey,
): AccountGrantsService {
	async function post(path: string, body: unknown, signal?: AbortSignal) {
		const response = await fetcher(`/api/v1/approvals/host${path}`, {
			method: "POST",
			credentials: "include",
			cache: "no-store",
			referrerPolicy: "same-origin",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
			...(signal ? { signal } : {}),
		});
		if (response.status === 503 || response.status === 404) return { state: "unavailable" };
		if (!response.ok) throw new Error("Hosted approvals could not be loaded. Try again.");
		return response.json() as Promise<unknown>;
	}
	async function load(options?: { signal?: AbortSignal }): Promise<AccountGrantsResult> {
		const value = await post("/account/grants", {}, options?.signal);
		if (record(value).state === "unavailable") return { state: "unavailable" };
		return parse(value);
	}
	return {
		load,
		async signIn(options) {
			const begun = record(await post("/sign-in/options", {}, options?.signal));
			if (begun.state === "unavailable") return { state: "unavailable" };
			const ceremonyId = text(begun.ceremonyId);
			const response = await passkey("authenticate", begun.options);
			options?.signal?.throwIfAborted();
			// Verification may commit. Confirm the resulting hosted session before rendering.
			const verified = record(await post("/sign-in/verify", { ceremonyId, response }));
			const expectedSubject = text(record(verified.session).subject);
			const result = await load(options);
			if (result.state !== "available" || result.session.subject !== expectedSubject)
				throw invalid();
			return result;
		},
	};
}
export const accountGrantsService = createAccountGrantsService();
