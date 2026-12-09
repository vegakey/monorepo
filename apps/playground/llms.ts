import type { Connect, Plugin } from "vite";

const LLMS_PATH = "/llms.txt";

// Retained for Vite configuration compatibility. Account providers are supplied
// explicitly to the SDK; legacy commerce origins do not configure this workbench.
export interface PlaygroundLlmsEnvironment {
	readonly VEGAKEY_API_ORIGIN?: string | undefined;
	readonly VEGAKEY_MCP_ORIGIN?: string | undefined;
}

export function buildPlaygroundLlmsTxt(_environment: PlaygroundLlmsEnvironment = {}): string {
	return `# Vegakey Account Playground

Vegakey is an account-first developer workbench for passkey sign-in, scoped agent access and account management.

## Interface

Choose Sign in, Passkey approval, Email approval, Payment request, Payment ready, Deposit, Receive funds, Manage account or Connect agent. Preview the shared VegakeyAccountSurface as a popup or modal with desktop and mobile layouts. The sidebars include SDK and React examples, a measured loading preview and light or dark appearance.

## SDK integration

Import createVegakeyAccountClient from @vegakey/sdk and provide your verified VegakeyAccountProvider and VegakeyPasskeyAdapter. Use signIn or createAccount to establish a provider-verified session. getState and subscribe expose session state. signOut ends the session and close disposes the client.

Use grantAgentAccess with an agent ID, explicit scopes and an expiry bounded by the current session. listAgentGrants and revokeAgentAccess manage provider-backed grants. Available scopes are account:read, transactions:prepare, transactions:sign and transactions:send.

Import VegakeyAccountSurface and VegakeyAccountButton from @vegakey/widget. Import @vegakey/design-system/styles.css for self-hosted Allo fonts and design tokens.

Payment request mode shows trusted host details with Reject and Deposit or Pay actions. Supply paymentRequest, onApprovePayment and onDeposit. The host validates and executes the exact transfer. Demo payment never sends funds. Direct review, Deposit and Receive pages use the demonstrator-only demonstratorPage option and never establish a real account identity or receiving address.

Swap is currently unavailable in the playground.

## Demonstrator status

The playground creates a real demo passkey for the current origin, then verifies fresh assertions locally. It stores only public credential metadata in this browser. This browser-only ceremony creates no wallet or agent permission and does not claim a provider-authenticated session. The SDK has no default account provider. Your provider owns passkey verification, account storage and authorization. Provider grants do not by themselves establish on-chain permissions.
`;
}

export function playgroundLlmsPlugin(environment: PlaygroundLlmsEnvironment): Plugin {
	const source = buildPlaygroundLlmsTxt(environment);
	const serveLlms: Connect.NextHandleFunction = (request, response, next) => {
		if (request.url && new URL(request.url, "http://localhost").pathname === LLMS_PATH) {
			response.statusCode = 200;
			response.setHeader("Cache-Control", "public, max-age=300");
			response.setHeader("Content-Type", "text/plain; charset=utf-8");
			response.setHeader("X-Content-Type-Options", "nosniff");
			response.end(source);
			return;
		}

		next();
	};

	return {
		name: "vegakey-playground-llms",
		configurePreviewServer(server) {
			server.middlewares.use(serveLlms);
		},
		configureServer(server) {
			server.middlewares.use(serveLlms);
		},
		generateBundle() {
			this.emitFile({ fileName: LLMS_PATH.slice(1), source, type: "asset" });
		},
	};
}
