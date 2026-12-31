import "../shared/styles.css";
import { connectWallet, recover, transfer, walletActions } from "../shared/wallet";
const controller = new AbortController();
const status = document.querySelector<HTMLElement>("#status")!;
let busy = false;
const wallet = await connectWallet(controller.signal);
const updateControls = () => {
	const allowed = walletActions(wallet.getState());
	for (const [id, enabled] of Object.entries({
		...allowed,
		authorize: allowed.review,
		recover: true,
		disconnect: true,
	})) {
		const button = document.querySelector<HTMLButtonElement>(`#${id}`);
		if (button) button.disabled = busy || !enabled;
	}
};
const unsubscribe = wallet.subscribe(updateControls);
const run = async (action: () => Promise<unknown>) => {
	if (busy) return;
	busy = true;
	updateControls();
	try {
		const result = await action();
		status.textContent =
			JSON.stringify(result, (_, value) => (typeof value === "bigint" ? String(value) : value)) ??
			wallet.getState().status;
	} catch (error) {
		status.textContent = String(error);
	} finally {
		busy = false;
		updateControls();
	}
};
document
	.querySelector("#authorize")!
	.addEventListener("click", () => void run(() => wallet.authorize()));
document
	.querySelector("#activate")!
	.addEventListener(
		"click",
		() =>
			void run(async () =>
				(await wallet.operations.activate({ operationId: "activate-starter-v1" })).wait(),
			),
	);
document
	.querySelector("#send")!
	.addEventListener(
		"click",
		() =>
			void run(() =>
				transfer(
					wallet,
					(document.querySelector("#recipient") as HTMLInputElement).value,
					(document.querySelector("#amount") as HTMLInputElement).value,
				),
			),
	);
document
	.querySelector("#recover")!
	.addEventListener("click", () => void run(() => recover(wallet)));
document.querySelector("#disconnect")!.addEventListener("click", () => {
	wallet.disconnect();
	status.textContent = "Disconnected locally";
});
void run(() => recover(wallet));
window.addEventListener(
	"pagehide",
	() => {
		controller.abort();
		unsubscribe();
		wallet.close();
	},
	{ once: true },
);
