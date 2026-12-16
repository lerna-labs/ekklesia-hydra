---
"@lerna-labs/hydra-middleware": patch
---

`POST /prepare` and `POST /prepare/update` now refuse a ballot whose `ekklesia.acceptedCredentials` lists `stake` when `HYDRA_NETWORK` is 0, or `stake_test` when it is 1, with a 400 that names the prefix and the network. Ballots already pinned with such a list still load on `/start` and when a session is rehydrated.
