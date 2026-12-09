/** Kept separately from action intents: a faucet request has no locally known signature. */
export type LocalnetInitialFundingRecord =
	| { readonly state: "ready" }
	| { readonly state: "complete" }
	| { readonly state: "requested"; readonly balance: bigint; readonly signature?: string };

export interface LocalnetInitialFundingStore {
	read(): Promise<LocalnetInitialFundingRecord | undefined>;
	write(record: LocalnetInitialFundingRecord): Promise<void>;
}

type FundingRPC = {
	walletExists(): Promise<boolean>;
	getBalance(): Promise<bigint>;
	requestAirdrop(): Promise<string>;
	getStatus(signature: string): Promise<"pending" | "confirmed" | "failed">;
};

const LAMPORTS = 1_000_000_000n;

/** Call under the wallet's Web Lock, only after checking the action journal. */
export function createLocalnetInitialFunding(store: LocalnetInitialFundingStore, rpc: FundingRPC) {
	async function complete() {
		await store.write({ state: "complete" });
	}
	async function recover(record: Extract<LocalnetInitialFundingRecord, { state: "requested" }>) {
		if (record.signature) {
			const status = await rpc.getStatus(record.signature);
			if (status === "confirmed") {
				await complete();
				return true;
			}
			if (status === "failed") {
				// A confirmed chain failure proves this request did not credit the vault.
				await store.write({ state: "ready" });
				throw new Error("Initial Localnet funding failed. Reopen the wallet to retry.");
			}
		} else if ((await rpc.getBalance()) >= record.balance + LAMPORTS) {
			// The faucet may have credited the vault before its response or signature save failed.
			await complete();
			return true;
		}
		return false;
	}
	return {
		prepare: async () => {
			if (await store.read()) return;
			// Unmarked existing wallets, including empty vaults, get no refill.
			await store.write({ state: (await rpc.walletExists()) ? "complete" : "ready" });
		},
		fund: async () => {
			let record = await store.read();
			if (!record) throw new Error("The initial Localnet funding record is missing.");
			if (record.state === "complete") return;
			if (record.state === "ready") {
				record = { state: "requested", balance: await rpc.getBalance() };
				// A reload must never issue another faucet request while this outcome is unknown.
				await store.write(record);
				let signature: string;
				try {
					signature = await rpc.requestAirdrop();
				} catch (cause) {
					if (await recover(record)) return;
					throw new Error(
						"Initial Localnet funding has an unknown outcome. Reopen the wallet to check it.",
						{ cause },
					);
				}
				if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature))
					throw new Error(
						"Initial Localnet funding returned an invalid signature. Its request was retained.",
					);
				record = { ...record, signature };
				await store.write(record);
			}
			const deadline = Date.now() + 15000;
			do {
				if (await recover(record)) return;
				// Without a signature, absence of a balance change cannot prove the request failed.
				if (!record.signature) break;
				await new Promise<void>((resolve) => setTimeout(resolve, 250));
			} while (Date.now() < deadline);
			throw new Error("Initial Localnet funding is unresolved. Reopen the wallet to check it.");
		},
	};
}

export function localnetInitialFundingStorageKey(
	origin: string,
	genesisHash: string,
	programAddress: string,
	walletAddress: string,
): string {
	return `initial-funding-v1:${JSON.stringify([origin, genesisHash, programAddress, walletAddress])}`;
}

export function createIndexedDBInitialFundingStore(
	open: () => Promise<IDBDatabase>,
	storeName: string,
	key: string,
): LocalnetInitialFundingStore {
	async function transact(record?: LocalnetInitialFundingRecord) {
		const database = await open();
		try {
			return await new Promise<LocalnetInitialFundingRecord | undefined>((resolve, reject) => {
				const transaction = database.transaction(storeName, record ? "readwrite" : "readonly");
				const store = transaction.objectStore(storeName);
				const request = record ? store.put(record, key) : store.get(key);
				let result: LocalnetInitialFundingRecord | undefined;
				request.addEventListener(
					"success",
					() => {
						if (record || request.result === undefined) return;
						const value = request.result as Partial<LocalnetInitialFundingRecord>;
						if (
							value &&
							(value.state === "ready" ||
								value.state === "complete" ||
								(value.state === "requested" &&
									typeof value.balance === "bigint" &&
									value.balance >= 0n &&
									(value.signature === undefined ||
										(typeof value.signature === "string" &&
											/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value.signature)))))
						)
							result = value as LocalnetInitialFundingRecord;
						else transaction.abort();
					},
					{ once: true },
				);
				transaction.addEventListener("complete", () => resolve(result), { once: true });
				const failed = () =>
					reject(
						new Error(
							"The initial Localnet funding record could not be read or saved. Its evidence was retained.",
							{ cause: transaction.error },
						),
					);
				transaction.addEventListener("abort", failed, { once: true });
				transaction.addEventListener("error", failed, { once: true });
			});
		} finally {
			database.close();
		}
	}
	return {
		read: () => transact(),
		write: async (record) => {
			await transact(record);
		},
	};
}
