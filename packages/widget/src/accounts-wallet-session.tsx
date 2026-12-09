import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { accountStyles as s } from "./accounts.stylex";
import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";

/** Read-only grant state supplied by an adapter that validates the intended deployment. */
export type VegakeyOnchainSession =
	| { readonly status: "none" }
	| {
			readonly status: "active" | "expired" | "exhausted";
			readonly key: string;
			readonly recipient: string;
			readonly remainingLamports: bigint;
			readonly deadline: bigint;
			readonly chainTime: bigint;
	  };

const labels = {
	none: "No active session",
	active: "Active grant",
	expired: "Expired",
	exhausted: "Budget used",
};
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
function expiry(seconds: bigint): string {
	const milliseconds = Number(seconds * 1000n);
	return Number.isSafeInteger(milliseconds) && Math.abs(milliseconds) <= 8_640_000_000_000_000
		? date.format(milliseconds)
		: "Unavailable";
}
function sol(lamports: bigint): string {
	const fraction = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
	return `${lamports / 1_000_000_000n}${fraction ? `.${fraction}` : ""} SOL`;
}

/** Public on-chain discovery never turns a browser identity into a signing capability. */
export function AccountWalletSession({ wallet }: { wallet: VegakeyDevnetWallet }) {
	const [view, setView] = useState<{
		wallet: VegakeyDevnetWallet;
		result: VegakeyOnchainSession | null;
		error: boolean;
	} | null>(null);
	useEffect(() => {
		const read = wallet.getSession;
		const controller = new AbortController();
		let active = true;
		let nextRead = 0;
		let running = false;
		async function refresh(force = false) {
			if (!read || running || !active || (!force && Date.now() < nextRead)) return;
			running = true;
			let next = 15_000;
			try {
				const result = await read(controller.signal);
				if (!active) return;
				setView({ wallet, result, error: false });
				if (result.status === "active") {
					next = Math.max(1000, Math.min(next, Number(result.deadline - result.chainTime) * 1000));
				}
			} catch {
				if (active) setView({ wallet, result: null, error: true });
			} finally {
				running = false;
				nextRead = Date.now() + next;
			}
		}
		const timer = setInterval(() => void refresh(), 1000);
		void refresh();
		const onFocus = () => void refresh(true);
		window.addEventListener("focus", onFocus);
		return () => {
			active = false;
			controller.abort();
			clearInterval(timer);
			window.removeEventListener("focus", onFocus);
		};
	}, [wallet]);
	const current = view?.wallet === wallet ? view : null;
	const result = current?.result;
	return (
		<section {...stylex.props(s.panel)} aria-label="On-chain session">
			<div {...stylex.props(s.row)}>
				<span>On-chain session</span>
				<strong>
					{current?.error ? "Unavailable" : result ? labels[result.status] : "Checking…"}
				</strong>
			</div>
			{result && result.status !== "none" && (
				<>
					<div {...stylex.props(s.row)}>
						<span>Expires</span>
						<span>{expiry(result.deadline)}</span>
					</div>
					<div {...stylex.props(s.row)}>
						<span>Remaining budget</span>
						<span>{sol(result.remainingLamports)}</span>
					</div>
					<div {...stylex.props(s.row)}>
						<span>Recipient</span>
						<span title={result.recipient}>
							{result.recipient.slice(0, 6)} … {result.recipient.slice(-6)}
						</span>
					</div>
					<div {...stylex.props(s.row)}>
						<span>Signing key</span>
						<span title={result.key}>
							{result.key.slice(0, 6)} … {result.key.slice(-6)}
						</span>
					</div>
				</>
			)}
		</section>
	);
}
