import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
type TestFetch = (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAccountWalletService } from "./account-wallet";
import type { VegakeyProgramWallet } from "./account-wallet";
import { withAccountWalletSetupTimeout } from "./account-wallet-setup";

const native = { assertion: vi.fn(), create: vi.fn() };
const sessionExpiresAt = 4_000_000_000_000;
const user = { id: "account-one", email: "person@example.test", name: "Person" };
const bound: VegakeyProgramWallet = {
	accountId: user.id,
	passkeyId: "root-row",
	credentialId: "native-key",
	programAddress: "program",
	walletAddress: "state",
	address: "vault",
	genesisHash: "genesis",
	network: "localnet",
	rpId: "vegakey.localhost",
	origins: ["https://account.vegakey.localhost", "https://playground.vegakey.localhost"],
};
const publicKey = {
	challenge: "exact-action",
	rpId: bound.rpId,
	allowCredentials: [{ type: "public-key", id: bound.credentialId }],
};
const signed = {
	id: bound.credentialId,
	rawId: bound.credentialId,
	type: "public-key",
	response: {
		signature: "native-signature",
		authenticatorData: "native-data",
		clientDataJSON: "native-json",
	},
	clientExtensionResults: {},
};
class Credential {
	static parseRequestOptionsFromJSON = (value: unknown) => ({ ...(value as object) });
	static parseCreationOptionsFromJSON = (value: unknown) => value;
	toJSON() {
		return signed;
	}
}
let session: typeof user | null;
let status: string;
let walletStatuses: string[];
let walletValues: unknown[];
let connectStatus: string;
let connectWallet: unknown;
let keys: unknown[];
let sendStatus: string;
let balanceAddress: string;
let transfer: Record<string, unknown>;
let fetcher: ReturnType<typeof vi.fn<TestFetch>>;

beforeEach(() => {
	vi.resetAllMocks();
	session = user;
	status = "ready";
	walletStatuses = [];
	walletValues = [];
	connectStatus = "ready";
	connectWallet = bound;
	keys = [
		{
			id: bound.passkeyId,
			credentialId: bound.credentialId,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
		},
	];
	sendStatus = "confirmed";
	transfer = { status: "none" };
	balanceAddress = bound.address;
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", Credential);
	vi.stubGlobal("navigator", { credentials: { get: native.assertion, create: native.create } });
	native.assertion.mockResolvedValue(new Credential());
	native.create.mockResolvedValue(new Credential());
	fetcher = vi.fn(async (url, init) => {
		if (url === "/api/v1/account/session")
			return Response.json({ expiresAt: sessionExpiresAt, user: session });
		if (
			String(url).startsWith("/api/v1/account/wallet?") ||
			String(url).startsWith("/api/v1/account/wallet/receive?") ||
			String(url).startsWith("/api/v1/account/wallet/balance?") ||
			url === "/api/v1/account/wallet/connect-options" ||
			url === "/api/v1/account/wallet/connect"
		) {
			// Model the authenticated routes' cookie + expectedAccountId boundary.
			const expectedAccountId = init?.body
				? JSON.parse(init.body as string).expectedAccountId
				: new URL(String(url), "https://account.vegakey.localhost").searchParams.get(
						"expectedAccountId",
					);
			if (!session || session.id !== expectedAccountId)
				return Response.json(
					{ error: { message: "Your account changed. Sign in again before opening your wallet." } },
					{ status: 401 },
				);
		}
		if (
			String(url).startsWith("/api/v1/account/wallet?") ||
			String(url).startsWith("/api/v1/account/wallet/receive?")
		) {
			if (walletValues.length) return Response.json(walletValues.shift());
			const next = walletStatuses.shift() ?? status;
			return Response.json(next === "unbound" ? { status: next } : { status: next, wallet: bound });
		}
		if (url === "/api/v1/account/passkeys") return Response.json(keys);
		if (String(url).endsWith("-options"))
			return Response.json({ operationId: "operation", publicKey });
		if (url === "/api/v1/account/wallet/connect")
			return Response.json({ status: connectStatus, wallet: connectWallet });
		if (String(url).includes("/wallet/balance?"))
			return Response.json({
				address: balanceAddress,
				lamports: "2000000000",
				network: "localnet",
			});
		if (url === "/api/v1/account/wallet/send")
			return Response.json({
				status: sendStatus,
				signature: "confirmed-signature",
				operationId: "operation",
			});
		if (String(url).includes("/wallet/send?")) return Response.json(transfer);
		if (url === "/api/v1/account/wallet/send/reconcile") {
			return Response.json(transfer);
		}
		if (url === "/api/v1/account/wallet/send/acknowledge") {
			const { operationId } = JSON.parse(init!.body as string);
			transfer = { status: "none" };
			return Response.json({ status: "acknowledged", operationId });
		}
		throw new Error(`Unexpected URL ${url} ${init?.method}`);
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function input() {
	return { expectedIdentity: user, signal: new AbortController().signal };
}

function requestPaths() {
	return fetcher.mock.calls.map(([url]) => String(url).replace("/api/v1/account/", ""));
}

it.each(["ready", "pending", "approval_required", "unbound"])(
	"reads a %s receiving destination without reconciliation or approval",
	async (next) => {
		status = next;
		await expect(createAccountWalletService(fetcher).getReceivingWallet(input())).resolves.toEqual(
			next === "unbound" ? { status: next, wallet: null } : { status: next, wallet: bound },
		);
		expect(requestPaths()).toEqual([`wallet/receive?expectedAccountId=${user.id}`]);
		expect(fetcher.mock.calls[0]![1]).toMatchObject({
			credentials: "include",
			cache: "no-store",
			method: "GET",
		});
		expect(native.assertion).not.toHaveBeenCalled();
		expect(native.create).not.toHaveBeenCalled();
	},
);

it("rejects another account's receiving destination", async () => {
	walletValues = [{ status: "pending", wallet: { ...bound, accountId: "another-account" } }];
	await expect(createAccountWalletService(fetcher).getReceivingWallet(input())).rejects.toThrow();
});

it("aborts receiving-address reads before making a request", async () => {
	const controller = new AbortController();
	controller.abort();
	await expect(
		createAccountWalletService(fetcher).getReceivingWallet({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toThrow();
	expect(fetcher).not.toHaveBeenCalled();
});

it.each(["ready", "pending", "approval_required", "unbound"])(
	"reads a %s wallet with exactly one authenticated request",
	async (next) => {
		status = next;
		await expect(createAccountWalletService(fetcher).getWallet(input())).resolves.toEqual(
			next === "ready" ? bound : null,
		);
		expect(requestPaths()).toEqual([`wallet?expectedAccountId=${user.id}`]);
		expect(fetcher.mock.calls[0]![1]).toMatchObject({
			credentials: "include",
			referrerPolicy: "same-origin",
			cache: "no-store",
			method: "GET",
		});
		expect(native.assertion).not.toHaveBeenCalled();
	},
);

it.each([null, { ...user, id: "another-account" }])(
	"rejects an absent or switched cookie account at the wallet route (%j)",
	async (identity) => {
		session = identity;
		await expect(createAccountWalletService(fetcher).getWallet(input())).rejects.toThrow(
			"Your account changed",
		);
		expect(requestPaths()).toEqual([`wallet?expectedAccountId=${user.id}`]);
	},
);

it("rejects a missing expected account before making a request", async () => {
	await expect(
		createAccountWalletService(fetcher).getWallet({
			...input(),
			expectedIdentity: { email: user.email, name: user.name },
		}),
	).rejects.toThrow("Sign in again");
	expect(fetcher).not.toHaveBeenCalled();
});

it("rejects a ready wallet belonging to another account without a session read", async () => {
	walletValues = [{ status: "ready", wallet: { ...bound, accountId: "another-account" } }];
	await expect(createAccountWalletService(fetcher).getWallet(input())).rejects.toThrow(
		"invalid wallet",
	);
	expect(requestPaths()).toEqual([`wallet?expectedAccountId=${user.id}`]);
});

it("rejects a cancelled wallet read even when the fetcher returns a late response", async () => {
	const controller = new AbortController();
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		const response = await original(url, init);
		controller.abort(new Error("Cancelled wallet read"));
		return response;
	});
	await expect(
		createAccountWalletService(fetcher).getWallet({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toThrow("Cancelled wallet read");
	expect(requestPaths()).toEqual([`wallet?expectedAccountId=${user.id}`]);
});

it.each([
	{ credentialTransports: ["internal"] },
	{ credentialTransports: ["hybrid"] },
	{ credentialTransports: ["usb", "nfc"] },
	{ credentialTransports: [] },
])("retains the exact wallet root's credential transports %j", async ({ credentialTransports }) => {
	const reply: TestFetch = async () =>
		Response.json({ status: "ready", wallet: { ...bound, credentialTransports } });
	const result = await createAccountWalletService(reply).getWallet(input());
	expect(result?.credentialTransports).toEqual(credentialTransports);
	expect(result?.credentialId).toBe(bound.credentialId);
});

it.each(["internal", [42], ["unknown-transport"]])(
	"rejects malformed wallet transport metadata %j",
	async (credentialTransports) => {
		const reply: TestFetch = async () =>
			Response.json({ status: "ready", wallet: { ...bound, credentialTransports } });
		await expect(createAccountWalletService(reply).getWallet(input())).rejects.toThrow(
			"invalid wallet passkey transports",
		);
	},
);

it("opens the same persistent wallet using only its linked native root", async () => {
	const request = input();
	await expect(createAccountWalletService(fetcher).connect(request)).resolves.toEqual(bound);
	expect(native.create).not.toHaveBeenCalled();
	expect(native.assertion).toHaveBeenCalledExactlyOnceWith({
		publicKey: { ...publicKey, userVerification: "required" },
		signal: fetcher.mock.calls[0]![1]!.signal,
	});
	const options = fetcher.mock.calls.find(([url]) => String(url).endsWith("connect-options"));
	expect(JSON.parse(options![1]!.body as string)).toEqual({
		expectedAccountId: user.id,
		passkeyId: bound.passkeyId,
	});
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		"wallet/connect-options",
		"wallet/connect",
		"session",
	]);
	for (const [, init] of fetcher.mock.calls)
		expect(init).toMatchObject({
			credentials: "include",
			referrerPolicy: "same-origin",
			cache: "no-store",
		});
});

it("creates the wallet with the existing device ES256 passkey", async () => {
	status = "unbound";
	keys = [
		{
			id: bound.passkeyId,
			credentialId: bound.credentialId,
			algorithm: PasskeyWalletAlgorithm.Es256,
		},
	];
	const request = input();
	await expect(createAccountWalletService(fetcher).connect(request)).resolves.toEqual(bound);
	expect(native.create).not.toHaveBeenCalled();
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		"passkeys",
		"wallet/connect-options",
		"wallet/connect",
		"session",
	]);
});

it("selects the exact newly enrolled credential rather than the first account passkey", async () => {
	status = "unbound";
	keys.unshift({
		id: "older-row",
		credentialId: "older-native-key",
		algorithm: PasskeyWalletAlgorithm.Es256,
		isMain: true,
	});
	await createAccountWalletService(fetcher).connect({
		...input(),
		credentialId: bound.credentialId,
	});
	const options = fetcher.mock.calls.find(([url]) => String(url).endsWith("connect-options"));
	expect(JSON.parse(options![1]!.body as string).passkeyId).toBe(bound.passkeyId);
	expect(native.create).not.toHaveBeenCalled();
});

it.each([PasskeyWalletAlgorithm.Es256, PasskeyWalletAlgorithm.MlDsa44])(
	"uses the main account root for a new network when a secondary passkey appears first (%s)",
	async (algorithm) => {
		status = "unbound";
		keys = [
			{ id: "secondary", credentialId: "secondary-key", algorithm, isMain: false },
			{ id: bound.passkeyId, credentialId: bound.credentialId, algorithm, isMain: true },
		];
		await expect(createAccountWalletService(fetcher).connect(input())).resolves.toEqual(bound);
		const options = fetcher.mock.calls.find(([url]) => String(url).endsWith("connect-options"));
		expect(JSON.parse(options![1]!.body as string).passkeyId).toBe(bound.passkeyId);
		expect(native.assertion).toHaveBeenCalledOnce();
		expect(native.create).not.toHaveBeenCalled();
	},
);

it("never creates a replacement credential when the enrolled wallet key is missing", async () => {
	status = "unbound";
	keys = [];
	await expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Add a device passkey",
	);
	expect(native.create).not.toHaveBeenCalled();
	expect(native.assertion).not.toHaveBeenCalled();
});

it("does not replace an existing wallet root with a secondary passkey", async () => {
	await expect(
		createAccountWalletService(fetcher).connect({ ...input(), credentialId: "another-native-key" }),
	).rejects.toThrow("original passkey");
	expect(native.create).not.toHaveBeenCalled();
	expect(native.assertion).not.toHaveBeenCalled();
});

it("reuses an enrolled ML-DSA key after an interrupted setup instead of creating another", async () => {
	status = "unbound";
	await createAccountWalletService(fetcher).connect(input());
	expect(native.create).not.toHaveBeenCalled();
});

it("does not create credentials or approve while an earlier setup remains unresolved", async () => {
	vi.useFakeTimers();
	status = "pending";
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"setup timed out",
	);
	await vi.advanceTimersByTimeAsync(119_999);
	expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(false);
	await vi.advanceTimersByTimeAsync(1);
	await result;
	expect(native.create).not.toHaveBeenCalled();
	expect(native.assertion).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

it.each([
	`wallet?expectedAccountId=${user.id}`,
	"passkeys",
	"wallet/connect-options",
	"wallet/connect",
	"session",
])("bounds a hanging %s request even when the transport ignores abort", async (path) => {
	vi.useFakeTimers();
	status = "unbound";
	const original = fetcher.getMockImplementation()!;
	let hangingSignal: AbortSignal | undefined;
	let rejectLate!: (cause: Error) => void;
	fetcher.mockImplementation((url, init) => {
		if (url === `/api/v1/account/${path}`) {
			hangingSignal = init?.signal as AbortSignal;
			return new Promise<Response>((_, reject) => {
				rejectLate = reject;
			});
		}
		return original(url, init);
	});
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"setup timed out. Try again with the same passkey",
	);
	await vi.advanceTimersByTimeAsync(29_999);
	expect(hangingSignal?.aborted).toBe(false);
	await vi.advanceTimersByTimeAsync(1);
	await result;
	expect(hangingSignal?.aborted).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
	const calls = fetcher.mock.calls.length;
	rejectLate(new Error("Late transport failure"));
	await vi.advanceTimersByTimeAsync(1_000);
	expect(fetcher).toHaveBeenCalledTimes(calls);
	expect(native.create).not.toHaveBeenCalled();
});

it("bounds a hanging response body", async () => {
	vi.useFakeTimers();
	const response = Response.json({ status: "unbound" });
	vi.spyOn(response, "json").mockReturnValue(new Promise(() => {}));
	fetcher.mockResolvedValue(response);
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"setup timed out",
	);
	await vi.advanceTimersByTimeAsync(30_000);
	await result;
	expect(native.assertion).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

it("bounds a standalone account card wallet read", async () => {
	vi.useFakeTimers();
	fetcher.mockReturnValue(new Promise(() => {}));
	const result = expect(createAccountWalletService(fetcher).getWallet(input())).rejects.toThrow(
		"setup timed out",
	);
	await vi.advanceTimersByTimeAsync(30_000);
	await result;
	expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

it("bounds a native prompt that ignores abort and ignores its late approval", async () => {
	vi.useFakeTimers();
	let approve!: (credential: Credential) => void;
	native.assertion.mockReturnValue(
		new Promise((resolve) => {
			approve = resolve;
		}),
	);
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"setup timed out",
	);
	await vi.advanceTimersByTimeAsync(119_999);
	expect(native.assertion.mock.calls[0]![0].signal.aborted).toBe(false);
	await vi.advanceTimersByTimeAsync(1);
	await result;
	expect(native.assertion.mock.calls[0]![0].signal.aborted).toBe(true);
	approve(new Credential());
	await vi.advanceTimersByTimeAsync(1_000);
	expect(requestPaths()).toEqual([`wallet?expectedAccountId=${user.id}`, "wallet/connect-options"]);
	expect(native.create).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

it("gives retained confirmation a fresh budget after preflight", async () => {
	vi.useFakeTimers();
	connectStatus = "pending";
	status = "pending";
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				setTimeout(() => resolve(Response.json({ status: "unbound" })), 20_000);
			}),
	);
	fetcher.mockImplementation(original);
	let settled = false;
	const result = expect(createAccountWalletService(fetcher).connect(input()))
		.rejects.toThrow("setup timed out")
		.then(() => {
			settled = true;
		});
	await vi.advanceTimersByTimeAsync(29_999);
	expect(settled).toBe(false);
	expect(native.assertion).toHaveBeenCalledOnce();
	await vi.advanceTimersByTimeAsync(110_000);
	expect(settled).toBe(false);
	await vi.advanceTimersByTimeAsync(1);
	await result;
	expect(vi.getTimerCount()).toBe(0);
});

it.each(["request", "native"])(
	"preserves caller cancellation during a hanging %s",
	async (stage) => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const reason = new Error("Caller cancelled setup");
		if (stage === "request") fetcher.mockReturnValue(new Promise(() => {}));
		else native.assertion.mockReturnValue(new Promise(() => {}));
		const result = expect(
			createAccountWalletService(fetcher).connect({
				expectedIdentity: user,
				signal: controller.signal,
			}),
		).rejects.toBe(reason);
		await vi.advanceTimersByTimeAsync(0);
		controller.abort(reason);
		await result;
		expect(vi.getTimerCount()).toBe(0);
	},
);

it("gives caller cancellation precedence when it coincides with the setup timeout", async () => {
	vi.useFakeTimers();
	fetcher.mockReturnValue(new Promise(() => {}));
	const controller = new AbortController();
	const reason = new Error("Caller cancelled setup");
	const result = expect(
		createAccountWalletService(fetcher).connect({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toBe(reason);
	vi.advanceTimersByTime(30_000);
	controller.abort(reason);
	await result;
	expect(vi.getTimerCount()).toBe(0);
});

it("recovers the submitted operation on retry after its response timed out", async () => {
	vi.useFakeTimers();
	status = "unbound";
	const original = fetcher.getMockImplementation()!;
	let firstSubmission = true;
	let replyLate!: (response: Response) => void;
	fetcher.mockImplementation((url, init) => {
		if (url === "/api/v1/account/wallet/connect" && firstSubmission) {
			firstSubmission = false;
			status = "pending"; // The server retained the approved operation despite the lost reply.
			return new Promise((resolve) => {
				replyLate = resolve;
			});
		}
		return original(url, init);
	});
	const service = createAccountWalletService(fetcher);
	const first = expect(
		service.connect({ ...input(), credentialId: bound.credentialId }),
	).rejects.toThrow("same passkey");
	await vi.advanceTimersByTimeAsync(30_000);
	await first;
	replyLate(Response.json({ status: "pending", wallet: bound }));
	await vi.advanceTimersByTimeAsync(0);
	expect(fetcher.mock.calls.filter(([url]) => String(url).includes("wallet?"))).toHaveLength(1);
	walletStatuses = ["pending", "ready"];
	const retry = expect(
		service.connect({ ...input(), credentialId: bound.credentialId }),
	).resolves.toEqual(bound);
	await vi.advanceTimersByTimeAsync(0);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(requestPaths().filter((path) => path === "wallet/connect-options")).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(1_000);
	await retry;
	expect(native.create).not.toHaveBeenCalled();
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(requestPaths().filter((path) => path === "passkeys")).toHaveLength(1);
	for (const [, init] of fetcher.mock.calls.filter(([url]) =>
		String(url).endsWith("connect-options"),
	))
		expect(JSON.parse(init!.body as string).passkeyId).toBe(bound.passkeyId);
	const submissions = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/wallet/connect"));
	expect(JSON.parse(submissions[0]![1]!.body as string)).toMatchObject({
		operationId: "operation",
		response: signed,
	});
	expect(vi.getTimerCount()).toBe(0);
});

it("polls an HTTP 200 pending activation to ready without repeating the native approval", async () => {
	vi.useFakeTimers();
	status = "unbound";
	connectStatus = "pending";
	walletStatuses = ["unbound", "pending", "pending", "ready"];
	const result = expect(createAccountWalletService(fetcher).connect(input())).resolves.toEqual(
		bound,
	);
	await vi.advanceTimersByTimeAsync(3_000);
	await result;
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		"passkeys",
		"wallet/connect-options",
		"wallet/connect",
		`wallet?expectedAccountId=${user.id}`,
		`wallet?expectedAccountId=${user.id}`,
		`wallet?expectedAccountId=${user.id}`,
		"session",
	]);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(native.create).not.toHaveBeenCalled();
	expect(
		fetcher.mock.calls.filter(([url]) => String(url).endsWith("connect-options")),
	).toHaveLength(1);
	expect(
		fetcher.mock.calls.filter(([url]) => String(url).endsWith("/wallet/connect")),
	).toHaveLength(1);
	const submission = fetcher.mock.calls.find(([url]) => String(url).endsWith("/wallet/connect"));
	expect(JSON.parse(submission![1]!.body as string).response).toEqual(signed);
	for (const [walletUrl] of fetcher.mock.calls.filter(([url]) => String(url).includes("wallet?")))
		expect(walletUrl).toBe(`/api/v1/account/wallet?expectedAccountId=${user.id}`);
	expect(vi.getTimerCount()).toBe(0);
});

it.each(["wallet_unavailable", "wallet_rpc_unavailable"])(
	"automatically recovers %s GET failures after one approval",
	async (code) => {
		vi.useFakeTimers();
		status = "unbound";
		connectStatus = "pending";
		const original = fetcher.getMockImplementation()!;
		let reads = 0;
		fetcher.mockImplementation(async (url, init) => {
			if (String(url).includes("wallet?") && ++reads > 1) {
				if (reads <= 3)
					return Response.json(
						{ error: { code, message: "RPC temporarily unavailable" } },
						{ status: 503 },
					);
				return Response.json({ status: "ready", wallet: bound });
			}
			return original(url, init);
		});
		let completed = false;
		const result = createAccountWalletService(fetcher)
			.connect(input())
			.then((value) => {
				completed = true;
				return value;
			});
		await vi.advanceTimersByTimeAsync(1_499);
		expect(reads).toBe(2);
		expect(completed).toBe(false);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(reads).toBe(3);
		expect(completed).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toEqual(bound);
		expect(native.assertion).toHaveBeenCalledOnce();
		expect(requestPaths().filter((path) => path === "wallet/connect-options")).toHaveLength(1);
		expect(requestPaths().filter((path) => path === "wallet/connect")).toHaveLength(1);
		expect(fetcher.mock.calls.filter(([url]) => String(url).includes("wallet?"))).toHaveLength(4);
		for (const [url, init] of fetcher.mock.calls.filter(([requestUrl]) =>
			String(requestUrl).includes("wallet?"),
		)) {
			expect(url).toBe(`/api/v1/account/wallet?expectedAccountId=${user.id}`);
			expect(init?.method).toBe("GET");
		}
		expect(vi.getTimerCount()).toBe(0);
	},
);

it.each([429, 502, 503, 504, "transport"])(
	"retries an initial transient wallet status read (%s)",
	async (failure) => {
		vi.useFakeTimers();
		if (typeof failure === "number")
			fetcher.mockResolvedValueOnce(new Response("Gateway unavailable", { status: failure }));
		else fetcher.mockRejectedValueOnce(new TypeError("Failed to fetch"));
		const result = createAccountWalletService(fetcher).getWallet(input());
		await vi.advanceTimersByTimeAsync(499);
		expect(fetcher).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toEqual(bound);
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(native.assertion).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	},
);

it.each([
	[503, "wallet_binding_mismatch"],
	[503, "wallet_proof_invalid"],
	[503, "wallet_configuration_invalid"],
	[401, "wallet_unavailable"],
	[403, "wallet_rpc_unavailable"],
	[409, "wallet_rpc_unavailable"],
])("fails immediately for wallet status %s/%s", async (httpStatus, code) => {
	vi.useFakeTimers();
	fetcher.mockResolvedValue(
		Response.json({ error: { code, message: "Hard failure" } }, { status: httpStatus as number }),
	);
	await expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Hard failure",
	);
	expect(fetcher).toHaveBeenCalledOnce();
	expect(native.assertion).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

it("honors an explicit terminal marker on a legacy unavailable error", async () => {
	vi.useFakeTimers();
	fetcher.mockResolvedValue(
		Response.json(
			{ error: { code: "wallet_unavailable", retryable: false, message: "Terminal failure" } },
			{ status: 503 },
		),
	);
	await expect(createAccountWalletService(fetcher).getWallet(input())).rejects.toThrow(
		"Terminal failure",
	);
	expect(fetcher).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("stops after three consecutive legacy unavailable status failures", async () => {
	vi.useFakeTimers();
	fetcher.mockImplementation(async () =>
		Response.json(
			{ error: { code: "wallet_unavailable", message: "Unavailable" } },
			{ status: 503 },
		),
	);
	const result = expect(
		createAccountWalletService(fetcher).getWallet(input()),
	).rejects.toMatchObject({ message: "Unavailable", status: 503, code: "wallet_unavailable" });
	await vi.advanceTimersByTimeAsync(1_500);
	await result;
	expect(fetcher).toHaveBeenCalledTimes(3);
	await vi.advanceTimersByTimeAsync(120_000);
	expect(fetcher).toHaveBeenCalledTimes(3);
	expect(vi.getTimerCount()).toBe(0);
});

it.each(["wallet_rpc_unavailable", 429, 502, 503, 504, "transport"])(
	"recovers a temporary %s window longer than ten seconds after one approval",
	async (failure) => {
		vi.useFakeTimers();
		status = "unbound";
		connectStatus = "pending";
		const original = fetcher.getMockImplementation()!;
		const readTimes: number[] = [];
		const startedAt = Date.now();
		fetcher.mockImplementation(async (url, init) => {
			if (String(url).includes("wallet?")) {
				readTimes.push(Date.now() - startedAt);
				if (readTimes.length > 1 && readTimes.length <= 6) {
					if (failure === "transport") throw new TypeError("Failed to fetch");
					if (typeof failure === "number") return new Response(null, { status: failure });
					return Response.json({ error: { code: failure } }, { status: 503 });
				}
				if (readTimes.length > 6) return Response.json({ status: "ready", wallet: bound });
			}
			return original(url, init);
		});
		let completed = false;
		const result = createAccountWalletService(fetcher)
			.connect(input())
			.then((value) => {
				completed = true;
				return value;
			});
		await vi.advanceTimersByTimeAsync(13_499);
		expect(completed).toBe(false);
		expect(readTimes).toEqual([0, 1_000, 1_500, 2_500, 4_500, 8_500]);
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toEqual(bound);
		expect(readTimes).toEqual([0, 1_000, 1_500, 2_500, 4_500, 8_500, 13_500]);
		expect(native.assertion).toHaveBeenCalledOnce();
		expect(requestPaths().filter((path) => path === "wallet/connect-options")).toHaveLength(1);
		expect(requestPaths().filter((path) => path === "wallet/connect")).toHaveLength(1);
		expect(vi.getTimerCount()).toBe(0);
	},
);

it("bounds continuing known temporary failures by the unchanged confirmation deadline", async () => {
	vi.useFakeTimers();
	status = "unbound";
	connectStatus = "pending";
	const original = fetcher.getMockImplementation()!;
	let reads = 0;
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("wallet?") && ++reads > 1)
			return Response.json({ error: { code: "wallet_rpc_unavailable" } }, { status: 503 });
		return original(url, init);
	});
	let settled = false;
	const result = expect(createAccountWalletService(fetcher).connect(input()))
		.rejects.toThrow("setup timed out")
		.then(() => {
			settled = true;
		});
	await vi.advanceTimersByTimeAsync(119_999);
	expect(settled).toBe(false);
	expect(reads).toBeGreaterThan(20);
	await vi.advanceTimersByTimeAsync(1);
	await result;
	const calls = fetcher.mock.calls.length;
	await vi.advanceTimersByTimeAsync(120_000);
	expect(fetcher).toHaveBeenCalledTimes(calls);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(requestPaths().filter((path) => path === "wallet/connect")).toHaveLength(1);
	expect(vi.getTimerCount()).toBe(0);
});

it("cancels continuing known temporary failures during capped backoff", async () => {
	vi.useFakeTimers();
	fetcher.mockImplementation(async () =>
		Response.json({ error: { code: "wallet_rpc_unavailable" } }, { status: 503 }),
	);
	const controller = new AbortController();
	const reason = new Error("Cancelled ongoing retry");
	const result = expect(
		createAccountWalletService(fetcher).getWallet({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toBe(reason);
	await vi.advanceTimersByTimeAsync(8_000);
	expect(fetcher).toHaveBeenCalledTimes(5);
	controller.abort(reason);
	await result;
	await vi.advanceTimersByTimeAsync(120_000);
	expect(fetcher).toHaveBeenCalledTimes(5);
	expect(vi.getTimerCount()).toBe(0);
});

it("resets consecutive failures after a successful pending status read", async () => {
	vi.useFakeTimers();
	status = "unbound";
	connectStatus = "pending";
	const original = fetcher.getMockImplementation()!;
	let reads = 0;
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("wallet?")) {
			++reads;
			if ([2, 3, 5, 6].includes(reads))
				return Response.json({ error: { code: "wallet_unavailable" } }, { status: 503 });
			if (reads === 4) return Response.json({ status: "pending", wallet: bound });
			if (reads === 7) return Response.json({ status: "ready", wallet: bound });
		}
		return original(url, init);
	});
	const result = createAccountWalletService(fetcher).connect(input());
	await vi.advanceTimersByTimeAsync(5_000);
	await expect(result).resolves.toEqual(bound);
	expect(reads).toBe(7);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(requestPaths().filter((path) => path === "wallet/connect")).toHaveLength(1);
	expect(vi.getTimerCount()).toBe(0);
});

it("retries a transport failure while reading a wallet status body", async () => {
	vi.useFakeTimers();
	const response = Response.json({ status: "ready", wallet: bound });
	vi.spyOn(response, "json").mockRejectedValue(new TypeError("Connection interrupted"));
	fetcher.mockResolvedValueOnce(response);
	const result = createAccountWalletService(fetcher).getWallet(input());
	await vi.advanceTimersByTimeAsync(500);
	await expect(result).resolves.toEqual(bound);
	expect(fetcher).toHaveBeenCalledTimes(2);
	expect(vi.getTimerCount()).toBe(0);
});

it("cancels status backoff without another request", async () => {
	vi.useFakeTimers();
	fetcher.mockRejectedValue(new TypeError("Failed to fetch"));
	const controller = new AbortController();
	const reason = new Error("Cancelled retry");
	const result = expect(
		createAccountWalletService(fetcher).getWallet({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toBe(reason);
	await vi.advanceTimersByTimeAsync(100);
	controller.abort(reason);
	await result;
	await vi.advanceTimersByTimeAsync(120_000);
	expect(fetcher).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("checks account identity again on a retried status GET", async () => {
	vi.useFakeTimers();
	fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Your account changed",
	);
	await vi.advanceTimersByTimeAsync(100);
	session = { ...user, id: "another-account" };
	await vi.advanceTimersByTimeAsync(400);
	await result;
	expect(fetcher).toHaveBeenCalledTimes(2);
	expect(native.assertion).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

it("honors Retry-After while the preflight deadline still bounds the attempt", async () => {
	vi.useFakeTimers();
	fetcher.mockResolvedValue(new Response(null, { status: 429, headers: { "retry-after": "120" } }));
	const result = expect(createAccountWalletService(fetcher).getWallet(input())).rejects.toThrow(
		"setup timed out",
	);
	await vi.advanceTimersByTimeAsync(29_999);
	expect(fetcher).toHaveBeenCalledOnce();
	await vi.advanceTimersByTimeAsync(1);
	await result;
	expect(fetcher).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it.each(["wallet/connect-options", "wallet/connect"])(
	"never retries a transient %s POST",
	async (path) => {
		vi.useFakeTimers();
		const original = fetcher.getMockImplementation()!;
		fetcher.mockImplementation((url, init) =>
			url === `/api/v1/account/${path}`
				? Promise.resolve(
						Response.json(
							{ error: { code: "wallet_rpc_unavailable", message: "RPC unavailable" } },
							{ status: 503 },
						),
					)
				: original(url, init),
		);
		await expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
			"RPC unavailable",
		);
		expect(requestPaths().filter((value) => value === path)).toHaveLength(1);
		expect(native.assertion).toHaveBeenCalledTimes(path.endsWith("-options") ? 0 : 1);
		expect(vi.getTimerCount()).toBe(0);
	},
);

it("shares phase deadlines with the outer setup while allowing slow approval and confirmation", async () => {
	vi.useFakeTimers();
	status = "unbound";
	connectStatus = "pending";
	native.assertion.mockImplementation(
		() => new Promise((resolve) => setTimeout(() => resolve(new Credential()), 45_000)),
	);
	const original = fetcher.getMockImplementation()!;
	let firstRead = true;
	fetcher.mockImplementation((url, init) => {
		if (String(url).includes("wallet?")) {
			if (firstRead) firstRead = false;
			else
				return new Promise((resolve) =>
					setTimeout(() => resolve(Response.json({ status: "ready", wallet: bound })), 45_000),
				);
		}
		return original(url, init);
	});
	const result = withAccountWalletSetupTimeout(input().signal, (signal) =>
		createAccountWalletService(fetcher).connect({ expectedIdentity: user, signal }),
	);
	await vi.advanceTimersByTimeAsync(91_000);
	await expect(result).resolves.toEqual(bound);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("finishes retained setup without another approval or submission", async () => {
	vi.useFakeTimers();
	walletStatuses = ["pending", "pending", "ready"];
	const result = expect(createAccountWalletService(fetcher).connect(input())).resolves.toEqual(
		bound,
	);
	await vi.advanceTimersByTimeAsync(2_000);
	await result;
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		`wallet?expectedAccountId=${user.id}`,
		`wallet?expectedAccountId=${user.id}`,
		"session",
	]);
	expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/passkeys"))).toBe(false);
	expect(native.assertion).not.toHaveBeenCalled();
	expect(native.create).not.toHaveBeenCalled();
});

it("recovers transient retained status reads without preparing another approval", async () => {
	vi.useFakeTimers();
	status = "pending";
	const original = fetcher.getMockImplementation()!;
	let reads = 0;
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("wallet?")) {
			++reads;
			if (reads === 2 || reads === 3)
				return Response.json({ error: { code: "wallet_unavailable" } }, { status: 503 });
			if (reads === 4) return Response.json({ status: "ready", wallet: bound });
		}
		return original(url, init);
	});
	const result = createAccountWalletService(fetcher).connect(input());
	await vi.advanceTimersByTimeAsync(2_500);
	await expect(result).resolves.toEqual(bound);
	expect(reads).toBe(4);
	expect(native.assertion).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	expect(requestPaths().at(-1)).toBe("session");
	expect(vi.getTimerCount()).toBe(0);
});

it("returns null immediately for pending wallet reads without approving or polling", async () => {
	vi.useFakeTimers();
	walletStatuses = ["pending", "ready"];
	const service = createAccountWalletService(fetcher);
	await expect(service.getWallet(input())).resolves.toBeNull();
	expect(walletStatuses).toEqual(["ready"]);
	expect(vi.getTimerCount()).toBe(0);
	await expect(service.getWallet(input())).resolves.toEqual(bound);
	expect(native.assertion).not.toHaveBeenCalled();
});

it.each(["approval_required", "unbound"])(
	"shows a retry outcome when submitted activation settles to %s",
	async (terminal) => {
		vi.useFakeTimers();
		connectStatus = "pending";
		walletStatuses = ["unbound", terminal];
		const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
			terminal === "approval_required" ? "new passkey approval" : "binding could not be confirmed",
		);
		await vi.advanceTimersByTimeAsync(1_000);
		await result;
		expect(native.assertion).toHaveBeenCalledOnce();
		expect(
			fetcher.mock.calls.filter(([url]) => String(url).endsWith("connect-options")),
		).toHaveLength(1);
		expect(
			fetcher.mock.calls.filter(([url]) => String(url).endsWith("/wallet/connect")),
		).toHaveLength(1);
	},
);

it("bounds an in-flight confirmation request even when it ignores abort", async () => {
	vi.useFakeTimers();
	status = "pending";
	const original = fetcher.getMockImplementation()!;
	let reads = 0;
	let pollingSignal: AbortSignal | undefined;
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("wallet?") && ++reads === 2) {
			pollingSignal = init?.signal as AbortSignal;
			return new Promise<Response>(() => {});
		}
		return original(url, init);
	});
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"setup timed out",
	);
	await vi.advanceTimersByTimeAsync(120_000);
	await result;
	expect(pollingSignal?.aborted).toBe(true);
	expect(native.assertion).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

it("renews the same root after an initial pending activation expires", async () => {
	vi.useFakeTimers();
	walletStatuses = ["pending", "approval_required"];
	keys = [{ id: "unrelated", credentialId: "other", algorithm: PasskeyWalletAlgorithm.Es256 }];
	const result = expect(createAccountWalletService(fetcher).connect(input())).resolves.toEqual(
		bound,
	);
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	const options = fetcher.mock.calls.find(([url]) => String(url).endsWith("connect-options"));
	expect(JSON.parse(options![1]!.body as string).passkeyId).toBe(bound.passkeyId);
	expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/passkeys"))).toBe(false);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(native.create).not.toHaveBeenCalled();
});

it("fails closed when an initial pending binding disappears", async () => {
	vi.useFakeTimers();
	walletStatuses = ["pending", "unbound"];
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"binding could not be confirmed",
	);
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	expect(native.assertion).not.toHaveBeenCalled();
	expect(native.create).not.toHaveBeenCalled();
});

it("cancels pending polling immediately and removes its timers", async () => {
	vi.useFakeTimers();
	status = "pending";
	const controller = new AbortController();
	const result = expect(
		createAccountWalletService(fetcher).connect({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toThrow("Cancelled setup");
	await vi.advanceTimersByTimeAsync(0);
	const requests = fetcher.mock.calls.length;
	controller.abort(new Error("Cancelled setup"));
	await result;
	await vi.advanceTimersByTimeAsync(60_000);
	expect(fetcher).toHaveBeenCalledTimes(requests);
	expect(vi.getTimerCount()).toBe(0);
});

it("rejects an identity change at the retained wallet polling route", async () => {
	vi.useFakeTimers();
	status = "pending";
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Your account changed",
	);
	await vi.advanceTimersByTimeAsync(0);
	session = { ...user, id: "another-account" };
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		`wallet?expectedAccountId=${user.id}`,
	]);
	expect(native.assertion).not.toHaveBeenCalled();
});

it("rejects an identity change after a poll returns ready", async () => {
	vi.useFakeTimers();
	walletStatuses = ["pending", "ready"];
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		const response = await original(url, init);
		if (String(url).includes("wallet?") && walletStatuses.length === 0)
			session = { ...user, id: "another-account" };
		return response;
	});
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Your account changed",
	);
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(native.assertion).not.toHaveBeenCalled();
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		`wallet?expectedAccountId=${user.id}`,
		"session",
	]);
});

it("surfaces a terminal service error during reconciliation without new approval", async () => {
	vi.useFakeTimers();
	status = "pending";
	const original = fetcher.getMockImplementation()!;
	let reads = 0;
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("wallet?") && ++reads === 2)
			return Response.json({ error: { message: "Activation failed" } }, { status: 409 });
		return original(url, init);
	});
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Activation failed",
	);
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(native.assertion).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

it("renews an expired activation with the same bound root without exposing it as ready", async () => {
	status = "approval_required";
	keys = [
		{ id: "unrelated-new-key", credentialId: "other", algorithm: PasskeyWalletAlgorithm.Es256 },
	];
	const service = createAccountWalletService(fetcher);
	await expect(service.getWallet(input())).resolves.toBeNull();
	await expect(service.connect(input())).resolves.toEqual(bound);
	const options = fetcher.mock.calls.find(([url]) => String(url).endsWith("connect-options"));
	expect(JSON.parse(options![1]!.body as string).passkeyId).toBe(bound.passkeyId);
	expect(native.create).not.toHaveBeenCalled();
	expect(native.assertion).toHaveBeenCalledOnce();
});

it("keeps repeated pending setup retryable without enrolling or selecting another root", async () => {
	vi.useFakeTimers();
	status = "pending";
	const service = createAccountWalletService(fetcher);
	const first = expect(service.connect(input())).rejects.toThrow("same passkey");
	await vi.advanceTimersByTimeAsync(120_000);
	await first;
	expect(native.assertion).not.toHaveBeenCalled();
	walletStatuses = ["pending", "pending", "ready"];
	const retry = expect(service.connect(input())).resolves.toEqual(bound);
	await vi.advanceTimersByTimeAsync(2_000);
	await retry;
	expect(native.assertion).not.toHaveBeenCalled();
	expect(native.create).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/passkeys"))).toBe(false);
	const options = fetcher.mock.calls.filter(([url]) => String(url).endsWith("connect-options"));
	expect(options).toHaveLength(0);
	expect(vi.getTimerCount()).toBe(0);
});

it("stops polling on expired approval then renews the same root on the next click", async () => {
	vi.useFakeTimers();
	connectStatus = "pending";
	status = "approval_required";
	walletStatuses = ["unbound", "pending", "approval_required"];
	const service = createAccountWalletService(fetcher);
	const first = expect(service.connect(input())).rejects.toThrow("same passkey");
	await vi.advanceTimersByTimeAsync(2_000);
	await first;
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
	const calls = fetcher.mock.calls.length;
	await vi.advanceTimersByTimeAsync(120_000);
	expect(fetcher).toHaveBeenCalledTimes(calls);
	connectStatus = "ready";
	await expect(service.connect(input())).resolves.toEqual(bound);
	expect(native.assertion).toHaveBeenCalledTimes(2);
	expect(native.create).not.toHaveBeenCalled();
	const options = fetcher.mock.calls.filter(([url]) => String(url).endsWith("connect-options"));
	expect(options).toHaveLength(2);
	for (const [, init] of options)
		expect(JSON.parse(init!.body as string).passkeyId).toBe(bound.passkeyId);
});

it.each([undefined, null, { ...bound, passkeyId: "" }, { ...bound, accountId: "another" }])(
	"rejects a missing or malformed pending binding before polling or approval (%j)",
	async (invalid) => {
		vi.useFakeTimers();
		walletValues = [
			{ status: "pending", wallet: invalid },
			{ status: "pending", wallet: invalid },
		];
		const service = createAccountWalletService(fetcher);
		await expect(service.getWallet(input())).rejects.toThrow("invalid wallet");
		await expect(service.connect(input())).rejects.toThrow("invalid wallet");
		expect(fetcher.mock.calls.filter(([url]) => String(url).includes("wallet?"))).toHaveLength(2);
		expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
		expect(native.assertion).not.toHaveBeenCalled();
		expect(native.create).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	},
);

it.each([
	["passkeyId", "other-row"],
	["credentialId", "other-key"],
	["programAddress", "other-program"],
	["walletAddress", "other-state"],
	["address", "other-vault"],
	["genesisHash", "other-genesis"],
	["network", "devnet"],
	["rpId", "other.example"],
	["origins", ["https://other.example"]],
	["origins", [...bound.origins].reverse()],
])("rejects a changed %s during pending reconciliation", async (field, changed) => {
	vi.useFakeTimers();
	walletValues = [
		{ status: "pending", wallet: bound },
		{ status: "ready", wallet: { ...bound, [field as string]: changed } },
	];
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"binding changed",
	);
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(native.assertion).not.toHaveBeenCalled();
	expect(native.create).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

it("rejects a changed root after submitted setup remains pending", async () => {
	vi.useFakeTimers();
	connectStatus = "pending";
	walletValues = [
		{ status: "ready", wallet: bound },
		{ status: "pending", wallet: { ...bound, passkeyId: "another-root" } },
	];
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"binding changed",
	);
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("rejects an explicit different credential before reconciling a pending wallet", async () => {
	vi.useFakeTimers();
	status = "pending";
	await expect(
		createAccountWalletService(fetcher).connect({ ...input(), credentialId: "another-key" }),
	).rejects.toThrow("original passkey");
	expect(native.assertion).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

it("rejects options that target a different root after pending setup needs fresh approval", async () => {
	vi.useFakeTimers();
	walletStatuses = ["pending", "approval_required"];
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) =>
		String(url).endsWith("connect-options")
			? Response.json({
					operationId: "operation",
					publicKey: { ...publicKey, allowCredentials: [{ type: "public-key", id: "other-key" }] },
				})
			: original(url, init),
	);
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"original passkey",
	);
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(native.assertion).not.toHaveBeenCalled();
	expect(native.create).not.toHaveBeenCalled();
});

it.each([undefined, { ...bound, passkeyId: "other-row" }, { ...bound, credentialId: "other-key" }])(
	"rejects a malformed or different pending submission binding (%j)",
	async (invalid) => {
		vi.useFakeTimers();
		connectStatus = "pending";
		connectWallet = invalid;
		await expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow();
		expect(native.assertion).toHaveBeenCalledOnce();
		expect(fetcher.mock.calls.filter(([url]) => String(url).includes("wallet?"))).toHaveLength(1);
		expect(vi.getTimerCount()).toBe(0);
	},
);

it("cancels submitted setup polling without another assertion or request", async () => {
	vi.useFakeTimers();
	connectStatus = "pending";
	const controller = new AbortController();
	const result = expect(
		createAccountWalletService(fetcher).connect({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toThrow("Cancelled setup");
	await vi.advanceTimersByTimeAsync(0);
	expect(native.assertion).toHaveBeenCalledOnce();
	const calls = fetcher.mock.calls.length;
	controller.abort(new Error("Cancelled setup"));
	await result;
	await vi.advanceTimersByTimeAsync(120_000);
	expect(fetcher).toHaveBeenCalledTimes(calls);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("rejects an account switch while a submitted setup is polling", async () => {
	vi.useFakeTimers();
	connectStatus = "pending";
	const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Your account changed",
	);
	await vi.advanceTimersByTimeAsync(0);
	session = { ...user, id: "another-account" };
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		"wallet/connect-options",
		"wallet/connect",
		`wallet?expectedAccountId=${user.id}`,
	]);
	expect(vi.getTimerCount()).toBe(0);
});

it("does not create a wallet passkey when the program service is unavailable", async () => {
	fetcher.mockImplementation(async (url) =>
		url === "/api/v1/account/session"
			? Response.json({ expiresAt: sessionExpiresAt, user })
			: Response.json(
					{ error: { code: "wallet_configuration_invalid", message: "Program unavailable" } },
					{ status: 503 },
				),
	);
	await expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Program unavailable",
	);
	expect(native.create).not.toHaveBeenCalled();
});

it("rejects a changed cookie identity after a native assertion at the connect route", async () => {
	native.assertion.mockImplementation(async () => {
		session = { ...user, id: "another-account" };
		return new Credential();
	});
	await expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Your account changed",
	);
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		"wallet/connect-options",
		"wallet/connect",
	]);
});

it("rejects an account switch during passkey inventory before native approval", async () => {
	status = "unbound";
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		const response = await original(url, init);
		if (url === "/api/v1/account/passkeys") session = { ...user, id: "another-account" };
		return response;
	});
	await expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
		"Your account changed",
	);
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		"passkeys",
		"wallet/connect-options",
	]);
	expect(native.assertion).not.toHaveBeenCalled();
});

it.each(["ready", "pending"])(
	"checks the final cookie identity after a %s connect result finishes",
	async (responseStatus) => {
		vi.useFakeTimers();
		connectStatus = responseStatus;
		const original = fetcher.getMockImplementation()!;
		fetcher.mockImplementation(async (url, init) => {
			const response = await original(url, init);
			// Switch after the server's successful response, including the last poll.
			if (
				(responseStatus === "ready" && url === "/api/v1/account/wallet/connect") ||
				(responseStatus === "pending" &&
					String(url).includes("wallet?") &&
					native.assertion.mock.calls.length > 0)
			)
				session = { ...user, id: "another-account" };
			return response;
		});
		const result = expect(createAccountWalletService(fetcher).connect(input())).rejects.toThrow(
			"Your account changed",
		);
		await vi.advanceTimersByTimeAsync(responseStatus === "pending" ? 1_000 : 0);
		await result;
		expect(requestPaths()).toEqual([
			`wallet?expectedAccountId=${user.id}`,
			"wallet/connect-options",
			"wallet/connect",
			...(responseStatus === "pending" ? [`wallet?expectedAccountId=${user.id}`] : []),
			"session",
		]);
		expect(native.assertion).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	},
);

it("does not submit a native approval after its owner is cancelled", async () => {
	const controller = new AbortController();
	native.assertion.mockImplementation(async () => {
		controller.abort(new Error("Cancelled connection"));
		return new Credential();
	});
	await expect(
		createAccountWalletService(fetcher).connect({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toThrow("Cancelled connection");
	expect(requestPaths()).toEqual([`wallet?expectedAccountId=${user.id}`, "wallet/connect-options"]);
});

it("does not publish a cancelled connection after its final identity read", async () => {
	const controller = new AbortController();
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		const response = await original(url, init);
		if (url === "/api/v1/account/session") controller.abort(new Error("Cancelled connection"));
		return response;
	});
	await expect(
		createAccountWalletService(fetcher).connect({
			expectedIdentity: user,
			signal: controller.signal,
		}),
	).rejects.toThrow("Cancelled connection");
	expect(requestPaths()).toEqual([
		`wallet?expectedAccountId=${user.id}`,
		"wallet/connect-options",
		"wallet/connect",
		"session",
	]);
});

it("requires a fresh native assertion for the exact prepared transfer and waits for confirmation", async () => {
	const service = createAccountWalletService(fetcher);
	const signal = new AbortController().signal;
	await expect(
		service.asWallet(bound, user).sendSol({ recipient: "recipient", amount: "0.12", signal }),
	).resolves.toBe("confirmed-signature");
	const options = fetcher.mock.calls.find(([url]) => String(url).endsWith("send-options"));
	expect(JSON.parse(options![1]!.body as string)).toEqual({
		expectedAccountId: user.id,
		recipient: "recipient",
		amount: "0.12",
	});
	expect(native.assertion).toHaveBeenCalledExactlyOnceWith({
		publicKey: { ...publicKey, userVerification: "required" },
		signal,
	});
	const submission = fetcher.mock.calls.find(([url]) => String(url).endsWith("/wallet/send"));
	expect(JSON.parse(submission![1]!.body as string)).toEqual({
		expectedAccountId: user.id,
		operationId: "operation",
		response: signed,
	});
});

it("reports approval only after the passkey resolves and before submitting", async () => {
	let approve!: (credential: Credential) => void;
	native.assertion.mockReturnValue(new Promise((resolve) => (approve = resolve)));
	const onApproved = vi.fn(() => {
		expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/wallet/send"))).toBe(false);
	});
	const result = createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
		recipient: "recipient",
		amount: "0.12",
		signal: input().signal,
		onApproved,
	});
	await vi.waitFor(() => expect(native.assertion).toHaveBeenCalledOnce());
	expect(onApproved).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/wallet/send"))).toBe(false);
	approve(new Credential());
	await expect(result).resolves.toBe("confirmed-signature");
	expect(onApproved).toHaveBeenCalledOnce();
});

it.each(["cancel", "identity"])("does not report approval after %s failure", async (failure) => {
	const onApproved = vi.fn();
	if (failure === "cancel")
		native.assertion.mockRejectedValue(new DOMException("Cancelled passkey", "NotAllowedError"));
	else
		native.assertion.mockImplementation(async () => {
			session = { ...user, id: "another-account" };
			return new Credential();
		});
	await expect(
		createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
			recipient: "recipient",
			amount: "0.12",
			signal: input().signal,
			onApproved,
		}),
	).rejects.toThrow();
	expect(onApproved).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/wallet/send"))).toBe(false);
});

it("checks cancellation from the approval callback before submitting", async () => {
	const controller = new AbortController();
	const onApproved = vi.fn(() => controller.abort(new Error("Closed payment")));
	await expect(
		createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
			recipient: "recipient",
			amount: "0.12",
			signal: controller.signal,
			onApproved,
		}),
	).rejects.toThrow("Closed payment");
	expect(onApproved).toHaveBeenCalledOnce();
	expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/wallet/send"))).toBe(false);
});

it("polls the exact pending transfer until confirmed without another approval or submission", async () => {
	vi.useFakeTimers();
	sendStatus = "pending";
	transfer = { status: "pending", operationId: "operation", signature: "unconfirmed-signature" };
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	let settled = false;
	const result = adapter
		.sendSol({ recipient: "recipient", amount: "0.12", signal: input().signal })
		.then((signature) => {
			settled = true;
			return signature;
		});
	await vi.advanceTimersByTimeAsync(1_000);
	expect(settled).toBe(false);
	transfer = { status: "confirmed", operationId: "operation", signature: "final-signature" };
	await vi.advanceTimersByTimeAsync(1_000);
	await expect(result).resolves.toBe("final-signature");
	const polls = fetcher.mock.calls.filter(([url]) => String(url).includes("/wallet/send?"));
	expect(polls).toHaveLength(2);
	for (const [url, init] of polls) {
		expect(String(url)).toBe(
			"/api/v1/account/wallet/send?expectedAccountId=account-one&operationId=operation",
		);
		expect(init?.method).toBe("GET");
	}
	expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("send-options"))).toHaveLength(
		1,
	);
	expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/wallet/send"))).toHaveLength(
		1,
	);
	const reconciliations = fetcher.mock.calls.filter(([url]) =>
		String(url).endsWith("/send/reconcile"),
	);
	expect(reconciliations).toHaveLength(1);
	expect(JSON.parse(reconciliations[0]![1]!.body as string)).toEqual({
		expectedAccountId: user.id,
		operationId: "operation",
	});
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
	await expect(adapter.getPendingTransaction!()).resolves.toBeNull();
});

it("advances a pending transfer through reconciliation rather than waiting on read-only status", async () => {
	vi.useFakeTimers();
	sendStatus = "pending";
	transfer = { status: "pending", operationId: "operation" };
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		if (url === "/api/v1/account/wallet/send/reconcile") {
			transfer = {
				status: "confirmed",
				operationId: "operation",
				signature: "retained-proof-result",
			};
		}
		return original(url, init);
	});
	const result = createAccountWalletService(fetcher)
		.asWallet(bound, user)
		.sendSol({ recipient: "recipient", amount: "1", signal: input().signal });
	await vi.advanceTimersByTimeAsync(1_000);
	await expect(result).resolves.toBe("retained-proof-result");
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(fetcher.mock.calls.filter(([url]) => url === "/api/v1/account/wallet/send")).toHaveLength(
		1,
	);
});

it.each(["replacement", "identity", "cancel"])(
	"rejects recovery reconciliation after %s",
	async (change) => {
		transfer = { status: "pending", operationId: "retained-operation" };
		const controller = new AbortController();
		const original = fetcher.getMockImplementation()!;
		fetcher.mockImplementation(async (url, init) => {
			if (url === "/api/v1/account/wallet/send/reconcile") {
				if (change === "identity") session = { ...user, id: "successor-account" };
				if (change === "cancel") controller.abort(new Error("Cancelled transfer"));
				return Response.json({
					status: "confirmed",
					operationId: change === "replacement" ? "successor-operation" : "retained-operation",
					signature: "late-result",
				});
			}
			return original(url, init);
		});
		await expect(
			createAccountWalletService(fetcher).asWallet(bound, user).getPendingTransaction!(
				controller.signal,
			),
		).rejects.toThrow();
		expect(native.assertion).not.toHaveBeenCalled();
	},
);

it("surfaces a failed polled transfer and leaves its terminal result for review", async () => {
	vi.useFakeTimers();
	sendStatus = "pending";
	transfer = { status: "failed", operationId: "operation", code: "wallet_fresh_approval_required" };
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	const result = expect(
		adapter.sendSol({ recipient: "recipient", amount: "0.12", signal: input().signal }),
	).rejects.toThrow("Your transfer failed");
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	await expect(adapter.getPendingTransaction!(input().signal)).resolves.toMatchObject({
		status: "failed",
	});
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it.each([
	{ status: "confirmed", operationId: "successor-operation", signature: "successor-signature" },
	{ status: "pending", operationId: "successor-operation" },
	{ status: "none" },
	{ status: "awaiting", operationId: "operation" },
	{ status: ["confirmed"], operationId: "operation", signature: "malformed-status-signature" },
])("rejects a poll that no longer identifies the approved transfer (%j)", async (value) => {
	vi.useFakeTimers();
	sendStatus = "pending";
	transfer = value;
	const result = expect(
		createAccountWalletService(fetcher)
			.asWallet(bound, user)
			.sendSol({ recipient: "recipient", amount: "0.12", signal: input().signal }),
	).rejects.toThrow("transfer could not be checked");
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("rejects a mismatched send response before polling it", async () => {
	vi.useFakeTimers();
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) =>
		url === "/api/v1/account/wallet/send"
			? Response.json({ status: "pending", operationId: "another-operation" })
			: original(url, init),
	);
	await expect(
		createAccountWalletService(fetcher)
			.asWallet(bound, user)
			.sendSol({ recipient: "recipient", amount: "0.12", signal: input().signal }),
	).rejects.toThrow("transfer could not be checked");
	expect(fetcher.mock.calls.some(([url]) => String(url).includes("/wallet/send?"))).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});

it("requires a signature from confirmed evidence before acknowledging a polled transfer", async () => {
	vi.useFakeTimers();
	sendStatus = "pending";
	transfer = { status: "confirmed", operationId: "operation" };
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	const result = expect(
		adapter.sendSol({ recipient: "recipient", amount: "0.12", signal: input().signal }),
	).rejects.toThrow("signature could not be confirmed");
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(vi.getTimerCount()).toBe(0);
	await expect(adapter.getPendingTransaction!(input().signal)).resolves.toMatchObject({
		status: "confirmed",
		operationId: "operation",
	});
});

it("stops transfer polling on cancellation and preserves the pending result", async () => {
	vi.useFakeTimers();
	sendStatus = "pending";
	transfer = { status: "pending", operationId: "operation" };
	const controller = new AbortController();
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	const result = expect(
		adapter.sendSol({ recipient: "recipient", amount: "0.12", signal: controller.signal }),
	).rejects.toThrow("Cancelled transfer");
	await vi.advanceTimersByTimeAsync(0);
	const calls = fetcher.mock.calls.length;
	controller.abort(new Error("Cancelled transfer"));
	await result;
	await vi.advanceTimersByTimeAsync(120_000);
	expect(fetcher).toHaveBeenCalledTimes(calls);
	expect(vi.getTimerCount()).toBe(0);
	await expect(adapter.getPendingTransaction!()).resolves.toMatchObject({ status: "pending" });
});

it.each(["abort", "identity"])(
	"rejects late transfer confirmation after %s while a poll is in flight",
	async (change) => {
		vi.useFakeTimers();
		sendStatus = "pending";
		const controller = new AbortController();
		let complete!: (response: Response) => void;
		const original = fetcher.getMockImplementation()!;
		fetcher.mockImplementation(async (url, init) =>
			String(url).includes("/wallet/send?")
				? new Promise<Response>((resolve) => {
						complete = resolve;
					})
				: original(url, init),
		);
		const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
		const result = expect(
			adapter.sendSol({ recipient: "recipient", amount: "0.12", signal: controller.signal }),
		).rejects.toThrow(change === "abort" ? "Cancelled transfer" : "Your account changed");
		await vi.advanceTimersByTimeAsync(1_000);
		if (change === "abort") controller.abort(new Error("Cancelled transfer"));
		else session = { ...user, id: "another-account" };
		complete(Response.json({ status: "confirmed", operationId: "operation", signature: "late" }));
		await result;
		expect(native.assertion).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
		session = user;
		fetcher.mockImplementation(original);
		transfer = { status: "confirmed", operationId: "operation", signature: "late" };
		await expect(adapter.getPendingTransaction!()).resolves.toMatchObject({ status: "confirmed" });
	},
);

it("rejects an account switch before checking the pending transfer", async () => {
	vi.useFakeTimers();
	sendStatus = "pending";
	const result = expect(
		createAccountWalletService(fetcher)
			.asWallet(bound, user)
			.sendSol({ recipient: "recipient", amount: "0.12", signal: input().signal }),
	).rejects.toThrow("Your account changed");
	await vi.advanceTimersByTimeAsync(0);
	session = { ...user, id: "another-account" };
	await vi.advanceTimersByTimeAsync(1_000);
	await result;
	expect(fetcher.mock.calls.some(([url]) => String(url).includes("/wallet/send?"))).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});

it("bounds transfer polling and retains the unresolved operation for explicit recovery", async () => {
	vi.useFakeTimers();
	sendStatus = "pending";
	transfer = { status: "pending", operationId: "operation", signature: "pending-signature" };
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	const result = expect(
		adapter.sendSol({
			recipient: "recipient",
			amount: "0.12",
			signal: new AbortController().signal,
		}),
	).rejects.toThrow("still being confirmed");
	await vi.advanceTimersByTimeAsync(120_000);
	await result;
	const calls = fetcher.mock.calls.length;
	await vi.advanceTimersByTimeAsync(120_000);
	expect(fetcher).toHaveBeenCalledTimes(calls);
	expect(vi.getTimerCount()).toBe(0);
	await expect(adapter.getPendingTransaction!()).resolves.toMatchObject({
		status: "pending",
		operationId: "operation",
		canResume: true,
	});
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("send-options"))).toHaveLength(
		1,
	);
	expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/wallet/send"))).toHaveLength(
		1,
	);
});

it("aborts an in-flight transfer read when the confirmation budget expires", async () => {
	vi.useFakeTimers();
	sendStatus = "pending";
	let pollingSignal: AbortSignal | undefined;
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("/wallet/send?")) {
			pollingSignal = init?.signal as AbortSignal;
			return new Promise<Response>((_, reject) => {
				pollingSignal!.addEventListener("abort", () => reject(pollingSignal!.reason), {
					once: true,
				});
			});
		}
		return original(url, init);
	});
	const result = expect(
		createAccountWalletService(fetcher)
			.asWallet(bound, user)
			.sendSol({ recipient: "recipient", amount: "0.12", signal: new AbortController().signal }),
	).rejects.toThrow("still being confirmed");
	await vi.advanceTimersByTimeAsync(120_000);
	await result;
	expect(pollingSignal?.aborted).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

it("reads the exact bound wallet balance with one authenticated request", async () => {
	await expect(
		createAccountWalletService(fetcher).asWallet(bound, user).getBalance(),
	).resolves.toBe(2_000_000_000n);
	expect(requestPaths()).toEqual([`wallet/balance?expectedAccountId=${user.id}`]);
	expect(fetcher.mock.calls[0]![1]).toMatchObject({
		credentials: "include",
		referrerPolicy: "same-origin",
		cache: "no-store",
		method: "GET",
	});
	expect(native.assertion).not.toHaveBeenCalled();
});

it.each([null, { ...user, id: "another-account" }])(
	"rejects a balance read with an absent or switched cookie (%j)",
	async (identity) => {
		session = identity;
		await expect(
			createAccountWalletService(fetcher).asWallet(bound, user).getBalance(),
		).rejects.toThrow("Your account changed");
		expect(requestPaths()).toEqual([`wallet/balance?expectedAccountId=${user.id}`]);
	},
);

it.each([
	{ email: user.email, name: user.name },
	{ ...user, id: "another-account" },
])("rejects a balance adapter without the bound account identity (%j)", async (identity) => {
	await expect(
		createAccountWalletService(fetcher).asWallet(bound, identity).getBalance(),
	).rejects.toThrow("Sign in again");
	expect(fetcher).not.toHaveBeenCalled();
});

it.each([
	{ address: "different-vault", network: bound.network, lamports: "2000000000" },
	{ address: bound.address, network: "devnet", lamports: "2000000000" },
	{ address: bound.address, network: bound.network, lamports: "-1" },
	{ address: bound.address, network: bound.network, lamports: 2000000000 },
])("rejects a balance with a different binding or invalid lamports (%j)", async (value) => {
	fetcher.mockResolvedValue(Response.json(value));
	await expect(
		createAccountWalletService(fetcher).asWallet(bound, user).getBalance(),
	).rejects.toThrow("balance could not be confirmed");
	expect(requestPaths()).toEqual([`wallet/balance?expectedAccountId=${user.id}`]);
});

it("rejects a late balance response after its request signal expires", async () => {
	const controller = new AbortController();
	const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		const response = await original(url, init);
		controller.abort(new Error("Balance request timed out"));
		return response;
	});
	try {
		await expect(
			createAccountWalletService(fetcher).asWallet(bound, user).getBalance(),
		).rejects.toThrow("Balance request timed out");
		expect(timeout).toHaveBeenCalledExactlyOnceWith(20_000);
		expect(requestPaths()).toEqual([`wallet/balance?expectedAccountId=${user.id}`]);
	} finally {
		timeout.mockRestore();
	}
});

it("reconciles an unresolved transfer with its retained proof without asserting or resubmitting it", async () => {
	transfer = { status: "pending", operationId: "retained-operation" };
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	await expect(adapter.getPendingTransaction!()).resolves.toEqual({
		kind: "transfer",
		status: "pending",
		signature: "",
		operationId: "retained-operation",
		canResume: true,
	});
	expect(native.assertion).not.toHaveBeenCalled();
	const posts = fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
	expect(posts).toHaveLength(1);
	expect(posts[0]![0]).toBe("/api/v1/account/wallet/send/reconcile");
	expect(JSON.parse(posts[0]![1]!.body as string)).toEqual({
		expectedAccountId: user.id,
		operationId: "retained-operation",
	});
	await expect(adapter.acknowledgeTransaction!("retained-operation")).rejects.toThrow(
		"final result",
	);
});

it("explicitly resumes the same approved operation then acknowledges its checked terminal result", async () => {
	transfer = {
		status: "pending",
		operationId: "retained-operation",
		signature: "original-signature",
	};
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		if (url === "/api/v1/account/wallet/send/reconcile")
			transfer = { ...transfer, status: "confirmed" };
		return original(url, init);
	});
	await adapter.resumeTransaction!("retained-operation");
	const resume = fetcher.mock.calls.find(([url]) => String(url).endsWith("/send/reconcile"));
	expect(JSON.parse(resume![1]!.body as string)).toEqual({
		expectedAccountId: user.id,
		operationId: "retained-operation",
	});
	await expect(adapter.getPendingTransaction!()).resolves.toMatchObject({
		status: "confirmed",
		signature: "original-signature",
	});
	await adapter.acknowledgeTransaction!("retained-operation");
	await expect(adapter.getPendingTransaction!()).resolves.toBeNull();
	expect(native.assertion).not.toHaveBeenCalled();
});

it("persists Continue for a failed transfer so fresh wallet adapters do not show it again", async () => {
	transfer = { status: "failed", operationId: "failed-operation", signature: "failed-signature" };
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	await expect(adapter.getPendingTransaction!()).resolves.toMatchObject({ status: "failed" });
	await adapter.acknowledgeTransaction!("failed-operation");
	const saved = fetcher.mock.calls.find(([url]) => String(url).endsWith("/send/acknowledge"));
	expect(JSON.parse(saved![1]!.body as string)).toEqual({
		expectedAccountId: user.id,
		operationId: "failed-operation",
	});
	expect(
		fetcher.mock.calls.some(([url]) => String(url).includes("operationId=failed-operation")),
	).toBe(true);
	await expect(
		createAccountWalletService(fetcher).asWallet(bound, user).getPendingTransaction!(),
	).resolves.toBeNull();
	expect(native.assertion).not.toHaveBeenCalled();
});

it.each(["failure", "wrong-operation", "wrong-status"])(
	"keeps a failed transfer available when saving its review returns %s",
	async (outcome) => {
		transfer = { status: "failed", operationId: "failed-operation", signature: "failed-signature" };
		const original = fetcher.getMockImplementation()!;
		fetcher.mockImplementation(async (url, init) => {
			if (String(url).endsWith("/send/acknowledge")) {
				if (outcome === "failure") throw new Error("Service unavailable");
				return Response.json({
					status: outcome === "wrong-status" ? "pending" : "acknowledged",
					operationId: outcome === "wrong-operation" ? "another-operation" : "failed-operation",
				});
			}
			return original(url, init);
		});
		const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
		await expect(adapter.acknowledgeTransaction!("failed-operation")).rejects.toThrow();
		await expect(adapter.getPendingTransaction!()).resolves.toMatchObject({ status: "failed" });
	},
);

it("acknowledges the exact reviewed operation without hiding a newer pending transfer", async () => {
	const old = { status: "failed", operationId: "old-operation", signature: "failed-signature" };
	transfer = { status: "pending", operationId: "new-operation", signature: "new-signature" };
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("/send?") && String(url).includes("operationId=old-operation"))
			return Response.json(old);
		if (String(url).endsWith("/send/acknowledge"))
			return Response.json({ status: "acknowledged", operationId: "old-operation" });
		return original(url, init);
	});
	const adapter = createAccountWalletService(fetcher).asWallet(bound, user);
	await adapter.acknowledgeTransaction!("old-operation");
	await expect(adapter.getPendingTransaction!()).resolves.toMatchObject({
		operationId: "new-operation",
		status: "pending",
	});
});

function rpcUnavailable(retryAfter?: string) {
	return Response.json(
		{ error: { code: "wallet_rpc_unavailable", message: "RPC throttled" } },
		{ status: 503, ...(retryAfter ? { headers: { "retry-after": retryAfter } } : {}) },
	);
}

it("recovers one saved send approval through throttled exact-operation checks", async () => {
	vi.useFakeTimers();
	const started = Date.now();
	const checks: Array<{ path: string; elapsed: number }> = [];
	const original = fetcher.getMockImplementation()!;
	let reconciliations = 0;
	transfer = { status: "pending", operationId: "operation" };
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("/wallet/send?") || String(url).endsWith("/send/reconcile"))
			checks.push({ path: String(url), elapsed: Date.now() - started });
		if (url === "/api/v1/account/wallet/send") return rpcUnavailable("3");
		if (url === "/api/v1/account/wallet/send/reconcile") {
			if (++reconciliations === 1) return rpcUnavailable();
			return Response.json({
				status: "confirmed",
				operationId: "operation",
				signature: "saved-proof",
			});
		}
		return original(url, init);
	});
	const onApproved = vi.fn();
	const result = createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
		recipient: "recipient",
		amount: "1",
		signal: input().signal,
		onApproved,
	});
	await vi.advanceTimersByTimeAsync(2_999);
	expect(checks).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	expect(reconciliations).toBe(1);
	await vi.advanceTimersByTimeAsync(3_999);
	expect(reconciliations).toBe(1);
	await vi.advanceTimersByTimeAsync(1);
	await expect(result).resolves.toBe("saved-proof");
	expect(checks).toEqual([
		{
			path: `/api/v1/account/wallet/send?expectedAccountId=${user.id}&operationId=operation`,
			elapsed: 3_000,
		},
		{ path: "/api/v1/account/wallet/send/reconcile", elapsed: 3_000 },
		{
			path: `/api/v1/account/wallet/send?expectedAccountId=${user.id}&operationId=operation`,
			elapsed: 7_000,
		},
		{ path: "/api/v1/account/wallet/send/reconcile", elapsed: 7_000 },
	]);
	for (const [, init] of fetcher.mock.calls.filter(([url]) =>
		String(url).endsWith("/send/reconcile"),
	))
		expect(JSON.parse(init!.body as string)).toEqual({
			expectedAccountId: user.id,
			operationId: "operation",
		});
	expect(requestPaths().filter((path) => path === "wallet/send")).toHaveLength(1);
	expect(requestPaths().filter((path) => path === "wallet/send-options")).toHaveLength(1);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(onApproved).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it.each([
	{ status: "none" },
	{ status: "awaiting", operationId: "operation" },
	{ status: "pending", operationId: "replacement" },
	{ status: "confirmed", operationId: "replacement", signature: "unbound-signature" },
	{ status: "confirmed", operationId: "operation", signature: "" },
])("stops retained-send recovery on unsafe observed evidence %j", async (observed) => {
	vi.useFakeTimers();
	transfer = observed;
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) =>
		url === "/api/v1/account/wallet/send" ? rpcUnavailable() : original(url, init),
	);
	const result = expect(
		createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
			recipient: "recipient",
			amount: "1",
			signal: input().signal,
		}),
	).rejects.toThrow();
	await vi.advanceTimersByTimeAsync(2_000);
	await result;
	expect(requestPaths().filter((path) => path === "wallet/send")).toHaveLength(1);
	expect(requestPaths()).not.toContain("wallet/send/reconcile");
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it.each([
	[401, "wallet_rpc_unavailable", undefined],
	[403, "wallet_rpc_unavailable", undefined],
	[503, "wallet_proof_invalid", undefined],
	[503, "wallet_configuration_invalid", undefined],
	[503, "wallet_rpc_unavailable", false],
	[503, "wallet_unavailable", undefined],
	[503, "unknown_error", undefined],
	[503, undefined, undefined],
])(
	"does not retry a send failure without explicit transient evidence %s/%s/%s",
	async (status, code, retryable) => {
		vi.useFakeTimers();
		const original = fetcher.getMockImplementation()!;
		fetcher.mockImplementation(async (url, init) =>
			url === "/api/v1/account/wallet/send"
				? Response.json(
						{ error: { code, retryable, message: "Stop here" } },
						{ status: status as number },
					)
				: original(url, init),
		);
		await expect(
			createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
				recipient: "recipient",
				amount: "1",
				signal: input().signal,
			}),
		).rejects.toThrow("Stop here");
		await vi.advanceTimersByTimeAsync(120_000);
		expect(requestPaths().filter((path) => path === "wallet/send")).toHaveLength(1);
		expect(requestPaths().some((path) => path.startsWith("wallet/send?"))).toBe(false);
		expect(requestPaths()).not.toContain("wallet/send/reconcile");
		expect(vi.getTimerCount()).toBe(0);
	},
);

it.each(["transport", "unknown"])(
	"does not retry an ambiguous initial send %s failure",
	async (failure) => {
		const original = fetcher.getMockImplementation()!;
		fetcher.mockImplementation(async (url, init) => {
			if (url === "/api/v1/account/wallet/send")
				throw failure === "transport"
					? new TypeError("Connection lost")
					: new Error("Unknown error");
			return original(url, init);
		});
		await expect(
			createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
				recipient: "recipient",
				amount: "1",
				signal: input().signal,
			}),
		).rejects.toThrow();
		expect(requestPaths().filter((path) => path === "wallet/send")).toHaveLength(1);
		expect(requestPaths().some((path) => path.startsWith("wallet/send?"))).toBe(false);
	},
);

it.each(["abort", "identity", "auth", "proof", "unknown"])(
	"stops transient send recovery after %s",
	async (failure) => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const original = fetcher.getMockImplementation()!;
		transfer = { status: "pending", operationId: "operation" };
		fetcher.mockImplementation(async (url, init) => {
			if (url === "/api/v1/account/wallet/send") return rpcUnavailable();
			if (String(url).includes("/wallet/send?")) {
				if (failure === "identity") session = { ...user, id: "other-account" };
				if (failure === "auth")
					return Response.json({ error: { message: "Signed out" } }, { status: 401 });
			}
			if (url === "/api/v1/account/wallet/send/reconcile")
				return Response.json(
					{
						error: {
							code: failure === "proof" ? "wallet_proof_invalid" : "unknown_error",
							message: "Terminal",
						},
					},
					{ status: 503 },
				);
			return original(url, init);
		});
		const result = expect(
			createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
				recipient: "recipient",
				amount: "1",
				signal: controller.signal,
			}),
		).rejects.toThrow();
		await vi.advanceTimersByTimeAsync(1_999);
		if (failure === "abort") controller.abort(new Error("Closed transfer"));
		await vi.advanceTimersByTimeAsync(1);
		await result;
		const calls = fetcher.mock.calls.length;
		await vi.advanceTimersByTimeAsync(120_000);
		expect(fetcher).toHaveBeenCalledTimes(calls);
		expect(requestPaths().filter((path) => path === "wallet/send")).toHaveLength(1);
		if (["abort", "identity", "auth"].includes(failure))
			expect(requestPaths()).not.toContain("wallet/send/reconcile");
		expect(vi.getTimerCount()).toBe(0);
	},
);

it("bounds persistent typed send failures and caps recovery backoff", async () => {
	vi.useFakeTimers();
	const started = Date.now();
	const checks: number[] = [];
	transfer = { status: "pending", operationId: "operation" };
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		if (String(url).includes("/wallet/send?")) checks.push(Date.now() - started);
		if (url === "/api/v1/account/wallet/send" || String(url).endsWith("/send/reconcile"))
			return rpcUnavailable();
		return original(url, init);
	});
	const result = expect(
		createAccountWalletService(fetcher).asWallet(bound, user).sendSol({
			recipient: "recipient",
			amount: "1",
			signal: input().signal,
		}),
	).rejects.toThrow("still being confirmed");
	await vi.advanceTimersByTimeAsync(120_000);
	await result;
	expect(checks.slice(0, 5)).toEqual([2_000, 6_000, 14_000, 24_000, 34_000]);
	expect(checks).toHaveLength(13);
	expect(requestPaths().filter((path) => path === "wallet/send")).toHaveLength(1);
	expect(native.assertion).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("recovers a transient pending-status reconciliation without a new approval", async () => {
	vi.useFakeTimers();
	transfer = { status: "pending", operationId: "retained-operation" };
	const original = fetcher.getMockImplementation()!;
	let reconciliations = 0;
	fetcher.mockImplementation(async (url, init) => {
		if (url === "/api/v1/account/wallet/send/reconcile") {
			if (++reconciliations === 1) return rpcUnavailable();
			return Response.json({
				status: "confirmed",
				operationId: "retained-operation",
				signature: "recovered",
			});
		}
		return original(url, init);
	});
	const result = createAccountWalletService(fetcher).asWallet(bound, user).getPendingTransaction!(
		input().signal,
	);
	await vi.advanceTimersByTimeAsync(1_999);
	expect(reconciliations).toBe(1);
	await vi.advanceTimersByTimeAsync(1);
	await expect(result).resolves.toMatchObject({
		status: "confirmed",
		operationId: "retained-operation",
		signature: "recovered",
	});
	expect(requestPaths().filter((path) => path.includes("operationId="))).toEqual([
		`wallet/send?expectedAccountId=${user.id}&operationId=retained-operation`,
	]);
	expect(native.assertion).not.toHaveBeenCalled();
	expect(requestPaths()).not.toContain("wallet/send");
	expect(vi.getTimerCount()).toBe(0);
});

it("returns retained pending before the caller's 20-second deadline including a slow initial GET", async () => {
	vi.useFakeTimers();
	transfer = { status: "pending", operationId: "retained-operation" };
	const original = fetcher.getMockImplementation()!;
	const controller = new AbortController();
	const outerTimeout = setTimeout(
		() => controller.abort(new Error("Outer request timed out")),
		20_000,
	);
	fetcher.mockImplementation(async (url, init) => {
		if (url === "/api/v1/account/wallet/send/reconcile") return rpcUnavailable("60");
		if (String(url).includes("/wallet/send?"))
			await new Promise((resolve) => setTimeout(resolve, 4_000));
		return original(url, init);
	});
	let settled = false;
	const result = createAccountWalletService(fetcher).asWallet(bound, user).getPendingTransaction!(
		controller.signal,
	).then((value) => {
		settled = true;
		return value;
	});
	await vi.advanceTimersByTimeAsync(14_999);
	expect(settled).toBe(false);
	await vi.advanceTimersByTimeAsync(1);
	await expect(result).resolves.toMatchObject({
		status: "pending",
		operationId: "retained-operation",
		canResume: true,
	});
	expect(controller.signal.aborted).toBe(false);
	expect(requestPaths().filter((path) => path === "wallet/send/reconcile")).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(120_000);
	expect(requestPaths().filter((path) => path === "wallet/send/reconcile")).toHaveLength(1);
	expect(native.assertion).not.toHaveBeenCalled();
	clearTimeout(outerTimeout);
	expect(vi.getTimerCount()).toBe(0);
});

it.each(["abort", "identity"])(
	"gives caller %s priority over a retained pending fallback",
	async (change) => {
		vi.useFakeTimers();
		transfer = { status: "pending", operationId: "retained-operation" };
		const controller = new AbortController();
		const original = fetcher.getMockImplementation()!;
		fetcher.mockImplementation(async (url, init) =>
			url === "/api/v1/account/wallet/send/reconcile" ? rpcUnavailable("60") : original(url, init),
		);
		const result = expect(
			createAccountWalletService(fetcher).asWallet(bound, user).getPendingTransaction!(
				controller.signal,
			),
		).rejects.toThrow(change === "abort" ? "Closed pending read" : "Your account changed");
		await vi.advanceTimersByTimeAsync(1_000);
		if (change === "abort") controller.abort(new Error("Closed pending read"));
		else session = { ...user, id: "another-account" };
		await vi.advanceTimersByTimeAsync(14_000);
		await result;
		expect(requestPaths().filter((path) => path === "wallet/send/reconcile")).toHaveLength(1);
		expect(vi.getTimerCount()).toBe(0);
	},
);
