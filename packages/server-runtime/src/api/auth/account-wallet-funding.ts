import type { Pool } from "pg";
import type { AccountWalletChain, AccountWalletChainState } from "./account-wallet-chain";
import { withAccountWalletLock } from "./account-wallet-store";

/** Initial Localnet funding is independent of account creation and native approval. */
export function createAccountWalletFundingQueue(options: {
	pool: Pool;
	chain(): Promise<AccountWalletChain>;
	defer?: (work: () => Promise<void>, delay: number) => void;
}) {
	const queued = new Set<string>();
	const defer =
		options.defer ??
		((work, delay) => {
			const timer = setTimeout(() => {
				void work();
			}, delay);
			timer.unref?.();
		});
	function schedule(accountId: string, operationId: string, delay = 0) {
		const id = `${accountId}:${operationId}`;
		if (queued.has(id)) return;
		queued.add(id);
		defer(async () => {
			let retry = false;
			try {
				retry = await withAccountWalletLock(options.pool, accountId, async (client) => {
					const row = (
						await client.query<{
							operation_id: string;
							status: string;
							chain_state: AccountWalletChainState;
						}>(
							`SELECT "operation_id", "status", "chain_state" FROM "vegakey_account_wallet" WHERE "account_id" = $1 AND "operation_id" = $2`,
							[accountId, operationId],
						)
					).rows[0];
					if (
						!row ||
						row.operation_id !== operationId ||
						row.status !== "ready" ||
						!row.chain_state.localnetFundingSecretBase64
					)
						return false;
					const chain = await options.chain();
					if (!chain.fundLocalnet) return false;
					return (
						(await chain.fundLocalnet(row.chain_state, async (state) => {
							const saved = await client.query(
								`UPDATE "vegakey_account_wallet" SET "chain_state" = $2::jsonb, "updated_at" = now() WHERE "account_id" = $1 AND "operation_id" = $3 AND "status" = 'ready'`,
								[accountId, JSON.stringify(state), operationId],
							);
							if (saved.rowCount !== 1) throw new Error("Wallet changed during initial funding");
						})) === "pending"
					);
				});
			} catch {
				retry = true;
				console.error({ event: "account_wallet_initial_funding_pending" });
			} finally {
				queued.delete(id);
			}
			if (retry && !options.pool.ending) schedule(accountId, operationId, 5000);
		}, delay);
	}
	return { schedule };
}
