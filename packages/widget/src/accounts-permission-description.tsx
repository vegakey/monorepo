import * as stylex from "@stylexjs/stylex";
import { VEGAKEY_ICON_RULES } from "@vegakey/design-system";
import { CheckIcon, CopyIcon } from "@vegakey/design-system/icons";
import { useEffect, useRef, useState } from "react";
import { AccountButton } from "./accounts-button";
import { accountStyles as s } from "./accounts.stylex";
import { permissionDescriptionStyles as p } from "./accounts-permission-description.stylex";

import type { AccountPermissionDisplayRow } from "./accounts-permissions";

export function AccountPermissionDescription({
	description,
	format,
	title = "Recipient",
}: Pick<AccountPermissionDisplayRow, "description" | "format"> & { title?: string }) {
	return (
		<dd
			{...stylex.props(s.permissionDescription, format === "address" && p.addressDescription)}
			title={description ?? "Requested"}
		>
			{format === "address" && description ? (
				<RecipientAddress key={description} address={description} label={title} />
			) : (
				(description ?? "Requested")
			)}
		</dd>
	);
}

function RecipientAddress({ address, label }: { address: string; label: string }) {
	const [copyResult, setCopyResult] = useState<"copied" | "failed" | null>(null);
	const attempt = useRef(0);
	useEffect(() => {
		if (copyResult !== "copied") return;
		const timeout = setTimeout(() => setCopyResult(null), 2_000);
		return () => clearTimeout(timeout);
	}, [copyResult]);
	async function copyAddress() {
		const current = ++attempt.current;
		let result: "copied" | "failed";
		try {
			await navigator.clipboard.writeText(address);
			result = "copied";
		} catch {
			result = "failed";
		}
		if (current === attempt.current) setCopyResult(result);
	}
	return (
		<div {...stylex.props(p.address)}>
			<span {...stylex.props(p.value)} aria-label={`${label} address`} title={address}>
				{address.length <= 10 ? address : `${address.slice(0, 6)}…${address.slice(-4)}`}
			</span>
			<div {...stylex.props(p.controls)}>
				<AccountButton
					type="button"
					variant="text"
					xstyle={p.iconButton}
					aria-label={`Copy ${label.toLowerCase()} address`}
					onClick={() => void copyAddress()}
				>
					{copyResult === "copied" ? (
						<CheckIcon size={VEGAKEY_ICON_RULES.sizes.compact} />
					) : (
						<CopyIcon size={VEGAKEY_ICON_RULES.sizes.compact} />
					)}
				</AccountButton>
			</div>
			<span {...stylex.props(p.srOnly)} role="status">
				{copyResult === "copied"
					? `${label} address copied.`
					: copyResult === "failed"
						? `Couldn’t copy ${label.toLowerCase()} address. Try again.`
						: ""}
			</span>
		</div>
	);
}
