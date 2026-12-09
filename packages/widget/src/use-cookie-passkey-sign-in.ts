import { useCallback, useEffect, useRef, useState } from "react";
import type { EmailAuthAdapter, VegakeyEmailUser } from "./accounts-email";
import { isActiveVegakeyEmailUser, sameVegakeyAccount } from "./account-identity";
import { AccountPasskeyWalletPendingError } from "./email-passkey";

export function useCookiePasskeySignIn(
	adapter: EmailAuthAdapter | undefined,
	onAuthenticated: (adapter: EmailAuthAdapter, user: VegakeyEmailUser) => void,
	enabled: boolean,
	onStart?: () => void,
) {
	const pending = useRef<AbortController | null>(null);
	const onAuthenticatedRef = useRef(onAuthenticated);
	useEffect(() => {
		onAuthenticatedRef.current = onAuthenticated;
	}, [onAuthenticated]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [walletSetupView, setWalletSetup] = useState<{
		adapter: EmailAuthAdapter;
		createAccount: EmailAuthAdapter["createAccountWithPasskey"];
		error: AccountPasskeyWalletPendingError;
	} | null>(null);
	const walletSetup =
		walletSetupView &&
		walletSetupView.adapter === adapter &&
		walletSetupView.createAccount === adapter?.createAccountWithPasskey
			? walletSetupView.error
			: null;
	useEffect(
		() => () => pending.current?.abort(),
		[
			adapter,
			adapter?.signInWithPasskey,
			adapter?.tryImmediateSignIn,
			adapter?.signInWithPhone,
			adapter?.createAccountWithPasskey,
			adapter?.hasRememberedPasskey,
			enabled,
		],
	);
	function signIn(phone = false, createAccount = false, resumeWallet = false) {
		const recovery = resumeWallet ? walletSetup : null;
		const authenticate = recovery
			? (input: { signal: AbortSignal }) => recovery.resume(input)
			: createAccount
				? adapter?.createAccountWithPasskey
				: phone
					? adapter?.signInWithPhone
					: adapter?.tryImmediateSignIn
						? async (input: { signal: AbortSignal }) => {
								const result = await adapter.tryImmediateSignIn!(input);
								input.signal.throwIfAborted();
								if (result.status === "authenticated") return result.user;
								if (!adapter.signInWithPasskey) throw new Error("Passkey sign-in is unavailable.");
								return adapter.signInWithPasskey(input);
							}
						: adapter?.signInWithPasskey;
		if (!enabled || !adapter || !authenticate || pending.current || (resumeWallet && !recovery))
			return;
		onStart?.();
		const controller = new AbortController();
		pending.current = controller;
		setBusy(true);
		setError("");
		let operation: Promise<VegakeyEmailUser>;
		try {
			operation = authenticate.call(adapter, { signal: controller.signal });
		} catch (cause) {
			operation = Promise.reject(cause);
		}
		return operation
			.then((user) => {
				if (controller.signal.aborted) return;
				if (
					!isActiveVegakeyEmailUser(user) ||
					(recovery && !sameVegakeyAccount(user, recovery.expectedIdentity))
				)
					throw new Error("Your signed-in account could not be confirmed. Try again.");
				setWalletSetup(null);
				onAuthenticatedRef.current(adapter, user);
			})
			.catch((cause: unknown) => {
				if (!controller.signal.aborted) {
					if (cause instanceof AccountPasskeyWalletPendingError)
						setWalletSetup({
							adapter,
							createAccount: adapter.createAccountWithPasskey,
							error: cause,
						});
					const interrupted =
						(cause instanceof Error || cause instanceof DOMException) &&
						(cause.name === "NotAllowedError" || cause.name === "AbortError");
					if (!resumeWallet && !createAccount && !phone && interrupted) {
						setError("Passkey sign-in did not complete. Try again.");
					} else
						setError(
							phone && interrupted
								? "Phone sign-in did not complete. Try again."
								: cause instanceof Error
									? cause.message
									: "Passkey sign-in failed. Try again.",
						);
				}
			})
			.finally(() => {
				if (pending.current === controller) {
					pending.current = null;
					setBusy(false);
				}
			});
	}

	const clearError = useCallback(() => {
		setError("");
	}, []);
	return {
		signIn,
		busy,
		error,
		walletSetup,
		finishWalletSetup: () => signIn(false, false, true),
		clearError,
	};
}
