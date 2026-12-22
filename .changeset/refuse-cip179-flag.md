---
"@lerna-labs/hydra-middleware": patch
---

`POST /prepare` and `POST /prepare/update` now refuse a request with `cip179: true` with a 400 `INVALID_INPUT` saying CIP-179 metadata is not available. The flag attached an early-draft, text-keyed object as label 17 metadata, and any text over 64 bytes made the transaction unbuildable. A request with `cip179` absent or false is unchanged.
