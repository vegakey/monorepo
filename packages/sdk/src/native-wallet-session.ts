/** Browser-held native wallet grants, popup approval and durable transaction recovery. */
export {
	createVegakeyWalletSessionClient,
	NativeWalletSessionError,
	type NativeWalletOperationState,
	type NativeWalletOperationHandle,
	type NativeWalletTokenTransferInput,
	validateNativeWalletGrantBinding,
	type NativeWalletGrantBinding,
	type NativeWalletApprovalResult,
	type NativeWalletApprovalPopup,
	type NativeWalletSessionJournal,
	type NativeWalletSessionRecord,
	type NativeWalletSessionState,
	type NativeWalletSessionOptions,
} from "./wallet-session";
export {
	createWalletSessionDeviceTransport,
	WalletSessionDeviceError,
	type WalletSessionDeviceChallenge,
	type WalletSessionDevicePoll,
	type WalletSessionDeviceTransport,
} from "./wallet-session-device";
export {
	createNativeWalletSessionStore,
	type NativeWalletSessionStore,
} from "./wallet-session-storage";
