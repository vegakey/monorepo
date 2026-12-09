export interface VegakeyEmailOtpMessage {
	readonly email: string;
	readonly otp: string;
	readonly type: "sign-in" | "email-verification" | "forget-password" | "change-email";
}

export type VegakeyEmailOtpSender = (message: VegakeyEmailOtpMessage) => Promise<void>;

export class DevelopmentEmailOutbox {
	readonly #messages = new Map<string, VegakeyEmailOtpMessage>();

	readonly send: VegakeyEmailOtpSender = async (message) => {
		this.#messages.set(message.email.toLowerCase(), message);
	};

	get(email: string): VegakeyEmailOtpMessage | undefined {
		return this.#messages.get(email.trim().toLowerCase());
	}
}

export function createVegakeyEmailOtpDelivery(config: {
	readonly debug: boolean;
	readonly isLoopback: boolean;
	readonly resendApiKey?: string | undefined;
	readonly resendFromEmail?: string | undefined;
}): {
	readonly outbox?: DevelopmentEmailOutbox | undefined;
	readonly send?: VegakeyEmailOtpSender | undefined;
} {
	const outbox = config.isLoopback || config.debug ? new DevelopmentEmailOutbox() : undefined;
	if (config.debug) return { outbox, send: outbox?.send };

	const resend = config.resendApiKey
		? createResendEmailOtpSender({
				apiKey: config.resendApiKey,
				from: config.resendFromEmail ?? "",
			})
		: undefined;
	const send =
		resend && outbox
			? async (message: VegakeyEmailOtpMessage) => {
					await outbox.send(message);
					await resend(message);
				}
			: (resend ?? outbox?.send);
	return { ...(outbox ? { outbox } : {}), ...(send ? { send } : {}) };
}

export function createResendEmailOtpSender(config: {
	readonly apiKey: string;
	readonly from: string;
}): VegakeyEmailOtpSender {
	const apiKey = config.apiKey.trim();
	const from = config.from.trim();
	if (!apiKey || !from) throw new TypeError("Resend API key and sender are required.");

	return async ({ email, otp }) => {
		const response = await fetch("https://api.resend.com/emails", {
			body: JSON.stringify({
				from,
				to: [email],
				subject: `${otp} is your Vegakey verification code`,
				text: `Your Vegakey verification code is ${otp}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
				html: `<p>Your Vegakey verification code is:</p><p style="font-size:32px;font-weight:700;letter-spacing:8px">${otp}</p><p>It expires in 10 minutes. If you did not request this code, you can ignore this email.</p>`,
			}),
			headers: {
				authorization: `Bearer ${apiKey}`,
				"content-type": "application/json",
			},
			method: "POST",
		});
		if (!response.ok) {
			throw new Error(`Resend rejected the verification email with status ${response.status}.`);
		}
	};
}
