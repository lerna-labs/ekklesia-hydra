# Ballot Payload Structure

This document describes how to structure the `ballot` JSON payload passed to
`POST /prepare`. It is the input that defines what voters will see and how their
answers are validated and tallied.

The payload is a `BallotDefinition` (see `src/types.ts`). It combines the
CIP-179 `surveyDetails` core with an Ekklesia-specific extension block.

---

## Top-level shape

```json
{
  "specVersion": "0.3.0",
  "title": "Intersect Budget 2026",
  "description": "Constitutional budget allocation vote.",
  "questions": [
    /* BallotQuestion[] */
  ],
  "roleWeighting": {
    /* RoleWeighting */
  },
  "endEpoch": 512,
  "ekklesia": {
    /* EkklesiaBallotExtension */
  }
}
```

| Field           | Type                      | Notes                                                            |
|-----------------|---------------------------|------------------------------------------------------------------|
| `specVersion`   | string                    | Ekklesia spec version. Currently `"0.3.0"`.                      |
| `title`         | string                    | Short human label. Also embedded in the (600) on-chain datum.    |
| `description`   | string                    | Free-form description.                                           |
| `questions`     | `BallotQuestion[]`        | One or more questions. Order matters for the merkle tree.        |
| `roleWeighting` | `RoleWeighting`           | How each role's votes are weighted at tally time.                |
| `endEpoch`      | integer                   | Cardano epoch at which voting ends. Embedded in the (600) datum. |
| `ekklesia`      | `EkklesiaBallotExtension` | Required extension (see below).                                  |

The middleware fills in `ekklesia.namespace`, `ekklesia.merkleRoot`, and
`ekklesia.ballotIpfsCid` for you based on the request body — but you must
provide the fields listed under **Ekklesia extension** below.

---

## Ekklesia extension

```json
"ekklesia": {
"votingAuthority": "addr_test1...", "context": "hydra-head", "acceptedCredentials": ["drep", "pool", "stake_test"], "votingWindow": {
"open": "2026-05-01T00:00:00Z", "close": "2026-05-08T00:00:00Z"
}
}
```

| Field                 | Type            | Notes                                                                                                                    |
|-----------------------|-----------------|--------------------------------------------------------------------------------------------------------------------------|
| `votingAuthority`     | string (bech32) | Admin address that mints ballot tokens. Should match the middleware's admin wallet.                                      |
| `context`             | `"hydra-head"`  | Fixed value — voting happens inside a Hydra head.                                                                        |
| `acceptedCredentials` | string[]        | Bech32 HRPs that may register as voters. Allowed: `drep`, `pool`, `stake` (mainnet), `stake_test` (testnets). Any other value is rejected at `/prepare`, and so is the other network's stake prefix (`stake` when `HYDRA_NETWORK` is 0, `stake_test` when it is 1); `/prepare/update` applies the same rules. |
| `votingWindow.open`   | ISO-8601 UTC    | **The timelock anchor.** Must be in the future when `/prepare` is called — the minting policy is locked at this slot.    |
| `votingWindow.close`  | ISO-8601 UTC    | Informational; enforced by the middleware, not the script.                                                               |

`calidus` and `addr` / `addr_test` are not voter identities. The pool ID
(`pool1...`) is always the SPO identity: an SPO voting with a calidus key
submits `voterId` as the pool and supplies the calidus key only as a signing
witness (`calidusDeclaration`).

Fields the middleware will overwrite:

- `namespace` — copied from the `namespace` request field.
- `merkleRoot` — computed as `blake2b_256` of the question leaves.
- `ballotIpfsCid` — the CID of the pinned ballot JSON. Set to `"self"` in the
  pinned copy to avoid a self-reference loop, then patched to the real CID in
  the cached copy.

---

## Questions

Every question has `questionId`, `question`, and `method`. The remaining fields
depend on `method`.

### `binary` and `single-choice`

Pick exactly one option.

```json
{
  "questionId": "q1",
  "question": "Approve the budget?",
  "method": "binary",
  "options": [
    {
      "label": "Yes",
      "value": 1
    },
    {
      "label": "No",
      "value": 0
    }
  ]
}
```

Voter submits `selection: [<one value>]`. To skip a question, the voter submits
`abstain: true` instead of `selection` (allowed unless the question sets
`requireAnswer: true`).

A `binary` or `single-choice` question may also carry a `threshold`, described
under [`threshold`](#threshold).

### `multi-choice`

Pick N of M.

```json
{
  "questionId": "q2",
  "question": "Which working groups should be funded?",
  "method": "multi-choice",
  "options": [
    {
      "label": "Research",
      "value": 1
    },
    {
      "label": "Tooling",
      "value": 2
    },
    {
      "label": "Outreach",
      "value": 3
    },
    {
      "label": "Education",
      "value": 4
    }
  ],
  "minSelections": 1,
  "maxSelections": 3
}
```

Voter submits `selection: [1, 3]`. Duplicates are rejected. Defaults:
`minSelections = 1`, `maxSelections = options.length`. `minSelections` must be
at least 1, and `maxSelections` must be at least `minSelections` and no more
than `options.length`.

### `range`

Submit a single integer on the `valueRange` grid. `min`, `max` and the optional
`step` (default 1) must be integers, `step` must be positive, and `max - min`
must be divisible by `step`.

```json
{
  "questionId": "q3",
  "question": "Rate the proposal (-5 to +5).",
  "method": "range",
  "valueRange": {
    "min": -5,
    "max": 5
  }
}
```

Voter submits `selection: [3]`. `options` is not required.

### `ranked`

Order options by preference. `rankCount` is required (a positive integer no
greater than `options.length`), and the voter submits exactly that many entries.
Position 0 = first preference. No duplicates.

```json
{
  "questionId": "q4",
  "question": "Rank these candidates.",
  "method": "ranked",
  "options": [
    {
      "label": "Alice",
      "value": 1
    },
    {
      "label": "Bob",
      "value": 2
    },
    {
      "label": "Carol",
      "value": 3
    }
  ],
  "rankCount": 3
}
```

Voter submits `selection: [2, 1, 3]` (Bob > Alice > Carol).

### `weighted`

Distribute a fixed budget across options. `budget` must be a positive integer
and `options` must be present. Weights must be non-negative integers that sum
**exactly** to `budget`.

```json
{
  "questionId": "q5",
  "question": "Allocate 100 points across programs.",
  "method": "weighted",
  "options": [
    {
      "label": "Research",
      "value": 1
    },
    {
      "label": "Tooling",
      "value": 2
    },
    {
      "label": "Outreach",
      "value": 3
    }
  ],
  "budget": 100
}
```

Voter submits
`selection: [{"option":1,"value":40},{"option":2,"value":35},{"option":3,"value":25}]`,
where `option` is an option value and `value` is the points allocated to it.

### `likert`

Rate every option on a discrete integer scale. `ratingRange` and a non-empty
`options` list are required. `min`, `max` and the optional `step` (default 1)
must be integers, `step` must be positive, `max` must be at least `min`, and
`max - min` must be divisible by `step`.

```json
{
  "questionId": "q6",
  "question": "Rate each program from 1 to 5.",
  "method": "likert",
  "options": [
    {
      "label": "Research",
      "value": 1
    },
    {
      "label": "Tooling",
      "value": 2
    },
    {
      "label": "Outreach",
      "value": 3
    }
  ],
  "ratingRange": {
    "min": 1,
    "max": 5
  }
}
```

Voter submits
`selection: [{"option":1,"value":4},{"option":2,"value":5},{"option":3,"value":2}]`,
where `option` is an option value and `value` is the rating given to it. There
is exactly one entry per option, with no duplicate options, and each `value`
is on the `ratingRange` grid.

### `yes-no-abstain`

Answer Yes, No or Abstain independently on each option. A non-empty `options`
list is required, with the usual unique non-negative integer values. A
`threshold` is optional.

```json
{
  "questionId": "q7",
  "question": "Approve each domain's budget?",
  "method": "yes-no-abstain",
  "options": [
    {
      "label": "Research",
      "value": 1
    },
    {
      "label": "Tooling",
      "value": 2
    }
  ],
  "threshold": {
    "numerator": 1,
    "denominator": 2
  }
}
```

Voter submits
`selection: [{"option":1,"value":1},{"option":2,"value":0}]`, where `option`
is an option value and `value` is the answer: `0` for No, `1` for Yes and `2`
for Abstain. The voter may leave options out; an omitted option counts as
neither Yes, No nor Abstain. A voter who wants to decline the whole question
submits `abstain: true` instead of `selection`. On a question with
`requireAnswer: true` both `abstain: true` and a `value` of `2` are refused.

The tally reports, for each declared option, the number of Yes, No and
explicit Abstain answers. A whole-question abstain is counted separately, in
the question's abstain count, and in the backend-shaped `tallies` it appears as
the `abstain` row. In that shape each option's row carries the Yes count, and
the full per-option counts are in the `yesNoAbstain` extension.

### `threshold`

`binary`, `single-choice` and `yes-no-abstain` questions may carry an optional
`threshold`, a fraction written as integers:

```json
{
  "threshold": {
    "numerator": 2,
    "denominator": 3
  }
}
```

`denominator` must be at least 1 and `numerator` must satisfy
`0 <= numerator < denominator`, so the fraction is below 1. The threshold is
meant to be compared against an option's share of those who took a side,
Abstain excluded, and passed when the share is strictly above the fraction.
The middleware checks only that the field is well formed and never evaluates
it; the tally carries raw counts and no verdict. The field is part of the
question's committed content like any other. Any other method that carries a
`threshold` is refused at `/prepare`.

---

## `roleWeighting`

Maps each role to how its votes are aggregated during tally:

```json
"roleWeighting": {
"drep": "CredentialBased", "pool": "StakeBased", "stake": "StakeBased"
}
```

Role keys are lowercase and only `drep`, `pool` and `stake` are accepted. The
earlier `DRep`, `SPO`, `Stakeholder` and `CC` keys are rejected at `/prepare`.

Allowed values per role:

| Role    | Allowed modes                                  |
|---------|------------------------------------------------|
| `drep`  | `CredentialBased`, `StakeBased`                |
| `pool`  | `CredentialBased`, `StakeBased`, `PledgeBased` |
| `stake` | `CredentialBased`, `StakeBased`                |

Only roles you intend to count need to be listed. Results are raw unweighted
counts — stake weighting is applied externally (intentional).

---

## Option values

- `value` is always a **non-negative integer**. Human labels live in `label`.
- Values must be unique within a question.
- Keep them stable — they end up in signed vote payloads and evidence files on
  IPFS. Changing a value after minting breaks verification.

---

## Complete minimal example

```json
{
  "specVersion": "0.3.0",
  "title": "Intersect Budget 2026",
  "description": "Approve or reject the constitutional budget.",
  "endEpoch": 512,
  "questions": [
    {
      "questionId": "approve",
      "question": "Approve the 2026 budget?",
      "method": "binary",
      "options": [
        {
          "label": "Yes",
          "value": 1
        },
        {
          "label": "No",
          "value": 0
        }
      ]
    }
  ],
  "roleWeighting": {
    "drep": "CredentialBased",
    "pool": "CredentialBased"
  },
  "ekklesia": {
    "votingAuthority": "addr_test1qzadmin...",
    "context": "hydra-head",
    "acceptedCredentials": [
      "drep",
      "pool"
    ],
    "votingWindow": {
      "open": "2026-05-01T00:00:00Z",
      "close": "2026-05-08T00:00:00Z"
    }
  }
}
```

Send this as `ballot` in the `POST /prepare` body:

```json
{
  "namespace": "vote.ekklesia.intersect.budget2026",
  "ballot": {
    /* the payload above */
  },
  "gasAmount": 3,
  "cip179": false
}
```

---

## Validation rules (enforced by `/vote`)

The middleware runs `validateSelections()` against the cached ballot:

- `questionId` must exist.
- `binary` / `single-choice`: exactly one `selection`; must be a known option
  value.
- `multi-choice`: respects `minSelections` (at least 1) / `maxSelections`; no
  duplicates; all values valid.
- `range`: exactly one value; on the `valueRange` grid.
- `ranked`: `selection.length === rankCount`; all values valid options; no
  duplicates.
- `weighted`: all options valid; no duplicate option entries; each `value` is a
  non-negative integer; the values sum to `budget`.
- `likert`: one `{option, value}` entry per option; no duplicate options; all
  options valid; each `value` an integer on the `ratingRange` grid.
- `yes-no-abstain`: a non-empty list of `{option, value}` entries; each option
  declared; no duplicate options; each `value` one of `0` (No), `1` (Yes) or
  `2` (Abstain). Options may be left out. A `value` of `2` is refused on a
  question with `requireAnswer: true`.
- Each entry in `votes[]` carries either `selection` or `abstain: true`, never both;
  abstaining is refused on a question with `requireAnswer: true`.

Selections that fail any of these return HTTP 400 with
`code: INVALID_VOTE`.

---

## Pitfalls

- **Timelock**: `votingWindow.open` **must** be in the future at `/prepare`
  time. It becomes `invalidHereafter` on the minting script — once that slot
  passes, nothing can mint or burn under this policy ever again.
- **Question ordering**: `questions[]` order determines leaf order in the
  content merkle tree. Reordering changes `merkleRoot` and breaks any
  pre-computed proofs.
- **Stringifying**: the content hash uses `JSON.stringify(question)`. Don't
  inject extra whitespace or key reordering into individual question objects
  before submission.
- **Namespace is in the request, not the payload**: pass `namespace` as a
  top-level request field on `/prepare`; the middleware writes it into
  `ekklesia.namespace` for you.
- **`options` with `range`**: omit `options` — `valueRange` defines the domain.
  If present, `options` must still have unique non-negative integer values.