import { IconClaudeai as CentralClaudeIcon } from "@central-icons-react/round-outlined-radius-3-stroke-2/IconClaudeai";
import { IconOpenaiCodex as CentralCodexIcon } from "@central-icons-react/round-outlined-radius-3-stroke-2/IconOpenaiCodex";
import { IconCopilot as CentralCopilotIcon } from "@central-icons-react/round-outlined-radius-3-stroke-2/IconCopilot";
import { IconCursor as CentralCursorIcon } from "@central-icons-react/round-outlined-radius-3-stroke-2/IconCursor";
import { IconOpencode as CentralOpenCodeIcon } from "@central-icons-react/round-outlined-radius-3-stroke-2/IconOpencode";
import { IconAgenticCoding as CentralPiIcon } from "@central-icons-react/round-outlined-radius-3-stroke-2/IconAgenticCoding";
import { IconOpenai as CentralChatGPTIcon } from "@central-icons-react/round-outlined-radius-3-stroke-2/IconOpenai";
import type { CentralIconBaseProps } from "@central-icons-react/round-outlined-radius-3-stroke-2/CentralIconBase";
// Static geometry adapted from Halfspan's DashboardAgentIcon in
// packages/design-system/src/motion-icons/dashboard-motion-icons.tsx (AgentDrawing).
import { memo, type NamedExoticComponent, type ReactNode } from "react";
import type { CentralIconComponent, CentralIconProps } from "./icons";

function createAgentIcon(name: string, drawing: ReactNode, viewBox: string): CentralIconComponent {
	return memo(function AgentIcon({
		"aria-hidden": ariaHidden,
		"aria-label": ariaLabel,
		"aria-labelledby": ariaLabelledBy,
		className,
		focusable = "false",
		mode: _mode,
		role,
		size = 24,
		title,
		...props
	}: CentralIconProps) {
		const named = Boolean(title || ariaLabel || ariaLabelledBy);
		const hidden =
			ariaHidden === true ||
			ariaHidden === "true" ||
			(ariaHidden !== false && ariaHidden !== "false" && !named);
		return (
			<svg
				{...props}
				width={size}
				height={size}
				viewBox={viewBox}
				fill="currentColor"
				className={["vegakey-icon", `vegakey-icon-${name}`, className].filter(Boolean).join(" ")}
				data-vegakey-icon={name}
				aria-hidden={hidden}
				aria-label={ariaLabel ?? title}
				aria-labelledby={ariaLabelledBy}
				focusable={focusable}
				role={hidden ? undefined : (role ?? "img")}
			>
				{title ? <title>{title}</title> : null}
				{drawing}
			</svg>
		);
	});
}

export const AgentBotIcon = createAgentIcon(
	"agent-bot",
	<>
		<path
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			d="M4 13.25C4 11.19 4 10.15 4.42 9.31C4.77 8.6 5.41 7.95 6.11 7.57C6.93 7.13 7.9 7.1 9.82 7.04C11.29 6.99 12.71 6.99 14.18 7.04C16.1 7.1 17.07 7.13 17.89 7.57C18.59 7.95 19.23 8.6 19.58 9.31C20 10.15 20 11.19 20 13.25V13.75C20 15.81 20 16.84 19.58 17.69C19.23 18.4 18.59 19.05 17.89 19.43C17.07 19.87 16.1 19.9 14.18 19.96C12.71 20.01 11.29 20.01 9.82 19.96C7.9 19.9 6.93 19.87 6.11 19.43C5.41 19.05 4.77 18.4 4.42 17.69C4 16.84 4 15.81 4 13.75V13.25Z"
		/>
		<path
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			d="M9.75 13V11.5C9.75 11.36 9.64 11.25 9.5 11.25C9.36 11.25 9.25 11.36 9.25 11.5V13C9.25 13.14 9.36 13.25 9.5 13.25C9.64 13.25 9.75 13.14 9.75 13Z"
		/>
		<path
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			d="M14.75 13V11.5C14.75 11.36 14.64 11.25 14.5 11.25C14.36 11.25 14.25 11.36 14.25 11.5V13C14.25 13.14 14.36 13.25 14.5 13.25C14.64 13.25 14.75 13.14 14.75 13Z"
		/>
		<path
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinejoin="round"
			d="M4 11C3.45 11 3 11.45 3 12V13C3 13.55 3.45 14 4 14"
		/>
		<path
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinejoin="round"
			d="M20 11C20.55 11 21 11.45 21 12V13C21 13.55 20.55 14 20 14"
		/>
		<path fill="none" stroke="currentColor" strokeWidth="1.6" d="M12 7V3" />
		<circle cx="12" cy="3.75" r="1.75" fill="currentColor" />
	</>,
	"0 0 24 24",
);

export const VercelIcon = createAgentIcon("vercel", <path d="M12 3L24 24H0Z" />, "0 0 24 24");

function createProviderIcon(
	name: string,
	centralName: string,
	SourceIcon: NamedExoticComponent<CentralIconBaseProps>,
): CentralIconComponent {
	return memo(function ProviderIcon({
		"aria-hidden": ariaHidden,
		"aria-label": ariaLabel,
		"aria-labelledby": ariaLabelledBy,
		className,
		focusable = "false",
		mode = "raw",
		size = 24,
		title,
		...props
	}: CentralIconProps) {
		const named = Boolean(title || ariaLabel || ariaLabelledBy);
		const hidden =
			ariaHidden === false || ariaHidden === "false"
				? false
				: ariaHidden === true || ariaHidden === "true" || !named;
		return (
			<SourceIcon
				{...props}
				aria-label={ariaLabel ?? title}
				aria-labelledby={ariaLabelledBy}
				ariaHidden={hidden}
				className={["central-icon", `central-icon-${name}`, "vegakey-icon", className]
					.filter(Boolean)
					.join(" ")}
				data-central-icon={centralName}
				data-vegakey-icon={name}
				focusable={focusable}
				mode={mode}
				size={typeof size === "number" ? `${size}` : size}
			/>
		);
	});
}

const ClaudeGlyph = createProviderIcon("claude", "IconClaudeai", CentralClaudeIcon);
export const ClaudeIcon = memo(function ClaudeIcon(props: CentralIconProps) {
	return <ClaudeGlyph {...props} />;
});
const CodexGlyph = createProviderIcon("codex", "IconOpenaiCodex", CentralCodexIcon);
export const CodexIcon = memo(function CodexIcon(props: CentralIconProps) {
	return <CodexGlyph {...props} />;
});
const CopilotGlyph = createProviderIcon("copilot", "IconCopilot", CentralCopilotIcon);
export const CopilotIcon = memo(function CopilotIcon(props: CentralIconProps) {
	return <CopilotGlyph {...props} />;
});
const CursorGlyph = createProviderIcon("cursor", "IconCursor", CentralCursorIcon);
export const CursorIcon = memo(function CursorIcon(props: CentralIconProps) {
	return <CursorGlyph {...props} />;
});
const OpenCodeGlyph = createProviderIcon("opencode", "IconOpencode", CentralOpenCodeIcon);
export const OpenCodeIcon = memo(function OpenCodeIcon(props: CentralIconProps) {
	return <OpenCodeGlyph {...props} />;
});
const PiGlyph = createProviderIcon("pi", "IconAgenticCoding", CentralPiIcon);
export const PiIcon = memo(function PiIcon(props: CentralIconProps) {
	return <PiGlyph {...props} />;
});
const ChatGPTGlyph = createProviderIcon("chatgpt", "IconOpenai", CentralChatGPTIcon);
export const ChatGPTIcon = memo(function ChatGPTIcon(props: CentralIconProps) {
	return <ChatGPTGlyph {...props} />;
});
