# Vegakey integration skills

These Agent Skills teach coding agents to use the implemented SDKs and wallet
tooling. They are reference instructions, not executables or an MCP server.

| Skill                                                                       | Use it for                                                                                           |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [vegakey-typescript-sdk](../.agents/skills/vegakey-typescript-sdk/SKILL.md) | Browser connections, wallet sessions, signing, React integration and TypeScript entrypoint selection |
| [vegakey-ios-sdk](../.agents/skills/vegakey-ios-sdk/SKILL.md)               | Swift package integration, account clients, native UI, passkeys and signing providers                |
| [vegakey-mcp](../.agents/skills/vegakey-mcp/SKILL.md)                       | Native stdio MCP setup, existing grants, wallet tools and transaction reconciliation                 |
| [vegakey-program-idl](../.agents/skills/vegakey-program-idl/SKILL.md)       | IDL discovery, TypeScript/Rust instruction builders and regeneration from Rust layouts               |

## Use in this checkout

The four integration skills live in `.agents/skills/<name>/SKILL.md`. Agents
that discover this directory can select a skill from its name and description.
You can also explicitly ask the agent to read a named `SKILL.md` before its task.

For an agent that only discovers `.claude/skills`, link the four skills from the
repository root:

```sh
mkdir -p .claude/skills
for skill in vegakey-typescript-sdk vegakey-ios-sdk vegakey-mcp vegakey-program-idl; do
  ln -s "../../.agents/skills/$skill" ".claude/skills/$skill"
done
```

Existing entries are not overwritten. Use your agent's supported skill directory
if it differs. Restart or refresh skill discovery as required by your client.

## Use from another project

Keep a compatible Vegakey checkout available, then copy the desired skill
directory into your project's supported skill directory. For example, from the
consumer project's root, replacing `/path/to/vega` with the checkout location:

```sh
mkdir -p .agents/skills
cp -R /path/to/vega/.agents/skills/vegakey-typescript-sdk .agents/skills/
```

Tell the agent the checkout's absolute path. The skills reference repository
sources and docs; relative links assume the original checkout layout and must be
resolved against that checkout when copied elsewhere. These skills do not
install an SDK, provision an account service, import a grant, or deploy a program.
Use the installation and compatibility instructions in the linked SDK docs.

Current deployments include the retained Surfpool Localnet fixture and the
Devnet program verified on 2026-12-31, with a shared program ID. See the
[deployment table](../README.md#program-deployments) and
[Devnet deployment binding](../programs/vega/DEVNET.md). Mainnet-beta is not deployed.
The account service currently provisions wallets and grants on Localnet. Resolve
the program ID, RPC and genesis from the integration's trusted binding; the shared
program ID alone does not identify a cluster.
