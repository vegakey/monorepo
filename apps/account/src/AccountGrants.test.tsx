import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AccountGrants as CookieAccountGrants,
	HostedAccountGrants as AccountGrants,
} from "./AccountGrants";
import { programGrantsService } from "./program-grants-service";
import { clearProgramGrantsSnapshots } from "./program-grants-cache";
import { accountApprovalsService } from "./account-approvals-service";
import { accountGrantsService } from "./account-grants-service";
import { programSnapshot, programUser } from "./program-grants.test-fixtures";
import type {
	AccountGrant,
	AccountGrantsResult,
	AccountGrantsService,
} from "./account-grants-service";

afterEach(() => {
	cleanup();
	clearProgramGrantsSnapshots();
	vi.restoreAllMocks();
});
const now = Date.now();
const grant: AccountGrant = {
	id: "grant",
	requestId: "request",
	subject: "hosted-person",
	audience: "app",
	sessionId: "issuing-session",
	agent: {
		id: "agent:research",
		name: "Research agent",
		publicKey: { kty: "EC", crv: "P-256", x: "exact-key-x", y: "exact-key-y" },
	},
	policy: {
		scopes: ["account:read", "transactions:prepare"],
		resources: ["project:production"],
		dataFields: ["name", "address"],
	},
	issuedAt: now - 1000,
	expiresAt: now + 10000,
	status: "active",
	app: { id: "app", name: "Research app" },
};
const snapshot: AccountGrantsResult = {
	state: "available",
	session: { subject: "hosted-person", expiresAt: now + 60000 },
	checkedAt: now,
	grants: [
		grant,
		{
			...grant,
			id: "old",
			agent: { ...grant.agent, name: "Former agent" },
			status: "revoked",
			revokedAt: now - 100,
			policy: { scopes: ["account:read"], resources: ["account:old"], dataFields: ["old-field"] },
		},
	],
};
function service(result: AccountGrantsResult = snapshot) {
	return {
		load: vi.fn<AccountGrantsService["load"]>().mockResolvedValue(result),
		signIn: vi.fn<AccountGrantsService["signIn"]>().mockResolvedValue(result),
	};
}
describe("account grants", () => {
	it("discovers the hosted session on entry and shows active and historical exact permissions", async () => {
		const trusted = service();
		const user = userEvent.setup();
		render(<AccountGrants service={trusted} />);
		expect(trusted.load).toHaveBeenCalledOnce();
		expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
		expect(
			screen.queryByText("No active hosted grants for this identity."),
		).not.toBeInTheDocument();
		expect(await screen.findByText("Hosted identity: hosted-person")).toBeVisible();
		const active = screen.getByRole("region", { name: "Active grants" });
		expect(within(active).getByText("project:production")).toBeVisible();
		expect(within(active).getByText("transactions:prepare")).toBeVisible();
		const history = screen.getByRole("region", { name: "Grant history" });
		expect(within(history).getByText("old-field")).toBeVisible();
		expect(within(history).getByText("Revoked", { selector: "span" })).toBeVisible();
		await user.click(within(active).getByText("Exact grant details"));
		expect(within(active).getByText(/exact-key-x/)).toBeVisible();
	});
	it.each(["signed-out", "unavailable"] as const)(
		"shows %s without claiming empty history",
		async (state) => {
			render(<AccountGrants service={service({ state })} />);
			expect(
				await screen.findByText(
					state === "signed-out" ? /Sign in to hosted approvals to view/ : /history is unavailable/,
				),
			).toHaveTextContent(
				state === "signed-out" ? "Sign in to hosted approvals" : "history is unavailable",
			);
			expect(screen.queryByRole("region", { name: "Grant history" })).not.toBeInTheDocument();
		},
	);
	it("clears the previous identity while signing in and ignores completion after unmount", async () => {
		const trusted = service();
		let finish!: (result: AccountGrantsResult) => void;
		trusted.signIn.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const view = render(<AccountGrants service={trusted} />);
		await screen.findByText("Hosted identity: hosted-person");
		await userEvent.click(screen.getByRole("button", { name: "Sign in to hosted approvals" }));
		expect(screen.queryByText("Research agent")).not.toBeInTheDocument();
		const options = trusted.signIn.mock.calls[0]?.[0];
		view.unmount();
		expect(options?.signal?.aborted).toBe(true);
		await act(async () => finish(snapshot));
	});
	it("keeps service failures separate from an authoritative empty list", async () => {
		const trusted = service();
		trusted.load.mockRejectedValueOnce(new Error("Service connection failed."));
		render(<AccountGrants service={trusted} />);
		expect(await screen.findByRole("alert")).toHaveTextContent("Service connection failed.");
		expect(
			screen.queryByText("No historical hosted grants are retained for this identity."),
		).not.toBeInTheDocument();
	});
	it("aborts automatic discovery when its service changes and ignores the old identity", async () => {
		const previous = service();
		let finish!: (result: AccountGrantsResult) => void;
		previous.load.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const view = render(<AccountGrants service={previous} />);
		const options = previous.load.mock.calls[0]?.[0];
		view.rerender(<AccountGrants service={service({ state: "signed-out" })} />);
		expect(options?.signal?.aborted).toBe(true);
		await act(async () => finish(snapshot));
		expect(screen.queryByText("Hosted identity: hosted-person")).not.toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("Sign in to hosted approvals to view");
	});
});

it("shows only on-chain permissions without transaction or hosted reads", async () => {
	const read = vi.spyOn(programGrantsService, "load").mockResolvedValue(programSnapshot());
	const approvals = vi.spyOn(accountApprovalsService, "load").mockResolvedValue({
		accountId: programUser.id,
		checkedAt: now,
		approvals: [],
	});
	const hosted = vi.spyOn(accountGrantsService, "load");
	render(<CookieAccountGrants user={programUser} />);
	const permissions = await screen.findByRole("region", { name: "On-chain grants" });
	expect(screen.queryByRole("region", { name: "Transactions" })).not.toBeInTheDocument();
	expect(await within(permissions).findByText("No grants yet")).toBeVisible();
	expect(read.mock.calls[0]?.[0].expectedIdentity).toBe(programUser);
	expect(approvals).not.toHaveBeenCalled();
	expect(hosted).not.toHaveBeenCalled();
	expect(
		screen.queryByRole("region", { name: "Hosted approval identity" }),
	).not.toBeInTheDocument();
});
