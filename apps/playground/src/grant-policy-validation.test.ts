// @vitest-environment node
import { PublicKey } from "@solana/web3.js";
import type { Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
	encodePasskeyWalletPermissionPolicy,
	PasskeyWalletAlgorithm,
} from "@vegakey/sdk/passkey-wallet";
import { createGrantExample, DEFAULT_GRANT_OPTIONS, selectGrantPermission } from "./grant-examples";
import { JUPITER_SWAPS, USDC_BUDGET, WRAPPED_SOL_BUDGET } from "./grant-permission-catalog";
import {
	assertStandardGrantPolicy,
	assertGrantOptions,
	assertNewGrantOptions,
	validateGrantMint,
	validateGrantProgram,
} from "./grant-policy-validation";

const networks = ["mainnet", "devnet", "localnet", "testnet"] as const;
const presets = ["sol-usdc-budget", "wrapped-sol-budget"] as const;
const time = 1_800_000_000_000;

function mintAccount(decimals: number) {
	const data = new Uint8Array(82);
	data[44] = decimals;
	data[45] = 1;
	return { data, executable: false, owner: new PublicKey(USDC_BUDGET.programAddress) };
}

describe("additional capped permission presets", () => {
	for (const permission of presets) {
		for (const network of networks) {
			it(`${permission} binds its exact policy and mint to ${network}`, async () => {
				const options = { ...DEFAULT_GRANT_OPTIONS, permission };
				const example = createGrantExample(options, time, undefined, network);
				if (permission === "sol-usdc-budget" && network === "testnet") {
					expect(example.policy).toBeUndefined();
					const getAccountInfo = vi.fn();
					await expect(
						validateGrantMint({
							options,
							network,
							connection: { getAccountInfo },
							signal: new AbortController().signal,
						}),
					).rejects.toThrow("unavailable");
					expect(getAccountInfo).not.toHaveBeenCalled();
					return;
				}
				const policy = example.policy!;
				expect(() => assertStandardGrantPolicy(options, policy, network)).not.toThrow();
				expect(policy.version).toBe(3);
				expect(policy).not.toHaveProperty("maxInstructions");
				expect(policy.mode).toBe("direct-transfers");
				if (policy.mode !== "direct-transfers" || policy.tokens.kind !== "exact")
					throw new Error("Expected exact transfer policy");
				const wrapped = permission === "wrapped-sol-budget";
				const mint = wrapped ? WRAPPED_SOL_BUDGET.mint : USDC_BUDGET.mints[network]!;
				expect(policy.nativeSol).toEqual(
					wrapped ? { kind: "deny" } : { kind: "capped", total: 1_000_000_000n },
				);
				expect(policy.tokens.rules).toEqual([
					{
						program: "spl-token",
						mint: new PublicKey(mint).toBytes(),
						totalRawAmount: wrapped ? 1_000_000_000n : 100_000_000n,
					},
				]);
				const getAccountInfo = vi.fn(async () => mintAccount(wrapped ? 9 : 6));
				await validateGrantMint({
					options,
					network,
					connection: { getAccountInfo } as unknown as Pick<Connection, "getAccountInfo">,
					signal: new AbortController().signal,
				});
				expect(getAccountInfo).toHaveBeenCalledExactlyOnceWith(new PublicKey(mint), {
					commitment: "finalized",
				});
			});
		}

		it.each(["mint", "program", "amount", "native", "expiry", "recipient"] as const)(
			`${permission} rejects altered %s authority`,
			(change) => {
				const options = { ...DEFAULT_GRANT_OPTIONS, permission };
				const policy = createGrantExample(options, time, undefined, "devnet").policy!;
				if (policy.mode !== "direct-transfers" || policy.tokens.kind !== "exact")
					throw new Error("Expected exact transfer policy");
				const original = encodePasskeyWalletPermissionPolicy(policy);
				const altered = {
					...policy,
					...(change === "native"
						? { nativeSol: { kind: "capped" as const, total: 2_000_000_000n } }
						: {}),
					...(change === "expiry" ? { validUntil: policy.validUntil + 1n } : {}),
					...(change === "recipient"
						? { recipients: { kind: "owners" as const, addresses: [new Uint8Array(32).fill(4)] } }
						: {}),
					tokens: {
						...policy.tokens,
						...(change === "program" ? { token2022Profile: 1 as const } : {}),
						rules: policy.tokens.rules.map((rule) => ({
							...rule,
							...(change === "mint" ? { mint: new Uint8Array(32).fill(9) } : {}),
							...(change === "program" ? { program: "token-2022" as const } : {}),
							...(change === "amount" ? { totalRawAmount: 2_000_000_000n } : {}),
						})),
					},
				};
				expect(() => assertStandardGrantPolicy(options, altered, "devnet")).toThrow(
					"fixed permissions",
				);
				expect(encodePasskeyWalletPermissionPolicy(policy)).toEqual(original);
			},
		);

		it.each([
			"missing",
			"owner",
			"size",
			"executable",
			"uninitialized",
			"decimals",
			"mint-authority",
			"freeze-authority",
		] as const)(`${permission} rejects a mint with %s before authority`, async (invalid) => {
			const account = mintAccount(permission === "wrapped-sol-budget" ? 9 : 6);
			if (invalid === "owner") account.owner = new PublicKey(new Uint8Array(32));
			if (invalid === "size") account.data = new Uint8Array(83);
			if (invalid === "executable") account.executable = true;
			if (invalid === "uninitialized") account.data[45] = 0;
			if (invalid === "decimals") account.data[44] = 8;
			if (invalid === "mint-authority") account.data[0] = 2;
			if (invalid === "freeze-authority") account.data[46] = 2;
			const getAccountInfo = vi.fn(async () => (invalid === "missing" ? null : account));
			await expect(
				validateGrantMint({
					options: { ...DEFAULT_GRANT_OPTIONS, permission },
					network: "devnet",
					connection: { getAccountInfo } as unknown as Pick<Connection, "getAccountInfo">,
					signal: new AbortController().signal,
				}),
			).rejects.toThrow(/mint/);
		});
	}
});

describe("one-recipient SOL grants", () => {
	const recipient = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
	const options = {
		...DEFAULT_GRANT_OPTIONS,
		permission: "sol-recipient-budget" as const,
		duration: "365d" as const,
		recipient,
	};

	it.each([undefined, "", "bad", "1111"])(
		"does not create a policy for recipient %s",
		(invalidRecipient) => {
			const example = createGrantExample({ ...options, recipient: invalidRecipient ?? "" }, time);
			expect(example.policy).toBeUndefined();
			expect(example.sdk).toBe("");
			expect(example.warning).toContain("recipient address");
		},
	);

	it("binds the complete 10 SOL budget, one recipient and 365-day validity", () => {
		const example = createGrantExample(options, time);
		expect(example.policy).toMatchObject({
			version: 3,
			nativeSol: { kind: "capped", total: 10_000_000_000n },
			tokens: { kind: "none" },
			recipients: { kind: "owners", addresses: [new PublicKey(recipient).toBytes()] },
			validUntil: 1_831_536_000n,
		});
		expect(() => assertStandardGrantPolicy(options, example.policy!, "devnet")).not.toThrow();
		expect(example.sdk).toContain("sol(10)");
		expect(example.sdk).toContain("expiresIn(days(365), validFrom)");
		expect(example.sdk).toContain(recipient);
	});

	it.each(["recipient", "unrestricted", "amount", "expiry"] as const)(
		"rejects changed %s authority",
		(change) => {
			const policy = createGrantExample(options, time).policy!;
			if (policy.mode !== "direct-transfers") throw new Error("Expected transfer policy");
			const altered = {
				...policy,
				...(change === "recipient"
					? { recipients: { kind: "owners" as const, addresses: [new Uint8Array(32).fill(8)] } }
					: {}),
				...(change === "unrestricted" ? { recipients: { kind: "any" as const } } : {}),
				...(change === "amount"
					? { nativeSol: { kind: "capped" as const, total: 11_000_000_000n } }
					: {}),
				...(change === "expiry" ? { validUntil: policy.validUntil + 1n } : {}),
			};
			expect(() => assertStandardGrantPolicy(options, altered, "devnet")).toThrow(
				"fixed permissions",
			);
		},
	);
});

describe("unlimited incinerator policy validation", () => {
	const options = selectGrantPermission(DEFAULT_GRANT_OPTIONS, "sol-incinerator-unlimited");

	it.each(networks)("accepts the fixed policy on %s without a mint lookup", async (network) => {
		const policy = createGrantExample(options, time, undefined, network).policy!;
		expect(() => assertStandardGrantPolicy(options, policy, network)).not.toThrow();
		const getAccountInfo = vi.fn();
		await validateGrantMint({
			options,
			network,
			connection: { getAccountInfo },
			signal: new AbortController().signal,
		});
		expect(getAccountInfo).not.toHaveBeenCalled();
	});

	it.each(["recipient", "unrestricted", "native cap", "token access", "expiry", "count"] as const)(
		"rejects changed %s authority without mutating the original",
		(change) => {
			const policy = createGrantExample(options, time).policy!;
			if (policy.mode !== "direct-transfers") throw new Error("Expected transfer policy");
			const original = encodePasskeyWalletPermissionPolicy(policy);
			const altered = {
				...policy,
				...(change === "recipient"
					? { recipients: { kind: "owners" as const, addresses: [new Uint8Array(32).fill(7)] } }
					: {}),
				...(change === "unrestricted" ? { recipients: { kind: "any" as const } } : {}),
				...(change === "native cap"
					? { nativeSol: { kind: "capped" as const, total: 1_000_000_000n } }
					: {}),
				...(change === "token access"
					? {
							tokens: {
								kind: "all-supported" as const,
								programs: ["spl-token" as const],
								token2022Profile: 0 as const,
							},
						}
					: {}),
				...(change === "expiry" ? { validUntil: policy.validUntil + 1n } : {}),
				...(change === "count" ? { maxTransactions: 1n } : {}),
			};
			expect(() => assertStandardGrantPolicy(options, altered, "devnet")).toThrow(
				"fixed permissions",
			);
			expect(encodePasskeyWalletPermissionPolicy(policy)).toEqual(original);
		},
	);
});

describe("Jupiter route scopes", () => {
	const options = { ...DEFAULT_GRANT_OPTIONS, permission: "jupiter-swaps" as const };
	it("permits only the two pinned eight-byte entrypoint prefixes with no financial-cap claim", () => {
		const example = createGrantExample(options, time);
		expect(example.policy).toMatchObject({ version: 3, mode: "trusted-programs" });
		if (example.policy?.mode !== "trusted-programs") throw new Error("Expected trusted programs");
		expect(example.policy.rules).toHaveLength(2);
		for (const { prefix } of JUPITER_SWAPS.instructions)
			expect(example.policy.rules).toContainEqual({
				program: new PublicKey(JUPITER_SWAPS.programAddress).toBytes(),
				instructionPrefix: Uint8Array.from(prefix),
			});
		expect(
			example.grantDetails.some(
				({ field }) => field === "spending-limit" || field === "token-amounts",
			),
		).toBe(false);
		expect(example.warning).toContain("No spending or output cap");
		expect(example.warning).toContain("Routes can call other programs.");
		expect(example.sdk).toContain(JUPITER_SWAPS.programAddress);
		expect(() => assertStandardGrantPolicy(options, example.policy!, "devnet")).not.toThrow();
	});
	it.each(["program", "prefix", "blank", "extra"] as const)(
		"rejects changed %s scope",
		(change) => {
			const policy = createGrantExample(options, time).policy!;
			if (policy.mode !== "trusted-programs") throw new Error("Expected trusted programs");
			const rules = policy.rules.map((rule, index) =>
				index === 0
					? {
							...rule,
							...(change === "program" ? { program: new Uint8Array(32).fill(8) } : {}),
							...(change === "prefix"
								? { instructionPrefix: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }
								: {}),
							...(change === "blank" ? { instructionPrefix: new Uint8Array() } : {}),
						}
					: rule,
			);
			if (change === "extra")
				rules.push({ program: new Uint8Array(32).fill(9), instructionPrefix: Uint8Array.of(1) });
			expect(() => assertStandardGrantPolicy(options, { ...policy, rules }, "devnet")).toThrow();
		},
	);
	for (const network of networks) {
		it.each(["missing", "nonexecutable", "executable"] as const)(
			`${network} requires an executable Jupiter target (%s)`,
			async (state) => {
				const getAccountInfo = vi.fn(async () =>
					state === "missing" ? null : { executable: state === "executable" },
				);
				const operation = validateGrantProgram({
					options,
					network,
					connection: { getAccountInfo } as unknown as Pick<Connection, "getAccountInfo">,
					signal: new AbortController().signal,
				});
				if (state === "executable") await expect(operation).resolves.toBeUndefined();
				else await expect(operation).rejects.toThrow("deployed and executable");
				expect(getAccountInfo).toHaveBeenCalledExactlyOnceWith(
					new PublicKey(JUPITER_SWAPS.programAddress),
					{ commitment: "finalized" },
				);
			},
		);
	}
});

describe("native authority option structure", () => {
	it.each([
		null,
		[],
		"solana",
		{},
		{ kind: "wallet", address: "address" },
		{ kind: "solana" },
		{ kind: "solana", address: 1 },
		{ kind: "solana", address: "address", extra: true },
		Object.assign(Object.create({ kind: "solana", address: "address" }), { first: 1, second: 2 }),
	])("rejects malformed authority %j", (authority) => {
		expect(() =>
			assertGrantOptions({ ...DEFAULT_GRANT_OPTIONS, keySource: undefined, authority }),
		).toThrow("Solana wallet or program authority");
	});
	it("accepts optional absence and structurally exact native requests without changing fixed policy", () => {
		expect(() => assertGrantOptions(DEFAULT_GRANT_OPTIONS)).not.toThrow();
		const options = {
			...DEFAULT_GRANT_OPTIONS,
			permission: "sol-budget" as const,
			authority: {
				kind: "solana" as const,
				address: new PublicKey(new Uint8Array(32).fill(11)).toBase58(),
			},
		};
		delete options.keySource;
		expect(() => assertGrantOptions(options)).not.toThrow();
		const example = createGrantExample(options, time);
		expect(() => assertStandardGrantPolicy(options, example.policy!, "devnet")).not.toThrow();
		// Canonical address enforcement belongs to authority validation before key creation.
		expect(() =>
			assertGrantOptions({ ...options, authority: { kind: "solana", address: "" } }),
		).not.toThrow();
	});
});

describe("new signing custody validation", () => {
	it.each(Object.values(PasskeyWalletAlgorithm))(
		"allows explicit passkey protection for %s",
		(signing) => {
			expect(() =>
				assertNewGrantOptions({ ...DEFAULT_GRANT_OPTIONS, signing, keySource: "prf" }),
			).not.toThrow();
		},
	);
	it.each([undefined] as const)("rejects a separate new ES256 grant key (%s)", (keySource) => {
		expect(() =>
			assertNewGrantOptions({ ...DEFAULT_GRANT_OPTIONS, signing: "es256", keySource }),
		).toThrow("Current passkey account");
	});
	it.each(Object.values(PasskeyWalletAlgorithm))(
		"preserves native Solana authority with %s",
		(signing) => {
			expect(() =>
				assertNewGrantOptions({
					...DEFAULT_GRANT_OPTIONS,
					signing,
					keySource: undefined,
					authority: {
						kind: "solana",
						address: new PublicKey(new Uint8Array(32).fill(11)).toBase58(),
					},
				}),
			).not.toThrow();
		},
	);
	it.each(["falcon-512", "ml-dsa-44", "winternitz"])(
		"requires explicit custody for a new %s key but preserves legacy option validation",
		(signing) => {
			const legacy = { ...DEFAULT_GRANT_OPTIONS, signing, keySource: undefined };
			expect(() => assertGrantOptions(legacy)).not.toThrow();
			expect(() => assertNewGrantOptions(legacy)).toThrow(
				"explicit burner or passkey-protected key",
			);
			expect(() => assertGrantOptions({ ...legacy, keySource: "prf" })).not.toThrow();
			expect(() => assertNewGrantOptions({ ...legacy, keySource: "prf" })).not.toThrow();
			expect(() => assertNewGrantOptions({ ...legacy, keySource: "burner" })).not.toThrow();
		},
	);
	it.each(["passkey", "software", "encrypted", "", null, true])(
		"rejects an unsupported keySource %s",
		(keySource) => {
			expect(() => assertGrantOptions({ ...DEFAULT_GRANT_OPTIONS, keySource })).toThrow(
				"key source",
			);
		},
	);
	it("rejects burner ES256 and burner authority even during structural validation", () => {
		expect(() =>
			assertGrantOptions({ ...DEFAULT_GRANT_OPTIONS, signing: "es256", keySource: "burner" }),
		).toThrow("Burner keys require");
		expect(() =>
			assertGrantOptions({
				...DEFAULT_GRANT_OPTIONS,
				signing: "falcon-512",
				keySource: "burner",
				authority: {
					kind: "solana",
					address: new PublicKey(new Uint8Array(32).fill(7)).toBase58(),
				},
			}),
		).toThrow("cannot use a Solana authority");
	});
});
