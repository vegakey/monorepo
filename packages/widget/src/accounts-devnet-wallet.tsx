import {
	AccountWalletTransaction,
	type VegakeyPendingWalletTransaction,
} from "./accounts-wallet-transaction";
import { AccountWalletAddress } from "./accounts-wallet-address";
import { WalletBalance } from "./accounts-wallet-balance";
import { AccountConnections } from "./accounts-connections";
import { WalletSendForm } from "./accounts-wallet-send";
import { useVegakeyTheme } from "@vegakey/design-system/react";
import { ArrowUpRightIcon } from "@vegakey/design-system/icons";
import { flushSync } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import {
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
	useSyncExternalStore,
	type FormEvent,
} from "react";
import { accountStyles as s, accountDarkTheme } from "./accounts.stylex";
import { AccountButton } from "./accounts-button";
import { AccountDepositIcon } from "./account-deposit-icon";
import { devnetWalletStyles as d } from "./accounts-devnet-wallet.stylex";
import { emailStyles as e } from "./accounts-email.stylex";
import { useAccountRounding } from "./accounts-rounding";
import { useAccountPageTransition } from "./accounts-page-transition";
import {
	getAccountWalletDisplaySnapshot,
	invalidateAccountWalletDisplay,
	preloadAccountWalletDisplay,
	subscribeAccountWalletDisplay,
} from "./account-wallet-display";
import type { VegakeyOnchainSession } from "./accounts-wallet-session";

/** Demonstrator test wallet. Operations resolve only after confirmation on its network. */
export interface VegakeyDevnetWallet {
	readonly address: string;
	readonly network?: "localnet" | "devnet" | "testnet";
	getBalance(): Promise<bigint>;
	/** Fresh program grant snapshot. Discovery does not prove possession of its signing key. */
	getSession?: ((signal?: AbortSignal) => Promise<VegakeyOnchainSession>) | undefined;
	/** Durable unresolved action. Terminal outcomes still require explicit acknowledgement. */
	getPendingTransaction?:
		| ((signal?: AbortSignal) => Promise<VegakeyPendingWalletTransaction | null>)
		| undefined;
	acknowledgeTransaction?: ((signature: string, signal?: AbortSignal) => Promise<void>) | undefined;
	/** Explicitly continue a previously approved operation using its retained journal. */
	resumeTransaction?: ((operationId: string, signal?: AbortSignal) => Promise<void>) | undefined;
	requestAirdrop(): Promise<string>;
	sendSol(input: {
		recipient: string;
		amount: string;
		signal?: AbortSignal | undefined;
		/** Called after approval, immediately before submitting the transfer. */
		onApproved?: (() => void) | undefined;
	}): Promise<string>;
}

type Operation = "send";

const BALANCE_REVISIT_MAX_AGE_MS = 15_000;

const walletKeys = new WeakMap<VegakeyDevnetWallet, number>();
let nextWalletKey = 0;
function walletKey(wallet: VegakeyDevnetWallet): number {
	let key = walletKeys.get(wallet);
	if (key === undefined) {
		key = ++nextWalletKey;
		walletKeys.set(wallet, key);
	}
	return key;
}
interface WalletSession {
	wallet: VegakeyDevnetWallet;
	active: boolean;
	inFlight: boolean;
	copySequence: number;
	copyTimeout?: ReturnType<typeof setTimeout> | undefined;
	confirmationTimeout?: ReturnType<typeof setTimeout> | undefined;
	controller?: AbortController | undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function formatSol(lamports: bigint): string {
	const whole = lamports / 1_000_000_000n;
	const fraction = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
	return fraction ? `${whole}.${fraction}` : whole.toString();
}

interface WalletControlsProps {
	wallet: VegakeyDevnetWallet;
	network?: "localnet" | "devnet" | "testnet" | undefined;
	onDeposit?: () => void;
	depositButtonRef?: (node: HTMLDivElement | null) => void;
	disabled?: boolean;
	showAddress?: boolean;
	sendRecipient?: string | undefined;
	onVerifyPasskey?: ((signal: AbortSignal) => Promise<void>) | undefined;
	onTransferConfirmed?: ((signature: string) => void) | undefined;
	titleId?: string | undefined;
}

export function AccountDevnetWallet(props: WalletControlsProps) {
	return (
		<DevnetWalletControls
			key={`${props.network ?? props.wallet.network ?? "devnet"}:${walletKey(props.wallet)}`}
			{...props}
		/>
	);
}

function DevnetWalletControls({
	wallet,
	network = wallet.network ?? "devnet",
	onDeposit,
	depositButtonRef,
	disabled = false,
	showAddress = true,
	sendRecipient,
	onVerifyPasskey,
	onTransferConfirmed,
	titleId,
}: WalletControlsProps) {
	const localnet = network === "localnet";
	const walletLabel = localnet
		? "Localnet wallet"
		: network === "testnet"
			? "Testnet wallet"
			: "Devnet wallet";
	const theme = useVegakeyTheme();
	const rounding = useAccountRounding();
	const errorId = useId();
	const sendFormId = useId();
	const recipientRef = useRef<HTMLInputElement>(null);
	const sendButtonRef = useRef<HTMLButtonElement>(null);
	const [sendOpen, setSendOpen] = useState(false);
	const [activityVisible, setActivityVisible] = useState(false);
	const [activityBlocked, setActivityBlocked] = useState(Boolean(wallet.getPendingTransaction));
	const pageRef = useAccountPageTransition(
		sendOpen ? "send" : activityVisible ? "activity" : "account",
	);
	const [copyMotion, setCopyMotion] = useState(false);
	const [copyResult, setCopyResult] = useState<"copied" | "failed" | null>(null);
	const sessionRef = useRef<WalletSession | null>(null);
	const subscribe = useCallback(
		(listener: () => void) => subscribeAccountWalletDisplay(wallet, listener),
		[wallet],
	);
	const getSnapshot = useCallback(() => getAccountWalletDisplaySnapshot(wallet), [wallet]);
	const {
		balance,
		error: balanceError,
		refreshing,
	} = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
	const balanceLoading = balance === null && (refreshing || balanceError === null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState<Operation | null>(null);
	const [confirmed, setConfirmed] = useState<string | null>(null);
	const [enteredRecipient, setRecipient] = useState("");
	const recipient = sendRecipient ?? enteredRecipient;
	const [amount, setAmount] = useState("");
	const busy = disabled || pending !== null;

	async function copyAddress(animate: boolean) {
		const session = sessionRef.current;
		if (disabled || !session?.active) return;
		const sequence = ++session.copySequence;
		clearTimeout(session.copyTimeout);
		setCopyMotion(animate);
		setCopyResult(null);
		let result: "copied" | "failed";
		try {
			await navigator.clipboard.writeText(session.wallet.address);
			result = "copied";
		} catch {
			result = "failed";
		}
		// A late clipboard result belongs only to the session and attempt that started it.
		if (!session.active || sessionRef.current !== session || session.copySequence !== sequence)
			return;
		setCopyResult(result);
		session.copyTimeout = setTimeout(() => {
			if (session.active && sessionRef.current === session && session.copySequence === sequence) {
				setCopyResult(null);
			}
		}, 2_000);
	}

	function openSend() {
		if (disabled || sessionRef.current?.inFlight) return;
		flushSync(() => setSendOpen(true));
		recipientRef.current?.focus();
	}

	function cancelSend() {
		if (disabled || sessionRef.current?.inFlight) return;
		flushSync(() => setSendOpen(false));
		sendButtonRef.current?.focus();
	}

	const loadBalance = useCallback((session: WalletSession, maxAgeMs = 0) => {
		return preloadAccountWalletDisplay(session.wallet, { maxAgeMs });
	}, []);

	useEffect(() => {
		const session: WalletSession = { wallet, active: true, inFlight: false, copySequence: 0 };
		sessionRef.current = session;
		setCopyResult(null);
		setCopyMotion(false);
		setConfirmed(null);
		setError(null);
		setPending(null);
		void loadBalance(session, BALANCE_REVISIT_MAX_AGE_MS);
		const onFocus = () => {
			if (session.inFlight) return;
			void loadBalance(session);
		};
		window.addEventListener("focus", onFocus);
		return () => {
			session.active = false;
			clearTimeout(session.copyTimeout);
			clearTimeout(session.confirmationTimeout);
			// Stop this view's approval and confirmation wait. A submitted transfer remains on-chain.
			session.controller?.abort();
			window.removeEventListener("focus", onFocus);
		};
	}, [wallet, loadBalance]);

	async function send() {
		const session = sessionRef.current;
		if (disabled || activityBlocked || !session?.active || session.inFlight) return;
		// Lock synchronously before awaiting or waiting for React to disable controls.
		session.inFlight = true;
		setPending("send");
		setConfirmed(null);
		setError(null);
		try {
			session.controller = new AbortController();
			const signature = await session.wallet.sendSol({
				recipient,
				amount,
				signal: session.controller.signal,
			});
			invalidateAccountWalletDisplay(session.wallet);
			if (session.active) {
				setConfirmed(signature);
				// Balance failure is separate from transaction success. Never suggest sending again.
				if (onTransferConfirmed) {
					void loadBalance(session);
					session.confirmationTimeout = setTimeout(() => {
						if (!session.active || sessionRef.current !== session) return;
						session.inFlight = false;
						session.controller = undefined;
						setPending(null);
						setSendOpen(false);
						setAmount("");
						setConfirmed(null);
						try {
							onTransferConfirmed(signature);
						} catch {
							// A host dismissal failure does not change the confirmed transfer.
						}
					}, 1_500);
					return;
				}
				await loadBalance(session);
			}
		} catch (cause) {
			if (session.active) setError(errorMessage(cause));
		}
		if (session.active) {
			session.inFlight = false;
			session.controller = undefined;
			setPending(null);
		}
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		void send();
	}

	return (
		<section
			ref={pageRef}
			{...stylex.props(d.root, theme === "dark" && accountDarkTheme)}
			style={rounding.style}
			aria-label={walletLabel}
			aria-busy={pending !== null || balanceLoading}
		>
			<h2 id={titleId} {...stylex.props(s.heading)}>
				{sendOpen ? "Send funds" : "Your account"}
			</h2>
			<div hidden={sendOpen} {...stylex.props(d.overview, sendOpen && d.hidden)}>
				<div hidden={activityVisible} {...stylex.props(d.overview, activityVisible && d.hidden)}>
					<WalletBalance
						balance={balance === null ? null : formatSol(balance)}
						loading={balanceLoading}
					/>
					{showAddress && (
						<AccountConnections
							providerSession={false}
							onVerifyPasskey={onVerifyPasskey}
							disabled={disabled || pending === "send"}
							walletAddress={
								<AccountWalletAddress
									address={wallet.address}
									copyMotion={copyMotion}
									copyResult={copyResult}
									onCopy={(animate) => void copyAddress(animate)}
									disabled={disabled}
								/>
							}
						/>
					)}
				</div>
			</div>
			{wallet.getPendingTransaction && (
				<AccountWalletTransaction
					wallet={wallet}
					showDiscoveryError={false}
					disabled={disabled || pending === "send"}
					onTransferConfirmed={onTransferConfirmed}
					onVisibilityChange={setActivityVisible}
					onMutationBlockedChange={setActivityBlocked}
					onReconciled={() => {
						flushSync(() => setActivityVisible(false));
						sendButtonRef.current?.focus();
						const session = sessionRef.current;
						if (session?.active && !session.inFlight) {
							invalidateAccountWalletDisplay(session.wallet);
							void loadBalance(session);
						}
					}}
				/>
			)}
			{(!activityVisible || sendOpen) && error && (
				<p id={errorId} {...stylex.props(d.transactionError)} role="alert">
					{error}
				</p>
			)}
			{(!activityVisible || sendOpen) && confirmed && !onTransferConfirmed && (
				<p {...stylex.props(d.copy)} role="status">
					SOL sent.{" "}
					{localnet ? (
						<span aria-label="Confirmed transaction signature">{confirmed}</span>
					) : (
						<a
							{...stylex.props(d.link)}
							href={`https://explorer.solana.com/tx/${encodeURIComponent(confirmed)}?cluster=${network}`}
							target="_blank"
							rel="noopener noreferrer"
						>
							View confirmed transaction
						</a>
					)}
				</p>
			)}
			<WalletSendForm
				sendOpen={sendOpen}
				sendFormId={sendFormId}
				recipientRef={recipientRef}
				recipient={recipient}
				recipientReadOnly={sendRecipient !== undefined}
				setRecipient={setRecipient}
				amount={amount}
				availableBalance={balance === null ? undefined : formatSol(balance)}
				setAmount={setAmount}
				busy={busy}
				submissionBlocked={activityBlocked}
				sending={pending === "send"}
				confirmed={Boolean(confirmed && onTransferConfirmed)}
				errorDescription={error ? errorId : undefined}
				onSubmit={submit}
				onCancel={cancelSend}
			/>
			<div
				hidden={sendOpen || activityVisible}
				{...stylex.props(
					onDeposit ? d.actions : e.root,
					d.bottomActions,
					(sendOpen || activityVisible) && d.hidden,
				)}
			>
				{onDeposit && (
					<div ref={depositButtonRef} {...stylex.props(e.root)}>
						<AccountButton
							type="button"
							xstyle={[s.action, s.primary]}
							disabled={disabled || pending === "send"}
							onClick={onDeposit}
						>
							<AccountDepositIcon />
							Deposit
						</AccountButton>
					</div>
				)}
				<AccountButton
					ref={sendButtonRef}
					type="button"
					variant="secondary"
					xstyle={[s.action, s.deny]}
					disabled={busy}
					aria-expanded={sendOpen}
					aria-controls={sendFormId}
					onClick={openSend}
				>
					<ArrowUpRightIcon size={24} aria-hidden="true" />
					Send
				</AccountButton>
			</div>
		</section>
	);
}
