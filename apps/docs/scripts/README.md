Run `just docs-check` from the repository root for the complete check.
`just docs-audit` runs TypeScript, published-example validation, a production
build and rendered validation in order. `just docs-validate-examples` and
`just docs-validate-rendered` are also available separately; the latter requires a build.

`inventory.ts` walks the configured content directory and uses the pinned
Holocron parser, normalized `docs.json`, and MCP/OpenAPI providers to discover
routes. This preserves custom endpoint hrefs and selective navigation rules.
The one content-directory setting mirrors `pagesDir` in `vite.config.ts`; review
these adapters when upgrading Holocron. Contract sources must be local JSON and
OpenAPI references must stay within their document.

The pinned Holocron package has a Bun patch in `patches/` that generates provider
pages synchronously during hot reload. Without it, link validation runs while
MCP/OpenAPI tabs are empty and reports valid guide, tool, and endpoint links as
missing. Keep validation enabled, and review the patch when upgrading Holocron.

`audit-rendered.ts` starts `node dist/rsc/index.js` on a temporary loopback port.
It requests all discovered pages, then all internal targets found in their
rendered links. It checks HTTP responses, fragment targets, and every explicit
string-literal MDX `id`, including compatibility aliases with no current inbound
link. It uses the repository's existing jsdom dependency with scripts and remote
resource loading disabled. DOM queries exclude serialized RSC text and inert
template contents. External links are skipped; redirects cannot leave the local
origin. Fetch concurrency is four, each request has a 15-second timeout, startup
has a 30-second deadline, and the audit has a three-minute deadline. A `finally`
block terminates the server, escalating from SIGTERM to SIGKILL after three
seconds. Interrupts use the same cleanup path. Errors identify the source page
and target. This checks server-rendered documents, not browser interaction.

`examples/*.ts` contain maintained host-callable integration contracts. Imports
have no network side effects. The docs TypeScript project extends the repository
source mappings, so SDK public imports resolve to `packages/sdk/src`, never its
built declarations. The identity example imports the public widget functions
from their source modules. Transitive SDK/widget source is therefore also in
compiler scope. SDK instruction inputs are inferred from SDK signatures, which
retain its own web3.js v3 types rather than the repository root's web3.js v1.

Publish maintained examples using a hidden MDX comment immediately before a
TypeScript fence:

````mdx
{/* docs-example: examples/portable-builders.ts#policyHashHex */}

```ts
... exact declaration from the maintained source ...
```
````

The marker without a
`#` selects the entire file. A selector names one top-level TypeScript
declaration; comma-separated selectors join declarations with a blank line.
Leading JSDoc is excluded from selected declarations. The fence text must match
the selected source exactly, apart from outer whitespace. Imports and surrounding
host setup can remain in adjacent prose/fences when showing a selected function.
`check-examples.ts` parses MDX and TypeScript ASTs rather than searching arbitrary
prose. It also rejects maintained example files with no published excerpt.
