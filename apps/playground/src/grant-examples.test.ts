import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { VegakeyAccountPermission, VegakeyGrantField, VegakeyTokenProgram } from "@vegakey/widget";
import { resolve } from "node:path";
import ts from "typescript";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import * as portable from "@vegakey/sdk/passkey-wallet";
import type { PasskeyWalletPermissionPolicy } from "@vegakey/sdk/passkey-wallet";
import {
	createGrantExample,
	DEFAULT_GRANT_OPTIONS,
	permissionOptions,
	readGrantOptions,
	signingOptions,
	selectGrantPermission,
	grantRecipient,
	grantAuthorityAddress,
	grantOptionsParams,
	type PlaygroundGrantOptions,
} from "./grant-examples";

import { USDC_BUDGET, WRAPPED_SOL_BUDGET } from "./grant-permission-catalog";
import { resolveAccountPermissions } from "../../../packages/widget/src/accounts-permissions";

vi.mock("@vegakey/widget", () => import("../../../packages/widget/src/accounts-permissions"));
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";

const usdcMintAddress = USDC_BUDGET.mints.mainnet;
const now = 1_800_000_000_999;
const recipientAddress = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
function configuredOptions(options: PlaygroundGrantOptions): PlaygroundGrantOptions {
	return options.permission === "sol-recipient-budget"
		? { ...options, recipient: recipientAddress }
		: options;
}
const spendingModes = permissionOptions.filter(({ value }) => value !== "identity");

type PreviewElement = { type: unknown; props: Record<string, unknown> };
function previewElement(type: unknown, props: Record<string, unknown>): PreviewElement {
	return { type, props };
}
function previewSurface() {
	return null;
}

function loadExample(code: string, dependencies: Record<string, unknown> = {}) {
	const { outputText, diagnostics } = ts.transpileModule(code, {
		fileName: "example.tsx",
		reportDiagnostics: true,
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	});
	expect(diagnostics).toEqual([]);
	return new Function("require", "exports", `${outputText}\nreturn exports;`)((name: string) => {
		if (name === "@vegakey/sdk/passkey-wallet") return { ...portable, ...dependencies };
		if (name === "@solana/web3.js") return { PublicKey };
		throw new Error(`Unexpected runtime import: ${name}`);
	}, {}) as {
		createGrant: (...args: unknown[]) => Promise<unknown>;
		executeGrant: (...args: unknown[]) => Promise<unknown>;
	};
}

async function capturePolicy(options: PlaygroundGrantOptions) {
	const example = createGrantExample(configuredOptions(options), now);
	let policy: PasskeyWalletPermissionPolicy | undefined;
	const wallet = {
		createGrant: vi.fn(async (input: { policy: PasskeyWalletPermissionPolicy }) => {
			policy = input.policy;
			return { id: "confirmed-grant" };
		}),
	};
	const signer = { publicKey: { toBase58: () => "retained-record-address" } };
	const credential = { publicKey: Uint8Array.of(42), requestAssertion: vi.fn() };
	const exports = loadExample(example.sdk);
	await exports.createGrant(wallet, signer, credential);
	if (!policy) throw new Error("Example did not submit a policy");
	return { example, policy };
}

describe("page grant examples", () => {
	it("keeps SDK enrollment unchanged and shortens React across grant settings", async () => {
		for (const { value: permission } of spendingModes) {
			for (const { value: signing } of signingOptions) {
				for (const native of [false, true]) {
					const options = configuredOptions({
						...DEFAULT_GRANT_OPTIONS,
						permission,
						signing,
						...(native
							? { authority: { kind: "solana" as const, address: recipientAddress } }
							: {}),
					});
					const seed = createGrantExample(options, now);
					const full = createGrantExample(options, now, seed.policy);
					const page = createGrantExample(options, now, full.policy, "mainnet", [], "page");
					expect(page.sdk).toBe(full.sdk);
					expect(page.react.length).toBeLessThan(full.react.length);
					expect(page.grantDetails).toEqual(full.grantDetails);
					expect(page.solana).toBe(full.solana);
				}
			}
		}
	});
});

describe("grant URL settings", () => {
	it("ignores legacy mint and token-program URL parameters", () => {
		for (const tokenMint of ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "bad"]) {
			expect(
				readGrantOptions(
					new URLSearchParams({
						permission: "token-budget",
						tokenMint,
						tokenProgram: "token-2022",
					}),
				),
			).toEqual({ ...DEFAULT_GRANT_OPTIONS, permission: "token-budget" });
		}
	});
	it("defaults to identity with an explicit ML-DSA test burner and returns fresh values", () => {
		expect(DEFAULT_GRANT_OPTIONS).toEqual({
			signing: PasskeyWalletAlgorithm.MlDsa44,
			keySource: "burner",
			permission: "identity",
			duration: "7d",
			transactionLimit: "10",
		});
		const result = readGrantOptions(new URLSearchParams());
		expect(result).toEqual(DEFAULT_GRANT_OPTIONS);
		result.permission = "sol-budget";
		expect(DEFAULT_GRANT_OPTIONS.permission).toBe("identity");
	});

	it("whitelists each setting and discards URL authority and arbitrary fields", () => {
		for (const { value: signing } of signingOptions) {
			for (const { value: permission } of permissionOptions) {
				for (const duration of ["15m", "1h", "24h"] as const) {
					for (const transactionLimit of ["1", "10", "unlimited"] as const) {
						const settings = {
							signing,
							permission,
							duration,
							transactionLimit,
							...(permission === "sol-recipient-budget" ? { recipient: recipientAddress } : {}),
						};
						const params = new URLSearchParams({
							...settings,
							authority: "attacker",
							wallet: "attacker",
							mint: "attacker",
							requestingOrigin: "https://attacker.example",
							publicKey: "attacker",
						});
						expect(readGrantOptions(params)).toEqual(settings);
					}
				}
			}
		}
	});

	it.each([
		"",
		"ES256",
		"__proto__",
		"constructor",
		"unbounded",
		"1e3",
		"-1",
		"full-control<script>",
	])("rejects an invalid value %s independently for each field", (value) => {
		const params = new URLSearchParams({
			signing: value,
			permission: value,
			duration: value,
			transactionLimit: value,
		});
		expect(readGrantOptions(params)).toEqual(DEFAULT_GRANT_OPTIONS);
		params.set("duration", "15m");
		expect(readGrantOptions(params)).toEqual({ ...DEFAULT_GRANT_OPTIONS, duration: "15m" });
	});
});

describe("native grant authority", () => {
	const wallet = new PublicKey(new Uint8Array(32).fill(11)).toBase58();
	const pdaAddress = "9KDYGTS7dW2WTqcZWFXpuyfeFaF9JTFYp1Ue16fyjQtx";
	const authorityAddresses = [wallet, pdaAddress];

	it("accepts an authority derived by an external program", async () => {
		const [pda] = await PublicKey.findProgramAddress(
			[new TextEncoder().encode("authority")],
			new PublicKey(wallet),
		);
		expect(pda.toBase58()).toBe(pdaAddress);
		expect(grantAuthorityAddress(pda.toBase58())).toBe(pdaAddress);
	});

	it.each(authorityAddresses)(
		"round trips the exact authority %s without a credential in the URL",
		(address) => {
			const options = {
				...DEFAULT_GRANT_OPTIONS,
				permission: "sol-budget" as const,
				authority: { kind: "solana" as const, address },
			};
			const params = new URLSearchParams(grantOptionsParams(options));
			expect(params.get("authority")).toBe("solana");
			expect(params.get("authorityAddress")).toBe(address);
			expect(readGrantOptions(params)).toEqual(options);
			expect(grantAuthorityAddress(address)).toBe(address);
			const browser = new URLSearchParams(
				grantOptionsParams({ ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" }),
			);
			expect(browser.has("authority")).toBe(false);
			expect(browser.has("authorityAddress")).toBe(false);
		},
	);

	it.each(["", "bad", "1111", "11111111111111111111111111111111", ` ${wallet}`, `${wallet} `])(
		"withholds native policy and code for invalid authority %s",
		(address) => {
			expect(grantAuthorityAddress(address)).toBeNull();
			const options = {
				...DEFAULT_GRANT_OPTIONS,
				permission: "sol-budget" as const,
				authority: { kind: "solana" as const, address },
			};
			const example = createGrantExample(options, now);
			expect(example.policy).toBeUndefined();
			expect(example.grantDetails).toEqual([]);
			expect(example.sdk).toBe("");
			expect(example.warning).toContain("authority address");
			expect(
				readGrantOptions(new URLSearchParams(grantOptionsParams(options))).authority?.address,
			).toBe(address);
		},
	);

	it.each(authorityAddresses)(
		"reviews and enrolls exact authority %s with no browser signing callback",
		async (address) => {
			const options = {
				...DEFAULT_GRANT_OPTIONS,
				permission: "sol-budget" as const,
				authority: { kind: "solana" as const, address },
			};
			const example = createGrantExample(options, now);
			expect(example.grantDetails).toContainEqual({
				field: VegakeyGrantField.Authority,
				value: address,
			});
			expect(example.grantDetails.some(({ field }) => field === VegakeyGrantField.Signing)).toBe(
				false,
			);
			expect(example.warning).toContain("without your account passkey");
			expect(example.warning).toContain(
				"requires a wallet program deployment with native authority support",
			);
			expect(example.react).not.toContain("credential: Credential");
			expect(example.sdk).not.toContain("PasskeyWalletAlgorithm");
			const createGrant = vi.fn(async () => ({ status: "active" }));
			const execute = vi.fn(async () => "native-signature");
			const nativeClient = { createGrant, execute };
			const signer = { publicKey: { toBase58: () => "retained-record" } };
			const controller = new AbortController();
			await loadExample(example.sdk).createGrant(nativeClient, signer, controller.signal);
			expect(createGrant).toHaveBeenCalledExactlyOnceWith({
				kind: "native",
				signer,
				authorityAddress: address,
				policy: example.policy,
				signal: controller.signal,
			});
			const authoritySigner = { address, signTransaction: vi.fn() };
			const instructions = [{ opaque: "approved-call" }];
			await expect(
				loadExample(example.solana).executeGrant(
					nativeClient,
					"retained-record",
					authoritySigner,
					instructions,
					"supplied-vault",
				),
			).resolves.toBe("native-signature");
			expect(execute).toHaveBeenCalledExactlyOnceWith({
				authorization: {
					kind: "grant",
					proof: { kind: "native", signerAddress: "retained-record", authoritySigner },
				},
				instructions,
				authority: "supplied-vault",
			});
		},
	);

	it("keeps the authority row exact on program access and unlimited incinerator reviews", () => {
		for (const permission of ["jupiter-swaps", "sol-incinerator-unlimited"] as const) {
			const example = createGrantExample(
				{ ...DEFAULT_GRANT_OPTIONS, permission, authority: { kind: "solana", address: wallet } },
				now,
			);
			expect(
				example.grantDetails.filter(({ field }) => field === VegakeyGrantField.Authority),
			).toEqual([{ field: VegakeyGrantField.Authority, value: wallet }]);
			if (permission === "jupiter-swaps")
				expect(example.warning).toContain("No spending or output cap");
		}
	});
});

describe("recipient configuration and longer durations", () => {
	it("starts the recipient preset empty at 365 days and allows explicit duration changes", () => {
		const selected = selectGrantPermission(DEFAULT_GRANT_OPTIONS, "sol-recipient-budget");
		expect(selected).toMatchObject({
			permission: "sol-recipient-budget",
			duration: "365d",
			recipient: "",
		});
		expect(readGrantOptions(new URLSearchParams({ permission: "sol-recipient-budget" }))).toEqual(
			selected,
		);
		for (const duration of ["15m", "1h", "24h", "7d", "30d", "365d"] as const) {
			expect(
				readGrantOptions(
					new URLSearchParams({
						permission: "sol-recipient-budget",
						duration,
						recipient: recipientAddress,
					}),
				),
			).toEqual({ ...selected, duration, recipient: recipientAddress });
		}
		expect(grantRecipient("bad")).toBeNull();
		expect(grantRecipient("")).toBeNull();
		expect(grantRecipient(recipientAddress)).toBe(recipientAddress);
	});
	it("reproduces the original recipient when recovery options contain a different address", async () => {
		const options = {
			...DEFAULT_GRANT_OPTIONS,
			permission: "sol-recipient-budget" as const,
			duration: "365d" as const,
			recipient: recipientAddress,
		};
		const retained = createGrantExample(options, now).policy!;
		const bytes = portable.encodePasskeyWalletPermissionPolicy(retained);
		const example = createGrantExample(
			{ ...options, recipient: new PublicKey(new Uint8Array(32).fill(8)).toBase58() },
			now,
			retained,
		);
		expect(example.grantDetails).toContainEqual({
			field: VegakeyGrantField.Recipient,
			value: recipientAddress,
		});
		let submitted: PasskeyWalletPermissionPolicy | undefined;
		await loadExample(example.sdk).createGrant(
			{
				createGrant: async ({ policy }: { policy: PasskeyWalletPermissionPolicy }) => {
					submitted = policy;
				},
			},
			{ publicKey: { toBase58: () => "signer" } },
			{ publicKey: Uint8Array.of(1), requestAssertion: vi.fn() },
		);
		expect(portable.encodePasskeyWalletPermissionPolicy(submitted!)).toEqual(bytes);
	});
});

describe("unlimited incinerator grants", () => {
	const options = selectGrantPermission(DEFAULT_GRANT_OPTIONS, "sol-incinerator-unlimited");

	it("defaults selection and a bare URL to ten days with no transaction count limit", () => {
		expect(options).toEqual({
			...DEFAULT_GRANT_OPTIONS,
			permission: "sol-incinerator-unlimited",
			duration: "10d",
			transactionLimit: "unlimited",
		});
		for (const invalid of [undefined, "bad"]) {
			expect(
				readGrantOptions(
					new URLSearchParams({
						permission: "sol-incinerator-unlimited",
						...(invalid ? { duration: invalid, transactionLimit: invalid } : {}),
					}),
				),
			).toEqual(options);
		}
	});

	it("respects explicit valid URL bounds and ignores a recipient override", () => {
		for (const duration of ["15m", "1h", "24h", "7d", "10d", "30d", "365d"] as const) {
			for (const transactionLimit of ["1", "10", "unlimited"] as const) {
				const parsed = readGrantOptions(
					new URLSearchParams({
						permission: "sol-incinerator-unlimited",
						duration,
						transactionLimit,
						recipient: recipientAddress,
					}),
				);
				expect(parsed).toEqual({ ...options, duration, transactionLimit });
				const policy = createGrantExample({ ...parsed, recipient: recipientAddress }, now).policy!;
				expect(policy).toMatchObject({
					recipients: {
						kind: "owners",
						addresses: [new PublicKey(PLAYGROUND_SEND_RECIPIENT).toBytes()],
					},
				});
			}
		}
	});

	it("executes the emitted SDK into the same compiled policy and reviews unlimited authority", async () => {
		const { example, policy } = await capturePolicy(options);
		expect(policy).toMatchObject({
			version: 3,
			mode: "direct-transfers",
			nativeSol: { kind: "unlimited" },
			tokens: { kind: "none" },
			recipients: {
				kind: "owners",
				addresses: [new PublicKey(PLAYGROUND_SEND_RECIPIENT).toBytes()],
			},
			maxTransactions: 0n,
		});
		expect(policy.validUntil - policy.validFrom).toBe(864_000n);
		const [actual, expected] = await Promise.all([
			portable.compilePasskeyWalletPermissionPolicy(policy),
			portable.compilePasskeyWalletPermissionPolicy(example.policy!),
		]);
		expect(actual.bytes).toEqual(expected.bytes);
		expect(example.sdk).toMatch(
			/import \{[^}]*\bunlimited\b[^}]*\} from "@vegakey\/sdk\/passkey-wallet"/,
		);
		expect(example.sdk).toContain("nativeSol: unlimited()");
		expect(example.grantDetails).toContainEqual({
			field: VegakeyGrantField.Authority,
			value: "Unlimited SOL",
		});
		expect(example.grantDetails).toContainEqual({
			field: VegakeyGrantField.Recipient,
			value: PLAYGROUND_SEND_RECIPIENT,
		});
		expect(
			example.grantDetails.some(({ field }) => field === VegakeyGrantField.SpendingLimit),
		).toBe(false);
	});

	it("preserves a retained policy and its runnable bytes when recovery options change", async () => {
		const retained = createGrantExample(options, now).policy!;
		const bytes = portable.encodePasskeyWalletPermissionPolicy(retained);
		const example = createGrantExample(
			{ ...options, duration: "1h", transactionLimit: "1", recipient: recipientAddress },
			now + 60_000,
			retained,
		);
		expect(example.policy).toBe(retained);
		expect(example.expiresAt).toBe(Number(retained.validUntil) * 1000);
		const wallet = {
			createGrant: vi.fn(async (_input: { policy: PasskeyWalletPermissionPolicy }) => undefined),
		};
		await loadExample(example.sdk).createGrant(
			wallet,
			{ publicKey: { toBase58: () => "retained-record" } },
			{ publicKey: Uint8Array.of(42), requestAssertion: vi.fn() },
		);
		const submitted = wallet.createGrant.mock.calls[0]![0] as {
			policy: PasskeyWalletPermissionPolicy;
		};
		expect(portable.encodePasskeyWalletPermissionPolicy(submitted.policy)).toEqual(bytes);
		expect(portable.encodePasskeyWalletPermissionPolicy(retained)).toEqual(bytes);
	});

	it.each(["recipient", "unrestricted", "native cap", "token access"] as const)(
		"rejects retained %s mismatches",
		(change) => {
			const policy = createGrantExample(options, now).policy!;
			if (policy.mode !== "direct-transfers") throw new Error("Expected transfer policy");
			const retained = {
				...policy,
				...(change === "recipient"
					? {
							recipients: {
								kind: "owners" as const,
								addresses: [new PublicKey(recipientAddress).toBytes()],
							},
						}
					: {}),
				...(change === "unrestricted" ? { recipients: { kind: "any" as const } } : {}),
				...(change === "native cap" ? { nativeSol: { kind: "capped" as const, total: 1n } } : {}),
				...(change === "token access"
					? {
							tokens: {
								kind: "all-supported" as const,
								programs: ["spl-token" as const],
								token2022Profile: 0 as const,
							},
						}
					: {}),
			};
			const bytes = portable.encodePasskeyWalletPermissionPolicy(retained);
			expect(() => createGrantExample(options, now, retained)).toThrow(
				"unlimited SOL to the incinerator",
			);
			expect(portable.encodePasskeyWalletPermissionPolicy(retained)).toEqual(bytes);
		},
	);
});

describe("canonical grant examples", () => {
	it.each(["mainnet", "devnet", "localnet"] as const)(
		"pins the USDC review and policy to the %s catalog mint",
		async (network) => {
			const example = createGrantExample(
				{ ...DEFAULT_GRANT_OPTIONS, permission: "token-budget" },
				now,
				undefined,
				network,
			);
			expect(
				example.grantDetails.find(({ field }) => field === VegakeyGrantField.TokenMint)?.value,
			).toEqual(new PublicKey(USDC_BUDGET.mints[network]));
			expect(example.policy).toMatchObject({
				tokens: {
					kind: "exact",
					rules: [
						{
							program: "spl-token",
							mint: new PublicKey(USDC_BUDGET.mints[network]).toBytes(),
							totalRawAmount: 100_000_000n,
						},
					],
				},
			});
			await portable.compilePasskeyWalletPermissionPolicy(example.policy!);
			expect(example.sdk).toContain(USDC_BUDGET.mints[network]);
			expect(
				example.grantDetails.find(({ field }) => field === VegakeyGrantField.TokenAmounts)?.value,
			).toEqual({
				amount: 100_000_000n,
				mint: new PublicKey(USDC_BUDGET.mints[network]),
				decimals: 6,
				symbol: "USDC",
			});
			expect(example.grantDetails.map(({ value }) => String(value)).join(" ")).not.toMatch(
				/sample|in total|decimals/i,
			);
		},
	);

	it("does not invent a USDC mint or signable policy for Testnet", () => {
		const example = createGrantExample(
			{ ...DEFAULT_GRANT_OPTIONS, permission: "token-budget" },
			now,
			undefined,
			"testnet",
		);
		expect(example.policy).toBeUndefined();
		expect(example.sdk).toBe("");
		expect(example.warning).toContain("unavailable on Solana Testnet");
	});

	it("uses only the supplied time and returns independent permission rows", () => {
		const options = Object.freeze({ ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" as const });
		const clock = vi.spyOn(Date, "now").mockImplementation(() => {
			throw new Error("Ambient clock read");
		});
		try {
			const first = createGrantExample(options, now);
			const second = createGrantExample(options, now);
			expect(first).toEqual(second);
			first.grantDetails[0] = { field: VegakeyGrantField.SpendingLimit, value: 2n };
			expect(second.grantDetails[0]!.value).toBe(1_000_000_000n);
		} finally {
			clock.mockRestore();
		}
	});

	it("keeps identity separate from on-chain grants", () => {
		const example = createGrantExample(DEFAULT_GRANT_OPTIONS, now);
		expect(example.requestedPermissions).toEqual([
			VegakeyAccountPermission.UserId,
			VegakeyAccountPermission.Email,
			VegakeyAccountPermission.WalletAddress,
		]);
		expect(example.grantDetails).toEqual([]);
		expect(example).toMatchObject({ sdk: "", react: "", solana: "", title: "Identity only" });
		expect(example.warning).toBeUndefined();
	});

	it.each([NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER, 8_640_000_000_000_000])(
		"rejects invalid epoch time %s",
		(time) => {
			expect(() => createGrantExample(DEFAULT_GRANT_OPTIONS, time)).toThrow(TypeError);
		},
	);

	it("compiles every spending mode with matching time and count bounds", async () => {
		for (const { value: permission } of spendingModes) {
			for (const [duration, seconds] of [
				["15m", 900],
				["1h", 3600],
				["24h", 86400],
			] as const) {
				for (const transactionLimit of ["1", "10", "unlimited"] as const) {
					const { example, policy } = await capturePolicy({
						...DEFAULT_GRANT_OPTIONS,
						permission,
						duration,
						transactionLimit,
					});
					const compiled = await portable.compilePasskeyWalletPermissionPolicy(policy);
					const count = transactionLimit === "unlimited" ? 0n : BigInt(transactionLimit);
					expect(
						example.grantDetails.find(({ field }) => field === VegakeyGrantField.Recipient),
					).toEqual(
						permission === "sol-recipient-budget"
							? { field: VegakeyGrantField.Recipient, value: recipientAddress }
							: permission === "sol-incinerator-unlimited"
								? { field: VegakeyGrantField.Recipient, value: PLAYGROUND_SEND_RECIPIENT }
								: undefined,
					);
					expect(compiled.review.policy).toEqual(policy);
					expect(compiled.hash).toHaveLength(32);
					expect(policy.validFrom).toBe(1_800_000_000n);
					expect(policy.validUntil).toBe(1_800_000_000n + BigInt(seconds));
					expect(example.expiresAt).toBe(Number(policy.validUntil) * 1000);
					expect(policy.maxTransactions).toBe(count);
					expect(policy.version).toBe(3);
					expect(policy).not.toHaveProperty("maxInstructions");
					expect(
						example.grantDetails.find(({ field }) => field === VegakeyGrantField.Instructions),
					).toBeUndefined();
					// The wire's exclusive upper bound must be the displayed expiry, in seconds.
					expect(
						new DataView(compiled.bytes.buffer, compiled.bytes.byteOffset).getBigUint64(10, true),
					).toBe(policy.validUntil);
					expect(
						example.grantDetails.find(({ field }) => field === VegakeyGrantField.Expires),
					).toEqual({
						field: VegakeyGrantField.Expires,
						value: policy.validUntil * 1_000_000_000n,
					});
					expect(
						example.grantDetails.find(({ field }) => field === VegakeyGrantField.Transactions)
							?.value,
					).toBe(count);
				}
			}
		}
	});

	it("caps cumulative SOL at one SOL and denies tokens", async () => {
		const { policy } = await capturePolicy({ ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" });
		expect(policy).toMatchObject({
			mode: "direct-transfers",
			nativeSol: { kind: "capped", total: 1_000_000_000n },
			tokens: { kind: "none" },
			recipients: { kind: "any" },
		});
	});

	it("caps canonical USDC at 100 units and denies native SOL", async () => {
		const { policy, example } = await capturePolicy({
			...DEFAULT_GRANT_OPTIONS,
			permission: "token-budget",
		});
		expect(policy).toMatchObject({
			mode: "direct-transfers",
			nativeSol: { kind: "deny" },
			tokens: {
				kind: "exact",
				token2022Profile: 0,
				rules: [
					{
						program: "spl-token",
						mint: new PublicKey(usdcMintAddress).toBytes(),
						totalRawAmount: 100_000_000n,
					},
				],
			},
		});
		expect(
			example.grantDetails.find(({ field }) => field === VegakeyGrantField.TokenMint),
		).toMatchObject({
			field: VegakeyGrantField.TokenMint,
			value: new PublicKey(usdcMintAddress),
		});
		expect(example.sdk).toContain("totalRawAmount: tokenUnits(100, 6)");
	});

	it.each(["token-budget", "sol-usdc-budget", "wrapped-sol-budget"] as const)(
		"uses PublicKey mint inputs in runnable %s examples and preserves canonical mint bytes",
		async (permission) => {
			const example = createGrantExample({ ...DEFAULT_GRANT_OPTIONS, permission }, now);
			const exactMints = vi.fn((...args: Parameters<typeof portable.exactMints>) => {
				for (const rule of args[0]) expect(rule.mint).toBeInstanceOf(PublicKey);
				return portable.exactMints(...args);
			});
			const exports = loadExample(example.sdk, { exactMints });
			const wallet = { createGrant: vi.fn(async () => ({ status: "active" })) };
			await exports.createGrant(
				wallet,
				{ publicKey: { toBase58: () => "signer" } },
				{ publicKey: Uint8Array.of(1), requestAssertion: vi.fn() },
			);
			expect(exactMints).toHaveBeenCalledOnce();
			expect(wallet.createGrant).toHaveBeenCalledWith(
				expect.objectContaining({ policy: example.policy }),
			);
			for (const code of [example.sdk, example.react, example.solana]) {
				expect(code).toContain('import { PublicKey } from "@solana/web3.js";');
				expect(code.match(/import \{ PublicKey \}/g)).toHaveLength(1);
				expect(code).toContain('mint: new PublicKey("');
				expect(code).not.toContain("mint: Uint8Array.from");
			}
		},
	);

	it("ignores legacy mint options in review, compiled policy and runnable code", async () => {
		const options = {
			...DEFAULT_GRANT_OPTIONS,
			permission: "token-budget" as const,
			tokenMint: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
			tokenProgram: "token-2022" as const,
		};
		const { policy, example } = await capturePolicy(options);
		expect(policy).toEqual(example.policy);
		expect(policy).toMatchObject({
			tokens: {
				kind: "exact",
				token2022Profile: 0,
				rules: [
					{
						program: "spl-token",
						mint: new PublicKey(usdcMintAddress).toBytes(),
						totalRawAmount: 100_000_000n,
					},
				],
			},
		});
		expect(
			example.grantDetails.find(({ field }) => field === VegakeyGrantField.TokenMint)?.value,
		).toEqual(new PublicKey(usdcMintAddress));
		expect(
			example.grantDetails.find(({ field }) => field === VegakeyGrantField.TokenAmounts)?.value,
		).toEqual({
			amount: 100_000_000n,
			mint: new PublicKey(usdcMintAddress),
			decimals: 6,
			symbol: "USDC",
		});
		expect(example.sdk).toContain(usdcMintAddress);
		expect(example.sdk).not.toContain(options.tokenMint);
		const compiled = await portable.compilePasskeyWalletPermissionPolicy(policy);
		const displayed = await portable.compilePasskeyWalletPermissionPolicy(example.policy!);
		expect(compiled.bytes).toEqual(displayed.bytes);
	});

	it("pairs each retained mint with exact precision and preserves mixed policy bytes", async () => {
		const retained = portable.permissions.transfers({
			validFrom: 1_800_000_000n,
			validUntil: 1_800_000_321n,
			tokens: portable.exactMints([
				{
					program: "spl-token",
					mint: new PublicKey(usdcMintAddress),
					totalRawAmount: 100_000_001n,
				},
				{
					program: "spl-token",
					mint: new PublicKey(WRAPPED_SOL_BUDGET.mint),
					totalRawAmount: 1_000_000_001n,
				},
			]),
		});
		const bytes = portable.encodePasskeyWalletPermissionPolicy(retained);
		const example = createGrantExample(
			{ ...DEFAULT_GRANT_OPTIONS, permission: "token-budget" },
			now,
			retained,
		);
		expect(
			resolveAccountPermissions(undefined, example.grantDetails)
				.filter(({ title }) => title === "Token amounts")
				.map(({ description }) => description),
		).toEqual(expect.arrayContaining(["100.000001 USDC", "1.000000001 wrapped SOL"]));
		expect(portable.encodePasskeyWalletPermissionPolicy(example.policy!)).toEqual(bytes);
		const wallet = { createGrant: vi.fn(async () => "retained") };
		await loadExample(example.sdk).createGrant(
			wallet,
			{ publicKey: { toBase58: () => "signer" } },
			{ publicKey: Uint8Array.of(1), requestAssertion: vi.fn() },
		);
		expect(wallet.createGrant).toHaveBeenCalledWith(expect.objectContaining({ policy: retained }));
		expect(example.react).toContain("amount: rawAmount(100000001)");
		expect(example.react).toContain('decimals: 6, symbol: "USDC"');
		expect(example.react).toContain("amount: rawAmount(1000000001)");
		expect(example.react).toContain('decimals: 9, symbol: "wrapped SOL"');
	});

	it("blocks unknown retained metadata and never borrows precision across token programs", () => {
		const mint = new PublicKey(new Uint8Array(32).fill(8));
		const options = { ...DEFAULT_GRANT_OPTIONS, permission: "token-budget" as const };
		for (const address of [mint, new PublicKey(usdcMintAddress)]) {
			const retained = portable.permissions.transfers({
				validFrom: 1_800_000_000n,
				validUntil: 1_800_000_321n,
				tokens: portable.exactMints(
					[{ program: "token-2022", mint: address, totalRawAmount: 1_234n }],
					{ token2022Profile: 1 },
				),
			});
			expect(() => createGrantExample(options, now, retained)).toThrow(
				/Verified token metadata is required/,
			);
			expect(() =>
				createGrantExample(options, now, retained, "mainnet", [
					{ mint: address, program: "spl-token", network: "mainnet", decimals: 6, symbol: "Wrong" },
				]),
			).toThrow(/Verified token metadata is required/);
			const example = createGrantExample(options, now, retained, "mainnet", [
				{ mint: address, program: "token-2022", network: "mainnet", decimals: 3 },
			]);
			expect(
				resolveAccountPermissions(undefined, example.grantDetails).find(
					({ title }) => title === "Token amounts",
				)?.description,
			).toBe("1.234 tokens");
		}
	});

	it("does not reuse catalog precision on another network", () => {
		const options = { ...DEFAULT_GRANT_OPTIONS, permission: "token-budget" as const };
		const policy = createGrantExample(options, now, undefined, "mainnet").policy!;
		expect(() => createGrantExample(options, now, policy, "devnet")).toThrow(
			/Verified token metadata is required/,
		);
		expect(() =>
			createGrantExample(options, now, policy, "devnet", [
				{
					mint: new PublicKey(usdcMintAddress),
					program: "spl-token",
					network: "mainnet",
					decimals: 6,
					symbol: "USDC",
				},
			]),
		).toThrow(/Verified token metadata is required/);
	});

	it.each([7654321n, 18_446_744_073_709_551_615n])(
		"uses exact retained token policy with budget %s for recovery without changing new grant defaults",
		async (totalRawAmount) => {
			const mint = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
			let retained: PasskeyWalletPermissionPolicy = portable.permissions.transfers({
				validFrom: 1_800_000_000n,
				validUntil: 1_800_000_321n,
				maxTransactions: 3n,
				tokens: portable.exactMints(
					[
						{
							program: "token-2022",
							mint: new PublicKey(mint).toBytes(),
							totalRawAmount: totalRawAmount === 0n ? 1n : totalRawAmount,
						},
					],
					{ token2022Profile: 1 },
				),
			});
			if (totalRawAmount === 0n) {
				if (retained.mode !== "direct-transfers" || retained.tokens.kind !== "exact")
					throw new Error("Expected exact token policy");
				retained = {
					...retained,
					tokens: {
						...retained.tokens,
						rules: retained.tokens.rules.map((rule) => ({ ...rule, totalRawAmount: 0n })),
					},
				};
			}
			const options = { ...DEFAULT_GRANT_OPTIONS, permission: "token-budget" as const };
			const example = createGrantExample(options, now, retained, "mainnet", [
				{
					mint: new PublicKey(mint),
					program: "token-2022",
					network: "mainnet",
					decimals: 7,
					symbol: "TEST",
				},
			]);
			expect(example.policy).toBe(retained);
			expect(example.expiresAt).toBe(1_800_000_321_000);
			expect(example.grantDetails).toContainEqual({
				field: VegakeyGrantField.Expires,
				value: 1_800_000_321_000_000_000n,
			});
			expect(example.grantDetails).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						field: VegakeyGrantField.TokenMint,
						value: new PublicKey(mint),
					}),
					expect.objectContaining({
						field: VegakeyGrantField.TokenProgram,
						value: VegakeyTokenProgram.Token2022,
					}),
					expect.objectContaining({
						field: VegakeyGrantField.TokenAmounts,
						value: {
							amount: totalRawAmount,
							mint: new PublicKey(mint),
							decimals: 7,
							symbol: "TEST",
						},
					}),
					expect.objectContaining({ field: VegakeyGrantField.Transactions, value: 3n }),
				]),
			);
			expect(example.react).toContain(`new PublicKey(${JSON.stringify(mint)})`);
			expect(example.sdk).not.toContain(usdcMintAddress);
			expect(example.sdk).not.toContain("undefinedn");
			expect(example.react).toContain("VegakeyTokenProgram.Token2022");
			expect(example.react).toContain(
				`field: VegakeyGrantField.TokenAmounts, value: { amount: rawAmount(${totalRawAmount <= BigInt(Number.MAX_SAFE_INTEGER) ? totalRawAmount.toString() : JSON.stringify(totalRawAmount.toString())}), mint: new PublicKey(${JSON.stringify(mint)}), decimals: 7, symbol: "TEST" }`,
			);
			expect(
				example.grantDetails.some(({ field }) => field === VegakeyGrantField.SpendingLimit),
			).toBe(false);
			const wallet = { createGrant: vi.fn(async () => "retained-grant") };
			const enrollment = loadExample(example.sdk).createGrant(
				wallet,
				{ publicKey: { toBase58: () => "signer" } },
				{ publicKey: Uint8Array.of(1), requestAssertion: vi.fn() },
			);
			if (totalRawAmount === 0n) {
				await expect(enrollment).rejects.toThrow("Capped amounts must be positive");
				expect(wallet.createGrant).not.toHaveBeenCalled();
				return;
			}
			await enrollment;
			expect(wallet.createGrant).toHaveBeenCalledWith(
				expect.objectContaining({ policy: retained }),
			);
			expect(
				createGrantExample(options, now).grantDetails.find(
					({ field }) => field === VegakeyGrantField.TokenMint,
				)?.value,
			).toEqual(new PublicKey(usdcMintAddress));
		},
	);

	it.each([1n, 1_234_567_890n, 18_446_744_073_709_551_615n])(
		"preserves retained SOL budget %s in review and runnable code",
		async (total) => {
			let retained: PasskeyWalletPermissionPolicy = portable.permissions.transfers({
				validFrom: 1_800_000_000n,
				validUntil: 1_800_000_321n,
				maxTransactions: 3n,
				nativeSol: { total: total === 0n ? 1n : total },
			});
			if (total === 0n) {
				if (retained.mode !== "direct-transfers") throw new Error("Expected SOL policy");
				retained = { ...retained, nativeSol: { kind: "capped", total } };
			}
			const example = createGrantExample(
				{ ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" },
				now,
				retained,
			);
			expect(example.grantDetails).toContainEqual({
				field: VegakeyGrantField.SpendingLimit,
				value: total,
			});
			expect(example.react).toContain(`field: VegakeyGrantField.SpendingLimit, value: sol(`);
			const wallet = { createGrant: vi.fn(async () => "retained-grant") };
			const enrollment = loadExample(example.sdk).createGrant(
				wallet,
				{ publicKey: { toBase58: () => "signer" } },
				{ publicKey: Uint8Array.of(1), requestAssertion: vi.fn() },
			);
			if (total === 0n) {
				await expect(enrollment).rejects.toThrow("Capped amounts must be positive");
				expect(wallet.createGrant).not.toHaveBeenCalled();
				return;
			}
			await enrollment;
			expect(wallet.createGrant).toHaveBeenCalledWith(
				expect.objectContaining({ policy: retained }),
			);
		},
	);

	it.each([1, 2] as const)("rejects unsupported policy version %s", (version) => {
		const current = portable.permissions.transfers({
			validFrom: 1_800_000_000,
			validUntil: 1_800_000_321,
			maxTransactions: 3,
			nativeSol: { total: portable.sol(1) },
		});
		expect(() =>
			createGrantExample({ ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" }, now, {
				...current,
				version,
			} as unknown as PasskeyWalletPermissionPolicy),
		).toThrow("current permission policy format");
	});

	it.each(["transaction-count", "program-scope", "full-control"])(
		"rejects unsupported uncapped %s options and defaults their URL to identity",
		(permission) => {
			expect(permissionOptions.map(({ value }) => value)).not.toContain(permission);
			expect(readGrantOptions(new URLSearchParams({ permission })).permission).toBe("identity");
			expect(() =>
				createGrantExample({ ...DEFAULT_GRANT_OPTIONS, permission } as PlaygroundGrantOptions, now),
			).toThrow("supported grant options");
		},
	);

	it("rejects retained uncapped mint rules without replacing their authority", async () => {
		const retained = portable.permissions.transfers({
			validFrom: 1_800_000_000n,
			validUntil: 1_800_000_321n,
			tokens: portable.exactMints([
				{
					program: "spl-token",
					mint: new PublicKey(usdcMintAddress).toBytes(),
					totalRawAmount: 1n,
				},
				{ program: "spl-token", mint: new PublicKey(USDC_BUDGET.mints.devnet).toBytes() },
			]),
		});
		const original = portable.encodePasskeyWalletPermissionPolicy(retained);
		expect(() =>
			createGrantExample({ ...DEFAULT_GRANT_OPTIONS, permission: "token-budget" }, now, retained),
		).toThrow("Every token mint must have an explicit enforced amount cap");
		expect(portable.encodePasskeyWalletPermissionPolicy(retained)).toEqual(original);
		// Protocol support stays available even though the playground cannot offer this review.
		await expect(portable.compilePasskeyWalletPermissionPolicy(retained)).resolves.toBeDefined();
	});

	it.each(["sol-budget", "token-budget"] as const)(
		"rejects retained mixed financial authority from a %s review",
		(permission) => {
			const retained = portable.permissions.transfers({
				validFrom: 1_800_000_000n,
				validUntil: 1_800_000_321n,
				nativeSol: { total: 1n },
				tokens: portable.exactMints([
					{
						program: "spl-token",
						mint: new PublicKey(usdcMintAddress).toBytes(),
						totalRawAmount: 1n,
					},
				]),
			});
			expect(() =>
				createGrantExample({ ...DEFAULT_GRANT_OPTIONS, permission }, now, retained),
			).toThrow(/no (token|native SOL) authority/);
		},
	);
});

describe("runnable grant examples", () => {
	it("emits comment-free displayed and copied code for every mode and algorithm", () => {
		const printer = ts.createPrinter();
		const withoutComments = ts.createPrinter({ removeComments: true });
		for (const { value: permission } of permissionOptions) {
			for (const { value: signing } of signingOptions) {
				const example = createGrantExample(
					configuredOptions({ ...DEFAULT_GRANT_OPTIONS, permission, signing }),
					now,
				);
				for (const code of [example.sdk, example.react, example.solana]) {
					const source = ts.createSourceFile(
						"example.tsx",
						code,
						ts.ScriptTarget.Latest,
						true,
						ts.ScriptKind.TSX,
					);
					expect(printer.printFile(source)).toBe(withoutComments.printFile(source));
					if (code !== example.react) expect(code).not.toMatch(/\b\d[\d_]*n\b/);
					expect(code).not.toContain("maxInstructions");
					expect(code).not.toContain("grantRequirements");
					expect(code).not.toContain("executionRequirements");
					if (permission !== "identity") expect(code).toContain("PasskeyWalletAlgorithm.");
				}
			}
		}
	});

	it.each(signingOptions)(
		"uses supplied $label signing callbacks for enrollment and scoped execution",
		async ({ value: signing }) => {
			const exampleOptions: PlaygroundGrantOptions = {
				...DEFAULT_GRANT_OPTIONS,
				permission: "sol-budget",
				signing,
			};
			if (signing === PasskeyWalletAlgorithm.Es256) delete exampleOptions.keySource;
			const example = createGrantExample(exampleOptions, now);
			expect(
				example.grantDetails.find(({ field }) => field === VegakeyGrantField.Signing)?.value,
			).toBe(signing);
			const compile = vi.fn(portable.compilePasskeyWalletPermissionPolicy);
			const wallet = {
				createGrant: vi.fn(async () => "grant"),
				execute: vi.fn(async () => "signature"),
			};
			const signer = { publicKey: { toBase58: () => "retained-record" } };
			const credential = {
				publicKey: Uint8Array.of(9),
				requestAssertion: vi.fn(),
				signAssertion: vi.fn(),
			};
			const instructions = [{ opaque: "supplied-instruction" }];
			const exports = loadExample(example.solana, {
				compilePasskeyWalletPermissionPolicy: compile,
			});
			await expect(
				exports.executeGrant(wallet, signer, credential, instructions, "supplied-vault"),
			).resolves.toBe("signature");
			expect(compile).toHaveBeenCalledOnce();
			const configuration = {
				algorithm: signing,
				publicKey: credential.publicKey,
				...(signing !== PasskeyWalletAlgorithm.Es256
					? { signAssertion: credential.signAssertion }
					: { requestAssertion: credential.requestAssertion }),
				signerAddress: "retained-record",
			};
			expect(wallet.createGrant).toHaveBeenCalledExactlyOnceWith({
				kind: "signature",
				signer,
				algorithm: signing,
				publicKey: credential.publicKey,
				credential: configuration,
				policy: compile.mock.calls[0]![0],
			});
			expect(wallet.execute).toHaveBeenCalledExactlyOnceWith({
				authorization: { kind: "grant", proof: { kind: "signature", signer: configuration } },
				instructions,
				authority: "supplied-vault",
			});
		},
	);

	it("stops enrollment on a failed compile and stops execution on failed enrollment", async () => {
		const example = createGrantExample({ ...DEFAULT_GRANT_OPTIONS, permission: "sol-budget" }, now);
		const wallet = { createGrant: vi.fn(), execute: vi.fn() };
		const args = [wallet, {}, {}, [], "vault"];
		const invalid = loadExample(example.solana, {
			compilePasskeyWalletPermissionPolicy: vi.fn(async () => {
				throw new Error("Invalid policy");
			}),
		});
		await expect(invalid.executeGrant(...args)).rejects.toThrow("Invalid policy");
		expect(wallet.createGrant).not.toHaveBeenCalled();
		wallet.createGrant.mockRejectedValueOnce(new Error("Root declined"));
		const valid = loadExample(example.solana);
		args[1] = { publicKey: { toBase58: () => "retained-record" } };
		await expect(valid.executeGrant(...args)).rejects.toThrow("Root declined");
		expect(wallet.execute).not.toHaveBeenCalled();
	});

	it("renders real grant approval with the exact policy rows", () => {
		for (const { value: permission } of spendingModes) {
			const example = createGrantExample(
				configuredOptions({ ...DEFAULT_GRANT_OPTIONS, permission }),
				now,
			);
			expect(example.react).toContain("import { VegakeyAccountSurface, VegakeyGrantField,");
			expect(example.react).toContain("grantDetails={[");
			expect(example.react).not.toMatch(/field: ["']/);
			expect(example.react).toContain(`signInExpiresAt={${example.expiresAt}}`);
			expect(example.react).toContain("onApproveSignIn={approve}");
			expect(example.react).toContain("createGrant");
			expect(example.react).not.toContain("demonstrator");
			expect(example.react).not.toContain("Preview only");
			expect(example.policy).toBeDefined();
		}
	});

	it("generated approval submits only after account confirmation and propagates cancellation", async () => {
		const modules: Record<string, unknown> = {
			"@vegakey/sdk/passkey-wallet": portable,
			"@solana/web3.js": { PublicKey },
			"@vegakey/design-system/styles.css": {},
			"@vegakey/widget/styles.css": {},
			"@vegakey/widget": {
				VegakeyAccountSurface: previewSurface,
				VegakeyGrantField,
				VegakeyTokenProgram,
			},
			"react/jsx-runtime": { jsx: previewElement, jsxs: previewElement },
		};
		for (const { permission, detail } of spendingModes.flatMap(({ value: permissionOption }) =>
			(["app", "page"] as const).map((detailOption) => ({
				permission: permissionOption,
				detail: detailOption,
			})),
		)) {
			const example = createGrantExample(
				configuredOptions({ ...DEFAULT_GRANT_OPTIONS, permission }),
				now,
				undefined,
				"mainnet",
				[],
				detail,
			);
			modules["./grant"] = loadExample(
				createGrantExample(configuredOptions({ ...DEFAULT_GRANT_OPTIONS, permission }), now).sdk,
			);
			const { outputText } = ts.transpileModule(example.react, {
				fileName: "example.tsx",
				compilerOptions: {
					module: ts.ModuleKind.CommonJS,
					target: ts.ScriptTarget.ES2022,
					jsx: ts.JsxEmit.ReactJSX,
				},
			});
			const exports = new Function("require", "exports", `${outputText}\nreturn exports;`)(
				(name: string) => {
					if (!(name in modules)) throw new Error(`Unexpected grant import: ${name}`);
					return modules[name];
				},
				{},
			) as { GrantApproval(input: Record<string, unknown>): PreviewElement };
			const wallet = { createGrant: vi.fn(async () => ({ status: "active" })) };
			const user = { id: "reviewed-account" };
			const emailAuth = { getSession: vi.fn(async () => user) };
			const signer = { publicKey: { toBase58: () => "retained-record" } };
			const credential = { publicKey: Uint8Array.of(42), requestAssertion: vi.fn() };
			const rendered = exports.GrantApproval({ client: {}, wallet, signer, credential, emailAuth });
			const widget = (rendered.props.children as PreviewElement[]).find(
				({ type }) => type === previewSurface,
			)!;
			expect(widget.props.grantDetails).toEqual(example.grantDetails);
			expect(widget.props.onApproveDemoSignIn).toBeUndefined();
			const approve = widget.props.onApproveSignIn as (
				identity: unknown,
				signal: AbortSignal,
			) => Promise<void>;
			const controller = new AbortController();
			await expect(
				approve({ method: "account", user }, controller.signal),
			).resolves.toBeUndefined();
			expect(wallet.createGrant).toHaveBeenCalledOnce();
			expect(wallet.createGrant.mock.calls[0]).toEqual([
				expect.objectContaining({ policy: example.policy, signal: controller.signal }),
			]);
			emailAuth.getSession.mockResolvedValueOnce({ id: "different-account" });
			await expect(approve({ method: "account", user }, controller.signal)).rejects.toThrow(
				"Your account changed",
			);
			const cancelled = new AbortController();
			cancelled.abort(new Error("Grant cancelled"));
			await expect(approve({ method: "account", user }, cancelled.signal)).rejects.toThrow(
				"Grant cancelled",
			);
			expect(wallet.createGrant).toHaveBeenCalledOnce();
		}
	});

	it("typechecks emitted SDK, React and Solana examples against the real APIs", () => {
		const configFile = ts.readConfigFile(resolve("apps/playground/tsconfig.json"), ts.sys.readFile);
		const config = ts.parseJsonConfigFileContent(
			configFile.config,
			ts.sys,
			resolve("apps/playground"),
		);
		const files = new Map<string, string>();
		function addPageExamples(options: PlaygroundGrantOptions, key: string) {
			const directory = resolve(`apps/playground/src/.grant-page-${key}`);
			const full = createGrantExample(options, now);
			const page = createGrantExample(options, now, undefined, "mainnet", [], "page");
			files.set(`${directory}/grant.ts`, full.sdk);
			files.set(`${directory}/react.tsx`, page.react);
		}
		for (const { value: permission } of spendingModes) {
			for (const { value: signing } of signingOptions) {
				addPageExamples(
					configuredOptions({ ...DEFAULT_GRANT_OPTIONS, permission, signing }),
					`${permission}-${signing}`,
				);
				const example = createGrantExample(
					configuredOptions({ ...DEFAULT_GRANT_OPTIONS, permission, signing }),
					now,
				);
				for (const kind of ["sdk", "react", "solana"] as const) {
					files.set(
						resolve(`apps/playground/src/.grant-check-${permission}-${signing}-${kind}.tsx`),
						example[kind],
					);
				}
			}
		}
		for (const { value: permission } of spendingModes) {
			addPageExamples(
				configuredOptions({
					...DEFAULT_GRANT_OPTIONS,
					permission,
					authority: { kind: "solana", address: recipientAddress },
				}),
				`${permission}-native`,
			);
			const example = createGrantExample(
				configuredOptions({
					...DEFAULT_GRANT_OPTIONS,
					permission,
					authority: { kind: "solana", address: recipientAddress },
				}),
				now,
			);
			for (const kind of ["sdk", "react", "solana"] as const)
				files.set(
					resolve(`apps/playground/src/.grant-check-${permission}-native-${kind}.tsx`),
					example[kind],
				);
		}

		for (const signing of [
			PasskeyWalletAlgorithm.MlDsa44,
			PasskeyWalletAlgorithm.Falcon512,
			PasskeyWalletAlgorithm.Winternitz,
		]) {
			const options: PlaygroundGrantOptions = {
				...DEFAULT_GRANT_OPTIONS,
				signing,
				permission: "sol-budget",
				keySource: "burner",
			};
			const example = createGrantExample(options, now);
			for (const kind of ["sdk", "react", "solana"] as const)
				files.set(
					resolve(`apps/playground/src/.grant-check-burner-${signing}-${kind}.tsx`),
					example[kind],
				);
		}
		const legacyOptions = {
			...DEFAULT_GRANT_OPTIONS,
			signing: PasskeyWalletAlgorithm.MlDsa44,
			permission: "sol-budget" as const,
		};
		const legacyExample = createGrantExample(
			legacyOptions,
			now,
			createGrantExample(legacyOptions, now).policy!,
		);
		for (const kind of ["sdk", "react", "solana"] as const)
			files.set(
				resolve(`apps/playground/src/.grant-check-retained-mldsa-${kind}.tsx`),
				legacyExample[kind],
			);

		const compilerOptions = { ...config.options, noUnusedLocals: true };
		const host = ts.createCompilerHost(compilerOptions);
		const fileExists = host.fileExists.bind(host);
		const directoryExists = host.directoryExists?.bind(host);
		host.fileExists = (file) => files.has(file) || fileExists(file);
		host.directoryExists = (directory) =>
			[...files.keys()].some((file) => file.startsWith(`${directory}/`)) ||
			Boolean(directoryExists?.(directory));
		const getSourceFile = host.getSourceFile.bind(host);
		host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
			const code = files.get(file);
			return code === undefined
				? getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile)
				: ts.createSourceFile(file, code, languageVersion, true, ts.ScriptKind.TSX);
		};
		const program = ts.createProgram([...files.keys()], compilerOptions, host);
		const diagnostics = ts
			.getPreEmitDiagnostics(program)
			.filter(({ file }) => file && files.has(file.fileName));
		expect(
			ts.formatDiagnosticsWithColorAndContext(diagnostics, {
				getCurrentDirectory: ts.sys.getCurrentDirectory,
				getCanonicalFileName: (file) => file,
				getNewLine: () => "\n",
			}),
		).toBe("");
	}, 30_000);
});

describe("explicit burner custody examples", () => {
	it("round trips burner custody without key material and never infers it from a PQ URL", () => {
		const options: PlaygroundGrantOptions = {
			...DEFAULT_GRANT_OPTIONS,
			signing: PasskeyWalletAlgorithm.MlDsa44,
			keySource: "burner",
			permission: "sol-budget",
		};
		const params = grantOptionsParams(options);
		expect(params).toEqual({
			signing: "ml-dsa-44",
			keySource: "burner",
			permission: "sol-budget",
			duration: "7d",
			transactionLimit: "10",
		});
		expect(readGrantOptions(new URLSearchParams(params))).toEqual(options);
		expect(
			readGrantOptions(new URLSearchParams({ signing: "ml-dsa-44" })).keySource,
		).toBeUndefined();
		expect(
			readGrantOptions(new URLSearchParams({ keySource: "encrypted" })).keySource,
		).toBeUndefined();
	});

	it.each([
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Falcon512,
		PasskeyWalletAlgorithm.Winternitz,
	])("uses software signAssertion for a %s burner", async (signing) => {
		const options: PlaygroundGrantOptions = {
			...DEFAULT_GRANT_OPTIONS,
			signing,
			keySource: "burner",
			permission: "sol-budget",
		};
		const example = createGrantExample(options, now);
		expect(example.warning).toContain("Burner test key: stored unencrypted in this browser.");
		expect(example.sdk).toContain("signAssertion:");
		expect(example.sdk).not.toContain("requestAssertion:");
		const signAssertion = vi.fn();
		const wallet = { createGrant: vi.fn(async (_input: { credential: unknown }) => "grant") };
		await loadExample(example.sdk).createGrant(
			wallet,
			{ publicKey: { toBase58: () => "burner-record" } },
			{ publicKey: Uint8Array.of(8), signAssertion },
		);
		expect(wallet.createGrant.mock.calls[0]![0].credential).toEqual({
			signerAddress: "burner-record",
			algorithm: signing,
			publicKey: Uint8Array.of(8),
			signAssertion,
		});
	});
});

it.each(["requestAssertion", "signAssertion"] as const)(
	"retained ML-DSA examples preserve the supplied %s custody",
	async (callback) => {
		const options = {
			...DEFAULT_GRANT_OPTIONS,
			signing: PasskeyWalletAlgorithm.MlDsa44,
			permission: "sol-budget" as const,
		};
		delete options.keySource;
		const retained = createGrantExample(options, now).policy!;
		const example = createGrantExample(options, now, retained);
		const proof = vi.fn();
		const wallet = {
			createGrant: vi.fn(async (_input: { credential: Record<string, unknown> }) => "grant"),
		};
		await loadExample(example.sdk).createGrant(
			wallet,
			{ publicKey: { toBase58: () => "legacy-record" } },
			{ publicKey: Uint8Array.of(4), [callback]: proof },
		);
		const config = wallet.createGrant.mock.calls[0]![0].credential;
		expect(config[callback]).toBe(proof);
		expect(
			config[callback === "requestAssertion" ? "signAssertion" : "requestAssertion"],
		).toBeUndefined();
	},
);

it("keeps burner custody visible alongside retained program authority warnings", () => {
	const options = {
		...DEFAULT_GRANT_OPTIONS,
		keySource: "burner" as const,
		signing: PasskeyWalletAlgorithm.Falcon512,
		permission: "jupiter-swaps" as const,
	};
	const policy = createGrantExample(options, now).policy!;
	const retained = createGrantExample(options, now, policy);
	expect(retained.warning).toContain("No spending or output cap.");
	expect(retained.warning).toContain("stored unencrypted in this browser");
	const legacy: PlaygroundGrantOptions = { ...options };
	delete legacy.keySource;
	expect(createGrantExample(legacy, now, policy).warning).not.toContain("Burner test key");
});

it.each(Object.values(PasskeyWalletAlgorithm))(
	"uses software signAssertion for a passkey-protected %s key",
	async (signing) => {
		const options: PlaygroundGrantOptions = {
			...DEFAULT_GRANT_OPTIONS,
			signing,
			keySource: "prf",
			permission: "sol-budget",
		};
		expect(readGrantOptions(new URLSearchParams(grantOptionsParams(options)))).toEqual(options);
		const example = createGrantExample(options, now);
		expect(example.warning).toContain("Passkey-protected key");
		expect(example.sdk).toContain("signAssertion:");
		expect(example.sdk).not.toContain("requestAssertion:");
		const signAssertion = vi.fn();
		const wallet = { createGrant: vi.fn(async (_input: { credential: unknown }) => "grant") };
		await loadExample(example.sdk).createGrant(
			wallet,
			{ publicKey: { toBase58: () => "protected-record" } },
			{ publicKey: Uint8Array.of(8), signAssertion },
		);
		expect(wallet.createGrant.mock.calls[0]![0].credential).toEqual({
			signerAddress: "protected-record",
			algorithm: signing,
			publicKey: Uint8Array.of(8),
			signAssertion,
		});
	},
);
