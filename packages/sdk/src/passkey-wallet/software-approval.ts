import {
	createPasskeyWalletChallenge,
	encodePasskeyWalletAssertionMessage,
	WinternitzRevokeRequiredError,
	type PasskeyWalletAssertion,
	type PasskeyWalletAuthorization,
} from "../passkey-wallet";
import { base64url, bytes } from "./bytes";
import {
	PasskeyWalletAuthorizationConfirmedError,
	PasskeyWalletAuthorizationRecoveryError,
	type createRecoveryCoordinator,
} from "./recovery";

/** Software-only WebAuthn synthesis and one-time authorization retention. Native assertions
 * never pass through this helper: their variable signed bytes remain authenticator-owned. */
export async function prepareSoftwareApproval(input: {
	authorization: PasskeyWalletAuthorization;
	rpIdHash: Uint8Array;
	origin: string;
	sign(message: Uint8Array, signal?: AbortSignal): Promise<Uint8Array>;
	signal?: AbortSignal | undefined;
	encode(
		authorization: PasskeyWalletAuthorization,
		assertion: PasskeyWalletAssertion,
	): Promise<Uint8Array>;
	oneTime?:
		| {
				recovery: ReturnType<typeof createRecoveryCoordinator>;
				retryId?: string | undefined;
				signerAddress: string;
				binding: string;
				signatureSize: number;
				preview(content: Uint8Array): Promise<Uint8Array>;
		  }
		| undefined;
}) {
	const { oneTime, signal } = input;
	let authorization = input.authorization;
	let recoveryId: string | undefined;
	try {
		const retained = oneTime?.retryId
			? await oneTime.recovery.authorization(oneTime.retryId)
			: undefined;
		const chainTime = authorization.expiry - 300n;
		if (retained)
			authorization = {
				...authorization,
				nonce: retained.authorization.nonce,
				expiry: retained.authorization.expiry,
			};
		const challenge = await createPasskeyWalletChallenge(authorization);
		signal?.throwIfAborted();
		const authenticatorData = new Uint8Array(37);
		authenticatorData.set(input.rpIdHash);
		authenticatorData[32] = 5;
		const clientDataJSON = new TextEncoder().encode(
			JSON.stringify({
				type: "webauthn.get",
				challenge: base64url(challenge),
				origin: input.origin,
				crossOrigin: false,
			}),
		);
		let savedAssertion: PasskeyWalletAssertion | undefined;
		if (oneTime) {
			// Measure the complete inline envelope before durable reservation and signing.
			const content = await input.encode(authorization, {
				authenticatorData,
				clientDataJSON,
				signature: new Uint8Array(oneTime.signatureSize).fill(1),
			});
			const wire = await oneTime.preview(content);
			const template = new Uint8Array(wire.length + content.length);
			template.set(wire);
			template.set(content, wire.length);
			const begun = await oneTime.recovery.beginAuthorization(
				{
					signerAddress: oneTime.signerAddress,
					binding: oneTime.binding,
					authorization,
					template,
				},
				oneTime.retryId,
			);
			recoveryId = begun.id;
			savedAssertion = begun.assertion;
			if (authorization.expiry <= chainTime)
				throw new WinternitzRevokeRequiredError(
					"The retained Winternitz authorization expired. Revoke the grant with the root passkey; never sign a replacement message with this key.",
				);
		}
		const signature =
			savedAssertion?.signature ??
			(await input.sign(
				await encodePasskeyWalletAssertionMessage({ authenticatorData, clientDataJSON }),
				signal,
			));
		signal?.throwIfAborted();
		const returned = savedAssertion ?? { authenticatorData, clientDataJSON, signature };
		const assertion: PasskeyWalletAssertion = {
			authenticatorData: bytes(returned.authenticatorData, undefined, "authenticator data"),
			clientDataJSON: bytes(returned.clientDataJSON, undefined, "client JSON"),
			signature: bytes(returned.signature, undefined, "signature"),
		};
		const content = await input.encode(authorization, assertion);
		if (oneTime) await oneTime.recovery.saveAssertion(assertion);
		return { authorization, assertion, content, recoveryId };
	} catch (error) {
		if (
			error instanceof WinternitzRevokeRequiredError ||
			error instanceof PasskeyWalletAuthorizationConfirmedError ||
			error instanceof PasskeyWalletAuthorizationRecoveryError
		)
			throw error;
		if (recoveryId) throw new PasskeyWalletAuthorizationRecoveryError(recoveryId, error);
		throw error;
	}
}
