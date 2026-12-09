import * as stylex from "@stylexjs/stylex";
import { GrantsIcon } from "@vegakey/design-system/icons";
import { VegakeyButton, VegakeySkeletonRow } from "@vegakey/design-system/react";
import type { VegakeyEmailUser } from "@vegakey/widget";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { grantsStyles as s } from "./account-grants.stylex";
import { approvalsStyles as table } from "./account-approvals.stylex";
import { approvalDate } from "./account-approval-format";
import { AmicroApprovalArrow } from "./amicro/approval-arrow";
import { ProgramAccountGrantDetails } from "./ProgramAccountGrantDetails";
import { useGrantRevocation } from "./use-grant-revocation";
import { grantSigningLabel, modes } from "./program-grant-format";
import { GrantStatusChip } from "./GrantStatusChip";
import { getProgramGrantsSnapshot, cacheProgramGrantsSnapshot } from "./program-grants-cache";
import {
	programGrantsService,
	type ProgramGrant,
	type ProgramGrantsResult,
	type ProgramGrantsService,
} from "./program-grants-service";

function Expiry({ seconds }: { seconds: bigint }) {
	const millis = seconds * 1000n;
	return millis <= 8640000000000000n ? (
		<time dateTime={new Date(Number(millis)).toISOString()}>{approvalDate(Number(millis))}</time>
	) : (
		<span>{seconds.toString()} Unix seconds</span>
	);
}

function GrantRow({
	grant,
	onOpen,
	onRevoke,
	pendingAddress,
}: {
	grant: ProgramGrant;
	onOpen: (button: HTMLButtonElement) => void;
	onRevoke?: ((grant: ProgramGrant) => void) | undefined;
	pendingAddress: string | null;
}) {
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const opener = useRef<HTMLButtonElement>(null);
	return (
		<tr
			{...stylex.props(table.row)}
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onFocusCapture={() => setFocused(true)}
			onBlurCapture={() => setFocused(false)}
			onClick={() => {
				if (opener.current) onOpen(opener.current);
			}}
		>
			<th scope="row" {...stylex.props(table.cell, table.approval)}>
				{modes[grant.policy.mode]}
			</th>

			<td {...stylex.props(table.cell)}>{grantSigningLabel(grant)}</td>
			<td {...stylex.props(table.cell)}>
				<GrantStatusChip status={grant.status} />
			</td>
			<td {...stylex.props(table.cell, table.date)}>
				{grant.createdAt != null ? (
					<time dateTime={new Date(grant.createdAt).toISOString()}>
						{approvalDate(grant.createdAt)}
					</time>
				) : (
					<span title="Creation time unavailable" aria-label="Creation time unavailable">
						—
					</span>
				)}
			</td>
			<td {...stylex.props(table.cell, table.date)}>
				<Expiry seconds={grant.policy.validUntil} />
			</td>
			<td {...stylex.props(table.actionCell)}>
				<div {...stylex.props(s.grantActions)}>
					{onRevoke && grant.status !== "revoked" && (
						<VegakeyButton
							variant="secondary"
							aria-label={`Revoke grant ${grant.grantId} with passkey`}
							aria-busy={pendingAddress === grant.policyAddress}
							disabled={pendingAddress !== null}
							onClick={(event) => {
								event.stopPropagation();
								onRevoke(grant);
							}}
						>
							{pendingAddress === grant.policyAddress ? "Revoking…" : "Revoke"}
						</VegakeyButton>
					)}
					<button
						ref={opener}
						type="button"
						aria-label={`View grant ${grant.grantId}`}
						{...stylex.props(table.openButton)}
						onClick={(event) => {
							event.stopPropagation();
							onOpen(event.currentTarget);
						}}
					>
						<AmicroApprovalArrow revealed={hovered || focused} focused={focused} />
					</button>
				</div>
			</td>
		</tr>
	);
}

function GrantColumns() {
	return (
		<colgroup>
			<col style={{ width: 208 }} />
			<col style={{ width: 128 }} />
			<col style={{ width: 176 }} />
			<col style={{ width: 224 }} />
			<col style={{ width: 224 }} />
			<col style={{ width: 176 }} />
		</colgroup>
	);
}
function GrantHead() {
	return (
		<thead>
			<tr>
				{["Permissions", "Signing", "Status", "Created", "Expires"].map((label) => (
					<th key={label} scope="col" {...stylex.props(table.heading)}>
						{label}
					</th>
				))}
				<th scope="col" aria-label="Grant actions" {...stylex.props(table.heading)} />
			</tr>
		</thead>
	);
}
export function ProgramGrantsSkeleton() {
	return (
		<div role="status" aria-label="Loading on-chain grants" {...stylex.props(table.surface)}>
			<div {...stylex.props(table.scroll)}>
				<table aria-hidden="true" {...stylex.props(table.table, table.grantsTable)}>
					<GrantColumns />
					<GrantHead />
					<tbody>
						{[0, 1, 2].map((row) => (
							<tr key={row} {...stylex.props(table.skeletonRow)}>
								{[0, 1, 2, 3, 4, 5].map((column) => (
									<td key={column} {...stylex.props(table.cell)}>
										<VegakeySkeletonRow style={table.skeletonBar} />
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

/** An identity change remounts the reader so no previous account snapshot can appear. */
export function ProgramAccountGrants({
	user,
	service = programGrantsService,
	listHeader,
}: {
	user: VegakeyEmailUser;
	service?: ProgramGrantsService;
	listHeader?: ReactNode;
}) {
	return (
		<ProgramGrantsReader
			key={user.id ?? user.email}
			user={user}
			service={service}
			listHeader={listHeader}
		/>
	);
}
function ProgramGrantsReader({
	user,
	service,
	listHeader,
}: {
	user: VegakeyEmailUser;
	service: ProgramGrantsService;
	listHeader?: ReactNode;
}) {
	const [read, setRead] = useState<{
		service: ProgramGrantsService;
		user: VegakeyEmailUser;
		result?: ProgramGrantsResult | undefined;
		error?: string;
	} | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [selection, setSelection] = useState<{
		id: string;
		service: ProgramGrantsService;
		user: VegakeyEmailUser;
	} | null>(null);
	const returnFocus = useRef<HTMLButtonElement | null>(null);
	const readRequest = useRef<AbortController | undefined>(undefined);
	const minimumSlot = useRef(0n);
	useEffect(() => {
		minimumSlot.current = 0n;
	}, [service, user]);
	const revocation = useGrantRevocation({
		service,
		user,
		onStart: () => readRequest.current?.abort(),
		onRevoked: (result) => {
			if (result.state === "available") minimumSlot.current = BigInt(result.observedSlot);
			setRead({ service, user, result });
		},
	});
	const current = read?.service === service && read.user === user ? read : null;
	const cached = getProgramGrantsSnapshot(service, user);
	const loading = !current && !cached;
	useEffect(() => {
		let controller: AbortController | undefined;
		let disposed = false;
		let queued = false;
		const refresh = () => {
			if (revocation.operation.current) return;
			controller?.abort();
			const request = new AbortController();
			controller = request;
			readRequest.current = request;
			void service
				.load({ expectedIdentity: user, signal: request.signal })
				.then(
					(result) => {
						if (disposed || request.signal.aborted) return;
						if (result.state === "available" && BigInt(result.observedSlot) < minimumSlot.current)
							return;
						cacheProgramGrantsSnapshot(service, user, result);
						setRead({ service, user, result });
					},
					(cause: unknown) => {
						if (disposed || request.signal.aborted) return;
						setRead((previous) => ({
							service,
							user,
							result:
								previous?.service === service && previous.user === user
									? previous.result
									: getProgramGrantsSnapshot(service, user),
							error:
								cause instanceof Error
									? cause.message
									: "On-chain permissions are unavailable. Try again.",
						}));
					},
				)
				.finally(() => {
					if (controller === request) controller = undefined;
				});
		};
		const refreshVisible = () => {
			if (queued || document.visibilityState !== "visible") return;
			queued = true;
			// Returning to a tab often emits both visibilitychange and focus.
			queueMicrotask(() => {
				queued = false;
				if (!disposed && document.visibilityState === "visible") refresh();
			});
		};
		refresh();
		window.addEventListener("focus", refreshVisible);
		window.addEventListener("pageshow", refreshVisible);
		document.addEventListener("visibilitychange", refreshVisible);
		const interval = window.setInterval(() => {
			if (!controller) refreshVisible();
		}, 15_000);
		return () => {
			disposed = true;
			controller?.abort();
			window.clearInterval(interval);
			window.removeEventListener("focus", refreshVisible);
			window.removeEventListener("pageshow", refreshVisible);
			document.removeEventListener("visibilitychange", refreshVisible);
		};
	}, [service, user, attempt, revocation.operation]);
	const result = current?.result ?? cached;
	const selected =
		result?.state === "available" && selection?.service === service && selection.user === user
			? result.grants.find((grant) => grant.policyAddress === selection.id)
			: undefined;
	return (
		<div {...stylex.props(s.page)}>
			{listHeader && <div hidden={!!selected}>{listHeader}</div>}
			<section aria-label="On-chain grants" {...stylex.props(s.intro)}>
				{current?.error && (
					<div>
						<VegakeyButton
							variant="secondary"
							onClick={() => {
								setRead(null);
								setSelection(null);
								setAttempt((value) => value + 1);
							}}
						>
							Try again
						</VegakeyButton>
					</div>
				)}
				{loading && <ProgramGrantsSkeleton />}
				{current?.error && <p role="alert">{current.error}</p>}
				{result?.state === "unbound" && (
					<p role="status" {...stylex.props(s.copy)}>
						This account has no wallet binding. Finish wallet setup to read on-chain permissions.
					</p>
				)}
				{result?.state === "pending" && (
					<p role="status" {...stylex.props(s.copy)}>
						Wallet setup is pending. Permissions will be available after setup finishes.
					</p>
				)}
				{result?.state === "available" && (
					<>
						{selected && (
							<ProgramAccountGrantDetails
								key={selected.policyAddress}
								grant={selected}
								onRevoke={
									service.revoke
										? () => {
												void revocation.revoke(selected);
											}
										: undefined
								}
								pendingAddress={revocation.pendingAddress}
								onBack={() => {
									setSelection(null);
									requestAnimationFrame(() => returnFocus.current?.focus({ preventScroll: true }));
								}}
							/>
						)}
						<div hidden={!!selected} {...stylex.props(table.surface, table.grantsSurface)}>
							<div
								role="region"
								aria-label="On-chain grants table"
								tabIndex={0}
								{...stylex.props(table.scroll)}
							>
								<table
									aria-label="On-chain permissions"
									{...stylex.props(table.table, table.grantsTable)}
								>
									<GrantColumns />
									<GrantHead />
									<tbody>
										{result.grants.length === 0 && (
											<tr>
												<td colSpan={6} {...stylex.props(table.cell, table.emptyCell)}>
													<div {...stylex.props(table.emptyMessage)}>
														<span {...stylex.props(table.emptyIcon)}>
															<GrantsIcon size={24} />
														</span>
														<div {...stylex.props(table.emptyCopy)}>
															<h2 {...stylex.props(table.emptyTitle)}>No grants yet</h2>
															<p {...stylex.props(table.emptyDescription)}>
																Permissions you grant to apps and agents will appear here.
															</p>
														</div>
													</div>
												</td>
											</tr>
										)}
										{result.grants.map((grant) => (
											<GrantRow
												key={grant.policyAddress}
												grant={grant}
												onRevoke={
													service.revoke
														? (target) => {
																void revocation.revoke(target);
															}
														: undefined
												}
												pendingAddress={revocation.pendingAddress}
												onOpen={(button) => {
													returnFocus.current = button;
													setSelection({ id: grant.policyAddress, service, user });
												}}
											/>
										))}
									</tbody>
								</table>
							</div>
						</div>
					</>
				)}
			</section>
		</div>
	);
}
