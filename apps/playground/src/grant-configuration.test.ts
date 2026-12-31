import { createElement, useState } from "react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import {
	PermissionConfiguration,
	SigningConfiguration,
	type GrantAuthoritySetup,
} from "./grant-configuration";
import { DEFAULT_GRANT_OPTIONS, type PlaygroundGrantOptions } from "./grant-examples";

const burnerSigning = [
	[PasskeyWalletAlgorithm.MlDsa44, "ML-DSA-44"],
	[PasskeyWalletAlgorithm.Falcon512, "Falcon-512"],
	[PasskeyWalletAlgorithm.Winternitz, "Winternitz"],
] as const;
const wallet = (await Keypair.fromSeed(new Uint8Array(32).fill(7))).publicKey.toBase58();
const [pda] = await PublicKey.findProgramAddress(
	[new TextEncoder().encode("grant-configuration-test")],
	new PublicKey("11111111111111111111111111111111"),
);

function SigningHarness({
	initial = DEFAULT_GRANT_OPTIONS,
	onChange,
	network,
	setup,
}: {
	network?: string;
	setup?: GrantAuthoritySetup;
	initial?: PlaygroundGrantOptions;
	onChange: (options: PlaygroundGrantOptions) => void;
}) {
	const [options, setOptions] = useState(initial);
	return createElement(SigningConfiguration, {
		options,
		...(network === undefined ? {} : { network }),
		...(setup === undefined ? {} : { setup }),
		onChange: (next) => {
			setOptions(next);
			onChange(next);
		},
	});
}

describe("SigningConfiguration", () => {
	it("defaults to an ML-DSA-44 burner while offering passkey-protected keys", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(createElement(SigningHarness, { onChange }));
		expect(screen.getByRole("combobox", { name: "Grant signer" })).toHaveTextContent(
			"Burner keypair (test only)",
		);
		expect(screen.getByRole("combobox", { name: "Delegate algorithm" })).toHaveTextContent(
			"ML-DSA-44",
		);
		expect(screen.queryByText(/No passkey PRF is used/)).not.toBeInTheDocument();
		const help = screen.getByRole("button", { name: "About grant signers" });
		help.focus();
		await user.keyboard("{Enter}");
		expect(await screen.findByText(/No passkey PRF is used/)).toBeVisible();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(help).toHaveFocus());
		await user.click(screen.getByRole("combobox", { name: "Grant signer" }));
		expect(await screen.findByRole("option", { name: "Passkey-protected key" })).toBeVisible();
		expect(screen.getAllByRole("option")).toHaveLength(5);
		expect(onChange).not.toHaveBeenCalled();
	});

	it.each(burnerSigning)("offers %s as a burner without ES256", async (signing, label) => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(createElement(SigningHarness, { onChange }));
		await user.click(screen.getByRole("combobox", { name: "Delegate algorithm" }));
		const list = within(await screen.findByRole("listbox"));
		expect(list.getAllByRole("option")).toHaveLength(3);
		expect(list.queryByRole("option", { name: "ES256" })).not.toBeInTheDocument();
		await user.click(list.getByRole("option", { name: label }));
		expect(onChange.mock.lastCall?.[0]).toEqual({
			...DEFAULT_GRANT_OPTIONS,
			keySource: "burner",
			signing,
		});
		await user.click(screen.getByRole("button", { name: "About grant signers" }));
		expect(await screen.findByText(/unencrypted private keys are for testing only/)).toBeVisible();
		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "About delegate algorithms" }));
		expect(await screen.findByText(/main passkey approves enrollment/)).toBeVisible();
		if (signing === PasskeyWalletAlgorithm.Winternitz)
			expect(screen.getByText(/durable journal of rotating signing state/)).toBeVisible();
		else
			expect(
				screen.queryByText(/durable journal of rotating signing state/),
			).not.toBeInTheDocument();
	});

	it.each(burnerSigning)(
		"clears %s burner signing when switching native modes and returns to a burner",
		async (signing) => {
			const user = userEvent.setup();
			const onChange = vi.fn();
			render(
				createElement(SigningHarness, {
					initial: { ...DEFAULT_GRANT_OPTIONS, keySource: "burner", signing },
					onChange,
				}),
			);
			await chooseAuthority(user, "Wallet or program PDA");
			expect(onChange).toHaveBeenLastCalledWith({
				...DEFAULT_GRANT_OPTIONS,
				keySource: undefined,
				signing: PasskeyWalletAlgorithm.Es256,
				authority: { kind: "solana", address: "" },
			});
			await user.type(
				screen.getByRole("textbox", { name: "Solana signer address" }),
				pda.toBase58(),
			);
			await chooseAuthority(user, "Burner keypair (test only)");
			expect(onChange).toHaveBeenLastCalledWith(DEFAULT_GRANT_OPTIONS);
			expect(screen.getByRole("combobox", { name: "Delegate algorithm" })).toHaveTextContent(
				"ML-DSA-44",
			);
			expect(onChange.mock.lastCall?.[0]).not.toHaveProperty("authority");
		},
	);

	it.each(
		[PasskeyWalletAlgorithm.Es256, ...burnerSigning.map(([signing]) => signing)].flatMap(
			(signing) => [undefined].map((keySource) => ({ signing, keySource })),
		),
	)(
		"labels legacy $signing / $keySource without changing its custody",
		async ({ signing, keySource }) => {
			const user = userEvent.setup();
			const onChange = vi.fn();
			const options: PlaygroundGrantOptions = { ...DEFAULT_GRANT_OPTIONS, signing };
			if (keySource) options.keySource = keySource;
			else delete options.keySource;
			render(createElement(SigningConfiguration, { options, onChange }));
			expect(screen.getByRole("combobox", { name: "Grant signer" })).toHaveTextContent(
				"Legacy delegate settings",
			);
			expect(
				screen.queryByRole("combobox", { name: "Delegate algorithm" }),
			).not.toBeInTheDocument();
			await user.click(screen.getByRole("combobox", { name: "Grant signer" }));
			expect(await screen.findByRole("option", { name: "Passkey-protected key" })).toBeVisible();
			expect(onChange).not.toHaveBeenCalled();
		},
	);

	it.each([...burnerSigning, [PasskeyWalletAlgorithm.Es256, "ES256"] as const])(
		"offers %s with explicit passkey protection",
		async (signing, label) => {
			const user = userEvent.setup();
			const onChange = vi.fn();
			render(createElement(SigningHarness, { onChange }));
			await chooseAuthority(user, "Passkey-protected key");
			await user.click(screen.getByRole("combobox", { name: "Delegate algorithm" }));
			expect(await screen.findAllByRole("option")).toHaveLength(4);
			await user.click(screen.getByRole("option", { name: label }));
			expect(onChange).toHaveBeenLastCalledWith({
				...DEFAULT_GRANT_OPTIONS,
				signing,
				keySource: "prf",
			});
			await user.click(screen.getByRole("button", { name: "About grant signers" }));
			expect(await screen.findByText(/Use an existing passkey for this site/)).toBeVisible();
			expect(
				screen.getByText(/Previously saved grants keep their original protector/),
			).toBeVisible();
			expect(screen.getByText(/That passkey prompts before each signature/)).toBeVisible();
			await user.keyboard("{Escape}");
			await user.click(screen.getByRole("button", { name: "About delegate algorithms" }));
			expect(await screen.findByText(/PRF support varies by passkey/)).toBeVisible();
			expect(screen.getByText(/32-byte PRF result/)).toBeVisible();
			expect(screen.getByText(/phone QR code/)).toBeVisible();
			expect(screen.getByText(/passkey is created as a fallback/)).toBeVisible();
			expect(screen.getByText(/main passkey approves enrollment/)).toBeVisible();
			if (signing === PasskeyWalletAlgorithm.Winternitz)
				expect(screen.getByText(/encrypted, durable journal/)).toBeVisible();
			await chooseAuthority(user, "Burner keypair (test only)");
			expect(onChange.mock.lastCall?.[0]).toEqual({
				...DEFAULT_GRANT_OPTIONS,
				signing:
					signing === PasskeyWalletAlgorithm.Es256 ? PasskeyWalletAlgorithm.MlDsa44 : signing,
			});
		},
	);

	it("validates the full authority address inline as it changes", async () => {
		const user = userEvent.setup();
		render(
			createElement(SigningHarness, {
				initial: { ...DEFAULT_GRANT_OPTIONS, authority: { kind: "solana", address: "" } },
				onChange: vi.fn(),
			}),
		);
		const address = screen.getByRole("textbox", { name: "Solana signer address" });
		await user.type(address, "invalid");
		expect(address).toHaveAttribute("aria-invalid", "true");
		expect(address).toHaveAccessibleDescription(
			"Enter a valid Solana wallet public key or signing authority PDA.",
		);
		await user.clear(address);
		await user.type(address, wallet);
		expect(address).toHaveValue(wallet);
		expect(address).toHaveAttribute("aria-invalid", "false");
		expect(address).toHaveAccessibleDescription(
			/The wallet must sign the transaction\. A PDA must receive signer privilege/,
		);
		await user.type(address, " ");
		expect(address).toHaveAttribute("aria-invalid", "true");
	});
});

const demoAuthorities = [
	["Test Ed25519 keypair", "Generate test keypair", "prepareWallet", wallet],
	["Demo program PDA", "Prepare demo program", "prepareProgram", pda.toBase58()],
] as const;

function authoritySetup() {
	return {
		prepareWallet: vi
			.fn<GrantAuthoritySetup["prepareWallet"]>()
			.mockResolvedValue({ address: wallet }),
		prepareProgram: vi.fn<GrantAuthoritySetup["prepareProgram"]>().mockResolvedValue({
			address: pda.toBase58(),
			programAddress: "11111111111111111111111111111111",
		}),
	};
}

async function chooseAuthority(user: ReturnType<typeof userEvent.setup>, label: string) {
	await user.click(screen.getByRole("combobox", { name: "Grant signer" }));
	await user.click(await screen.findByRole("option", { name: label }));
}

describe("SigningConfiguration authority setup", () => {
	it("keeps the authority picker inside its dialog and selects the test wallet", async () => {
		const user = userEvent.setup();
		const setup = authoritySetup();
		const onChange = vi.fn();
		render(
			createElement(
				"div",
				{ role: "dialog", "aria-label": "Grant settings" },
				createElement(SigningHarness, { network: "localnet", setup, onChange }),
			),
		);
		const dialog = screen.getByRole("dialog", { name: "Grant settings" });
		const authority = within(dialog).getByRole("combobox", { name: "Grant signer" });
		await user.click(authority);
		const listbox = await screen.findByRole("listbox");
		expect(dialog).toContainElement(listbox);
		await user.click(within(listbox).getByRole("option", { name: "Test Ed25519 keypair" }));
		expect(authority).toHaveTextContent("Test Ed25519 keypair");
		expect(onChange).toHaveBeenLastCalledWith({
			...DEFAULT_GRANT_OPTIONS,
			keySource: undefined,
			signing: PasskeyWalletAlgorithm.Es256,
			authority: { kind: "solana", address: "" },
		});
		expect(within(dialog).getByRole("button", { name: "Generate test keypair" })).toBeVisible();
		expect(setup.prepareWallet).not.toHaveBeenCalled();
		expect(setup.prepareProgram).not.toHaveBeenCalled();
	});

	it("offers burner, test wallet, demo program PDA and manual authority choices without setup", async () => {
		const user = userEvent.setup();
		const setup = authoritySetup();
		render(createElement(SigningHarness, { network: "localnet", setup, onChange: vi.fn() }));
		await user.click(screen.getByRole("combobox", { name: "Grant signer" }));
		const list = within(await screen.findByRole("listbox"));
		expect(list.getAllByRole("option").map((option) => option.textContent)).toEqual([
			"Burner keypair (test only)",
			"Passkey-protected key",
			"Test Ed25519 keypair",
			"Demo program PDA",
			"Wallet or program PDA",
		]);
		expect(setup.prepareWallet).not.toHaveBeenCalled();
		expect(setup.prepareProgram).not.toHaveBeenCalled();
	});

	it.each(demoAuthorities)(
		"prepares %s only on request and retains the exact returned authority",
		async (label, button, method, address) => {
			const user = userEvent.setup();
			const setup = authoritySetup();
			const onChange = vi.fn();
			const initial = DEFAULT_GRANT_OPTIONS;
			render(createElement(SigningHarness, { initial, network: "localnet", setup, onChange }));
			await chooseAuthority(user, label);
			expect(setup.prepareWallet).not.toHaveBeenCalled();
			expect(setup.prepareProgram).not.toHaveBeenCalled();
			const input = screen.getByRole("textbox", { name: "Solana signer address" });
			expect(input).toHaveValue("");
			expect(input).toHaveAttribute("readonly");
			expect(onChange).toHaveBeenLastCalledWith({
				...initial,
				keySource: undefined,
				signing: PasskeyWalletAlgorithm.Es256,
				authority: { kind: "solana", address: "" },
			});
			await user.click(screen.getByRole("button", { name: button }));
			expect(setup[method]).toHaveBeenCalledExactlyOnceWith("localnet");
			expect(
				setup[method === "prepareWallet" ? "prepareProgram" : "prepareWallet"],
			).not.toHaveBeenCalled();
			expect(input).toHaveValue(address);
			expect(onChange).toHaveBeenLastCalledWith({
				...initial,
				keySource: undefined,
				signing: PasskeyWalletAlgorithm.Es256,
				authority: { kind: "solana", address },
			});
			expect(onChange).toHaveBeenCalledTimes(2);
			expect(
				screen.queryByRole("button", { name: /submit|create grant/i }),
			).not.toBeInTheDocument();
			await user.type(input, "other-address");
			expect(input).toHaveValue(address);
			expect(onChange).toHaveBeenCalledTimes(2);
			await chooseAuthority(user, "Burner keypair (test only)");
			expect(onChange).toHaveBeenLastCalledWith(initial);
			expect(screen.getByRole("combobox", { name: "Delegate algorithm" })).toHaveTextContent(
				"ML-DSA-44",
			);
			expect(setup[method]).toHaveBeenCalledTimes(1);
		},
	);

	it.each(demoAuthorities)("blocks %s setup outside Localnet", async (label, button) => {
		const user = userEvent.setup();
		const setup = authoritySetup();
		render(createElement(SigningHarness, { network: "devnet", setup, onChange: vi.fn() }));
		await chooseAuthority(user, label);
		const prepare = screen.getByRole("button", { name: button });
		expect(prepare).toBeDisabled();
		expect(screen.getByText("Run the Localnet playground to use this test signer.")).toBeVisible();
		await user.click(prepare);
		expect(setup.prepareWallet).not.toHaveBeenCalled();
		expect(setup.prepareProgram).not.toHaveBeenCalled();
	});

	it("explains that the demo program is permissionless before preparing it", async () => {
		const user = userEvent.setup();
		const setup = authoritySetup();
		render(createElement(SigningHarness, { network: "localnet", setup, onChange: vi.fn() }));
		await chooseAuthority(user, "Demo program PDA");
		await user.click(screen.getByRole("button", { name: "About grant signers" }));
		expect(
			screen.getByText(/permissionless\. Anyone can invoke it within the approved grant limits/),
		).toBeVisible();
		expect(setup.prepareProgram).not.toHaveBeenCalled();
	});

	it.each(demoAuthorities)(
		"shows %s setup failure inline and allows retry",
		async (label, button, method, address) => {
			const user = userEvent.setup();
			const setup = authoritySetup();
			setup[method].mockRejectedValueOnce(new Error("Local authority setup failed."));
			const onChange = vi.fn();
			render(createElement(SigningHarness, { network: "localnet", setup, onChange }));
			await chooseAuthority(user, label);
			await user.click(screen.getByRole("button", { name: button }));
			expect(await screen.findByRole("alert")).toHaveTextContent("Local authority setup failed.");
			expect(screen.getByRole("textbox", { name: "Solana signer address" })).toHaveValue("");
			expect(onChange).toHaveBeenCalledTimes(1);
			await user.click(screen.getByRole("button", { name: button }));
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(screen.getByRole("textbox", { name: "Solana signer address" })).toHaveValue(address);
			expect(setup[method]).toHaveBeenCalledTimes(2);
		},
	);

	it.each(demoAuthorities)(
		"ignores stale %s completion after switching to a burner",
		async (label, button, method, address) => {
			const user = userEvent.setup();
			const setup = authoritySetup();
			let finish!: (value: { address: string }) => void;
			setup[method].mockReturnValueOnce(
				new Promise((resolve) => {
					finish = resolve;
				}),
			);
			const onChange = vi.fn();
			const initial = DEFAULT_GRANT_OPTIONS;
			render(createElement(SigningHarness, { initial, network: "localnet", setup, onChange }));
			await chooseAuthority(user, label);
			await user.click(screen.getByRole("button", { name: button }));
			expect(screen.getByRole("button", { name: "Preparing signer…" })).toBeDisabled();
			await chooseAuthority(user, "Burner keypair (test only)");
			await act(async () => {
				finish({ address });
			});
			expect(onChange).toHaveBeenCalledTimes(2);
			expect(onChange).toHaveBeenLastCalledWith(initial);
			expect(screen.getByRole("combobox", { name: "Delegate algorithm" })).toHaveTextContent(
				"ML-DSA-44",
			);
			expect(
				screen.queryByRole("textbox", { name: "Solana signer address" }),
			).not.toBeInTheDocument();
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		},
	);

	it("ignores a stale setup failure after switching to a burner", async () => {
		const user = userEvent.setup();
		const setup = authoritySetup();
		let fail!: (error: Error) => void;
		setup.prepareProgram.mockReturnValueOnce(
			new Promise((_resolve, reject) => {
				fail = reject;
			}),
		);
		const onChange = vi.fn();
		render(createElement(SigningHarness, { network: "localnet", setup, onChange }));
		await chooseAuthority(user, "Demo program PDA");
		await user.click(screen.getByRole("button", { name: "Prepare demo program" }));
		await chooseAuthority(user, "Burner keypair (test only)");
		await act(async () => {
			fail(new Error("Stale setup failed."));
		});
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onChange).toHaveBeenCalledTimes(2);
		expect(onChange).toHaveBeenLastCalledWith(DEFAULT_GRANT_OPTIONS);
	});
});

describe("PermissionConfiguration native authority", () => {
	it.each(["", "invalid", " ", ` ${wallet}`, `${wallet} `, `${pda.toBase58()}\n`])(
		"blocks creation for invalid authority %j",
		async (address) => {
			const onPreview = vi.fn();
			render(
				createElement(PermissionConfiguration, {
					options: {
						...DEFAULT_GRANT_OPTIONS,
						permission: "sol-incinerator-unlimited",
						authority: { kind: "solana", address },
					},
					canCreateGrant: true,
					onChange: vi.fn(),
					onPreview,
				}),
			);
			const create = screen.getByRole("button", { name: "Create grant" });
			expect(create).toBeDisabled();
			await userEvent.setup().click(create);
			expect(onPreview).not.toHaveBeenCalled();
		},
	);

	it.each([wallet, pda.toBase58()])(
		"creates a grant for canonical authority %s only when signed in",
		async (address) => {
			const user = userEvent.setup();
			const onPreview = vi.fn();
			const props = {
				options: {
					...DEFAULT_GRANT_OPTIONS,
					permission: "sol-incinerator-unlimited" as const,
					authority: { kind: "solana" as const, address },
				},
				onChange: vi.fn(),
				onPreview,
			};
			const { rerender } = render(
				createElement(PermissionConfiguration, { ...props, canCreateGrant: true }),
			);
			const create = screen.getByRole("button", { name: "Create grant" });
			expect(create).toBeEnabled();
			await user.click(create);
			expect(onPreview).toHaveBeenCalledTimes(1);
			rerender(createElement(PermissionConfiguration, { ...props, canCreateGrant: false }));
			expect(create).toBeDisabled();
			expect(screen.getByText("Sign in to create a grant.")).toBeInTheDocument();
			await user.click(create);
			expect(onPreview).toHaveBeenCalledTimes(1);
		},
	);
});
