---
"@lerna-labs/hydra-middleware": minor
---

New optional `BLOCKFROST_API_URL` sends the express API's own Blockfrost calls (the raw requests in the L1 ballot handlers, the health probe and the Mesh providers it builds) to a Blockfrost-compatible API that wants the key in the `project_id` header, such as Iagon Insight. `getAdmin` and `Wrangler` come from `@lerna-labs/hydra-sdk`, which builds their providers itself, so this change does not alter them. The URL is accepted with or without `/api/v0`, and the header carries `BLOCKFROST_API_KEY` when it is set. The L1 ballot handlers now accept either variable or both and name both when neither is set. `POST /start` refuses while `BLOCKFROST_API_URL` is set, because its deposit goes through `Wrangler`, which does not read it; with the URL unset it needs `BLOCKFROST_API_KEY` as before. The key and the URL are redacted from error responses and log lines. With the URL unset, behavior is unchanged.
