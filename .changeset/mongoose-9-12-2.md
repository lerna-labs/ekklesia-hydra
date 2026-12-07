---
"@lerna-labs/hydra-middleware": patch
---

Raise the `mongoose` override to `^9.12.2`, which fixes GHSA-xfcm-rmv3-crmq and GHSA-25v4-hrwm-qj9f. The lockfile now resolves `mongoose` 9.13.2, with the `mongodb` driver and its dependencies moving to the versions that release requires.
