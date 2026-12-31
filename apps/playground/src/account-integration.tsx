import { CheckIcon, CopyIcon } from "@vegakey/design-system/icons";
import { VegakeyButton, VegakeyPillSwitcher, vegakeyToast } from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { accountStyles as s } from "./accounts.stylex";
import { highlightCode } from "./code-highlight";
import { signingOptions, type PlaygroundGrantOptions } from "./grant-examples";
import { isAccountExperience, type AccountMode } from "./account-pages";
import type { AccountPresentation } from "./account-code";

const tabs = [
	{ value: "sdk", label: "SDK", id: "setup-tab-sdk", controls: "setup-panel-sdk" },
	{ value: "react", label: "React", id: "setup-tab-react", controls: "setup-panel-react" },
] as const;
type CodeTab = (typeof tabs)[number]["value"];
export function AccountIntegration({
	examples,
	fullExamples,
	mode,
	pageLabel,
	surface,
	signing,
	authority,
	grantPreview,
}: {
	examples: Record<"sdk" | "react", string>;
	fullExamples: Record<"sdk" | "react", string>;
	mode: AccountMode;
	pageLabel: string;
	surface: AccountPresentation;
	signing: PlaygroundGrantOptions["signing"];
	authority?: PlaygroundGrantOptions["authority"];
	grantPreview: boolean;
}) {
	const [codeTab, setCodeTab] = useState<CodeTab>("react");
	const [copiedSource, setCopiedSource] = useState<string | null>(null);
	const [showFullApp, setShowFullApp] = useState(false);
	const code = (showFullApp ? fullExamples : examples)[codeTab];
	const copiedCode = copiedSource === code;
	async function copyCode() {
		try {
			await navigator.clipboard.writeText(code);
			setCopiedSource(code);
			vegakeyToast.success("SDK example copied.", { id: "playground-code-copy" });
		} catch {
			setCopiedSource(null);
			vegakeyToast.error("Couldn't copy the example.", {
				id: "playground-code-copy",
				description: "Select the code to copy it manually.",
			});
		}
	}
	return (
		<aside id="integration-panel" aria-label="Account SDK examples" {...stylex.props(s.details)}>
			<header {...stylex.props(s.paneHeading)}>
				<h2 {...stylex.props(s.title)}>Integration</h2>
				<p {...stylex.props(s.description)}>Build with the SDK or React.</p>
			</header>
			<div {...stylex.props(s.detailsBody)}>
				<VegakeyPillSwitcher
					ariaLabel="Integration method"
					role="tablist"
					value={codeTab}
					options={tabs}
					onValueChange={(value) => {
						setCodeTab(value);
						setCopiedSource(null);
					}}
					xstyle={s.fullPill}
					optionXstyle={s.pillOption}
				/>
				<p {...stylex.props(s.muted)}>
					{showFullApp
						? grantPreview
							? "Includes grant creation and the approval page."
							: "Includes the launcher, presentation, and session lifecycle."
						: grantPreview
							? "Save the SDK example as grant.ts to use it with the React approval page."
							: "Mount this page in your app’s modal or popup. Your app supplies the trusted origin and handles completion and dismissal."}
				</p>
				{examples[codeTab] !== fullExamples[codeTab] && (
					<VegakeyButton
						variant="secondary"
						aria-pressed={showFullApp}
						onClick={() => {
							setShowFullApp((current) => !current);
							setCopiedSource(null);
						}}
					>
						{showFullApp ? "Show page only" : grantPreview ? "Show full example" : "Show full app"}
					</VegakeyButton>
				)}
				<section
					id={`setup-panel-${codeTab}`}
					role="tabpanel"
					aria-labelledby={`setup-tab-${codeTab}`}
					tabIndex={0}
					data-testid="account-code-panel"
					{...stylex.props(s.codeBlock, s.focus)}
				>
					<header {...stylex.props(s.codeHeader)}>
						<span>
							{grantPreview
								? codeTab === "react"
									? "grant-approval.tsx"
									: "grant.ts"
								: codeTab === "react"
									? "accounts.tsx"
									: "accounts.ts"}
						</span>
						<VegakeyButton
							variant="secondary"
							onClick={() => void copyCode()}
							xstyle={[s.copyButton, s.focus]}
						>
							{copiedCode ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
							{copiedCode ? "Copied" : "Copy"}
						</VegakeyButton>
					</header>
					<pre {...stylex.props(s.code)}>
						<code>{highlightCode(code)}</code>
					</pre>
				</section>
				<dl {...stylex.props(s.summary)}>
					{[
						["Example", tabs.find((tab) => tab.value === codeTab)?.label ?? "React"],
						[isAccountExperience(mode) ? "Experience" : "Page", pageLabel],
						["Surface", surface === "popup" ? "Popup" : "Modal"],
						["Button", "Solid"],
						[
							authority ? "Grant signer" : "Delegate algorithm",
							authority
								? "Wallet or program PDA"
								: (signingOptions.find((option) => option.value === signing)?.label ?? "ES256"),
						],
					].map(([term, value]) => (
						<div key={term} {...stylex.props(s.summaryRow)}>
							<dt {...stylex.props(s.faint)}>{term}</dt>
							<dd {...stylex.props(s.summaryValue)}>{value}</dd>
						</div>
					))}
				</dl>
				<p {...stylex.props(s.muted)}>
					{grantPreview
						? authority
							? "Your account passkey approves this Solana signer. Each action then requires its wallet signature or PDA signer privilege within the grant’s limits."
							: "Your account passkey approves the delegate’s public key and limits. The delegate’s private key signs each action and the wallet program verifies it before CPI. Assets stay in your account wallet."
						: isAccountExperience(mode)
							? "Try a real passkey in the preview. These examples connect your app to a trusted account provider."
							: "Preview this SDK page, then use the example to connect it to your app."}
				</p>
			</div>
		</aside>
	);
}
