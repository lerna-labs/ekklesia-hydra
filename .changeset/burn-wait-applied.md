---
"@lerna-labs/hydra-middleware": patch
---

`POST /settle/burn` and the deprecated `POST /settle` now wait for each burn they queued to reach a confirmed snapshot before answering, so `remaining` counts the voter tokens actually left in the head and an immediate repeat call is no longer refused because of the previous call's own burns. A burn that fails is counted in `failed`; so is one that does not reach a confirmed snapshot within the wait, and a repeat call is refused until that burn is applied or fails.
