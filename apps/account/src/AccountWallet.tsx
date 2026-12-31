import * as stylex from "@stylexjs/stylex";
import { CopyIcon, FingerprintIcon } from "@vegakey/design-system/icons";
import { VegakeyButton, VegakeySkeletonRow, vegakeyToast } from "@vegakey/design-system/react";
import type { VegakeyEmailUser } from "@vegakey/widget";
import { useEffect, useRef, useState } from "react";
import type { PortalPasskey, PortalPasskeyService } from "./AccountPortal";
import { portalStyles as s } from "./account-portal.stylex";
import { walletStyles as w } from "./account-wallet.stylex";
import { portalAccountWalletService } from "./portal-wallet-service";
import {
	accountWalletCacheGeneration,
	cacheAccountWalletSnapshot,
	cacheAccountWalletPasskeyName,
	getAccountWalletSnapshot,
	walletIdentityKey,
	type AccountWalletDisplay,
} from "./account-wallet-cache";

interface AccountWalletProps {
	user: VegakeyEmailUser;
	passkeys?: PortalPasskeyService | undefined;
}

function sameWallet(left: AccountWalletDisplay | null, right: AccountWalletDisplay | null) {
	return (
		left === right ||
		(left !== null &&
			right !== null &&
			left.accountId === right.accountId &&
			left.passkeyId === right.passkeyId &&
			left.address === right.address)
	);
}

/** Read the confirmed binding without requesting a native passkey assertion. */
export function AccountWallet({ user, passkeys }: AccountWalletProps) {
	return <AccountWalletReader key={walletIdentityKey(user)} user={user} passkeys={passkeys} />;
}

function AccountWalletReader({ user, passkeys }: AccountWalletProps) {
	const [snapshot] = useState(() => getAccountWalletSnapshot(user));
	const [wallet, setWallet] = useState<AccountWalletDisplay | null>(snapshot?.wallet ?? null);
	const [loading, setLoading] = useState(!snapshot);
	const [pending, setPending] = useState(false);
	const [readError, setReadError] = useState("");
	const [setupError, setSetupError] = useState("");
	const [metadata, setMetadata] = useState<{
		service: PortalPasskeyService;
		keys: readonly PortalPasskey[];
	} | null>(null);
	const [attempt, setAttempt] = useState(0);
	const operation = useRef<AbortController | null>(null);
	const revision = useRef(0);
	useEffect(() => {
		const controller = new AbortController();
		const generation = accountWalletCacheGeneration();
		const readRevision = revision.current;
		void portalAccountWalletService
			.getWallet({ expectedIdentity: user, signal: controller.signal })
			.then((value) => {
				if (!controller.signal.aborted && readRevision === revision.current) {
					cacheAccountWalletSnapshot(user, value, generation);
					setWallet((current) => (sameWallet(current, value) ? current : value));
					setReadError("");
				}
			})
			.catch((cause: unknown) => {
				if (!controller.signal.aborted && readRevision === revision.current)
					setReadError(
						cause instanceof Error ? cause.message : "Your wallet is unavailable. Try again.",
					);
			})
			.finally(() => {
				if (!controller.signal.aborted && readRevision === revision.current) setLoading(false);
			});
		return () => {
			controller.abort();
			operation.current?.abort();
		};
	}, [user, attempt]);

	useEffect(() => {
		if (!passkeys || !wallet) return;
		const controller = new AbortController();
		const generation = accountWalletCacheGeneration();
		setMetadata(null);
		void passkeys
			.list({ expectedIdentity: user, signal: controller.signal })
			.then((keys) => {
				if (!controller.signal.aborted) {
					cacheAccountWalletPasskeyName(
						user,
						wallet,
						keys.find((key) => key.id === wallet.passkeyId)?.name,
						generation,
					);
					setMetadata({ service: passkeys, keys });
				}
			})
			.catch(() => {
				// Labels are optional display metadata. The confirmed address stays available.
			});
		return () => controller.abort();
	}, [passkeys, user, wallet]);

	async function finishSetup() {
		if (operation.current || loading || wallet || readError) return;
		const controller = new AbortController();
		const generation = accountWalletCacheGeneration();
		revision.current += 1;
		operation.current = controller;
		setPending(true);
		setSetupError("");
		try {
			const result = await portalAccountWalletService.connect({
				expectedIdentity: user,
				signal: controller.signal,
			});
			if (!controller.signal.aborted) {
				cacheAccountWalletSnapshot(user, result, generation);
				setWallet(result);
			}
		} catch (cause) {
			if (!controller.signal.aborted)
				setSetupError(
					cause instanceof Error ? cause.message : "Wallet setup could not finish. Try again.",
				);
		} finally {
			operation.current = null;
			setPending(false);
		}
	}

	function retryRead() {
		setReadError("");
		setLoading(!wallet);
		setAttempt((value) => value + 1);
	}

	async function copyAddress() {
		if (!wallet) return;
		try {
			await navigator.clipboard.writeText(wallet.address);
			vegakeyToast.success("Wallet address copied.", { id: "copy-wallet-address" });
		} catch {
			vegakeyToast.error("Could not copy the wallet address.", { id: "copy-wallet-address" });
		}
	}

	const owner =
		metadata?.service === passkeys
			? metadata?.keys.find((key) => key.id === wallet?.passkeyId)
			: undefined;
	const passkeyName =
		owner?.name ||
		((!metadata || metadata.service !== passkeys) && sameWallet(wallet, snapshot?.wallet ?? null)
			? snapshot?.passkeyName
			: undefined) ||
		"Wallet passkey";
	const error = readError || setupError;
	return (
		<section {...stylex.props(s.card, wallet && w.readyCard)} aria-labelledby="wallet-title">
			<h2 id="wallet-title" {...stylex.props(s.cardHeading, wallet && w.title)}>
				Wallet
			</h2>
			{loading ? (
				<VegakeySkeletonRow style={s.skeletonRow} />
			) : wallet ? (
				<table aria-label="Wallet passkey address" {...stylex.props(w.table)}>
					<thead {...stylex.props(w.tableHead)}>
						<tr>
							<th scope="col" {...stylex.props(w.heading, w.passkeyColumn)}>
								Passkey
							</th>
							<th scope="col" {...stylex.props(w.heading)}>
								Wallet address
							</th>
						</tr>
					</thead>
					<tbody {...stylex.props(w.tableBody)}>
						<tr {...stylex.props(w.row)}>
							<th scope="row" {...stylex.props(w.cell, w.passkey)}>
								<span aria-hidden="true" {...stylex.props(w.compactLabel)}>
									Passkey
								</span>
								<span title={passkeyName} {...stylex.props(w.passkeyName)}>
									{passkeyName}
								</span>
							</th>
							<td {...stylex.props(w.cell)}>
								<span aria-hidden="true" {...stylex.props(w.compactLabel)}>
									Wallet address
								</span>
								<div {...stylex.props(w.addressValue)}>
									<span {...stylex.props(w.address)}>{wallet.address}</span>
									<VegakeyButton
										variant="text"
										aria-label="Copy wallet address"
										xstyle={[s.button, w.copy]}
										onClick={() => void copyAddress()}
									>
										<CopyIcon size={16} />
									</VegakeyButton>
								</div>
							</td>
						</tr>
					</tbody>
				</table>
			) : !readError ? (
				<p {...stylex.props(s.caption)}>
					Your wallet is created with your first passkey. Finish setup with that passkey.
				</p>
			) : null}
			{error && (
				<p role="alert" {...stylex.props(s.error)}>
					{error}
				</p>
			)}
			{!loading && !wallet && !readError && (
				<div {...stylex.props(s.actionRow)}>
					<VegakeyButton
						disabled={pending}
						xstyle={[s.button, s.primary]}
						onClick={() => void finishSetup()}
					>
						<FingerprintIcon size={16} />
						{pending ? "Finishing wallet setup…" : "Finish wallet setup"}
					</VegakeyButton>
				</div>
			)}
			{!loading && readError && (
				<VegakeyButton
					variant="secondary"
					disabled={pending}
					xstyle={[s.button, s.secondary]}
					onClick={retryRead}
				>
					Try again
				</VegakeyButton>
			)}
		</section>
	);
}
