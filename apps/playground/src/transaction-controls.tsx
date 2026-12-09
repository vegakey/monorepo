import { useCallback, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import {
	VegakeyButton,
	VegakeyInput,
	VegakeyInputShell,
	VegakeySelect,
} from "@vegakey/design-system/react";
import { grantRecipient } from "./grant-examples";
import type { submitGrantExecution } from "./grant-execution";
import { accountStyles as account } from "./accounts.stylex";
import { grantExecutionStyles as s } from "./grant-execution-panel.stylex";
type Scenario = Parameters<typeof submitGrantExecution>[0]["scenario"];
type Mode = Parameters<typeof submitGrantExecution>[0]["mode"];
type Operation = "refresh" | "submit";
function validAmount(value: string) {
	return /^(0|[1-9]\d*)(\.\d{1,9})?$/.test(value) && /[1-9]/.test(value);
}
export interface TransactionValues {
	recipient: string;
	amount: string;
	mode: Mode;
	scenario: Scenario;
}
export function TransactionControls({
	value,
	onChange,
	busy,
	blocked,
	onSubmit,
	owner = false,
}: {
	value: TransactionValues;
	onChange(value: TransactionValues): void;
	busy: Operation | null;
	blocked: boolean;
	onSubmit(): void;
	owner?: boolean;
}) {
	const { recipient, amount, mode, scenario } = value;
	const [menuContainer, setMenuContainer] = useState<HTMLElement | null>(null);
	const menuAnchor = useCallback((element: HTMLLabelElement | null) => {
		setMenuContainer(element?.closest<HTMLElement>('dialog, [role="dialog"]') ?? null);
	}, []);
	const invalidRecipient = Boolean(recipient && !grantRecipient(recipient));
	const invalidAmount = !validAmount(amount);
	return (
		<div {...stylex.props(s.fields)}>
			<label ref={menuAnchor} htmlFor="grant-execution-mode" {...stylex.props(s.label)}>
				Transaction
			</label>
			<VegakeySelect
				portalContainer={menuContainer ?? undefined}
				id="grant-execution-mode"
				value={mode}
				options={[
					{ value: "single", label: "Single transfer" },
					{ value: "batch", label: "Batch of two transfers" },
				]}
				onValueChange={(nextMode) => onChange({ ...value, mode: nextMode })}
				disabled={Boolean(busy)}
			/>
			<label htmlFor="grant-execution-recipient" {...stylex.props(s.label)}>
				Execution recipient
			</label>
			<VegakeyInputShell xstyle={[account.grantInputShell, s.inputShell]}>
				<VegakeyInput
					id="grant-execution-recipient"
					xstyle={[account.grantInput, s.input]}
					value={recipient}
					onChange={(event) => onChange({ ...value, recipient: event.currentTarget.value })}
					autoComplete="off"
					autoCapitalize="none"
					spellCheck={false}
					aria-invalid={invalidRecipient}
					aria-describedby="grant-execution-recipient-hint"
					disabled={Boolean(busy)}
				/>
			</VegakeyInputShell>
			<p id="grant-execution-recipient-hint" {...stylex.props(s.muted)}>
				{invalidRecipient
					? "Enter a valid Solana recipient address."
					: scenario === "wrong-recipient"
						? "This scenario uses a different recipient to test the grant’s restriction."
						: "The valid transfer uses this full recipient address."}
			</p>
			<label htmlFor="grant-execution-amount" {...stylex.props(s.label)}>
				Amount per transfer (SOL)
			</label>
			<VegakeyInputShell xstyle={[account.grantInputShell, s.inputShell]}>
				<VegakeyInput
					id="grant-execution-amount"
					xstyle={[account.grantInput, s.input]}
					value={amount}
					onChange={(event) => onChange({ ...value, amount: event.currentTarget.value })}
					inputMode="decimal"
					aria-invalid={invalidAmount}
					aria-describedby="grant-execution-amount-hint"
					disabled={Boolean(busy)}
				/>
			</VegakeyInputShell>
			<p id="grant-execution-amount-hint" {...stylex.props(s.muted)}>
				{invalidAmount
					? "Enter a positive SOL amount with up to 9 decimal places."
					: scenario === "over-budget"
						? "This scenario requests more than the remaining SOL budget."
						: mode === "batch"
							? "The batch sends two transfers of this amount."
							: "The transfer spends this amount from the wallet vault."}
			</p>
			{!owner && (
				<>
					<label htmlFor="grant-execution-scenario" {...stylex.props(s.label)}>
						Scenario
					</label>
					<VegakeySelect
						portalContainer={menuContainer ?? undefined}
						id="grant-execution-scenario"
						value={scenario}
						options={[
							{ value: "valid", label: "Valid transfer" },
							{ value: "over-budget", label: "Over budget" },
							{ value: "wrong-recipient", label: "Wrong recipient" },
							{ value: "stale", label: "Stale sequence" },
							{ value: "wrong-signer", label: "Wrong signer" },
						]}
						onValueChange={(nextScenario) => onChange({ ...value, scenario: nextScenario })}
						disabled={Boolean(busy)}
					/>
					{scenario === "stale" && (
						<p {...stylex.props(s.muted)}>
							Uses an out-of-date policy sequence to test replay protection.
						</p>
					)}
					{scenario === "wrong-signer" && (
						<p {...stylex.props(s.muted)}>Uses a different authority to test signer enforcement.</p>
					)}
				</>
			)}
			<VegakeyButton
				variant="secondary"
				xstyle={account.grantAction}
				onClick={() => {
					onSubmit();
				}}
				disabled={blocked || !grantRecipient(recipient) || invalidAmount}
			>
				{busy === "submit" ? "Running transaction…" : "Submit transaction"}
			</VegakeyButton>
		</div>
	);
}

/** Read-only restoration never signs. Every mutation starts with an explicit button press. */
