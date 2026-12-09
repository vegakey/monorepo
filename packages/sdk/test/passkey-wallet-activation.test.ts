// @vitest-environment node
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	createPasskeyWalletInlineActivateInstruction,
	createPasskeyWalletActivationPolicyCommitment,
	createPasskeyWalletChallenge,
	createPasskeyWalletEs256VerifyInstruction,
	decodePasskeyWalletState,
	encodePasskeyWalletActivationAction,
	encodePasskeyWalletChallenge,
	encodePasskeyWalletEs256Authorization,
	PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
	withPasskeyWalletEs256InstructionsSysvar,
	PasskeyWalletAlgorithm,
	type PasskeyWalletAuthorization,
} from "../src/passkey-wallet";

const key = (value: number, length = 32) => new Uint8Array(length).fill(value);
const hash = (value: Uint8Array) => new Uint8Array(createHash("sha256").update(value).digest());
const origin = "https://wallet.example";
const rpIdHash = hash(new TextEncoder().encode("wallet.example"));
const compressedKey = new Uint8Array(
	Buffer.from("036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296", "hex"),
);
const policy = (algorithm: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.Es256) => ({
	domain: key(3),
	rpIdHash: rpIdHash.slice(),
	origins: [origin, "https://account.example"],
	algorithm,
	rootIdentity: algorithm === PasskeyWalletAlgorithm.Es256 ? compressedKey.slice() : key(7, 64),
});

// Independent Node implementation of the program commitment, without SDK encoders.
function commitmentVector(input: ReturnType<typeof policy> & { originMode?: 0 | 1 }): Uint8Array {
	const origins = Buffer.from(input.origins.join("\n"));
	const length = Buffer.alloc(2);
	length.writeUInt16LE(origins.length);
	return hash(
		Buffer.concat([
			Buffer.from("vegakey-passkey-wallet-activation-v1"),
			input.domain,
			input.rpIdHash,
			Buffer.from([input.originMode ?? 1]),
			length,
			origins,
			Buffer.from([input.algorithm === PasskeyWalletAlgorithm.Es256 ? 1 : 0]),
			input.rootIdentity,
		]),
	);
}
function authorization(): PasskeyWalletAuthorization {
	return {
		programAddress: key(1),
		walletAddress: key(2),
		domain: key(3),
		nonce: 0n,
		expiry: 1800000300n,
		kind: 9,
		action: new Uint8Array([...key(4), ...key(5), ...key(6)]),
	};
}
function state(algorithm: PasskeyWalletAlgorithm): Uint8Array {
	const data = new Uint8Array(20928);
	data.set(new TextEncoder().encode("VGWAL001"));
	data[11] = 1;
	data[12] = algorithm === PasskeyWalletAlgorithm.Es256 ? 1 : 0;
	data.set(key(3), 24);
	data.set(rpIdHash, 56);
	new DataView(data.buffer).setUint16(88, origin.length, true);
	data.set(new TextEncoder().encode(origin), 90);
	if (algorithm === PasskeyWalletAlgorithm.Es256) data.set(compressedKey, 384);
	return data;
}

describe("passkey wallet root activation", () => {
	it("matches the Rust ES256 policy commitment fixture", async () => {
		const commitment = await createPasskeyWalletActivationPolicyCommitment({
			...policy(),
			rpIdHash: key(4),
		});
		expect(Buffer.from(commitment).toString("hex")).toBe(
			"3d6e026f27d31210bae7d286c1ec68fa6d35e2d0b8508dad38d32d82b0c92607",
		);
	});
	it.each([PasskeyWalletAlgorithm.Es256, PasskeyWalletAlgorithm.MlDsa44] as const)(
		"hashes the exact %s policy commitment with Node vectors",
		async (algorithm) => {
			const input = policy(algorithm);
			const expected = commitmentVector(input);
			expect(await createPasskeyWalletActivationPolicyCommitment(input)).toEqual(expected);
			const changedKey = input.rootIdentity.slice();
			changedKey[changedKey.length - 1]! ^= 1;
			for (const changed of [
				{ ...input, domain: key(8) },
				{ ...input, rpIdHash: key(9) },
				{ ...input, rootIdentity: changedKey },
				{ ...input, origins: input.origins.toReversed() },
			]) {
				const actual = await createPasskeyWalletActivationPolicyCommitment(changed);
				expect(actual).toEqual(commitmentVector(changed));
				expect(actual).not.toEqual(expected);
			}
		},
	);

	it("enforces origin count, joined byte limit and algorithm-specific identity sizes", async () => {
		const input = policy();
		const maximumOrigin = `https://${"a".repeat(184)}`;
		expect(maximumOrigin).toHaveLength(192);
		await expect(
			createPasskeyWalletActivationPolicyCommitment({ ...input, origins: [maximumOrigin] }),
		).resolves.toHaveLength(32);
		const eightOrigins = Array.from({ length: 8 }, (_, index) => `https://a${index}.example`);
		await expect(
			createPasskeyWalletActivationPolicyCommitment({ ...input, origins: eightOrigins }),
		).resolves.toHaveLength(32);
		for (const origins of [
			[],
			[...eightOrigins, "https://a8.example"],
			[origin, origin],
			[maximumOrigin, "https://b.example"],
			[`${origin}/`],
		])
			await expect(
				createPasskeyWalletActivationPolicyCommitment({ ...input, origins }),
			).rejects.toThrow();
		for (const algorithm of [
			PasskeyWalletAlgorithm.Es256,
			PasskeyWalletAlgorithm.MlDsa44,
		] as const) {
			for (const length of [32, 34, 63, 65, 1312]) {
				await expect(
					createPasskeyWalletActivationPolicyCommitment({
						...policy(algorithm),
						rootIdentity: key(2, length),
					}),
				).rejects.toThrow();
			}
		}
	});

	it("captures commitment inputs before its first await", async () => {
		const input = policy();
		const expected = commitmentVector(input);
		const pending = createPasskeyWalletActivationPolicyCommitment(input);
		input.domain.fill(0);
		input.rpIdHash.fill(0);
		input.rootIdentity.fill(0);
		input.origins.reverse();
		expect(await pending).toEqual(expected);
	});

	it.each([PasskeyWalletAlgorithm.Es256, PasskeyWalletAlgorithm.MlDsa44] as const)(
		"derives the full %s activation action and snapshots inputs",
		async (algorithm) => {
			const input = {
				...policy(algorithm),
				genesisHash: key(4),
				ceremonyContext: key(6),
				publicKey:
					algorithm === PasskeyWalletAlgorithm.Es256 ? compressedKey.slice() : key(6, 1312),
			};
			const rootIdentity =
				algorithm === PasskeyWalletAlgorithm.Es256
					? input.publicKey
					: new Uint8Array(
							createHash("shake256", { outputLength: 64 }).update(input.publicKey).digest(),
						);
			const expected = new Uint8Array([
				...key(4),
				...commitmentVector({ ...input, rootIdentity }),
				...key(6),
			]);
			expect(await encodePasskeyWalletActivationAction(input)).toEqual(expected);
			expect(expected).toHaveLength(96);
			const changedContext = await encodePasskeyWalletActivationAction({
				...input,
				ceremonyContext: key(9),
			});
			expect(changedContext.slice(0, 64)).toEqual(expected.slice(0, 64));
			expect(changedContext.slice(64)).toEqual(key(9));
			for (const ceremonyContext of [new Uint8Array(32), key(6, 31), key(6, 33)]) {
				await expect(
					encodePasskeyWalletActivationAction({ ...input, ceremonyContext }),
				).rejects.toThrow();
			}
			const changedGenesis = await encodePasskeyWalletActivationAction({
				...input,
				genesisHash: key(8),
			});
			expect(changedGenesis.slice(0, 32)).toEqual(key(8));
			expect(changedGenesis.slice(32)).toEqual(expected.slice(32));
			for (const changed of [
				{ ...input, domain: key(9) },
				{ ...input, origins: input.origins.toReversed() },
				{
					...input,
					publicKey: new Uint8Array([
						input.publicKey[0]!,
						...input.publicKey.slice(1, -1),
						input.publicKey.at(-1)! ^ 1,
					]),
				},
			])
				expect((await encodePasskeyWalletActivationAction(changed)).slice(32)).not.toEqual(
					expected.slice(32),
				);
			for (const genesisHash of [new Uint8Array(32), key(4, 31), key(4, 33)]) {
				await expect(
					encodePasskeyWalletActivationAction({ ...input, genesisHash }),
				).rejects.toThrow();
			}
			await expect(
				encodePasskeyWalletActivationAction({ ...input, publicKey: key(2, 64) }),
			).rejects.toThrow();
			const pending = encodePasskeyWalletActivationAction(input);
			input.genesisHash.fill(0);
			input.ceremonyContext.fill(0);
			input.domain.fill(0);
			input.rpIdHash.fill(0);
			input.publicKey.fill(0);
			input.origins.reverse();
			expect(await pending).toEqual(expected);
		},
	);

	it("commits the required origin list mode and rejects the retired encoding", async () => {
		const input = { ...policy(PasskeyWalletAlgorithm.MlDsa44), origins: [origin] };
		expect(await createPasskeyWalletActivationPolicyCommitment(input)).toEqual(
			commitmentVector(input),
		);
		await expect(
			createPasskeyWalletActivationPolicyCommitment({ ...input, originMode: 0 } as never),
		).rejects.toThrow();
	});

	it("retains the v1 challenge formula and binds all activation fields and the current nonce", async () => {
		const input = authorization();
		const numbers = Buffer.alloc(19);
		numbers.writeBigUInt64LE(0n, 0);
		numbers.writeBigInt64LE(input.expiry, 8);
		numbers[16] = 9;
		numbers.writeUInt16LE(96, 17);
		const expected = Buffer.concat([
			Buffer.from("vegakey-passkey-wallet-v1"),
			input.programAddress,
			input.walletAddress,
			input.domain,
			numbers,
			input.action,
		]);
		expect(encodePasskeyWalletChallenge(input)).toEqual(new Uint8Array(expected));
		expect(await createPasskeyWalletChallenge(input)).toEqual(hash(expected));
		for (const offset of [0, 31, 32, 63, 64, 95]) {
			const action = input.action.slice();
			action[offset]! ^= 1;
			expect(await createPasskeyWalletChallenge({ ...input, action })).not.toEqual(hash(expected));
		}
		for (const nonce of [1n, 2n, 0xffffffffffffffffn]) {
			const current = encodePasskeyWalletChallenge({ ...input, nonce });
			expect(
				new DataView(current.buffer).getBigUint64(
					Buffer.byteLength("vegakey-passkey-wallet-v1") + 96,
					true,
				),
			).toBe(nonce);
			expect(await createPasskeyWalletChallenge({ ...input, nonce })).not.toEqual(hash(expected));
		}
		for (const nonce of [-1n, 0x10000000000000000n])
			expect(() => encodePasskeyWalletChallenge({ ...input, nonce })).toThrow();
		for (const length of [0, 32, 63, 64, 65, 80, 95, 97])
			expect(() => encodePasskeyWalletChallenge({ ...input, action: key(4, length) })).toThrow();
		const pending = createPasskeyWalletChallenge(input);
		input.action.fill(0);
		input.domain.fill(0);
		input.programAddress.fill(0);
		input.walletAddress.fill(0);
		expect(await pending).toEqual(hash(expected));
	});

	it("builds inline activation with writable wallet and final readonly ES256 sysvar", async () => {
		const input = authorization();
		const authenticatorData = new Uint8Array([...rpIdHash, 5, 0, 0, 0, 0]);
		const challenge = await createPasskeyWalletChallenge(input);
		const assertion = {
			authenticatorData,
			clientDataJSON: new TextEncoder().encode(
				JSON.stringify({
					type: "webauthn.get",
					origin,
					challenge: Buffer.from(challenge).toString("base64url"),
				}),
			),
			signature: Uint8Array.of(0x30, 6, 2, 1, 1, 2, 1, 1),
		};
		const authorizationPayload = await encodePasskeyWalletEs256Authorization(input, assertion, {
			rpIdHash,
			origin,
		});
		const instruction = createPasskeyWalletInlineActivateInstruction({
			...input,
			authorizationPayload,
		});
		expect(instruction.data[0]).toBe(137);
		expect(instruction.data.slice(1)).toEqual(authorizationPayload);
		expect(instruction.accounts).toEqual([{ address: key(2), isWritable: true, isSigner: false }]);
		const withSysvar = withPasskeyWalletEs256InstructionsSysvar(instruction);
		expect(withSysvar.accounts.at(-1)).toEqual({
			address: PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
			isWritable: false,
			isSigner: false,
		});
		expect(instruction.accounts).toHaveLength(1);
		input.walletAddress.fill(0);
		expect(withSysvar.accounts[0]!.address).toEqual(key(2));
	});

	it.each([PasskeyWalletAlgorithm.Es256, PasskeyWalletAlgorithm.MlDsa44] as const)(
		"decodes activation flag and reserved header bytes for %s",
		(algorithm) => {
			const data = state(algorithm);
			expect(decodePasskeyWalletState(data)).toMatchObject({
				activated: false,
				nonce: 0n,
				algorithm,
			});
			new DataView(data.buffer).setBigUint64(16, 1n, true);
			expect(decodePasskeyWalletState(data)).toMatchObject({ activated: false, nonce: 1n });
			data[13] = 1;
			expect(decodePasskeyWalletState(data)).toMatchObject({ activated: true, nonce: 1n });
			for (const nonce of [2n, 0xffffffffffffffffn]) {
				new DataView(data.buffer).setBigUint64(16, nonce, true);
				expect(decodePasskeyWalletState(data).activated).toBe(true);
			}
			for (const [offset, value] of [
				[13, 2],
				[13, 255],
				[14, 1],
				[15, 1],
			]) {
				const invalid = data.slice();
				invalid[offset!] = value!;
				expect(() => decodePasskeyWalletState(invalid)).toThrow();
			}
			new DataView(data.buffer).setBigUint64(16, 0n, true);
			expect(() => decodePasskeyWalletState(data)).toThrow();
		},
	);

	it("uses normal compact low-S ES256 authorization for a real P-256 activation proof", async () => {
		const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
		const jwk = pair.publicKey.export({ format: "jwk" });
		const publicKey = new Uint8Array([
			2 | (Buffer.from(jwk.y!, "base64url")[31]! & 1),
			...Buffer.from(jwk.x!, "base64url"),
		]);
		const input = authorization();
		const authenticatorData = new Uint8Array([...rpIdHash, 5, 0, 0, 0, 1]);
		const clientDataJSON = Buffer.from(
			JSON.stringify({
				type: "webauthn.get",
				origin,
				challenge: Buffer.from(await createPasskeyWalletChallenge(input)).toString("base64url"),
				crossOrigin: false,
			}),
		);
		const message = Buffer.concat([authenticatorData, hash(clientDataJSON)]);
		const assertion = {
			authenticatorData,
			clientDataJSON: new Uint8Array(clientDataJSON),
			signature: new Uint8Array(sign("sha256", message, pair.privateKey)),
		};
		const expected = await encodePasskeyWalletEs256Authorization(input, assertion, {
			origin,
			rpIdHash,
		});
		const snapshotPolicy = { origin, rpIdHash: rpIdHash.slice() };
		const pending = encodePasskeyWalletEs256Authorization(input, assertion, snapshotPolicy);
		const precompile = await createPasskeyWalletEs256VerifyInstruction({ publicKey, assertion });
		input.action.fill(0);
		assertion.authenticatorData.fill(0);
		assertion.clientDataJSON.fill(0);
		assertion.signature.fill(0);
		snapshotPolicy.rpIdHash.fill(0);
		snapshotPolicy.origin = "https://other.example";
		expect(await pending).toEqual(expected);
		expect(new DataView(expected.buffer).getBigUint64(0, true)).toBe(0n);
		expect(new DataView(expected.buffer).getUint16(16, true)).toBe(96);
		expect(expected.slice(18, 114)).toEqual(new Uint8Array([...key(4), ...key(5), ...key(6)]));
		const signature = expected.slice(-64);
		expect(
			verify("sha256", message, { key: pair.publicKey, dsaEncoding: "ieee-p1363" }, signature),
		).toBe(true);
		const order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
		expect(BigInt(`0x${Buffer.from(signature.slice(32)).toString("hex")}`)).toBeLessThanOrEqual(
			order / 2n,
		);
		expect(precompile.data.slice(49, 113)).toEqual(signature);
		expect(precompile.data.slice(113)).toEqual(new Uint8Array(message));
	});
});
