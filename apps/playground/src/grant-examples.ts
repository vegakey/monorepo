import {
	VegakeyAccountPermission,
	VegakeyGrantField,
	VegakeyTokenProgram,
	type VegakeyGrantDetail,
	type VegakeyGrantTokenAmount,
} from "@vegakey/widget";
import {
	PasskeyWalletAlgorithm,
	exactMints,
	permissions,
	sol,
	unlimited,
	type PasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";
import { PublicKey } from "@solana/web3.js";
import type { PlaygroundNetwork } from "../network-environment";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";
import {
	GRANT_PERMISSION_CATALOG,
	JUPITER_SWAPS,
	SOL_BUDGET,
	USDC_BUDGET,
	WRAPPED_SOL_BUDGET,
	usdcMint,
	type GrantPermission,
} from "./grant-permission-catalog";

export type PlaygroundGrantOptions = {
	signing: PasskeyWalletAlgorithm;
	/** Explicit software key custody; undefined preserves historical signing semantics. */
	keySource?: "burner" | "prf";
	permission: GrantPermission;
	duration: "15m" | "1h" | "24h" | "7d" | "10d" | "30d" | "365d";
	transactionLimit: "1" | "10" | "unlimited";
	recipient?: string;
	authority?: { kind: "solana"; address: string };
};

export const DEFAULT_GRANT_OPTIONS: PlaygroundGrantOptions = {
	signing: PasskeyWalletAlgorithm.MlDsa44,
	keySource: "burner",
	permission: "identity",
	duration: "7d",
	transactionLimit: "10",
};

export const signingOptions = [
	{ value: PasskeyWalletAlgorithm.MlDsa44, label: "ML-DSA-44" },
	{ value: PasskeyWalletAlgorithm.Es256, label: "ES256" },
	{ value: PasskeyWalletAlgorithm.Falcon512, label: "Falcon-512" },
	{ value: PasskeyWalletAlgorithm.Winternitz, label: "Winternitz" },
] as const;

export const permissionOptions = GRANT_PERMISSION_CATALOG;

export const durationOptions = [
	{ value: "15m", label: "15 minutes" },
	{ value: "1h", label: "1 hour" },
	{ value: "24h", label: "24 hours" },
	{ value: "7d", label: "7 days" },
	{ value: "10d", label: "10 days" },
	{ value: "30d", label: "30 days" },
	{ value: "365d", label: "365 days" },
] as const;
const durationSeconds = {
	"15m": 900,
	"1h": 3600,
	"24h": 86400,
	"7d": 604800,
	"10d": 864000,
	"30d": 2592000,
	"365d": 31536000,
} as const;

export function grantRecipient(value: unknown): string | null {
	if (typeof value !== "string" || !value.trim()) return null;
	try {
		const address = value.trim();
		return new PublicKey(address).toBase58() === address ? address : null;
	} catch {
		return null;
	}
}

/** Native authority addresses may be wallet keys or off-curve program-derived addresses. */
export function grantAuthorityAddress(value: unknown): string | null {
	if (typeof value !== "string" || value.trim() !== value) return null;
	const address = grantRecipient(value);
	return address && new PublicKey(address).toBytes().some(Boolean) ? address : null;
}

/** URL values describe an unapproved request and never carry signing credentials. */
export function grantOptionsParams(options: PlaygroundGrantOptions): Record<string, string> {
	return {
		signing: options.signing,
		...(options.keySource ? { keySource: options.keySource } : {}),
		permission: options.permission,
		duration: options.duration,
		transactionLimit: options.transactionLimit,
		...(options.permission === "sol-recipient-budget"
			? { recipient: options.recipient ?? "" }
			: {}),
		...(options.authority
			? { authority: "solana", authorityAddress: options.authority.address }
			: {}),
	};
}

export function selectGrantPermission(
	options: PlaygroundGrantOptions,
	permission: GrantPermission,
): PlaygroundGrantOptions {
	return {
		...options,
		permission,
		...(permission === "sol-recipient-budget" && options.permission !== permission
			? { duration: "365d", recipient: options.recipient ?? "" }
			: {}),
		...(permission === "sol-incinerator-unlimited" && options.permission !== permission
			? { duration: "10d", transactionLimit: "unlimited" }
			: {}),
	};
}
export function readGrantOptions(params: URLSearchParams): PlaygroundGrantOptions {
	const allowed = {
		signing: signingOptions.map(({ value }) => value),
		permission: permissionOptions.map(({ value }) => value),
		duration: durationOptions.map(({ value }) => value),
		transactionLimit: ["1", "10", "unlimited"],
	};
	const result = { ...DEFAULT_GRANT_OPTIONS };
	for (const key of Object.keys(allowed) as (keyof typeof allowed)[]) {
		const value = params.get(key);
		if (value && (allowed[key] as readonly string[]).includes(value)) {
			Object.assign(result, { [key]: value });
		}
	}
	if (result.permission === "sol-recipient-budget") {
		result.recipient = params.get("recipient") ?? "";
		if (!(allowed.duration as readonly string[]).includes(params.get("duration") ?? ""))
			result.duration = "365d";
	}
	if (result.permission === "sol-incinerator-unlimited") {
		if (!(allowed.duration as readonly string[]).includes(params.get("duration") ?? ""))
			result.duration = "10d";
		if (
			!(allowed.transactionLimit as readonly string[]).includes(
				params.get("transactionLimit") ?? "",
			)
		)
			result.transactionLimit = "unlimited";
	}
	// A URL carrying old signing choices must retain its original custody semantics.
	if (
		(allowed.signing as readonly string[]).includes(params.get("signing") ?? "") ||
		params.has("keySource") ||
		params.has("authority")
	)
		delete result.keySource;
	if (params.get("keySource") === "burner" || params.get("keySource") === "prf")
		result.keySource = params.get("keySource") as "burner" | "prf";
	if (params.get("authority") === "solana")
		result.authority = { kind: "solana", address: params.get("authorityAddress") ?? "" };
	return result;
}

type GrantExample = {
	requestedPermissions: readonly VegakeyAccountPermission[];
	grantDetails: VegakeyGrantDetail[];
	policy?: PasskeyWalletPermissionPolicy;
	expiresAt: number;
	sdk: string;
	react: string;
	solana: string;
	title: string;
	warning?: string;
};

const grantFieldMembers = new Map<VegakeyGrantField, string>(
	Object.entries(VegakeyGrantField).map(([member, field]) => [field, member]),
);

/** Keep copied examples typed and let the widget own all review labels. */
function grantDetailsCode(rows: readonly VegakeyGrantDetail[]): string {
	return `[${rows
		.map(({ field, value }) => {
			const member = grantFieldMembers.get(field);
			if (!member) throw new TypeError("Unsupported grant detail field.");
			const serialized =
				field === VegakeyGrantField.Signing
					? `PasskeyWalletAlgorithm.${{ "ml-dsa-44": "MlDsa44", es256: "Es256", "falcon-512": "Falcon512", winternitz: "Winternitz" }[value as PasskeyWalletAlgorithm]}`
					: field === VegakeyGrantField.TokenProgram
						? `VegakeyTokenProgram.${value === VegakeyTokenProgram.Token2022 ? "Token2022" : "Tokenkeg"}`
						: field === VegakeyGrantField.TokenMint
							? `new PublicKey(${JSON.stringify(value.toBase58())})`
							: field === VegakeyGrantField.TokenAmounts
								? `{ amount: rawAmount(${integerCode(value.amount)}), mint: new PublicKey(${JSON.stringify(value.mint.toBase58())}), decimals: ${value.decimals}${value.symbol ? `, symbol: ${JSON.stringify(value.symbol)}` : ""} }`
								: field === VegakeyGrantField.Expires || field === VegakeyGrantField.Transactions
									? `${value}n`
									: field === VegakeyGrantField.SpendingLimit
										? solCode(value)
										: JSON.stringify(value);
			return `\n        { field: VegakeyGrantField.${member}, value: ${serialized} }`;
		})
		.join(",")}\n      ]`;
}

/** Display metadata must describe this exact mint and token program. */
export type GrantTokenMetadata = Omit<VegakeyGrantTokenAmount, "amount"> & {
	readonly program: "spl-token" | "token-2022";
	readonly network: PlaygroundNetwork;
};

function tokenMetadata(
	mint: PublicKey,
	program: "spl-token" | "token-2022",
	verified: readonly GrantTokenMetadata[],
	network: PlaygroundNetwork,
): Omit<VegakeyGrantTokenAmount, "amount"> {
	const address = mint.toBase58();
	const catalog =
		program === "spl-token"
			? address === WRAPPED_SOL_BUDGET.mint
				? WRAPPED_SOL_BUDGET
				: usdcMint(network) === address
					? USDC_BUDGET
					: undefined
			: undefined;
	const metadata =
		catalog ??
		verified.find(
			(entry) => entry.network === network && entry.program === program && entry.mint.equals(mint),
		);
	if (!metadata)
		throw new TypeError(
			`Verified token metadata is required for mint ${address} on ${program} in ${network} before grant review.`,
		);
	if (
		!Number.isInteger(metadata.decimals) ||
		metadata.decimals < 0 ||
		metadata.decimals > 255 ||
		(metadata.symbol !== undefined &&
			(!metadata.symbol ||
				metadata.symbol.length > 32 ||
				metadata.symbol.trim() !== metadata.symbol ||
				[...metadata.symbol].some((character) => {
					const code = character.charCodeAt(0);
					return code < 32 || code === 127;
				})))
	)
		throw new TypeError(
			"Verified token metadata must include valid decimals and an optional token symbol.",
		);
	return {
		mint,
		decimals: metadata.decimals,
		...(metadata.symbol !== undefined ? { symbol: metadata.symbol } : {}),
	};
}

/** A retained uncapped rule cannot become a capped review or a new request. */
function requiredTokenCap(amount: bigint | undefined): bigint {
	if (typeof amount !== "bigint")
		throw new TypeError("Every token mint must have an explicit enforced amount cap.");
	return amount;
}

/** Large integers stay quoted so copied code never rounds a u64. */
function integerCode(value: bigint): string {
	return value <= BigInt(Number.MAX_SAFE_INTEGER)
		? value.toString()
		: JSON.stringify(value.toString());
}

function solCode(value: bigint): string {
	const whole = value / 1_000_000_000n;
	const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
	return fraction ? `sol(${JSON.stringify(`${whole}.${fraction}`)})` : `sol(${whole})`;
}

function durationCode(seconds: bigint): string {
	if (seconds % 86400n === 0n) return `days(${integerCode(seconds / 86400n)})`;
	if (seconds % 3600n === 0n) return `hours(${integerCode(seconds / 3600n)})`;
	if (seconds % 60n === 0n) return `minutes(${integerCode(seconds / 60n)})`;
	return integerCode(seconds);
}

/** Reproduce the exact current policy in runnable code. */
function policyCode(
	policy: PasskeyWalletPermissionPolicy,
	options: PlaygroundGrantOptions,
	retained: boolean,
): string {
	const common = `validFrom,
    validUntil: expiresIn(${durationCode(policy.validUntil - policy.validFrom)}, validFrom),
    maxTransactions: ${integerCode(policy.maxTransactions)}`;
	if (policy.mode === "trusted-programs")
		return `permissions.trustedPrograms({
    ${common},
    rules: [${policy.rules
			.map(
				(rule) => `{
      program: new PublicKey(${JSON.stringify(new PublicKey(rule.program).toBase58())}).toBytes(),
      instructionPrefix: Uint8Array.from(${JSON.stringify(Array.from(rule.instructionPrefix))})
    }`,
			)
			.join(", ")}]
  })`;
	if (policy.mode !== "direct-transfers")
		throw new TypeError("Unsupported playground permission mode.");
	const scopes: string[] = [];
	if (policy.nativeSol.kind === "capped")
		scopes.push(`nativeSol: { total: ${solCode(policy.nativeSol.total)} }`);
	if (policy.nativeSol.kind === "unlimited") scopes.push("nativeSol: unlimited()");
	if (policy.tokens.kind === "exact")
		scopes.push(
			`tokens: exactMints([${policy.tokens.rules
				.map(
					(rule) => `{
      program: ${JSON.stringify(rule.program)},
      mint: new PublicKey(${JSON.stringify(new PublicKey(rule.mint).toBase58())}),
      totalRawAmount: ${retained ? `rawAmount(${integerCode(requiredTokenCap(rule.totalRawAmount))})` : options.permission === "wrapped-sol-budget" ? "tokenUnits(1, 9)" : "tokenUnits(100, 6)"}
    }`,
				)
				.join(", ")}], { token2022Profile: ${policy.tokens.token2022Profile} })`,
		);
	if (policy.recipients.kind === "owners")
		scopes.push(
			`recipients: { kind: "owners", addresses: [${policy.recipients.addresses.map((address) => `new PublicKey(${JSON.stringify(new PublicKey(address).toBase58())}).toBytes()`).join(", ")}] }`,
		);
	return `permissions.transfers({
    ${common},
    ${scopes.join(",\n    ")}
  })`;
}

function sdkCode(
	options: PlaygroundGrantOptions,
	policy: PasskeyWalletPermissionPolicy,
	retained = false,
	reviewCode = "",
): string {
	const signingCallback =
		options.keySource === "burner" ||
		options.keySource === "prf" ||
		options.signing === PasskeyWalletAlgorithm.Winternitz ||
		options.signing === PasskeyWalletAlgorithm.Falcon512
			? "signAssertion"
			: "requestAssertion";
	const legacyMlDsa =
		retained && !options.keySource && options.signing === PasskeyWalletAlgorithm.MlDsa44;
	const credentialType = legacyMlDsa
		? `{ publicKey: Uint8Array } & (
  | { requestAssertion: NonNullable<PasskeyWalletSignerConfiguration["requestAssertion"]>; signAssertion?: never }
  | { signAssertion: NonNullable<PasskeyWalletSignerConfiguration["signAssertion"]>; requestAssertion?: never }
)`
		: `{
  publicKey: Uint8Array;
  ${signingCallback}: NonNullable<PasskeyWalletSignerConfiguration["${signingCallback}"]>;
}`;
	const body = options.authority
		? `type SignerRecord = Parameters<PasskeyWalletClient["createGrant"]>[0]["signer"];

export async function createGrant(wallet: PasskeyWalletClient, signer: SignerRecord, signal?: AbortSignal) {
  const validFrom = unixTime(${JSON.stringify(new Date(Number(policy.validFrom) * 1000).toISOString())});
  const policy = ${policyCode(policy, options, retained)};
  await compilePasskeyWalletPermissionPolicy(policy);
  return wallet.createGrant({
    kind: "native",
    signer,
    authorityAddress: ${JSON.stringify(options.authority.address)},
    policy,
    ...(signal ? { signal } : {})
  });
}`
		: `type SignerRecord = Parameters<PasskeyWalletClient["createGrant"]>[0]["signer"];
type Credential = ${credentialType};

export async function createGrant(wallet: PasskeyWalletClient, signer: SignerRecord, credential: Credential, signal?: AbortSignal) {
  const validFrom = unixTime(${JSON.stringify(new Date(Number(policy.validFrom) * 1000).toISOString())});
  const policy = ${policyCode(policy, options, retained)};
  await compilePasskeyWalletPermissionPolicy(policy);
  const configuration: PasskeyWalletSignerConfiguration = {
    ${legacyMlDsa ? "...credential," : `publicKey: credential.publicKey,\n    ${signingCallback}: credential.${signingCallback},`}
    signerAddress: signer.publicKey.toBase58(),
    algorithm: PasskeyWalletAlgorithm.${{ "ml-dsa-44": "MlDsa44", es256: "Es256", "falcon-512": "Falcon512", winternitz: "Winternitz" }[options.signing]}
  };
  const grant = await wallet.createGrant({
    kind: "signature",
    signer,
    algorithm: configuration.algorithm,
    publicKey: configuration.publicKey,
    policy,
    credential: configuration,
    ...(signal ? { signal } : {})
  });
  return { grant, configuration };
}`;
	const usage = `${body}\n${reviewCode}`;
	const used = (name: string) => new RegExp(`\\b${name}\\b`).test(usage);
	const helpers = [
		"PasskeyWalletAlgorithm",
		"permissions",
		"exactMints",
		"sol",
		"unlimited",
		"rawAmount",
		"tokenUnits",
		"unixTime",
		"expiresIn",
		"hours",
		"minutes",
		"days",
		"compilePasskeyWalletPermissionPolicy",
	].filter(used);
	return `import { ${helpers.join(", ")} } from "@vegakey/sdk/passkey-wallet";
import type { PasskeyWalletClient${options.authority ? "" : ", PasskeyWalletSignerConfiguration"} } from "@vegakey/sdk/passkey-wallet/client";${used("PublicKey") ? '\nimport { PublicKey } from "@solana/web3.js";' : ""}

${body}`;
}

function reviewImports(code: string): string {
	const helpers = ["PasskeyWalletAlgorithm", "rawAmount", "sol"].filter((name) =>
		new RegExp(`\\b${name}\\b`).test(code),
	);
	return [
		...(helpers.length
			? [`import { ${helpers.join(", ")} } from "@vegakey/sdk/passkey-wallet";`]
			: []),
		...(code.includes("PublicKey") ? ['import { PublicKey } from "@solana/web3.js";'] : []),
	].join("\n");
}

/** now and expiresAt use epoch milliseconds. Retained policies need metadata verified on network. */
export function createGrantExample(
	options: PlaygroundGrantOptions,
	now: number,
	retainedPolicy?: PasskeyWalletPermissionPolicy,
	network: PlaygroundNetwork = "mainnet",
	verifiedTokenMetadata: readonly GrantTokenMetadata[] = [],
	detail: "page" | "app" = "app",
): GrantExample {
	if (!permissionOptions.some(({ value }) => value === options.permission))
		throw new TypeError("Choose supported grant options before approving.");
	if (retainedPolicy && options.permission === "identity")
		throw new TypeError("Identity access does not create a program grant.");
	const expiresAt = retainedPolicy
		? Number(retainedPolicy.validUntil) * 1000
		: (Math.floor(now / 1000) + durationSeconds[options.duration]) * 1000;
	if (
		!Number.isSafeInteger(now) ||
		now < 0 ||
		!Number.isSafeInteger(expiresAt) ||
		Number.isNaN(new Date(expiresAt).getTime())
	) {
		throw new TypeError("Grant time must be a nonnegative safe epoch millisecond integer");
	}
	if (options.permission === "identity") {
		return {
			requestedPermissions: [
				VegakeyAccountPermission.UserId,
				VegakeyAccountPermission.Email,
				VegakeyAccountPermission.WalletAddress,
			],
			grantDetails: [],
			expiresAt,
			title: "Identity only",
			sdk: "",
			react: "",
			solana: "",
		};
	}
	if (options.authority && !grantAuthorityAddress(options.authority.address)) {
		return {
			requestedPermissions: [],
			grantDetails: [],
			expiresAt,
			title: "Wallet or program",
			sdk: "",
			react: "",
			solana: "",
			warning:
				"Enter a valid Solana wallet or program authority address before creating this grant.",
		};
	}

	if (retainedPolicy && retainedPolicy.version !== 3)
		throw new TypeError("Grants require the current permission policy format.");
	const count =
		retainedPolicy?.maxTransactions ??
		(options.transactionLimit === "unlimited" ? 0n : BigInt(options.transactionLimit));
	const common = {
		validFrom: BigInt(Math.floor(now / 1000)),
		validUntil: BigInt(expiresAt / 1000),
		maxTransactions: count,
	};
	let policy: PasskeyWalletPermissionPolicy;
	let title: string;
	let rows: VegakeyGrantDetail[];
	let warning: string | undefined;
	switch (options.permission) {
		case "sol-incinerator-unlimited":
			policy =
				retainedPolicy ??
				permissions.transfers({
					...common,
					nativeSol: unlimited(),
					recipients: {
						kind: "owners",
						addresses: [new PublicKey(PLAYGROUND_SEND_RECIPIENT).toBytes()],
					},
				});
			if (
				policy.mode !== "direct-transfers" ||
				policy.nativeSol.kind !== "unlimited" ||
				policy.tokens.kind !== "none" ||
				policy.recipients.kind !== "owners" ||
				policy.recipients.addresses.length !== 1 ||
				new PublicKey(policy.recipients.addresses[0]!).toBase58() !== PLAYGROUND_SEND_RECIPIENT
			)
				throw new TypeError(
					"This grant requires unlimited SOL to the incinerator with no token authority.",
				);
			title = "Unlimited SOL to incinerator";
			rows = [
				{ field: VegakeyGrantField.Authority, value: "Unlimited SOL" },
				{ field: VegakeyGrantField.Recipient, value: PLAYGROUND_SEND_RECIPIENT },
			];
			break;
		case "jupiter-swaps":
			policy =
				retainedPolicy ??
				permissions.trustedPrograms({
					...common,
					rules: JUPITER_SWAPS.instructions.map(({ prefix }) => ({
						program: new PublicKey(JUPITER_SWAPS.programAddress).toBytes(),
						instructionPrefix: Uint8Array.from(prefix),
					})),
				});
			if (
				policy.mode !== "trusted-programs" ||
				policy.rules.length === 0 ||
				policy.rules.some(({ instructionPrefix }) => instructionPrefix.length === 0)
			)
				throw new TypeError("Program access requires exact nonempty instruction prefixes.");
			title = retainedPolicy ? "Program access" : "Jupiter route swaps";
			warning = retainedPolicy
				? "No spending or output cap. Approved instructions can call other programs."
				: JUPITER_SWAPS.warning;
			rows = [
				...Array.from(
					new Set(policy.rules.map(({ program }) => new PublicKey(program).toBase58())),
				).map((value) => ({ field: VegakeyGrantField.Program as const, value })),
				...policy.rules.map(({ instructionPrefix }) => ({
					field: VegakeyGrantField.InstructionPrefix as const,
					value: Array.from(instructionPrefix, (byte) => byte.toString(16).padStart(2, "0")).join(
						"",
					),
				})),
				{ field: VegakeyGrantField.Authority, value: warning },
			];
			break;
		case "sol-recipient-budget": {
			const recipient = grantRecipient(options.recipient);
			if (!recipient && !retainedPolicy)
				return {
					requestedPermissions: [],
					grantDetails: [],
					expiresAt,
					title: "10 SOL to one recipient",
					warning: "Enter a valid Solana recipient address to review this grant.",
					sdk: "",
					react: "",
					solana: "",
				};
			policy =
				retainedPolicy ??
				permissions.transfers({
					...common,
					nativeSol: { total: sol(10) },
					recipients: { kind: "owners", addresses: [new PublicKey(recipient!).toBytes()] },
				});
			if (
				policy.mode !== "direct-transfers" ||
				policy.nativeSol.kind !== "capped" ||
				policy.tokens.kind !== "none" ||
				policy.recipients.kind !== "owners" ||
				policy.recipients.addresses.length !== 1
			)
				throw new TypeError(
					"This grant requires capped SOL and exactly one recipient with no token authority.",
				);
			title = retainedPolicy ? "SOL to one recipient" : "10 SOL to one recipient";
			rows = [
				{ field: VegakeyGrantField.SpendingLimit, value: policy.nativeSol.total },
				{
					field: VegakeyGrantField.Recipient,
					value: new PublicKey(policy.recipients.addresses[0]!).toBase58(),
				},
			];
			break;
		}
		case "sol-budget":
			policy = permissions.transfers({ ...common, nativeSol: { total: sol(SOL_BUDGET.amount) } });
			title = "SOL budget";
			rows = [];
			break;
		case "token-budget":
		case "sol-usdc-budget":
		case "wrapped-sol-budget": {
			const wrapped = options.permission === "wrapped-sol-budget";
			const budget = wrapped ? WRAPPED_SOL_BUDGET : USDC_BUDGET;
			const mint = wrapped ? WRAPPED_SOL_BUDGET.mint : usdcMint(network);
			if (!mint && !retainedPolicy) {
				return {
					requestedPermissions: [],
					grantDetails: [],
					expiresAt,
					title: "USDC budget",
					warning: "USDC budgets are unavailable on Solana Testnet. Choose Devnet or Localnet.",
					sdk: "",
					react: "",
					solana: "",
				};
			}
			policy = permissions.transfers({
				...common,
				...(options.permission === "sol-usdc-budget" ? { nativeSol: { total: sol(1) } } : {}),
				tokens: exactMints(
					[
						{
							program: budget.program,
							mint: new PublicKey(mint ?? USDC_BUDGET.mints.mainnet),
							totalRawAmount: budget.totalRawAmount,
						},
					],
					{ token2022Profile: 0 },
				),
			});
			title = retainedPolicy
				? "Token budget"
				: wrapped
					? "Wrapped SOL budget"
					: options.permission === "sol-usdc-budget"
						? "SOL + USDC budget"
						: "USDC budget";
			rows = [];
			break;
		}
	}
	if (retainedPolicy) policy = retainedPolicy;
	if (options.permission === "sol-budget") {
		if (
			policy.mode !== "direct-transfers" ||
			policy.nativeSol.kind !== "capped" ||
			typeof policy.nativeSol.total !== "bigint" ||
			policy.tokens.kind !== "none"
		) {
			throw new TypeError(
				"The SOL budget must use a capped native SOL policy with no token authority.",
			);
		}
		rows = [{ field: VegakeyGrantField.SpendingLimit, value: policy.nativeSol.total }];
	}
	if (["token-budget", "sol-usdc-budget", "wrapped-sol-budget"].includes(options.permission)) {
		if (
			policy.mode !== "direct-transfers" ||
			(options.permission === "sol-usdc-budget"
				? policy.nativeSol.kind !== "capped"
				: policy.nativeSol.kind !== "deny") ||
			policy.tokens.kind !== "exact" ||
			policy.tokens.rules.length === 0
		) {
			throw new TypeError(
				"The token budget must use capped exact mint rules with no native SOL authority.",
			);
		}
		rows = policy.tokens.rules.flatMap((rule) => [
			{
				field: VegakeyGrantField.TokenAmounts,
				value: {
					amount: requiredTokenCap(rule.totalRawAmount),
					...tokenMetadata(new PublicKey(rule.mint), rule.program, verifiedTokenMetadata, network),
				},
			},
			{
				field: VegakeyGrantField.TokenMint,
				value: new PublicKey(rule.mint),
			},
			{
				field: VegakeyGrantField.TokenProgram,
				value:
					rule.program === "token-2022"
						? VegakeyTokenProgram.Token2022
						: VegakeyTokenProgram.Tokenkeg,
			},
		]);
		if (policy.nativeSol.kind === "capped")
			rows.unshift({ field: VegakeyGrantField.SpendingLimit, value: policy.nativeSol.total });
	}
	if (options.authority) {
		rows = rows.filter(({ field }) => field !== VegakeyGrantField.Authority);
		rows.push({ field: VegakeyGrantField.Authority, value: options.authority.address });
		warning = [
			warning,
			"This grant requires a wallet program deployment with native authority support.",
			"This approved authority can spend within these limits without your account passkey.",
		]
			.filter(Boolean)
			.join(" ");
	}
	if (options.keySource === "burner")
		warning = [
			warning,
			"Burner test key: stored unencrypted in this browser. Use only for testing.",
		]
			.filter(Boolean)
			.join(" ");
	if (options.keySource === "prf")
		warning = [
			warning,
			"Passkey-protected key: generated software key encrypted under your account passkey. Each signature prompts your passkey; encrypted key data stays in this browser.",
			options.signing === PasskeyWalletAlgorithm.Winternitz
				? "Preserve the Winternitz rotating-state journal in this browser."
				: undefined,
		]
			.filter(Boolean)
			.join(" ");
	rows.push(
		...(options.authority
			? []
			: [{ field: VegakeyGrantField.Signing as const, value: options.signing }]),
		{
			field: VegakeyGrantField.Transactions,
			value: count,
		},

		{
			field: VegakeyGrantField.Expires,
			value: policy.validUntil * 1_000_000_000n,
		},
	);
	const sdk = sdkCode(options, policy, Boolean(retainedPolicy));
	const reviewCode = grantDetailsCode(rows);
	const reactSetup =
		detail === "page"
			? `// Save the SDK example as grant.ts; your app supplies its authenticated inputs.
import { createGrant } from "./grant";
type GrantInput = Parameters<typeof createGrant>;
${reviewImports(reviewCode)}`
			: sdkCode(options, policy, Boolean(retainedPolicy), reviewCode);
	const react = `${reactSetup}

import "@vegakey/design-system/styles.css";
import "@vegakey/widget/styles.css";
import type { VegakeyAccountClient } from "@vegakey/sdk";
import { VegakeyAccountSurface, VegakeyGrantField,${rows.some(({ field }) => field === VegakeyGrantField.TokenProgram) ? " VegakeyTokenProgram," : ""} type EmailAuthAdapter, type VegakeySignInApprovalIdentity } from "@vegakey/widget";

export function GrantApproval({ client, wallet, signer, ${options.authority ? "" : "credential, "}emailAuth }: {
  client: VegakeyAccountClient;
  wallet: ${detail === "page" ? "GrantInput[0]" : "PasskeyWalletClient"};
  signer: ${detail === "page" ? "GrantInput[1]" : "SignerRecord"};
  ${options.authority ? "" : `credential: ${detail === "page" ? "GrantInput[2]" : "Credential"};\n  `}emailAuth: EmailAuthAdapter;
}) {
  async function approve(identity: VegakeySignInApprovalIdentity, signal: AbortSignal) {
    signal.throwIfAborted();
    if (identity.method === "passkey") throw new Error("Use your authenticated account wallet.");
    const confirmed = await emailAuth.getSession();
    if (!confirmed || confirmed.id !== identity.user.id) throw new Error("Your account changed.");
    await createGrant(wallet, signer, ${options.authority ? "" : "credential, "}signal);
    signal.throwIfAborted();
  }
  return <main data-vegakey-design-system>
    <p>${options.authority ? "This approved authority can spend within these limits without your account passkey." : "Review the requested access and expiry."}</p>
    <VegakeyAccountSurface
      client={client}
      mode="sign-in"
      signInRequestKind="grant"
      emailAuth={emailAuth}
      grantDetails={${reviewCode}}
      signInExpiresAt={${expiresAt}}
      onApproveSignIn={approve}
    />
  </main>;
}`;
	const solana = options.authority
		? `${sdk}

import type { Keypair } from "@solana/web3.js";
import type { PasskeyWalletNativeAuthoritySigner } from "@vegakey/sdk/passkey-wallet/client";

// A connected Solana wallet supplies its transaction signer through the same execution API.
export async function executeGrant(
  wallet: PasskeyWalletClient,
  signerAddress: string,
  authoritySigner: Keypair | PasskeyWalletNativeAuthoritySigner,
  instructions: Parameters<PasskeyWalletClient["execute"]>[0]["instructions"],
  authority: string
) {
  return wallet.execute({
    authorization: { kind: "grant", proof: { kind: "native", signerAddress, authoritySigner } },
    instructions,
    authority
  });
}

// Program PDA authorities build the instruction and call it through their own invoke_signed.
import { createPasskeyWalletNativeExecuteInstruction } from "@vegakey/sdk/passkey-wallet";
${sdk.includes("import { PublicKey }") ? "" : 'import { PublicKey } from "@solana/web3.js";'}

export function buildAuthorityExecution(
  input: Omit<Parameters<typeof createPasskeyWalletNativeExecuteInstruction>[0], "authorityAddress">
) {
  return createPasskeyWalletNativeExecuteInstruction({
    ...input,
    authorityAddress: new PublicKey(${JSON.stringify(options.authority.address)}).toBytes()
  });
}`
		: `${sdk}

export async function executeGrant(
  wallet: PasskeyWalletClient,
  signer: SignerRecord,
  credential: Credential,
  instructions: Parameters<PasskeyWalletClient["execute"]>[0]["instructions"],
  authority: string
) {
  const { configuration } = await createGrant(wallet, signer, credential);
  return wallet.execute({
    authorization: { kind: "grant", proof: { kind: "signature", signer: configuration } },
    instructions,
    authority
  });
}`;
	return {
		requestedPermissions: [],
		grantDetails: rows,
		policy,
		expiresAt,
		sdk,
		react,
		solana,
		title,
		...(warning ? { warning } : {}),
	};
}
