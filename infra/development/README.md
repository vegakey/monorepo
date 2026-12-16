# Hosted development stack

Run `just deploy-dev-plan`, then `just deploy-dev` from the repository root. These commands build and verify the pinned wallet artifact before deploying to the existing `vegakey / development` Railway environment.

Supply the settings in [environment.example](environment.example) through the ignored root `.env`, a secret manager or a private file outside the checkout. Root deployment commands load `.env`. Use `VEGAKEY_DEPLOY_PLAYGROUND_ORIGIN` for the hosted Playground when `VEGAKEY_PLAYGROUND_ORIGIN` points to local development. The hosting domain, region, service-name prefix, program address, genesis hash and retained ledger directory have no deployment defaults. Preserve the existing values when updating a running stack, including the prefix to avoid renaming services; a new directory or genesis changes the ledger. The explicit `fund:wallet` command also requires `VEGAKEY_DEPLOY_SURFPOOL_ORIGIN`; to load root settings, run `just _root-env development-infra-fund-wallet PUBLIC_ADDRESS` from the repository root.

The Account API pre-deploy command also verifies and funds its persistent wallet fee payer on the pinned offline ledger through Surfpool's private gateway. A finalized balance below 1 test SOL triggers one 5 test SOL airdrop; deployment proceeds only after finalization and a sufficient balance are verified. Already funded payers are preserved. Funding requests have a 45-second total budget and 5-second per-request timeout; failed or uncertain funding stops deployment and requires reconciliation. This runs for both Alchemy and Railway configuration deployments, before the new API serves traffic.

Internal service URLs are derived from provisioned resources. Stack outputs contain the public Account, Playground and Docs origins. Keep Alchemy state, plans, deployment logs and provider DNS records private; they contain infrastructure identities even when source configuration does not.

The parent domain also routes to Account for `/install.sh` and `/downloads/vega-*`. `STATIC_DOWNLOAD_HOST` limits that hostname to CLI downloads; Account pages and API proxies stay on the Account hostname. Alchemy manages the installer custom domain and its DNS alongside the other domains. Preserve supplied macOS artifacts with `VEGA_CLI_ARTIFACT_DIR` when preparing a deployment.

Alchemy manages the public Account, API, Playground, Docs and Surfpool services, plus two private services for grant cleanup:

- The Temporal service runs the same Temporal development server used by `servers/crank/compose.yaml`, with SQLite on the persistent `TemporalData` volume. Its private gRPC port is 7233; the namespace health endpoint uses port 8080. Keep this service at one replica.
- The Crank service runs the Node worker and creates or updates the deployment-scoped Temporal schedule on startup. It scans every 60 seconds and processes at most 100 expired policies per pass. Schedule overlap is skipped. Its private `/health` endpoint returns success while the worker is running.

The worker connects to Surfpool's private RPC proxy on port 8898 because the public gateway deliberately rejects global grant scans. The proxy forwards to the validator on loopback port 8899. Only the gateway on port 8080 has a public domain. Temporal and Crank have no public domains.

`GrantCrankPayer` is a separate persistent Alchemy secret. Startup verifies the pinned development program and genesis before funding that payer on the local test ledger. Keys never enter the build context or Temporal history. Preserve Alchemy state, the Surfpool volume and the Temporal volume across deployments.

Worker startup registers or updates and unpauses the schedule. To pause cleanup, run the Crank package's `pause` command inside the worker service; a later deployment resumes it. Worker logs include schedule registration, payer public address and each completed cleanup pass, including passes with no expired grants.

This Temporal configuration belongs to the hosted development ledger. A production-chain deployment should use a production Temporal service and separately provisioned payer funding.
