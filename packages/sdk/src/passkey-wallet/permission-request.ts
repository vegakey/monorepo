/** Native approval builders require a finite transaction count at construction. */
import {
	permissions,
	validateNativeWalletRequestPolicy,
	type NativeWalletRequestPolicy,
} from "./permission-policy";
import type { PermissionIntegerInput } from "./permission-values";

export type NativeWalletTransferRequestInput = Omit<
	Parameters<typeof permissions.transfers>[0],
	"maxTransactions"
> & { readonly maxTransactions: PermissionIntegerInput };
export type NativeWalletProgramRequestInput = Omit<
	Parameters<typeof permissions.trustedPrograms>[0],
	"maxTransactions"
> & { readonly maxTransactions: PermissionIntegerInput };

export const nativeWalletPermissions = /* @__PURE__ */ Object.freeze({
	transfers(
		input: NativeWalletTransferRequestInput,
	): Extract<NativeWalletRequestPolicy, { mode: "direct-transfers" }> {
		return validateNativeWalletRequestPolicy(permissions.transfers(input)) as Extract<
			NativeWalletRequestPolicy,
			{ mode: "direct-transfers" }
		>;
	},
	trustedPrograms(
		input: NativeWalletProgramRequestInput,
	): Extract<NativeWalletRequestPolicy, { mode: "trusted-programs" }> {
		return validateNativeWalletRequestPolicy(permissions.trustedPrograms(input)) as Extract<
			NativeWalletRequestPolicy,
			{ mode: "trusted-programs" }
		>;
	},
});
