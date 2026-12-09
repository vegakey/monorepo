# @vegakey/widget

Account launchers, passkey sign-in and account screens for React and vanilla
applications. The host supplies the account client and retains its lifetime.

| Import                                       | Use                                                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `@vegakey/widget` or `@vegakey/widget/react` | React account components                                                                                                     |
| `@vegakey/widget/vanilla`                    | Mount account controls with `mountVegakeyAccountSurface` or `mountVegakeyAccountButton`; call `destroy()` when removing them |
| `@vegakey/widget/components`                 | Shared UI components                                                                                                         |
| `@vegakey/widget/approval`                   | Approval review components                                                                                                   |
| `@vegakey/widget/styles.css`                 | Compiled account styles                                                                                                      |

See [account configuration](../../apps/docs/content/accounts/account-configuration.mdx)
for setup, supported actions and component props. The account API currently
provisions program wallets on local deployments.

From the repository root, run `just widget-check` and `just widget-build`.

Licensed under MIT; see [LICENSE](./LICENSE) and
[third-party notices](./THIRD_PARTY_NOTICES.md).
