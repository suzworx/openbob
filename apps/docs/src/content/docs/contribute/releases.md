---
title: Releases
description: "How OpenBob versions are derived from conventional commits, and the current release state."
---

The release process is documented in the repository's `docs/release.md`.

## Versions

Versions follow [SemVer](https://semver.org/). The next version is derived from the conventional commits
since the last `vX.Y.Z` tag; the highest bump wins:

| Commit | Bump |
| --- | --- |
| `type!:` or a `BREAKING CHANGE:` body | major (minor while the major version is 0) |
| `feat:` | minor |
| `fix:`, `perf:`, `refactor:`, `docs:`, `revert:` | patch |
| `chore:`, `test:`, `ci:`, `style:`, `build:` | none |

With no tag, the first release is `0.1.0`, the version in the root `package.json`.

## How a release is cut

The `release` job in `.github/workflows/ci.yml` runs when a push to `main` passes CI: it computes the next
version, generates notes from the commits and creates a GitHub Release with the firmware binary attached. CI
never pushes commits back. Because the pull request title drives the bump, it must be a conventional commit
(the `pr-title` check).

## Current state

The public repository has no GitHub Releases yet, so there is no downloadable firmware. Until there is:

- follow the [commit history](https://github.com/suzworx/openbob/commits/main) for what changed;
- build firmware from source ([Flash from source](/hardware/flash-from-source/));
- run `npm run validate` locally before every pull request; `npm run attest` publishes a local pass as a
  commit status so CI can skip the repeat run.

`npm run release:check` runs the pre-release checks locally.
