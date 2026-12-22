---
"@lerna-labs/hydra-middleware": patch
---

Remove the `mongoose` entry from the `overrides` block in `package.json`. `@lerna-labs/ekklesia-helpers` `^4.0.1` declares `mongoose` as an optional peer dependency, so the lockfile has no `mongoose` entry and the override constrained nothing.
