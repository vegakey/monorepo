---
name: vegakey-mcp
description: Configure and use the native Vega MCP wallet server over local stdio. Use for connecting an MCP client, importing an agent grant, checking wallet authority, activating a signer, reading balances and token accounts, transferring SOL or tokens, executing instructions, or reconciling uncertain transactions.
---

# Vegakey MCP

Use the native `vega` binary with an existing agent key and imported wallet grant.
This skill requires a matching Vegakey repository checkout for source references.
Locate that checkout first and run repository commands from its root. Links below
assume this skill is in `.agents/skills/vegakey-mcp/`; when installed elsewhere,
resolve those source paths against the checkout.

## Source map

- [Connection walkthrough](../../../apps/docs/content/accounts/agent-mcp.mdx)
- [Login and import workflow](../../../apps/docs/content/accounts/agent-wallet.mdx)
- [Startup flags](../../../apps/docs/content/accounts/cli/mcp-serve.mdx)
- [Protocol, result envelopes and recovery](../../../apps/docs/content/accounts/mcp-reference.mdx)
- [Transport and tool definitions](../../../crates/cli/src/mcp.rs)
- [Executable integration tests](../../../crates/cli/tests/mcp.rs)
- [Documentation tool schemas](../../../apps/docs/mcp-tools.json)

Read only the references needed for the task. Source definitions and tests settle
disagreements with prose. The docs schemas include output envelopes; live
`tools/list` currently advertises input schemas and annotations only.

## Connect a client

1. Identify the installed binary with `vega --version` and `vega --help`. To build
   from this checkout, use `just cli-build`; see `crates/cli/build.sh` for its
   `crates/cli/dist/vega` output. No JavaScript runtime is required to run it.
2. Reuse the configured agent identity and grant. If access has not been set up,
   follow the login walkthrough. `vega agent login --agent claude` requests
   browser approval and automatically imports the delivered public grant; manual
   `--no-wait` login requires a separate import. Login does not activate or spend.
   With `--allow-write`, MCP can create the selected local key, return a manual approval link and import a public grant. Use that manual flow below or reuse CLI device login.
3. Select the RPC matching the imported program and genesis and a separately
   funded fee payer. Account-service wallet and grant provisioning currently use
   Surfpool. The [root deployment table](../../../README.md#program-deployments)
   also records the Devnet program, but that deployment does not provision a
   Devnet account service. Imported bindings remain the authority for a specific
   connection; do not substitute a different cluster's RPC.
4. Launch with exactly one of `--agent` and `--key`. `--rpc` and `--payer` are
   required. An optional `--origin` must match the imported origin allowlist.

```sh
vega mcp serve --agent claude --rpc "$RPC_URL" --payer /absolute/path/payer.json
```

For a client accepting `mcpServers`, replace these example values with actual
absolute paths and the trusted Surfpool RPC:

```json
{
	"mcpServers": {
		"vegakey": {
			"command": "/absolute/path/vega",
			"args": [
				"mcp",
				"serve",
				"--key",
				"/absolute/path/agent.key.json",
				"--rpc",
				"http://127.0.0.1:8899",
				"--payer",
				"/absolute/path/payer.json"
			]
		}
	}
}
```

JSON arguments do not expand `$VARIABLE` or necessarily `~`. Key and payer files
must satisfy the CLI's private-file requirements (mode 600). Key path, payer, RPC, account origin and
wallet origin are fixed for the process lifetime. `--account-url` pins the manual login account service (default `https://account.vegakey.org`). Keep private keys out of tool arguments
and logs. Configure the user's requested client explicitly; documentation MCP
connections do not configure this wallet server.

## Choose a tool

General wallet tools use `vega_` names. Selected identity and grant setup retain
`vega_agent_init`, `vega_agent_login`, `vega_agent_identity`, `vega_agent_import`
and `vega_agent_activate`. The CLI uses `vega <command>` for general wallet
operations and `vega agent <command>` for those five setup operations. Both keep
`--agent` and `--key` selection and the existing grant authority. Old general
names and misplaced setup names reject without legacy aliases.

| Task                                                | Tool                        | Arguments                                                                                                                                   | Availability    |
| --------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Read selected key's public request                  | `vega_agent_identity`       | `{}`                                                                                                                                        | Default         |
| Create selected local key exclusively               | `vega_agent_init`           | `{"name":"My agent"}`                                                                                                                       | `--allow-write` |
| Create/reuse key and return manual approval link    | `vega_agent_login`          | `{"name":"My agent"}`                                                                                                                       | `--allow-write` |
| Import approved public native binding               | `vega_agent_import`         | `{"grant":{...}}`                                                                                                                           | `--allow-write` |
| Read SOL for an explicit address                    | `vega_address_balance`      | `{"address":"<base58>"}`                                                                                                                    | Default         |
| List parent wallet signer records                   | `vega_signers`              | `{}`                                                                                                                                        | Default         |
| Read one signer record                              | `vega_signer`               | `{"signerAddress":"<base58>"}`                                                                                                              | Default         |
| List parent wallet subaccounts                      | `vega_subaccounts`          | `{}`                                                                                                                                        | Default         |
| Read one subaccount                                 | `vega_subaccount`           | `{"subaccountAddress":"<base58>"}`                                                                                                          | Default         |
| Close empty token accounts                          | `vega_close_token_accounts` | `{"accounts":["<token account>"],"destination":"<rent recipient>","tokenProgram":"spl-token"}`                                              | `--allow-write` |
| Inspect finalized grant state and pending journal   | `vega_status`               | `{}`                                                                                                                                        | Default         |
| Settle a retained transaction outcome               | `vega_reconcile`            | `{}`                                                                                                                                        | Default         |
| Inspect public wallet binding and configured policy | `vega_wallet`               | `{}`                                                                                                                                        | Default         |
| Read vault and fee-payer SOL balances               | `vega_balance`              | `{}`                                                                                                                                        | Default         |
| List vault-owned token accounts                     | `vega_tokens`               | `{"tokenProgram":"spl-token"}`                                                                                                              | Default         |
| Transfer tokens between existing token accounts     | `vega_transfer_token`       | `{"source":"<token account>","destination":"<token account>","mint":"<base58>","amount":"1000000","decimals":6,"tokenProgram":"spl-token"}` | `--allow-write` |
| Activate an imported signer                         | `vega_agent_activate`       | `{}`                                                                                                                                        | `--allow-write` |
| Transfer SOL                                        | `vega_transfer`             | `{"recipient":"<base58>","amount":"0.001"}`                                                                                                 | `--allow-write` |
| Execute an atomic instruction array                 | `vega_execute`              | `{"instructions":[...]}`                                                                                                                    | `--allow-write` |

There are eleven default tools and nineteen with write access. Add `--allow-write` when the requested workflow needs mutations. This exposes
tools without enlarging the imported on-chain grant. Transfer amounts are decimal
SOL strings. Execute accepts inline instructions with `programId`, `keys`
(`pubkey`, `isSigner`, `isWritable`) and `dataBase64`; it does not accept a filename.
Use the actual tool schemas for bounds and reject unknown fields.

Status reports authority, not a balance or approval of a proposed action. A
trusted-program grant has no financial cap; read its exact policy before choosing
instructions. Owner wallet creation, grant editing and sponsorship configuration require separate integrations. See [capability coverage](../../../apps/docs/content/accounts/agent-mcp.mdx#choose-tool-access).

Wallet returns the public imported `wallet` binding (`address` is the deposit vault;
`walletAddress` is the control account), agent binding, decoded policy, origin,
`payerAddress` and integer `observedSlot`. The agent binding includes `policyBase64`,
canonical base64 of the complete imported policy bytes. `policy.tokens.token2022Profile`
is the raw on-chain integer profile (0, 1 or 2), applicable only in direct mode.
Policy limits are configured limits;
use status for remaining authority. Native, token and recipient restrictions apply
only in direct mode. In trusted-program mode, native `denied` and token selector
`none` are placeholders and do not imply a financial cap. No secrets are returned. Balance returns vault
`address`, string `lamports`, integer `observedSlot` and a `payer` object with the
same fields. Slots can differ. Tokens requires `spl-token` or `token-2022` and
returns vault address, program, slot and accounts with address, mint, exact
base-unit amount string, decimals and initialized/frozen state. More than 256
accounts fails without truncation. These reads check genesis and a finalized
grant snapshot.

Token transfer requires every field shown above. Amount is a positive canonical
u64 decimal base-unit string (maximum `18446744073709551615`); decimals is an
integer from 0 to 255. Source and destination must already be token accounts;
destination is not the wallet owner. `TransferChecked` checks mint decimals in
simulation and on-chain. The tool does not create associated token accounts or
supply extra extension accounts. It uses the execute policy checks, simulation,
journal, reconciliation and result envelope. The native equivalents are
`vega wallet`, `vega balance`, `vega tokens` and `vega transfer-token`; see `vega --help`.

## Manual setup and inspection

Init creates a private P-256 key at the selected path without overwriting an
existing key. Login returns a manual approval link immediately; it never opens a
browser or polls the device service. Have the owner review the link and approve
with the wallet root, then import the downloaded public grant inline. A device
HTTP result includes `wallet.accountId`; convert it to the exact native binding
before import. No setup call activates the signer or authorizes spending. An
unresolved signed journal blocks import until reconciliation. Do not submit
private keys, key paths, account cookies or RPC overrides as arguments.

Signer and subaccount reads verify ownership, parent identity and account format.
Lists reject duplicates and more than 256 records. Missing single records return
null; foreign or malformed records reject. Observation gives no new authority.
Token closure requires a trusted-program policy permitting CloseAccount for the
chosen token program. Direct transfer grants reject it. Supply 1–16 distinct empty
vault-owned accounts and an explicit rent destination different from the vault.
Simulation enforces close authority and extension constraints; closure uses the
same journal and reconciliation path as execute.

## Preserve the transaction lifecycle

Initialize MCP `2025-06-18`, send `notifications/initialized`, then list/call tools.
The transport is newline-delimited JSON-RPC on stdio; each frame is one object.
Do not write diagnostic messages to the server's stdout.

Read `structuredContent` and `isError` from the result; the text item contains the
same JSON value. Distinguish JSON-RPC errors from a completed tool result with
`isError: true`.

- `submitted` means broadcast, with a signature; it does not mean finalized.
- Activation may return `active` with a null signature for an already active signer.
- Call `vega_reconcile` (or CLI `vega reconcile`) after submission or an
  uncertain/disconnected call before another mutation. `pending` retains the journal; `confirmed` or `failed` settles it.
  `none` means no pending journal and may include a retained `lastResult`.
- Reconciliation never resends. Do not automatically retry mutations or delete
  recovery files to unblock a spend. A repeated transfer after settlement is new.

The server supports local stdio only. Remote HTTP, resource OAuth, and paid MCP
calls are unavailable. A remote-only client needs an additional integration.

## Verify the change

For an integration-only change, verify the client's configuration and handshake
and inspect the default tool list without broadcasting. For transport or tool
implementation changes, run from the repository root:

```sh
just cli-test --test mcp
```

Those tests cover handshake, default write gating, schemas and transport errors;
they do not establish that a real grant is funded, active or authorized.
