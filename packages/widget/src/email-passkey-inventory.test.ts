type TestFetch = (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

import { describe, expect, it, vi } from "vitest";
import { hasEmailAccountPasskey } from "./email-passkey-inventory";

const sessionExpiresAt = 4_000_000_000_000;
const user = { id: "account-person", email: "person@example.test", name: "Person" };
const json = (value: unknown, status = 200) => Response.json(value, { status });
const input = () => ({ signal: new AbortController().signal, expectedIdentity: user });

describe("cookie-account passkey inventory", () => {
	it.each([{ keys: [] }, { keys: [{ id: "saved-key" }] }])(
		"checks enrollment from the server list $keys",
		async ({ keys }) => {
			const fetcher = vi.fn(async (url: string) =>
				json(url.endsWith("/passkeys") ? keys : { expiresAt: sessionExpiresAt, user }),
			);
			const options = input();
			await expect(hasEmailAccountPasskey(options, fetcher)).resolves.toBe(keys.length > 0);
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				"/api/v1/account/session",
				"/api/v1/account/passkeys",
				"/api/v1/account/session",
			]);
			for (const call of fetcher.mock.calls)
				expect(call).toEqual([
					expect.any(String),
					{
						credentials: "include",
						referrerPolicy: "same-origin",
						cache: "no-store",
						method: "GET",
						headers: { accept: "application/json" },
						signal: options.signal,
					},
				]);
		},
	);

	it.each([null, { ...user, id: "other-account" }])(
		"rejects a missing or changed cookie account before listing: %j",
		async (sessionUser) => {
			const fetcher = vi.fn(async () => json({ expiresAt: sessionExpiresAt, user: sessionUser }));
			await expect(hasEmailAccountPasskey(input(), fetcher)).rejects.toThrow("account changed");
			expect(fetcher).toHaveBeenCalledOnce();
		},
	);

	it.each([{}, { email: user.email, name: user.name }])(
		"rejects malformed cookie identity before listing: %j",
		async (sessionUser) => {
			const fetcher = vi.fn(async () => json({ expiresAt: sessionExpiresAt, user: sessionUser }));
			await expect(hasEmailAccountPasskey(input(), fetcher)).rejects.toThrow(
				"expiry could not be confirmed",
			);
			expect(fetcher).toHaveBeenCalledOnce();
		},
	);

	it.each([null, { ...user, id: "other-account" }])(
		"rejects an account switch during the list request: %j",
		async (sessionUser) => {
			const fetcher = vi
				.fn<TestFetch>()
				.mockResolvedValueOnce(json({ expiresAt: sessionExpiresAt, user }))
				.mockResolvedValueOnce(json([{ id: "saved-key" }]))
				.mockResolvedValueOnce(json({ expiresAt: sessionExpiresAt, user: sessionUser }));
			await expect(hasEmailAccountPasskey(input(), fetcher)).rejects.toThrow("account changed");
		},
	);

	it.each(
		[null, {}, { passkeys: [] }, [{}], [{ id: " " }], [{ id: "key" }, { id: "key" }]].map(
			(keys) => ({ keys }),
		),
	)("does not infer an empty inventory from malformed data: $keys", async ({ keys }) => {
		const fetcher = vi.fn(async (url: string) =>
			json(url.endsWith("/passkeys") ? keys : { expiresAt: sessionExpiresAt, user }),
		);
		await expect(hasEmailAccountPasskey(input(), fetcher)).rejects.toThrow("could not be checked");
	});

	it.each([401, 403, 503])("rejects a failed inventory response: %s", async (status) => {
		const fetcher = vi
			.fn<TestFetch>()
			.mockResolvedValueOnce(json({ expiresAt: sessionExpiresAt, user }))
			.mockResolvedValueOnce(json({}, status));
		await expect(hasEmailAccountPasskey(input(), fetcher)).rejects.toThrow("could not be checked");
	});

	it("rejects a connection failure without claiming an empty list", async () => {
		const fetcher = vi
			.fn<TestFetch>()
			.mockResolvedValueOnce(json({ expiresAt: sessionExpiresAt, user }))
			.mockRejectedValueOnce(new TypeError("offline"));
		await expect(hasEmailAccountPasskey(input(), fetcher)).rejects.toThrow("could not be checked");
	});

	it("requires a stable expected account ID before requesting inventory", async () => {
		const fetcher = vi.fn<TestFetch>();
		await expect(
			hasEmailAccountPasskey(
				{ ...input(), expectedIdentity: { email: user.email, name: user.name } },
				fetcher,
			),
		).rejects.toThrow("account changed");
		expect(fetcher).not.toHaveBeenCalled();
	});

	it("stops after an aborted list request even when fetch ignores cancellation", async () => {
		const controller = new AbortController();
		const fetcher = vi.fn(async (url: string) => {
			if (url.endsWith("/passkeys")) controller.abort();
			return json(url.endsWith("/passkeys") ? [] : { expiresAt: sessionExpiresAt, user });
		});
		await expect(
			hasEmailAccountPasskey({ signal: controller.signal, expectedIdentity: user }, fetcher),
		).rejects.toThrow();
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
});
