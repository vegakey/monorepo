import * as stylex from "@stylexjs/stylex";
import { FingerprintIcon } from "@vegakey/design-system/icons";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AccountButton } from "./accounts-button";
import { accountStyles as s } from "./accounts.stylex";
import { passkeyVerificationStyles as p } from "./accounts-passkey-verification.stylex";
import { accountConnectionStyles as c } from "./accounts-connections.stylex";

type Props = {
	children?: ReactNode;
	onVerify?: ((signal: AbortSignal) => Promise<void>) | undefined;
	providerSession?: boolean | undefined;
	disabled?: boolean | undefined;
	loading?: boolean | undefined;
};

/** A proof belongs to one callback owner and never grants account or wallet authority. */
export function AccountPasskeyVerification(props: Props) {
	const [owner, setOwner] = useState({ callback: props.onVerify, revision: 0 });
	if (owner.callback !== props.onVerify) {
		setOwner({ callback: props.onVerify, revision: owner.revision + 1 });
	}
	return <PasskeyVerification key={`${owner.revision}:${Boolean(props.disabled)}`} {...props} />;
}

function PasskeyVerification({
	children,
	onVerify,
	providerSession = false,
	disabled = false,
	loading = false,
}: Props) {
	const [result, setResult] = useState<{
		status: "idle" | "pending" | "verified";
		error?: string;
	}>({ status: "idle" });
	const pending = useRef<AbortController | null>(null);
	const statusId = useId();
	const errorId = useId();
	useLayoutEffect(
		() => () => {
			pending.current?.abort();
			pending.current = null;
		},
		[],
	);

	async function verify() {
		// React state alone cannot stop two activations before the next render.
		if (loading || !onVerify || disabled || pending.current) return;
		const controller = new AbortController();
		pending.current = controller;
		setResult({ status: "pending" });
		try {
			await onVerify(controller.signal);
			if (!controller.signal.aborted && pending.current === controller)
				setResult({ status: "verified" });
		} catch (cause) {
			if (!controller.signal.aborted && pending.current === controller) {
				setResult({
					status: "idle",
					error:
						(cause instanceof Error || cause instanceof DOMException) && cause.message
							? cause.message
							: "Couldn’t verify your passkey. Try again.",
				});
			}
		} finally {
			if (pending.current === controller) pending.current = null;
		}
	}

	const status = loading
		? "Loading…"
		: onVerify
			? result.status === "verified"
				? "Verified on this device"
				: "Not verified"
			: providerSession
				? "Used to sign in"
				: "Not linked";
	return (
		<div {...stylex.props(p.root)} aria-busy={result.status === "pending"}>
			<dl {...stylex.props(s.panel, c.table)}>
				{children}
				<div {...stylex.props(p.row, !!children && p.dividedRow)}>
					<dt {...stylex.props(p.label)}>Passkey</dt>
					<dd id={statusId} role="status" {...stylex.props(p.status)}>
						{status}
					</dd>
				</div>
			</dl>
			{(onVerify || loading) && (
				<AccountButton
					fullWidth
					type="button"
					variant="secondary"
					xstyle={[s.action, s.deny, p.button]}
					disabled={loading || disabled || result.status === "pending"}
					aria-describedby={result.error ? `${statusId} ${errorId}` : statusId}
					onClick={() => void verify()}
				>
					<FingerprintIcon size={24} aria-hidden="true" />
					{result.status === "pending" ? "Verifying passkey…" : "Verify passkey"}
				</AccountButton>
			)}
			{result.error && (
				<p id={errorId} role="alert" {...stylex.props(p.error)}>
					{result.error}
				</p>
			)}
		</div>
	);
}
