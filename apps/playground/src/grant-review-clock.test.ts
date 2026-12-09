import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Connection, PublicKey } from "@solana/web3.js";
import { loadLocalnetGrantReviewTime } from "./grant-review-clock";

const genesis = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
const program = new PublicKey(new Uint8Array(32).fill(8)).toBase58();
const chainSeconds = 1_800_000_000n;
let bank: Awaited<ReturnType<Connection["getAccountInfoAndContext"]>>;

beforeEach(() => {
	const data = new Uint8Array(40);
	const view = new DataView(data.buffer);
	view.setBigUint64(0, 123n, true);
	view.setBigInt64(32, chainSeconds, true);
	bank = {
		context: { slot: 123n },
		value: {
			data,
			owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
			executable: false,
			lamports: 1n,
			rentEpoch: 0n,
			space: 40n,
		},
	};
	vi.stubGlobal(
		"fetch",
		vi.fn(async () =>
			Response.json({
				rpcPath: "/__vegakey/localnet/rpc",
				genesisHash: genesis,
				programAddress: program,
			}),
		),
	);
	vi.spyOn(Connection.prototype, "getGenesisHash").mockResolvedValue(genesis);
	vi.spyOn(Connection.prototype, "getAccountInfoAndContext").mockImplementation(async () => bank);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("reviews finalized chain time even when the computer clock differs", async () => {
	vi.spyOn(Date, "now").mockReturnValue(Number(chainSeconds + 1800n) * 1000);
	expect(await loadLocalnetGrantReviewTime(new AbortController().signal)).toBe(
		Number(chainSeconds) * 1000,
	);
	expect(Connection.prototype.getAccountInfoAndContext).toHaveBeenCalledWith(
		expect.any(PublicKey),
		"finalized",
	);
	expect(Connection.prototype.getGenesisHash).not.toHaveBeenCalled();
	expect(fetch).toHaveBeenCalledWith(
		"/__vegakey/localnet/config",
		expect.objectContaining({ cache: "no-store" }),
	);
});

it.each(["owner", "length", "slot", "negative-time", "executable"])(
	"rejects an invalid Clock %s",
	async (mutation) => {
		if (mutation === "owner") bank.value = { ...bank.value!, owner: new PublicKey(program) };
		if (mutation === "length") bank.value = { ...bank.value!, data: new Uint8Array(39) };
		if (mutation === "slot") bank.context.slot = 124n;
		if (mutation === "negative-time")
			new DataView(bank.value!.data.buffer).setBigInt64(32, -1n, true);
		if (mutation === "executable") bank.value = { ...bank.value!, executable: true };
		await expect(loadLocalnetGrantReviewTime(new AbortController().signal)).rejects.toThrow(/time/);
	},
);

it("accepts Surfpool’s live Clock within one finalized confirmation window", async () => {
	new DataView(bank.value!.data.buffer).setBigUint64(0, 154n, true);
	expect(await loadLocalnetGrantReviewTime(new AbortController().signal)).toBe(
		Number(chainSeconds) * 1000,
	);
	new DataView(bank.value!.data.buffer).setBigUint64(0, 156n, true);
	await expect(loadLocalnetGrantReviewTime(new AbortController().signal)).rejects.toThrow(
		"invalid grant time",
	);
});

it("does not publish time after the review is cancelled", async () => {
	const controller = new AbortController();
	vi.mocked(Connection.prototype.getAccountInfoAndContext).mockImplementation(async () => {
		controller.abort();
		return bank;
	});
	await expect(loadLocalnetGrantReviewTime(controller.signal)).rejects.toThrow();
});

it("rejects public-network configuration before applying offline Clock compatibility", async () => {
	vi.mocked(fetch).mockResolvedValueOnce(
		Response.json({
			rpcPath: "/__vegakey/localnet/rpc",
			genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
			programAddress: program,
		}),
	);
	await expect(loadLocalnetGrantReviewTime(new AbortController().signal)).rejects.toThrow(
		"configured offline Localnet",
	);
	expect(Connection.prototype.getAccountInfoAndContext).not.toHaveBeenCalled();
});
