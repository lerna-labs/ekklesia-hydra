# Dependency overrides

`package.json` carries an `overrides` block that forces a resolved version for
a package this project doesn't depend on directly. Each entry is one of two
kinds. An **advisory-floor** entry exists only to keep a transitive package
above a version an advisory covers, so it is written as a caret range: a
routine `npm install` then picks up the next patch release without anyone
revising the manifest. An exact pin on this kind of entry is a defect, since
it goes stale again the moment a new advisory lands inside the version it is
frozen on. A **functional** entry exists because a version boundary changes
runtime behavior independent of any advisory, and stays an exact pin because
a caret range could resolve to a version that reintroduces the problem the
pin exists to avoid.

Before touching an entry, check whether the direct dependency that pulls the
package in question has since shipped a version that resolves to a patched
copy on its own; if it has, bumping that direct dependency is preferable to
carrying the override, since an override only rewrites this project's own
installed tree, not what a consumer of a published package resolves.

## Functional pins

### `libsodium-sumo`

`libsodium-sumo: 0.7.15` has no advisory behind it; it is a functional pin.
`@meshsdk/core` pulls in more than one version of `@meshsdk/core-cst`, and
those versions bundle two separate copies of `libsodium-wrappers-sumo`.
Loading both copies makes `_sodium_init()` fail with "libsodium was not
correctly initialized", which breaks `MeshWallet` signing. Pinning a single
resolved version through `overrides` keeps one copy of the library in the
tree and avoids the double-load. A caret range does not fix this: the failure
comes from two different versions coexisting, not from either version being
too old, so the pin has to stay exact until the tree only pulls one
`@meshsdk/core-cst` version on its own.

## Advisory-floor overrides

Every entry below exists only to clear an advisory in a transitive
dependency, and every one is a caret range for that reason.

### `postcss`

`^8.5.28`. Originally pinned exactly at `8.5.23` to fix GHSA-fxqj-rqcc-2cmp
(an arbitrary `.map` file read when no `from` option is set, pulled in via
`vite`), a ceiling of `<= 8.5.22`. An exact pin one patch above a former
ceiling has no margin: the next advisory in the same package needs a person
to notice and re-pin by hand before it is covered. The caret range picks up
`8.5.28`, the current release, and keeps picking up whatever patch follows it.

### `mongoose`

`^9.12.2`. Fixes GHSA-xfcm-rmv3-crmq and GHSA-25v4-hrwm-qj9f, both with ceiling
`>= 9.0.0, < 9.12.2`, pulled in transitively through
`@lerna-labs/ekklesia-helpers`. The lockfile resolves `9.13.2`, the current
release. The floor of `^9.11.4` before it came from GHSA-gg4r-jv3p-qx3c,
GHSA-8332-j7wj-wjw4, GHSA-6972-9mcm-vhwj and GHSA-wr5m-5jph-8m96, all with
ceiling `>= 9.0.0, < 9.11.4`. The earlier floor of `^9.10.1` came from
GHSA-664h-wqgq-64gw (prototype pollution in update casting), ceiling
`< 9.7.2`; the override before that was pinned exactly at `9.7.2` and was
converted to a caret range. A Dependabot pull request bumping the exact pin to
`9.8.1` was opened and then auto-closed unmerged under this project's policy
against automatic dependency pull requests, and the override was left
unchanged through three more minor releases.

### `path-to-regexp`

`^0.1.13`. Fixes GHSA-37ch-88jc-xwx2, a regular expression denial of service
triggered by multiple route parameters, ceiling `< 0.1.13`. Because the major
version is `0`, npm's caret rule locks the range to the `0.1.x` line only
(`^0.1.13` resolves `>= 0.1.13 < 0.2.0`), and `0.1.13` is currently the
newest release published in that line, so the caret and the exact pin
resolve identically today. The caret still picks up a future `0.1.14` on its
own if one is ever published, which the exact pin would not.

### `qs`

`^6.16.1`. Fixes GHSA-6pq8-jhm2-2vcw, a denial of service in `qs.stringify`
with `arrayFormat: 'comma'`, ceiling `>= 6.7.0, <= 6.16.0`. The earlier
floor of `^6.16.0` came from GHSA-x5fp-wj9c-mxmx, an array-limit bypass via
bracket-key comma parsing, ceiling `>= 6.14.2, <= 6.15.3`. The override
before that sat exactly on that ceiling at `6.15.3`, the last vulnerable
version, and was bumped to the exact version `6.16.0`. That `6.16.0` is also
the fixed version for an older, separate denial-of-service advisory,
GHSA-4mjr-xmp4-gh2g (`>= 2.2.5, < 6.16.0`). The override has been a caret
range since it was converted from the exact pin on 2026-09-21.

### `body-parser`

`^1.20.9`. Fixes GHSA-27r3-jxmh-p828, a denial of service from trailing
bytes after a compressed request body, ceiling `< 1.20.9`, pulled in via
`express`. The previous floor of `^1.20.6` came from GHSA-v422-hmwv-36x6, a
silently skipped size limit when an invalid `limit` value is supplied,
ceiling `< 1.20.6`; `1.20.9` is clear of both.

### `nanoid`

`^3.3.18`. Fixes GHSA-2v37-7h3g-55p8, an infinite loop on zero-size input in
a custom generator. Both packages that pull nanoid in, `@cardano-ogmios/client`
and `postcss`, load it with `require('nanoid')`. nanoid's own current release
is `6.0.1` and ships ESM only, so a `require()` call against it fails outright.
The caret range is written against the `3.x` line specifically (`^3.3.18`
resolves within `3.x`, never to `4.x`, `5.x`, or `6.x`) so a routine
reinstall stays on a version both consumers can load while still picking up
any future `3.x` patch release.

### Nested `js-yaml`, `ip-address`, `undici`

`@changesets/parse` pins `js-yaml` to `^4.3.2` and `read-yaml-file` pins it
to `^3.15.2`, fixing GHSA-2883-xcg3-v3hh (the `maxTotalMergeKeys` limit
does not bound CPU use for empty merge sources) in both of the two
`js-yaml` major lines this tree resolves; the earlier floors came from
GHSA-5p4m-2wfm-xmqj (quadratic CPU consumption on crafted input).
`ip-address` is pinned to `^10.7.4`, the patched release for
GHSA-rxp7-6hxx-x8q5 (`Address6` matches a zone identifier in quadratic time
before its length limit applies, so one long string can stall the process);
the earlier floors came from GHSA-j6r3-76f7-8jcv (`isInSubnet()` and
`isHostInSubnet()` compare IPv4 and IPv6 addresses as one address space, so an
allowlist check can admit an address outside its range), GHSA-h3mg-xc3c-68pw
(`Address6` builds a parse diagnostic with no length bound, so one long string
can stall or crash the process), GHSA-2vr4-cq9g-pvrc (an unclassified NAT64
local-use range that lets a crafted address slip past validation) and
GHSA-mwp4-54f8-5fhr (an octal/decimal parsing mismatch).
`undici` is pinned to `^6.29.1`, the patched release for
GHSA-xjj6-f33q-929c (a denial of service from an unhandled error) and
GHSA-4qv8-2p9j-2685 (unbounded memory use); the earlier floors came from
GHSA-3wwx-pv8p-q78v (a WebSocket permessage-deflate denial of service) and a
set of WebSocket denial-of-service issues (GHSA-vxpw-j846-p89q,
GHSA-vrm6-8vpv-qv8q, GHSA-v9p9-hfj2-hcw8). All three
are caret ranges; each still resolves clear of every advisory against it.
