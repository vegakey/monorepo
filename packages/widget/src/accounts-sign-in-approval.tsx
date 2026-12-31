import type { VegakeyAccountSession } from "@vegakey/sdk";
import { useEffect, useRef, useState } from "react";
import type { VegakeyEmailUser } from "./accounts-email";
import { AccountSignInReview } from "./accounts-review";
import type { AccountPermissionDisplayRow } from "./accounts-permissions";

export type VegakeySignInApprovalIdentity =
	| { method: "email" | "account"; user: VegakeyEmailUser }
	| { method: "passkey"; session: VegakeyAccountSession };

export type VegakeySignInApprovalHandler = (
	identity: VegakeySignInApprovalIdentity,
	signal: AbortSignal,
) => void | Promise<void>;

type Props = {
	items: readonly AccountPermissionDisplayRow[];
	expiresLabel: string;
	signInRequestKind?: "sign-in" | "grant";
	notice?: string | undefined;
	identity: { method: "email" | "passkey" | "account"; label: string };
	demonstrator: boolean;
	disabled: boolean;
	approve: (signal: AbortSignal) => Promise<void>;
	approveDemo?: ((signal: AbortSignal) => Promise<void>) | undefined;
	onComplete?: (() => void) | undefined;
	onPendingChange?: ((pending: boolean) => void) | undefined;
	onDeny: () => void;
};

/**
 * Authentication precedes review; only an explicit click invokes host approval.
 * The surface keys this component by request and owner identity so replacement
 * owners abort pending work and receive a fresh decision in the same commit.
 */
export function AccountSignInApproval({
	items,
	expiresLabel,
	signInRequestKind = "sign-in",
	notice,
	identity,
	demonstrator,
	disabled,
	approve,
	approveDemo,
	onComplete,
	onPendingChange,
	onDeny,
}: Props) {
	const [decision, setDecision] = useState<"review" | "approved" | "denied">("review");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const pending = useRef<AbortController | null>(null);
	const approved = useRef(false);
	useEffect(
		() => () => {
			pending.current?.abort();
			onPendingChange?.(false);
		},
		[onPendingChange],
	);

	async function approveRequest() {
		if (disabled || pending.current || approved.current || decision !== "review") return;
		const controller = new AbortController();
		pending.current = controller;
		setBusy(true);
		onPendingChange?.(true);
		setError("");
		try {
			if (demonstrator) {
				if (!approveDemo) throw new Error("Passkey approval is unavailable. Try again later.");
				await approveDemo(controller.signal);
			} else await approve(controller.signal);
		} catch (cause) {
			if (controller.signal.aborted) return;
			setError(
				cause instanceof Error || cause instanceof DOMException
					? cause.message
					: "Approval failed. Try again.",
			);
			return;
		} finally {
			pending.current = null;
			setBusy(false);
			onPendingChange?.(false);
		}
		if (controller.signal.aborted) return;
		approved.current = true;
		setDecision("approved");
		try {
			onComplete?.();
		} catch {
			// Approval stays final even if the host cannot dismiss its surface.
		}
	}

	if (decision === "approved" && onComplete) return null;

	return (
		<AccountSignInReview
			items={items}
			expiresLabel={expiresLabel}
			signInRequestKind={signInRequestKind}
			identity={identity}
			busy={busy || disabled}
			completed={decision === "approved"}
			denied={decision === "denied"}
			error={error || (!busy ? notice : undefined)}
			demonstrator={demonstrator}
			onApprove={() => void approveRequest()}
			onDeny={() => {
				if (pending.current || approved.current || disabled || decision !== "review") return;
				setDecision("denied");
				onDeny();
			}}
		/>
	);
}
