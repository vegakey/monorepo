import * as stylex from "@stylexjs/stylex";
import { ArrowLeftIcon, ChevronDownIcon } from "@vegakey/design-system/icons";
import { VegakeyButton, highlightVegakeyCode } from "@vegakey/design-system/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { grantsStyles as s } from "./account-grants.stylex";
import { approvalsStyles as table } from "./account-approvals.stylex";
import { approvalDate } from "./account-approval-format";
import { grantDetailsStyles as details } from "./program-account-grant-details.stylex";
import { programAddressText, type ProgramGrant } from "./program-grants-service";

import { grantSigningLabel, modes } from "./program-grant-format";
import { GrantStatusChip } from "./GrantStatusChip";
import { formatBaseUnits, formatGrantAmount, formatGrantSol } from "./grant-amount-format";
function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<tr {...stylex.props(details.row)}>
			<th scope="row" {...stylex.props(details.label)}>
				{label}
			</th>
			<td {...stylex.props(details.value)}>{children}</td>
		</tr>
	);
}
function TokenAmount({ amount, decimals }: { amount: string | bigint; decimals: number | null }) {
	return decimals === null ? (
		<span>{formatBaseUnits(amount)} base units</span>
	) : (
		<span title={`${formatBaseUnits(amount)} token base units · ${decimals} decimals`}>
			{formatGrantAmount(amount, decimals, "tokens")}
		</span>
	);
}
function count(value: string | null): string {
	return value === null ? "Unlimited" : value === "0" ? "0 (exhausted)" : value;
}
export function ChainTime({ seconds }: { seconds: bigint }) {
	const millis = seconds * 1000n;
	if (millis < -8640000000000000n || millis > 8640000000000000n) {
		return <span title={`${seconds} Unix seconds`}>Date unavailable</span>;
	}
	const date = new Date(Number(millis));
	return <time dateTime={date.toISOString()}>{approvalDate(date.getTime())}</time>;
}
export function ProgramAccountGrantDetails({
	grant,
	onBack,
	onRevoke,
	pendingAddress,
}: {
	grant: ProgramGrant;
	onBack: () => void;
	onRevoke?: (() => void) | undefined;
	pendingAddress?: string | null;
}) {
	const titleId = useId();
	const [expanded, setExpanded] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		heading.current?.focus();
	}, []);
	const policy = grant.policy;
	return (
		<section aria-label="Grant details" {...stylex.props(table.detailPage)}>
			<div>
				<VegakeyButton variant="secondary" onClick={onBack}>
					<ArrowLeftIcon size={16} />
					Back to grants
				</VegakeyButton>
			</div>
			<article aria-labelledby={titleId} {...stylex.props(s.panel, table.detailCard, details.card)}>
				<header {...stylex.props(details.header)}>
					<div {...stylex.props(s.row)}>
						<h3
							id={titleId}
							ref={heading}
							tabIndex={-1}
							{...stylex.props(s.heading, table.detailTitle)}
						>
							Grant permissions
						</h3>
						{onRevoke && grant.status !== "revoked" && (
							<VegakeyButton
								variant="secondary"
								aria-busy={pendingAddress === grant.policyAddress}
								disabled={pendingAddress != null}
								onClick={onRevoke}
							>
								{pendingAddress === grant.policyAddress ? "Revoking…" : "Revoke with passkey"}
							</VegakeyButton>
						)}
					</div>
				</header>
				<table aria-label="Grant permissions" {...stylex.props(details.table)}>
					<tbody>
						<Field label="Status">
							<GrantStatusChip status={grant.status} />
						</Field>
						<Field label={grant.authorityKind === "native" ? "Authority address" : "Delegate"}>
							{grant.authorityKind === "native" ? grant.authorityAddress : grant.signerAddress}
						</Field>
						<Field label={grant.authorityKind === "native" ? "Signing" : "Algorithm"}>
							{grantSigningLabel(grant)}
						</Field>
						<Field label="Permission mode">{modes[policy.mode]}</Field>
						<Field label="Created">
							{grant.createdAt != null ? (
								<time dateTime={new Date(grant.createdAt).toISOString()}>
									{approvalDate(grant.createdAt)}
								</time>
							) : (
								<span title="Creation time unavailable">—</span>
							)}
						</Field>
						<Field label="Starts">
							<ChainTime seconds={policy.validFrom} />
						</Field>
						<Field label="Expires">
							<ChainTime seconds={policy.validUntil} />
						</Field>
						<Field label="Policy version">{policy.version}</Field>
						<Field label="Transactions remaining">{count(grant.remainingTransactions)}</Field>
						{policy.mode === "direct-transfers" ? (
							<>
								{policy.nativeSol.kind !== "deny" && (
									<Field label="SOL spending limit">
										{policy.nativeSol.kind === "unlimited" ? (
											"Unlimited"
										) : (
											<span
												title={`${formatBaseUnits(grant.remainingNative)} lamports remaining of ${formatBaseUnits(policy.nativeSol.total)} lamports`}
											>
												{formatGrantSol(grant.remainingNative)} remaining of{" "}
												{formatGrantSol(policy.nativeSol.total)}
											</span>
										)}
									</Field>
								)}
								{policy.tokens.kind !== "none" && (
									<Field label="Token selector">
										<div {...stylex.props(details.tokens)}>
											<div
												role="region"
												aria-label="Token selector table"
												tabIndex={0}
												{...stylex.props(details.scroll)}
											>
												<table aria-label="Token selector" {...stylex.props(details.tokenTable)}>
													<thead>
														<tr>
															<th scope="col" {...stylex.props(details.tokenHeading)}>
																Program
															</th>
															<th scope="col" {...stylex.props(details.tokenHeading, details.mint)}>
																Mint
															</th>
															<th scope="col" {...stylex.props(details.tokenHeading)}>
																Remaining
															</th>
															<th scope="col" {...stylex.props(details.tokenHeading)}>
																Spending limit
															</th>
														</tr>
													</thead>
													<tbody>
														{policy.tokens.kind === "all-supported"
															? policy.tokens.programs.map((program) => (
																	<tr key={program} {...stylex.props(details.row)}>
																		<td {...stylex.props(details.tokenCell)}>{program}</td>
																		<td {...stylex.props(details.tokenCell)}>
																			All supported mints
																		</td>
																		<td {...stylex.props(details.tokenCell)}>Unlimited</td>
																		<td {...stylex.props(details.tokenCell)}>Unlimited</td>
																	</tr>
																))
															: policy.tokens.rules.map((rule, index) => (
																	<tr
																		key={`${rule.program}:${programAddressText(rule.mint)}`}
																		{...stylex.props(details.row)}
																	>
																		<td {...stylex.props(details.tokenCell)}>{rule.program}</td>
																		<td {...stylex.props(details.tokenCell)}>
																			{programAddressText(rule.mint)}
																		</td>
																		<td {...stylex.props(details.tokenCell)}>
																			{rule.totalRawAmount === undefined ? (
																				"Unlimited"
																			) : (
																				<TokenAmount
																					amount={grant.remainingTokens[index]!}
																					decimals={grant.tokenDecimals?.[index] ?? null}
																				/>
																			)}
																		</td>
																		<td {...stylex.props(details.tokenCell)}>
																			{rule.totalRawAmount === undefined ? (
																				"Unlimited"
																			) : (
																				<TokenAmount
																					amount={rule.totalRawAmount}
																					decimals={grant.tokenDecimals?.[index] ?? null}
																				/>
																			)}
																		</td>
																	</tr>
																))}
													</tbody>
												</table>
											</div>
											{policy.tokens.kind === "exact" &&
												policy.tokens.rules.some(
													(rule, index) =>
														rule.totalRawAmount !== undefined &&
														grant.tokenDecimals?.[index] == null,
												) && (
													<p {...stylex.props(details.note)}>
														Token decimals unavailable. Amounts marked “base units” use the token’s
														smallest unit.
													</p>
												)}
											{policy.tokens.kind === "all-supported" && (
												<p {...stylex.props(details.note)}>
													Wrapped SOL requires an explicit mint rule.
												</p>
											)}
										</div>
									</Field>
								)}
								<Field label="Recipient owners">
									{policy.recipients.kind === "any" ? (
										"Any owner"
									) : (
										<ul {...stylex.props(s.values)}>
											{policy.recipients.addresses.map((owner) => (
												<li key={programAddressText(owner)}>{programAddressText(owner)}</li>
											))}
										</ul>
									)}
								</Field>
							</>
						) : (
							<>
								<Field label="Financial cap">No financial cap</Field>
								{policy.mode === "trusted-programs" ? (
									<Field label="Trusted program rules">
										<ul {...stylex.props(s.values)}>
											{policy.rules.map((rule) => {
												const prefix = Array.from(rule.instructionPrefix, (byte) =>
													byte.toString(16).padStart(2, "0"),
												).join("");
												return (
													<li key={`${programAddressText(rule.program)}:${prefix}`}>
														Program {programAddressText(rule.program)} · Instruction prefix{" "}
														{prefix ? `0x${prefix}` : "Any instruction"}
													</li>
												);
											})}
										</ul>
									</Field>
								) : null}
								<Field label="Authority">
									{policy.mode === "trusted-programs"
										? "Vault signing for matching programs and instruction prefixes. Nested calls and lasting approvals have no financial cap."
										: "Full spending execution with vault signing authority. Lasting approvals can survive expiry or revocation."}
								</Field>
							</>
						)}
					</tbody>
				</table>
				<details
					onToggle={(event) => setExpanded(event.currentTarget.open)}
					{...stylex.props(details.disclosure)}
				>
					<summary {...stylex.props(details.summary)}>
						Exact permission details
						<ChevronDownIcon
							size={16}
							{...stylex.props(details.chevron, expanded && details.expandedChevron)}
						/>
					</summary>
					<pre {...stylex.props(details.code)}>
						<code>
							{highlightVegakeyCode(JSON.stringify({ ...grant, policy: undefined }, null, 2))}
						</code>
					</pre>
				</details>
			</article>
		</section>
	);
}
