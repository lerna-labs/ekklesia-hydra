---
"@lerna-labs/hydra-middleware": minor
---

Add the `yes-no-abstain` vote method, where a voter answers Yes, No or Abstain independently on each option of a question and may skip options. Questions of method `binary`, `single-choice` and `yes-no-abstain` can also carry an optional `threshold` (an integer fraction below 1), which `/prepare` checks for format but never evaluates. A ballot naming a method Hydra does not know is now refused at `/prepare` and `/start`.
