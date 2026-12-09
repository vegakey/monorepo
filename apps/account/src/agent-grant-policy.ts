import {
	permissions,
	owners,
	sol,
	encodePasskeyWalletPermissionPolicy,
	type PasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";

const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function agentGrantAddress(value: string): Uint8Array {
	if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))
		throw new Error("Enter a complete Solana address.");
	let number = 0n;
	for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
	const bytes = new Uint8Array(32);
	for (let index = 31; index >= 0; index--) {
		bytes[index] = Number(number & 255n);
		number >>= 8n;
	}
	const significant = bytes.findIndex((byte) => byte !== 0);
	const zeroes = value.match(/^1*/)?.[0].length ?? 0;
	if (number !== 0n || (significant === -1 ? zeroes !== 32 : zeroes !== significant))
		throw new Error("Enter a canonical Solana address.");
	return bytes;
}
export interface AgentGrantSettings {
	mode: "transfers" | "programs";
	amount: string;
	recipient: string;
	program: string;
	prefix: string;
	duration: string;
	transactions: string;
}
export function createAgentGrantPolicy(
	settings: AgentGrantSettings,
	chainTime: bigint,
): PasskeyWalletPermissionPolicy {
	if (!["3600", "86400", "604800"].includes(settings.duration))
		throw new Error("Choose an expiry.");
	if (
		!/^\d{1,4}$/.test(settings.transactions) ||
		BigInt(settings.transactions) < 1n ||
		BigInt(settings.transactions) > 1000n
	)
		throw new Error("Choose between 1 and 1,000 transactions.");
	const common = {
		validFrom: chainTime,
		validUntil: chainTime + BigInt(settings.duration),
		maxTransactions: BigInt(settings.transactions),
	};
	if (settings.mode === "transfers") {
		const amount = sol(settings.amount.trim());
		if (amount === 0n) throw new Error("Enter a positive SOL budget.");
		return permissions.transfers({
			...common,
			nativeSol: { total: amount },
			recipients: owners([agentGrantAddress(settings.recipient.trim())]),
		});
	}
	if (settings.mode !== "programs") throw new Error("Choose the permitted actions.");
	if (!/^(?:[0-9a-fA-F]{2}){1,8}$/.test(settings.prefix.trim()))
		throw new Error("Enter an instruction prefix with 1 to 8 bytes of hexadecimal text.");
	return permissions.trustedPrograms({
		...common,
		rules: [
			{
				program: agentGrantAddress(settings.program.trim()),
				instructionPrefix: Uint8Array.from(settings.prefix.trim().match(/../g)!, (byte) =>
					parseInt(byte, 16),
				),
			},
		],
	});
}
export function agentPolicyBase64(policy: PasskeyWalletPermissionPolicy): string {
	return btoa(String.fromCharCode(...encodePasskeyWalletPermissionPolicy(policy)));
}
