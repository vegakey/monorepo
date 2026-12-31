# @vegakey/design-system

Shared Vegakey tokens, typography, icons and React controls used by the account
screens and documentation site.

| Import                              | Use                           |
| ----------------------------------- | ----------------------------- |
| `@vegakey/design-system`            | Shared brand and style values |
| `@vegakey/design-system/react`      | React controls and surfaces   |
| `@vegakey/design-system/icons`      | Icon components               |
| `@vegakey/design-system/styles.css` | Base styles and typography    |
| `@vegakey/design-system/react.css`  | Compiled React control styles |
| `@vegakey/design-system/tokens`     | StyleX tokens                 |
| `@vegakey/design-system/tokens.css` | CSS tokens                    |

For complete wallet account screens, use
[`@vegakey/widget`](../widget/README.md). React and React DOM are supplied by the
host application.

From the repository root, run `just design-system-check` and
`just design-system-build`. Build scripts generate the compiled styles and
embedded stylesheet modules from the source components.

Licensed under MIT; see [LICENSE](./LICENSE),
[third-party notices](./THIRD_PARTY_NOTICES.md) and
[source provenance](./HALFSPAN_SOURCE.txt).
