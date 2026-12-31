import * as stylex from "@stylexjs/stylex";
import { VegakeyFormLabel, VegakeyOtpCodeInput, VegakeySelect } from "@vegakey/design-system/react";
import { useState } from "react";
import { AGENT_OPTIONS } from "./agent-catalog";
import { AgentCommand } from "./AgentCliCard";
import { agentLoginCommand } from "./agent-cli-commands";
import { portalStyles as portal } from "./account-portal.stylex";
import { agentGrantStyles as a } from "./agent-grant.stylex";
import { normalizeAgentDeviceCode } from "./agent-device-service";

const AGENT_CODE_CHARACTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function AgentConnectStart({
	agent,
	onAgentChange,
	error,
}: {
	agent: string;
	onAgentChange: (agent: string) => void;
	error: string;
}) {
	const [codeError, setCodeError] = useState("");
	return (
		<div {...stylex.props(a.form)}>
			<div {...stylex.props(a.connectField)}>
				<VegakeyFormLabel htmlFor="agent-to-connect">Agent</VegakeyFormLabel>
				<VegakeySelect
					id="agent-to-connect"
					aria-label="Agent to connect"
					value={agent}
					onValueChange={onAgentChange}
					options={AGENT_OPTIONS}
					shape="continuous"
					material="flat"
					maxVisibleOptions={6}
					xstyle={[a.agentPicker, a.connectPicker]}
				/>
			</div>
			<div {...stylex.props(a.connectField, a.connectCode)}>
				<VegakeyFormLabel htmlFor="agent-connection-code">Agent code</VegakeyFormLabel>
				<VegakeyOtpCodeInput
					firstInputId="agent-connection-code"
					label="Agent code"
					length={8}
					allowedCharacters={AGENT_CODE_CHARACTERS}
					separatorAfter={4}
					autoFocus={false}
					disabled={false}
					invalid={Boolean(codeError)}
					ariaDescribedBy={codeError ? "agent-code-error" : undefined}
					onChange={() => setCodeError("")}
					onComplete={(code) => {
						try {
							window.location.assign(`/agents#device=${normalizeAgentDeviceCode(code)}`);
						} catch (cause) {
							setCodeError(
								cause instanceof Error ? cause.message : "Enter a valid connection code.",
							);
						}
					}}
				/>
				{codeError && (
					<p id="agent-code-error" role="alert" {...stylex.props(portal.error)}>
						{codeError}
					</p>
				)}
			</div>
			<div {...stylex.props(a.connectField)}>
				<p {...stylex.props(a.connectLabel)}>Run the CLI command</p>
				<AgentCommand
					command={agentLoginCommand(agent)}
					label="Connect agent command"
					copyLabel="Copy connect agent command"
				/>
			</div>
			{error && (
				<p role="alert" {...stylex.props(portal.error)}>
					{error}
				</p>
			)}
		</div>
	);
}
