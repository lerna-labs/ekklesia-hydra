---
"@lerna-labs/hydra-middleware": patch
---

Raise the `mongoose` override to `^9.12.2`, which fixes GHSA-xfcm-rmv3-crmq and GHSA-25v4-hrwm-qj9f. The lockfile now resolves `mongoose` 9.13.2, with the `mongodb` driver moving to 7.9.1, which that release requires.
