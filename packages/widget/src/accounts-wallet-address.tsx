import { CheckIcon, CopyIcon } from "@vegakey/design-system/icons";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import { accountStyles as s } from "./accounts.stylex";
import { AccountButton } from "./accounts-button";
import { devnetWalletStyles as d } from "./accounts-devnet-wallet.stylex";

interface Props {
	address: string;
	copyMotion: boolean;
	copyResult: "copied" | "failed" | null;
	onCopy: (animate: boolean) => void;
	disabled: boolean;
}

export function AccountWalletAddress({ address, copyMotion, copyResult, onCopy, disabled }: Props) {
	const addressId = useId();
	return (
		<div {...stylex.props(d.address)}>
			<p
				id={addressId}
				{...stylex.props(d.addressText)}
				title={address}
				aria-label={`Wallet address: ${address}`}
			>
				{`${address.slice(0, 6)} … ${address.slice(-6)}`}
			</p>
			<AccountButton
				type="button"
				variant="secondary"
				xstyle={[s.action, s.deny, d.iconButton]}
				aria-label={
					copyResult === "failed" ? "Retry copying wallet address" : "Copy wallet address"
				}
				disabled={disabled}
				onClick={(event) => onCopy(event.detail > 0)}
			>
				<span {...stylex.props(d.iconSlot)} aria-hidden="true">
					<span
						{...stylex.props(
							d.copyIcon,
							copyMotion && d.iconMotion,
							copyResult === "copied" && d.iconHidden,
						)}
					>
						<CopyIcon size={16} />
					</span>
					<span
						{...stylex.props(
							d.copyIcon,
							copyMotion && d.iconMotion,
							copyResult !== "copied" && d.iconHidden,
						)}
					>
						<CheckIcon size={16} />
					</span>
				</span>
			</AccountButton>
			<span {...stylex.props(d.srOnly)} role="status" aria-label="Wallet address copy status">
				{copyResult === "copied"
					? "Wallet address copied."
					: copyResult === "failed"
						? "Couldn’t copy wallet address. Try again."
						: ""}
			</span>
		</div>
	);
}
