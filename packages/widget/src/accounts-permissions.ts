import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { PublicKey } from "@solana/web3.js";

/** Account information an app can request during sign-in. */
export enum VegakeyAccountPermission {
	UserId = "user-id",
	Email = "email",
	Name = "name",
	WalletAddress = "wallet-address",
}

/** Fields supported by the widget's grant review. */
export enum VegakeyGrantField {
	CanSend = "can-send",
	SpendingLimit = "spending-limit",
	PaymentCount = "payment-count",
	Recipient = "recipient",
	TokenMint = "token-mint",
	TokenProgram = "token-program",
	Tokens = "tokens",
	TokenAmounts = "token-amounts",
	Program = "program",
	InstructionPrefix = "instruction-prefix",
	Execution = "execution",
	Signing = "signing",
	Transactions = "transactions",
	Instructions = "instructions",
	Expires = "expires",
	Authority = "authority",
}

/** Token programs supported by grant review. */
export enum VegakeyTokenProgram {
	Tokenkeg = "spl-token",
	Token2022 = "token-2022",
}

/** Display metadata must describe this exact mint on the grant's network. */
export interface VegakeyGrantTokenAmount {
	/** Unsigned u64 amount in raw token base units. */
	readonly amount: bigint;
	readonly mint: PublicKey;
	/** Verified mint decimals, from 0 through 255. */
	readonly decimals: number;
	readonly symbol?: string;
}

export type VegakeyGrantDetail =
	| {
			readonly field: VegakeyGrantField.SpendingLimit;
			/** Unsigned u64 lamports. */
			readonly value: bigint;
	  }
	| {
			readonly field: VegakeyGrantField.TokenAmounts;
			readonly value: VegakeyGrantTokenAmount;
	  }
	| {
			readonly field: VegakeyGrantField.TokenProgram;
			readonly value: VegakeyTokenProgram;
	  }
	| {
			readonly field: VegakeyGrantField.Signing;
			readonly value: PasskeyWalletAlgorithm;
	  }
	| {
			readonly field: VegakeyGrantField.Expires;
			/** Unsigned u64 Unix nanoseconds. The widget formats the date. */
			readonly value: bigint;
	  }
	| {
			readonly field: VegakeyGrantField.Transactions;
			/** Unsigned u64 transaction count. Zero means no count limit. */
			readonly value: bigint;
	  }
	| {
			readonly field: VegakeyGrantField.TokenMint;
			readonly value: PublicKey;
	  }
	| {
			readonly field: Exclude<
				VegakeyGrantField,
				| VegakeyGrantField.SpendingLimit
				| VegakeyGrantField.TokenAmounts
				| VegakeyGrantField.TokenProgram
				| VegakeyGrantField.Signing
				| VegakeyGrantField.Expires
				| VegakeyGrantField.Transactions
				| VegakeyGrantField.TokenMint
			>;
			readonly value: string;
	  };

/** Internal presentation shared by account and provider request summaries. */
export interface AccountPermissionDisplayRow {
	readonly id?: string;
	readonly scope?: string;
	readonly title: string;
	readonly description?: string | undefined;
	readonly format?: "address" | undefined;
}

const accountPermissions: Record<VegakeyAccountPermission, { title: string; description: string }> =
	{
		[VegakeyAccountPermission.UserId]: { title: "User ID", description: "Identify your account" },
		[VegakeyAccountPermission.Email]: { title: "Email address", description: "Read your email" },
		[VegakeyAccountPermission.Name]: { title: "Name", description: "Read your account name" },
		[VegakeyAccountPermission.WalletAddress]: {
			title: "Wallet address",
			description: "View your wallet address",
		},
	};

const grantLabels: Record<VegakeyGrantField, string> = {
	[VegakeyGrantField.CanSend]: "Can send",
	[VegakeyGrantField.SpendingLimit]: "Spending limit",
	[VegakeyGrantField.PaymentCount]: "Number of payments",
	[VegakeyGrantField.Recipient]: "Recipient",
	[VegakeyGrantField.TokenMint]: "Token mint",
	[VegakeyGrantField.TokenProgram]: "Token program",
	[VegakeyGrantField.Tokens]: "Tokens",
	[VegakeyGrantField.TokenAmounts]: "Token amounts",
	[VegakeyGrantField.Program]: "Program",
	[VegakeyGrantField.InstructionPrefix]: "Instruction prefix",
	[VegakeyGrantField.Execution]: "Execution",
	[VegakeyGrantField.Signing]: "Signing",
	[VegakeyGrantField.Transactions]: "Transactions",
	[VegakeyGrantField.Instructions]: "Instructions",
	[VegakeyGrantField.Expires]: "Expires",
	[VegakeyGrantField.Authority]: "Authority",
};

const tokenProgramLabels: Record<VegakeyTokenProgram, string> = {
	[VegakeyTokenProgram.Tokenkeg]: "SPL Token",
	[VegakeyTokenProgram.Token2022]: "Token-2022",
};

const signingLabels: Record<PasskeyWalletAlgorithm, string> = {
	[PasskeyWalletAlgorithm.MlDsa44]: "ML-DSA-44",
	[PasskeyWalletAlgorithm.Es256]: "ES256",
	[PasskeyWalletAlgorithm.Falcon512]: "Falcon-512",
	[PasskeyWalletAlgorithm.Winternitz]: "Winternitz",
};

function isUnsignedU64(value: unknown): value is bigint {
	return typeof value === "bigint" && value >= 0n && value <= 18_446_744_073_709_551_615n;
}

const expiryFormatter = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeStyle: "short",
});

function tokenAmountDescription(value: unknown): string {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		!Object.hasOwn(value, "amount") ||
		!Object.hasOwn(value, "mint") ||
		!Object.hasOwn(value, "decimals") ||
		Reflect.ownKeys(value).some(
			(key) => key !== "amount" && key !== "mint" && key !== "decimals" && key !== "symbol",
		)
	) {
		throw new TypeError("Token amounts require an amount, mint and verified decimals.");
	}
	const token = value as VegakeyGrantTokenAmount;
	if (
		!isUnsignedU64(token.amount) ||
		!(token.mint instanceof PublicKey) ||
		!Number.isInteger(token.decimals) ||
		token.decimals < 0 ||
		token.decimals > 255 ||
		(Object.hasOwn(token, "symbol") &&
			(typeof token.symbol !== "string" ||
				token.symbol.length === 0 ||
				token.symbol.length > 32 ||
				token.symbol.trim() !== token.symbol ||
				Array.from(token.symbol).some(
					(character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
				)))
	) {
		throw new TypeError("Invalid token amount or mint metadata.");
	}
	const scale = 10n ** BigInt(token.decimals);
	const whole = token.amount / scale;
	const fraction = (token.amount % scale)
		.toString()
		.padStart(token.decimals, "0")
		.replace(/0+$/, "");
	return `${whole}${fraction ? `.${fraction}` : ""} ${token.symbol ?? (token.amount === scale ? "token" : "tokens")}`;
}

/** Keep exact values in review identity even when display formatting hides a difference. */
export function accountGrantDetailsKey(
	details: readonly VegakeyGrantDetail[] | undefined,
): string | undefined {
	return details === undefined
		? undefined
		: JSON.stringify(
				details.map((detail) => {
					if (detail.field === VegakeyGrantField.TokenAmounts) {
						const { amount, mint, decimals, symbol } = detail.value;
						return [detail.field, amount.toString(), mint.toBase58(), decimals, symbol ?? null];
					}
					return [
						detail.field,
						detail.field === VegakeyGrantField.TokenMint
							? detail.value.toBase58()
							: String(detail.value),
					];
				}),
			);
}

function grantDescription(field: VegakeyGrantField, value: unknown): string {
	switch (field) {
		case VegakeyGrantField.SpendingLimit: {
			if (!isUnsignedU64(value)) break;
			const whole = value / 1_000_000_000n;
			const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
			return `${whole}${fraction ? `.${fraction}` : ""} SOL`;
		}
		case VegakeyGrantField.TokenAmounts:
			return tokenAmountDescription(value);
		case VegakeyGrantField.Expires:
			if (isUnsignedU64(value)) return expiryFormatter.format(Number(value / 1_000_000n));
			break;
		case VegakeyGrantField.Transactions:
			if (isUnsignedU64(value)) return value === 0n ? "Unlimited" : `Up to ${value}`;
			break;
		case VegakeyGrantField.TokenMint:
			if (value instanceof PublicKey) return value.toBase58();
			break;
		case VegakeyGrantField.TokenProgram:
			if (typeof value === "string" && Object.hasOwn(tokenProgramLabels, value)) {
				return tokenProgramLabels[value as VegakeyTokenProgram];
			}
			break;
		case VegakeyGrantField.Signing:
			if (typeof value === "string" && Object.hasOwn(signingLabels, value)) {
				return signingLabels[value as PasskeyWalletAlgorithm];
			}
			break;
		default:
			if (typeof value === "string") return value;
	}
	throw new TypeError("Unsupported grant detail value. Use the value type required by its field.");
}

/** Validate untyped hosts too, before any authentication or authorization begins. */
export function resolveAccountPermissions(
	requestedPermissions: readonly VegakeyAccountPermission[] | undefined,
	grantDetails: readonly VegakeyGrantDetail[] | undefined,
): readonly AccountPermissionDisplayRow[] {
	const rows: AccountPermissionDisplayRow[] = [];
	if (requestedPermissions !== undefined) {
		if (!Array.isArray(requestedPermissions)) {
			throw new TypeError(
				"requestedPermissions must be an array of VegakeyAccountPermission values.",
			);
		}
		for (const [index, permission] of requestedPermissions.entries()) {
			if (typeof permission !== "string" || !Object.hasOwn(accountPermissions, permission)) {
				throw new TypeError("Unsupported account permission. Use VegakeyAccountPermission values.");
			}
			rows.push({
				id: `account:${permission}:${index}`,
				...accountPermissions[permission as VegakeyAccountPermission],
			});
		}
	}
	if (grantDetails !== undefined) {
		if (!Array.isArray(grantDetails)) {
			throw new TypeError("grantDetails must be an array of VegakeyGrantDetail values.");
		}
		for (const [index, detail] of grantDetails.entries()) {
			if (
				!detail ||
				typeof detail !== "object" ||
				Array.isArray(detail) ||
				!Object.hasOwn(detail, "field") ||
				!Object.hasOwn(detail, "value") ||
				typeof detail.field !== "string" ||
				!Object.hasOwn(grantLabels, detail.field) ||
				Reflect.ownKeys(detail).some((key) => key !== "field" && key !== "value")
			) {
				throw new TypeError(
					"Unsupported grant detail. Use a VegakeyGrantField and its required value type.",
				);
			}
			rows.push({
				id: `grant:${detail.field}:${index}`,
				title: grantLabels[detail.field as VegakeyGrantField],
				description: grantDescription(detail.field, detail.value),
				format:
					detail.field === VegakeyGrantField.Recipient ||
					detail.field === VegakeyGrantField.TokenMint ||
					detail.field === VegakeyGrantField.Program
						? "address"
						: undefined,
			});
		}
	}
	return rows;
}
