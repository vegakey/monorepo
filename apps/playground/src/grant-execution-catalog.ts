import { Keypair } from "@solana/web3.js";
import {
	compilePasskeyWalletPermissionPolicy,
	decodePasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";
import type { VegakeyEmailUser } from "@vegakey/widget";
import {
	accountGrantExecutionBindings,
	type AccountProgramGrantDependencies,
} from "./account-program-grant";
import type { PlaygroundGrantOptions } from "./grant-examples";

export interface GrantExecutionAccount {
	readonly signerAddress: string;
	readonly options: PlaygroundGrantOptions;
}

export interface GrantExecutionAccountListInput {
	signal: AbortSignal;
	expectedIdentity?: VegakeyEmailUser;
}

const changed = () =>
	new Error("Your account or wallet changed. Reload the playground before continuing.");
const invalid = () => new Error("The saved grant is invalid. Retain this browser’s grant storage.");

/** Public metadata for concrete completed grants; custody remains untouched until execution. */
export async function listSavedGrantExecutionAccounts(
	deps: AccountProgramGrantDependencies,
	input: GrantExecutionAccountListInput,
): Promise<readonly GrantExecutionAccount[]> {
	const { binding, bindingKey, grantScope, optionKey, validateSavedNative } =
		accountGrantExecutionBindings;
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
		// Adapters can reuse mutable objects. Pin the entire read before the next await.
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
		const accounts: GrantExecutionAccount[] = [];
		for (const [signerAddress, saved] of Object.entries(record.completed)) {
			optionKey(saved.options);
			if (
				!(saved.publicKey instanceof Uint8Array) ||
				!(saved.signerSecret instanceof Uint8Array) ||
				!(saved.policy instanceof Uint8Array)
			)
				throw invalid();
			// Match execution's saved-record validation without opening, migrating or
			// classifying browser/software custody. Native records have no delegate key.
			validateSavedNative(saved);
			const allocation = await Keypair.fromSecretKey(saved.signerSecret);
			await check();
			if (allocation.publicKey.toBase58() !== signerAddress) throw invalid();
			const policy = await compilePasskeyWalletPermissionPolicy(
				decodePasskeyWalletPermissionPolicy(saved.policy),
			);
			await check();
			if (
				policy.bytes.length !== saved.policy.length ||
				policy.bytes.some((byte, index) => byte !== saved.policy[index])
			)
				throw invalid();
			// Copy only public option fields, including the exact native authority.
			const options: PlaygroundGrantOptions = Object.freeze({
				signing: saved.options.signing,
				...(saved.options.keySource !== undefined ? { keySource: saved.options.keySource } : {}),
				permission: saved.options.permission,
				duration: saved.options.duration,
				transactionLimit: saved.options.transactionLimit,
				...(typeof saved.options.recipient === "string"
					? { recipient: saved.options.recipient }
					: {}),
				...(saved.options.authority
					? {
							authority: Object.freeze({
								kind: saved.options.authority.kind,
								address: saved.options.authority.address,
							}),
						}
					: {}),
			});
			accounts.push(Object.freeze({ signerAddress, options }));
		}
		await check();
		return Object.freeze(accounts);
	});
	// A lock adapter may yield while releasing. Never publish a stale account's metadata.
	await check();
	return result;
}
