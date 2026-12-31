import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type ComponentProps,
	type ReactNode,
} from "react";
import * as stylex from "@stylexjs/stylex";
import { TransactionControls } from "./transaction-controls";
import { grantExecutionStyles as s } from "./grant-execution-panel.stylex";
import { signingOptions } from "./grant-examples";
import {
	refreshOwnerExecution,
	submitOwnerExecution,
	type OwnerExecutionSnapshot,
	type OwnerExecutionOutcome,
} from "./owner-execution";
import { subscribeAccountProgramGrantChanged } from "./account-program-grant-notifications";
import { getPlaygroundSignInRevision, subscribePlaygroundSignIn } from "./playground-sign-in";

export interface OwnerExecutionPanelServices {
	refresh: typeof refreshOwnerExecution;
	submit: typeof submitOwnerExecution;
	subscribe: typeof subscribeAccountProgramGrantChanged;
	getAccountRevision?: () => number;
	subscribeAccount?: (listener: () => void) => () => void;
}
export interface OwnerExecutionPanelProps {
	active: boolean;
	signedIn: boolean;
	canExecute: boolean;
	children?: ReactNode;
	onBusyChange?: (busy: boolean) => void;
	/** Injection keeps rendering independent of credentials, RPC and signing. */
	services?: OwnerExecutionPanelServices | undefined;
}
const defaultServices: OwnerExecutionPanelServices = {
	refresh: refreshOwnerExecution,
	submit: submitOwnerExecution,
	subscribe: subscribeAccountProgramGrantChanged,
};
type Operation = "refresh" | "submit";
interface View {
	key: string;
	snapshot: OwnerExecutionSnapshot | null;
	outcome: OwnerExecutionOutcome | null;
	error: string | null;
	busy: Operation | null;
}
const empty = (key: string): View => ({
	key,
	snapshot: null,
	outcome: null,
	error: null,
	busy: null,
});
const message = (error: unknown) =>
	error instanceof Error ? error.message : "The operation did not return an outcome.";
function sol(lamports: bigint): string {
	const sign = lamports < 0n ? "−" : "";
	const value = lamports < 0n ? -lamports : lamports;
	const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
	return `${sign}${value / 1_000_000_000n}${fraction ? `.${fraction}` : ""} SOL`;
}
const labels: Record<OwnerExecutionOutcome["status"], string> = {
	"client-blocked": "Client blocked",
	"simulation-rejected": "Simulation rejected",
	submitted: "Submitted",
	finalized: "Finalized",
	unknown: "Unknown",
};
function metrics(snapshot: OwnerExecutionSnapshot): readonly [string, string][] {
	return [
		["Vault balance", sol(snapshot.balanceLamports)],
		["Wallet nonce", String(snapshot.walletNonce)],
		["Executable now", snapshot.executable ? "Yes" : "No"],
	];
}
function OwnerState({
	before,
	after,
}: {
	before?: OwnerExecutionSnapshot | undefined;
	after?: OwnerExecutionSnapshot | undefined;
}) {
	const initial = before && new Map(metrics(before));
	const final = after && new Map(metrics(after));
	return (
		<div {...stylex.props(s.tableWrap)}>
			<table {...stylex.props(s.table)}>
				<caption {...stylex.props(s.label)}>Authoritative account state</caption>
				<thead>
					<tr>
						<th scope="col" {...stylex.props(s.cell)}>
							Field
						</th>
						<th scope="col" {...stylex.props(s.cell, s.value)}>
							Before
						</th>
						<th scope="col" {...stylex.props(s.cell, s.value)}>
							After
						</th>
					</tr>
				</thead>
				<tbody>
					{metrics(after ?? before!).map(([name]) => (
						<tr key={name}>
							<th scope="row" {...stylex.props(s.cell)}>
								{name}
							</th>
							<td {...stylex.props(s.cell, s.value)}>{initial?.get(name) ?? "Not read"}</td>
							<td {...stylex.props(s.cell, s.value)}>{final?.get(name) ?? "Not read"}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** Closing the modal hides the view without cancelling a submitted transaction. */
export function OwnerExecutionPanel({
	active,
	signedIn,
	canExecute,
	children,
	onBusyChange,
	services = defaultServices,
}: OwnerExecutionPanelProps) {
	const revision = useSyncExternalStore(
		services.subscribeAccount ?? subscribePlaygroundSignIn,
		services.getAccountRevision ?? getPlaygroundSignInRevision,
		services.getAccountRevision ?? getPlaygroundSignInRevision,
	);
	const key = `${revision}:${signedIn}:${canExecute}`;
	const available = signedIn && canExecute;
	const [stored, setStored] = useState<View>(() => empty(key));
	const view = stored.key === key ? stored : empty(key);
	useEffect(() => {
		onBusyChange?.(Boolean(view.busy));
	}, [onBusyChange, view.busy]);
	useEffect(
		() => () => {
			onBusyChange?.(false);
		},
		[onBusyChange],
	);
	const [values, setValues] = useState<ComponentProps<typeof TransactionControls>["value"]>({
		recipient: "",
		amount: "0.001",
		mode: "single",
		scenario: "valid",
	});
	const operation = useRef<{ controller: AbortController; kind: Operation } | null>(null);
	const activeRef = useRef(active);
	activeRef.current = active;
	const refresh = useCallback(async () => {
		if (!available || operation.current) return;
		const owner = { controller: new AbortController(), kind: "refresh" as const };
		operation.current = owner;
		setStored((current) => ({
			...(current.key === key ? current : empty(key)),
			busy: "refresh",
			error: null,
		}));
		try {
			const snapshot = await services.refresh({ signal: owner.controller.signal });
			if (operation.current !== owner || owner.controller.signal.aborted) return;
			setStored((current) => ({
				...(current.key === key ? current : empty(key)),
				snapshot,
				outcome: snapshot?.receipt ?? (current.key === key ? current.outcome : null),
				busy: null,
				error: null,
			}));
		} catch (error) {
			if (operation.current !== owner || owner.controller.signal.aborted) return;
			setStored((current) => ({
				...(current.key === key ? current : empty(key)),
				busy: null,
				error: message(error),
			}));
		} finally {
			if (operation.current === owner) operation.current = null;
		}
	}, [available, key, services]);
	// This lifetime excludes `active`: closing the modal must retain pending work.
	useEffect(() => {
		setStored(empty(key));
		const unsubscribe = services.subscribe(() => {
			if (activeRef.current) void refresh();
		});
		return () => {
			unsubscribe();
			operation.current?.controller.abort();
			operation.current = null;
		};
	}, [key, services, refresh]);
	useEffect(() => {
		if (active) void refresh();
	}, [active, refresh]);
	async function submit() {
		if (!available || operation.current || !view.snapshot?.executable) return;
		const owner = { controller: new AbortController(), kind: "submit" as const };
		operation.current = owner;
		const snapshot = view.snapshot;
		setStored((current) => ({ ...current, outcome: null, error: null, busy: "submit" }));
		try {
			const outcome = await services.submit({
				expectedWalletAddress: snapshot.walletAddress,
				recipient: values.recipient,
				amountSol: values.amount,
				mode: values.mode,
				signal: owner.controller.signal,
			});
			if (operation.current !== owner || owner.controller.signal.aborted) return;
			setStored((current) => ({
				...current,
				snapshot: outcome.after ?? snapshot,
				outcome,
				busy: null,
			}));
		} catch (error) {
			if (operation.current !== owner || owner.controller.signal.aborted) return;
			setStored((current) => ({
				...current,
				busy: null,
				outcome: {
					kind: "owner",
					status: "unknown",
					message: message(error),
					logs: [],
					cpiPrograms: [],
					before: snapshot,
				},
			}));
		} finally {
			if (operation.current === owner) operation.current = null;
		}
	}
	const snapshot = view.snapshot;
	return (
		<section aria-label="Owner execution" {...stylex.props(s.panel)}>
			<div {...stylex.props(s.transaction)}>
				{children}
				<h3 {...stylex.props(s.heading)}>Transaction</h3>
				<TransactionControls
					owner
					value={values}
					onChange={setValues}
					busy={view.busy}
					blocked={!available || Boolean(view.busy) || !snapshot?.executable}
					onSubmit={() => {
						void submit();
					}}
				/>
				{view.busy && (
					<p role="status" {...stylex.props(s.muted)}>
						{view.busy === "refresh"
							? "Reading current account state…"
							: "Waiting for the operation outcome…"}
					</p>
				)}
			</div>
			<aside aria-label="Account authority" {...stylex.props(s.grant)}>
				<h3 {...stylex.props(s.heading)}>Account authority</h3>
				<p {...stylex.props(s.status)}>Current passkey account</p>
				<p {...stylex.props(s.muted)}>
					Root account authority. No grant required. Each submission requests passkey approval.
				</p>
				{!signedIn && (
					<p {...stylex.props(s.muted)}>Sign in to read or execute with the current account.</p>
				)}
				{signedIn && !canExecute && (
					<p {...stylex.props(s.muted)}>The current account is unavailable for execution.</p>
				)}
				{snapshot && (
					<div {...stylex.props(s.fields)}>
						<p {...stylex.props(s.address)}>Wallet: {snapshot.walletAddress}</p>
						<p {...stylex.props(s.address)}>Vault: {snapshot.vaultAddress}</p>
						<p {...stylex.props(s.address)}>
							Algorithm:{" "}
							{signingOptions.find((option) => option.value === snapshot.algorithm)?.label ??
								snapshot.algorithm}
						</p>
						{snapshot.pendingSignature && (
							<p {...stylex.props(s.address)}>Pending signature: {snapshot.pendingSignature}</p>
						)}
						<OwnerState after={snapshot} />
					</div>
				)}
				{view.error && (
					<p role="alert" {...stylex.props(s.address)}>
						{view.error}
					</p>
				)}
				{view.outcome && (
					<div {...stylex.props(s.result)}>
						<p role="status" {...stylex.props(s.status)}>
							{labels[view.outcome.status]}
						</p>
						<p {...stylex.props(s.address)}>{view.outcome.message}</p>
						{view.outcome.signature && (
							<p {...stylex.props(s.address)}>Signature: {view.outcome.signature}</p>
						)}
						{(view.outcome.before || view.outcome.after) && (
							<OwnerState before={view.outcome.before} after={view.outcome.after} />
						)}
						<details>
							<summary {...stylex.props(s.disclosure)}>RPC logs</summary>
							{view.outcome.logs.length ? (
								<pre {...stylex.props(s.logs)}>{view.outcome.logs.join("\n")}</pre>
							) : (
								<p {...stylex.props(s.muted)}>No RPC logs returned.</p>
							)}
						</details>
						<details>
							<summary {...stylex.props(s.disclosure)}>CPI programs</summary>
							{view.outcome.cpiPrograms.length ? (
								view.outcome.cpiPrograms.map((address) => (
									<p key={address} {...stylex.props(s.address)}>
										{address}
									</p>
								))
							) : (
								<p {...stylex.props(s.muted)}>No CPI program list returned.</p>
							)}
						</details>
					</div>
				)}
			</aside>
		</section>
	);
}
