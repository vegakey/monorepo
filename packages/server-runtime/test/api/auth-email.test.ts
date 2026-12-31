import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createVegakeyEmailOtpDelivery,
	createResendEmailOtpSender,
	DevelopmentEmailOutbox,
} from "../../src/api/auth";

describe("Vegakey email OTP delivery", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("stores local messages without logging the code", async () => {
		const outbox = new DevelopmentEmailOutbox();
		await outbox.send({ email: "USER@example.test", otp: "123456", type: "sign-in" });
		expect(outbox.get("user@example.test")?.otp).toBe("123456");
	});

	it("sends the verification code through Resend", async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "email_1" })));
		vi.stubGlobal("fetch", fetchMock);
		const send = createResendEmailOtpSender({
			apiKey: "re_test",
			from: "Vegakey <vegakey@example.test>",
		});
		await send({ email: "user@example.test", otp: "654321", type: "sign-in" });

		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.resend.com/emails",
			expect.objectContaining({ method: "POST" }),
		);
		const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
		expect(init.headers).toMatchObject({ authorization: "Bearer re_test" });
		expect(JSON.parse(String(init.body))).toMatchObject({
			from: "Vegakey <vegakey@example.test>",
			subject: "654321 is your Vegakey verification code",
			to: ["user@example.test"],
		});
	});

	it("does not include provider response bodies in failures", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(new Response("secret provider detail", { status: 429 })),
		);
		const send = createResendEmailOtpSender({ apiKey: "re_test", from: "vegakey@example.test" });
		await expect(
			send({ email: "user@example.test", otp: "123456", type: "sign-in" }),
		).rejects.toThrow("status 429");
	});

	it("does not call Resend when API debug mode is enabled", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const delivery = createVegakeyEmailOtpDelivery({
			debug: true,
			isLoopback: false,
			resendApiKey: "re_production_test",
			resendFromEmail: "Vegakey <vegakey@example.test>",
		});

		await delivery.send?.({
			email: "user@example.test",
			otp: "000000",
			type: "sign-in",
		});

		expect(fetchMock).not.toHaveBeenCalled();
		expect(delivery.outbox?.get("user@example.test")?.otp).toBe("000000");
	});
});
