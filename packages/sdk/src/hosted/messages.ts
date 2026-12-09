import { VegakeyHostedError } from "./errors";
import type {
	VegakeyHostedActions,
	VegakeyHostedInput,
	VegakeyHostedReceipt,
	VegakeyHostedResult,
} from "./types";
export async function signVegakeyMessage(
	client: VegakeyHostedActions,
	input: VegakeyHostedInput,
): Promise<VegakeyHostedResult<VegakeyHostedReceipt>> {
	const result = await client.perform("signMessage", input);
	if ("status" in result) return result;
	if (!result.receipt) throw new VegakeyHostedError("INVALID_RESPONSE");
	return result.receipt;
}
