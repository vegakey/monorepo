import { VegakeyInput, VegakeyInputShell, VegakeySelect } from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { useId, useState, type FormEvent, type Ref } from "react";
import { accountStyles as s } from "./accounts.stylex";
import { AccountButton } from "./accounts-button";
import { devnetWalletStyles as d } from "./accounts-devnet-wallet.stylex";
import { emailStyles as e } from "./accounts-email.stylex";
import { useAccountRounding } from "./accounts-rounding";

interface WalletSendFormProps {
	sendOpen: boolean;
	sendFormId: string;
	recipientRef: Ref<HTMLInputElement>;
	recipient: string;
	recipientReadOnly: boolean;
	setRecipient: (value: string) => void;
	amount: string;
	availableBalance?: string | undefined;
	setAmount: (value: string) => void;
	busy: boolean;
	submissionBlocked: boolean;
	sending: boolean;
	confirmed?: boolean | undefined;
	errorDescription: string | undefined;
	onSubmit: (event: FormEvent<HTMLFormElement>) => void;
	onCancel: () => void;
}

export function WalletSendForm({
	sendOpen,
	sendFormId,
	recipientRef,
	recipient,
	recipientReadOnly,
	setRecipient,
	amount,
	availableBalance,
	setAmount,
	busy,
	submissionBlocked,
	sending,
	confirmed = false,
	errorDescription,
	onSubmit,
	onCancel,
}: WalletSendFormProps) {
	const rounding = useAccountRounding();
	const tokenId = useId();
	const [token, setToken] = useState<"SOL">("SOL");
	return (
		<form
			id={sendFormId}
			hidden={!sendOpen}
			{...stylex.props(sendOpen ? d.sendForm : d.hidden)}
			onSubmit={onSubmit}
		>
			<label {...stylex.props(d.label)}>
				Recipient address
				<VegakeyInputShell
					controlSurface
					controlContinuousRadius={rounding.radius}
					controlShape={rounding.shape}
					xstyle={e.field}
				>
					<VegakeyInput
						ref={recipientRef}
						type="text"
						autoComplete="off"
						spellCheck={false}
						placeholder="Enter a Solana wallet address"
						required
						disabled={busy}
						value={recipient}
						readOnly={recipientReadOnly}
						onChange={(event) => setRecipient(event.target.value)}
						aria-describedby={errorDescription}
					/>
				</VegakeyInputShell>
			</label>
			<div {...stylex.props(d.actions)}>
				<div {...stylex.props(d.label)}>
					<label htmlFor={tokenId}>Token</label>
					<VegakeySelect
						id={tokenId}
						aria-label="Token"
						value={token}
						onValueChange={setToken}
						options={[{ value: "SOL", label: "SOL" }]}
						disabled={busy}
						shape={rounding.shape}
						xstyle={e.field}
					/>
				</div>
				<label {...stylex.props(d.label)}>
					Amount in SOL
					<VegakeyInputShell
						controlSurface
						controlContinuousRadius={rounding.radius}
						controlShape={rounding.shape}
						xstyle={e.field}
					>
						<VegakeyInput
							type="text"
							inputMode="decimal"
							placeholder="0.00"
							autoComplete="off"
							required
							disabled={busy}
							value={amount}
							onChange={(event) => setAmount(event.target.value)}
							aria-describedby={errorDescription}
						/>
					</VegakeyInputShell>
				</label>
			</div>
			<p {...stylex.props(d.copy)}>
				{availableBalance === undefined
					? "Balance unavailable"
					: `Available: ${availableBalance} SOL`}
			</p>
			<div {...stylex.props(d.actions, d.bottomActions)}>
				<AccountButton
					type="button"
					variant="secondary"
					xstyle={[s.action, s.deny]}
					disabled={busy}
					onClick={onCancel}
				>
					Cancel
				</AccountButton>
				<AccountButton
					type="submit"
					xstyle={[s.action, s.primary]}
					disabled={busy || submissionBlocked || !recipient.trim() || !amount.trim()}
				>
					{confirmed ? "Confirmed" : sending ? "Sending…" : "Send"}
				</AccountButton>
			</div>
		</form>
	);
}
