import * as stylex from "@stylexjs/stylex";
import { CheckIcon, ChevronDownIcon, CopyIcon } from "@vegakey/design-system/icons";
import { VegakeyButton, VegakeySelect, vegakeyToast } from "@vegakey/design-system/react";
import { useState } from "react";
import { AGENT_OPTIONS } from "./agent-catalog";
import { approvalsStyles as table } from "./account-approvals.stylex";
import { agentGrantStyles as agentStyles } from "./agent-grant.stylex";
import { agentCliStyles as s } from "./agent-cli.stylex";
import {
	DEFAULT_ACCOUNT_ORIGIN,
	DEFAULT_INSTALL_ORIGIN,
	agentLoginCommand,
	localAccountOrigin,
} from "./agent-cli-commands";

export function AgentCommand({
	command,
	label,
	copyLabel,
}: {
	command: string;
	label: string;
	copyLabel: string;
}) {
	const [copiedSource, setCopiedSource] = useState<string | null>(null);
	async function copy() {
		try {
			await navigator.clipboard.writeText(command);
			setCopiedSource(command);
			vegakeyToast.success("Command copied.", { id: "agent-command-copy" });
		} catch {
			setCopiedSource(null);
			vegakeyToast.error("Could not copy the command. Select it to copy manually.", {
				id: "agent-command-copy",
			});
		}
	}
	return (
		<div {...stylex.props(s.commandField)}>
			<pre aria-label={label} {...stylex.props(s.command)}>
				<code {...stylex.props(s.commandText)}>{command}</code>
			</pre>
			<VegakeyButton
				variant="text"
				aria-label={copyLabel}
				title={copyLabel}
				xstyle={s.copy}
				onClick={() => void copy()}
			>
				{copiedSource === command ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
			</VegakeyButton>
		</div>
	);
}

// Adapted from Halfspan dashboard's AgentConnectionSetup CLI card.
export function AgentCliCard({
	agent,
	onAgentChange,
	defaultExpanded = false,
}: {
	agent: string;
	onAgentChange: (agent: string) => void;
	defaultExpanded?: boolean;
}) {
	const [expanded, setExpanded] = useState(defaultExpanded);
	const accountOrigin =
		typeof window === "undefined" ? DEFAULT_ACCOUNT_ORIGIN : window.location.origin;
	const installOrigin = localAccountOrigin(accountOrigin) ?? DEFAULT_INSTALL_ORIGIN;
	const label = AGENT_OPTIONS.find((option) => option.value === agent)?.label ?? "your agent";
	return (
		<section aria-labelledby="agent-cli-title" {...stylex.props(table.surface)}>
			<details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
				<summary {...stylex.props(s.header, s.summary, expanded && s.expandedHeader)}>
					<div {...stylex.props(s.heading)}>
						<h2 id="agent-cli-title" {...stylex.props(s.title)}>
							Agent setup
						</h2>
					</div>
					<ChevronDownIcon size={16} {...stylex.props(s.chevron, expanded && s.expandedChevron)} />
				</summary>
				<div {...stylex.props(s.body)}>
					<div {...stylex.props(s.controls)}>
						<label htmlFor="agent-provider" {...stylex.props(s.description)}>
							Agent
						</label>
						<VegakeySelect
							id="agent-provider"
							aria-label="Agent"
							value={agent}
							onValueChange={onAgentChange}
							options={AGENT_OPTIONS}
							shape="continuous"
							material="flat"
							maxVisibleOptions={6}
							xstyle={agentStyles.agentPicker}
						/>
					</div>
					<ol aria-label="Agent setup steps" {...stylex.props(s.steps)}>
						<li {...stylex.props(s.step)}>
							<span aria-hidden="true" {...stylex.props(s.number)}>
								1
							</span>
							<div {...stylex.props(s.stepBody)}>
								<h3 {...stylex.props(s.stepTitle)}>Install Vega</h3>
								<p {...stylex.props(s.description)}>
									Download the native binary on your agent’s device.
								</p>
								<AgentCommand
									command={`curl -fsSL ${installOrigin}/install.sh | sh`}
									label="CLI install command"
									copyLabel="Copy CLI install command"
								/>
							</div>
						</li>
						<li {...stylex.props(s.step)}>
							<span aria-hidden="true" {...stylex.props(s.number)}>
								2
							</span>
							<div {...stylex.props(s.stepBody)}>
								<h3 {...stylex.props(s.stepTitle)}>Connect {label}</h3>
								<p {...stylex.props(s.description)}>Run this command to open your browser.</p>
								<AgentCommand
									command={agentLoginCommand(agent, accountOrigin)}
									label="Agent login command"
									copyLabel="Copy agent login command"
								/>
							</div>
						</li>
						<li {...stylex.props(s.step)}>
							<span aria-hidden="true" {...stylex.props(s.number)}>
								3
							</span>
							<div {...stylex.props(s.stepBody)}>
								<h3 {...stylex.props(s.stepTitle)}>Approve wallet access</h3>
								<p {...stylex.props(s.description)}>
									In your browser, choose permissions and limits. Review the grant, then approve
									with your passkey.
								</p>
							</div>
						</li>
					</ol>
				</div>
			</details>
		</section>
	);
}
