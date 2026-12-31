import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import type { Connection } from "@solana/web3.js";
import { createAccountWalletService } from "@vegakey/widget";
import {
	compilePasskeyWalletPermissionPolicy,
	createWinternitzDelegateCredential,
	derivePasskeyWalletPermissionAddresses,
	getPasskeyWalletAlgorithmAdapter,
	permissions,
	type PasskeyWalletPermissionPolicy,
	type WinternitzDelegateStore,
} from "@vegakey/sdk/passkey-wallet";
import type {
	PasskeyWalletClient,
	PasskeyWalletClientOptions,
	PasskeyWalletPermissionSnapshot,
	PasskeyWalletNativePermissionSnapshot,
	PasskeyWalletTransactionIntent,
} from "@vegakey/sdk/passkey-wallet/client";
import {
	AccountGrantReviewRequiredError,
	accountGrantExecutionBindings,
	createAccountProgramGrantService,
	loadAccountProgramGrantReview,
	type AccountProgramGrantDependencies,
	type AccountProgramGrantInput,
} from "./account-program-grant";
import {
	accountDelegateConfiguration,
	accountGrantAssertion,
	base64,
	createAccountDelegate,
} from "./account-program-grant-credential";
import type {
	AccountGrantRecord,
	ProtectedWinternitzStore,
	SavedAccountDelegate,
} from "./account-program-grant-storage";
import {
	createDelegateUnlock,
	createDelegateProtection,
	encryptDelegateSecret,
	type EncryptedDelegateSecret,
} from "./account-delegate-protection";
import { encryptedWinternitzStore } from "./account-delegate-winternitz";
import type { PlaygroundGrantOptions } from "./grant-examples";
import { createGrantExample } from "./grant-examples";
import { createAccountSponsorshipProxy } from "./account-sponsorship";
import { createPlaygroundWalletFetch } from "./playground-wallet-fetch";
import {
	JUPITER_SWAPS,
	USDC_BUDGET,
	WRAPPED_SOL_BUDGET,
	usdcMint,
} from "./grant-permission-catalog";

// Preserve real Falcon cryptography while making its immutable keygen export observable.
vi.mock("@noble/post-quantum/falcon.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@noble/post-quantum/falcon.js")>();
	return {
		...actual,
		falcon512padded: { ...actual.falcon512padded, keygen: vi.fn(actual.falcon512padded.keygen) },
	};
});

const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
const origin = "https://playground.vegakey.localhost";
const rpId = "vegakey.localhost";
const protectorBinding = {
	version: 1 as const,
	credentialId: "DQ4P",
	rpId,
	origin,
	credentialTransports: ["internal" as const],
};
const policy = permissions.transfers({
	validFrom: 10n,
	validUntil: 3610n,
	maxTransactions: 10n,

	nativeSol: { total: 1_000_000_000n },
});
const options: PlaygroundGrantOptions = {
	signing: PasskeyWalletAlgorithm.Falcon512,
	keySource: "burner",
	permission: "sol-budget",
	duration: "1h",
	transactionLimit: "10",
};
const { keySource: _burnerSource, ...legacyOptions } = options;
const browserOptions = { ...legacyOptions, signing: PasskeyWalletAlgorithm.Es256 };
const signal = () => new AbortController().signal;
function gate() {
	let release!: () => void;
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}
function clockAccount(time: bigint) {
	const data = new Uint8Array(40);
	new DataView(data.buffer).setBigInt64(32, time, true);
	return {
		data,
		owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
		executable: false,
		lamports: 1n,
		rentEpoch: 0n,
	} as Awaited<ReturnType<Connection["getAccountInfo"]>>;
}
const intent = (
	kind: PasskeyWalletTransactionIntent["kind"],
	signature: string,
): PasskeyWalletTransactionIntent => ({
	kind,
	signature,
	lastValidBlockHeight: 99n,
	requiredCommitment:
		kind === "prepareSigner" || kind === "enrollScopedSigner" ? "confirmed" : "finalized",
	transaction: Uint8Array.of(1, 2, 3),
});

async function fixture(
	rootAlgorithm:
		| PasskeyWalletAlgorithm.Es256
		| PasskeyWalletAlgorithm.MlDsa44 = PasskeyWalletAlgorithm.Es256,
	prepareMlDsa = false,
) {
	const binding = {
		accountId: "account-a",
		passkeyId: "root",
		credentialId: "AQID",
		algorithm: rootAlgorithm,
		publicKey: base64(
			rootAlgorithm === "es256"
				? Uint8Array.of(2, ...new Uint8Array(32).fill(1))
				: new Uint8Array(1312).fill(1),
		),
		domain: base64(new Uint8Array(32).fill(8)),
		programAddress: address(2),
		walletAddress: address(3),
		address: address(4),
		genesisHash: address(5),
		network: "localnet" as const,
		rpId,
		origins: [origin],
	};
	let stored: AccountGrantRecord | null = null;
	let sessionId = "account-a";
	const accountRequests: string[] = [];
	const accountFetch = vi.fn(async (url: string) => {
		accountRequests.push(url);
		// The wallet endpoint checks the cookie account before and after its work.
		if (url.includes("/wallet?") && !url.endsWith(`expectedAccountId=${sessionId}`))
			return Response.json({ error: { message: "Your account changed." } }, { status: 409 });
		return Response.json(
			url.endsWith("/session")
				? { expiresAt: Date.UTC(2099, 0, 1), user: { id: sessionId, email: null, name: "Account" } }
				: { status: "ready", wallet: binding },
		);
	});
	const wallets = createAccountWalletService(accountFetch);
	let clientOptions: PasskeyWalletClientOptions;
	let snapshot: PasskeyWalletPermissionSnapshot | null = null;
	let enrolled = false;
	let enrolledSigner: string | undefined;
	let chainTime = 10n;
	let stop: "activation" | "unknown" | "none" = "none";
	const writes: AccountGrantRecord[] = [];
	const submissions: PasskeyWalletTransactionIntent[] = [];
	const nativeBytes = {
		authenticatorData: Uint8Array.of(9).buffer,
		clientDataJSON: Uint8Array.of(10).buffer,
		signature: Uint8Array.of(11).buffer,
	};
	const credentials = {
		get: vi.fn(
			async (input?: CredentialRequestOptions) =>
				({
					type: "public-key",
					id: base64(
						new Uint8Array(
							(input?.publicKey?.allowCredentials?.[0]?.id as ArrayBuffer) ??
								Uint8Array.of(1, 2, 3),
						),
					)
						.replace(/\+/g, "-")
						.replace(/\//g, "_")
						.replace(/=+$/, ""),
					rawId: new Uint8Array(
						(input?.publicKey?.allowCredentials?.[0]?.id as ArrayBuffer) ?? Uint8Array.of(1, 2, 3),
					).buffer,
					response: nativeBytes,
				}) as unknown as PublicKeyCredential,
		),
		create: vi.fn(async () => ({
			type: "public-key",
			id: "BwgJ",
			rawId: Uint8Array.of(7, 8, 9).buffer,
			response: {
				getPublicKeyAlgorithm: (): number => -48,
				getPublicKey: () =>
					Uint8Array.of(
						0x30,
						0x82,
						0x05,
						0x32,
						0x30,
						0x0b,
						0x06,
						0x09,
						0x60,
						0x86,
						0x48,
						0x01,
						0x65,
						0x03,
						0x04,
						0x03,
						0x11,
						0x03,
						0x82,
						0x05,
						0x21,
						0x00,
						...new Uint8Array(1312).fill(5),
					).buffer,
			},
		})),
	};
	const prfGet = vi.fn(async (input?: CredentialRequestOptions) => {
		const request = input!.publicKey!;
		expect(request.rpId).toBe(rpId);
		expect(request.userVerification).toBe("required");
		const credentialId = new Uint8Array(request.allowCredentials![0]!.id as ArrayBuffer);
		const authenticatorData = new Uint8Array(37);
		authenticatorData.set(
			new Uint8Array(
				await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request.rpId!)),
			),
		);
		authenticatorData[32] = 5;
		return {
			type: "public-key",
			id: base64(credentialId).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
			rawId: credentialId.buffer,
			response: {
				authenticatorData: authenticatorData.buffer,
				clientDataJSON: new TextEncoder().encode(
					JSON.stringify({
						type: "webauthn.get",
						origin,
						challenge: base64(new Uint8Array(request.challenge as ArrayBuffer))
							.replace(/\+/g, "-")
							.replace(/\//g, "_")
							.replace(/=+$/, ""),
					}),
				).buffer,
				signature: Uint8Array.of(11).buffer,
			},
			getClientExtensionResults: () => ({
				prf: { results: { first: new Uint8Array(32).fill(23).buffer } },
			}),
		} as unknown as PublicKeyCredential;
	});

	const create = vi.fn(
		async (
			input: Extract<Parameters<PasskeyWalletClient["createGrant"]>[0], { kind: "signature" }>,
		) => {
			expect(input.kind).toBe("signature");
			if (!enrolled || enrolledSigner !== input.signer.publicKey.toBase58()) {
				enrolledSigner = input.signer.publicKey.toBase58();
				expect(stored?.ongoing?.signerSecret.length).toBe(64);
				expect(stored?.ongoing?.policy).toEqual(
					(await compilePasskeyWalletPermissionPolicy(input.policy)).bytes,
				);
				await clientOptions.requestAssertion!({
					algorithm: binding.algorithm,
					challenge: Uint8Array.of(42),
					rpId,
					origin,
					...(input.signal ? { signal: input.signal } : {}),
				});
				if (prepareMlDsa && input.algorithm === PasskeyWalletAlgorithm.MlDsa44) {
					const preparation = intent("prepareSigner", "preparation");
					await clientOptions.beforeTransactionSubmit!(preparation);
					submissions.push(preparation);
				}
				await clientOptions.beforeTransactionSubmit!(intent("enrollScopedSigner", "enrollment"));
				submissions.push(intent("enrollScopedSigner", "enrollment"));
				expect(stored?.intent?.transaction).toEqual(Uint8Array.of(1, 2, 3));
				if (stored?.ongoing?.prfCredential) {
					expect(stored.ongoing.prfCredential.algorithm).toBe(input.algorithm);
					expect(stored.ongoing.prfCredential.publicKey).toEqual(input.publicKey);
					expect(stored.ongoing.secretKey).toBeUndefined();
					expect(stored.ongoing.protection).toBeUndefined();
					expect(stored.ongoing.encryptedSecretKey).toBeUndefined();
					expect(stored.ongoing.credentialId).toBeUndefined();
				} else if (input.algorithm === "es256") expect(stored?.ongoing?.credentialId).toBe("BAUG");
				else if (stored?.ongoing?.credentialId) expect(stored.ongoing.credentialId).toBe("BwgJ");
				else if (input.algorithm === "winternitz") {
					expect(stored?.ongoing?.winternitzKeyHandle).toBeTypeOf("string");
					expect(stored?.ongoing?.secretKey).toBeUndefined();
				} else if (stored?.ongoing?.options.keySource === "burner") {
					expect(stored.ongoing.secretKey).toHaveLength(
						input.algorithm === "falcon-512" ? 1281 : 2560,
					);
					expect(stored.ongoing.protection).toBeUndefined();
					expect(stored.ongoing.encryptedSecretKey).toBeUndefined();
				} else {
					expect(stored?.ongoing?.secretKey).toBeUndefined();
					expect(stored?.ongoing?.protection?.salt).toHaveLength(32);
					expect(stored?.ongoing?.encryptedSecretKey?.ciphertext.length).toBe(
						(input.algorithm === "falcon-512" ? 1281 : 2560) + 16,
					);
				}
				if (stop === "unknown") throw new Error("submission unknown");
				enrolled = true;
			}
			if (stop === "activation") throw new DOMException("Cancelled", "AbortError");
			if (input.credential.signAssertion)
				await input.credential.signAssertion(
					input.algorithm === "winternitz" || stored?.ongoing?.prfCredential
						? new Uint8Array(69).fill(7)
						: Uint8Array.of(7),
					input.signal,
				);
			else
				await input.credential.requestAssertion({
					algorithm: input.algorithm,
					challenge: Uint8Array.of(7),
					rpId,
					origin,
					...(input.signal ? { signal: input.signal } : {}),
				});
			await clientOptions.beforeTransactionSubmit!(intent("activateSigner", "activation"));
			submissions.push(intent("activateSigner", "activation"));
			snapshot = {
				signer: {
					signerAddress: input.signer.publicKey.toBase58(),
					status: "active",
					algorithm: input.algorithm,
					keyIdentity: getPasskeyWalletAlgorithmAdapter(input.algorithm).rootIdentityFromPublicKey(
						input.publicKey,
					),
				},
				permission: {
					status: "active",
					policyHash: (await compilePasskeyWalletPermissionPolicy(input.policy)).hash,
					policy: input.policy,
					remainingTransactions: 10n,
					remainingInstructions: null,
					remainingNative: 1_000_000_000n,
					remainingTokens:
						input.policy.mode === "direct-transfers" && input.policy.tokens.kind === "exact"
							? input.policy.tokens.rules.map((rule) => rule.totalRawAmount ?? 0n)
							: [],
					sequence: 0n,
					enrollmentEpoch: 0n,
				},
				controlEpoch: 0n,
				chainTime,
				policyAddress: address(6),
				controlAddress: address(7),
				executable: true,
			} as unknown as PasskeyWalletPermissionSnapshot;
			return {
				kind: "signature" as const,
				...snapshot,
				enrollmentSignature: "enrollment",
				activationSignature: "activation",
			};
		},
	);
	const reconcile = vi.fn(
		async (
			_input: Parameters<PasskeyWalletClient["reconcileTransaction"]>[0],
		): Promise<"pending" | "confirmed" | "failed"> => "confirmed",
	);
	const client = {
		walletStateAddress: binding.walletAddress,
		vaultAddress: binding.address,
		programAddress: binding.programAddress,
		createGrant: create,
		getPermissionGrant: vi.fn(async (input: { signerAddress: string }) =>
			snapshot?.signer.signerAddress === input.signerAddress ? snapshot : null,
		),
		reconcileTransaction: reconcile,
	} as unknown as PasskeyWalletClient;
	const burnerRecords = new Map<string, Awaited<ReturnType<WinternitzDelegateStore["read"]>>>();
	const burnerStore: WinternitzDelegateStore = {
		read: async (handle) => structuredClone(burnerRecords.get(handle) ?? null),
		create: async (handle, record) => {
			if (burnerRecords.has(handle)) throw new Error("duplicate journal");
			burnerRecords.set(handle, structuredClone(record));
		},
		write: async (handle, record) => {
			burnerRecords.set(handle, structuredClone(record));
		},
	};
	const deps: AccountProgramGrantDependencies = {
		winternitz: { burnerStore, lock: async (_name, _signal, action) => action() },
		network: "localnet",
		rpcUrl: "/__vegakey/localnet/rpc",
		origin,
		store: {
			read: vi.fn(async (_scope: string) => structuredClone(stored)),
			write: async (_scope, value) => {
				stored = structuredClone(value);
				writes.push(structuredClone(value));
			},
		},
		getSession: vi.fn(async () => {
			const response = await accountFetch("/api/v1/account/session");
			return (await response.json()).user;
		}),
		getWallet: vi.fn(wallets.getWallet),
		lock: async (_name, _signal, action) => action(),
		credentials: {
			create: credentials.create,
			get: (input) =>
				input?.publicKey?.extensions && "prf" in input.publicKey.extensions
					? prfGet(input)
					: credentials.get(input),
		},
		fetch: vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						rpcPath: "/__vegakey/localnet/rpc",
						sponsorshipPath: "/__vegakey/localnet/sponsorship",
						programAddress: binding.programAddress,
						genesisHash: binding.genesisHash,
					}),
				),
		),
		createClient: vi.fn(async (value) => {
			clientOptions = value;
			return client;
		}),
		createDelegate: vi.fn(createAccountDelegate),
		selectPrfBinding: vi.fn(async () => structuredClone(protectorBinding)),
		createSponsor: vi.fn(async () => ({ address: address(8), signTransaction: vi.fn() })),
		connection: () => ({
			getAccountInfo: vi.fn(async () => clockAccount(chainTime)),
			getBalance: vi.fn(async () => 1_000_000_000n as never),
			requestAirdrop: vi.fn(),
			getSignatureStatuses: vi.fn(),
		}),
	};
	return {
		deps,
		accountRequests,
		accountFetch,
		binding,
		create,
		reconcile,
		credentials,
		prfGet,
		burnerStore,
		/** Seed historical custody directly; new creation no longer offers these modes. */
		seedLegacy: async (
			selected: PlaygroundGrantOptions = legacyOptions,
			selectedPolicy: PasskeyWalletPermissionPolicy = policy,
			nativeMlDsa = false,
		) => {
			const pinned = accountGrantExecutionBindings.bindingKey(binding);
			const scope = accountGrantExecutionBindings.grantScope(origin, "account-a", binding);
			const saved: SavedAccountDelegate = {
				options: { ...selected },
				policy: (await compilePasskeyWalletPermissionPolicy(selectedPolicy)).bytes,
				signerSecret: (await Keypair.generate()).secretKey,
				publicKey: new Uint8Array(),
			};
			if (nativeMlDsa) {
				saved.publicKey = new Uint8Array(1312).fill(5);
				saved.credentialId = "BwgJ";
			} else {
				const protection = createDelegateProtection();
				const unlock = createDelegateUnlock({
					credentialId: "AQID",
					rpId,
					origin,
					scope: JSON.stringify([scope, pinned]),
					credentials: { get: prfGet },
					check: async () => {},
				});
				const wrappingKey = await unlock(protection);
				saved.protection = protection;
				if (selected.signing === "winternitz") {
					const key = await createWinternitzDelegateCredential({
						store: encryptedWinternitzStore(wrappingKey, async () => {}, deps.winternitz?.store),
						lock: async (_name, _signal, action) => action(),
					});
					saved.publicKey = key.publicKey;
					saved.winternitzKeyHandle = key.keyHandle;
				} else {
					const keys =
						selected.signing === "falcon-512" ? falcon512padded.keygen() : ml_dsa44.keygen();
					saved.publicKey = keys.publicKey;
					saved.encryptedSecretKey = await encryptDelegateSecret(
						wrappingKey,
						keys.secretKey,
						JSON.stringify(["delegate-secret-v1", selected.signing, base64(keys.publicKey)]),
					);
					keys.secretKey.fill(0);
				}
			}
			stored = { version: 1, binding: pinned, ongoing: saved, completed: {} };
			prfGet.mockClear();
			return saved;
		},
		journalStore: async (saved: SavedAccountDelegate, backing: ProtectedWinternitzStore) => {
			const scope = vi.mocked(deps.store.read).mock.calls[0]![0];
			const unlock = createDelegateUnlock({
				credentialId: "AQID",
				rpId,
				origin,
				scope: JSON.stringify([scope, stored!.binding]),
				credentials: { get: prfGet },
				check: async () => {},
			});
			return encryptedWinternitzStore(await unlock(saved.protection!), async () => {}, backing);
		},
		writes,
		submissions,
		client,
		nativeBytes,
		service: () => {
			const run = createAccountProgramGrantService(deps);
			return (
				input: Omit<AccountProgramGrantInput, "expectedIdentity"> &
					Partial<Pick<AccountProgramGrantInput, "expectedIdentity">>,
			) => run({ expectedIdentity: { id: "account-a", email: null, name: "Account" }, ...input });
		},
		stored: () => stored,
		clock: (time: bigint) => {
			chainTime = time;
		},
		clientOptions: () => clientOptions!,
		stop: (value: typeof stop) => {
			stop = value;
		},
		switchIdentity: () => {
			sessionId = "account-b";
		},
		enroll: () => {
			enrolled = true;
		},
		snapshot: (value: PasskeyWalletPermissionSnapshot | null) => {
			snapshot = value;
		},
		readSnapshot: () => snapshot,
	};
}

/** Model root-authorized atomic native enrollment, with no delegate possession activation. */
async function nativeAuthorityFixture() {
	const f = await fixture();
	const wallet = (await Keypair.generate()).publicKey.toBase58();
	const pda = (
		await PublicKey.findProgramAddress(
			[new TextEncoder().encode("native-agent")],
			new PublicKey(address(30)),
		)
	)[0].toBase58();
	const selected = (authorityAddress: string = wallet): PlaygroundGrantOptions => ({
		...legacyOptions,
		authority: { kind: "solana", address: authorityAddress },
	});
	const snapshots = new Map<string, PasskeyWalletNativePermissionSnapshot>();
	let pending: PasskeyWalletNativePermissionSnapshot | undefined;
	let unknown = false;
	let authorityAccount: Awaited<ReturnType<Connection["getAccountInfo"]>> = {
		...clockAccount(10n)!,
		data: new Uint8Array(),
		owner: new PublicKey("11111111111111111111111111111111"),
	};
	const rpc = f.deps.connection("", signal());
	const getAccountInfo = vi.fn(async (key: PublicKey) =>
		key.equals(SYSVAR_CLOCK_PUBKEY) ? clockAccount(10n) : authorityAccount,
	);
	f.deps.connection = () => ({ ...rpc, getAccountInfo });
	const rootIntent = {
		...intent("enrollScopedSigner", "native-enrollment"),
		requiredCommitment: "finalized" as const,
	};
	const createNative = vi.fn(
		async (
			input: Extract<Parameters<PasskeyWalletClient["createGrant"]>[0], { kind: "native" }>,
		) => {
			const saved = f.stored()!.ongoing!;
			expect(saved.signerSecret).toEqual(input.signer.secretKey);
			expect(saved.signerSecret).toHaveLength(64);
			expect(saved.publicKey).toEqual(new PublicKey(input.authorityAddress).toBytes());
			expect(saved.policy).toEqual(
				(await compilePasskeyWalletPermissionPolicy(input.policy)).bytes,
			);
			expect(input).not.toHaveProperty("algorithm");
			expect(input).not.toHaveProperty("credential");
			await f.clientOptions().requestAssertion!({
				algorithm: f.binding.algorithm,
				challenge: Uint8Array.of(42),
				rpId,
				origin,
				...(input.signal ? { signal: input.signal } : {}),
			});
			await f.clientOptions().beforeTransactionSubmit!(rootIntent);
			expect(f.stored()!.intent).toEqual(rootIntent);
			f.submissions.push(structuredClone(rootIntent));
			const snapshot: PasskeyWalletNativePermissionSnapshot = {
				signer: {
					signerAddress: input.signer.publicKey.toBase58(),
					authority: "solana",
					authorityAddress: new PublicKey(input.authorityAddress).toBytes(),
					status: "active",
					parentWalletAddress: new PublicKey(f.binding.walletAddress).toBytes(),
					vaultBump: 255,
					domain: new Uint8Array(32).fill(8),
					rpIdHash: new Uint8Array(32),
					origin,
					origins: [origin],
					originMode: 1,
					policyAddress: new PublicKey(address(6)).toBytes(),
				},
				permission: {
					status: "active",
					bump: 255,
					authority: "solana",
					authorityAddress: new PublicKey(input.authorityAddress).toBytes(),
					walletAddress: new PublicKey(f.binding.walletAddress).toBytes(),
					signerAddress: input.signer.publicKey.toBytes(),
					grantId: 0n,
					policyHash: (await compilePasskeyWalletPermissionPolicy(input.policy)).hash,
					policy: input.policy,
					remainingTransactions: 10n,
					remainingInstructions: null,
					remainingNative: 1_000_000_000n,
					remainingTokens: [],
					sequence: 0n,
					enrollmentEpoch: 0n,
				},
				controlEpoch: 0n,
				chainTime: 10n,
				observedSlot: 1n,
				walletNonce: 1n,
				policyAddress: address(6),
				controlAddress: address(7),
				executable: true,
			};
			pending = snapshot;
			if (unknown) throw new Error("native submission unknown");
			snapshots.set(snapshot.signer.signerAddress, snapshot);
			return { kind: "native" as const, ...snapshot, enrollmentSignature: rootIntent.signature };
		},
	);
	const getNative = vi.fn(
		async ({ signerAddress }: { signerAddress: string }) => snapshots.get(signerAddress) ?? null,
	);
	f.client.createGrant = vi.fn(async (input) => {
		if (input.kind !== "native") throw new Error("Expected native grant creation");
		return createNative(input);
	});
	f.client.getNativePermissionGrant = getNative;
	return {
		...f,
		wallet,
		pda,
		selected,
		createNative,
		getNative,
		getAccountInfo,
		rootIntent,
		unknown: () => {
			unknown = true;
		},
		land: () => {
			if (!pending) throw new Error("No native transaction was submitted");
			snapshots.set(pending.signer.signerAddress, pending);
		},
		nativeSnapshot: () => pending!,
		setNativeSnapshot: (snapshot: PasskeyWalletNativePermissionSnapshot) =>
			snapshots.set(snapshot.signer.signerAddress, snapshot),
		authorityAccount: (value: typeof authorityAccount) => {
			authorityAccount = value;
		},
	};
}

function expectNoNativeCustody(f: Awaited<ReturnType<typeof nativeAuthorityFixture>>) {
	expect(f.deps.createDelegate).not.toHaveBeenCalled();
	expect(f.deps.selectPrfBinding).not.toHaveBeenCalled();
	expect(f.prfGet).not.toHaveBeenCalled();
	expect(f.credentials.create).not.toHaveBeenCalled();
	expect(f.create).not.toHaveBeenCalled();
	expect(f.client.getPermissionGrant).not.toHaveBeenCalled();
	for (const state of f.writes) {
		for (const saved of [
			...Object.values(state.completed),
			...(state.ongoing ? [state.ongoing] : []),
		]) {
			expect(saved.signerSecret).toHaveLength(64);
			for (const field of [
				"secretKey",
				"encryptedSecretKey",
				"protection",
				"credentialId",
				"prfBinding",
				"winternitzKeyHandle",
				"activationSignature",
			])
				expect(saved).not.toHaveProperty(field);
		}
	}
	expect(f.submissions.every(({ kind }) => kind === "enrollScopedSigner")).toBe(true);
}

async function nativeDelegate(f: Awaited<ReturnType<typeof fixture>>) {
	const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
		"sign",
		"verify",
	]);
	const jwk = await crypto.subtle.exportKey("jwk", key.publicKey);
	const saved = await f.seedLegacy(browserOptions, policy, true);
	saved.publicKey = Uint8Array.of(
		2 |
			(Uint8Array.from(atob(jwk.y!.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
				c.charCodeAt(0),
			)[31]! &
				1),
		...Uint8Array.from(atob(jwk.x!.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)),
	);
	saved.credentialId = "BAUG";
}

/** Model the SDK's conservative default when durable commitment metadata is absent. */
function observeConfirmation(
	f: Awaited<ReturnType<typeof fixture>>,
	finalized: (signature: string) => boolean,
) {
	f.reconcile.mockImplementation(async ({ signature, requiredCommitment = "finalized" }) =>
		requiredCommitment === "finalized" && !finalized(signature) ? "pending" : "confirmed",
	);
}

function expectNoAuthority(f: Awaited<ReturnType<typeof fixture>>) {
	expect(f.deps.createDelegate).not.toHaveBeenCalled();
	expect(f.deps.createClient).not.toHaveBeenCalled();
	expect(f.credentials.get).not.toHaveBeenCalled();
	expect(f.credentials.create).not.toHaveBeenCalled();
	expect(f.writes).toHaveLength(0);
	expect(f.stored()).toBeNull();
}

function mintAccount() {
	const data = new Uint8Array(82);
	data[44] = USDC_BUDGET.decimals;
	data[45] = 1;
	return {
		data,
		owner: new PublicKey(USDC_BUDGET.programAddress),
		executable: false,
		lamports: 1n,
		rentEpoch: 0n,
	} as Awaited<ReturnType<Connection["getAccountInfo"]>>;
}

describe("fixed account grant definitions", () => {
	it.each([
		{ signing: "unknown" },
		{ permission: "custom" },
		{ permission: "transaction-count" },
		{ permission: "program-scope" },
		{ permission: "full-control" },
		{ duration: "forever" },
		{ transactionLimit: "100" },
	])("rejects unsupported direct JavaScript options %o before authority", async (override) => {
		const f = await fixture();
		await expect(
			f.service()({
				options: { ...options, ...override } as PlaygroundGrantOptions,
				policy,
				signal: signal(),
			}),
		).rejects.toThrow("supported grant options");
		expectNoAuthority(f);
	});

	it("ignores presentation and legacy mint fields while retaining only fixed grant options", async () => {
		const f = await fixture();
		const inlineOptions = {
			...options,
			appearance: "dark",
			experience: "grant",
			tokenMint: address(9),
			tokenProgram: "token-2022",
		};
		const result = await f.service()({ options: inlineOptions, policy, signal: signal() });
		expect(result.policy).toEqual(policy);
		expect(f.stored()!.completed[result.signerAddress]!.options).toEqual(options);
	});

	it("rejects protocol-valid policies that differ from the displayed fixed request", async () => {
		const common = {
			validFrom: policy.validFrom,
			validUntil: policy.validUntil,
			maxTransactions: policy.maxTransactions,
		};
		const changed: PasskeyWalletPermissionPolicy[] = [
			permissions.fullExecution(common),
			permissions.transfers({ ...common, nativeSol: { total: 2_000_000_000n } }),
			permissions.transfers({
				...common,
				nativeSol: { total: 1_000_000_000n },
				recipients: { kind: "owners", addresses: [new Uint8Array(32).fill(9)] },
			}),
			{ ...policy, validUntil: policy.validUntil + 1n },
			{ ...policy, maxTransactions: 0n },
		];
		for (const changedPolicy of changed) {
			const f = await fixture();
			await expect(
				f.service()({ options, policy: changedPolicy, signal: signal() }),
			).rejects.toThrow("fixed permissions");
			expectNoAuthority(f);
		}
	});

	const tokenOptions: PlaygroundGrantOptions = { ...options, permission: "token-budget" };
	const tokenPolicy = () => createGrantExample(tokenOptions, 10_000, undefined, "localnet").policy!;

	it.each(["mint", "program", "amount"] as const)(
		"rejects a changed token %s before inspecting or creating authority",
		async (changed) => {
			const f = await fixture();
			const selected = tokenPolicy();
			if (selected.mode !== "direct-transfers" || selected.tokens.kind !== "exact")
				throw new Error("Expected exact token policy");
			const rule = selected.tokens.rules[0]!;
			const changedPolicy = {
				...selected,
				tokens: {
					...selected.tokens,
					token2022Profile: changed === "program" ? (1 as const) : (0 as const),
					rules: [
						{
							...rule,
							...(changed === "mint"
								? { mint: new Uint8Array(32).fill(1) }
								: changed === "program"
									? { program: "token-2022" as const }
									: { totalRawAmount: rule.totalRawAmount! + 1n }),
						},
					],
				},
			};
			await expect(
				f.service()({ options: tokenOptions, policy: changedPolicy, signal: signal() }),
			).rejects.toThrow("fixed permissions");
			expectNoAuthority(f);
		},
	);

	it.each([
		"missing",
		"owner",
		"executable",
		"size",
		"uninitialized",
		"decimals",
		"authority",
	] as const)("rejects %s USDC mint before creating authority", async (invalid) => {
		const f = await fixture();
		const account = { ...mintAccount()! };
		if (invalid === "owner") account.owner = new PublicKey(address(9));
		if (invalid === "executable") account.executable = true;
		if (invalid === "size") account.data = new Uint8Array(81) as typeof account.data;
		if (invalid === "uninitialized") account.data[45] = 0;
		if (invalid === "decimals") account.data[44] = 9;
		if (invalid === "authority") account.data[0] = 2;
		const getAccountInfo = vi.fn(async () => (invalid === "missing" ? null : account));
		const connection = f.deps.connection;
		const rpc = connection("", signal());
		f.deps.connection = () => ({ ...rpc, getAccountInfo });
		await expect(
			f.service()({ options: tokenOptions, policy: tokenPolicy(), signal: signal() }),
		).rejects.toThrow("USDC mint");
		expect(getAccountInfo).toHaveBeenCalledWith(new PublicKey(usdcMint("localnet")!), {
			commitment: "finalized",
		});
		expect(rpc.requestAirdrop).not.toHaveBeenCalled();
		expectNoAuthority(f);
	});

	it("honors cancellation during mint preflight before creating authority", async () => {
		const f = await fixture();
		const controller = new AbortController();
		const connection = f.deps.connection;
		f.deps.connection = () => ({
			...connection("", signal()),
			getAccountInfo: async () => {
				controller.abort(new Error("Mint review cancelled"));
				return mintAccount();
			},
		});
		await expect(
			f.service()({ options: tokenOptions, policy: tokenPolicy(), signal: controller.signal }),
		).rejects.toThrow("Mint review cancelled");
		expectNoAuthority(f);
	});

	it.each(["localnet", "devnet"] as const)(
		"approves only after reading the initialized catalog mint on finalized %s",
		async (network) => {
			const f = await fixture();
			f.deps.network = network;
			Object.assign(f.binding, {
				network,
				...(network === "devnet"
					? { genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" }
					: {}),
			});
			const connection = f.deps.connection;
			const getAccountInfo = vi.fn(async (key: PublicKey) =>
				key.toBase58() === usdcMint(network) ? mintAccount() : clockAccount(10n),
			);
			f.deps.connection = () => ({ ...connection("", signal()), getAccountInfo });
			const result = await f.service()({
				options: tokenOptions,
				policy: createGrantExample(tokenOptions, 10_000, undefined, network).policy!,
				signal: signal(),
			});
			expect(result.status).toBe("active");
			expect(getAccountInfo).toHaveBeenCalledWith(new PublicKey(usdcMint(network)!), {
				commitment: "finalized",
			});
		},
	);

	it.each(["sol-usdc-budget", "wrapped-sol-budget"] as const)(
		"approves %s only after validating its actual mint and rejects missing mint authority",
		async (permission) => {
			const selectedOptions = { ...options, permission };
			const selectedPolicy = createGrantExample(
				selectedOptions,
				10_000,
				undefined,
				"localnet",
			).policy!;
			const mint =
				permission === "wrapped-sol-budget" ? WRAPPED_SOL_BUDGET.mint : usdcMint("localnet")!;
			for (const available of [false, true]) {
				const f = await fixture();
				const account = mintAccount()!;
				if (permission === "wrapped-sol-budget") account.data[44] = 9;
				const connection = f.deps.connection;
				const getAccountInfo = vi.fn(async (key: PublicKey) =>
					key.toBase58() === mint ? (available ? account : null) : clockAccount(10n),
				);
				f.deps.connection = () => ({ ...connection("", signal()), getAccountInfo });
				const approval = f.service()({
					options: selectedOptions,
					policy: selectedPolicy,
					signal: signal(),
				});
				if (available) {
					expect((await approval).status).toBe("active");
					expect(f.create).toHaveBeenCalledWith(
						expect.objectContaining({ policy: selectedPolicy }),
					);
				} else {
					await expect(approval).rejects.toThrow("mint is unavailable");
					expectNoAuthority(f);
				}
				expect(getAccountInfo).toHaveBeenCalledWith(new PublicKey(mint), {
					commitment: "finalized",
				});
			}
		},
	);

	it("requires an executable Jupiter target before creating any delegate authority", async () => {
		const selectedOptions = { ...options, permission: "jupiter-swaps" as const };
		const selectedPolicy = createGrantExample(
			selectedOptions,
			10_000,
			undefined,
			"localnet",
		).policy!;
		for (const executable of [false, true]) {
			const f = await fixture();
			const connection = f.deps.connection;
			const getAccountInfo = vi.fn(async (key: PublicKey) =>
				key.toBase58() === JUPITER_SWAPS.programAddress
					? { ...mintAccount()!, executable }
					: clockAccount(10n),
			);
			f.deps.connection = () => ({ ...connection("", signal()), getAccountInfo });
			const approval = f.service()({
				options: selectedOptions,
				policy: selectedPolicy,
				signal: signal(),
			});
			if (executable) {
				expect((await approval).status).toBe("active");
				expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ policy: selectedPolicy }));
			} else {
				await expect(approval).rejects.toThrow("deployed and executable");
				expectNoAuthority(f);
			}
			expect(getAccountInfo).toHaveBeenCalledWith(new PublicKey(JUPITER_SWAPS.programAddress), {
				commitment: "finalized",
			});
		}
	});

	it("keeps the original one-recipient policy through uncertain enrollment and recovery", async () => {
		const f = await fixture();
		const selectedOptions = {
			...options,
			permission: "sol-recipient-budget" as const,
			duration: "365d" as const,
			recipient: address(9),
		};
		const selectedPolicy = createGrantExample(
			selectedOptions,
			10_000,
			undefined,
			"localnet",
		).policy!;
		const originalBytes = (await compilePasskeyWalletPermissionPolicy(selectedPolicy)).bytes;
		f.stop("unknown");
		await expect(
			f.service()({ options: selectedOptions, policy: selectedPolicy, signal: signal() }),
		).rejects.toThrow("submission unknown");
		expect(f.stored()!.ongoing!.options.recipient).toBe(selectedOptions.recipient);
		expect(f.stored()!.ongoing!.policy).toEqual(originalBytes);
		const changedOptions = { ...selectedOptions, recipient: address(10) };
		const changedPolicy = createGrantExample(changedOptions, 10_000, undefined, "localnet").policy!;
		await expect(
			f.service()({ options: changedOptions, policy: changedPolicy, signal: signal() }),
		).rejects.toBeInstanceOf(AccountGrantReviewRequiredError);
		expect(f.stored()!.ongoing!.policy).toEqual(originalBytes);
		f.stop("none");
		const result = await f.service()({
			options: selectedOptions,
			policy: selectedPolicy,
			signal: signal(),
		});
		expect(result.status).toBe("active");
		expect(result.policy).toEqual(selectedPolicy);
		expect(f.stored()!.completed[result.signerAddress]!.options).toEqual(selectedOptions);
		expect(f.stored()!.completed[result.signerAddress]!.policy).toEqual(originalBytes);
	});

	it("rejects USDC on Testnet before creating authority", async () => {
		const f = await fixture();
		f.deps.network = "testnet";
		Object.assign(f.binding, {
			network: "testnet",
			genesisHash: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
		});
		await expect(
			f.service()({ options: tokenOptions, policy: tokenPolicy(), signal: signal() }),
		).rejects.toThrow("unavailable on the selected network");
		expectNoAuthority(f);
	});

	it("reconciles an unsupported saved policy without replacing it or approving further authority", async () => {
		const f = await fixture();
		f.stop("unknown");
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"submission unknown",
		);
		const legacy = tokenPolicy();
		if (legacy.mode !== "direct-transfers" || legacy.tokens.kind !== "exact")
			throw new Error("Expected token policy");
		legacy.tokens.rules[0]!.mint.fill(1);
		const state = f.stored()!;
		state.ongoing!.options = tokenOptions;
		state.ongoing!.policy = (await compilePasskeyWalletPermissionPolicy(legacy)).bytes;
		const retained = structuredClone(state);
		f.reconcile.mockResolvedValueOnce("pending");
		await expect(
			f.service()({ options: tokenOptions, policy: legacy, signal: signal() }),
		).rejects.toThrow("still needs confirmation");
		expect(f.stored()).toEqual(retained);
		f.reconcile.mockResolvedValue("confirmed");
		await expect(
			f.service()({ options: tokenOptions, policy: legacy, signal: signal() }),
		).rejects.toThrow("fixed permissions");
		expect(f.stored()!.intent).toBeUndefined();
		expect(f.stored()!.ongoing!.policy).toEqual(retained.ongoing!.policy);
		expect(f.stored()!.ongoing!.signerSecret).toEqual(retained.ongoing!.signerSecret);
		expect(f.create).toHaveBeenCalledOnce();
		expect(f.deps.createDelegate).toHaveBeenCalledOnce();
		expect(f.credentials.get).toHaveBeenCalledOnce();
	});

	it.each(["active", "expired"] as const)(
		"reports an already %s legacy fake-mint policy without further authority",
		async (status) => {
			const f = await fixture();
			const result = await f.service()({ options, policy, signal: signal() });
			const legacy = tokenPolicy();
			if (legacy.mode !== "direct-transfers" || legacy.tokens.kind !== "exact")
				throw new Error("Expected token policy");
			legacy.tokens.rules[0]!.mint.fill(1);
			const compiled = await compilePasskeyWalletPermissionPolicy(legacy);
			const saved = f.stored()!.completed[result.signerAddress]!;
			saved.policy = compiled.bytes;
			saved.options = tokenOptions;
			if (status === "expired") {
				f.stored()!.ongoing = saved;
				delete f.stored()!.completed[result.signerAddress];
			}
			const snapshot = f.readSnapshot()!;
			f.snapshot({
				...snapshot,
				chainTime: status === "expired" ? legacy.validUntil : 10n,
				executable: status === "active",
				permission: {
					...snapshot.permission,
					policy: legacy,
					policyHash: compiled.hash,
					remainingNative: 0n,
					remainingTokens: [USDC_BUDGET.totalRawAmount],
				},
			});
			const retained = structuredClone(f.stored());
			if (status === "active") {
				const recovered = await f.service()({
					options: tokenOptions,
					policy: legacy,
					signal: signal(),
				});
				expect(recovered.policy).toEqual(legacy);
				expect(f.stored()).toEqual(retained);
			} else {
				await expect(
					f.service()({ options: tokenOptions, policy: legacy, signal: signal() }),
				).rejects.toThrow("saved grant is expired");
				expect(f.stored()!.ongoing).toBeUndefined();
				expect(f.stored()!.completed[result.signerAddress]).toEqual(saved);
			}
			expect(f.create).toHaveBeenCalledOnce();
		},
	);
});

describe("new account grant signing modes", () => {
	it("selects an existing PRF protector when the wallet root has no PRF support", async () => {
		const f = await fixture();
		const get = f.prfGet.getMockImplementation()!;
		f.prfGet.mockImplementation(async (request) => {
			// This authenticator only provides PRF for the selected existing protector.
			expect(request?.publicKey?.allowCredentials?.[0]?.id).toEqual(Uint8Array.of(13, 14, 15));
			return get(request);
		});
		const result = await f.service()({
			options: { ...legacyOptions, keySource: "prf" },
			policy,
			signal: signal(),
		});
		expect(result.status).toBe("active");
		expect(f.stored()!.completed[result.signerAddress]!.prfBinding).toEqual(protectorBinding);
		expect(f.credentials.get).toHaveBeenCalledWith(
			expect.objectContaining({
				publicKey: expect.objectContaining({
					allowCredentials: [{ type: "public-key", id: Uint8Array.of(1, 2, 3) }],
				}),
			}),
		);
	});

	it("reuses the saved protector and encrypted key after activation cancellation and reload", async () => {
		const f = await fixture();
		const selected = { ...legacyOptions, keySource: "prf" as const };
		f.stop("activation");
		await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
			"Cancelled",
		);
		const retained = structuredClone(f.stored()!.ongoing!);
		expect(retained.prfBinding).toEqual(protectorBinding);
		vi.mocked(f.deps.selectPrfBinding!).mockRejectedValue(new Error("must reuse protector"));
		f.deps.createDelegate = vi.fn(() => {
			throw new Error("must reuse encrypted key");
		});
		f.prfGet.mockClear();
		f.credentials.get.mockClear();
		f.stop("none");
		const result = await f.service()({ options: selected, policy, signal: signal() });
		const completed = f.stored()!.completed[result.signerAddress]!;
		expect(completed.prfBinding).toEqual(retained.prfBinding);
		expect(completed.prfCredential).toEqual(retained.prfCredential);
		expect(completed.signerSecret).toEqual(retained.signerSecret);
		expect(f.deps.selectPrfBinding).toHaveBeenCalledOnce();
		expect(f.prfGet).toHaveBeenCalledOnce();
		expect(f.prfGet.mock.calls[0]![0]?.publicKey?.allowCredentials?.[0]?.id).toEqual(
			Uint8Array.of(13, 14, 15),
		);
		expect(f.credentials.get).not.toHaveBeenCalled();
	});

	it("stops selection failure before generating or persisting any key", async () => {
		const f = await fixture();
		const keygenCalls = vi.mocked(falcon512padded.keygen).mock.calls.length;
		const signerKeygen = vi.spyOn(Keypair, "generate");
		vi.mocked(f.deps.selectPrfBinding!).mockRejectedValueOnce(
			new Error("protector selection cancelled"),
		);
		await expect(
			f.service()({ options: { ...legacyOptions, keySource: "prf" }, policy, signal: signal() }),
		).rejects.toThrow("protector selection cancelled");
		expect(signerKeygen).not.toHaveBeenCalled();
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(falcon512padded.keygen).toHaveBeenCalledTimes(keygenCalls);
		expect(f.prfGet).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.writes).toEqual([]);
		expect(f.submissions).toEqual([]);
	});

	it("allows a PRF-capable wallet root to protect the grant", async () => {
		const f = await fixture();
		const rootProtector = { ...protectorBinding, credentialId: f.binding.credentialId };
		vi.mocked(f.deps.selectPrfBinding!).mockResolvedValueOnce(rootProtector);
		const result = await f.service()({
			options: { ...legacyOptions, keySource: "prf" },
			policy,
			signal: signal(),
		});
		expect(f.stored()!.completed[result.signerAddress]!.prfBinding).toEqual(rootProtector);
		for (const [request] of f.prfGet.mock.calls)
			expect(request?.publicKey?.allowCredentials?.[0]?.id).toEqual(Uint8Array.of(1, 2, 3));
		expect(f.credentials.create).not.toHaveBeenCalled();
	});

	it.each([
		["wrong RP", { ...protectorBinding, rpId: "attacker.example" }],
		["wrong origin", { ...protectorBinding, origin: "https://attacker.example" }],
		["corrupt credential", { ...protectorBinding, credentialId: "%%%" }],
		["unsupported version", { ...protectorBinding, version: 2 }],
	])("rejects a %s protector before key generation or storage", async (_name, binding) => {
		const f = await fixture();
		vi.mocked(f.deps.selectPrfBinding!).mockResolvedValueOnce(binding as typeof protectorBinding);
		await expect(
			f.service()({ options: { ...legacyOptions, keySource: "prf" }, policy, signal: signal() }),
		).rejects.toThrow();
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.prfGet).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.writes).toEqual([]);
		expect(f.submissions).toEqual([]);
	});

	it.each([
		PasskeyWalletAlgorithm.Es256,
		PasskeyWalletAlgorithm.Falcon512,
		PasskeyWalletAlgorithm.MlDsa44,
	])(
		"creates and recovers a passkey-protected %s grant bound to its allocation",
		async (signing) => {
			const f = await fixture();
			const selected = { ...legacyOptions, signing, keySource: "prf" as const };
			const first = await f.service()({ options: selected, policy, signal: signal() });
			const saved = f.stored()!.completed[first.signerAddress]!;
			expect(saved.prfBinding).toEqual(protectorBinding);
			expect(f.deps.selectPrfBinding).toHaveBeenCalledOnce();
			expect(f.deps.selectPrfBinding).toHaveBeenCalledWith({
				rpId,
				origin,
				credentials: f.deps.credentials,
				signal: expect.any(AbortSignal),
				check: expect.any(Function),
			});
			for (const [request] of f.prfGet.mock.calls)
				expect(request?.publicKey?.allowCredentials).toEqual([
					{ type: "public-key", id: Uint8Array.of(13, 14, 15), transports: ["internal"] },
				]);
			const walletScope = accountGrantExecutionBindings.grantScope(origin, "account-a", f.binding);
			const pinned = accountGrantExecutionBindings.bindingKey(f.binding);
			expect(saved.prfCredential).toMatchObject({
				custody: "passkey-prf",
				algorithm: signing,
				scope: accountGrantExecutionBindings.delegateScope(
					walletScope,
					pinned,
					first.signerAddress,
				),
				publicKey: saved.publicKey,
			});
			expect(saved.secretKey).toBeUndefined();
			expect(saved.encryptedSecretKey).toBeUndefined();
			expect(saved.credentialId).toBeUndefined();
			expect(f.prfGet).toHaveBeenCalledTimes(2);
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.credentials.create).not.toHaveBeenCalled();
			f.prfGet.mockClear();
			f.credentials.get.mockClear();
			f.deps.createDelegate = vi.fn(() => {
				throw new Error("must reuse saved key");
			});
			const recovered = await f.service()({ options: selected, policy, signal: signal() });
			expect(recovered.signerAddress).toBe(first.signerAddress);
			expect(f.stored()!.completed[first.signerAddress]).toEqual(saved);
			expect(f.prfGet).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
			expect(f.deps.selectPrfBinding).toHaveBeenCalledOnce();
		},
	);

	it("persists a passkey-protected Winternitz journal before root enrollment", async () => {
		const f = await fixture();
		const records = new Map<string, Awaited<ReturnType<ProtectedWinternitzStore["read"]>>>();
		f.deps.winternitz!.store = {
			read: async (handle) => structuredClone(records.get(handle) ?? null),
			create: async (handle, record) => {
				records.set(handle, structuredClone(record));
			},
			write: async (handle, record) => {
				records.set(handle, structuredClone(record));
			},
		};
		f.stop("activation");
		await expect(
			f.service()({
				options: { ...legacyOptions, signing: PasskeyWalletAlgorithm.Winternitz, keySource: "prf" },
				policy,
				signal: signal(),
			}),
		).rejects.toThrow("Cancelled");
		const saved = f.stored()!.ongoing!;
		expect(saved.prfCredential?.winternitzKeyHandle).toBeTypeOf("string");
		expect(saved.prfCredential?.encryptedSecretKey).toBeUndefined();
		expect(saved.winternitzKeyHandle).toBeUndefined();
		expect(saved.secretKey).toBeUndefined();
		expect(records.size).toBe(1);
		expect(f.prfGet).toHaveBeenCalledOnce();
		expect(f.credentials.get).toHaveBeenCalledOnce();
	});

	it("stops before root enrollment when the passkey cannot return a PRF", async () => {
		const f = await fixture();
		const keygenCalls = vi.mocked(falcon512padded.keygen).mock.calls.length;
		f.prfGet.mockRejectedValueOnce(new Error("Passkey PRF unavailable"));
		await expect(
			f.service()({ options: { ...legacyOptions, keySource: "prf" }, policy, signal: signal() }),
		).rejects.toThrow("Passkey PRF unavailable");
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.submissions).toHaveLength(0);
		expect(f.writes).toHaveLength(0);
		expect(falcon512padded.keygen).toHaveBeenCalledTimes(keygenCalls);
	});

	it.each([undefined] as const)(
		"rejects a separate new ES256 grant key before wallet connection (%s)",
		async (keySource) => {
			for (const walletAvailable of [true, false]) {
				const f = await fixture();
				f.deps.connectWallet = vi.fn(async () => f.binding);
				if (!walletAvailable) f.deps.getWallet = vi.fn(async () => null);
				await expect(
					f.service()({
						options: { ...browserOptions, ...(keySource ? { keySource } : {}) },
						policy,
						signal: signal(),
					}),
				).rejects.toThrow("Current passkey account");
				expectNoAuthority(f);
				expect(f.prfGet).not.toHaveBeenCalled();
				expect(f.deps.connectWallet).not.toHaveBeenCalled();
				expect(f.writes).toHaveLength(0);
				expect(f.submissions).toHaveLength(0);
			}
		},
	);

	it.each([
		PasskeyWalletAlgorithm.Falcon512,
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Winternitz,
	])("rejects a new browser %s delegate before passkey or root authority", async (signing) => {
		for (const walletAvailable of [true, false]) {
			for (const keySource of [undefined] as const) {
				const f = await fixture();
				f.deps.connectWallet = vi.fn(async () => f.binding);
				if (!walletAvailable) f.deps.getWallet = vi.fn(async () => null);
				await expect(
					f.service()({
						options: { ...legacyOptions, signing, ...(keySource ? { keySource } : {}) },
						policy,
						signal: signal(),
					}),
				).rejects.toThrow("New grants require an explicit burner or passkey-protected key");
				expectNoAuthority(f);
				expect(f.prfGet).not.toHaveBeenCalled();
				expect(f.deps.connectWallet).not.toHaveBeenCalled();
				expect(f.submissions).toHaveLength(0);
			}
		}
	});

	it.each([
		{ ...browserOptions, keySource: "burner" },
		{ ...options, authority: { kind: "solana", address: address(31) } },
		{ ...options, keySource: "browser" },
	])("rejects an invalid key source combination before authority: %o", async (selected) => {
		const f = await fixture();
		f.deps.connectWallet = vi.fn(async () => f.binding);
		await expect(
			f.service()({ options: selected as PlaygroundGrantOptions, policy, signal: signal() }),
		).rejects.toThrow(/Burner keys require|supported signing key source/);
		expectNoAuthority(f);
		expect(f.prfGet).not.toHaveBeenCalled();
		expect(f.deps.connectWallet).not.toHaveBeenCalled();
		expect(f.submissions).toHaveLength(0);
	});

	it.each([
		PasskeyWalletAlgorithm.Falcon512,
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Winternitz,
	])("creates an explicit %s burner without passkey creation or PRF", async (signing) => {
		const f = await fixture();
		const encryptedStore: ProtectedWinternitzStore = {
			read: vi.fn(),
			create: vi.fn(),
			write: vi.fn(),
		};
		f.deps.winternitz!.store = encryptedStore;
		f.stop("activation");
		await expect(
			f.service()({ options: { ...options, signing }, policy, signal: signal() }),
		).rejects.toThrow("Cancelled");
		const saved = f.stored()!.ongoing!;
		expect(saved.options.keySource).toBe("burner");
		expect(saved.prfBinding).toBeUndefined();
		expect(saved.credentialId).toBeUndefined();
		expect(saved.protection).toBeUndefined();
		expect(saved.encryptedSecretKey).toBeUndefined();
		if (signing === "winternitz") {
			expect(saved.secretKey).toBeUndefined();
			expect(saved.winternitzKeyHandle).toBeTypeOf("string");
			expect(await f.burnerStore.read(saved.winternitzKeyHandle!)).toMatchObject({
				initialPublicKey: saved.publicKey,
			});
		} else expect(saved.secretKey).toHaveLength(signing === "falcon-512" ? 1281 : 2560);
		expect(f.deps.createDelegate).toHaveBeenCalledWith(
			signing,
			rpId,
			expect.any(AbortSignal),
			f.deps.credentials,
			f.deps.winternitz,
			expect.any(Function),
			"burner",
		);
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.prfGet).not.toHaveBeenCalled();
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.deps.selectPrfBinding).not.toHaveBeenCalled();
		expect(encryptedStore.read).not.toHaveBeenCalled();
		expect(encryptedStore.create).not.toHaveBeenCalled();
		expect(encryptedStore.write).not.toHaveBeenCalled();
	});

	it("preserves the original absent-source option key and recovers its completed legacy grant", async () => {
		const f = await fixture();
		await f.seedLegacy();
		const originalKey = JSON.stringify(["falcon-512", "sol-budget", "1h", "10"]);
		expect(accountGrantExecutionBindings.optionKey(legacyOptions)).toBe(originalKey);
		expect(accountGrantExecutionBindings.optionKey(options)).toBe(
			JSON.stringify(["falcon-512", "sol-budget", "1h", "10", "keySource", "burner"]),
		);
		const first = await f.service()({ options: legacyOptions, policy, signal: signal() });
		const retained = structuredClone(f.stored());
		f.create.mockClear();
		f.prfGet.mockClear();
		f.credentials.get.mockClear();
		const recovered = await f.service()({ options: legacyOptions, policy, signal: signal() });
		expect(recovered.signerAddress).toBe(first.signerAddress);
		expect(recovered.policy).toEqual(first.policy);
		expect(f.stored()).toEqual(retained);
		expect(f.create).not.toHaveBeenCalled();
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.prfGet).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
	});

	it("keeps completed legacy custody distinct from a new burner with the same algorithm and policy", async () => {
		const f = await fixture();
		const legacy = structuredClone(await f.seedLegacy());
		const legacySigner = (await Keypair.fromSecretKey(legacy.signerSecret)).publicKey.toBase58();
		f.stored()!.completed[legacySigner] = legacy;
		delete f.stored()!.ongoing;
		const result = await f.service()({ options, policy, signal: signal() });
		expect(result.signerAddress).not.toBe(legacySigner);
		expect(f.stored()!.completed[legacySigner]).toEqual(legacy);
		expect(f.stored()!.completed[result.signerAddress]!.options.keySource).toBe("burner");
		expect(f.deps.createDelegate).toHaveBeenCalledOnce();
		expect(f.prfGet).not.toHaveBeenCalled();
	});
});

describe("retained explicit PRF account grant custody", () => {
	it.each([PasskeyWalletAlgorithm.MlDsa44, PasskeyWalletAlgorithm.Falcon512])(
		"recovers encrypted %s custody with the exact root and validates reload signatures",
		async (signing) => {
			const f = await fixture();
			const selected = { ...legacyOptions, signing, keySource: "prf" as const };
			const historical = structuredClone(await f.seedLegacy(selected));
			const result = await f.service()({ options: selected, policy, signal: signal() });
			const saved = structuredClone(f.stored()!.completed[result.signerAddress]!);
			expect(saved.options.keySource).toBe("prf");
			expect(saved.publicKey).toEqual(historical.publicKey);
			expect(saved.encryptedSecretKey).toEqual(historical.encryptedSecretKey);
			expect(saved.secretKey).toBeUndefined();
			expect(saved.credentialId).toBeUndefined();
			expect(saved.protection?.salt).toHaveLength(32);
			expect(saved.encryptedSecretKey?.ciphertext).toHaveLength(
				(signing === "ml-dsa-44" ? 2560 : 1281) + 16,
			);
			expect(f.writes[0]!.ongoing!.encryptedSecretKey).toEqual(saved.encryptedSecretKey);
			expect(
				f.writes.every(
					(record) =>
						!record.ongoing?.secretKey &&
						Object.values(record.completed).every((entry) => !entry.secretKey),
				),
			).toBe(true);
			expect(f.prfGet).toHaveBeenCalledOnce();
			expect(f.credentials.create).not.toHaveBeenCalled();
			const scope = accountGrantExecutionBindings.grantScope(origin, "account-a", f.binding);
			const unlock = createDelegateUnlock({
				credentialId: "AQID",
				rpId,
				origin,
				scope: JSON.stringify([scope, f.stored()!.binding]),
				credentials: { get: f.prfGet },
				check: async () => {},
			});
			const configuration = accountDelegateConfiguration({
				saved,
				signerAddress: result.signerAddress,
				rpId,
				origin,
				credentials: f.credentials,
				check: async () => {},
				unlock,
			});
			expect(configuration.requestAssertion).toBeUndefined();
			const message = new TextEncoder().encode("reloaded delegate assertion");
			const signature = await configuration.signAssertion!(message, signal());
			const verifier = signing === "ml-dsa-44" ? ml_dsa44 : falcon512padded;
			expect(verifier.verify(signature, message, saved.publicKey)).toBe(true);
			expect(verifier.verify(signature, Uint8Array.of(1), saved.publicKey)).toBe(false);
			const calls = f.prfGet.mock.calls.length;
			await f.service()({ options: selected, policy, signal: signal() });
			expect(f.prfGet).toHaveBeenCalledTimes(calls);
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
		},
	);

	it.each(["no-prf", "wrong-root", "abort"] as const)(
		"fails %s while unlocking historical custody and retains its exact keys",
		async (failure) => {
			const f = await fixture();
			await f.seedLegacy({
				...legacyOptions,
				signing: PasskeyWalletAlgorithm.MlDsa44,
				keySource: "prf",
			});
			const historical = structuredClone(f.stored());
			const controller = new AbortController();
			const get = f.prfGet.getMockImplementation()!;
			f.prfGet.mockImplementation(async (request) => {
				const response = await get(request);
				if (failure === "abort") controller.abort(new DOMException("Closed", "AbortError"));
				return {
					...response,
					...(failure === "wrong-root" ? { id: "BwgJ", rawId: Uint8Array.of(7, 8, 9).buffer } : {}),
					...(failure === "no-prf" ? { getClientExtensionResults: () => ({}) } : {}),
				} as PublicKeyCredential;
			});
			await expect(
				f.service()({
					options: { ...legacyOptions, signing: PasskeyWalletAlgorithm.MlDsa44, keySource: "prf" },
					policy,
					signal: controller.signal,
				}),
			).rejects.toThrow(
				failure === "abort"
					? "Closed"
					: failure === "no-prf"
						? "browser returned no PRF extension"
						: "does not match the wallet root",
			);
			expect(f.credentials.create).not.toHaveBeenCalled();
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			const retained = f.stored()!.ongoing!;
			expect(retained.publicKey).toEqual(historical!.ongoing!.publicKey);
			expect(retained.encryptedSecretKey).toEqual(historical!.ongoing!.encryptedSecretKey);
			expect(retained.protection).toEqual(historical!.ongoing!.protection);
			expect(retained.signerSecret).toEqual(historical!.ongoing!.signerSecret);
			expect(retained.options).toEqual(historical!.ongoing!.options);
		},
	);

	it("retains encrypted custody through uncertain enrollment and rejects a different reviewed source", async () => {
		const f = await fixture();
		const selected = {
			...legacyOptions,
			signing: PasskeyWalletAlgorithm.MlDsa44,
			keySource: "prf" as const,
		};
		await f.seedLegacy(selected);
		f.stop("unknown");
		await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
			"submission unknown",
		);
		const retained = structuredClone(f.stored());
		f.reconcile.mockResolvedValue("pending");
		await expect(
			f.service()({ options: { ...selected, keySource: "burner" }, policy, signal: signal() }),
		).rejects.toThrow("still needs confirmation");
		expect(f.stored()).toEqual(retained);
		expect(f.prfGet).not.toHaveBeenCalled();
		f.reconcile.mockResolvedValue("confirmed");
		await expect(
			f.service()({ options: { ...selected, keySource: "burner" }, policy, signal: signal() }),
		).rejects.toBeInstanceOf(AccountGrantReviewRequiredError);
		f.enroll();
		f.stop("none");
		const result = await f.service()({ options: selected, policy, signal: signal() });
		const completed = f.stored()!.completed[result.signerAddress]!;
		expect(completed.publicKey).toEqual(retained!.ongoing!.publicKey);
		expect(completed.encryptedSecretKey).toEqual(retained!.ongoing!.encryptedSecretKey);
		expect(completed.protection).toEqual(retained!.ongoing!.protection);
		expect(completed.signerSecret).toEqual(retained!.ongoing!.signerSecret);
		expect(completed.policy).toEqual(retained!.ongoing!.policy);
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
	});
});

describe("account program grant recovery", () => {
	it("rejects unsupported PRF when unlocking a saved encrypted delegate without replacing its key", async () => {
		const f = await fixture();
		await f.seedLegacy();
		const retained = structuredClone(f.stored());
		const assertion = f.prfGet.getMockImplementation()!;
		f.prfGet.mockImplementation(
			async (input) =>
				({
					...(await assertion(input)),
					getClientExtensionResults: () => ({}),
				}) as unknown as PublicKeyCredential,
		);
		f.create.mockImplementationOnce(async (input) => {
			await input.credential.signAssertion!(Uint8Array.of(7), input.signal);
			throw new Error("An unsupported PRF must not sign");
		});
		const keygen = vi.mocked(falcon512padded.keygen);
		keygen.mockClear();
		await expect(f.service()({ options: legacyOptions, policy, signal: signal() })).rejects.toThrow(
			"browser returned no PRF extension",
		);
		expect(keygen).not.toHaveBeenCalled();
		expect(f.prfGet).toHaveBeenCalledOnce();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.submissions).toHaveLength(0);
		expect(f.writes).toHaveLength(0);
		expect(f.stored()).toEqual(retained);
	});

	it.each([PasskeyWalletAlgorithm.Falcon512, PasskeyWalletAlgorithm.MlDsa44])(
		"resumes saved encrypted %s secrets through ongoing recovery and completion",
		async (signing) => {
			const f = await fixture();
			const selected = { ...legacyOptions, signing };
			await f.seedLegacy(selected);
			f.stop("activation");
			await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
				"Cancelled",
			);
			const retained = structuredClone(f.stored()!.ongoing!);
			expect(retained.secretKey).toBeUndefined();
			expect(retained.protection?.salt).toHaveLength(32);
			expect(retained.encryptedSecretKey?.iv).toHaveLength(12);
			expect(retained.encryptedSecretKey?.ciphertext).toHaveLength(
				signing === "falcon-512" ? 1297 : 2576,
			);
			f.stop("none");
			const result = await f.service()({ options: selected, policy, signal: signal() });
			const completed = f.stored()!.completed[result.signerAddress]!;
			expect(completed.encryptedSecretKey).toEqual(retained.encryptedSecretKey);
			expect(completed.protection).toEqual(retained.protection);
			expect(f.prfGet).toHaveBeenCalledOnce();
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			for (const write of f.writes) {
				for (const saved of [write.ongoing, ...Object.values(write.completed)]) {
					if (!saved) continue;
					expect(saved.secretKey).toBeUndefined();
					expect(saved.encryptedSecretKey?.ciphertext).toBeInstanceOf(Uint8Array);
				}
			}
		},
	);

	it("cannot decrypt a retained delegate under a changed pinned wallet domain", async () => {
		const f = await fixture();
		const selectedOptions = legacyOptions;
		await f.seedLegacy();
		f.stop("activation");
		await expect(
			f.service()({ options: selectedOptions, policy, signal: signal() }),
		).rejects.toThrow("Cancelled");
		// Model an already confirmed enrollment, with no unresolved transaction to clear.
		const state = f.stored()!;
		delete state.intent;
		state.ongoing!.enrollmentSignature = "enrollment";
		const originalDomain = f.binding.domain;
		const originalBinding = state.binding;
		const encrypted = structuredClone(state.ongoing!.encryptedSecretKey);
		f.binding.domain = base64(new Uint8Array(32).fill(9));
		// Even matching metadata cannot rebind ciphertext created for the old domain.
		state.binding = state.binding.replace(
			JSON.stringify(originalDomain),
			JSON.stringify(f.binding.domain),
		);
		const retained = structuredClone(state);
		f.stop("none");
		await expect(
			f.service()({ options: selectedOptions, policy, signal: signal() }),
		).rejects.toMatchObject({
			name: "OperationError",
		});
		expect(f.stored()).toEqual(retained);
		expect(f.stored()!.ongoing!.encryptedSecretKey).toEqual(encrypted);
		expect(f.submissions).toHaveLength(1);
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.credentials.get).toHaveBeenCalledOnce();
		// Restoring the original complete binding unlocks the same retained ciphertext.
		f.binding.domain = originalDomain;
		f.stored()!.binding = originalBinding;
		const result = await f.service()({ options: selectedOptions, policy, signal: signal() });
		expect(result.status).toBe("active");
		expect(f.stored()!.completed[result.signerAddress]!.encryptedSecretKey).toEqual(encrypted);
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.prfGet).toHaveBeenCalledTimes(2);
	});

	it("reconciles legacy plaintext software records without replacing or deleting their keys", async () => {
		const f = await fixture();
		f.stop("unknown");
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"submission unknown",
		);
		const legacy = f.stored()!.ongoing!;
		delete legacy.options.keySource;
		legacy.secretKey = new Uint8Array(1281).fill(31);
		delete legacy.protection;
		delete legacy.encryptedSecretKey;
		const retained = structuredClone(f.stored());
		const prfCount = f.prfGet.mock.calls.length;
		f.reconcile.mockResolvedValueOnce("pending");
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"still needs confirmation",
		);
		expect(f.stored()).toEqual(retained);
		f.reconcile.mockResolvedValue("confirmed");
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"older unencrypted signing data",
		);
		expect(f.stored()!.ongoing!.secretKey).toEqual(retained!.ongoing!.secretKey);
		expect(f.stored()!.ongoing!.signerSecret).toEqual(retained!.ongoing!.signerSecret);
		expect(f.stored()!.intent).toBeUndefined();
		expect(f.stored()!.ongoing!.enrollmentSignature).toBe("enrollment");
		expect(f.deps.createDelegate).toHaveBeenCalledOnce();
		expect(f.create).toHaveBeenCalledOnce();
		expect(f.submissions).toHaveLength(1);
		expect(f.prfGet).toHaveBeenCalledTimes(prfCount);
	});

	it.each(["expired", "revoked"] as const)(
		"archives a confirmed %s legacy plaintext grant after reconciling its intent",
		async (terminal) => {
			const f = await fixture();
			const result = await f.service()({ options, policy, signal: signal() });
			const state = f.stored()!;
			const legacy = state.completed[result.signerAddress]!;
			delete legacy.options.keySource;
			legacy.secretKey = new Uint8Array(1281).fill(31);
			delete legacy.protection;
			delete legacy.encryptedSecretKey;
			state.ongoing = legacy;
			delete state.completed[result.signerAddress];
			state.intent = intent("activateSigner", "uncertain");
			const retained = structuredClone(state);
			const snapshot = f.readSnapshot()!;
			f.snapshot({
				...snapshot,
				executable: false,
				chainTime: terminal === "expired" ? policy.validUntil : 10n,
				signer: { ...snapshot.signer, status: terminal === "revoked" ? "revoked" : "active" },
			});
			const prfCount = f.prfGet.mock.calls.length;
			f.reconcile.mockResolvedValueOnce("pending");
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
				"still needs confirmation",
			);
			expect(f.stored()).toEqual(retained);
			f.reconcile.mockResolvedValue("confirmed");
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
				`saved grant is ${terminal}`,
			);
			expect(f.stored()!.intent).toBeUndefined();
			expect(f.stored()!.ongoing).toBeUndefined();
			const archived = f.stored()!.completed[result.signerAddress]!;
			expect(archived.secretKey).toEqual(retained.ongoing!.secretKey);
			expect(archived.signerSecret).toEqual(retained.ongoing!.signerSecret);
			expect(archived.policy).toEqual(retained.ongoing!.policy);
			expect(f.create).toHaveBeenCalledOnce();
			expect(f.deps.createDelegate).toHaveBeenCalledOnce();
			expect(f.prfGet).toHaveBeenCalledTimes(prfCount);
			expect(f.submissions).toHaveLength(2);
		},
	);

	it("rejects a saved policy from an unsupported version before creating authority", async () => {
		const f = await fixture();
		const result = await f.service()({ options, policy, signal: signal() });
		const record = f.stored()!;
		const saved = record.completed[result.signerAddress]!;
		saved.policy[0] = 2;
		record.ongoing = saved;
		delete record.completed[result.signerAddress];
		const before = structuredClone(record);
		vi.mocked(f.deps.createDelegate).mockClear();
		f.create.mockClear();
		f.credentials.get.mockClear();
		f.credentials.create.mockClear();
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow();
		expect(f.stored()).toEqual(before);
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.create).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
	});

	it.each([{ programAddress: address(9) }, { genesisHash: address(10) }])(
		"rejects a wallet outside the configured Localnet deployment: %o",
		async (override) => {
			const f = await fixture();
			f.deps.fetch = vi.fn(async () =>
				Response.json({
					rpcPath: "/__vegakey/localnet/rpc",
					programAddress: f.binding.programAddress,
					genesisHash: f.binding.genesisHash,
					...override,
				}),
			);
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
				"Localnet must match your account wallet’s offline program deployment.",
			);
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			expect(f.deps.fetch).toHaveBeenCalledOnce();
			expect(f.deps.createClient).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
			expect(f.writes).toHaveLength(0);
		},
	);

	it("preloads the exact unfinished review without signing, submitting or changing storage", async () => {
		const f = await fixture();
		f.credentials.get.mockRejectedValueOnce(new DOMException("Root cancelled", "AbortError"));
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"Root cancelled",
		);
		const retained = structuredClone(f.stored());
		const read = vi.spyOn(f.deps.store, "read");
		const review = await loadAccountProgramGrantReview(
			{
				wallet: f.binding,
				identity: { id: "account-a", email: null, name: "Account" },
				network: "localnet",
				origin,
				signal: signal(),
			},
			f.deps.store,
		);
		expect(read).toHaveBeenCalledWith(
			JSON.stringify([
				origin,
				"account-a",
				f.binding.genesisHash,
				f.binding.programAddress,
				f.binding.walletAddress,
			]),
		);
		expect(review?.policy).toEqual(policy);
		expect(review?.options).toEqual(options);
		expect(f.stored()).toEqual(retained);
		expect(f.create).toHaveBeenCalledOnce();
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.deps.createDelegate).toHaveBeenCalledOnce();
	});

	it.each(["transaction-count", "program-scope", "full-control"])(
		"rejects the persisted unsupported %s option without rewriting saved bytes",
		async (permission) => {
			const f = await fixture();
			f.credentials.get.mockRejectedValueOnce(new DOMException("Root cancelled", "AbortError"));
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
				"Root cancelled",
			);
			const saved = structuredClone(f.stored()!);
			saved.ongoing!.options = { ...options, permission } as PlaygroundGrantOptions;
			await f.deps.store.write("scope", saved);
			const writes = f.writes.length;
			await expect(
				loadAccountProgramGrantReview(
					{
						wallet: f.binding,
						identity: { id: "account-a", email: null, name: "Account" },
						network: "localnet",
						origin,
						signal: signal(),
					},
					f.deps.store,
				),
			).rejects.toThrow("supported grant options");
			expect(f.stored()).toEqual(saved);
			expect(f.writes).toHaveLength(writes);
			expect(f.create).toHaveBeenCalledOnce();
			expect(f.credentials.get).toHaveBeenCalledOnce();
		},
	);

	it("does not preload a different account or changed immutable wallet binding", async () => {
		const f = await fixture();
		f.credentials.get.mockRejectedValueOnce(new DOMException("Root cancelled", "AbortError"));
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"Root cancelled",
		);
		const input = {
			wallet: f.binding,
			identity: { id: "account-a", email: null, name: "Account" },
			network: "localnet",
			origin,
			signal: signal(),
		};
		await expect(
			loadAccountProgramGrantReview(
				{
					...input,
					identity: { ...input.identity, id: "account-b" },
				},
				f.deps.store,
			),
		).rejects.toThrow("changed");
		await expect(
			loadAccountProgramGrantReview(
				{
					...input,
					wallet: { ...input.wallet, passkeyId: "replacement" },
				},
				f.deps.store,
			),
		).rejects.toThrow("changed");
	});

	it.each([PasskeyWalletAlgorithm.Falcon512, PasskeyWalletAlgorithm.Winternitz])(
		"archives an expired %s delegate after root cancellation before any on-chain policy exists",
		async (algorithm) => {
			const f = await fixture();
			const records = new Map<string, EncryptedDelegateSecret>();
			if (algorithm === PasskeyWalletAlgorithm.Winternitz)
				f.deps.winternitz = {
					store: {
						read: async (id) => structuredClone(records.get(id) ?? null),
						create: async (id, record) => {
							records.set(id, structuredClone(record));
						},
						write: async (id, record) => {
							records.set(id, structuredClone(record));
						},
					},
					lock: async (_name, _signal, action) => action(),
				};
			const selectedOptions = { ...legacyOptions, signing: algorithm };
			await f.seedLegacy(selectedOptions);
			f.credentials.get.mockRejectedValueOnce(new DOMException("Root cancelled", "AbortError"));
			await expect(
				f.service()({ options: selectedOptions, policy, signal: signal() }),
			).rejects.toThrow("Root cancelled");
			const retained = structuredClone(f.stored()!.ongoing!);
			const journal = structuredClone(records.get(retained.winternitzKeyHandle ?? ""));
			expect(f.stored()?.intent).toBeUndefined();
			expect(f.readSnapshot()).toBeNull();
			f.clock(policy.validUntil);
			await expect(
				f.service()({ options: selectedOptions, policy, signal: signal() }),
			).rejects.toThrow("saved grant is expired. Close this review");
			expect(f.stored()?.ongoing).toBeUndefined();
			const archived = Object.values(f.stored()!.completed)[0]!;
			expect(archived.policy).toEqual(retained.policy);
			expect(archived.signerSecret).toEqual(retained.signerSecret);
			expect(archived.encryptedSecretKey).toEqual(retained.encryptedSecretKey);
			expect(archived.winternitzKeyHandle).toBe(retained.winternitzKeyHandle);
			expect(records.get(retained.winternitzKeyHandle ?? "")).toEqual(journal);
			expect(f.create).toHaveBeenCalledOnce();
			expect(f.credentials.get).toHaveBeenCalledOnce();
		},
	);

	it("archives an expired prepared ML-DSA delegate only after the preparation intent reconciles", async () => {
		const f = await fixture();
		f.create.mockImplementationOnce(async () => {
			await f.clientOptions().beforeTransactionSubmit!(intent("prepareSigner", "preparation"));
			throw new DOMException("Root cancelled", "AbortError");
		});
		const selected = { ...options, signing: PasskeyWalletAlgorithm.MlDsa44 };
		await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
			"Root cancelled",
		);
		const retained = structuredClone(f.stored()!);
		expect(retained.intent?.kind).toBe("prepareSigner");
		f.clock(policy.validUntil);
		f.reconcile.mockResolvedValueOnce("pending");
		await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
			"still needs confirmation",
		);
		expect(f.stored()).toEqual(retained);
		await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
			"saved grant is expired. Close this review",
		);
		expect(f.stored()?.ongoing).toBeUndefined();
		expect(f.stored()?.intent).toBeUndefined();
		expect(Object.values(f.stored()!.completed)[0]!.encryptedSecretKey).toEqual(
			retained.ongoing!.encryptedSecretKey,
		);
		expect(f.create).toHaveBeenCalledOnce();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});

	it("retains an absent-policy delegate when its expiry Clock cannot be verified", async () => {
		const f = await fixture();
		f.credentials.get.mockRejectedValueOnce(new DOMException("Root cancelled", "AbortError"));
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"Root cancelled",
		);
		const retained = structuredClone(f.stored());
		const connection = f.deps.connection;
		f.deps.connection = (url, requestSignal) => ({
			...connection(url, requestSignal),
			getAccountInfo: async () => ({
				...clockAccount(policy.validUntil)!,
				owner: new PublicKey(address(9)),
			}),
		});
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("Clock");
		expect(f.stored()).toEqual(retained);
		expect(f.create).toHaveBeenCalledOnce();
	});

	it.each(["expired", "revoked", "exhausted", "pending-expired"] as const)(
		"archives confirmed terminal recovery %s without approving or losing its key",
		async (terminal) => {
			const f = await fixture();
			f.reconcile.mockImplementation(async (input?: { signature: string }) =>
				input?.signature === "activation" ? "pending" : "confirmed",
			);
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
				"still needs confirmation",
			);
			const saved = structuredClone(f.stored()!.ongoing!);
			const snapshot = f.readSnapshot()!;
			const signerAddress = snapshot.signer.signerAddress;
			const chainTime = terminal.includes("expired") ? policy.validUntil : 10n;
			f.snapshot({
				...snapshot,
				executable: false,
				chainTime,
				signer: {
					...snapshot.signer,
					status:
						terminal === "revoked"
							? "revoked"
							: terminal === "pending-expired"
								? "pending"
								: "active",
				},
				permission: {
					...snapshot.permission,
					status: terminal === "revoked" ? "revoked" : "active",
					remainingTransactions: terminal === "exhausted" ? 0n : 10n,
				},
			});
			f.reconcile.mockResolvedValue("confirmed");
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
				/saved grant is .*Close this review/,
			);
			expect(f.stored()?.ongoing).toBeUndefined();
			expect(f.stored()?.intent).toBeUndefined();
			expect(f.stored()!.completed[signerAddress]!.signerSecret).toEqual(saved.signerSecret);
			expect(f.stored()!.completed[signerAddress]!.encryptedSecretKey).toEqual(
				saved.encryptedSecretKey,
			);
			expect(f.stored()!.completed[signerAddress]!.policy).toEqual(saved.policy);
			expect(f.create).toHaveBeenCalledOnce();
			expect(f.credentials.get).toHaveBeenCalledOnce();
			f.clock(chainTime + 1n);
			const next = await f.service()({
				options,
				policy: { ...policy, validFrom: chainTime + 1n, validUntil: chainTime + 3601n },
				signal: signal(),
			});
			expect(next.signerAddress).not.toBe(signerAddress);
			expect(f.stored()!.completed[signerAddress]!.signerSecret).toEqual(saved.signerSecret);
		},
	);

	it("never archives an expired snapshot while its activation intent remains uncertain", async () => {
		const f = await fixture();
		f.reconcile.mockImplementation(async (input?: { signature: string }) =>
			input?.signature === "activation" ? "pending" : "confirmed",
		);
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"still needs confirmation",
		);
		const snapshot = f.readSnapshot()!;
		f.snapshot({ ...snapshot, chainTime: policy.validUntil, executable: false });
		const retained = structuredClone(f.stored());
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"still needs confirmation",
		);
		expect(f.stored()).toEqual(retained);
		expect(f.create).toHaveBeenCalledOnce();
	});

	it("retains terminal-looking records whose immutable key or policy does not match", async () => {
		for (const mismatch of ["key", "policy"] as const) {
			const f = await fixture();
			f.reconcile.mockImplementation(async (input?: { signature: string }) =>
				input?.signature === "activation" ? "pending" : "confirmed",
			);
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
				"still needs confirmation",
			);
			const snapshot = f.readSnapshot()!;
			f.snapshot({
				...snapshot,
				chainTime: policy.validUntil,
				executable: false,
				signer: {
					...snapshot.signer,
					keyIdentity:
						mismatch === "key"
							? new Uint8Array(snapshot.signer.keyIdentity.length)
							: snapshot.signer.keyIdentity,
				},
				permission: {
					...snapshot.permission,
					policyHash: mismatch === "policy" ? new Uint8Array(32) : snapshot.permission.policyHash,
				},
			});
			f.reconcile.mockResolvedValue("confirmed");
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow();
			expect(f.stored()?.ongoing).toBeDefined();
			expect(Object.keys(f.stored()!.completed)).toHaveLength(0);
		}
	});

	it.each([
		{ label: "lagging", chainTime: 10n, requestedFrom: 2000n, requestedUntil: 5600n },
		{ label: "ahead", chainTime: 4000n, requestedFrom: 10n, requestedUntil: 3610n },
	])(
		"requires review of the $label chain clock before generating or saving authority",
		async ({ chainTime, requestedFrom, requestedUntil }) => {
			const f = await fixture();
			f.clock(chainTime);
			const original = { ...policy, validFrom: requestedFrom, validUntil: requestedUntil };
			const review: unknown = await f
				.service()({ options, policy: original, signal: signal() })
				.catch((error: unknown) => error);
			expect(review).toBeInstanceOf(AccountGrantReviewRequiredError);
			if (!(review instanceof AccountGrantReviewRequiredError))
				throw new Error("Expected chain-time review");
			expect(review.reason).toBe("chain-time");
			expect(review.options).toEqual(options);
			expect(review.policy.validFrom).toBe(chainTime);
			expect(review.policy.validUntil).toBe(chainTime + requestedUntil - requestedFrom);
			expect(review.policy.maxTransactions).toBe(policy.maxTransactions);
			expect(f.stored()).toBeNull();
			expect(f.writes).toHaveLength(0);
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			expect(f.deps.createClient).not.toHaveBeenCalled();
			expect(f.stored()?.payerSecret).toBeUndefined();
			expect(f.credentials.get).not.toHaveBeenCalled();
			expect(f.credentials.create).not.toHaveBeenCalled();
			const result = await f.service()({ options, policy: review.policy, signal: signal() });
			expect(result.status).toBe("active");
			expect(result.policy.validFrom).toBe(chainTime);
			expect(f.deps.createDelegate).toHaveBeenCalledOnce();
		},
	);

	it.each(["owner", "size", "negative", "zero", "executable"] as const)(
		"rejects an invalid finalized Clock %s before generating authority",
		async (invalid) => {
			const f = await fixture();
			const original = clockAccount(invalid === "negative" ? -1n : invalid === "zero" ? 0n : 10n)!;
			const account = {
				...original,
				...(invalid === "owner" ? { owner: new PublicKey(address(9)) } : {}),
				...(invalid === "size" ? { data: new Uint8Array(39) } : {}),
				...(invalid === "executable" ? { executable: true } : {}),
			};
			const getAccountInfo = vi.fn(async () => account);
			const connection = f.deps.connection;
			f.deps.connection = (url, requestSignal) => ({
				...connection(url, requestSignal),
				getAccountInfo,
			});
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("Clock");
			expect(getAccountInfo).toHaveBeenCalledWith(expect.any(PublicKey), {
				commitment: "finalized",
			});
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			expect(f.stored()).toBeNull();
			expect(f.create).not.toHaveBeenCalled();
		},
	);

	it("connects an unbound account only during explicit grant approval", async () => {
		const f = await fixture();
		vi.mocked(f.deps.getWallet).mockResolvedValueOnce(null);
		f.deps.connectWallet = vi.fn(async () => f.binding);
		await f.service()({ options, policy, signal: signal() });
		expect(f.deps.connectWallet).toHaveBeenCalledExactlyOnceWith({
			expectedIdentity: { id: "account-a", email: null, name: "Account" },
			expectedNetwork: "localnet",
			signal: expect.any(AbortSignal),
		});
	});

	it("rejects another account's wallet returned by connection", async () => {
		const f = await fixture();
		vi.mocked(f.deps.getWallet).mockResolvedValueOnce(null);
		f.deps.connectWallet = vi.fn(async () => ({ ...f.binding, accountId: "account-b" }));
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("changed");
		expectNoAuthority(f);
	});

	it("uses the deployment's funded sponsor across grants without browser funding", async () => {
		const f = await fixture();
		const rpc = f.deps.connection("", signal());
		f.deps.connection = () => rpc;
		const approve = f.service();
		await approve({ options, policy, signal: signal() });
		expect(f.clientOptions().sponsor?.address).toBe(address(8));
		expect(f.clientOptions().payer).toBeUndefined();
		expect(f.stored()?.payerSecret).toBeUndefined();
		expect(f.stored()?.funding).toBeUndefined();
		expect(f.deps.createSponsor).toHaveBeenCalledWith({
			url: `${origin}/__vegakey/localnet/sponsorship`,
			expectedAccountId: "account-a",
			walletAddress: f.binding.walletAddress,
			signal: expect.any(AbortSignal),
		});
		f.clock(20n);
		await approve({
			options,
			policy: { ...policy, validFrom: 20n, validUntil: 3620n },
			signal: signal(),
		});
		expect(f.clientOptions().sponsor?.address).toBe(address(8));
		expect(rpc.getBalance).not.toHaveBeenCalled();
		expect(rpc.requestAirdrop).not.toHaveBeenCalled();
	});

	it("fails without prompting or falling back to a browser faucet when sponsorship is unavailable", async () => {
		const f = await fixture();
		const rpc = f.deps.connection("", signal());
		f.deps.connection = () => rpc;
		f.deps.createSponsor = vi.fn(async () => {
			throw new Error("Deployment fee payer unavailable");
		});
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"fee payer unavailable",
		);
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(rpc.requestAirdrop).not.toHaveBeenCalled();
		expect(f.submissions).toHaveLength(0);
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.stored()).toBeNull();
	});

	it("creates a Devnet grant through production sponsor discovery before generating delegate custody", async () => {
		const f = await fixture();
		f.deps.network = "devnet";
		Object.assign(f.binding, {
			network: "devnet",
			genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		});
		const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			const envelope = JSON.parse(String(init?.body));
			expect(envelope).toEqual({
				jsonrpc: "2.0",
				id: 1,
				method: "getPayerSigner",
				params: [],
				expectedAccountId: "account-a",
				walletAddress: f.binding.walletAddress,
			});
			return Response.json({
				jsonrpc: "2.0",
				id: envelope.id,
				result: { signer_address: address(8), payment_address: address(8) },
			});
		});
		f.deps.createSponsor = (input) =>
			createAccountSponsorshipProxy(input, {
				network: "devnet",
				origin,
				fetch: createPlaygroundWalletFetch(fetcher, "devnet"),
			});
		const result = await f.service()({ options, policy, signal: signal() });
		expect(result.status).toBe("active");
		expect(fetcher).toHaveBeenCalledOnce();
		expect(fetcher.mock.calls[0]![0]).toBe("/api/v1/account/wallet/sponsorship?network=devnet");
		expect(f.clientOptions().sponsor?.address).toBe(address(8));
		expect(f.deps.fetch).not.toHaveBeenCalled();
	});

	it("cancels after Devnet sponsor discovery before creating delegate custody", async () => {
		const f = await fixture();
		f.deps.network = "devnet";
		Object.assign(f.binding, {
			network: "devnet",
			genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		});
		const controller = new AbortController();
		f.deps.createSponsor = vi.fn(async () => {
			controller.abort(new Error("Cancelled"));
			return { address: address(8), signTransaction: vi.fn() };
		});
		await expect(f.service()({ options, policy, signal: controller.signal })).rejects.toThrow(
			"Cancelled",
		);
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.stored()).toBeNull();
		expect(f.deps.createSponsor).toHaveBeenCalledOnce();
	});

	it.each([429, 503])(
		"stops Devnet sponsor HTTP %s before keys and sends discovery only once",
		async (status) => {
			const f = await fixture();
			f.deps.network = "devnet";
			Object.assign(f.binding, {
				network: "devnet",
				genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
			});
			const fetcher = vi.fn(async () => new Response(null, { status }));
			f.deps.createSponsor = (input) =>
				createAccountSponsorshipProxy(input, {
					network: "devnet",
					origin,
					fetch: createPlaygroundWalletFetch(fetcher, "devnet"),
				});
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
				String(status),
			);
			expect(fetcher).toHaveBeenCalledOnce();
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
			expect(f.stored()).toBeNull();
			expect(f.submissions).toHaveLength(0);
		},
	);

	it("rejects account changes during Devnet sponsor discovery before keys", async () => {
		const f = await fixture();
		f.deps.network = "devnet";
		Object.assign(f.binding, {
			network: "devnet",
			genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		});
		f.deps.createSponsor = vi.fn(async () => {
			f.switchIdentity();
			return { address: address(8), signTransaction: vi.fn() };
		});
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("changed");
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.stored()).toBeNull();
	});

	it("resumes an older browser-paid request using the deployment sponsor without reading its payer key", async () => {
		const f = await fixture();
		f.credentials.get.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("Cancelled");
		const retained = structuredClone(f.stored()!);
		// Intentionally unusable: recovery should reconcile the saved intent, never sign with this key.
		retained.payerSecret = Uint8Array.of(1);
		retained.funding = {};
		await f.deps.store.write("", retained);
		const rpc = f.deps.connection("", signal());
		f.deps.connection = () => rpc;
		expect((await f.service()({ options, policy, signal: signal() })).status).toBe("active");
		expect(f.clientOptions().sponsor?.address).toBe(address(8));
		expect(rpc.requestAirdrop).not.toHaveBeenCalled();
		expect(f.create.mock.calls[1]![0].signer.secretKey).toEqual(retained.ongoing!.signerSecret);
	});

	it("uses the native account root, persists keys before broadcast and confirms active state", async () => {
		const f = await fixture();
		const result = await f.service()({ options, policy, signal: signal() });
		expect(result.status).toBe("active");
		expect(result.enrollmentSignature).toBe("enrollment");
		expect(f.clientOptions().algorithm).toBe("es256");
		expect(f.clientOptions().transactionVersion).toBe(1);
		expect(f.clientOptions().sponsor?.address).toBe(address(8));
		expect(f.clientOptions().payer).toBeUndefined();
		expect(f.clientOptions().wallet).toBeInstanceOf(PublicKey);
		expect(f.clientOptions().signAssertion).toBeUndefined();
		expect(f.create.mock.calls[0]![0].algorithm).toBe("falcon-512");
		expect(f.create.mock.calls[0]![0].credential.requestAssertion).toBeUndefined();
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.client.getPermissionGrant).toHaveBeenCalledTimes(2);
		expect(f.stored()?.intent).toBeUndefined();
		expect(f.stored()?.ongoing).toBeUndefined();
		expect(Object.values(f.stored()!.completed)).toHaveLength(1);
		await f.service()({ options, policy, signal: signal() });
		expect(f.create).toHaveBeenCalledOnce();
		expect(f.deps.createDelegate).toHaveBeenCalledOnce();
	});

	it("retains the exact delegate and original policy after root confirmation then activation abort", async () => {
		const f = await fixture();
		f.stop("activation");
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("Cancelled");
		const retained = structuredClone(f.stored()!.ongoing!);
		expect(f.stored()?.intent?.signature).toBe("enrollment");
		f.stop("none");
		await expect(
			f.service()({
				options,
				policy: { ...policy, validFrom: 20n, validUntil: 3620n },
				signal: signal(),
			}),
		).rejects.toBeInstanceOf(AccountGrantReviewRequiredError);
		expect(f.create).toHaveBeenCalledOnce();
		const result = await f.service()({ options, policy, signal: signal() });
		expect(f.deps.createDelegate).toHaveBeenCalledOnce();
		expect(f.create.mock.calls[1]![0].signer.secretKey).toEqual(retained.signerSecret);
		expect(f.create.mock.calls[1]![0].publicKey).toEqual(retained.publicKey);
		expect(result.policy.validFrom).toBe(10n);
		expect(result.policy.validUntil).toBe(3610n);
		expect(f.credentials.get).toHaveBeenCalledOnce();
	});

	it("creates multiple same-scope grants for distinct reviewed policies and retains every key", async () => {
		const f = await fixture();
		const first = await f.service()({ options, policy, signal: signal() });
		const firstSaved = structuredClone(f.stored()!.completed[first.signerAddress]);
		const secondPolicy = { ...policy, validFrom: 20n, validUntil: 3620n };
		f.clock(20n);
		const second = await f.service()({ options, policy: secondPolicy, signal: signal() });
		expect(second.signerAddress).not.toBe(first.signerAddress);
		expect(f.stored()!.completed[first.signerAddress]).toEqual(firstSaved);
		expect(Object.keys(f.stored()!.completed)).toHaveLength(2);
		await f.service()({ options, policy: secondPolicy, signal: signal() });
		expect(f.create).toHaveBeenCalledTimes(2);
		expect(f.deps.createDelegate).toHaveBeenCalledTimes(2);
	});

	it.each([PasskeyWalletAlgorithm.Es256, PasskeyWalletAlgorithm.MlDsa44])(
		"retains native %s credentials across uncertain enrollment without new custody",
		async (signing) => {
			const f = await fixture();
			const selected = { ...legacyOptions, signing };
			if (signing === "es256") await nativeDelegate(f);
			else await f.seedLegacy(selected, policy, true);
			f.stop("unknown");
			await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
				"submission unknown",
			);
			const retained = structuredClone(f.stored());
			f.reconcile.mockResolvedValue("pending");
			await expect(
				f.service()({
					options: { ...selected, signing: PasskeyWalletAlgorithm.MlDsa44, keySource: "prf" },
					policy,
					signal: signal(),
				}),
			).rejects.toThrow("still needs confirmation");
			expect(f.stored()).toEqual(retained);
			f.reconcile.mockResolvedValue("confirmed");
			await expect(
				f.service()({
					options: { ...selected, signing: PasskeyWalletAlgorithm.MlDsa44, keySource: "prf" },
					policy,
					signal: signal(),
				}),
			).rejects.toBeInstanceOf(AccountGrantReviewRequiredError);
			f.enroll();
			f.stop("none");
			const result = await f.service()({ options: selected, policy, signal: signal() });
			const completed = f.stored()!.completed[result.signerAddress]!;
			expect(completed.credentialId).toBe(retained!.ongoing!.credentialId);
			expect(completed.publicKey).toEqual(retained!.ongoing!.publicKey);
			expect(completed.signerSecret).toEqual(retained!.ongoing!.signerSecret);
			expect(completed.policy).toEqual(retained!.ongoing!.policy);
			expect(completed.options).toEqual(selected);
			expect(f.create.mock.calls.at(-1)![0].credential.signAssertion).toBeUndefined();
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			expect(f.credentials.create).not.toHaveBeenCalled();
			expect(f.prfGet).not.toHaveBeenCalled();
		},
	);

	it("retains a real native ES256 delegate through activation cancellation and reload", async () => {
		const f = await fixture();
		await nativeDelegate(f);
		const nativeOptions = browserOptions;
		f.stop("activation");
		await expect(f.service()({ options: nativeOptions, policy, signal: signal() })).rejects.toThrow(
			"Cancelled",
		);
		const saved = structuredClone(f.stored()!.ongoing!);
		expect(saved.credentialId).toBe("BAUG");
		expect(saved.secretKey).toBeUndefined();
		f.stop("none");
		f.credentials.get.mockResolvedValueOnce({
			type: "public-key",
			id: "BAUG",
			rawId: Uint8Array.of(4, 5, 6).buffer,
			response: f.nativeBytes,
		} as unknown as PublicKeyCredential);
		await f.service()({ options: nativeOptions, policy, signal: signal() });
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.create.mock.calls[1]![0].publicKey).toEqual(saved.publicKey);
		expect(f.create.mock.calls[1]![0].credential.signAssertion).toBeUndefined();
		expect(f.credentials.get).toHaveBeenCalledTimes(2);
	});

	it("advances confirmed ML-DSA preparation and enrollment through the guards to finalized activation", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.Es256, true);
		observeConfirmation(f, (signature) => signature === "activation");
		const selected = { ...legacyOptions, signing: PasskeyWalletAlgorithm.MlDsa44 };
		await f.seedLegacy(selected, policy, true);
		const result = await f.service()({ options: selected, policy, signal: signal() });
		expect(result.status).toBe("active");
		expect(f.submissions.map(({ kind }) => kind)).toEqual([
			"prepareSigner",
			"enrollScopedSigner",
			"activateSigner",
		]);
		expect(
			f.reconcile.mock.calls.map(([input]) => [input.signature, input.requiredCommitment]),
		).toEqual([
			["preparation", "confirmed"],
			["enrollment", "confirmed"],
			["activation", "finalized"],
		]);
		expect(f.credentials.get).toHaveBeenCalledTimes(2);
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
	});

	it("resumes a retained confirmed enrollment with the same delegate and original policy after reload", async () => {
		const f = await fixture();
		const selected = { ...legacyOptions, signing: PasskeyWalletAlgorithm.MlDsa44 };
		await f.seedLegacy(selected, policy, true);
		f.stop("unknown");
		await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
			"submission unknown",
		);
		const retained = structuredClone(f.stored()!);
		f.enroll();
		f.stop("none");
		observeConfirmation(f, (signature) => signature === "activation");
		const result = await f.service()({ options: selected, policy, signal: signal() });
		expect(result.enrollmentSignature).toBe("enrollment");
		expect(f.reconcile.mock.calls[0]![0]).toMatchObject({
			signature: retained.intent!.signature,
			lastValidBlockHeight: retained.intent!.lastValidBlockHeight,
			requiredCommitment: "confirmed",
		});
		expect(f.submissions.map(({ kind }) => kind)).toEqual(["enrollScopedSigner", "activateSigner"]);
		const completed = Object.values(f.stored()!.completed)[0]!;
		expect(completed.signerSecret).toEqual(retained.ongoing!.signerSecret);
		expect(completed.encryptedSecretKey).toEqual(retained.ongoing!.encryptedSecretKey);
		expect(completed.publicKey).toEqual(retained.ongoing!.publicKey);
		expect(completed.policy).toEqual(retained.ongoing!.policy);
		expect(completed.credentialId).toEqual(retained.ongoing!.credentialId);
		expect(completed.encryptedSecretKey).toBeUndefined();
		expect(f.credentials.get).toHaveBeenCalledTimes(2);
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
	});

	it("keeps a merely confirmed activation unresolved until finality without submitting it again", async () => {
		const f = await fixture();
		let finalized = false;
		observeConfirmation(f, () => finalized);
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"still needs confirmation",
		);
		const retained = structuredClone(f.stored()!);
		expect(retained.intent).toMatchObject({
			kind: "activateSigner",
			requiredCommitment: "finalized",
		});
		expect(retained.ongoing).toBeDefined();
		expect(retained.completed).toEqual({});
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"still needs confirmation",
		);
		expect(f.stored()).toEqual(retained);
		finalized = true;
		const result = await f.service()({ options, policy, signal: signal() });
		expect(result.activationSignature).toBe("activation");
		expect(f.create).toHaveBeenCalledOnce();
		expect(f.submissions).toHaveLength(2);
		expect(f.reconcile.mock.calls.at(-1)![0].requiredCommitment).toBe("finalized");
	});

	it("retains finalized recovery for legacy enrollment intents without commitment metadata", async () => {
		const f = await fixture();
		f.stop("unknown");
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"submission unknown",
		);
		const legacy = structuredClone(f.stored()!);
		const { requiredCommitment: _commitment, ...intentWithoutCommitment } = legacy.intent!;
		legacy.intent = intentWithoutCommitment as PasskeyWalletTransactionIntent;
		await f.deps.store.write("unused-fixture-scope", legacy);
		f.enroll();
		f.stop("none");
		let finalized = false;
		observeConfirmation(f, () => finalized);
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"still needs confirmation",
		);
		expect(f.reconcile.mock.calls[0]![0].requiredCommitment).toBeUndefined();
		expect(f.stored()).toEqual(legacy);
		expect(f.create).toHaveBeenCalledOnce();
		finalized = true;
		const result = await f.service()({ options, policy, signal: signal() });
		expect(result.status).toBe("active");
		expect(f.submissions.map(({ kind }) => kind)).toEqual(["enrollScopedSigner", "activateSigner"]);
		expect(f.deps.createDelegate).toHaveBeenCalledOnce();
	});

	it.each([PasskeyWalletAlgorithm.Falcon512, PasskeyWalletAlgorithm.MlDsa44])(
		"reconciles uncertain %s enrollment with the exact saved custody, key, policy and signer",
		async (signing) => {
			const f = await fixture();
			const selectedOptions = { ...legacyOptions, signing, keySource: "burner" as const };
			f.stop("unknown");
			await expect(
				f.service()({ options: selectedOptions, policy, signal: signal() }),
			).rejects.toThrow("submission unknown");
			const retained = structuredClone(f.stored());
			f.reconcile.mockResolvedValue("pending");
			await expect(
				f.service()({
					options: {
						...selectedOptions,
						signing:
							signing === "falcon-512"
								? PasskeyWalletAlgorithm.MlDsa44
								: PasskeyWalletAlgorithm.Falcon512,
					},
					policy,
					signal: signal(),
				}),
			).rejects.toThrow("still needs confirmation");
			expect(f.stored()).toEqual(retained);
			expect(f.create).toHaveBeenCalledOnce();
			f.reconcile.mockRejectedValueOnce(new Error("history unavailable"));
			await expect(
				f.service()({ options: selectedOptions, policy, signal: signal() }),
			).rejects.toThrow("history unavailable");
			expect(f.stored()).toEqual(retained);
			f.reconcile.mockResolvedValue("confirmed");
			await expect(
				f.service()({ options: { ...legacyOptions, signing }, policy, signal: signal() }),
			).rejects.toBeInstanceOf(AccountGrantReviewRequiredError);
			expect(f.stored()!.ongoing!.secretKey).toEqual(retained!.ongoing!.secretKey);
			expect(f.create).toHaveBeenCalledOnce();
			expect(f.deps.createDelegate).toHaveBeenCalledOnce();
			f.enroll();
			f.stop("none");
			const result = await f.service()({ options: selectedOptions, policy, signal: signal() });
			const completed = f.stored()!.completed[result.signerAddress]!;
			expect(completed.options).toEqual(retained!.ongoing!.options);
			expect(completed.secretKey).toEqual(retained!.ongoing!.secretKey);
			expect(completed.publicKey).toEqual(retained!.ongoing!.publicKey);
			expect(completed.policy).toEqual(retained!.ongoing!.policy);
			expect(f.create.mock.calls[1]![0].publicKey).toEqual(retained!.ongoing!.publicKey);
			expect(
				(await compilePasskeyWalletPermissionPolicy(f.create.mock.calls[1]![0].policy)).bytes,
			).toEqual(retained!.ongoing!.policy);
			expect(f.prfGet).not.toHaveBeenCalled();
			expect(f.create.mock.calls[1]![0].signer.secretKey).toEqual(retained!.ongoing!.signerSecret);
			expect(f.deps.createDelegate).toHaveBeenCalledOnce();
		},
	);

	it("keeps activation uncertainty and never returns an unconfirmed active result", async () => {
		const f = await fixture();
		f.client.getPermissionGrant = vi.fn(async () => null);
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"not confirmed active",
		);
		expect(f.stored()?.ongoing).toBeDefined();
		expect(Object.values(f.stored()!.completed)).toHaveLength(0);
	});

	it("reconciles an uncertain activation before reading active state without creating another authority", async () => {
		const f = await fixture();
		f.reconcile.mockImplementation(async (input?: { signature: string }) =>
			input?.signature === "activation" ? "pending" : "confirmed",
		);
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"still needs confirmation",
		);
		const retained = structuredClone(f.stored()!.ongoing!);
		expect(f.stored()?.intent?.signature).toBe("activation");
		f.reconcile.mockResolvedValue("confirmed");
		const result = await f.service()({ options, policy, signal: signal() });
		expect(result.status).toBe("active");
		expect(f.create).toHaveBeenCalledOnce();
		expect(Object.values(f.stored()!.completed)[0]!.signerSecret).toEqual(retained.signerSecret);
		expect(result.activationSignature).toBe("activation");
	});

	it("keeps a native ML-DSA root separate from a native ML-DSA delegate without PRF", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.MlDsa44);
		const selected = { ...legacyOptions, signing: PasskeyWalletAlgorithm.MlDsa44 };
		await f.seedLegacy(selected, policy, true);
		await f.service()({
			options: selected,
			policy,
			signal: signal(),
		});
		expect(f.clientOptions().algorithm).toBe("ml-dsa-44");
		expect(f.clientOptions().requestAssertion).toBeTypeOf("function");
		expect(f.clientOptions().signAssertion).toBeUndefined();
		expect(f.create.mock.calls[0]![0].credential.signAssertion).toBeUndefined();
		expect(f.create.mock.calls[0]![0].credential.requestAssertion).toBeTypeOf("function");
		expect(f.credentials.get).toHaveBeenCalledTimes(2);
		expect(
			f.credentials.get.mock.calls.map(([request]) =>
				Array.from(new Uint8Array(request!.publicKey!.allowCredentials![0]!.id as ArrayBuffer)),
			),
		).toEqual([
			[1, 2, 3],
			[7, 8, 9],
		]);
		expect(f.prfGet).not.toHaveBeenCalled();
	});

	it.each(["retained-policy", "closed-policy"] as const)(
		"waits for finalized Winternitz enrollment and recovers a revoked %s with the native root",
		async (recovery) => {
			const f = await fixture();
			const records = new Map<string, EncryptedDelegateSecret>();
			const durable: ProtectedWinternitzStore = {
				read: async (id) => structuredClone(records.get(id) ?? null),
				create: async (id, value) => {
					records.set(id, structuredClone(value));
				},
				write: async (id, value) => {
					records.set(id, structuredClone(value));
				},
			};
			f.deps.winternitz = { store: durable, lock: async (_name, _signal, action) => action() };
			const parentData = new Uint8Array(
				getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Es256).accountSize,
			);
			parentData.set(new TextEncoder().encode("VGWAL001"));
			parentData[9] = 3;
			parentData[11] = 1;
			parentData[12] = 1;
			parentData[13] = 1;
			new DataView(parentData.buffer).setBigUint64(16, 1n, true);
			parentData.set(new Uint8Array(32).fill(8), 24);
			parentData.set(
				new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId))),
				56,
			);
			const originBytes = new TextEncoder().encode(origin);
			new DataView(parentData.buffer).setUint16(88, originBytes.length, true);
			parentData.set(originBytes, 90);
			parentData.set(Uint8Array.of(2, ...new Uint8Array(32).fill(1)), 384);
			let signerReads = 0;
			let closedPolicy = false;
			let revokedTombstone = false;
			let invalidTombstone: "owner" | "parent" | "initial" | "pointer" | undefined;
			let completedSignerAddress: string | undefined;
			const connection = f.deps.connection;
			f.deps.connection = (url, selectedSignal) => ({
				...connection(url, selectedSignal),
				getAccountInfo: vi.fn(async (key, config) => {
					if (key.equals(new PublicKey(f.binding.walletAddress))) {
						expect(config).toEqual({ commitment: "finalized" });
						return {
							data: parentData,
							owner: new PublicKey(f.binding.programAddress),
							executable: false,
						} as Awaited<ReturnType<Connection["getAccountInfo"]>>;
					}
					if (key.equals(new PublicKey("SysvarC1ock11111111111111111111111111111111")))
						return clockAccount(10n);
					expect(config).toEqual({ commitment: "finalized" });
					if (closedPolicy) {
						if (!key.equals(new PublicKey(completedSignerAddress!))) return null;
						const saved = f.stored()!.completed[completedSignerAddress!]!;
						const pdas = await derivePasskeyWalletPermissionAddresses({
							programAddress: new PublicKey(f.binding.programAddress).toBytes(),
							walletAddress: new PublicKey(f.binding.walletAddress).toBytes(),
							signerAddress: new PublicKey(completedSignerAddress!).toBytes(),
						});
						const data = new Uint8Array(466);
						data.set(parentData.subarray(0, 384));
						data.set(new TextEncoder().encode("VGSIG001"));
						data[10] = revokedTombstone ? 2 : 1;
						data[12] = 3;
						data[13] = 0;
						data.fill(0, 16, 24);
						data.set(new PublicKey(f.binding.walletAddress).toBytes(), 288);
						data.set(pdas.policyAddress, 320);
						data.set(saved.publicKey, 384);
						data.set(
							(await (await f.journalStore(saved, durable)).read(saved.winternitzKeyHandle!))!
								.pending!.nextPublicKey,
							425,
						);
						if (invalidTombstone === "parent") data[288] = data[288]! ^ 1;
						if (invalidTombstone === "initial") data[384] = data[384]! ^ 1;
						if (invalidTombstone === "pointer") data[320] = data[320]! ^ 1;
						return {
							data,
							owner: new PublicKey(
								invalidTombstone === "owner" ? address(9) : f.binding.programAddress,
							),
							executable: false,
						} as Awaited<ReturnType<Connection["getAccountInfo"]>>;
					}
					signerReads++;
					const saved = f.stored()!.ongoing!;
					expect(
						(await (await f.journalStore(saved, durable)).read(saved.winternitzKeyHandle!))
							?.pending,
					).toBeUndefined();
					if (signerReads === 1) return null;
					const data = new Uint8Array(466);
					data.set(parentData.subarray(0, 384));
					data.set(new TextEncoder().encode("VGSIG001"));
					data[12] = 3;
					data[13] = 0;
					data.fill(0, 16, 24);
					data.set(new PublicKey(f.binding.walletAddress).toBytes(), 288);
					data.set(saved.publicKey, 384);
					data.set(saved.publicKey, 425);
					return {
						data,
						owner: new PublicKey(f.binding.programAddress),
						executable: false,
					} as Awaited<ReturnType<Connection["getAccountInfo"]>>;
				}),
			});
			const selectedOptions = { ...legacyOptions, signing: PasskeyWalletAlgorithm.Winternitz };
			await f.seedLegacy(selectedOptions);
			const result = await f.service()({ options: selectedOptions, policy, signal: signal() });
			expect(result.status).toBe("active");
			expect(signerReads).toBe(2);
			expect(f.clientOptions().algorithm).toBe(PasskeyWalletAlgorithm.Es256);
			expect(f.clientOptions().requestAssertion).toBeTypeOf("function");
			expect(f.clientOptions().signAssertion).toBeUndefined();
			expect(f.credentials.get).toHaveBeenCalledOnce();
			const saved = Object.values(f.stored()!.completed)[0]!;
			expect(saved.secretKey).toBeUndefined();
			expect(
				(await (await f.journalStore(saved, durable)).read(saved.winternitzKeyHandle!))?.pending
					?.proof,
			).toHaveLength(890);
			expect(records.get(saved.winternitzKeyHandle!)?.ciphertext.length).toBeGreaterThan(890);
			expect(records.get(saved.winternitzKeyHandle!)).not.toHaveProperty("pending");
			// Root revocation archives the old key. A subsequent approval can enroll a
			// fresh handle even when the reviewed policy bytes are unchanged.
			const snapshot = f.readSnapshot()!;
			completedSignerAddress = result.signerAddress;
			const oldJournal = structuredClone(records.get(saved.winternitzKeyHandle!)!);
			if (recovery === "closed-policy") {
				closedPolicy = true;
				f.snapshot(null);
				// An unexplained absent policy with an active signer before expiry is
				// insufficient evidence to release the old grant.
				await expect(
					f.service()({ options: selectedOptions, policy, signal: signal() }),
				).rejects.toThrow("not confirmed active");
				expect(f.stored()!.terminalWinternitz?.[result.signerAddress]).toBeUndefined();
				// An uncertain transaction must still reconcile before terminal recovery.
				f.stored()!.intent = intent("activateSigner", "uncertain");
				f.reconcile.mockResolvedValueOnce("pending");
				await expect(
					f.service()({ options: selectedOptions, policy, signal: signal() }),
				).rejects.toThrow("still needs confirmation");
				expect(f.stored()!.terminalWinternitz?.[result.signerAddress]).toBeUndefined();
				f.reconcile.mockResolvedValue("confirmed");
				revokedTombstone = true;
				for (const mismatch of ["owner", "parent", "initial", "pointer"] as const) {
					invalidTombstone = mismatch;
					await expect(
						f.service()({ options: selectedOptions, policy, signal: signal() }),
					).rejects.toThrow();
					expect(f.stored()!.terminalWinternitz?.[result.signerAddress]).toBeUndefined();
					expect(records.get(saved.winternitzKeyHandle!)).toEqual(oldJournal);
				}
				invalidTombstone = undefined;
			} else f.snapshot({ ...snapshot, signer: { ...snapshot.signer, status: "revoked" } });
			await expect(
				f.service()({ options: selectedOptions, policy, signal: signal() }),
			).rejects.toThrow("saved grant is revoked");
			expect(f.stored()!.terminalWinternitz?.[result.signerAddress]).toBe("revoked");
			expect(f.create).toHaveBeenCalledOnce();
			f.stop("activation");
			f.deps.winternitz!.burnerStore = f.burnerStore;
			await expect(
				f.service()({
					options: { ...selectedOptions, keySource: "burner" },
					policy,
					signal: signal(),
				}),
			).rejects.toThrow("Cancelled");
			expect(f.stored()!.ongoing!.winternitzKeyHandle).not.toBe(saved.winternitzKeyHandle);
			expect(records.get(saved.winternitzKeyHandle!)).toEqual(oldJournal);
		},
	);

	it("pins the original root until the fresh binding check after the native approval", async () => {
		const f = await fixture();
		const createClient = f.deps.createClient;
		f.deps.createClient = vi.fn(async (value) => {
			const client = await createClient(value);
			f.binding.credentialId = "BAUG";
			return {
				...client,
				walletAddress: f.binding.walletAddress,
				address: f.binding.address,
				programAddress: f.binding.programAddress,
			};
		});
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"account or wallet changed",
		);
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.credentials.get.mock.calls[0]![0]!.publicKey!.allowCredentials![0]!.id).toEqual(
			Uint8Array.of(1, 2, 3),
		);
		expect(f.submissions).toHaveLength(0);
	});

	it("prevents a cookie identity switch before approval and before broadcast", async () => {
		const f = await fixture();
		f.credentials.get.mockImplementationOnce(async () => {
			f.switchIdentity();
			return {
				type: "public-key",
				id: f.binding.credentialId,
				rawId: Uint8Array.of(1, 2, 3).buffer,
				response: f.nativeBytes,
			} as unknown as PublicKeyCredential;
		});
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"account changed",
		);
		expect(f.stored()?.intent).toBeUndefined();
		expect(f.stored()?.ongoing).toBeDefined();
		const fresh = await fixture();
		await expect(
			fresh.service()({
				options,
				policy,
				signal: signal(),
				expectedIdentity: { id: "different", email: null, name: "Account" },
			}),
		).rejects.toThrow("changed");
		expect(fresh.deps.createDelegate).not.toHaveBeenCalled();
	});

	it("prevents broadcast when durable storage fails", async () => {
		const f = await fixture();
		f.deps.store.write = async () => {
			throw new Error("disk unavailable");
		};
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow(
			"disk unavailable",
		);
		expect(f.deps.createClient).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});
});

describe("account native authority grants", () => {
	it.each(["wallet", "pda", "missing-account"] as const)(
		"atomically enrolls the exact %s authority and policy with only the root assertion",
		async (kind) => {
			const f = await nativeAuthorityFixture();
			const authority = kind === "pda" ? f.pda : f.wallet;
			if (kind === "pda")
				f.authorityAccount({ ...clockAccount(10n)!, owner: new PublicKey(address(30)) });
			if (kind === "missing-account") f.authorityAccount(null);
			expect(PublicKey.isOnCurve(new PublicKey(f.wallet).toBytes())).toBe(true);
			expect(PublicKey.isOnCurve(new PublicKey(f.pda).toBytes())).toBe(false);
			const result = await f.service()({
				options: f.selected(authority),
				policy,
				signal: signal(),
			});
			expect(result).toMatchObject({
				status: "active",
				policy,
				enrollmentSignature: "native-enrollment",
			});
			expect(result).not.toHaveProperty("activationSignature");
			expect(f.createNative.mock.calls[0]![0].authorityAddress).toBe(authority);
			expect(f.getAccountInfo).toHaveBeenCalledWith(new PublicKey(authority), {
				commitment: "finalized",
			});
			expect(f.nativeSnapshot().signer.authorityAddress).toEqual(
				new PublicKey(authority).toBytes(),
			);
			expect(f.nativeSnapshot().signer).not.toHaveProperty("algorithm");
			expect(f.nativeSnapshot().permission).not.toHaveProperty("algorithm");
			expect(f.submissions).toEqual([f.rootIntent]);
			expect(f.reconcile.mock.calls[0]![0]).toMatchObject({
				signature: f.rootIntent.signature,
				lastValidBlockHeight: f.rootIntent.lastValidBlockHeight,
				requiredCommitment: "finalized",
			});
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.stored()!.completed[result.signerAddress]!.publicKey).toEqual(
				new PublicKey(authority).toBytes(),
			);
			expect(f.stored()!.completed[result.signerAddress]!.policy).toEqual(
				(await compilePasskeyWalletPermissionPolicy(policy)).bytes,
			);
			expect(f.stored()!.ongoing).toBeUndefined();
			expect(f.stored()!.intent).toBeUndefined();
			expectNoNativeCustody(f);
		},
	);

	it.each([
		"invalid",
		"zero",
		"whitespace",
		"wallet-alias",
		"vault-alias",
		"program-alias",
		"executable",
		"program-owned",
	] as const)(
		"rejects %s authority before allocation, delegate creation or submission",
		async (kind) => {
			const f = await nativeAuthorityFixture();
			const authority = {
				invalid: "not an address",
				zero: address(0),
				whitespace: ` ${f.wallet}`,
				"wallet-alias": f.binding.walletAddress,
				"vault-alias": f.binding.address,
				"program-alias": f.binding.programAddress,
				executable: f.wallet,
				"program-owned": f.wallet,
			}[kind];
			if (kind === "executable" || kind === "program-owned")
				f.authorityAccount({
					...clockAccount(10n)!,
					executable: kind === "executable",
					owner: new PublicKey(kind === "program-owned" ? f.binding.programAddress : address(30)),
				});
			await expect(
				f.service()({ options: f.selected(authority), policy, signal: signal() }),
			).rejects.toThrow();
			expectNoAuthority(f);
			expect(f.prfGet).not.toHaveBeenCalled();
			expect(f.createNative).not.toHaveBeenCalled();
			expect(f.submissions).toHaveLength(0);
		},
	);

	it("recovers a completed native grant without a prompt, allocation or activation", async () => {
		const f = await nativeAuthorityFixture();
		const input = { options: f.selected(), policy, signal: signal() };
		const first = await f.service()(input);
		const retained = structuredClone(f.stored());
		const writes = f.writes.length;
		const recovered = await f.service()({
			...input,
			options: { ...input.options, signing: PasskeyWalletAlgorithm.Winternitz },
		});
		expect(recovered).toEqual(first);
		expect(f.stored()).toEqual(retained);
		expect(f.writes).toHaveLength(writes);
		expect(f.createNative).toHaveBeenCalledOnce();
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expectNoNativeCustody(f);
	});

	it("retains every completed grant when the reviewed native address changes", async () => {
		const f = await nativeAuthorityFixture();
		const first = await f.service()({ options: f.selected(), policy, signal: signal() });
		const retained = structuredClone(f.stored()!.completed[first.signerAddress]);
		const second = await f.service()({ options: f.selected(f.pda), policy, signal: signal() });
		expect(second.signerAddress).not.toBe(first.signerAddress);
		expect(f.stored()!.completed[first.signerAddress]).toEqual(retained);
		expect(f.stored()!.completed[second.signerAddress]!.publicKey).toEqual(
			new PublicKey(f.pda).toBytes(),
		);
		expect(Object.keys(f.stored()!.completed)).toHaveLength(2);
		expect(f.createNative).toHaveBeenCalledTimes(2);
		expectNoNativeCustody(f);
	});

	it("preloads the saved native address and requires its original review after root cancellation", async () => {
		const f = await nativeAuthorityFixture();
		f.credentials.get.mockRejectedValueOnce(new DOMException("Root cancelled", "NotAllowedError"));
		await expect(f.service()({ options: f.selected(), policy, signal: signal() })).rejects.toThrow(
			"Root cancelled",
		);
		const retained = structuredClone(f.stored()!);
		const review = await loadAccountProgramGrantReview(
			{
				wallet: f.binding,
				identity: { id: "account-a", email: null, name: "Account" },
				network: "localnet",
				origin,
				signal: signal(),
			},
			f.deps.store,
		);
		expect(review?.options).toEqual(f.selected());
		expect(review?.policy).toEqual(policy);
		const error: unknown = await f
			.service()({ options: f.selected(f.pda), policy, signal: signal() })
			.catch((cause: unknown) => cause);
		expect(error).toBeInstanceOf(AccountGrantReviewRequiredError);
		if (!(error instanceof AccountGrantReviewRequiredError))
			throw new Error("Expected saved native review");
		expect(error.reason).toBe("saved");
		expect(error.options.authority).toEqual(f.selected().authority);
		expect(f.stored()).toEqual(retained);
		expect(f.submissions).toHaveLength(0);
		const result = await f.service()({ options: f.selected(), policy, signal: signal() });
		expect(f.createNative.mock.calls[1]![0].signer.secretKey).toEqual(
			retained.ongoing!.signerSecret,
		);
		expect(f.stored()!.completed[result.signerAddress]!.policy).toEqual(retained.ongoing!.policy);
		expectNoNativeCustody(f);
	});

	it("reconciles the exact durable native root intent before accepting landed active state", async () => {
		const f = await nativeAuthorityFixture();
		f.unknown();
		await expect(f.service()({ options: f.selected(), policy, signal: signal() })).rejects.toThrow(
			"native submission unknown",
		);
		const retained = structuredClone(f.stored()!);
		expect(retained.intent).toEqual(f.rootIntent);
		expect(retained.completed).toEqual({});
		f.land();
		f.reconcile.mockResolvedValue("pending");
		for (const selected of [f.selected(), f.selected(f.pda)]) {
			await expect(f.service()({ options: selected, policy, signal: signal() })).rejects.toThrow(
				"still needs confirmation",
			);
			expect(f.stored()).toEqual(retained);
		}
		f.reconcile.mockRejectedValueOnce(new Error("history unavailable"));
		await expect(f.service()({ options: f.selected(), policy, signal: signal() })).rejects.toThrow(
			"history unavailable",
		);
		expect(f.stored()).toEqual(retained);
		f.reconcile.mockResolvedValue("confirmed");
		await expect(
			f.service()({ options: f.selected(f.pda), policy, signal: signal() }),
		).rejects.toBeInstanceOf(AccountGrantReviewRequiredError);
		expect(f.stored()!.ongoing!.signerSecret).toEqual(retained.ongoing!.signerSecret);
		const result = await f.service()({ options: f.selected(), policy, signal: signal() });
		expect(result.enrollmentSignature).toBe(retained.intent!.signature);
		expect(result).not.toHaveProperty("activationSignature");
		const completed = f.stored()!.completed[result.signerAddress]!;
		expect(completed.signerSecret).toEqual(retained.ongoing!.signerSecret);
		expect(completed.publicKey).toEqual(retained.ongoing!.publicKey);
		expect(completed.policy).toEqual(retained.ongoing!.policy);
		expect(
			f.reconcile.mock.calls.every(
				([input]) =>
					input.signature === retained.intent!.signature &&
					input.lastValidBlockHeight === retained.intent!.lastValidBlockHeight &&
					input.requiredCommitment === "finalized",
			),
		).toBe(true);
		expect(f.submissions).toEqual([f.rootIntent]);
		expect(f.createNative).toHaveBeenCalledOnce();
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expectNoNativeCustody(f);
	});

	it.each(["authority", "permission-authority", "policy", "signer", "crypto-snapshot"] as const)(
		"rejects a retained native snapshot with mismatched %s before any new approval",
		async (mismatch) => {
			const f = await nativeAuthorityFixture();
			await f.service()({ options: f.selected(), policy, signal: signal() });
			const snapshot = f.nativeSnapshot();
			const altered = {
				...snapshot,
				signer: {
					...snapshot.signer,
					...(mismatch === "authority" ? { authorityAddress: new PublicKey(f.pda).toBytes() } : {}),
					...(mismatch === "signer" ? { signerAddress: address(31) } : {}),
					...(mismatch === "crypto-snapshot"
						? { authority: undefined, algorithm: "falcon-512", keyIdentity: new Uint8Array(32) }
						: {}),
				},
				permission: {
					...snapshot.permission,
					...(mismatch === "policy" ? { policyHash: new Uint8Array(32) } : {}),
					...(mismatch === "permission-authority"
						? { authorityAddress: new PublicKey(f.pda).toBytes() }
						: {}),
				},
			} as unknown as PasskeyWalletNativePermissionSnapshot;
			// Keep the lookup keyed by the retained allocation address even when its payload lies.
			f.getNative.mockResolvedValue(altered);
			const retained = structuredClone(f.stored());
			await expect(
				f.service()({ options: f.selected(), policy, signal: signal() }),
			).rejects.toThrow("does not match");
			expect(f.stored()).toEqual(retained);
			expect(f.createNative).toHaveBeenCalledOnce();
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expectNoNativeCustody(f);
		},
	);

	it.each([
		"secretKey",
		"encryptedSecretKey",
		"protection",
		"credentialId",
		"winternitzKeyHandle",
		"prfCredential",
		"activationSignature",
		"publicKey",
	] as const)(
		"rejects incompatible saved native %s without rewriting or approving authority",
		async (field) => {
			const f = await nativeAuthorityFixture();
			const result = await f.service()({ options: f.selected(), policy, signal: signal() });
			const state = structuredClone(f.stored()!);
			const saved = state.completed[result.signerAddress]!;
			if (field === "publicKey") saved.publicKey = new PublicKey(f.pda).toBytes();
			else Object.assign(saved, { [field]: undefined });
			await f.deps.store.write("fixture-scope", state);
			const retained = structuredClone(f.stored());
			await expect(
				f.service()({ options: f.selected(), policy, signal: signal() }),
			).rejects.toThrow("incompatible signing data");
			expect(f.stored()).toEqual(retained);
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.createNative).toHaveBeenCalledOnce();
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			expect(f.prfGet).not.toHaveBeenCalled();
		},
	);

	it("honors cancellation during the authority preflight before allocating a record", async () => {
		const f = await nativeAuthorityFixture();
		const controller = new AbortController();
		const read = f.getAccountInfo.getMockImplementation()!;
		f.getAccountInfo.mockImplementation(async (key) => {
			const account = await read(key);
			if (key.toBase58() === f.wallet) controller.abort(new DOMException("Closed", "AbortError"));
			return account;
		});
		await expect(
			f.service()({ options: f.selected(), policy, signal: controller.signal }),
		).rejects.toThrow("Closed");
		expectNoAuthority(f);
		expect(f.createNative).not.toHaveBeenCalled();
		expectNoNativeCustody(f);
	});

	it("retains the native request when enrollment returns without a confirmed active snapshot", async () => {
		const f = await nativeAuthorityFixture();
		f.getNative.mockResolvedValue(null);
		await expect(f.service()({ options: f.selected(), policy, signal: signal() })).rejects.toThrow(
			"not confirmed active",
		);
		expect(f.stored()!.ongoing).toBeDefined();
		expect(f.stored()!.completed).toEqual({});
		expect(f.submissions).toEqual([f.rootIntent]);
		expect(f.createNative).toHaveBeenCalledOnce();
		expectNoNativeCustody(f);
	});

	it.each(["initial", "intent", "completion"] as const)(
		"keeps native enrollment safe when the %s durable write fails",
		async (stage) => {
			const f = await nativeAuthorityFixture();
			const write = f.deps.store.write;
			let failed = false;
			f.deps.store.write = async (scope, state) => {
				if (
					!failed &&
					(stage === "initial" ||
						(stage === "intent" && state.intent) ||
						(stage === "completion" && !state.ongoing && Object.keys(state.completed).length))
				) {
					failed = true;
					throw new Error("disk unavailable");
				}
				await write(scope, state);
			};
			await expect(
				f.service()({ options: f.selected(), policy, signal: signal() }),
			).rejects.toThrow("disk unavailable");
			expect(f.submissions).toHaveLength(stage === "completion" ? 1 : 0);
			if (stage === "initial") {
				expectNoAuthority(f);
				expect(f.createNative).not.toHaveBeenCalled();
			} else {
				const retained = structuredClone(f.stored()!.ongoing!);
				expect(retained.signerSecret).toHaveLength(64);
				const result = await f.service()({ options: f.selected(), policy, signal: signal() });
				expect(f.stored()!.completed[result.signerAddress]!.signerSecret).toEqual(
					retained.signerSecret,
				);
				expect(f.createNative).toHaveBeenCalledTimes(stage === "completion" ? 1 : 2);
			}
			expectNoNativeCustody(f);
		},
	);

	for (const change of ["identity", "binding", "cancel"] as const) {
		const mutate = (
			f: Awaited<ReturnType<typeof nativeAuthorityFixture>>,
			controller: AbortController,
		) => {
			if (change === "identity") f.switchIdentity();
			else if (change === "binding") f.binding.credentialId = "BAUG";
			else controller.abort(new DOMException("Closed", "AbortError"));
		};
		it(`blocks native submission after ${change} while the root assertion is pending`, async () => {
			const f = await nativeAuthorityFixture();
			const controller = new AbortController();
			const get = f.credentials.get.getMockImplementation()!;
			f.credentials.get.mockImplementationOnce(async () => {
				const assertion = await get();
				mutate(f, controller);
				return assertion;
			});
			await expect(
				f.service()({ options: f.selected(), policy, signal: controller.signal }),
			).rejects.toThrow(change === "cancel" ? "Closed" : "changed");
			expect(f.submissions).toHaveLength(0);
			expect(f.stored()!.ongoing).toBeDefined();
			expect(f.stored()!.intent).toBeUndefined();
			expectNoNativeCustody(f);
		});
		it(`blocks native submission after ${change} during durable root intent storage`, async () => {
			const f = await nativeAuthorityFixture();
			const controller = new AbortController();
			const write = f.deps.store.write;
			f.deps.store.write = async (scope, state) => {
				await write(scope, state);
				if (state.intent) mutate(f, controller);
			};
			await expect(
				f.service()({ options: f.selected(), policy, signal: controller.signal }),
			).rejects.toThrow(change === "cancel" ? "Closed" : "changed");
			expect(f.submissions).toHaveLength(0);
			expect(f.stored()!.intent).toEqual(f.rootIntent);
			expect(f.stored()!.ongoing).toBeDefined();
			expectNoNativeCustody(f);
		});
		it(`withholds native success after ${change} during completion storage`, async () => {
			const f = await nativeAuthorityFixture();
			const controller = new AbortController();
			const write = f.deps.store.write;
			f.deps.store.write = async (scope, state) => {
				await write(scope, state);
				if (!state.ongoing && Object.keys(state.completed).length) mutate(f, controller);
			};
			await expect(
				f.service()({ options: f.selected(), policy, signal: controller.signal }),
			).rejects.toThrow(change === "cancel" ? "Closed" : "changed");
			expect(f.submissions).toEqual([f.rootIntent]);
			expect(Object.values(f.stored()!.completed)).toHaveLength(1);
			expect(f.stored()!.intent).toBeUndefined();
			expectNoNativeCustody(f);
		});
		it(`withholds native success after ${change} during the final native snapshot read`, async () => {
			const f = await nativeAuthorityFixture();
			const controller = new AbortController();
			const read = f.getNative.getMockImplementation()!;
			f.getNative.mockImplementation(async (input) => {
				const snapshot = await read(input);
				if (snapshot) mutate(f, controller);
				return snapshot;
			});
			await expect(
				f.service()({ options: f.selected(), policy, signal: controller.signal }),
			).rejects.toThrow(change === "cancel" ? "Closed" : "changed");
			expect(f.submissions).toEqual([f.rootIntent]);
			expect(f.createNative).toHaveBeenCalledOnce();
			expectNoNativeCustody(f);
		});
	}
});

describe("account grant authenticated boundaries", () => {
	it("checks a saved PRF unlock binding and skips unlocking an already active grant", async () => {
		const f = await fixture();
		const selectedOptions = legacyOptions;
		await f.seedLegacy();
		const approve = f.service();
		await approve({ options: selectedOptions, policy, signal: signal() });
		expect(f.deps.getSession).toHaveBeenCalledTimes(4);
		expect(f.deps.getWallet).toHaveBeenCalledTimes(6);
		expect(f.prfGet).toHaveBeenCalledOnce();
		// Retained encrypted signing checks identity before the prompt and binding after it.
		expect(f.accountRequests).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/wallet?expectedAccountId=account-a",
			"/api/v1/account/session",
			"/api/v1/account/session",
			...Array(2).fill("/api/v1/account/wallet?expectedAccountId=account-a"),
			"/api/v1/account/session",
			"/api/v1/account/wallet?expectedAccountId=account-a",
			...Array(2).fill("/api/v1/account/wallet?expectedAccountId=account-a"),
		]);
		await approve({ options: selectedOptions, policy, signal: signal() });
		expect(f.deps.getSession).toHaveBeenCalledTimes(6);
		expect(f.deps.getWallet).toHaveBeenCalledTimes(8);
		expect(f.accountRequests).toHaveLength(14);
		f.switchIdentity();
		await expect(approve({ options: selectedOptions, policy, signal: signal() })).rejects.toThrow(
			"changed",
		);
		expect(f.deps.getSession).toHaveBeenCalledTimes(7);
		expect(f.submissions).toHaveLength(2);
	});

	it.each([PasskeyWalletAlgorithm.Es256, PasskeyWalletAlgorithm.MlDsa44] as const)(
		"bounds native %s reads by transaction and assertion boundaries",
		async (signing) => {
			const f = await fixture();
			if (signing === "es256") {
				await nativeDelegate(f);
				const get = f.credentials.get.getMockImplementation()!;
				f.credentials.get.mockImplementation(async (request) => {
					if (new Uint8Array(request!.publicKey!.allowCredentials![0]!.id as ArrayBuffer)[0] === 4)
						return {
							type: "public-key",
							id: "BAUG",
							rawId: Uint8Array.of(4, 5, 6).buffer,
							response: f.nativeBytes,
						} as unknown as PublicKeyCredential;
					return get();
				});
			} else {
				await f.seedLegacy({ ...legacyOptions, signing }, policy, true);
				const create = f.create.getMockImplementation()!;
				f.create.mockImplementation(async (input) => {
					await f.clientOptions().beforeTransactionSubmit!(intent("prepareSigner", "preparation"));
					f.submissions.push(intent("prepareSigner", "preparation"));
					return create(input);
				});
			}
			await f.service()({ options: { ...legacyOptions, signing }, policy, signal: signal() });
			expect(f.deps.getWallet).toHaveBeenCalledTimes(signing === "es256" ? 5 : 6);
			expect(f.deps.getSession).toHaveBeenCalledTimes(3);
			expect(f.accountRequests).toHaveLength(signing === "es256" ? 8 : 9);
			expect(f.prfGet).not.toHaveBeenCalled();
			expect(f.submissions).toHaveLength(signing === "es256" ? 2 : 3);
			expect(f.credentials.get).toHaveBeenCalledTimes(2);
		},
	);

	it("detaches the pinned origins from a wallet adapter's mutable result", async () => {
		const f = await fixture();
		f.deps.getWallet = vi.fn(async () => f.binding);
		const get = f.credentials.get.getMockImplementation()!;
		f.credentials.get.mockImplementationOnce(async () => {
			f.binding.origins.push("https://other.vegakey.localhost");
			expect(f.clientOptions().allowedOrigins).toEqual([origin]);
			return get();
		});
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("changed");
		expect(f.submissions).toHaveLength(0);
	});

	it.each(["identity", "binding"] as const)(
		"blocks activation after %s changes during the native delegate proof",
		async (change) => {
			const f = await fixture();
			await nativeDelegate(f);
			const get = f.credentials.get.getMockImplementation()!;
			f.credentials.get.mockImplementation(async (request) => {
				if (new Uint8Array(request!.publicKey!.allowCredentials![0]!.id as ArrayBuffer)[0] !== 4)
					return get();
				if (change === "identity") f.switchIdentity();
				else f.binding.credentialId = "BwgJ";
				return {
					type: "public-key",
					id: "BAUG",
					rawId: Uint8Array.of(4, 5, 6).buffer,
					response: f.nativeBytes,
				} as unknown as PublicKeyCredential;
			});
			await expect(
				f.service()({
					options: browserOptions,
					policy,
					signal: signal(),
				}),
			).rejects.toThrow("changed");
			expect(f.submissions.map((entry) => entry.kind)).toEqual(["enrollScopedSigner"]);
			expect(f.stored()?.intent).toEqual(intent("activateSigner", "activation"));
			expect(f.stored()?.ongoing).toBeDefined();
		},
	);

	it("aborts a local helper guard after key creation without opening the root prompt", async () => {
		const f = await fixture();
		const controller = new AbortController();
		const create = f.create.getMockImplementation()!;
		f.create.mockImplementation(async (input) => {
			controller.abort(new DOMException("Closed", "AbortError"));
			return create(input);
		});
		await expect(f.service()({ options, policy, signal: controller.signal })).rejects.toThrow(
			"Closed",
		);
		expect(f.deps.getWallet).toHaveBeenCalledOnce();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.submissions).toHaveLength(0);
	});

	it("rejects an injected wallet result for another account", async () => {
		const f = await fixture();
		f.deps.getWallet = vi.fn(async () => ({ ...f.binding, accountId: "account-b" }));
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("changed");
		expectNoAuthority(f);
	});

	it("rejects an identity change during the wallet read before creating authority", async () => {
		const f = await fixture();
		const fetchWallet = f.accountFetch.getMockImplementation()!;
		f.accountFetch.mockImplementation(async (url) => {
			const response = await fetchWallet(url);
			if (url.includes("/wallet?")) {
				f.switchIdentity();
				return Response.json({ error: { message: "Your account changed." } }, { status: 409 });
			}
			return response;
		});
		await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("changed");
		expectNoAuthority(f);
	});

	for (const change of ["identity", "binding"] as const) {
		const mutate = (f: Awaited<ReturnType<typeof fixture>>) => {
			if (change === "identity") f.switchIdentity();
			else f.binding.credentialId = "BAUG";
		};

		it(`rechecks ${change} after acquiring the grant lock`, async () => {
			const f = await fixture();
			f.deps.lock = async (_name, _signal, action) => {
				mutate(f);
				return action();
			};
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("changed");
			if (change === "identity") expectNoAuthority(f);
			else {
				expect(f.submissions).toHaveLength(0);
				expect(f.stored()?.intent).toBeUndefined();
			}
		});

		it(`rejects ${change} present before the native prompt before creating authority`, async () => {
			const f = await fixture();
			const create = f.create.getMockImplementation()!;
			f.create.mockImplementation(async (input) => {
				mutate(f);
				return create(input);
			});
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("changed");
			expect(f.credentials.get).toHaveBeenCalledTimes(change === "identity" ? 0 : 1);
			expect(f.submissions).toHaveLength(0);
			expect(f.stored()?.intent).toBeUndefined();
		});

		it(`checks ${change} made while the native root prompt is open`, async () => {
			const f = await fixture();
			const opened = gate(),
				resume = gate();
			const get = f.credentials.get.getMockImplementation()!;
			f.credentials.get.mockImplementation(async () => {
				const assertion = await get();
				opened.release();
				await resume.promise;
				return assertion;
			});
			const approving = f.service()({ options, policy, signal: signal() });
			await opened.promise;
			expect(f.deps.getWallet).toHaveBeenCalledOnce();
			mutate(f);
			resume.release();
			await expect(approving).rejects.toThrow("changed");
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.submissions).toHaveLength(0);
			expect(f.stored()?.intent).toBeUndefined();
		});

		it(`checks ${change} before transaction submission`, async () => {
			const f = await fixture();
			const createClient = f.deps.createClient;
			f.deps.createClient = async (value) => {
				const assertion = value.requestAssertion!;
				value.requestAssertion = async (request) => {
					const result = await assertion(request);
					mutate(f);
					return result;
				};
				return createClient(value);
			};
			await expect(f.service()({ options, policy, signal: signal() })).rejects.toThrow("changed");
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.submissions).toHaveLength(0);
			expect(f.stored()?.intent).toEqual(intent("enrollScopedSigner", "enrollment"));
		});

		it.each(["prepareSigner", "enrollScopedSigner", "activateSigner"] as const)(
			`checks ${change} after persisting the %s transaction journal`,
			async (kind) => {
				const f = await fixture();
				if (kind === "prepareSigner") {
					const create = f.create.getMockImplementation()!;
					f.create.mockImplementation(async (input) => {
						await f.clientOptions().beforeTransactionSubmit!(intent(kind, "preparation"));
						f.submissions.push(intent(kind, "preparation"));
						return create(input);
					});
				}
				const writing = gate(),
					resume = gate();
				const write = f.deps.store.write;
				f.deps.store.write = async (scope, record) => {
					await write(scope, record);
					if (record.intent?.kind === kind) {
						writing.release();
						await resume.promise;
					}
				};
				const approving = f.service()({
					options:
						kind === "prepareSigner"
							? { ...options, signing: PasskeyWalletAlgorithm.MlDsa44 }
							: options,
					policy,
					signal: signal(),
				});
				await writing.promise;
				expect(f.submissions).toHaveLength(kind === "activateSigner" ? 1 : 0);
				mutate(f);
				resume.release();
				await expect(approving).rejects.toThrow("changed");
				expect(f.submissions).toHaveLength(kind === "activateSigner" ? 1 : 0);
				expect(f.stored()?.intent).toEqual(
					intent(
						kind,
						kind === "prepareSigner"
							? "preparation"
							: kind === "enrollScopedSigner"
								? "enrollment"
								: "activation",
					),
				);
				expect(f.stored()?.ongoing).toBeDefined();
			},
		);

		it(`checks ${change} made while the final grant read is pending`, async () => {
			const f = await fixture();
			const reading = gate(),
				resume = gate();
			const read = f.client.getPermissionGrant;
			f.client.getPermissionGrant = async (input) => {
				const snapshot = await read(input);
				if (snapshot) {
					reading.release();
					await resume.promise;
				}
				return snapshot;
			};
			const approving = f.service()({ options, policy, signal: signal() });
			await reading.promise;
			mutate(f);
			resume.release();
			await expect(approving).rejects.toThrow("changed");
			expect(f.submissions).toHaveLength(2);
			const retained = Object.values(f.stored()!.completed);
			expect(retained).toHaveLength(1);
			expect(retained[0]!.policy).toEqual(
				(await compilePasskeyWalletPermissionPolicy(policy)).bytes,
			);
			expect(f.stored()?.intent).toBeUndefined();
		});

		it.each(["fresh", "retained-active"] as const)(
			`checks ${change} made while the %s completion save is pending`,
			async (path) => {
				const f = await fixture();
				if (path === "retained-active") {
					const result = await f.service()({ options, policy, signal: signal() });
					const state = f.stored()!;
					state.ongoing = state.completed[result.signerAddress]!;
					delete state.completed[result.signerAddress];
				}
				const writing = gate(),
					resume = gate();
				const write = f.deps.store.write;
				f.deps.store.write = async (scope, state) => {
					await write(scope, state);
					if (!state.ongoing && Object.keys(state.completed).length) {
						writing.release();
						await resume.promise;
					}
				};
				const approving = f.service()({ options, policy, signal: signal() });
				await writing.promise;
				const retained = structuredClone(f.stored());
				mutate(f);
				resume.release();
				await expect(approving).rejects.toThrow("changed");
				expect(f.stored()).toEqual(retained);
				expect(Object.values(f.stored()!.completed)).toHaveLength(1);
				expect(f.submissions).toHaveLength(2);
				expect(f.deps.createDelegate).toHaveBeenCalledOnce();
				expect(f.deps.getWallet).toHaveBeenCalledTimes(path === "fresh" ? 5 : 7);
			},
		);
	}
});

describe("account grant credentials", () => {
	it.each([
		{ transports: undefined, expected: undefined, hints: undefined },
		{ transports: [], expected: undefined, hints: undefined },
		{ transports: ["internal"], expected: ["internal"], hints: ["client-device"] },
		{
			transports: ["internal", "hybrid"],
			expected: ["internal", "hybrid"],
			hints: ["client-device"],
		},
		{ transports: ["hybrid"], expected: ["hybrid"], hints: undefined },
		{ transports: ["usb", "nfc"], expected: ["usb", "nfc"], hints: undefined },
	])(
		"routes the exact root with stored transports $transports",
		async ({ transports, expected, hints }) => {
			const f = await fixture();
			const callback = accountGrantAssertion({
				credentialId: "AQID",
				...(transports ? { credentialTransports: transports as AuthenticatorTransport[] } : {}),
				rpId,
				origin,
				algorithm: PasskeyWalletAlgorithm.Es256,
				credentials: f.credentials,
				check: async () => {},
			});
			await callback({ challenge: Uint8Array.of(42), rpId, origin });
			const request = f.credentials.get.mock.calls[0]![0]!.publicKey!;
			expect(request.allowCredentials).toEqual([
				{
					type: "public-key",
					id: Uint8Array.of(1, 2, 3),
					...(expected ? { transports: expected } : {}),
				},
			]);
			expect((request as PublicKeyCredentialRequestOptions & { hints?: string[] }).hints).toEqual(
				hints,
			);
		},
	);

	it("forwards the wallet root's stored local transport during budget approval", async () => {
		const f = await fixture();
		Object.assign(f.binding, { credentialTransports: ["internal"] });
		await f.service()({ options, policy, signal: signal() });
		const request = f.credentials.get.mock.calls[0]![0]!.publicKey!;
		expect(request.allowCredentials).toEqual([
			{ type: "public-key", id: Uint8Array.of(1, 2, 3), transports: ["internal"] },
		]);
		expect((request as PublicKeyCredentialRequestOptions & { hints?: string[] }).hints).toEqual([
			"client-device",
		]);
	});

	it("pins root credential ID, RP and UV then returns the original assertion bytes", async () => {
		const f = await fixture();
		const callback = accountGrantAssertion({
			credentialId: "AQID",
			rpId,
			origin,
			algorithm: PasskeyWalletAlgorithm.Es256,
			credentials: f.credentials,
			check: async () => {},
		});
		const assertion = await callback({
			challenge: Uint8Array.of(42),
			rpId,
			origin,
			algorithm: PasskeyWalletAlgorithm.Es256,
			signal: signal(),
		});
		expect(f.credentials.get).toHaveBeenCalledWith(
			expect.objectContaining({
				publicKey: expect.objectContaining({
					challenge: Uint8Array.of(42),
					rpId,
					userVerification: "required",
					allowCredentials: [{ type: "public-key", id: Uint8Array.of(1, 2, 3) }],
				}),
			}),
		);
		expect(assertion.authenticatorData).toEqual(new Uint8Array(f.nativeBytes.authenticatorData));
		expect(assertion.clientDataJSON).toEqual(new Uint8Array(f.nativeBytes.clientDataJSON));
		expect(assertion.signature).toEqual(new Uint8Array(f.nativeBytes.signature));
		f.credentials.get.mockResolvedValueOnce({
			type: "public-key",
			id: "BAUG",
			rawId: Uint8Array.of(4, 5, 6).buffer,
			response: f.nativeBytes,
		} as unknown as PublicKeyCredential);
		await expect(callback({ challenge: Uint8Array.of(42), rpId, origin })).rejects.toThrow(
			"exact passkey",
		);
		await expect(
			callback({ challenge: Uint8Array.of(42), rpId: "evil.test", origin }),
		).rejects.toThrow("does not match");
	});

	it("creates padded Falcon signatures that the installed noble verifier accepts", async () => {
		const wrappingKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
			"encrypt",
			"decrypt",
		]);
		const unlock = vi.fn(async () => wrappingKey);
		const keys = await createAccountDelegate(
			PasskeyWalletAlgorithm.Falcon512,
			rpId,
			signal(),
			{ create: vi.fn() },
			undefined,
			unlock,
			"burner",
		);
		expect(keys.publicKey.length).toBe(897);
		expect(keys.secretKey).toHaveLength(1281);
		expect(keys.encryptedSecretKey).toBeUndefined();
		expect(unlock).not.toHaveBeenCalled();
		expect(wrappingKey.extractable).toBe(false);
		const configuration = accountDelegateConfiguration({
			unlock,
			saved: { options, policy: new Uint8Array(), signerSecret: new Uint8Array(64), ...keys },
			signerAddress: address(1),
			rpId,
			origin,
			credentials: { get: vi.fn() },
			check: async () => {},
		});
		const message = new TextEncoder().encode("standard WebAuthn assertion message");
		const signature = await configuration.signAssertion!(message, signal());
		expect(signature.length).toBe(666);
		expect(signature[0]).toBe(0x39);
		expect(falcon512padded.verify(signature, message, keys.publicKey)).toBe(true);
		expect(falcon512padded.verify(signature, Uint8Array.of(1), keys.publicKey)).toBe(false);
	});

	it("requires explicit ES256 custody and a trusted scope without creating a separate passkey", async () => {
		const credentials = { create: vi.fn() };
		for (const source of [undefined, "prf"] as const) {
			await expect(
				createAccountDelegate(
					PasskeyWalletAlgorithm.Es256,
					rpId,
					signal(),
					credentials,
					undefined,
					vi.fn(),
					source,
				),
			).rejects.toThrow(source ? "unlock and grant scope" : "Current passkey account");
		}
		expect(credentials.create).not.toHaveBeenCalled();
	});
});
