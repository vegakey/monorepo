import * as stylex from "@stylexjs/stylex";
import {
	VegakeyButton,
	VegakeyFormLabel,
	VegakeyInput,
	VegakeyInputShell,
	VegakeySelect,
} from "@vegakey/design-system/react";
import { type FormEvent } from "react";
import type { AgentKeyRequest } from "./agent-grant-service";
import type { AgentGrantSettings } from "./agent-grant-policy";
import { grantsStyles as s } from "./account-grants.stylex";
import { portalStyles as portal } from "./account-portal.stylex";
import { agentGrantStyles as a } from "./agent-grant.stylex";

function Field({
	id,
	label,
	value,
	onChange,
	type = "text",
	required = true,
}: {
	id: string;
	label: string;
	value: string;
	onChange: (value: string) => void;
	type?: string;
	required?: boolean;
}) {
	return (
		<div {...stylex.props(portal.field)}>
			<VegakeyFormLabel htmlFor={id}>{label}</VegakeyFormLabel>
			<VegakeyInputShell xstyle={portal.inputShell}>
				<VegakeyInput
					id={id}
					value={value}
					onChange={(event) => onChange(event.target.value)}
					type={type}
					required={required}
					xstyle={portal.input}
					autoComplete="off"
				/>
			</VegakeyInputShell>
		</div>
	);
}
export function AgentGrantForm({
	agent,
	settings,
	change,
	pending,
	onReview,
	onDeny,
}: {
	agent: AgentKeyRequest;
	settings: AgentGrantSettings;
	change: (key: keyof AgentGrantSettings, value: string) => void;
	pending: boolean;
	onReview: () => void;
	onDeny: () => void;
}) {
	return (
		<form
			onSubmit={(event: FormEvent) => {
				event.preventDefault();
				onReview();
			}}
			{...stylex.props(a.form)}
		>
			<p {...stylex.props(s.copy)}>
				Choose what {agent.name} can do with your wallet. You can revoke this access from Grants.
			</p>
			<details {...stylex.props(a.identity)}>
				<summary>Connected as {agent.name}</summary>
				<p {...stylex.props(a.key)}>Agent key: {agent.publicKey}</p>
			</details>
			<div {...stylex.props(portal.field)}>
				<VegakeyFormLabel htmlFor="agent-actions">Allowed actions</VegakeyFormLabel>
				<VegakeySelect
					id="agent-actions"
					value={settings.mode}
					options={[
						{ value: "transfers", label: "Send SOL to one recipient" },
						{ value: "programs", label: "Use a program for trading or other actions" },
					]}
					onValueChange={(value) => change("mode", value)}
				/>
			</div>
			{settings.mode === "transfers" ? (
				<>
					<Field
						id="agent-sol-budget"
						label="Total SOL budget"
						value={settings.amount}
						onChange={(value) => change("amount", value)}
					/>
					<Field
						id="agent-recipient"
						label="Recipient address"
						value={settings.recipient}
						onChange={(value) => change("recipient", value)}
					/>
				</>
			) : (
				<>
					<p {...stylex.props(s.copy)}>
						Allow one program and instruction prefix. This access has no spending cap. Only approve
						a program you trust.
					</p>
					<Field
						id="agent-program"
						label="Program address"
						value={settings.program}
						onChange={(value) => change("program", value)}
					/>
					<Field
						id="agent-prefix"
						label="Instruction prefix (hex, 1–8 bytes)"
						value={settings.prefix}
						onChange={(value) => change("prefix", value)}
					/>
				</>
			)}
			<div {...stylex.props(a.fields)}>
				<div {...stylex.props(portal.field)}>
					<VegakeyFormLabel htmlFor="agent-expiry">Expires after</VegakeyFormLabel>
					<VegakeySelect
						id="agent-expiry"
						value={settings.duration}
						onValueChange={(value) => change("duration", value)}
						options={[
							{ value: "3600", label: "1 hour" },
							{ value: "86400", label: "1 day" },
							{ value: "604800", label: "1 week" },
						]}
					/>
				</div>
				<Field
					id="agent-transactions"
					label="Maximum transactions"
					value={settings.transactions}
					onChange={(value) => change("transactions", value)}
					type="number"
				/>
			</div>
			<div {...stylex.props(a.connectionActions)}>
				<VegakeyButton
					type="button"
					variant="secondary"
					disabled={pending}
					xstyle={[portal.button, portal.secondary]}
					onClick={onDeny}
				>
					Deny
				</VegakeyButton>
				<VegakeyButton type="submit" disabled={pending} xstyle={[portal.button, portal.primary]}>
					{pending ? "Checking wallet…" : "Connect"}
				</VegakeyButton>
			</div>
		</form>
	);
}
