import type {
	WinternitzDelegateRecord,
	WinternitzDelegateStore,
} from "@vegakey/sdk/passkey-wallet";
import { decryptDelegateSecret, encryptDelegateSecret } from "./account-delegate-protection";
import {
	createProtectedWinternitzStore,
	type ProtectedWinternitzStore,
} from "./account-program-grant-storage";

let browserStore: ProtectedWinternitzStore | undefined;
const context = (handle: string) => JSON.stringify(["winternitz-journal-v1", handle]);

/** Encryption wraps every commit, including the burn reservation and completed proof. */
export function encryptedWinternitzStore(
	key: CryptoKey,
	check: () => Promise<void>,
	backing: ProtectedWinternitzStore = (browserStore ??= createProtectedWinternitzStore()),
): WinternitzDelegateStore {
	async function persist(handle: string, record: WinternitzDelegateRecord, create: boolean) {
		await check();
		const plaintext = new TextEncoder().encode(
			JSON.stringify(record, (_name, value: unknown) =>
				value instanceof Uint8Array ? { bytes: Array.from(value) } : value,
			),
		);
		try {
			const encrypted = await encryptDelegateSecret(key, plaintext, context(handle));
			await check();
			if (create) await backing.create(handle, encrypted);
			else await backing.write(handle, encrypted);
		} finally {
			plaintext.fill(0);
		}
	}
	return {
		async read(handle) {
			await check();
			const encrypted = await backing.read(handle);
			if (!encrypted) return null;
			const plaintext = await decryptDelegateSecret(key, encrypted, context(handle));
			try {
				await check();
				return JSON.parse(
					new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
					(_name, value: unknown) => {
						if (value && typeof value === "object" && "bytes" in value) {
							const bytes = value.bytes;
							if (
								!Array.isArray(bytes) ||
								!bytes.every(
									(byte: unknown) =>
										typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255,
								)
							)
								throw new Error(
									"The encrypted Winternitz journal is invalid. Revoke this grant and create a new grant.",
								);
							return Uint8Array.from(bytes);
						}
						return value;
					},
				) as WinternitzDelegateRecord;
			} finally {
				plaintext.fill(0);
			}
		},
		create: (handle, record) => persist(handle, record, true),
		write: (handle, record) => persist(handle, record, false),
	};
}
