---
"@lerna-labs/hydra-middleware": patch
---

Refresh the lockfile so vite resolves 8.3.7, the patched release for GHSA-p4f5-76q4-ffq7, and semver resolves 7.8.6, the patched release for GHSA-rfgr-cjwv-66j6. The lockfile previously resolved vite 8.3.5 and semver 7.8.4. The vite update also moves rolldown to 1.2.19, postcss to 8.5.35 and source-map-js to 1.3.0, which the new vite and postcss ranges require.
