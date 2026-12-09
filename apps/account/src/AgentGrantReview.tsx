import * as stylex from "@stylexjs/stylex";
import { VegakeyButton } from "@vegakey/design-system/react";
import { decodePasskeyWalletPermissionPolicy } from "@vegakey/sdk/passkey-wallet";
import { grantBytes, type AgentKeyRequest } from "./agent-grant-service";
import { programAddressText } from "./program-grants-service";
import { grantsStyles as s } from "./account-grants.stylex";
import { portalStyles as portal } from "./account-portal.stylex";
import { agentGrantStyles as a } from "./agent-grant.stylex";

export function AgentGrantSummary({ policyBase64 }: { policyBase64: string }) {
	const policy = decodePasskeyWalletPermissionPolicy(grantBytes(policyBase64));
	return (
		<dl {...stylex.props(s.details)}>
			{policy.mode === "direct-transfers" && (
				<>
					<div {...stylex.props(s.field)}>
						<dt {...stylex.props(s.label)}>SOL budget</dt>
						<dd {...stylex.props(s.value)}>
							{policy.nativeSol.kind === "capped"
								? `${policy.nativeSol.total / 1000000000n}.${(policy.nativeSol.total % 1000000000n).toString().padStart(9, "0").replace(/0+$/, "") || "0"} SOL`
								: policy.nativeSol.kind === "unlimited"
									? "No SOL spending cap"
									: "None"}
						</dd>
					</div>
					<div {...stylex.props(s.field)}>
						<dt {...stylex.props(s.label)}>Token access</dt>
						<dd {...stylex.props(s.value)}>
							{policy.tokens.kind === "none"
								? "None"
								: policy.tokens.kind === "all-supported"
									? `All supported tokens · ${policy.tokens.programs.join(" / ")} · No token spending cap`
									: policy.tokens.rules
											.map(
												(rule) =>
													`${programAddressText(rule.mint)} · ${rule.program} · ${rule.totalRawAmount === undefined ? "No token spending cap" : `${rule.totalRawAmount.toString()} base units total`}`,
											)
											.join("\n")}
						</dd>
					</div>
					{policy.tokens.kind !== "none" && (
						<div {...stylex.props(s.field)}>
							<dt {...stylex.props(s.label)}>Token-2022 support</dt>
							<dd {...stylex.props(s.value)}>
								{
									["Disabled", "Basic tokens", "Basic and metadata tokens"][
										policy.tokens.token2022Profile
									]
								}
							</dd>
						</div>
					)}
					<div {...stylex.props(s.field)}>
						<dt {...stylex.props(s.label)}>Recipient</dt>
						<dd {...stylex.props(s.value)}>
							{policy.recipients.kind === "owners"
								? policy.recipients.addresses.map(programAddressText).join("\n")
								: "Any recipient"}
						</dd>
					</div>
				</>
			)}
			{policy.mode === "trusted-programs" && (
				<>
					<div {...stylex.props(s.field)}>
						<dt {...stylex.props(s.label)}>Allowed program and instruction prefix</dt>
						<dd {...stylex.props(s.value)}>
							{policy.rules
								.map(
									(rule) =>
										`${programAddressText(rule.program)}\n${Array.from(rule.instructionPrefix, (byte) => byte.toString(16).padStart(2, "0")).join("")}`,
								)
								.join("\n")}
						</dd>
					</div>
					<div {...stylex.props(s.field)}>
						<dt {...stylex.props(s.label)}>Spending limit</dt>
						<dd {...stylex.props(s.value, a.status)}>
							This program access has no spending cap. The agent can spend wallet assets through
							these instructions.
						</dd>
					</div>
				</>
			)}
			<div {...stylex.props(s.field)}>
				<dt {...stylex.props(s.label)}>Starts</dt>
				<dd {...stylex.props(s.value)}>{policyDate(policy.validFrom)}</dd>
			</div>
			<div {...stylex.props(s.field)}>
				<dt {...stylex.props(s.label)}>Transaction limit</dt>
				<dd {...stylex.props(s.value)}>{policy.maxTransactions.toString()} transactions</dd>
			</div>
			<div {...stylex.props(s.field)}>
				<dt {...stylex.props(s.label)}>Expires</dt>
				<dd {...stylex.props(s.value)}>{policyDate(policy.validUntil)}</dd>
			</div>
		</dl>
	);
}
function policyDate(seconds: bigint) {
	const date = new Date(Number(seconds) * 1000);
	return Number.isFinite(date.getTime()) ? (
		<time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
	) : (
		`${seconds.toString()} Unix seconds`
	);
}
export type AgentGrantReviewState = {
	agent: AgentKeyRequest;
	policyBase64: string;
	network: string;
	vault: string;
};

export function AgentGrantReview({
	review,
	pending,
	acknowledged,
	onAcknowledgedChange,
	onApprove,
	onEdit,
}: {
	review: AgentGrantReviewState;
	pending: boolean;
	acknowledged: boolean;
	onAcknowledgedChange: (value: boolean) => void;
	onApprove: () => void;
	onEdit: () => void;
}) {
	const policy = decodePasskeyWalletPermissionPolicy(grantBytes(review.policyBase64));
	const isProgram = policy.mode === "trusted-programs";
	const uncapped =
		isProgram ||
		(policy.mode === "direct-transfers" &&
			(policy.nativeSol.kind === "unlimited" ||
				policy.tokens.kind === "all-supported" ||
				(policy.tokens.kind === "exact" &&
					policy.tokens.rules.some((rule) => rule.totalRawAmount === undefined))));
	return (
		<>
			<p {...stylex.props(s.copy)}>
				Give {review.agent.name} access to this wallet on {review.network}. Approve with your main
				passkey.
			</p>
			<p {...stylex.props(a.key)}>Wallet: {review.vault}</p>
			<p {...stylex.props(a.key)}>Agent key: {review.agent.publicKey}</p>
			<p {...stylex.props(s.copy)}>
				The name comes from the agent’s request. Check the key against the request on its device.
			</p>
			<AgentGrantSummary policyBase64={review.policyBase64} />
			{uncapped && (
				<label {...stylex.props(a.checkbox)}>
					<input
						type="checkbox"
						checked={acknowledged}
						onChange={(event) => onAcknowledgedChange(event.target.checked)}
						{...stylex.props(a.check)}
					/>
					{isProgram
						? "I understand this program access has no spending cap."
						: "I understand this access includes uncapped spending."}
				</label>
			)}
			<div {...stylex.props(s.actions)}>
				<VegakeyButton
					disabled={pending || (uncapped && !acknowledged)}
					xstyle={[portal.button, portal.primary]}
					onClick={onApprove}
				>
					{pending ? "Confirming grant…" : "Approve with passkey"}
				</VegakeyButton>
				<VegakeyButton
					variant="secondary"
					disabled={pending}
					xstyle={[portal.button, portal.secondary]}
					onClick={onEdit}
				>
					Edit permissions
				</VegakeyButton>
			</div>
		</>
	);
}
