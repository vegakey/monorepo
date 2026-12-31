import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { VegakeySelect } from "@vegakey/design-system/react";
import {
	signingOptions,
	permissionOptions,
	durationOptions,
	type PlaygroundGrantOptions,
} from "./grant-examples";
import { grantPreviewKey } from "./grant-preview-mode";
import {
	refreshGrantExecution,
	submitGrantExecution,
	subscribeGrantExecution,
	listGrantExecutionAccounts,
	type GrantExecutionAccount,
	type GrantExecutionOutcome,
	type GrantExecutionSnapshot,
} from "./grant-execution";
import { TransactionControls, type TransactionValues } from "./transaction-controls";
import { OwnerExecutionPanel, type OwnerExecutionPanelServices } from "./owner-execution-panel";
import { grantExecutionStyles as s } from "./grant-execution-panel.stylex";

export interface GrantExecutionPanelServices {
	refresh: typeof refreshGrantExecution;
	submit: typeof submitGrantExecution;
	subscribe: typeof subscribeGrantExecution;
	listGrants: typeof listGrantExecutionAccounts;
	owner?: OwnerExecutionPanelServices;
}

export interface GrantExecutionPanelProps {
	options: PlaygroundGrantOptions;
	signedIn: boolean;
	canCreateGrant?: boolean;
	active?: boolean;
	/** Injection keeps UI tests independent of credentials, RPC and transaction signing. */
	services?: GrantExecutionPanelServices;
}

const defaultServices: GrantExecutionPanelServices = {
	refresh: refreshGrantExecution,
	submit: submitGrantExecution,
	subscribe: subscribeGrantExecution,
	listGrants: listGrantExecutionAccounts,
};
type Operation = "refresh" | "submit";
interface View {
	key: string;
	snapshot: GrantExecutionSnapshot | null;
	outcome: GrantExecutionOutcome | null;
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
const labels: Record<GrantExecutionOutcome["status"], string> = {
	"client-blocked": "Client blocked",
	"simulation-rejected": "Simulation rejected",
	submitted: "Submitted",
	finalized: "Finalized",
	unknown: "Unknown",
};
function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : "The operation did not return an outcome.";
}
function sol(lamports: bigint): string {
	const sign = lamports < 0n ? "−" : "";
	const value = lamports < 0n ? -lamports : lamports;
	const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
	return `${sign}${value / 1_000_000_000n}${fraction ? `.${fraction}` : ""} SOL`;
}
function metrics(snapshot?: GrantExecutionSnapshot): readonly [string, string][] {
	if (!snapshot)
		return [
			"Grant status",
			"Executable now",
			"Remaining SOL",
			"Transactions left",
			"Policy sequence",
			"Wallet nonce",
			"Vault balance",
			"Control epoch",
			"Observed slot",
			"Chain time (Unix seconds)",
		].map((label) => [label, "Not read"]);

	return [
		["Grant status", snapshot.status],
		["Executable now", snapshot.executable ? "Yes" : "No"],
		[
			"Remaining SOL",
			snapshot.policy.mode === "direct-transfers" && snapshot.policy.nativeSol.kind === "unlimited"
				? "Unlimited"
				: sol(snapshot.remainingNative),
		],
		[
			"Transactions left",
			snapshot.remainingTransactions === null
				? "Unlimited"
				: String(snapshot.remainingTransactions),
		],
		["Policy sequence", String(snapshot.sequence)],
		["Wallet nonce", String(snapshot.walletNonce)],
		["Vault balance", sol(snapshot.balanceLamports)],
		["Control epoch", String(snapshot.controlEpoch)],
		["Observed slot", String(snapshot.observedSlot)],
		["Chain time (Unix seconds)", String(snapshot.chainTime)],
	];
}

function GrantState({
	before,
	after,
}: {
	before?: GrantExecutionSnapshot | undefined;
	after?: GrantExecutionSnapshot | undefined;
}) {
	const rows = metrics(after ?? before);
	const initial = before && new Map(metrics(before));
	const final = after && new Map(metrics(after));
	return (
		<div {...stylex.props(s.tableWrap)}>
			<table {...stylex.props(s.table)}>
				<caption {...stylex.props(s.label)}>Grant state</caption>
				<colgroup>
					<col style={{ width: "42%" }} />
					<col style={{ width: "29%" }} />
					<col style={{ width: "29%" }} />
				</colgroup>
				<thead>
					<tr>
						<th {...stylex.props(s.cell)} scope="col">
							Field
						</th>
						<th {...stylex.props(s.cell, s.value)} scope="col">
							Before
						</th>
						<th {...stylex.props(s.cell, s.value)} scope="col">
							After
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map(([name]) => (
						<tr key={name}>
							<th {...stylex.props(s.cell)} scope="row">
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

export function GrantExecutionPanel({
	options: configuredOptions,
	signedIn,
	canCreateGrant = signedIn,
	active = true,
	services = defaultServices,
}: GrantExecutionPanelProps) {
	const [ownerBusy, setOwnerBusy] = useState(false);
	const selectionContext = `${signedIn}:${canCreateGrant}:${grantPreviewKey(configuredOptions)}`;
	const [catalog, setCatalog] = useState<{
		context: string;
		items: readonly GrantExecutionAccount[];
		error?: string;
	} | null>(null);
	const [chosen, setChosen] = useState<{
		context: string;
		signerAddress: string;
	} | null>(null);
	const ownerSelected = signedIn && canCreateGrant && chosen?.context !== selectionContext;
	const grants = catalog?.context === selectionContext ? catalog.items : [];
	const grant =
		chosen?.context === selectionContext
			? grants.find((item) => item.signerAddress === chosen.signerAddress)
			: undefined;
	const options = grant?.options ?? configuredOptions;
	const signerAddress = grant?.signerAddress;
	const [menuContainer, setMenuContainer] = useState<HTMLElement | null>(null);
	const menuAnchor = useCallback((element: HTMLLabelElement | null) => {
		setMenuContainer(element?.closest<HTMLElement>('dialog, [role="dialog"]') ?? null);
	}, []);
	useEffect(() => {
		if (!active || !signedIn || !canCreateGrant) return;
		let controller: AbortController;
		function load() {
			controller?.abort();
			controller = new AbortController();
			const signal = controller.signal;
			void services.listGrants({ signal }).then(
				(items) => {
					if (!signal.aborted) setCatalog({ context: selectionContext, items });
				},
				(error) => {
					if (!signal.aborted)
						setCatalog({ context: selectionContext, items: [], error: errorMessage(error) });
				},
			);
		}
		load();
		const unsubscribe = services.subscribe(load);
		return () => {
			controller.abort();
			unsubscribe();
		};
	}, [active, signedIn, canCreateGrant, services, selectionContext]);
	const authorityAddress = options.authority?.address;
	const selected = useMemo<PlaygroundGrantOptions>(
		() => ({
			signing: options.signing,
			permission: options.permission,
			duration: options.duration,
			transactionLimit: options.transactionLimit,
			...(options.keySource ? { keySource: options.keySource } : {}),
			...(authorityAddress !== undefined
				? { authority: { kind: "solana", address: authorityAddress } }
				: {}),
			...(options.permission === "sol-recipient-budget"
				? { recipient: options.recipient ?? "" }
				: {}),
		}),
		[
			options.signing,
			options.keySource,
			options.permission,
			options.duration,
			options.transactionLimit,
			authorityAddress,
			options.recipient,
		],
	);
	const key = `${selectionContext}:${ownerSelected}:${grantPreviewKey(selected)}:${signerAddress ?? ""}`;
	const [stored, setStored] = useState<View>(() => empty(key));
	const view = stored.key === key ? stored : empty(key);
	const [values, setValues] = useState<TransactionValues>(() => ({
		recipient: "",
		amount: "0.001",
		mode: "single",
		scenario: "valid",
	}));
	useEffect(() => {
		if (signerAddress)
			setValues((current) => ({
				...current,
				recipient: selected.permission === "sol-recipient-budget" ? (selected.recipient ?? "") : "",
			}));
	}, [signerAddress, selected.permission, selected.recipient]);
	const operation = useRef<{ controller: AbortController; kind: Operation } | null>(null);
	const available =
		signedIn &&
		canCreateGrant &&
		!ownerSelected &&
		selected.permission !== "identity" &&
		Boolean(grant);
	const refresh = useCallback(async () => {
		if (!available || (operation.current && operation.current.kind !== "refresh")) return;
		operation.current?.controller.abort();
		const owner = { controller: new AbortController(), kind: "refresh" as const };
		operation.current = owner;
		setStored((current) => ({
			...(current.key === key ? current : empty(key)),
			busy: "refresh",
			error: null,
		}));
		try {
			const snapshot = await services.refresh({
				options: selected,
				...(signerAddress ? { signerAddress } : {}),
				signal: owner.controller.signal,
			});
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
				error: errorMessage(error),
			}));
		} finally {
			if (operation.current === owner) operation.current = null;
		}
	}, [available, key, selected, services, signerAddress]);
	useEffect(() => {
		if (active) void refresh();
	}, [active, refresh]);
	useEffect(() => {
		const unsubscribe = services.subscribe(() => {
			void refresh();
		});
		return () => {
			unsubscribe();
			operation.current?.controller.abort();
			operation.current = null;
		};
	}, [refresh, services]);
	async function submit() {
		if (!available || operation.current || !view.snapshot) return;
		const owner = { controller: new AbortController(), kind: "submit" as const };
		operation.current = owner;
		const snapshot = view.snapshot;
		setStored((current) => ({ ...current, outcome: null, error: null, busy: "submit" }));
		try {
			const input = {
				options: selected,
				signerAddress: snapshot.signerAddress,
				signal: owner.controller.signal,
			};
			const outcome = await services.submit({
				...input,
				recipient: values.recipient,
				amountSol: values.amount,
				mode: values.mode,
				scenario: values.scenario,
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
					status: "unknown",
					message: errorMessage(error),
					logs: [],
					cpiPrograms: [],
					before: snapshot,
				},
			}));
		} finally {
			if (operation.current === owner) operation.current = null;
		}
	}
	const blocked = !available || Boolean(view.busy) || !view.snapshot;
	const snapshot = view.snapshot;
	const signerPicker = (
		<>
			{signedIn && canCreateGrant && (
				<>
					<label ref={menuAnchor} htmlFor="grant-execution-burner" {...stylex.props(s.label)}>
						Signing account
					</label>
					<VegakeySelect
						id="grant-execution-burner"
						portalContainer={menuContainer ?? undefined}
						value={ownerSelected ? "owner" : (signerAddress ?? "")}
						placeholder="Choose a signing account"
						options={[
							...(signedIn && canCreateGrant
								? [{ value: "owner", label: "Current passkey account · Owner approval" }]
								: []),
							...grants.map((saved) => ({
								value: saved.signerAddress,
								label: `${saved.options.authority ? "Solana authority" : (signingOptions.find((option) => option.value === saved.options.signing)?.label ?? saved.options.signing)}${saved.options.keySource === "prf" ? " · Passkey-protected" : ""} · ${saved.signerAddress.slice(0, 6)}…${saved.signerAddress.slice(-4)} · Grant saved`,
							})),
						]}
						onValueChange={(address) => {
							if (address === "owner") {
								setChosen(null);
								return;
							}
							const next = grants.find((item) => item.signerAddress === address);
							if (next) setChosen({ context: selectionContext, signerAddress: next.signerAddress });
						}}
						disabled={Boolean(view.busy) || ownerBusy}
					/>
					<p {...stylex.props(s.muted)}>
						{ownerSelected
							? "Your existing account passkey approves this transaction directly. No new passkey or grant PDA is created."
							: "Each delegate keypair uses its saved grant and permissions."}
					</p>
				</>
			)}
		</>
	);
	if (ownerSelected)
		return (
			<OwnerExecutionPanel
				active={active}
				signedIn={signedIn}
				canExecute={canCreateGrant}
				onBusyChange={setOwnerBusy}
				{...(services.owner ? { services: services.owner } : {})}
			>
				{signerPicker}
			</OwnerExecutionPanel>
		);
	return (
		<section aria-label="Grant execution" {...stylex.props(s.panel)}>
			<div {...stylex.props(s.transaction)}>
				{signerPicker}
				<p {...stylex.props(s.muted)}>
					{!grant
						? "Choose your wallet or an existing grant to test a transaction."
						: selected.keySource === "burner"
							? "This burner signs locally with its saved test key. Transfers within its grant do not prompt your account passkey."
							: selected.keySource === "prf"
								? "This key prompts its saved protection passkey before each signature. Its encrypted key data is saved in this browser."
								: "Submit a real transaction and inspect its outcome and grant state."}
				</p>
				{!signedIn && <p {...stylex.props(s.muted)}>Sign in to read or execute a grant.</p>}
				<TransactionControls
					value={values}
					onChange={setValues}
					busy={view.busy}
					blocked={blocked}
					onSubmit={() => {
						void submit();
					}}
				/>
				{view.busy && (
					<p role="status" {...stylex.props(s.muted)}>
						{view.busy === "refresh"
							? "Reading current grant state…"
							: "Waiting for the operation outcome…"}
					</p>
				)}
			</div>
			<aside aria-label="Grant settings" {...stylex.props(s.grant)}>
				<h3 {...stylex.props(s.heading)}>Grant settings</h3>
				{!grant ? (
					<p {...stylex.props(s.muted)}>
						Choose a signing account to view its authority and grant state. Create new grants in
						Permissions.
					</p>
				) : (
					<>
						<dl {...stylex.props(s.settings)}>
							<dt {...stylex.props(s.label)}>Signing</dt>
							<dd {...stylex.props(s.settingValue)}>
								{signingOptions.find((item) => item.value === selected.signing)?.label}
							</dd>
							<dt {...stylex.props(s.label)}>Permissions</dt>
							<dd {...stylex.props(s.settingValue)}>
								{permissionOptions.find((item) => item.value === selected.permission)?.label}
							</dd>
							<dt {...stylex.props(s.label)}>Duration</dt>
							<dd {...stylex.props(s.settingValue)}>
								{durationOptions.find((item) => item.value === selected.duration)?.label}
							</dd>
							<dt {...stylex.props(s.label)}>Transaction limit</dt>
							<dd {...stylex.props(s.settingValue)}>
								{selected.transactionLimit === "unlimited"
									? "Unlimited"
									: selected.transactionLimit}
							</dd>
							{selected.recipient && (
								<>
									<dt {...stylex.props(s.label)}>Recipient</dt>
									<dd {...stylex.props(s.settingValue)}>{selected.recipient}</dd>
								</>
							)}
						</dl>

						<GrantState
							before={view.outcome?.before}
							after={view.outcome ? view.outcome.after : (snapshot ?? undefined)}
						/>
						<div {...stylex.props(s.fields)}>
							{snapshot ? (
								<div {...stylex.props(s.fields)}>
									<p {...stylex.props(s.address)}>Signer record: {snapshot.signerAddress}</p>
									{snapshot.authority.address && (
										<p {...stylex.props(s.address)}>Authority: {snapshot.authority.address}</p>
									)}
									{snapshot.authority.kind === "program" && (
										<p {...stylex.props(s.muted)}>
											This Localnet demo is permissionless. Anyone can invoke it within the approved
											grant limits.
										</p>
									)}
									<p {...stylex.props(s.status)}>Current grant: {snapshot.status}</p>
									{snapshot.pendingSignature && (
										<p {...stylex.props(s.address)}>
											Pending signature: {snapshot.pendingSignature}
										</p>
									)}
								</div>
							) : (
								available &&
								!view.busy && (
									<p {...stylex.props(s.muted)}>
										This saved grant is unavailable. Choose another signing account or review it in
										Permissions.
									</p>
								)
							)}
						</div>
					</>
				)}
				{catalog?.context === selectionContext && catalog.error && (
					<p role="alert" {...stylex.props(s.muted)}>
						{catalog.error}
					</p>
				)}
				{view.error && (
					<p role="alert" {...stylex.props(s.address)}>
						{view.error}
					</p>
				)}
				{view.outcome ? (
					<div {...stylex.props(s.result)}>
						<p role="status" {...stylex.props(s.status)}>
							{labels[view.outcome.status]}
						</p>
						<p {...stylex.props(s.address)}>{view.outcome.message}</p>
						{view.outcome.status === "client-blocked" && (
							<p {...stylex.props(s.muted)}>The request was stopped before submission.</p>
						)}
						{view.outcome.signature && (
							<p {...stylex.props(s.address)}>Signature: {view.outcome.signature}</p>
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
				) : null}
			</aside>
		</section>
	);
}
