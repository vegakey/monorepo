import { useEffect, useMemo, useState, type ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { VegakeyButton, VegakeySkeletonRow } from "@vegakey/design-system/react";
import type { VegakeyEmailUser } from "@vegakey/widget";
import { AgentWalletGrant } from "./AgentWalletGrant";
import { agentDeviceService, type AgentDeviceRequest } from "./agent-device-service";
import { createAgentGrantService } from "./agent-grant-service";
import { grantsStyles as s } from "./account-grants.stylex";
import { portalStyles as portal } from "./account-portal.stylex";

type State = { request: AgentDeviceRequest | null; error: string };

export function AgentDeviceConnection({
	user,
	userCode,
	heading,
	onCreated,
}: {
	user: VegakeyEmailUser;
	userCode: string;
	heading: (actions: ReactNode) => ReactNode;
	onCreated: () => void;
}) {
	const [state, setState] = useState<State>({ request: null, error: "" });
	const [attempt, setAttempt] = useState(0);
	const grantService = useMemo(
		() => createAgentGrantService(undefined, undefined, { userCode }),
		[userCode],
	);
	useEffect(() => {
		const controller = new AbortController();
		setState({ request: null, error: "" });
		void agentDeviceService
			.load(userCode, { expectedIdentity: user, signal: controller.signal })
			.then(
				(request) => {
					if (!controller.signal.aborted) setState({ request, error: "" });
				},
				(cause: unknown) => {
					if (!controller.signal.aborted)
						setState({
							request: null,
							error:
								cause instanceof Error ? cause.message : "This connection could not be loaded.",
						});
				},
			);
		return () => controller.abort();
	}, [user, userCode, attempt]);
	if (state.request) {
		const request = state.request;
		if (!["awaiting", "approved", "confirmed"].includes(request.status))
			return (
				<div {...stylex.props(s.page)}>
					{heading(null)}
					<section {...stylex.props(s.panel)}>
						<p role="status" {...stylex.props(s.copy)}>
							This connection has ended. Return to your client to check its status or start another
							connection.
						</p>
					</section>
				</div>
			);
		return (
			<AgentWalletGrant
				key={JSON.stringify([user.id, request.userCode])}
				user={user}
				heading={heading}
				service={grantService}
				initialRequest={JSON.stringify(request.request)}
				defaultOpen
				onCreated={onCreated}
				connection={{
					userCode: request.userCode,
					source: request.sourceOrigin ?? "a Vega CLI client",
					expiresAt: request.expiresAt,
					status: request.status,
					...(request.policyBase64 ? { policyBase64: request.policyBase64 } : {}),
					deny: (signal) =>
						agentDeviceService.deny(request.userCode, { expectedIdentity: user, signal }),
				}}
			/>
		);
	}
	return (
		<div {...stylex.props(s.page)}>
			{heading(null)}
			<section {...stylex.props(s.panel)} aria-busy={!state.error}>
				{state.error ? (
					<>
						<p role="alert" {...stylex.props(portal.error)}>
							{state.error}
						</p>
						<VegakeyButton
							variant="secondary"
							xstyle={[portal.button, portal.secondary]}
							onClick={() => setAttempt((value) => value + 1)}
						>
							Try again
						</VegakeyButton>
					</>
				) : (
					<VegakeySkeletonRow aria-label="Loading connection" />
				)}
			</section>
		</div>
	);
}
