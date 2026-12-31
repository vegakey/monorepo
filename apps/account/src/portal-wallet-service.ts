import { createAccountWalletService } from "@vegakey/widget";
import { accountWalletFetch } from "./account-network";

export const portalAccountWalletService = createAccountWalletService(accountWalletFetch);
