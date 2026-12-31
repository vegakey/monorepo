import { Keypair } from "@solana/web3.js";
import {
	decodePasskeyWalletPermissionPolicy,
	encodePasskeyWalletPermissionPolicy,
	getPasskeyWalletAlgorithmAdapter,
} from "@vegakey/sdk/passkey-wallet";
import type { VegakeyEmailUser } from "@vegakey/widget";
import {
	accountGrantExecutionBindings,
	type AccountProgramGrantDependencies,
} from "./account-program-grant";
import { assertBurnerDelegateCustody } from "./account-delegate-burner";
import type { PlaygroundGrantOptions } from "./grant-examples";

export interface GrantBurnerKeypair {
	readonly signerAddress: string;
	readonly options: PlaygroundGrantOptions;
	readonly hasGrant: boolean;
}

export interface GrantBurnerListInput {
	signal: AbortSignal;
	expectedIdentity?: VegakeyEmailUser;
}

const changed = () =>
	new Error("Your account or wallet changed. Reload the playground before continuing.");
const invalid = () =>
	new Error("The saved burner grant is invalid. Retain this browser’s grant storage.");

/** Reads explicitly marked burner custody in the current immutable wallet scope. */
export async function listSavedGrantBurners(
	deps: AccountProgramGrantDependencies,
	input: GrantBurnerListInput,
): Promise<readonly GrantBurnerKeypair[]> {
	const { binding, bindingKey, grantScope, optionKey } = accountGrantExecutionBindings;
	const { signal } = input;
	const { network, origin } = deps;
	const expectedIdentityId = input.expectedIdentity?.id;
	const hasExpectedIdentity = input.expectedIdentity !== undefined;
	signal.throwIfAborted();
	const initialIdentity = await deps.getSession(signal);
	signal.throwIfAborted();
	if (!initialIdentity?.id) throw new Error("Sign in before using a saved grant.");
	const identity = Object.freeze({ ...initialIdentity });
	if (hasExpectedIdentity && identity.id !== expectedIdentityId) throw changed();
	const bound = binding(
		await deps.getWallet({ expectedIdentity: identity, signal }),
		network,
		origin,
	);
	signal.throwIfAborted();
	if (bound.accountId !== identity.id) throw changed();
	const pinned = bindingKey(bound);
	const scope = grantScope(origin, identity.id, bound);
	async function check() {
		signal.throwIfAborted();
		if (deps.network !== network || deps.origin !== origin) throw changed();
		if ((await deps.getSession(signal))?.id !== identity.id) throw changed();
		signal.throwIfAborted();
		const current = binding(
			await deps.getWallet({ expectedIdentity: identity, signal }),
			network,
			origin,
		);
		signal.throwIfAborted();
		if (current.accountId !== identity.id || bindingKey(current) !== pinned) throw changed();
		if ((await deps.getSession(signal))?.id !== identity.id) throw changed();
		signal.throwIfAborted();
		if (deps.network !== network || deps.origin !== origin) throw changed();
	}
	await check();
	const result = await deps.lock(`vegakey-account-program-grant:${scope}`, signal, async () => {
		await check();
		const loaded = await deps.store.read(scope);
		// An adapter may retain or reuse its returned object. Never enumerate it across an await.
		const record = loaded ? structuredClone(loaded) : null;
		await check();
		if (!record) return Object.freeze([]);
		if (
			record.version !== 1 ||
			record.binding !== pinned ||
			!record.completed ||
			typeof record.completed !== "object" ||
			Array.isArray(record.completed)
		)
			throw invalid();
		const burners: GrantBurnerKeypair[] = [];
		const candidates = [
			...Object.entries(record.completed).map(([signerAddress, saved]) => ({
				signerAddress,
				saved,
				hasGrant: true,
			})),
			...(record.ongoing
				? [{ signerAddress: undefined, saved: record.ongoing, hasGrant: false }]
				: []),
		];
		for (const candidate of candidates) {
			const { saved, hasGrant } = candidate;
			// In particular, historical plaintext custody is never relabeled as a burner.
			if (saved?.options?.keySource !== "burner") continue;
			optionKey(saved.options);
			if (
				!(saved.publicKey instanceof Uint8Array) ||
				!(saved.signerSecret instanceof Uint8Array) ||
				!(saved.policy instanceof Uint8Array) ||
				(saved.secretKey !== undefined && !(saved.secretKey instanceof Uint8Array)) ||
				(saved.winternitzKeyHandle !== undefined && typeof saved.winternitzKeyHandle !== "string")
			)
				throw invalid();
			assertBurnerDelegateCustody(saved);
			getPasskeyWalletAlgorithmAdapter(saved.options.signing).validatePublicKey(saved.publicKey);
			const policy = encodePasskeyWalletPermissionPolicy(
				decodePasskeyWalletPermissionPolicy(saved.policy),
			);
			if (
				policy.length !== saved.policy.length ||
				policy.some((byte, index) => byte !== saved.policy[index])
			)
				throw invalid();
			const allocation = await Keypair.fromSecretKey(saved.signerSecret);
			await check();
			const signerAddress = allocation.publicKey.toBase58();
			if (candidate.signerAddress !== undefined && candidate.signerAddress !== signerAddress)
				throw invalid();
			if (burners.some((burner) => burner.signerAddress === signerAddress)) continue;
			// Allowlist public option fields; saved objects can contain unknown historical fields.
			const options: PlaygroundGrantOptions = Object.freeze({
				signing: saved.options.signing,
				keySource: "burner",
				permission: saved.options.permission,
				duration: saved.options.duration,
				transactionLimit: saved.options.transactionLimit,
				...(typeof saved.options.recipient === "string"
					? { recipient: saved.options.recipient }
					: {}),
			});
			burners.push(Object.freeze({ signerAddress, options, hasGrant }));
		}
		await check();
		return Object.freeze(burners);
	});
	// Lock adapters can yield while releasing; do not publish metadata after an account change.
	await check();
	return result;
}
