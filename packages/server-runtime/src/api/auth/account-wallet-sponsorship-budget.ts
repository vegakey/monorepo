import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { AccountWalletSponsorshipError } from "./account-wallet-sponsorship";

// Authenticated preparation can allocate an ML-DSA record without a root proof in
// that particular wire. This explicit, durable allowance bounds that exposure.
export const ACCOUNT_WALLET_SPONSORSHIP_DAILY_LAMPORTS = 210_000_000;
export const ACCOUNT_WALLET_SPONSORSHIP_REQUESTS_PER_MINUTE = 16;
export function createAccountWalletSponsorshipBudget(
	client: Pick<PoolClient, "query">,
	accountId: string,
	genesisHash: string,
) {
	const namespace = `wallet-sponsorship:v1:${createHash("sha256")
		.update(JSON.stringify([accountId, genesisHash]))
		.digest("hex")}`;
	return {
		async request() {
			const result = await client.query<{ count: number }>(
				`INSERT INTO "vegakey_account_wallet_device_limit" ("bucket","count","reset_at") VALUES ($1,1,clock_timestamp()+interval '1 minute')
				ON CONFLICT ("bucket") DO UPDATE SET "count" = CASE WHEN "vegakey_account_wallet_device_limit"."reset_at" <= clock_timestamp() THEN 1 ELSE "vegakey_account_wallet_device_limit"."count" + 1 END,
				"reset_at" = CASE WHEN "vegakey_account_wallet_device_limit"."reset_at" <= clock_timestamp() THEN clock_timestamp()+interval '1 minute' ELSE "vegakey_account_wallet_device_limit"."reset_at" END RETURNING "count"`,
				[`${namespace}:requests`],
			);
			if (!result.rows[0] || result.rows[0].count > ACCOUNT_WALLET_SPONSORSHIP_REQUESTS_PER_MINUTE)
				throw new AccountWalletSponsorshipError(
					"Grant sponsorship request limit reached. Try again later.",
					429,
				);
		},
		async charge(input: { digest: string; lamports: number }) {
			if (
				!/^[a-f0-9]{64}$/.test(input.digest) ||
				!Number.isSafeInteger(input.lamports) ||
				input.lamports < 0 ||
				input.lamports > ACCOUNT_WALLET_SPONSORSHIP_DAILY_LAMPORTS
			)
				throw new AccountWalletSponsorshipError();
			await client.query("BEGIN");
			try {
				// Period, expiry and deduplication all use the database clock. Reserving
				// before signing also bounds failed simulation/retry attempts conservatively.
				const marker = await client.query(
					`INSERT INTO "vegakey_account_wallet_device_limit" ("bucket","count","reset_at")
					VALUES ($1 || ':wire:' || floor(extract(epoch from clock_timestamp())/86400)::text || ':' || $2,1,(date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')+interval '1 day')
					ON CONFLICT ("bucket") DO NOTHING RETURNING "bucket"`,
					[namespace, input.digest],
				);
				if (marker.rowCount === 1) {
					const reserved = await client.query(
						`INSERT INTO "vegakey_account_wallet_device_limit" ("bucket","count","reset_at")
						VALUES ($1 || ':rent:' || floor(extract(epoch from clock_timestamp())/86400)::text,$2,(date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')+interval '1 day')
						ON CONFLICT ("bucket") DO UPDATE SET "count" = "vegakey_account_wallet_device_limit"."count" + EXCLUDED."count"
						WHERE "vegakey_account_wallet_device_limit"."count" + EXCLUDED."count" <= $3 RETURNING "count"`,
						[namespace, input.lamports, ACCOUNT_WALLET_SPONSORSHIP_DAILY_LAMPORTS],
					);
					if (reserved.rowCount !== 1)
						throw new AccountWalletSponsorshipError(
							"Grant sponsorship allowance reached. Try again tomorrow.",
							429,
						);
				}
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			}
		},
	};
}
