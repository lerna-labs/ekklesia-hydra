---
"@lerna-labs/hydra-middleware": patch
---

Close now waits for the head to finalize until its contestation deadline plus CLOSE_FINAL_BUFFER_MS (default 10 minutes), and sends Fanout whenever the head becomes ready, so a late chain-time update no longer fails the request with a timeout.
