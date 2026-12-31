import * as stylex from "@stylexjs/stylex";
import { VEGAKEY_ICON_RULES, VEGAKEY_RADII } from "@vegakey/design-system";
import { CheckIcon, CopyIcon, HelpCircleIcon } from "@vegakey/design-system/icons";
import {
	VEGAKEY_AGENT_OPTIONS,
	VegakeyFormLabel,
	VegakeyOtpCodeInput,
	VegakeyPopover,
	VegakeySelect,
	useVegakeyTheme,
} from "@vegakey/design-system/react";
import { useId, useState } from "react";
import {
	AGENT_CODE_CHARACTERS,
	agentConnectionOrigin,
	agentConnectionUrl,
	type VegakeyAgentConnectionOptions,
} from "./agent-connection";
import { AccountButton } from "./accounts-button";
import { agentConnectStyles as s } from "./accounts-agent-connect.stylex";
import { accountDarkTheme, accountStyles } from "./accounts.stylex";
import { useAccountRounding } from "./accounts-rounding";
import { requestSummaryStyles as r } from "./accounts-request-summary.stylex";

function AgentCommand({ command, label }: { command: string; label: string }) {
	const [copied, setCopied] = useState<string | null>(null);
	const [error, setError] = useState("");
	async function copy() {
		try {
			await navigator.clipboard.writeText(command);
			setCopied(command);
			setError("");
		} catch {
			setCopied(null);
			setError("Select the command to copy it manually.");
		}
	}
	return (
		<div {...stylex.props(s.field)}>
			<div {...stylex.props(s.commandField)}>
				<pre aria-label={label} {...stylex.props(s.command)}>
					<code>{command}</code>
				</pre>
				<AccountButton
					variant="text"
					aria-label={`Copy ${label.toLowerCase()}`}
					xstyle={[accountStyles.action, s.copy]}
					onClick={() => void copy()}
				>
					{copied === command ? (
						<CheckIcon size={VEGAKEY_ICON_RULES.sizes.compact} {...stylex.props(s.copyIcon)} />
					) : (
						<CopyIcon size={VEGAKEY_ICON_RULES.sizes.compact} {...stylex.props(s.copyIcon)} />
					)}
				</AccountButton>
			</div>
			{copied === command && (
				<span role="status" {...stylex.props(s.status)}>
					Command copied.
				</span>
			)}
			{error && (
				<span role="alert" {...stylex.props(s.hint)}>
					{error}
				</span>
			)}
		</div>
	);
}

/** The CLI owns the key. The account portal owns permission review and native approval. */
export function AccountAgentConnect({ accountUrl }: VegakeyAgentConnectionOptions) {
	const id = useId();
	const rounding = useAccountRounding();
	const appearance = useVegakeyTheme();
	const [agent, setAgent] = useState("claude");
	const [reviewUrl, setReviewUrl] = useState("");
	let origin: string;
	try {
		origin = agentConnectionOrigin(accountUrl);
	} catch {
		return (
			<p role="alert" {...stylex.props(s.hint)}>
				Agent connections are unavailable. Check the account portal configuration.
			</p>
		);
	}
	const command = `vega agent login --agent ${agent}${origin === "https://account.vegakey.org" ? "" : ` --account-url ${origin}`}`;
	return (
		<div {...stylex.props(s.root)}>
			<section aria-labelledby={`${id}-terminal`} {...stylex.props(s.step)}>
				<div {...stylex.props(s.stepHeader)}>
					<span aria-hidden="true" {...stylex.props(s.stepNumber)}>
						1
					</span>
					<div {...stylex.props(r.header)}>
						<h2 id={`${id}-terminal`} {...stylex.props(s.stepTitle)}>
							Run in your terminal
						</h2>
						<VegakeyPopover
							label="About the CLI"
							openOnHover
							hoverDelay={100}
							xstyle={[r.tooltip, appearance === "dark" && accountDarkTheme]}
							trigger={
								<AccountButton variant="text" aria-label="About the CLI" xstyle={r.info}>
									<HelpCircleIcon size={16} {...stylex.props(r.infoIcon)} />
								</AccountButton>
							}
						>
							<p {...stylex.props(r.tooltipCopy)}>
								Go to the{" "}
								<a
									href="https://docs.vegakey.org/cli-overview#install"
									target="_blank"
									rel="noopener noreferrer"
									{...stylex.props(s.helpLink)}
								>
									docs
								</a>{" "}
								to learn more about downloading the CLI.
							</p>
						</VegakeyPopover>
					</div>
				</div>
				<div {...stylex.props(s.setup)}>
					<div {...stylex.props(s.agentRow)}>
						<VegakeyFormLabel htmlFor={`${id}-agent`} xstyle={s.agentLabel}>
							Agent
						</VegakeyFormLabel>
						<VegakeySelect
							id={`${id}-agent`}
							aria-label="Agent to connect"
							value={agent}
							onValueChange={setAgent}
							options={VEGAKEY_AGENT_OPTIONS}
							maxVisibleOptions={6}
							shape={rounding.shape}
							material="flat"
							xstyle={s.picker}
							popupXstyle={s.pickerPopup}
						/>
					</div>
					<AgentCommand command={command} label="Agent login command" />
				</div>
			</section>
			<section aria-labelledby={`${id}-code-heading`} {...stylex.props(s.step)}>
				<div {...stylex.props(s.stepHeader)}>
					<span aria-hidden="true" {...stylex.props(s.stepNumber)}>
						2
					</span>
					<h2 id={`${id}-code-heading`} {...stylex.props(s.stepTitle)}>
						<VegakeyFormLabel htmlFor={`${id}-code`} xstyle={s.codeLabel}>
							Agent code
						</VegakeyFormLabel>
					</h2>
				</div>
				<div {...stylex.props(s.field, s.codeField)}>
					<VegakeyOtpCodeInput
						firstInputId={`${id}-code`}
						label="Agent code"
						length={8}
						allowedCharacters={AGENT_CODE_CHARACTERS}
						separatorAfter={4}
						autoFocus={false}
						disabled={false}
						controlContinuousRadius={Math.min(rounding.radius, Number.parseFloat(VEGAKEY_RADII.sm))}
						ariaDescribedBy={`${id}-hint`}
						onChange={() => setReviewUrl("")}
						onComplete={(code) => {
							const url = agentConnectionUrl(origin, code);
							setReviewUrl(url);
							window.open(url, "_blank", "noopener,noreferrer");
						}}
					/>
					<p id={`${id}-hint`} {...stylex.props(s.hint)}>
						Enter or paste the code. Review opens in a new tab.
					</p>
					{reviewUrl && (
						<a href={reviewUrl} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
							Open connection review
						</a>
					)}
				</div>
			</section>
		</div>
	);
}
