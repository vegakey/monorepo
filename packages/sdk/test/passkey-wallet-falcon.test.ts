import { PasskeyWalletAlgorithm } from "../src/passkey-wallet";
// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import independentFixture from "../../../programs/vega/tests/fixtures/falcon-wallet.json";
import {
	PASSKEY_WALLET_FALCON_ACCOUNT_SIZE,
	PASSKEY_WALLET_FALCON_PUBLIC_KEY_SIZE,
	PASSKEY_WALLET_FALCON_SIGNATURE_SIZE,
	createPasskeyWalletActivationPolicyCommitment,
	createPasskeyWalletChallenge,
	createPasskeyWalletInlineFalconInitializeInstruction,
	createPasskeyWalletInlineActivateInstruction,
	createPasskeyWalletInlineBatchExecuteInstruction,
	createPasskeyWalletInlineExecuteInstruction,
	createPasskeyWalletInlineRevokeSignerInstruction,
	decodePasskeyWalletState,
	encodePasskeyWalletActivationAction,
	encodePasskeyWalletAssertionMessage,
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletBatchAction,
	encodePasskeyWalletCpiAction,
	encodePasskeyWalletEs256Authorization,
	encodePasskeyWalletFalconAuthorization,
	encodePasskeyWalletFalconInitialization,
	getPasskeyWalletAccountSize,
	getPasskeyWalletAlgorithmAdapter,
	getPasskeyWalletPublicKeySize,
	normalizePasskeyWalletFalconSignature,
	requestPasskeyWalletAssertion,
	type PasskeyWalletAuthorization,
} from "../src/passkey-wallet";

const key = (value: number, length = 32) => new Uint8Array(length).fill(value);
const text = (value: string) => new TextEncoder().encode(value);
const hash = (value: Uint8Array) => new Uint8Array(createHash("sha256").update(value).digest());
const fromHex = (value: string) => new Uint8Array(Buffer.from(value, "hex"));
const toHex = (value: Uint8Array) => Buffer.from(value).toString("hex");
const common = { programAddress: key(1), walletAddress: key(2) };
const origin = "https://wallet.example";
const origins = [origin, "https://account.example"];
const rpIdHash = hash(text("wallet.example"));
const publicKey = key(7, 897);
publicKey[0] = 0x09;
const initialization = () => ({ domain: key(3), rpIdHash, origins, publicKey });
// Shape fixtures only: Falcon cryptographic verification is covered independently in Rust.
function signature(length = 617): Uint8Array {
	const bytes = key(11, length);
	bytes[0] = 0x39;
	return bytes;
}
function authorization(
	kind: PasskeyWalletAuthorization["kind"],
	action: Uint8Array,
): PasskeyWalletAuthorization {
	return {
		programAddress: key(1),
		walletAddress: key(2),
		domain: key(3),
		nonce: 7n,
		expiry: 1800000300n,
		kind,
		action,
	};
}
// Independent byte construction avoids making the assertion depend on the SDK challenge encoder.
function challenge(input: PasskeyWalletAuthorization): Uint8Array {
	const numbers = Buffer.alloc(19);
	numbers.writeBigUInt64LE(input.nonce, 0);
	numbers.writeBigInt64LE(input.expiry, 8);
	numbers[16] = input.kind;
	numbers.writeUInt16LE(input.action.length, 17);
	return hash(
		Buffer.concat([
			Buffer.from(
				[13, 19, 21].includes(input.kind)
					? "vegakey-passkey-wallet-revocation-v1"
					: "vegakey-passkey-wallet-v1",
			),
			input.programAddress,
			input.walletAddress,
			input.domain,
			numbers,
			input.action,
		]),
	);
}
function proof(input: PasskeyWalletAuthorization) {
	const authenticatorData = new Uint8Array(37);
	authenticatorData.set(rpIdHash);
	authenticatorData[32] = 0x1d;
	return {
		authenticatorData,
		clientDataJSON: text(
			`{ "type":"webauthn.get", "challenge":"${Buffer.from(challenge(input)).toString("base64url")}", "origin":"${origin}", "crossOrigin":false, "browser":{"extra":true} }`,
		),
		signature: signature(),
	};
}
function state(): Uint8Array {
	const bytes = new Uint8Array(1440);
	bytes.set(text("VGWAL001"));
	bytes[9] = 251;
	bytes[11] = 1;
	bytes[12] = 2;
	bytes[13] = 1;
	new DataView(bytes.buffer).setBigUint64(16, 8n, true);
	bytes.set(key(3), 24);
	bytes.set(rpIdHash, 56);
	const storage = text(origins.join("\n"));
	new DataView(bytes.buffer).setUint16(88, storage.length, true);
	bytes.set(storage, 90);
	bytes.set(key(17, 1024), 384);
	bytes.set(hash(publicKey), 1408);
	return bytes;
}
function policyVector(input = initialization(), algorithmByte = 2): Uint8Array {
	const storage = Buffer.from(input.origins.join("\n"));
	const length = Buffer.alloc(2);
	length.writeUInt16LE(storage.length);
	return hash(
		Buffer.concat([
			Buffer.from("vegakey-passkey-wallet-activation-v1"),
			input.domain,
			input.rpIdHash,
			Buffer.from([1]),
			length,
			storage,
			Buffer.from([algorithmByte]),
			hash(input.publicKey),
		]),
	);
}
afterEach(() => vi.unstubAllGlobals());

describe("Falcon-512 wallet wire and state", () => {
	it("preserves the independent PQClean/Rust fixture but rejects its pre-upgrade revocation domain", async () => {
		const f = independentFixture;
		const rawKey = fromHex(f.rawPublicKeyHex);
		const paddedSignature = fromHex(f.signatureHex);
		const input: PasskeyWalletAuthorization = {
			programAddress: fromHex(f.programHex),
			walletAddress: fromHex(f.walletHex),
			domain: fromHex(f.domainHex),
			nonce: BigInt(f.nonce),
			expiry: BigInt(f.expiry),
			kind: 13,
			action: key(4),
		};
		const assertion = {
			authenticatorData: fromHex(f.authenticatorDataHex),
			clientDataJSON: fromHex(f.clientDataJSONHex),
			signature: paddedSignature.slice(0, f.detachedSignatureLength),
		};
		const policy = {
			domain: input.domain,
			rpIdHash: fromHex(f.rpIdHashHex),
			origins: f.origins.split("\n"),
			publicKey: rawKey,
		};
		expect(f.algorithm).toBe(PasskeyWalletAlgorithm.Falcon512);
		expect(f.kind).toBe(4);
		expect(normalizePasskeyWalletFalconSignature(assertion.signature)).toEqual(paddedSignature);
		expect(toHex(await createPasskeyWalletChallenge(input))).not.toBe(f.challengeHex);
		expect(toHex(await encodePasskeyWalletAssertionMessage(assertion))).toBe(f.signedMessageHex);
		expect(
			toHex(
				getPasskeyWalletAlgorithmAdapter(
					PasskeyWalletAlgorithm.Falcon512,
				).rootIdentityFromPublicKey(rawKey),
			),
		).toBe(f.rootIdentityHashHex);
		const initializationPayload = encodePasskeyWalletFalconInitialization(policy);
		expect(toHex(initializationPayload)).toBe(f.initializationHex);
		expect(
			toHex(
				createPasskeyWalletInlineFalconInitializeInstruction({
					programAddress: input.programAddress,
					walletAddress: input.walletAddress,
					initializationPayload,
				}).data,
			),
		).toBe(f.inlineInitializationHex);
		await expect(
			encodePasskeyWalletFalconAuthorization(input, assertion, {
				rpIdHash: policy.rpIdHash,
				origin: f.origin,
			}),
		).rejects.toThrow();
		expect(
			toHex(
				await createPasskeyWalletActivationPolicyCommitment({
					...policy,
					algorithm: PasskeyWalletAlgorithm.Falcon512,
					rootIdentity: hash(rawKey),
				}),
			),
		).toBe(f.activationPolicyHex);
		const activation = fromHex(f.activationActionHex);
		expect(
			await encodePasskeyWalletActivationAction({
				...policy,
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				genesisHash: activation.slice(0, 32),
				ceremonyContext: activation.slice(64),
			}),
		).toEqual(activation);
		const decodedState = state();
		decodedState.set(fromHex(f.preparedPublicKeyHex), 384);
		decodedState.set(fromHex(f.rootIdentityHashHex), 1408);
		expect(toHex(decodePasskeyWalletState(decodedState).preparedVerifyingKey)).toBe(
			f.preparedPublicKeyHex,
		);
		expect(toHex(decodePasskeyWalletState(decodedState).rootIdentity)).toBe(f.rootIdentityHashHex);
	});

	it("uses frozen adapters for algorithm selection and rejects unknown registry keys", () => {
		expect(getPasskeyWalletAlgorithmAdapter()).toBe(
			getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.MlDsa44),
		);
		for (const [algorithm, id, size, keySize, signatureSize, tag] of [
			[PasskeyWalletAlgorithm.MlDsa44, 0, 20928, 1312, 2420, 7],
			[PasskeyWalletAlgorithm.Es256, 1, 20928, 33, 64, 8],
			[PasskeyWalletAlgorithm.Falcon512, 2, 1440, 897, 666, 11],
		] as const) {
			const adapter = getPasskeyWalletAlgorithmAdapter(algorithm);
			expect(Object.isFrozen(adapter)).toBe(true);
			expect(adapter).toMatchObject({
				algorithm,
				id,
				accountSize: size,
				publicKeySize: keySize,
				signatureSize,
				initializationTag: tag,
			});
		}
		const adapter = getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Falcon512);
		expect(adapter.rootIdentityFromPublicKey(publicKey)).toEqual(hash(publicKey));
		expect(adapter.encodeAuthorization).toBe(encodePasskeyWalletFalconAuthorization);
		expect(adapter.encodeInitialization(initialization())).toEqual(
			encodePasskeyWalletFalconInitialization(initialization()),
		);
		for (const invalid of ["falcon-1024", "constructor", "__proto__", "", null]) {
			expect(() => getPasskeyWalletAlgorithmAdapter(invalid as never)).toThrow();
		}
	});

	it("selects exact algorithm-specific sizes with ML-DSA defaults", () => {
		expect(PASSKEY_WALLET_FALCON_PUBLIC_KEY_SIZE).toBe(897);
		expect(PASSKEY_WALLET_FALCON_SIGNATURE_SIZE).toBe(666);
		expect(PASSKEY_WALLET_FALCON_ACCOUNT_SIZE).toBe(1440);
		expect(getPasskeyWalletAccountSize()).toBe(20928);
		expect(getPasskeyWalletAccountSize(PasskeyWalletAlgorithm.Es256)).toBe(20928);
		expect(getPasskeyWalletAccountSize(PasskeyWalletAlgorithm.Falcon512)).toBe(1440);
		expect(getPasskeyWalletPublicKeySize()).toBe(1312);
		expect(getPasskeyWalletPublicKeySize(PasskeyWalletAlgorithm.Es256)).toBe(33);
		expect(getPasskeyWalletPublicKeySize(PasskeyWalletAlgorithm.Falcon512)).toBe(897);
	});

	it("encodes raw key and exact ordered origins with inline initialization tag 139", async () => {
		const payload = encodePasskeyWalletFalconInitialization(initialization());
		const storage = text(origins.join("\n"));
		expect(payload).toEqual(
			new Uint8Array([...key(3), ...rpIdHash, storage.length, 0, ...storage, ...publicKey]),
		);
		const inline = createPasskeyWalletInlineFalconInitializeInstruction({
			...common,
			initializationPayload: payload,
		});
		expect(inline.data).toEqual(new Uint8Array([139, ...payload]));
		expect(inline.accounts).toEqual([{ address: key(2), isSigner: true, isWritable: true }]);
		payload.fill(0);
		expect(inline.data[1]).toBe(3);
	});

	it("rejects incorrect raw key headers, lengths and origin policies at initialization", async () => {
		for (const invalid of [key(9, 896), key(9, 898), key(2, 33), key(7, 1312), key(0x0a, 897)]) {
			expect(() =>
				encodePasskeyWalletFalconInitialization({ ...initialization(), publicKey: invalid }),
			).toThrow();
		}
		for (const invalidOrigins of [
			[],
			[origin, origin],
			[origin + "/"],
			[origin, ""],
			["https://*.example"],
			Array.from({ length: 9 }, (_, i) => `https://a${i}.example`),
		]) {
			expect(() =>
				encodePasskeyWalletFalconInitialization({ ...initialization(), origins: invalidOrigins }),
			).toThrow();
		}
		const payload = encodePasskeyWalletFalconInitialization(initialization());
		const badHeader = payload.slice();
		badHeader[badHeader.length - 897] = 0x0a;
		for (const invalid of [payload.slice(0, -1), new Uint8Array([...payload, 0]), badHeader]) {
			expect(() =>
				createPasskeyWalletInlineFalconInitializeInstruction({
					...common,
					initializationPayload: invalid,
				}),
			).toThrow();
		}
	});

	it("normalizes compressed signatures to an owned zero-padded 666-byte wire field", () => {
		for (const length of [41, 617, 665, 666]) {
			const compressed = signature(length);
			const normalized = normalizePasskeyWalletFalconSignature(compressed);
			expect(normalized).toHaveLength(666);
			expect(normalized.slice(0, length)).toEqual(compressed);
			expect(normalized.slice(length)).toEqual(new Uint8Array(666 - length));
			compressed.fill(0);
			expect(normalized[0]).toBe(0x39);
		}
		for (const invalid of [
			signature(40),
			signature(667),
			signature(2420),
			key(0x38, 666),
			key(0x3a, 41),
		]) {
			expect(() => normalizePasskeyWalletFalconSignature(invalid)).toThrow();
		}
	});

	it("decodes only 1440-byte algorithm-2 state and separates prepared bytes from its root digest", () => {
		const bytes = state();
		const decoded = decodePasskeyWalletState(bytes);
		expect(decoded).toMatchObject({
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: null,
			activated: true,
			nonce: 8n,
			originMode: 1,
			origins,
			vaultBump: 251,
		});
		expect(decoded.preparedVerifyingKey).toEqual(key(17, 1024));
		expect(decoded.rootIdentity).toEqual(hash(publicKey));
		expect(decoded.publicKeyHash).toEqual(hash(publicKey));
		bytes.fill(0);
		expect(decoded.rootIdentity).toEqual(hash(publicKey));
		for (const invalid of [
			state().slice(0, -1),
			new Uint8Array([...state(), 0]),
			new Uint8Array([...state(), ...new Uint8Array(20928 - 1440)]),
		]) {
			expect(() => decodePasskeyWalletState(invalid)).toThrow();
		}
		for (const [offset, value] of [
			[0, 0],
			[8, 2],
			[11, 0],
			[12, 0],
			[12, 1],
			[12, 3],
			[13, 2],
			[14, 1],
			[282, 1],
			[376, 1],
		]) {
			const invalid = state();
			invalid[offset!] = value!;
			expect(() => decodePasskeyWalletState(invalid)).toThrow();
		}
	});

	it("binds activation to SHA256(raw key), algorithm 2 and every immutable policy field", async () => {
		const input = {
			...initialization(),
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			genesisHash: key(4),
			ceremonyContext: key(6),
		};
		const expected = policyVector();
		const action = await encodePasskeyWalletActivationAction(input);
		expect(action).toEqual(new Uint8Array([...key(4), ...expected, ...key(6)]));
		expect(
			await createPasskeyWalletActivationPolicyCommitment({
				...input,
				rootIdentity: hash(publicKey),
			}),
		).toEqual(expected);
		expect(expected).not.toEqual(policyVector(initialization(), 0));
		expect(expected).not.toEqual(policyVector(initialization(), 1));
		for (const change of [
			{ domain: key(8) },
			{ rpIdHash: key(8) },
			{ origins: origins.toReversed() },
			{ origins: [origin, "https://other.example"] },
			{ publicKey: new Uint8Array([0x09, ...key(8, 896)]) },
		]) {
			const changed = await encodePasskeyWalletActivationAction({ ...input, ...change });
			expect(changed.slice(32, 64)).not.toEqual(expected);
		}
		for (const change of [{ genesisHash: key(8) }, { ceremonyContext: key(8) }]) {
			const changed = await encodePasskeyWalletActivationAction({ ...input, ...change });
			expect(changed).not.toEqual(action);
			expect(changed.slice(32, 64)).toEqual(expected);
		}
		await expect(
			createPasskeyWalletActivationPolicyCommitment({
				...input,
				originMode: 0 as never,
				origins: [origin],
				rootIdentity: hash(publicKey),
			}),
		).rejects.toThrow();
	});

	it.each([2, 9, 10, 13] as const)(
		"binds kind %i proof to policy, addresses, nonce, expiry and exact action",
		async (kind) => {
			const cpi = {
				targetProgram: key(5),
				accounts: [{ address: key(6), isSigner: true, isWritable: true }],
				data: Uint8Array.of(8),
			};
			const batch = { instructions: [cpi] };
			const action =
				kind === 2
					? encodePasskeyWalletCpiAction(cpi)
					: kind === 9
						? new Uint8Array([...key(4), ...policyVector(), ...key(6)])
						: kind === 10
							? await encodePasskeyWalletBatchAction(batch)
							: key(4);
			const input = authorization(kind, action);
			const assertion = proof(input);
			expect(await createPasskeyWalletChallenge(input)).toEqual(challenge(input));
			const payload = await encodePasskeyWalletFalconAuthorization(input, assertion, {
				rpIdHash,
				origin,
			});
			const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
			expect(view.getBigUint64(0, true)).toBe(input.nonce);
			expect(view.getBigInt64(8, true)).toBe(input.expiry);
			expect(view.getUint16(16, true)).toBe(action.length);
			expect(payload.slice(18, 18 + action.length)).toEqual(action);
			expect(view.getUint16(18 + action.length, true)).toBe(37);
			expect(payload.slice(20 + action.length, 57 + action.length)).toEqual(
				assertion.authenticatorData,
			);
			expect(payload.slice(59 + action.length, -666)).toEqual(assertion.clientDataJSON);
			expect(payload.slice(-666)).toEqual(
				normalizePasskeyWalletFalconSignature(assertion.signature),
			);
			for (const change of [
				{ programAddress: key(99) },
				{ walletAddress: key(99) },
				{ domain: key(99) },
				{ nonce: 8n },
				{ expiry: input.expiry + 1n },
				{ action: new Uint8Array([...action.slice(0, -1), action.at(-1)! ^ 1]) },
			]) {
				await expect(
					encodePasskeyWalletFalconAuthorization({ ...input, ...change }, assertion, {
						rpIdHash,
						origin,
					}),
				).rejects.toThrow();
			}
			await expect(
				encodePasskeyWalletFalconAuthorization(input, assertion, { rpIdHash: key(99), origin }),
			).rejects.toThrow();
			await expect(
				encodePasskeyWalletFalconAuthorization(input, assertion, { rpIdHash, origin: origins[1]! }),
			).rejects.toThrow();
			for (const flags of [0, 1, 4, 0x15, 0x25, 0x85]) {
				const auth = assertion.authenticatorData.slice();
				auth[32] = flags;
				await expect(
					encodePasskeyWalletFalconAuthorization(
						input,
						{ ...assertion, authenticatorData: auth },
						{ rpIdHash, origin },
					),
				).rejects.toThrow();
			}
			await expect(
				encodePasskeyWalletAuthorization(input, assertion, { rpIdHash, origin }),
			).rejects.toThrow();
			await expect(
				encodePasskeyWalletEs256Authorization(input, assertion, { rpIdHash, origin }),
			).rejects.toThrow();
			for (const invalidSignature of [key(0, 64), key(0, 2420), signature(667)]) {
				await expect(
					encodePasskeyWalletFalconAuthorization(
						input,
						{ ...assertion, signature: invalidSignature },
						{ rpIdHash, origin },
					),
				).rejects.toThrow();
			}
			const build = async (authorizationPayload: Uint8Array) => {
				if (kind === 2)
					return createPasskeyWalletInlineExecuteInstruction({
						...common,
						vaultAddress: key(6),
						action: cpi,
						authorizationPayload,
					});
				if (kind === 10)
					return createPasskeyWalletInlineBatchExecuteInstruction({
						...common,
						vaultAddress: key(6),
						action: batch,
						authorizationPayload,
					});
				const builder =
					kind === 9
						? createPasskeyWalletInlineActivateInstruction
						: createPasskeyWalletInlineRevokeSignerInstruction;
				return builder({ ...common, signerAddress: key(4), authorizationPayload });
			};
			const inline = await build(payload);
			expect(inline.data).toEqual(new Uint8Array([0x80 | kind, ...payload]));
			expect(inline.accounts.every((meta) => !meta.isSigner)).toBe(true);
			for (const invalid of [
				payload.slice(0, -1),
				payload.slice(0, -(666 - assertion.signature.length)),
				new Uint8Array([...payload, 0]),
			]) {
				await expect(build(invalid)).rejects.toThrow();
			}
		},
	);

	it("enforces known client JSON fields while preserving signed browser metadata", async () => {
		const input = authorization(13, key(4));
		const assertion = proof(input);
		const json = new TextDecoder().decode(assertion.clientDataJSON);
		for (const invalid of [
			json.replace("webauthn.get", "webauthn.create"),
			json.replace('"crossOrigin":false', '"crossOrigin":true'),
			json.replace(/}$/, `,"origin":"${origin}"}`),
			json.replace(/}$/, ',"challenge":"substituted"}'),
			json.replace(/}$/, ',"topOrigin":null}'),
			json + "{}",
			json.replace('"extra":true', '"extra":}'),
		]) {
			await expect(
				encodePasskeyWalletFalconAuthorization(
					input,
					{ ...assertion, clientDataJSON: text(invalid) },
					{ rpIdHash, origin },
				),
			).rejects.toThrow();
		}
	});

	it("snapshots the custom signer proof and policy before asynchronous hashing", async () => {
		const input = authorization(9, new Uint8Array([...key(4), ...policyVector(), ...key(6)]));
		const assertion = proof(input);
		const policy = { rpIdHash: rpIdHash.slice(), origin };
		const expected = await encodePasskeyWalletFalconAuthorization(input, assertion, policy);
		const pending = encodePasskeyWalletFalconAuthorization(input, assertion, policy);
		input.programAddress.fill(0);
		input.walletAddress.fill(0);
		input.domain.fill(0);
		input.action.fill(0);
		assertion.authenticatorData.fill(0);
		assertion.clientDataJSON.fill(0);
		assertion.signature.fill(0);
		policy.rpIdHash.fill(0);
		policy.origin = origins[1]!;
		expect(await pending).toEqual(expected);
	});

	it("rejects Falcon browser assertion requests before accessing navigator", async () => {
		const get = vi.fn();
		vi.stubGlobal("navigator", { credentials: { get } });
		await expect(
			requestPasskeyWalletAssertion({
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				rpId: "wallet.example",
				challenge: key(4),
			}),
		).rejects.toThrow();
		expect(get).not.toHaveBeenCalled();
		vi.stubGlobal("navigator", undefined);
		await expect(
			requestPasskeyWalletAssertion({
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				rpId: "wallet.example",
				challenge: key(4),
			}),
		).rejects.toThrow(/Falcon|falcon/);
	});
});
