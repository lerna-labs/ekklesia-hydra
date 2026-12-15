---
"@lerna-labs/hydra-middleware": minor
---

`BLOCKFROST_API_KEY` can now hold the full base URL of a Blockfrost-compatible API (a value starting with `http://` or `https://`), so L1 operations keep working after blockfrost.io closes. `POST /prepare`, `/prepare/cancel`, `/prepare/update`, `/prepare/handoff` and `/sweep` then send every request, the slot lookups and the handoff datum read included, to that URL. A project id behaves as before, and the key and any credential inside a base URL are redacted from the error responses and log lines of the L1 ballot handlers, `POST /start` and its deposit error.
