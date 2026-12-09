import { VegakeyButton, VegakeyInlineMessage } from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { approvalStyles as s } from "./approval.stylex";
import { displayVegakeyApprovalText } from "./approval-text";

const expiryFormatter = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeStyle: "long",
});

export type VegakeyApprovalReviewContent =
	| { kind: "message"; message: string; purpose: string }
	| {
			kind: "action";
			type: string;
			resource: string;
			parameters: unknown;
			description?: string | undefined;
	  }
	| { kind: "grant"; agent: { id: string; name: string; publicKey: unknown }; policy: unknown };

export interface VegakeyApprovalReviewProps {
	/** These facts must come from the trusted account service, never URL display parameters. */
	appName: string;
	requestingOrigin: string;
	subject: string;
	expiresAt: number;
	context?: { wallet: string; network: string } | undefined;
	content: VegakeyApprovalReviewContent;
	signedRequest?: unknown;
	busy?: boolean;
	error?: string | undefined;
	onApprove(): void;
	onDeny(): void;
}

/** Review only. The trusted host starts and verifies a fresh assertion after Approve. */
export function VegakeyApprovalReview({
	appName,
	requestingOrigin,
	subject,
	expiresAt,
	context,
	content,
	signedRequest,
	busy = false,
	error,
	onApprove,
	onDeny,
}: VegakeyApprovalReviewProps) {
	const expiry = expiryFormatter.format(expiresAt);
	const title =
		content.kind === "message"
			? "Sign this message"
			: content.kind === "grant"
				? "Allow agent access"
				: "Approve this action";
	const payload =
		content.kind === "message"
			? content.message
			: JSON.stringify(
					content.kind === "grant"
						? { agent: content.agent, policy: content.policy }
						: content.parameters,
					null,
					2,
				);
	return (
		<section {...stylex.props(s.card)} aria-label={title} aria-busy={busy}>
			<header {...stylex.props(s.intro)}>
				<p {...stylex.props(s.muted)}>{displayVegakeyApprovalText(appName)}</p>
				<h1 {...stylex.props(s.title)}>{title}</h1>
				<p {...stylex.props(s.muted)}>{requestingOrigin}</p>
				{content.kind === "action" && content.description ? (
					<p {...stylex.props(s.value)}>{displayVegakeyApprovalText(content.description)}</p>
				) : null}
			</header>
			<dl {...stylex.props(s.panel)}>
				<div {...stylex.props(s.row)}>
					<dt {...stylex.props(s.label)}>Account</dt>
					<dd {...stylex.props(s.value)}>{subject}</dd>
				</div>
				{context ? (
					<>
						<div {...stylex.props(s.row)}>
							<dt {...stylex.props(s.label)}>Wallet</dt>
							<dd {...stylex.props(s.value)}>{displayVegakeyApprovalText(context.wallet)}</dd>
						</div>
						<div {...stylex.props(s.row)}>
							<dt {...stylex.props(s.label)}>Network</dt>
							<dd {...stylex.props(s.value)}>{displayVegakeyApprovalText(context.network)}</dd>
						</div>
					</>
				) : null}
				{content.kind === "message" ? (
					<div {...stylex.props(s.row)}>
						<dt {...stylex.props(s.label)}>Purpose</dt>
						<dd {...stylex.props(s.value)}>{displayVegakeyApprovalText(content.purpose)}</dd>
					</div>
				) : null}
				{content.kind === "action" ? (
					<>
						<div {...stylex.props(s.row)}>
							<dt {...stylex.props(s.label)}>Action</dt>
							<dd {...stylex.props(s.value)}>{displayVegakeyApprovalText(content.type)}</dd>
						</div>
						<div {...stylex.props(s.row)}>
							<dt {...stylex.props(s.label)}>Resource</dt>
							<dd {...stylex.props(s.value)}>{displayVegakeyApprovalText(content.resource)}</dd>
						</div>
					</>
				) : null}
				{content.kind === "grant" ? (
					<div {...stylex.props(s.row)}>
						<dt {...stylex.props(s.label)}>Agent</dt>
						<dd {...stylex.props(s.value)}>
							{displayVegakeyApprovalText(content.agent.name)} (
							{displayVegakeyApprovalText(content.agent.id)})
						</dd>
					</div>
				) : null}
				<div {...stylex.props(s.row)}>
					<dt {...stylex.props(s.label)}>Expires</dt>
					<dd {...stylex.props(s.value)}>{expiry}</dd>
				</div>
			</dl>
			<div {...stylex.props(s.panel)}>
				<pre {...stylex.props(s.payload)}>{displayVegakeyApprovalText(payload ?? "")}</pre>
			</div>
			{signedRequest === undefined ? null : (
				<details {...stylex.props(s.panel)}>
					<summary {...stylex.props(s.label)}>Full signed request</summary>
					<pre {...stylex.props(s.payload)}>
						{displayVegakeyApprovalText(JSON.stringify(signedRequest, null, 2))}
					</pre>
				</details>
			)}
			<p {...stylex.props(s.muted)}>
				{content.kind === "grant"
					? "This access ends when your session expires. You can revoke it at any time."
					: "This approves this request once. Future requests need your approval."}
			</p>
			{error ? (
				<VegakeyInlineMessage role="alert" tone="error">
					{error}
				</VegakeyInlineMessage>
			) : null}
			<div {...stylex.props(s.actions)}>
				<VegakeyButton variant="secondary" xstyle={s.button} disabled={busy} onClick={onDeny}>
					Deny
				</VegakeyButton>
				<VegakeyButton xstyle={s.button} disabled={busy} onClick={onApprove}>
					{busy ? "Waiting for passkey…" : "Approve"}
				</VegakeyButton>
			</div>
		</section>
	);
}
