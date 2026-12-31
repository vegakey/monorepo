import { VegakeyHostedError } from "./errors";
import type {
	VegakeyHostedActions,
	VegakeyHostedInput,
	VegakeyHostedGrant,
	VegakeyHostedResult,
} from "./types";
export async function createVegakeyGrant(
	client: VegakeyHostedActions,
	input: VegakeyHostedInput,
): Promise<VegakeyHostedResult<VegakeyHostedGrant>> {
	const result = await client.perform("createGrant", input);
	if ("status" in result) return result;
	if (!result.grant) throw new VegakeyHostedError("INVALID_RESPONSE");
	return result.grant;
}
