import * as stylex from "@stylexjs/stylex";
import { VegakeyButton } from "@vegakey/design-system/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
	accountGrantsService,
	type AccountGrant,
	type AccountGrantsResult,
	type AccountGrantsService,
} from "./account-grants-service";
import { grantsStyles as s } from "./account-grants.stylex";
import type { VegakeyEmailUser } from "@vegakey/widget";
import { ProgramAccountGrants } from "./ProgramAccountGrants";

const statusLabels = {
	active: "Active",
	expired: "Expired",
	revoked: "Revoked",
	"session-ended": "Issuing session ended",
};
function Timestamp({ value }: { value: number }) {
	return (
		<time dateTime={new Date(value).toISOString()}>
			{new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" })}
		</time>
	);
}
const permissionDescriptions: Record<string, string> = {
	"account:read": "Read the permitted account data",
	"transactions:prepare": "Prepare transactions for review",
};
function Values({
	values,
	permissions = false,
}: {
	values: readonly string[];
	permissions?: boolean;
}) {
	return values.length ? (
		<ul {...stylex.props(s.values)}>
			{values.map((value) => (
				<li key={value}>
					<span>{value}</span>
					{permissions && permissionDescriptions[value] && (
						<p {...stylex.props(s.copy)}>{permissionDescriptions[value]}</p>
					)}
				</li>
			))}
		</ul>
	) : (
		<span>None</span>
	);
}
function Grant({ grant }: { grant: AccountGrant }) {
	return (
		<li {...stylex.props(s.panel)}>
			<div {...stylex.props(s.row)}>
				<h3 {...stylex.props(s.heading)}>{grant.agent.name}</h3>
				<span>{statusLabels[grant.status]}</span>
			</div>
			<dl {...stylex.props(s.details)}>
				<div {...stylex.props(s.field)}>
					<dt {...stylex.props(s.label)}>Application</dt>
					<dd {...stylex.props(s.value)}>
						{grant.app.name ?? "Unregistered application"} · {grant.app.id}
					</dd>
				</div>
				<div {...stylex.props(s.field)}>
					<dt {...stylex.props(s.label)}>Agent ID</dt>
					<dd {...stylex.props(s.value)}>{grant.agent.id}</dd>
				</div>
				<div {...stylex.props(s.field)}>
					<dt {...stylex.props(s.label)}>Permissions</dt>
					<dd {...stylex.props(s.value)}>
						<Values values={grant.policy.scopes} permissions />
					</dd>
				</div>
				<div {...stylex.props(s.field)}>
					<dt {...stylex.props(s.label)}>Resources</dt>
					<dd {...stylex.props(s.value)}>
						<Values values={grant.policy.resources} />
					</dd>
				</div>
				<div {...stylex.props(s.field)}>
					<dt {...stylex.props(s.label)}>Data fields</dt>
					<dd {...stylex.props(s.value)}>
						<Values values={grant.policy.dataFields} />
					</dd>
				</div>
				<div {...stylex.props(s.field)}>
					<dt {...stylex.props(s.label)}>Granted</dt>
					<dd {...stylex.props(s.value)}>
						<Timestamp value={grant.issuedAt} />
					</dd>
				</div>
				<div {...stylex.props(s.field)}>
					<dt {...stylex.props(s.label)}>Expires</dt>
					<dd {...stylex.props(s.value)}>
						<Timestamp value={grant.expiresAt} />
					</dd>
				</div>
				{grant.revokedAt !== undefined && (
					<div {...stylex.props(s.field)}>
						<dt {...stylex.props(s.label)}>Revoked</dt>
						<dd {...stylex.props(s.value)}>
							<Timestamp value={grant.revokedAt} />
						</dd>
					</div>
				)}
			</dl>
			<details>
				<summary {...stylex.props(s.disclosure)}>Exact grant details</summary>
				<pre {...stylex.props(s.code)}>
					{JSON.stringify(
						{
							id: grant.id,
							requestId: grant.requestId,
							subject: grant.subject,
							audience: grant.audience,
							sessionId: grant.sessionId,
							agent: grant.agent,
							policy: grant.policy,
							issuedAt: grant.issuedAt,
							expiresAt: grant.expiresAt,
							...(grant.revokedAt === undefined ? {} : { revokedAt: grant.revokedAt }),
						},
						null,
						2,
					)}
				</pre>
			</details>
		</li>
	);
}

/** Hosted identity is deliberately discovered separately from the portal's account cookie. */
export function HostedAccountGrants({
	service = accountGrantsService,
	hideUnavailable = false,
}: {
	service?: AccountGrantsService;
	hideUnavailable?: boolean;
}) {
	const [result, setResult] = useState<AccountGrantsResult | null>(null);
	const [operation, setOperation] = useState<"loading" | null>("loading");
	const pending = operation !== null;
	const [error, setError] = useState("");
	const request = useRef<AbortController | null>(null);
	useEffect(() => {
		if (result?.state !== "available") return;
		const timer = setTimeout(
			() => setResult({ state: "signed-out" }),
			Math.max(0, result.session.expiresAt - result.checkedAt),
		);
		return () => clearTimeout(timer);
	}, [result]);
	const run = useCallback(
		async (signIn: boolean) => {
			request.current?.abort();
			const controller = new AbortController();
			request.current = controller;
			setOperation("loading");
			setError("");
			setResult(null);
			try {
				const next = await service[signIn ? "signIn" : "load"]({ signal: controller.signal });
				if (!controller.signal.aborted) setResult(next);
			} catch (cause) {
				if (!controller.signal.aborted)
					setError(
						cause instanceof Error
							? cause.message
							: "Hosted approvals could not be loaded. Try again.",
					);
			} finally {
				if (!controller.signal.aborted) setOperation(null);
			}
		},
		[service],
	);
	useEffect(() => {
		void run(false);
		return () => request.current?.abort();
	}, [run]);
	const available = result?.state === "available" ? result : null;
	const active = available?.grants.filter((grant) => grant.status === "active") ?? [];
	const history = available?.grants.filter((grant) => grant.status !== "active") ?? [];
	if (hideUnavailable && (result?.state === "unavailable" || pending)) return null;
	return (
		<div {...stylex.props(s.page)}>
			<section aria-label="Hosted approval identity" {...stylex.props(s.panel)}>
				<h2 {...stylex.props(s.heading)}>Hosted approvals</h2>
				<p {...stylex.props(s.copy)}>
					Hosted approvals use a separate passkey identity. These grants belong to the hosted
					identity shown below. Sign in with its passkey to switch identities.
				</p>
				{available && (
					<>
						<p {...stylex.props(s.copy)}>Hosted identity: {available.session.subject}</p>
						<p {...stylex.props(s.copy)}>
							Status checked <Timestamp value={available.checkedAt} />.
						</p>
					</>
				)}
				{result?.state === "signed-out" && (
					<p role="status" {...stylex.props(s.copy)}>
						Sign in to hosted approvals to view grant history. Your account sign-in does not link
						these identities.
					</p>
				)}
				{result?.state === "unavailable" && (
					<p role="status" {...stylex.props(s.copy)}>
						Hosted grant history is unavailable. The hosted approval service must be configured on
						this host.
					</p>
				)}
				{pending && (
					<p role="status" {...stylex.props(s.copy)}>
						Loading hosted approvals…
					</p>
				)}
				{error && <p role="alert">{error}</p>}
				<div {...stylex.props(s.actions)}>
					<VegakeyButton variant="secondary" disabled={pending} onClick={() => void run(false)}>
						{available ? "Refresh grants" : "Load hosted grants"}
					</VegakeyButton>
					<VegakeyButton variant="secondary" disabled={pending} onClick={() => void run(true)}>
						Sign in to hosted approvals
					</VegakeyButton>
				</div>
			</section>
			{available && (
				<>
					<section aria-labelledby="active-grants-heading" {...stylex.props(s.intro)}>
						<h2 id="active-grants-heading" {...stylex.props(s.heading)}>
							Active grants
						</h2>
						{active.length ? (
							<ul {...stylex.props(s.list)}>
								{active.map((grant) => (
									<Grant key={grant.id} grant={grant} />
								))}
							</ul>
						) : (
							<p {...stylex.props(s.copy)}>No active hosted grants for this identity.</p>
						)}
					</section>
					<section aria-labelledby="historical-grants-heading" {...stylex.props(s.intro)}>
						<h2 id="historical-grants-heading" {...stylex.props(s.heading)}>
							Grant history
						</h2>
						{history.length ? (
							<ul {...stylex.props(s.list)}>
								{history.map((grant) => (
									<Grant key={grant.id} grant={grant} />
								))}
							</ul>
						) : (
							<p {...stylex.props(s.copy)}>
								No historical hosted grants are retained for this identity.
							</p>
						)}
					</section>
				</>
			)}
		</div>
	);
}

export function AccountGrants({
	user,
	children,
}: {
	user: VegakeyEmailUser;
	children?: ReactNode;
}) {
	return <ProgramAccountGrants user={user} listHeader={children} />;
}
