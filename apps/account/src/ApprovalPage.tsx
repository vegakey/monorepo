import { useEffect, useReducer } from "react";
import * as stylex from "@stylexjs/stylex";
import {
	VegakeyButton,
	VegakeyInlineMessage,
	VegakeySkeletonRow,
} from "@vegakey/design-system/react";
import { decodeBase64Url, decodeUtf8, type VegakeyApprovalRequest } from "@vegakey/sdk/approvals";
import { VegakeyApprovalReview, type VegakeyApprovalReviewContent } from "@vegakey/widget/approval";
import {
	finishApprovalHost,
	performApprovalPasskey,
	type ApprovalHostCompletion,
} from "./approval-browser";
import { approvalPageStyles as s } from "./approval-page.stylex";

interface ApprovalFlowView {
	flowId: string;
	kind: string;
	app: { id: string; name: string; origin: string };
	request: { request: VegakeyApprovalRequest; status: string; description?: string } | null;
	session: { subject: string } | null;
}
type State = {
	view: ApprovalFlowView | null;
	busy: boolean;
	error: string | undefined;
	complete: boolean;
};
type Event =
	| { type: "loaded"; view: ApprovalFlowView }
	| { type: "busy" }
	| { type: "error"; message: string }
	| { type: "complete" };
function reducer(state: State, event: Event): State {
	if (event.type === "loaded")
		return { view: event.view, busy: false, error: undefined, complete: false };
	if (event.type === "busy") return { ...state, busy: true, error: undefined };
	if (event.type === "complete") return { ...state, busy: false, complete: true };
	return { ...state, busy: false, error: event.message };
}
const BASE = "/api/v1/approvals/host";
async function hostRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
	const response = await fetch(`${BASE}${path}`, {
		method: body === undefined ? "GET" : "POST",
		credentials: "same-origin",
		redirect: "error",
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
		...(signal ? { signal } : {}),
	});
	if (!response.ok)
		throw new Error(
			response.status === 503
				? "Passkey approvals are not configured."
				: "This request could not be confirmed. Return to the app to check its status.",
		);
	return response.json() as Promise<T>;
}
function content(
	request: VegakeyApprovalRequest,
	description?: string,
): VegakeyApprovalReviewContent {
	if (request.kind === "message")
		return {
			kind: "message",
			message: decodeUtf8(decodeBase64Url(request.message)),
			purpose: request.purpose,
		};
	if (request.kind === "grant")
		return {
			kind: "grant",
			agent: request.agent,
			policy: { ...request.policy, expiresAt: request.grantExpiresAt },
		};
	return {
		kind: "action",
		type: `${request.action.type}@${request.action.schemaVersion}`,
		resource: request.action.resource,
		parameters: request.action.parameters,
		description,
	};
}

/** Dedicated first-party passkey host. The URL selects a flow but supplies no display facts. */
export function ApprovalPage({
	passkey = performApprovalPasskey,
	onComplete = finishApprovalHost,
}: {
	passkey?: typeof performApprovalPasskey;
	onComplete?: (completion: ApprovalHostCompletion) => void;
} = {}) {
	const [state, dispatch] = useReducer(reducer, {
		view: null,
		busy: false,
		error: undefined,
		complete: false,
	});
	const flowId = new URLSearchParams(window.location.search).get("flowId") ?? "";
	const flowPath = `/flows/${encodeURIComponent(flowId)}`;
	// One flow lookup with abort cleanup. This host has no shared query cache.
	// react-doctor-disable-next-line react-doctor/no-fetch-in-effect
	useEffect(() => {
		if (!flowId) {
			dispatch({ type: "error", message: "Open an approval request from your application." });
			return;
		}
		const controller = new AbortController();
		void hostRequest<ApprovalFlowView>(
			`/flows/${encodeURIComponent(flowId)}`,
			undefined,
			controller.signal,
		)
			.then((view) => {
				if (!controller.signal.aborted) dispatch({ type: "loaded", view });
			})
			.catch(() => {
				if (!controller.signal.aborted)
					dispatch({
						type: "error",
						message: "This approval is unavailable. Return to the app to check its status.",
					});
			});
		return () => controller.abort();
	}, [flowId]);
	const reload = async () =>
		dispatch({ type: "loaded", view: await hostRequest<ApprovalFlowView>(flowPath) });
	const finish = (result: ApprovalHostCompletion) => {
		onComplete(result);
		dispatch({ type: "complete" });
	};
	const withCeremony = async (ceremonyId: string, action: () => Promise<void>) => {
		try {
			await action();
		} catch (error) {
			await hostRequest(`${flowPath}/cancel-attempt`, { ceremonyId }).catch(() => undefined);
			throw error;
		}
	};
	const run = async (action: () => Promise<void>) => {
		if (state.busy) return;
		dispatch({ type: "busy" });
		try {
			await action();
		} catch (error) {
			const canceled = error instanceof DOMException && error.name === "NotAllowedError";
			dispatch({
				type: "error",
				message: canceled
					? "The passkey request did not complete. You can try again."
					: "This request could not be completed. Return to the app to check its status.",
			});
		}
	};
	const authenticate = (register: boolean, finishFlow: boolean) =>
		run(async () => {
			const route = register ? "registration" : "sign-in";
			const challenge = await hostRequest<{ ceremonyId: string; options: unknown }>(
				`/${route}/options`,
				finishFlow ? { flowId } : {},
			);
			await withCeremony(challenge.ceremonyId, async () => {
				const response = await passkey(register ? "register" : "authenticate", challenge.options);
				const result = await hostRequest<ApprovalHostCompletion | { session: { subject: string } }>(
					`/${route}/verify`,
					{ ceremonyId: challenge.ceremonyId, response },
				);
				if ("code" in result) finish(result);
				else await reload();
			});
		});
	const approve = () =>
		run(async () => {
			const challenge = await hostRequest<{ attemptId: string; options: unknown }>(
				`${flowPath}/challenge`,
				{ decision: "approve" },
			);
			await withCeremony(challenge.attemptId, async () => {
				const response = await passkey("authenticate", challenge.options);
				finish(
					await hostRequest<ApprovalHostCompletion>(`${flowPath}/complete`, {
						attemptId: challenge.attemptId,
						response,
					}),
				);
			});
		});
	const deny = () =>
		run(async () =>
			finish(
				await hostRequest<ApprovalHostCompletion>(`${flowPath}/challenge`, { decision: "deny" }),
			),
		);
	const view = state.view;
	const request = view?.request?.request;
	return (
		<main data-vegakey-design-system {...stylex.props(s.page)}>
			{state.complete ? (
				<section {...stylex.props(s.panel)}>
					<h1 {...stylex.props(s.title)}>Request complete</h1>
					<p {...stylex.props(s.copy)}>Return to the app to continue.</p>
				</section>
			) : request && view?.session ? (
				<VegakeyApprovalReview
					appName={view.app.name}
					requestingOrigin={view.app.origin}
					subject={request.subject}
					expiresAt={request.expiresAt}
					context={request.context}
					content={content(request, view.request?.description)}
					signedRequest={request}
					busy={state.busy}
					error={state.error}
					onApprove={() => void approve()}
					onDeny={() => void deny()}
				/>
			) : (
				<section {...stylex.props(s.panel)} aria-busy={state.busy}>
					<h1 {...stylex.props(s.title)}>
						{view ? `Sign in to ${view.app.name}` : "Passkey approval"}
					</h1>
					{view ? (
						<>
							<p {...stylex.props(s.copy)}>{view.app.origin}</p>
							<p {...stylex.props(s.copy)}>
								Use your passkey to continue. Signing in does not approve an action or grant access.
							</p>
						</>
					) : !state.error ? (
						<VegakeySkeletonRow />
					) : null}
					{state.error ? (
						<VegakeyInlineMessage role="alert" tone="error">
							{state.error}
						</VegakeyInlineMessage>
					) : null}
					{view ? (
						<div {...stylex.props(s.actions)}>
							<VegakeyButton
								xstyle={s.button}
								disabled={state.busy}
								onClick={() =>
									void authenticate(
										view.kind === "createAccount",
										["signIn", "createAccount"].includes(view.kind),
									)
								}
							>
								{view.kind === "createAccount"
									? "Create account with passkey"
									: "Sign in with passkey"}
							</VegakeyButton>
						</div>
					) : null}
				</section>
			)}
		</main>
	);
}
