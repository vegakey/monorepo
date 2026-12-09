# @vegakey/react

React providers and hooks for Vegakey accounts and wallet sessions. Supply a
client from `@vegakey/sdk`; providers observe that client and leave its lifetime
with the caller.

| Import                          | Use                                                                |
| ------------------------------- | ------------------------------------------------------------------ |
| `@vegakey/react/accounts`       | Provider-backed accounts, sign-in, account creation and sign-out   |
| `@vegakey/react/hosted`         | Hosted account client state                                        |
| `@vegakey/react/wallet-session` | Wallet authorization, activation, transfers and operation recovery |
| `@vegakey/react/primitives`     | UI primitives for custom account experiences                       |

See the [React reference](../../apps/docs/content/accounts/react-reference.mdx)
and [SDK entrypoint guide](../sdk/README.md) for client setup and authority
boundaries. React and React DOM are peer dependencies supplied by your app.

## Install or build

For a published release, add the packages in your app:

```sh
bun install @vegakey/sdk @vegakey/react react react-dom
```

Registry publication is pending for the current `0.0.0` workspace packages. See
[installation](../../apps/docs/content/accounts/installation.mdx#typescript) for
source builds and example setup.

From the repository root, run `just react-check` and `just react-build`.

Licensed under MIT; see [LICENSE](./LICENSE).
