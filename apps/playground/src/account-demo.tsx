import {
	VegakeyAccountSurface,
	VegakeyAccountPermission,
	type VegakeyAccountButtonStyle,
	type VegakeyAccountSecurityOptions,
	type VegakeyDevnetWallet,
	type VegakeyEmailUser,
	type VegakeyPaymentRequestDetails,
	preloadAccountReceive,
	preloadAccountWalletDisplay,
} from "@vegakey/widget";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { demonstratorAccountClient } from "./account-client";
import { playgroundAccountWalletService, playgroundEmailAuth } from "./account-email-auth";
import { verifyPlaygroundPasskey } from "./passkey-demo";
import {
	getPlaygroundSignIn,
	getPlaygroundSignInRevision,
	subscribePlaygroundSignIn,
} from "./playground-sign-in";
import {
	playgroundNetwork,
	playgroundNetworkLabel,
	playgroundTestWalletEnabled,
} from "./localnet-config";
import { getPlaygroundWallet } from "./playground-wallet";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";
import { approvePlaygroundPayment } from "./account-payment";
import { getLocalnetSignInPermissions } from "./account-permissions";
import { resolveAccountUrl } from "./components/portal-header-links";
import { vegakeyRuntimeOrigin } from "./runtime-config";

import { accountSurfaceMode, isAccountExperience, type AccountMode } from "./account-pages";

const signInPermissions = [
	VegakeyAccountPermission.UserId,
	VegakeyAccountPermission.Email,
	VegakeyAccountPermission.WalletAddress,
] as const;

const identityPermissions = [
	VegakeyAccountPermission.UserId,
	VegakeyAccountPermission.Email,
	VegakeyAccountPermission.Name,
] as const;

type Props = {
	mode: AccountMode;
	appearance: "light" | "dark";
	buttonStyle?: VegakeyAccountButtonStyle | undefined;
	security?: VegakeyAccountSecurityOptions | undefined;
	emailEnabled?: boolean | undefined;
	loading?: boolean;
	onDeny?: () => void;
	onClose?: () => void;
};

/** Identity sign-in is independent of wallet and grant actions. */
export function AccountDemo({
	mode,
	appearance,
	buttonStyle,
	security,
	emailEnabled = true,
	loading = false,
	onDeny,
	onClose,
}: Props) {
	const accountExperience = isAccountExperience(mode);
	const surfaceMode = accountSurfaceMode(mode);
	const needsWallet =
		playgroundTestWalletEnabled &&
		["account", "payment-request", "deposit", "receive"].includes(surfaceMode);
	const revision = useSyncExternalStore(
		subscribePlaygroundSignIn,
		getPlaygroundSignInRevision,
		() => 0,
	);
	const initialDisplay = useSyncExternalStore(
		playgroundEmailAuth.subscribeWalletDisplay,
		() => playgroundEmailAuth.getWalletDisplay(playgroundNetwork),
		() => null,
	);
	const [loadedWallet, setTestWallet] = useState<VegakeyDevnetWallet | undefined>(
		() => initialDisplay?.wallet,
	);
	const [walletRevision, setWalletRevision] = useState(revision);
	const walletIdentity = useRef<VegakeyEmailUser | null>(initialDisplay?.identity ?? null);
	const testWallet =
		initialDisplay?.wallet ??
		(walletIdentity.current ? undefined : walletRevision === revision ? loadedWallet : undefined);
	const [testWalletError, setTestWalletError] = useState<string>();
	const receiving = mode === "receive" || mode === "deposit";
	const [receivingDestination, setReceivingDestination] = useState<{
		address: string;
		revision: number;
	}>();
	const receiveAddress =
		receiving && receivingDestination?.revision === revision
			? receivingDestination.address
			: undefined;
	const refreshBalance = !receiving;
	const executablePayment =
		surfaceMode === "payment-request" &&
		(playgroundNetwork === "devnet" || playgroundNetwork === "localnet");
	useEffect(() => {
		if (!needsWallet) return;
		const controller = new AbortController();
		const cached = playgroundEmailAuth.getWalletDisplay(playgroundNetwork);
		setTestWallet(cached?.wallet);
		walletIdentity.current = cached?.identity ?? null;
		setWalletRevision(revision);
		setTestWalletError(undefined);
		setReceivingDestination(undefined);
		async function loadWallet() {
			if (receiving) {
				const address = await playgroundEmailAuth.loadWalletReceiveAddress({
					expectedNetwork: playgroundNetwork,
					signal: controller.signal,
				});
				controller.signal.throwIfAborted();
				if (address) {
					setReceivingDestination({ address, revision });
					const current = playgroundEmailAuth.getWalletDisplay(playgroundNetwork);
					walletIdentity.current = current?.identity ?? null;
					return current?.binding.address === address ? current.wallet : undefined;
				}
			} else {
				const display = await playgroundEmailAuth.loadWalletDisplay({
					expectedNetwork: playgroundNetwork,
					signal: controller.signal,
					reuseDisplay: true,
					refreshBalance,
				});
				controller.signal.throwIfAborted();
				if (display) {
					walletIdentity.current = display.identity;
					return display.wallet;
				}
			}
			walletIdentity.current = null;
			// Only a confirmed missing cookie session may open the separate sample wallet.
			const wallet = await getPlaygroundWallet(playgroundNetwork);
			controller.signal.throwIfAborted();
			preloadAccountReceive(wallet.address);
			if (refreshBalance) void preloadAccountWalletDisplay(wallet).catch(() => {});
			return wallet;
		}
		void loadWallet()
			.then((wallet) => {
				if (!controller.signal.aborted) {
					setTestWallet(wallet);
					setWalletRevision(revision);
					setTestWalletError(undefined);
				}
			})
			.catch((error: unknown) => {
				if (!controller.signal.aborted)
					setTestWalletError(
						error instanceof Error ? error.message : "Your wallet is unavailable. Try again.",
					);
			});
		return () => controller.abort();
	}, [needsWallet, revision, refreshBalance, receiving]);
	const demonstratorPage =
		mode === "sign-in-review" || mode === "email-review" || mode === "deposit" || mode === "receive"
			? mode
			: undefined;
	const titleId = useId();
	const descriptionId = useId();
	// Stable demo-only display metadata. It does not create a session or enforce expiry.
	const [previewExpiresAt] = useState(() => Date.now() + 7 * 24 * 60 * 60 * 1000);
	const signInExpiresAt = previewExpiresAt;
	const grantDetails = useMemo(
		() =>
			!accountExperience && playgroundNetwork === "localnet"
				? getLocalnetSignInPermissions()
				: undefined,
		[accountExperience],
	);
	const completeIdentitySignIn = useCallback(
		(user: VegakeyEmailUser) => {
			playgroundEmailAuth.completeIdentitySignIn(user);
			onClose?.();
		},
		[onClose],
	);
	const approvePreviewSignIn = useCallback(async (signal: AbortSignal) => {
		if (!playgroundEmailAuth.signInWithPasskey)
			throw new Error("Account passkey verification is unavailable. Try again later.");
		await playgroundEmailAuth.signInWithPasskey({ signal });
		signal.throwIfAborted();
	}, []);
	const verifyAccountPasskey = useCallback(
		async (signal: AbortSignal) => {
			if (!testWallet) throw new Error("Wait for your wallet to load, then try again.");
			if (walletIdentity.current) {
				await playgroundAccountWalletService.connect({
					expectedIdentity: walletIdentity.current,
					signal,
				});
				return;
			}
			if (getPlaygroundSignIn() === "email") {
				if (!playgroundEmailAuth.signInWithPasskey)
					throw new Error("Account passkey verification is unavailable. Try again later.");
				await playgroundEmailAuth.signInWithPasskey({ signal });
				return;
			}
			await verifyPlaygroundPasskey(
				signal,
				JSON.stringify({
					purpose: "vegakey-playground-account-passkey-verification",
					origin: window.location.origin,
					network: playgroundNetwork,
					address: testWallet.address,
				}),
			);
		},
		[testWallet],
	);
	const approvePayment = useCallback(
		async (request: VegakeyPaymentRequestDetails, signal: AbortSignal, onApproved: () => void) => {
			await approvePlaygroundPayment({
				request,
				wallet: testWallet,
				network: playgroundNetwork,
				signal,
				onApproved,
				isCurrent: () => revision === getPlaygroundSignInRevision(),
			});
		},
		[testWallet, revision],
	);
	return (
		<VegakeyAccountSurface
			key={`${mode}:${surfaceMode}`}
			client={accountExperience || mode === "agent-access" ? undefined : demonstratorAccountClient}
			mode={surfaceMode}
			demonstratorPage={demonstratorPage}
			devnetWallet={needsWallet && playgroundNetwork === "devnet" ? testWallet : undefined}
			devnetWalletError={
				needsWallet && playgroundNetwork === "devnet" ? testWalletError : undefined
			}
			localnetWallet={needsWallet && playgroundNetwork === "localnet" ? testWallet : undefined}
			localnetWalletError={
				needsWallet && playgroundNetwork === "localnet" ? testWalletError : undefined
			}
			demoWalletLoading={needsWallet && !testWallet && !testWalletError && !receiveAddress}
			receiveAddress={receiveAddress}
			testnetWallet={needsWallet && playgroundNetwork === "testnet" ? testWallet : undefined}
			testnetWalletError={
				needsWallet && playgroundNetwork === "testnet" ? testWalletError : undefined
			}
			grantDetails={surfaceMode === "sign-in" ? grantDetails : undefined}
			signInRequestKind={mode === "sign-in-review" || mode === "email-review" ? "grant" : undefined}
			onAuthenticated={accountExperience ? completeIdentitySignIn : undefined}
			onApproveDemoSignIn={
				mode === "sign-in-review" || mode === "email-review" ? approvePreviewSignIn : undefined
			}
			paymentRequest={
				surfaceMode === "payment-request"
					? {
							id: `incinerator-payment:${playgroundNetwork}:${revision}:${testWallet?.address ?? "loading"}`,
							amount: "0.12 SOL",
							currency: "SOL",
							recipient: PLAYGROUND_SEND_RECIPIENT,
							note: "Incinerator transfer",
							accountLabel:
								testWallet?.address ?? (testWalletError ? "Wallet unavailable" : "Loading wallet…"),
							networkLabel: playgroundNetworkLabel,
							funding:
								mode === "payment-ready"
									? { status: "ready" }
									: { status: "required", shortfall: "0.12 SOL" },
						}
					: undefined
			}
			onApprovePayment={executablePayment ? approvePayment : undefined}
			appearance={appearance}
			network={playgroundNetwork}
			buttonStyle={buttonStyle}
			security={security}
			emailAuth={accountExperience ? playgroundEmailAuth : undefined}
			emailEnabled={emailEnabled}
			requestingOrigin={window.location.origin}
			requestingAppName="Vegakey Playground"
			signInExpiresAt={
				surfaceMode === "sign-in" && !accountExperience ? signInExpiresAt : undefined
			}
			agentConnection={
				mode === "agent-access"
					? {
							accountUrl: resolveAccountUrl(
								window.location.hostname,
								vegakeyRuntimeOrigin("account"),
								window.location.origin,
							),
						}
					: undefined
			}
			requestedPermissions={
				accountExperience
					? identityPermissions
					: surfaceMode === "sign-in" && !grantDetails
						? signInPermissions
						: undefined
			}
			demonstrator={playgroundTestWalletEnabled}
			onVerifyPasskey={playgroundTestWalletEnabled && testWallet ? verifyAccountPasskey : undefined}
			loading={loading || (executablePayment && !testWallet && !testWalletError)}
			titleId={titleId}
			descriptionId={descriptionId}
			onDeny={onDeny}
			onClose={onClose}
		/>
	);
}
