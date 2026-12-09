import { useCallback, useEffect, useRef, useState } from "react";
import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import {
	VegakeyButton,
	VegakeyInput,
	VegakeyInputShell,
	VegakeyPillSwitcher,
	VegakeySelect,
} from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { playgroundNetwork } from "./localnet-config";
import { JUPITER_SWAPS } from "./grant-permission-catalog";
import { accountStyles as s } from "./accounts.stylex";
import {
	durationOptions,
	grantRecipient,
	grantAuthorityAddress,
	permissionOptions,
	selectGrantPermission,
	signingOptions,
	type PlaygroundGrantOptions,
} from "./grant-examples";

type Props = {
	options: PlaygroundGrantOptions;
	onChange: (options: PlaygroundGrantOptions) => void;
};

/** Keep permission menus inside the workbench dialog's stacking and focus boundary. */
function usePermissionMenuContainer() {
	const [container, setContainer] = useState<HTMLElement | null>(null);
	const anchor = useCallback((element: HTMLLabelElement | null) => {
		setContainer(element?.closest<HTMLElement>('dialog, [role="dialog"]') ?? null);
	}, []);
	return { container, anchor };
}

type AuthorityChoice = "legacy" | "burner" | "prf" | "wallet" | "program" | "solana";
const softwareSigningOptions = signingOptions.filter(
	(option) => option.value !== PasskeyWalletAlgorithm.Es256,
);
export interface GrantAuthoritySetup {
	prepareWallet(network: string): Promise<{ address: string }>;
	prepareProgram(network: string): Promise<{ address: string; programAddress?: string }>;
}
const defaultAuthoritySetup: GrantAuthoritySetup = {
	async prepareWallet(network) {
		const { prepareLocalGrantExecutionWallet } = await import("./grant-execution");
		return prepareLocalGrantExecutionWallet(network);
	},
	async prepareProgram(network) {
		const { prepareLocalGrantExecutionProgram } = await import("./grant-execution");
		return prepareLocalGrantExecutionProgram(network);
	},
};

export function SigningConfiguration({
	options,
	onChange,
	network = playgroundNetwork,
	setup = defaultAuthoritySetup,
}: Props & { network?: string; setup?: GrantAuthoritySetup }) {
	const menu = usePermissionMenuContainer();
	const [choice, setChoice] = useState<AuthorityChoice>("solana");
	const selectedChoice = options.authority
		? choice === "wallet" || choice === "program"
			? choice
			: "solana"
		: options.keySource === "burner"
			? "burner"
			: options.keySource === "prf"
				? "prf"
				: "legacy";
	const softwareSigning = softwareSigningOptions.some((option) => option.value === options.signing)
		? options.signing
		: PasskeyWalletAlgorithm.MlDsa44;
	const [preparingFor, setPreparingFor] = useState<PlaygroundGrantOptions | null>(null);
	const preparing = preparingFor === options;
	const [setupError, setSetupError] = useState<string | null>(null);
	const preparation = useRef<object | null>(null);
	// A configuration change releases the pending setup rather than overwriting newer options.
	useEffect(
		() => () => {
			preparation.current = null;
		},
		[options, network, setup],
	);
	function selectAuthority(value: AuthorityChoice) {
		if (value === "legacy") return;
		preparation.current = null;
		setPreparingFor(null);
		setSetupError(null);
		setChoice(value);
		const next = { ...options, signing: PasskeyWalletAlgorithm.Es256 };
		delete next.authority;
		delete next.keySource;
		if (value === "burner") {
			next.keySource = "burner";
			next.signing = softwareSigning;
		} else if (value === "prf") {
			next.keySource = "prf";
			next.signing = options.signing;
		} else {
			next.authority = {
				kind: "solana",
				address: value === "solana" ? (options.authority?.address ?? "") : "",
			};
		}
		onChange(next);
	}
	async function prepare() {
		if (
			preparing ||
			network !== "localnet" ||
			(selectedChoice !== "wallet" && selectedChoice !== "program")
		)
			return;
		const owner = {};
		preparation.current = owner;
		setPreparingFor(options);
		setSetupError(null);
		try {
			const result = await (selectedChoice === "wallet"
				? setup.prepareWallet(network)
				: setup.prepareProgram(network));
			if (preparation.current !== owner) return;
			if (!grantAuthorityAddress(result.address))
				throw new Error("Authority setup returned an invalid address.");
			onChange({ ...options, authority: { kind: "solana", address: result.address } });
		} catch (error) {
			if (preparation.current === owner)
				setSetupError(error instanceof Error ? error.message : "Authority setup did not complete.");
		} finally {
			if (preparation.current === owner) {
				preparation.current = null;
				setPreparingFor(null);
			}
		}
	}
	return (
		<>
			<label ref={menu.anchor} htmlFor="grant-authority" {...stylex.props(s.fieldLabel)}>
				Grant signer
			</label>
			<VegakeySelect
				portalContainer={menu.container ?? undefined}
				id="grant-authority"
				value={selectedChoice}
				options={[
					...(selectedChoice === "legacy"
						? [
								{
									value: "legacy" as const,
									label: `Legacy delegate settings (${signingOptions.find((option) => option.value === options.signing)?.label ?? options.signing})`,
								},
							]
						: []),
					{ value: "burner", label: "Burner keypair (test only)" },
					{ value: "prf", label: "Passkey-protected key" },
					{ value: "wallet", label: "Test Ed25519 keypair" },
					{ value: "program", label: "Demo program PDA" },
					{ value: "solana", label: "Wallet or program PDA" },
				]}
				onValueChange={selectAuthority}
			/>
			{options.authority ? (
				<>
					{(selectedChoice === "wallet" || selectedChoice === "program") && (
						<>
							<p {...stylex.props(s.muted)}>
								{selectedChoice === "wallet"
									? "Generate an Ed25519 keypair to sign test actions. It stays in this tab’s memory and is lost on reload. Localnet only."
									: "This Localnet demo is permissionless. Anyone can invoke it within the approved grant limits."}
							</p>
							<VegakeyButton
								variant="secondary"
								xstyle={s.grantAction}
								disabled={preparing || network !== "localnet"}
								onClick={() => {
									void prepare();
								}}
							>
								{preparing
									? "Preparing signer…"
									: selectedChoice === "wallet"
										? "Generate test keypair"
										: "Prepare demo program"}
							</VegakeyButton>
							{network !== "localnet" && (
								<p {...stylex.props(s.muted)}>
									Run the Localnet playground to use this test signer.
								</p>
							)}
							{setupError && (
								<p role="alert" {...stylex.props(s.muted)}>
									{setupError}
								</p>
							)}
						</>
					)}
					<label htmlFor="grant-authority-address" {...stylex.props(s.fieldLabel)}>
						Solana signer address
					</label>
					<VegakeyInputShell xstyle={s.grantInputShell}>
						<VegakeyInput
							xstyle={s.grantInput}
							id="grant-authority-address"
							readOnly={selectedChoice !== "solana"}
							required
							value={options.authority.address}
							placeholder="Wallet public key or signing authority PDA"
							autoComplete="off"
							autoCapitalize="none"
							spellCheck={false}
							aria-describedby="grant-authority-hint"
							aria-invalid={Boolean(
								options.authority.address && !grantAuthorityAddress(options.authority.address),
							)}
							onChange={(event) =>
								onChange({
									...options,
									authority: { kind: "solana", address: event.currentTarget.value },
								})
							}
						/>
					</VegakeyInputShell>
					<p id="grant-authority-hint" {...stylex.props(s.muted)}>
						{options.authority.address && !grantAuthorityAddress(options.authority.address)
							? "Enter a valid Solana wallet public key or signing authority PDA."
							: !options.authority.address
								? "Enter the full wallet public key or signing authority PDA to continue."
								: "The wallet must sign the transaction. A PDA must receive signer privilege from its controlling program. Entering an address alone does not authorize spending."}
					</p>
					<p {...stylex.props(s.muted)}>
						This route checks Solana signer privilege before CPI, not a post-quantum delegate
						signature. Requires a wallet program deployment with native authority support.
					</p>
				</>
			) : selectedChoice === "burner" || selectedChoice === "prf" ? (
				<>
					<label htmlFor="grant-signing" {...stylex.props(s.fieldLabel)}>
						Delegate algorithm
					</label>
					<VegakeySelect
						portalContainer={menu.container ?? undefined}
						id="grant-signing"
						value={selectedChoice === "prf" ? options.signing : softwareSigning}
						options={selectedChoice === "prf" ? signingOptions : softwareSigningOptions}
						onValueChange={(value) => onChange({ ...options, signing: value })}
					/>
					{selectedChoice === "prf" ? (
						<p {...stylex.props(s.muted)}>
							Use an existing passkey for this site to encrypt an independent software grant key.
							That passkey prompts before each signature. Only encrypted key data is saved in this
							browser. Previously saved grants keep their original protector.
						</p>
					) : (
						<p {...stylex.props(s.muted)}>
							A software keypair is generated when you create the grant and saved locally. These
							unencrypted private keys are for testing only. No passkey PRF is used.
						</p>
					)}
					{selectedChoice === "prf" && (
						<p {...stylex.props(s.muted)}>
							We check browser PRF capability first, then validate the selected passkey’s actual
							32-byte PRF result. Local selection is preferred only when local PRF support is known;
							otherwise the browser is asked to prefer a QR code to use a phone. Browser support
							does not guarantee that a local passkey supports PRF. The app cannot force a provider
							or create a new passkey as a fallback.
						</p>
					)}
					{softwareSigning === PasskeyWalletAlgorithm.Winternitz && (
						<p {...stylex.props(s.muted)}>
							{selectedChoice === "prf"
								? "Winternitz keeps an encrypted, durable journal of rotating signing state in this browser."
								: "Winternitz keeps a durable journal of rotating signing state in this browser."}{" "}
							Preserve that state and keep it in sync with the on-chain key after each transaction.
						</p>
					)}
					<p {...stylex.props(s.muted)}>
						Your wallet’s main passkey approves enrollment and can also protect this delegate. Its
						software private key signs actions within the grant’s limits. Assets stay in your
						account wallet.
					</p>
				</>
			) : (
				<p {...stylex.props(s.muted)}>
					These settings use the legacy signing method. Choose a burner or passkey-protected key for
					a new test grant. To spend with your existing passkey, select Current passkey account in
					Test transaction. A retained grant can still use its saved signing method.
				</p>
			)}
		</>
	);
}

export function PermissionConfiguration({
	options,
	canCreateGrant,
	onChange,
	onPreview,
}: Props & { canCreateGrant: boolean; onPreview(): void }) {
	const menu = usePermissionMenuContainer();
	const grant = options.permission !== "identity";
	return (
		<>
			<label ref={menu.anchor} htmlFor="grant-permission" {...stylex.props(s.fieldLabel)}>
				Requested access
			</label>
			<VegakeySelect
				portalContainer={menu.container ?? undefined}
				id="grant-permission"
				maxVisibleOptions={6}
				value={options.permission}
				options={permissionOptions}
				onValueChange={(value) => onChange(selectGrantPermission(options, value))}
			/>
			{grant && (
				<>
					{options.permission === "sol-incinerator-unlimited" && (
						<p {...stylex.props(s.muted)}>
							Send unlimited SOL only to the incinerator address. Token transfers are excluded.
						</p>
					)}
					{options.permission === "sol-recipient-budget" && (
						<>
							<label htmlFor="grant-recipient" {...stylex.props(s.fieldLabel)}>
								Recipient
							</label>
							<VegakeyInputShell xstyle={s.grantInputShell}>
								<VegakeyInput
									xstyle={s.grantInput}
									id="grant-recipient"
									required
									value={options.recipient ?? ""}
									placeholder="Solana address"
									autoComplete="off"
									autoCapitalize="none"
									spellCheck={false}
									aria-describedby="grant-recipient-hint"
									aria-invalid={Boolean(options.recipient && !grantRecipient(options.recipient))}
									onChange={(event) =>
										onChange({ ...options, recipient: event.currentTarget.value })
									}
								/>
							</VegakeyInputShell>
							<p id="grant-recipient-hint" {...stylex.props(s.muted)}>
								{options.recipient && !grantRecipient(options.recipient)
									? "Enter a valid Solana recipient address."
									: grantRecipient(options.recipient)
										? "Send up to 10 SOL in total to this recipient before expiry."
										: "Send up to 10 SOL in total to one recipient before expiry. Enter an address to continue."}
							</p>
						</>
					)}
					{options.permission === "jupiter-swaps" && (
						<p {...stylex.props(s.muted)}>
							{JUPITER_SWAPS.warning} Approval requires an executable Jupiter program on this
							network.
						</p>
					)}
					<label htmlFor="grant-duration" {...stylex.props(s.fieldLabel)}>
						Expires after
					</label>
					<VegakeySelect
						portalContainer={menu.container ?? undefined}
						id="grant-duration"
						value={options.duration}
						options={durationOptions}
						onValueChange={(value) => onChange({ ...options, duration: value })}
					/>
					<span {...stylex.props(s.fieldLabel)}>Transaction limit</span>
					<VegakeyPillSwitcher
						ariaLabel="Grant transaction limit"
						value={options.transactionLimit}
						options={[
							{ value: "1", label: "1" },
							{ value: "10", label: "10" },
							{ value: "unlimited", label: "Unlimited" },
						]}
						onValueChange={(value) => onChange({ ...options, transactionLimit: value })}
						xstyle={s.fullPill}
						optionXstyle={s.pillOption}
					/>
					<VegakeyButton
						variant="secondary"
						xstyle={s.grantAction}
						onClick={() => {
							if (canCreateGrant) onPreview();
						}}
						disabled={
							!canCreateGrant ||
							Boolean(options.authority && !grantAuthorityAddress(options.authority.address)) ||
							(options.permission === "sol-recipient-budget" && !grantRecipient(options.recipient))
						}
					>
						Create grant
					</VegakeyButton>
				</>
			)}
			<p {...stylex.props(s.muted)}>
				{grant
					? canCreateGrant
						? "Review the access and approve with your account passkey to create an on-chain grant."
						: "Sign in to create a grant."
					: "Share identity details without permission to spend. Choose a grant to explore spending and execution access."}
			</p>
		</>
	);
}
