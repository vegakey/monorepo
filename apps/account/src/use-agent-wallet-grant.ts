import { useEffect, useRef, useState } from "react";
import { vegakeyToast } from "@vegakey/design-system/react";
import { decodePasskeyWalletPermissionPolicy } from "@vegakey/sdk/passkey-wallet";
import { initialAgentForRequest } from "./agent-catalog";
import {
	agentGrantService,
	grantBytes,
	parseAgentKeyRequest,
	type AgentKeyRequest,
	type AgentGrantBinding,
} from "./agent-grant-service";
import {
	createAgentGrantPolicy,
	agentPolicyBase64,
	type AgentGrantSettings,
} from "./agent-grant-policy";
import { programGrantsService } from "./program-grants-service";
import type { AgentGrantReviewState } from "./AgentGrantReview";
import type { AgentWalletGrantProps } from "./AgentWalletGrant";

function readLoginRequest(request: string): { agent: AgentKeyRequest | null; error: string } {
	if (!request) return { agent: null, error: "" };
	try {
		return { agent: parseAgentKeyRequest(request), error: "" };
	} catch {
		return {
			agent: null,
			error: "This connection link is invalid. Run the login command again on your agent’s device.",
		};
	}
}

export function useAgentWalletGrant({
	user,
	service = agentGrantService,
	grants = programGrantsService,
	onCreated,
	initialRequest = "",
	defaultOpen = false,
	connection,
}: AgentWalletGrantProps) {
	const [open, setOpen] = useState(defaultOpen || Boolean(initialRequest));
	const [login] = useState(() => readLoginRequest(initialRequest));
	const [selectedAgent, setSelectedAgent] = useState(() => initialAgentForRequest(initialRequest));
	const [settings, setSettings] = useState<AgentGrantSettings>({
		mode: "transfers",
		amount: "0.1",
		recipient: "",
		program: "",
		prefix: "",
		duration: "3600",
		transactions: "10",
	});
	const [review, setReview] = useState<AgentGrantReviewState | null>(null);
	const [binding, setBinding] = useState<AgentGrantBinding | null>(null);
	const [acknowledged, setAcknowledged] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const [denied, setDenied] = useState(false);
	const active = useRef<AbortController | null>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const title = useRef<HTMLHeadingElement>(null);
	const errorRef = useRef<HTMLParagraphElement>(null);
	useEffect(() => () => active.current?.abort(), []);
	useEffect(() => {
		if (open) title.current?.focus();
	}, [open, review, binding]);
	function change(key: keyof AgentGrantSettings, value: string) {
		setSettings((current) => ({ ...current, [key]: value }));
	}
	function close() {
		if (pending) return;
		setOpen(false);
		setReview(null);
		setBinding(null);
		setError("");
		trigger.current?.focus();
	}
	async function run(action: "review" | "approve" | "resume") {
		if (active.current) return;
		const controller = new AbortController();
		active.current = controller;
		setPending(true);
		setError("");
		try {
			if (connection && action !== "resume" && connection.expiresAt <= Date.now())
				throw new Error(
					"This connection request expired. Start a new connection from your client.",
				);
			const context = { expectedIdentity: user, signal: controller.signal };
			if (action === "review") {
				const agent = login.agent;
				if (!agent)
					throw new Error("Connect your agent using the CLI before choosing permissions.");
				const snapshot = await grants.load(context);
				if (snapshot.state !== "available")
					throw new Error("Finish wallet setup on the Account page before connecting an agent.");
				if (!snapshot.capabilities?.policyEnrollment)
					throw new Error(
						"This wallet deployment does not support new agent grants. Existing grants remain available on the Grants page.",
					);
				const policy = connection?.policyBase64
					? decodePasskeyWalletPermissionPolicy(grantBytes(connection.policyBase64))
					: createAgentGrantPolicy(settings, BigInt(snapshot.chainTime));
				if (
					policy.mode === "full-execution" ||
					policy.maxTransactions === 0n ||
					policy.validUntil <= BigInt(snapshot.chainTime) ||
					policy.validUntil > BigInt(snapshot.chainTime) + 30n * 86_400n
				)
					throw new Error(
						"This request needs V3 scoped permissions with a finite transaction limit and an expiry within 30 days.",
					);
				if (controller.signal.aborted) return;
				setReview({
					agent,
					policyBase64: connection?.policyBase64 ?? agentPolicyBase64(policy),
					network: snapshot.wallet.network,
					vault: snapshot.wallet.vaultAddress,
				});
				setAcknowledged(false);
			} else {
				const result =
					action === "resume"
						? await service.resume(context)
						: review
							? await service.create({
									...context,
									agent: review.agent,
									policyBase64: review.policyBase64,
								})
							: null;
				if (!result || controller.signal.aborted) return;
				if (
					action === "approve" &&
					review &&
					(result.wallet.address !== review.vault || result.wallet.network !== review.network)
				)
					throw new Error("Your wallet changed. Check connection before continuing.");
				setBinding(result);
				onCreated();
				vegakeyToast.success(
					connection
						? "Grant approved. Return to your client."
						: "Grant approved. Download it for your agent.",
					{
						id: "agent-grant-create",
					},
				);
			}
		} catch (cause) {
			if (!controller.signal.aborted) {
				setError(
					cause instanceof Error
						? cause.message
						: "The agent grant could not be confirmed. Try again.",
				);
				requestAnimationFrame(() => errorRef.current?.focus());
			}
		} finally {
			setPending(false);
			if (active.current === controller) active.current = null;
		}
	}
	async function deny() {
		if (!connection || active.current) return;
		const controller = new AbortController();
		active.current = controller;
		setPending(true);
		setError("");
		try {
			await connection.deny(controller.signal);
			if (!controller.signal.aborted) {
				setDenied(true);
				setReview(null);
			}
		} catch (cause) {
			if (!controller.signal.aborted)
				setError(
					cause instanceof Error ? cause.message : "The connection could not be denied. Try again.",
				);
		} finally {
			if (active.current === controller) active.current = null;
			setPending(false);
		}
	}
	return {
		open,
		setOpen,
		login,
		selectedAgent,
		setSelectedAgent,
		settings,
		change,
		review,
		setReview,
		binding,
		acknowledged,
		setAcknowledged,
		pending,
		error,
		denied,
		trigger,
		title,
		errorRef,
		close,
		run,
		deny,
	};
}
