import * as stylex from "@stylexjs/stylex";
import { AgentBotIcon } from "@vegakey/design-system/icons";
import { VegakeyButton, VegakeySkeletonRow } from "@vegakey/design-system/react";
import type { VegakeyEmailUser } from "@vegakey/widget";
import { useEffect, useState } from "react";
import { approvalsStyles as table } from "./account-approvals.stylex";
import { approvalDate } from "./account-approval-format";
import { grantsStyles as s } from "./account-grants.stylex";
import { agentTableStyles as styles } from "./agent-table.stylex";
import {
	agentListService,
	type AgentListResult,
	type AgentListService,
} from "./agent-list-service";
import { modes, statusLabels } from "./program-grant-format";
import {
	agentListCacheGeneration,
	cacheAgentListSnapshot,
	getAgentListSnapshot,
} from "./agent-list-cache";

function AgentColumns() {
	return (
		<colgroup>
			{[400, 208, 176, 224, 128].map((width, index) => (
				<col key={index} style={{ width }} />
			))}
		</colgroup>
	);
}

function AgentHead() {
	return (
		<thead>
			<tr>
				{["Agent key", "Permissions", "Status", "Expires"].map((label) => (
					<th key={label} scope="col" {...stylex.props(table.heading)}>
						{label}
					</th>
				))}
				<th scope="col" aria-label="Grant actions" {...stylex.props(table.heading)} />
			</tr>
		</thead>
	);
}

function Expiry({ seconds }: { seconds: bigint }) {
	const millis = seconds * 1000n;
	return millis <= 8640000000000000n && millis >= -8640000000000000n ? (
		<time dateTime={new Date(Number(millis)).toISOString()}>{approvalDate(Number(millis))}</time>
	) : (
		<span>{seconds.toString()} Unix seconds</span>
	);
}

/** Reads display-only agent state. Grant management remains on the Grants page. */
export function AgentTable({
	user,
	service = agentListService,
	refreshKey = 0,
}: {
	user: VegakeyEmailUser;
	service?: AgentListService;
	refreshKey?: number;
}) {
	return (
		<AgentTableReader
			key={user.id ?? user.email}
			user={user}
			service={service}
			refreshKey={refreshKey}
		/>
	);
}

function AgentTableReader({
	user,
	service,
	refreshKey,
}: {
	user: VegakeyEmailUser;
	service: AgentListService;
	refreshKey: number;
}) {
	const [attempt, setAttempt] = useState(0);
	const [read, setRead] = useState<{
		user: VegakeyEmailUser;
		service: AgentListService;
		refreshKey: number;
		attempt: number;
		result?: AgentListResult;
		error?: string;
	} | null>(null);
	const current =
		read?.user === user &&
		read.service === service &&
		read.refreshKey === refreshKey &&
		read.attempt === attempt
			? read
			: null;
	useEffect(() => {
		const controller = new AbortController();
		const generation = agentListCacheGeneration();
		void service.load({ expectedIdentity: user, signal: controller.signal }).then(
			(result) => {
				if (controller.signal.aborted || generation !== agentListCacheGeneration()) return;
				cacheAgentListSnapshot(service, user, result, generation);
				setRead({ user, service, refreshKey, attempt, result });
			},
			(cause: unknown) => {
				if (!controller.signal.aborted && generation === agentListCacheGeneration())
					setRead({
						user,
						service,
						refreshKey,
						attempt,
						error:
							cause instanceof Error
								? cause.message
								: "Connected agents are unavailable. Try again.",
					});
			},
		);
		return () => controller.abort();
	}, [user, service, refreshKey, attempt]);
	const result = current?.result;
	const cached = getAgentListSnapshot(service, user);
	const loading = !current && !cached;
	const agents =
		result?.state === "available"
			? result.agents.map(({ publicKey, grant }) => ({
					publicKey,
					policyAddress: grant.policyAddress,
					mode: grant.policy.mode,
					status: grant.status,
					validUntil: grant.policy.validUntil,
				}))
			: result
				? undefined
				: cached?.agents;
	return (
		<section aria-label="Connected agents" {...stylex.props(table.surface, table.grantsSurface)}>
			{current?.error && (
				<div {...stylex.props(styles.notice)}>
					<p role="alert" {...stylex.props(s.copy)}>
						{current.error}
					</p>
					<VegakeyButton variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
						Try again
					</VegakeyButton>
				</div>
			)}
			{result?.state === "unbound" && (
				<p role="status" {...stylex.props(s.copy, styles.notice)}>
					Finish wallet setup to view connected agents.
				</p>
			)}
			{result?.state === "pending" && (
				<p role="status" {...stylex.props(s.copy, styles.notice)}>
					Wallet setup is pending. Connected agents will be available after setup finishes.
				</p>
			)}
			{(loading || agents) && (
				<div
					role={loading ? "status" : undefined}
					aria-label={loading ? "Loading connected agents" : undefined}
				>
					<div
						role="region"
						aria-label="Connected agents table"
						tabIndex={0}
						{...stylex.props(table.scroll)}
					>
						<table
							aria-label="Connected agents"
							aria-hidden={loading || undefined}
							{...stylex.props(table.table, table.grantsTable)}
						>
							<AgentColumns />
							<AgentHead />
							<tbody>
								{loading &&
									[0, 1, 2].map((row) => (
										<tr key={row} {...stylex.props(table.skeletonRow)}>
											{[0, 1, 2, 3, 4].map((column) => (
												<td key={column} {...stylex.props(table.cell)}>
													<VegakeySkeletonRow style={table.skeletonBar} />
												</td>
											))}
										</tr>
									))}
								{agents?.length === 0 && (
									<tr>
										<td colSpan={5} {...stylex.props(table.cell, table.emptyCell)}>
											<div {...stylex.props(table.emptyMessage)}>
												<span {...stylex.props(table.emptyIcon)}>
													<AgentBotIcon size={24} />
												</span>
												<div {...stylex.props(table.emptyCopy)}>
													<h2 {...stylex.props(table.emptyTitle)}>No agents connected</h2>
													<p {...stylex.props(table.emptyDescription)}>
														Agents you connect to your wallet will appear here.
													</p>
												</div>
											</div>
										</td>
									</tr>
								)}
								{agents?.map(({ publicKey, policyAddress, mode, status, validUntil }) => (
									<tr key={policyAddress} {...stylex.props(styles.row)}>
										<th scope="row" {...stylex.props(table.cell, table.approval, styles.key)}>
											{publicKey}
										</th>
										<td {...stylex.props(table.cell)}>{modes[mode]}</td>
										<td {...stylex.props(table.cell)}>{statusLabels[status]}</td>
										<td {...stylex.props(table.cell, table.date)}>
											<Expiry seconds={validUntil} />
										</td>
										<td {...stylex.props(table.cell)}>
											<a
												href="/grants"
												aria-label={`Manage grant for agent ${publicKey}`}
												{...stylex.props(styles.link)}
											>
												Manage grant
											</a>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</div>
			)}
		</section>
	);
}
