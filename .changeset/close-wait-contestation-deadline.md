---
"@lerna-labs/hydra-middleware": patch
---

`POST /settle/close`, and the deprecated `POST /close` and `POST /settle`, now wait for the head to finalize until its contestation deadline plus `CLOSE_FINAL_BUFFER_MS` (default 10 minutes), and send Fanout whenever the head can fan out, so a late chain-time update no longer fails the request with a timeout.
