---
"@lerna-labs/hydra-middleware": patch
---

First votes that arrive together from different voters are now processed in turn instead of failing on a spent input. Each first vote and each `POST /register` spends the same ballot token output, so a transaction built while another was in flight was refused with `All inputs are spent`. They are now built and submitted one at a time. A transaction the head never answers holds the others back for at most 10 seconds after it is submitted, and a request that waits longer than 20 seconds for its turn gets a 503 `HYDRA_UNREACHABLE` with nothing submitted. Updates from voters who have already voted still run in parallel. A repeated `POST /register` for a voter whose registration the head has accepted now returns 409.
