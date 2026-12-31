"use client";
import { useEffect, useRef, useState } from "react";
import {
	VegakeyWalletSessionProvider,
	useWalletSession,
	useAuthorize,
	useActivate,
	useTransfer,
	useWalletOperation,
} from "@vegakey/react";
import {
	connectWallet,
	recover,
	validateTransferInput,
	walletActions,
	type Wallet,
} from "./wallet";
/** This component owns the client. The provider observes it and does not dispose it. */
export function WalletApp() {
	const [wallet, setWallet] = useState<Wallet | null>(null);
	const [error, setError] = useState("");
	useEffect(() => {
		const controller = new AbortController();
		let current: Wallet | undefined;
		void connectWallet(controller.signal)
			.then((client) => {
				if (controller.signal.aborted) {
					client.close();
					return;
				}
				current = client;
				setWallet(client);
			})
			.catch((cause) => {
				if (!controller.signal.aborted) setError(String(cause));
			});
		return () => {
			controller.abort();
			current?.close();
		};
	}, []);
	return wallet ? (
		<VegakeyWalletSessionProvider client={wallet}>
			<WalletControls />
		</VegakeyWalletSessionProvider>
	) : (
		<p role="status">{error || "Connecting"}</p>
	);
}
function WalletControls() {
	const session = useWalletSession();
	const authorization = useAuthorize();
	const activation = useActivate();
	const payment = useTransfer();
	const [operationId, setOperationId] = useState(
		() => localStorage.getItem("wallet-pending-operation") ?? "",
	);
	const operation = useWalletOperation(operationId);
	const [message, setMessage] = useState("");
	const [busy, setBusy] = useState(false);
	const [ready, setReady] = useState(false);
	const allowed = walletActions(session);
	const [recipient, setRecipient] = useState("");
	const [amount, setAmount] = useState("1");
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		void recover(session.client)
			.catch((error) => {
				if (mounted.current) setMessage(String(error));
			})
			.finally(() => {
				if (mounted.current) setReady(true);
			});
		return () => {
			mounted.current = false;
		};
	}, [session.client]);
	const run = (action: () => Promise<unknown>) => {
		if (busy) return;
		setBusy(true);
		// Invoke immediately so authorize can reserve its popup in the click gesture.
		let result: Promise<unknown>;
		try {
			result = action();
		} catch (error) {
			result = Promise.reject(error);
		}
		void result
			.then((resultValue) => {
				if (mounted.current)
					setMessage(
						JSON.stringify(resultValue, (_, value) =>
							typeof value === "bigint" ? String(value) : value,
						) ?? session.status,
					);
			})
			.catch((error) => {
				if (mounted.current) setMessage(String(error));
			})
			.finally(() => {
				if (mounted.current) setBusy(false);
			});
	};
	const submitTransfer = async () => {
		if (busy) return;
		setBusy(true);
		try {
			const input = validateTransferInput(session.client, recipient, amount);
			if (localStorage.getItem("wallet-pending-operation"))
				throw new Error("Recover the pending operation first.");
			const id = crypto.randomUUID();
			localStorage.setItem("wallet-pending-operation", id);
			setOperationId(id);
			const handle = await payment.transfer({
				operationId: id,
				...input,
			});
			const state = await handle.wait();
			if (state.outcome !== "pending") localStorage.removeItem("wallet-pending-operation");
			return state;
		} finally {
			setBusy(false);
		}
	};

	return (
		<main data-vegakey-design-system>
			<h1>Native wallet session</h1>
			<p>
				Account sign-in identifies you. Review wallet access, then activate the approved delegate
				before spending.
			</p>
			<p role="status">
				{session.status}. {message}
			</p>
			{session.vaultAddress && <p>Receive SOL: {session.vaultAddress}</p>}
			<button
				disabled={!ready || busy || authorization.isPending || !allowed.review}
				onClick={() => run(() => authorization.authorize())}
			>
				Review wallet access
			</button>
			<button
				disabled={!ready || busy || activation.isPending || !allowed.activate}
				onClick={() =>
					run(async () =>
						(await activation.activate({ operationId: "activate-starter-v1" })).wait(),
					)
				}
			>
				Activate approved access
			</button>
			<label>
				Recipient <input value={recipient} onChange={(event) => setRecipient(event.target.value)} />
			</label>
			<label>
				Lamports{" "}
				<input
					inputMode="numeric"
					value={amount}
					onChange={(event) => setAmount(event.target.value)}
				/>
			</label>
			<button
				disabled={!ready || busy || payment.isPending || !allowed.send}
				onClick={() => {
					void submitTransfer().catch((error) => setMessage(String(error)));
				}}
			>
				Send SOL
			</button>
			<p>Operation: {operation.data?.stage ?? "No retained operation"}</p>
			<button disabled={busy} onClick={() => run(() => recover(session.client))}>
				Reload authority and recover operation
			</button>
			<button
				disabled={busy}
				onClick={() => {
					session.client.disconnect();
					setMessage("Disconnected locally. Retained operations remain recoverable.");
				}}
			>
				Disconnect locally
			</button>
		</main>
	);
}
