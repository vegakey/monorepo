import { AccountPasskeyWalletPendingError } from "./email-passkey";
import {
	isActiveVegakeyEmailUser,
	sameVegakeyAccount,
	watchAccountSessionExpiry,
} from "./account-identity";
import { rememberAccount } from "./account-hint";
import { useActiveCookieIdentity } from "./use-active-cookie-identity";
import {
	type FormEvent,
	useEffect,
	useReducer,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type {
	EmailAuthAdapter,
	EmailSignInStep,
	VegakeyEmailSignInProps,
	VegakeyEmailUser,
} from "./accounts-email";

// Cancellation invalidates the whole operation, including a native passkey prompt.
function createRequestLifecycle() {
	let revision = 0;
	let pending = false;
	let controller: AbortController | undefined;
	const listeners = new Set<() => void>();
	function publish(value: boolean) {
		pending = value;
		for (const listener of listeners) listener();
	}
	return {
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getSnapshot: () => pending,
		begin() {
			revision += 1;
			controller = new AbortController();
			publish(true);
			return { revision, signal: controller.signal };
		},
		isCurrent: (value: number) => value === revision,
		finish(value: number) {
			if (value === revision) publish(false);
		},
		cancel() {
			revision += 1;
			controller?.abort();
			publish(false);
		},
	};
}

type State = {
	step: EmailSignInStep;
	email: string;
	password: string;
	error: string;
	walletSetup: AccountPasskeyWalletPendingError | null;
	user: VegakeyEmailUser | null;
	verifiedUser: VegakeyEmailUser | null;
	cooldown: number;
	otpRevision: number;
};
const initialState: State = {
	step: "identifier",
	email: "",
	password: "",
	error: "",
	walletSetup: null,
	user: null,
	verifiedUser: null,
	cooldown: 0,
	otpRevision: 0,
};

async function confirmedUser(
	adapter: EmailAuthAdapter,
	email: string,
	signal: AbortSignal,
	expectedIdentity?: VegakeyEmailUser,
) {
	signal.throwIfAborted();
	const user = await adapter.getSession();
	signal.throwIfAborted();
	if (
		!isActiveVegakeyEmailUser(user) ||
		user.email?.trim().toLowerCase() !== email ||
		(expectedIdentity && !sameVegakeyAccount(user, expectedIdentity))
	)
		throw new Error("Your signed-in account could not be confirmed. Try again.");
	rememberAccount();
	return user;
}

export function useEmailSignIn({
	adapter,
	disabled = false,
	onAuthenticated,
	onStepChange,
	onPendingChange,
}: VegakeyEmailSignInProps) {
	const passkeyRequired = adapter.passkeyRequired ?? false;
	const [state, update] = useReducer(
		(current: State, patch: Partial<State>) => ({ ...current, ...patch }),
		initialState,
	);
	const [requests] = useState(createRequestLifecycle);
	const activeUser = useActiveCookieIdentity(state.user);
	const onStepChangeRef = useRef(onStepChange);
	useEffect(() => {
		onStepChangeRef.current = onStepChange;
	}, [onStepChange]);
	useEffect(
		() =>
			watchAccountSessionExpiry(state.user, () => {
				requests.cancel();
				update({
					step: "identifier",
					user: null,
					verifiedUser: null,
					walletSetup: null,
					password: "",
					error: "Your account session expired. Sign in again.",
				});
				onStepChangeRef.current?.("identifier", state.user?.email ?? "");
			}),
		[requests, state.user],
	);
	const pending = useSyncExternalStore(
		requests.subscribe,
		requests.getSnapshot,
		requests.getSnapshot,
	);
	useEffect(() => () => onPendingChange?.(false), [onPendingChange]);
	useEffect(() => () => requests.cancel(), [adapter, disabled, requests]);
	useEffect(() => {
		if (!state.cooldown) return;
		const timer = setTimeout(() => update({ cooldown: Math.max(0, state.cooldown - 1) }), 1000);
		return () => clearTimeout(timer);
	}, [state.cooldown]);

	function move(step: EmailSignInStep, email = state.email) {
		update({ step });
		onStepChange?.(step, email);
	}
	function complete(user: VegakeyEmailUser) {
		if (!isActiveVegakeyEmailUser(user)) {
			update({ error: "Your account session expired. Sign in again.", user: null });
			move("identifier");
			return;
		}
		update({ user, verifiedUser: null, walletSetup: null });
		move("complete", user.email ?? "");
		onAuthenticated?.(user);
	}
	async function execute<T>(
		operation: (signal: AbortSignal) => Promise<T>,
		feedback: "inline" | "surface" = "surface",
		onSuccess?: (value: T) => void,
	): Promise<{ ok: true; value: T } | { ok: false }> {
		if (disabled || requests.getSnapshot()) return { ok: false };
		const current = requests.begin();
		onPendingChange?.(true, feedback);
		update({ error: "" });
		try {
			const value = await operation(current.signal);
			if (!requests.isCurrent(current.revision)) return { ok: false };
			// Commit the next view before publishing idle so the old form cannot flash back.
			onSuccess?.(value);
			return { ok: true, value };
		} catch (cause) {
			if (requests.isCurrent(current.revision)) {
				if (cause instanceof AccountPasskeyWalletPendingError) move("wallet-setup");
				update({
					error:
						cause instanceof Error || cause instanceof DOMException
							? cause.message
							: "Sign-in failed. Try again.",
					otpRevision: state.otpRevision + 1,
					...(cause instanceof AccountPasskeyWalletPendingError ? { walletSetup: cause } : {}),
				});
			}
			return { ok: false };
		} finally {
			requests.finish(current.revision);
			if (!requests.getSnapshot()) onPendingChange?.(false, feedback);
		}
	}
	async function begin(event: FormEvent) {
		event.preventDefault();
		const email = state.email.trim().toLowerCase();
		await execute(
			() => adapter.start({ email }),
			"inline",
			({ next }) => {
				update({
					email,
					password: "",
					verifiedUser: null,
					cooldown: next === "verification" ? 30 : 0,
				});
				move(next, email);
			},
		);
	}
	async function submitPassword(event: FormEvent) {
		event.preventDefault();
		const password = state.password;
		update({ password: "" });
		const result = await execute(async (signal) => {
			await adapter.password({
				email: state.email,
				password,
				mode: state.step === "create-password" ? "create" : "sign-in",
			});
			return prepare(await confirmedUser(adapter, state.email, signal), signal);
		});
		if (result.ok) complete(result.value);
	}
	async function prepare(user: VegakeyEmailUser, signal: AbortSignal) {
		if (!adapter.prepareSignIn) return user;
		signal.throwIfAborted();
		update({ verifiedUser: user });
		move("wallet-setup", user.email ?? "");
		await adapter.prepareSignIn({ signal, expectedIdentity: user });
		signal.throwIfAborted();
		return confirmedUser(adapter, state.email, signal, user);
	}
	async function enroll(user: VegakeyEmailUser, signal: AbortSignal) {
		signal.throwIfAborted();
		update({ verifiedUser: user });
		if (adapter.createPasskey) {
			// Enrollment adapters can include wallet setup. Leave the code form before
			// starting either inventory, the native ceremony, or the wallet work.
			move("wallet-setup", user.email ?? "");
			if (adapter.hasPasskey) {
				try {
					const enrolled = await adapter.hasPasskey({ signal, expectedIdentity: user });
					const confirmed = await confirmedUser(adapter, state.email, signal, user);
					if (enrolled) return confirmed;
				} catch (cause) {
					signal.throwIfAborted();
					// Keep optional setup recoverable without treating a failed lookup as an empty list.
					move("create-passkey", user.email ?? "");
					throw cause;
				}
			}
			try {
				await adapter.createPasskey({ signal, expectedIdentity: user });
			} catch (cause) {
				signal.throwIfAborted();
				// Only a failed ceremony can offer enrollment again. A saved credential
				// must keep its own resume operation instead of creating another key.
				if (!(cause instanceof AccountPasskeyWalletPendingError))
					move("create-passkey", user.email ?? "");
				throw cause;
			}
			signal.throwIfAborted();
			return confirmedUser(adapter, state.email, signal, user);
		}
		return user;
	}
	async function verify(otp: string) {
		const result = await execute(async (signal) => {
			await adapter.verify({ email: state.email, otp });
			signal.throwIfAborted();
			if (adapter.verificationMode !== "sign-in") return null;
			return prepare(
				await enroll(await confirmedUser(adapter, state.email, signal), signal),
				signal,
			);
		});
		if (!result.ok) return;
		update({ otpRevision: state.otpRevision + 1, password: "" });
		if (result.value) complete(result.value);
		else move("create-password");
	}
	async function createPasskey() {
		if (!state.verifiedUser || state.step !== "create-passkey" || state.walletSetup) return;
		const user = state.verifiedUser;
		const result = await execute(async (signal) => {
			await confirmedUser(adapter, state.email, signal, user);
			return prepare(await enroll(user, signal), signal);
		});
		if (result.ok) complete(result.value);
	}
	async function retryWalletSetup() {
		if (!state.verifiedUser || state.step !== "wallet-setup" || !state.error) return;
		const user = state.verifiedUser;
		const result = await execute(async (signal) => {
			move("wallet-setup", user.email ?? "");
			await confirmedUser(adapter, state.email, signal, user);
			if (state.walletSetup) {
				if (!sameVegakeyAccount(state.walletSetup.expectedIdentity, user))
					throw new Error("Your signed-in account could not be confirmed. Try again.");
				const resumed = await state.walletSetup.resume({ signal });
				signal.throwIfAborted();
				if (!sameVegakeyAccount(resumed, user))
					throw new Error("Your signed-in account could not be confirmed. Try again.");
				update({ walletSetup: null });
			}
			return prepare(await confirmedUser(adapter, state.email, signal, user), signal);
		});
		if (result.ok) complete(result.value);
	}
	async function skipPasskey() {
		if (state.walletSetup || state.step === "wallet-setup" || passkeyRequired) return;
		const result = await execute(async (signal) =>
			prepare(
				await confirmedUser(adapter, state.email, signal, state.verifiedUser ?? undefined),
				signal,
			),
		);
		if (result.ok) complete(result.value);
	}
	async function resend() {
		if (state.cooldown > 0) return;
		const result = await execute(() => adapter.start({ email: state.email }), "inline");
		if (result.ok) update({ cooldown: 30, otpRevision: state.otpRevision + 1 });
	}
	function back() {
		if (disabled || pending || state.walletSetup) return;
		update({ password: "", error: "", verifiedUser: null, otpRevision: state.otpRevision + 1 });
		move("identifier");
	}
	function cancel() {
		requests.cancel();
		onPendingChange?.(false, "surface");
		update({ ...initialState, email: state.email, otpRevision: state.otpRevision + 1 });
		move("identifier");
	}
	return {
		...state,
		user: activeUser ?? null,
		pending,
		blocked: disabled || pending,
		update,
		begin,
		submitPassword,
		verify,
		resend,
		back,
		createPasskey,
		retryWalletSetup,
		skipPasskey,
		cancel,
	};
}
