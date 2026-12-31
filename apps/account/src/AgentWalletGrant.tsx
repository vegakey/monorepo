import * as stylex from "@stylexjs/stylex";
import { XIcon } from "@vegakey/design-system/icons";
import { VegakeyButton } from "@vegakey/design-system/react";
import { Dialog } from "@vegakey/react/primitives";
import type { VegakeyEmailUser } from "@vegakey/widget";
import type { ReactNode } from "react";
import type { AgentGrantService, AgentGrantBinding } from "./agent-grant-service";
import type { ProgramGrantsService } from "./program-grants-service";
import { grantsStyles as s } from "./account-grants.stylex";
import { portalStyles as portal } from "./account-portal.stylex";
import { agentGrantStyles as a } from "./agent-grant.stylex";
import { AgentGrantReview, AgentGrantSummary } from "./AgentGrantReview";
import { AgentGrantForm } from "./AgentGrantForm";
import { AgentCliCard } from "./AgentCliCard";
import { AgentConnectStart } from "./AgentConnectStart";
import { useAgentWalletGrant } from "./use-agent-wallet-grant";

export type AgentWalletGrantProps = {
	user: VegakeyEmailUser;
	service?: AgentGrantService;
	grants?: ProgramGrantsService;
	heading: ReactNode | ((actions: ReactNode) => ReactNode);
	children?: ReactNode;
	onCreated: () => void;
	initialRequest?: string;
	defaultOpen?: boolean;
	connection?: {
		userCode: string;
		source: string;
		expiresAt: number;
		policyBase64?: string;
		status?: string;
		deny(signal: AbortSignal): Promise<void>;
	};
};

function download(binding: AgentGrantBinding) {
	const url = URL.createObjectURL(
		new Blob([JSON.stringify(binding, null, 2) + "\n"], { type: "application/json" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = "vegakey-agent-grant.json";
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function AgentWalletGrant(props: Parameters<typeof AgentWalletGrantView>[0]) {
	return (
		<AgentWalletGrantView key={JSON.stringify([props.user.id, props.user.email])} {...props} />
	);
}

function AgentWalletGrantView(props: AgentWalletGrantProps) {
	const { heading, children, initialRequest = "", defaultOpen = false, connection } = props;
	const {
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
	} = useAgentWalletGrant(props);
	const connect = (
		<Dialog.Trigger
			render={
				<VegakeyButton ref={trigger} variant="secondary" xstyle={[portal.button, portal.secondary]}>
					Connect agent
				</VegakeyButton>
			}
		/>
	);

	return (
		<Dialog.Root
			open={open}
			onOpenChange={(value) => {
				if (value) setOpen(true);
				else close();
			}}
		>
			<div {...stylex.props(s.page)}>
				{typeof heading === "function" ? (
					heading(connect)
				) : (
					<div {...stylex.props(s.row)}>
						{heading}
						{connect}
					</div>
				)}
				{children}
				<AgentCliCard
					agent={selectedAgent}
					onAgentChange={setSelectedAgent}
					defaultExpanded={defaultOpen || Boolean(initialRequest)}
				/>
				<Dialog.Portal>
					<div data-vegakey-design-system="" data-vegakey-theme="dark">
						<Dialog.Backdrop {...stylex.props(portal.signInBackdrop)} />
						<Dialog.Viewport {...stylex.props(portal.signInViewport, a.modalViewport)}>
							<Dialog.Popup
								initialFocus={title}
								aria-labelledby="agent-grant-title"
								aria-busy={pending}
								{...stylex.props(s.panel, a.modal, !login.agent && !binding && a.connectModal)}
							>
								{open && (
									<>
										<div {...stylex.props(a.modalHeader)}>
											<h2
												ref={title}
												tabIndex={-1}
												id="agent-grant-title"
												{...stylex.props(a.modalTitle)}
											>
												{denied
													? "Connection denied"
													: binding
														? "Grant approved"
														: review
															? "Review agent access"
															: "Connect an agent"}
											</h2>
											<VegakeyButton
												variant="text"
												aria-label="Close"
												xstyle={[portal.button, a.modalClose]}
												disabled={pending}
												onClick={close}
											>
												<XIcon size={16} />
											</VegakeyButton>
										</div>
										{connection && !binding && !denied && (
											<div {...stylex.props(a.form)}>
												<p {...stylex.props(s.copy)}>Requested by {connection.source}</p>
												<p {...stylex.props(s.copy)}>
													Connection code: <strong>{connection.userCode}</strong>
												</p>
												<p {...stylex.props(s.copy)}>
													Approve only if this code matches the connection you started.
												</p>
											</div>
										)}
										{denied ? (
											<p {...stylex.props(s.copy)}>
												This request was denied. Return to your client to start another connection.
											</p>
										) : binding ? (
											<>
												<p {...stylex.props(s.copy)}>
													{connection
														? "Return to your client to finish connecting. Its own key must activate access before it can act. You can revoke access from Grants."
														: "Download this grant and give it to your agent. Its own key must activate access before it can act. You can revoke access from Grants."}
												</p>
												<p {...stylex.props(s.copy)}>
													Wallet · {binding.wallet.network} · {binding.wallet.address}
												</p>
												<AgentGrantSummary policyBase64={binding.policyBase64} />
												<div {...stylex.props(s.actions)}>
													<VegakeyButton
														xstyle={[portal.button, portal.primary]}
														onClick={() => download(binding)}
													>
														Download agent grant
													</VegakeyButton>
												</div>
											</>
										) : review ? (
											<AgentGrantReview
												review={review}
												pending={pending}
												acknowledged={acknowledged}
												onAcknowledgedChange={setAcknowledged}
												onApprove={() => void run("approve")}
												onEdit={() => setReview(null)}
											/>
										) : connection &&
										  ["approved", "confirmed"].includes(connection.status ?? "") ? (
											<div {...stylex.props(a.form)}>
												<p {...stylex.props(s.copy)}>
													This request already has your approval. Check the retained result before
													starting another connection.
												</p>
												<VegakeyButton
													disabled={pending}
													xstyle={[portal.button, portal.primary]}
													onClick={() => void run("resume")}
												>
													Check connection
												</VegakeyButton>
											</div>
										) : login.agent && connection?.policyBase64 ? (
											<div {...stylex.props(a.form)}>
												<AgentGrantSummary policyBase64={connection.policyBase64} />
												<div {...stylex.props(a.connectionActions)}>
													<VegakeyButton
														variant="secondary"
														disabled={pending}
														xstyle={[portal.button, portal.secondary]}
														onClick={() => void deny()}
													>
														Deny
													</VegakeyButton>
													<VegakeyButton
														disabled={pending}
														xstyle={[portal.button, portal.primary]}
														onClick={() => void run("review")}
													>
														{pending ? "Checking wallet…" : "Connect"}
													</VegakeyButton>
												</div>
											</div>
										) : login.agent ? (
											<AgentGrantForm
												agent={login.agent}
												settings={settings}
												change={change}
												pending={pending}
												onReview={() => void run("review")}
												onDeny={() => (connection ? void deny() : close())}
											/>
										) : (
											<AgentConnectStart
												agent={selectedAgent}
												onAgentChange={setSelectedAgent}
												error={login.error}
											/>
										)}
										{connection &&
											(review || !login.agent) &&
											!binding &&
											!denied &&
											!["approved", "confirmed"].includes(connection.status ?? "") && (
												<VegakeyButton
													variant="secondary"
													disabled={pending}
													xstyle={[portal.button, portal.secondary]}
													onClick={() => void deny()}
												>
													Deny
												</VegakeyButton>
											)}
										{error && (
											<p ref={errorRef} tabIndex={-1} role="alert" {...stylex.props(portal.error)}>
												{error}
											</p>
										)}
										{review && error && !binding && (
											<VegakeyButton
												variant="secondary"
												disabled={pending}
												xstyle={[portal.button, portal.secondary]}
												onClick={() => void run("resume")}
											>
												Check connection
											</VegakeyButton>
										)}
									</>
								)}
							</Dialog.Popup>
						</Dialog.Viewport>
					</div>
				</Dialog.Portal>
			</div>
		</Dialog.Root>
	);
}
