# Ekklesia Hydra Integration

Express API middleware that manages voting operations inside a Hydra L2
state channel on Cardano. Ballots are minted on L1, voters register and
cast votes inside the head via the Transaction Resolution Protocol, all
evidence pins to IPFS, and settlement decommits the finalized ballot
token back to L1 at an operator-chosen custody address.

## Docs

- **[`openapi.yaml`](openapi.yaml)** — full API reference (OpenAPI 3.1).
  Paste into any OpenAPI viewer (Swagger UI, Redoc, Scalar) for an
  interactive browser.
- **[`docs/SETTLEMENT.md`](docs/SETTLEMENT.md)** — canonical head close-out
  order (burn → finalize → close), per-step behaviour, and failure modes
  of skipping or reordering steps. **Read this before wiring up the
  settlement calls.**
- **[`docs/BALLOT_PAYLOAD.md`](docs/BALLOT_PAYLOAD.md)** — how to shape
  the `ballot` JSON payload passed to `POST /prepare`, including all
  voting methods (binary, ranked, weighted, etc.) and validation rules.
- **[`docs/AUDITOR_GUIDE.md`](docs/AUDITOR_GUIDE.md)** — step-by-step
  third-party verification of a finalized ballot.
- **[`docs/RELEASING.md`](docs/RELEASING.md)** — how a release is cut:
  the signed tag the maintainer pushes and what publishing verifies.
- **[`docs/dependency-overrides.md`](docs/dependency-overrides.md)** — why
  each entry in `package.json`'s `overrides` block exists, and what it
  takes to remove one safely.
- **[`schemas/`](schemas/)** — JSON Schemas for the ballot, vote-evidence,
  and results IPFS payloads. Usable directly with Ajv / `check-jsonschema`
  or for generating types in any language.

## Build & run

```sh
npm install
npm run typecheck    # tsc --noEmit
npm run test:unit    # vitest unit suite
npm run build        # esbuild → dist/ (ESM)
npm run dev          # tsx watch (local development)
npm start            # node dist/index.js
npm run test:e2e     # vitest integration tests (requires live env)
```

Before opening a pull request, run `typecheck`, `test:unit` and `build`
locally; CI runs the same three. The end-to-end (`npm run test:e2e`) and
load (`npm run test:load`) suites need live infrastructure (a running Hydra
node, IPFS, Blockfrost access, etc.) that CI doesn't have, so they're run
manually against a real environment and aren't part of the pull request
gate.

## Layer 1 provider

Layer 1 reads, transaction evaluation and submission go through a
Blockfrost-compatible API, selected by `BLOCKFROST_API_KEY`:

- A Blockfrost project id (for example `preprod...`) uses
  `blockfrost.io`; its first characters name the network.
- A value starting with `http://` or `https://` is the full base URL of a
  Blockfrost-compatible API and is used as given, with no `project_id`
  header, so the credential must be part of the URL. On Demeter the API key
  is the first host label, for example
  `https://<api key>.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`.

`BLOCKFROST_API_URL` is an optional base URL for a Blockfrost-compatible API
that wants the key in the `project_id` header, as Blockfrost does (Iagon
Insight, `https://preprod.insight.iagon.com/api/v0`, is one). When it is
set, the express API's own layer 1 calls (the raw requests, the health probe
and the Mesh providers it builds) go to it and send `project_id:
<BLOCKFROST_API_KEY>` when `BLOCKFROST_API_KEY` is set. The URL is accepted
with or without a trailing `/api/v0`. A URL with no key is allowed. The L1
ballot handlers need `BLOCKFROST_API_URL`, `BLOCKFROST_API_KEY` or both, and
name both variables when neither is set. `getAdmin` and `Wrangler` come from
`@lerna-labs/hydra-sdk` and build their own providers. The deposit in `POST
/start` goes through `Wrangler`, which does not read `BLOCKFROST_API_URL`,
so `POST /start` refuses while `BLOCKFROST_API_URL` is set. With it unset,
`POST /start` needs `BLOCKFROST_API_KEY` as before. With
`BLOCKFROST_API_URL` set, a `BLOCKFROST_API_KEY` that holds a base URL is
refused, so the URL is never sent as a header.
A `BLOCKFROST_API_KEY` in the format of a known provider is also refused when
the host of `BLOCKFROST_API_URL` is not that provider's, so a key left over
from one provider is not sent to another. The known formats are a Blockfrost
project id (`mainnet`, `preprod` or `preview` followed by 32 letters and
digits, host `blockfrost.io` or a subdomain of it), an Iagon Insight key
(`iagi_` prefix, host `insight.iagon.com` or a subdomain of it) and a Nexus
key (`nxs_` prefix, host exactly `nexus.gerowallet.io`). A key in any other
format is allowed to any host. `BLOCKFROST_API_URL` must be an `http://` or
`https://` URL; any other value is refused.

Because the values can carry a credential, they are redacted from the error
responses and log lines of the handlers that reach the provider:
`/prepare`, `/prepare/cancel`, `/prepare/update`, `/prepare/handoff`,
`/sweep` and `/start`, including the deposit error that `/start` leaves in
the deposit status. `GET /health` also calls the provider, and that check
reports only a fixed reason, never the URL or the key. No other handler
calls it. The network the wallet signs for still comes from `HYDRA_NETWORK`.
