import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Cuer } from "cuer";
import * as QrCode from "cuer/QrCode";
import { Profiler, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preloadAccountReceive } from "./account-receive-cache";
import { AccountDeposit } from "./accounts-deposit";

vi.mock("cuer/QrCode", { spy: true });

const address = "So11111111111111111111111111111111111111112";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

function qrGeometry(container: HTMLElement) {
	const svg = container.querySelector("[data-vegakey-deposit-qr]");
	return svg
		? {
				value: svg.getAttribute("data-value"),
				viewBox: svg.getAttribute("viewBox"),
				shapes: svg.innerHTML,
			}
		: null;
}

function cuerGeometry(destination: string) {
	const container = document.createElement("div");
	container.innerHTML = renderToStaticMarkup(
		<Cuer.Root
			value={`solana:${destination}`}
			data-vegakey-deposit-qr=""
			data-value={`solana:${destination}`}
		>
			<Cuer.Finder />
			<Cuer.Cells />
		</Cuer.Root>,
	);
	return qrGeometry(container);
}

function receivePage(destination?: string) {
	return (
		<AccountDeposit
			initialStep="receive"
			address={destination}
			networkLabel="Solana Devnet"
			onDone={vi.fn()}
		/>
	);
}

// Profiler observes the committed DOM before passive effects can fill a blank QR.
function observeFirstCommit(children: ReactNode) {
	const container = document.createElement("div");
	document.body.append(container);
	const commits: ReturnType<typeof qrGeometry>[] = [];
	const wrap = (content: ReactNode) => (
		<Profiler id="receive" onRender={() => commits.push(qrGeometry(container))}>
			{content}
		</Profiler>
	);
	const view = render(wrap(children), { container });
	return { ...view, commits, update: (content: ReactNode) => view.rerender(wrap(content)) };
}

describe("focused SOL receive", () => {
	it("keeps a failed wallet unavailable through deposit navigation and restores its ready address", () => {
		const props = {
			initialStep: "receive" as const,
			networkLabel: "Solana Devnet",
			onDone: vi.fn(),
		};
		const view = render(<AccountDeposit {...props} walletUnavailable />);
		expect(screen.getByText("Your receiving address is unavailable.")).toBeVisible();
		expect(screen.queryByText(/Connect an account provider/)).toBeNull();
		expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Back to deposit" }));
		expect(screen.getByText("Your wallet is unavailable.")).toBeVisible();
		const network = screen.getByRole("button", { name: /Solana Solana Devnet/ });
		expect(network).toBeDisabled();
		fireEvent.click(network);
		expect(screen.getByRole("heading", { name: /^Deposit$/ })).toBeVisible();
		view.rerender(<AccountDeposit {...props} address={address} />);
		expect(network).toBeEnabled();
		fireEvent.click(network);
		expect(screen.getByLabelText("Receiving address")).toHaveTextContent(address);
		expect(screen.getByRole("button", { name: "Copy address" })).toBeEnabled();
	});

	it("shows the preloaded Cuer geometry on the first commit and reuses it after reopen", () => {
		const destination = "11111111111111111111111111111111";
		const expected = cuerGeometry(destination);
		const encode = vi.mocked(QrCode.create);
		encode.mockClear();
		preloadAccountReceive(destination);
		expect(encode).toHaveBeenCalledExactlyOnceWith(`solana:${destination}`);
		const page = (
			<AccountDeposit
				initialStep="receive"
				address={destination}
				networkLabel="Solana Devnet"
				onDone={vi.fn()}
			/>
		);
		const first = observeFirstCommit(page);
		expect(first.commits[0]).toEqual(expected);
		first.unmount();
		const reopened = observeFirstCommit(page);
		expect(reopened.commits[0]).toEqual(expected);
		expect(encode).toHaveBeenCalledTimes(1);
	});

	it("commits the current address geometry immediately and removes it without an address", () => {
		const successor = "1nc1nerator11111111111111111111111111111111";
		const firstExpected = cuerGeometry(address);
		const successorExpected = cuerGeometry(successor);
		expect(successorExpected?.shapes).not.toEqual(firstExpected?.shapes);
		preloadAccountReceive(address);
		const view = observeFirstCommit(receivePage(address));
		expect(view.commits[0]).toEqual(firstExpected);
		view.commits.length = 0;
		view.update(receivePage(successor));
		expect(view.commits[0]).toEqual(successorExpected);
		expect(view.commits.every((commit) => commit?.value === `solana:${successor}`)).toBe(true);
		view.commits.length = 0;
		view.update(receivePage());
		expect(view.commits[0]).toBeNull();
		expect(view.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
		view.commits.length = 0;
		view.update(receivePage(address));
		expect(view.commits[0]).toEqual(firstExpected);
	});

	it("prepares the QR on Deposit before committing Receive funds", () => {
		const destination = "BPFLoaderUpgradeab1e11111111111111111111111";
		const expected = cuerGeometry(destination);
		const encode = vi.mocked(QrCode.create);
		encode.mockClear();
		const view = observeFirstCommit(
			<AccountDeposit address={destination} networkLabel="Solana Devnet" onDone={vi.fn()} />,
		);
		expect(view.commits[0]).toBeNull();
		expect(encode).toHaveBeenCalledExactlyOnceWith(`solana:${destination}`);
		view.commits.length = 0;
		fireEvent.click(screen.getByRole("button", { name: /Solana Solana Devnet/ }));
		expect(view.commits[0]).toEqual(expected);
		expect(encode).toHaveBeenCalledTimes(1);
	});
	it("encodes the full open-amount URI in a focused receive view", () => {
		render(
			<AccountDeposit
				initialStep="receive"
				address={address}
				networkLabel="Solana Devnet"
				onDone={vi.fn()}
			/>,
		);
		const qr = screen.getByRole("img", { name: "SOL receiving address QR code" });
		expect(qr).toHaveAttribute("data-value", `solana:${address}`);
		expect(qr.querySelector("path, rect")).not.toBeNull();
		expect(screen.getByLabelText("Receiving address")).toHaveTextContent(address);
		expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
		expect(screen.queryByRole("region", { name: /wallet|On-chain session/i })).toBeNull();
		expect(screen.queryByText("Total balance")).toBeNull();
	});

	it("copies the exact full address while retaining the control label", async () => {
		const writeText = vi.fn(async () => {});
		vi.stubGlobal("navigator", { clipboard: { writeText } });
		render(
			<AccountDeposit
				initialStep="receive"
				address={address}
				networkLabel="Solana Devnet"
				onDone={vi.fn()}
			/>,
		);
		const copy = screen.getByRole("button", { name: /^Copy address$/ });
		fireEvent.click(copy);
		await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/copied/i));
		expect(writeText).toHaveBeenCalledExactlyOnceWith(address);
		expect(copy).toHaveAccessibleName("Copy address");
		expect(screen.getByLabelText("Receiving address")).toHaveTextContent(address);
	});

	it("keeps the full manual destination when clipboard access fails", async () => {
		vi.stubGlobal("navigator", {
			clipboard: {
				writeText: vi.fn(async () => {
					throw new Error("Denied");
				}),
			},
		});
		render(
			<AccountDeposit
				initialStep="receive"
				address={address}
				networkLabel="Solana Devnet"
				onDone={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/copy.*manually/i));
		expect(screen.getByLabelText("Receiving address")).toHaveTextContent(address);
		expect(screen.getByRole("button", { name: /^Copy address$/ })).toBeEnabled();
	});
});
