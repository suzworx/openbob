# Bob box OTA (GitHub Releases spike)

`GET /v2/app/android?version_code=<installed>` offers the Bob box (`apps/android`) a newer app. The source is chosen
from the environment:

- **GitHub Releases** when any of `BOB_OTA_GITHUB_REPO`, `BOB_OTA_GITHUB_TAG` or `GITHUB_RELEASES_TOKEN` is set.
  A partial set answers 503 `releases_unavailable` (`not_configured`); it never falls back silently to Storage.
- **Supabase Storage** (`android-releases`) otherwise, as before.

Every answer on the check route carries `X-Bob-Control-Caps: update_unavailable,update_health`: this server's control
channel accepts the `unavailable` update phase (a check that could not run) and the post-install `health` key, and an
older server that sends no such header is told `failed` instead by the box, because its strict schema would refuse the
phase (`apps/android/.../ControlCodec.kt`).

## Health and the halt (row 27.1)

The box reports `update.health` after an install: `checking`, then `ok` (a welcome within 2 minutes and no new crash
for 10 minutes) or `failed` with a bounded `welcome_timeout` / `crash`. A failed report on the control socket marks the
installed build bad on the device's channel (`android-health.ts`); the journal gets `v2.app_release_health` once per
marker change, and a report identical to the last one per device costs no second write. The check route reads the
marker and answers **204** for a release at or below the halted code (`v2.app_release_halted`), so a bad build is not
offered again; a higher release supersedes it. The marker and the operator's last good pointer are in
`bob.android_release_health` (migration `20261205120000_android_release_health.sql`), behind the operator gate at
`GET|POST /api/operator/firmware/android[/halt]`. The box's report alone never clears a marker, never releases anything,
and never erases the operator's reason or pointer for the same code; it marks only the build it is actually running
(`current_version_code`, state `installed`). A clear keeps its code as a floor (`reason = 'cleared'`), so a stale failed
report for that code is ignored until the box reports a new `checking` window. A verdict is reported on every reconnect
while the control process holds it; after a control-process restart it is re-reported only while the install is under
20 minutes old, so a box that restarts and stays offline past about half an hour after the install is never marked
automatically. The roll-forward re-release is an operator/CI action (apps/android/README.md, "Roll forward after a bad
build").

## Environment

| Name | Meaning |
| --- | --- |
| `BOB_OTA_GITHUB_REPO` | `owner/repository`, for example `suzworx/Bob`. |
| `BOB_OTA_GITHUB_TAG` | The release tag. `{channel}` is replaced with the box's `dev` / `beta` / `stable` channel; without a placeholder every channel reads the same release. |
| `GITHUB_RELEASES_TOKEN` | A fine-grained token with **Contents: read** on that one repository. Read-only; never logged. |
| `BOB_PUBLIC_API_URL` | The absolute API origin for the five-minute fallback link. Set it behind a proxy that rewrites the request origin; without it the fallback validates and uses the request `Host` (never `X-Forwarded-Host`). An invalid value fails the fallback closed. |

The token lives in Doppler `bob/prod` with the rest of the server's secrets.

## The release

The GitHub release carries one APK asset:

- `bob-box-<version_code>-<version_name>.apk` (for example `bob-box-1462-0.2.0.apk`), or
- `bob-box-<version_name>.apk` when the release tag ends in the version code (for example tag `android-1462`).

GitHub's asset `digest` (`sha256:<hex>`) is the hash the box verifies. A release with no APK offers nothing (204); a
release without a digest, or with more than one ambiguous APK, is refused (`invalid_release`) rather than offered
unverifiable. The version code in the asset name must be the APK's real `versionCode`: the box compares the offered
code with the installed app and records it across the install, so a different value would offer the same build again.

## The link

1. The API reads the release by tag and asks the asset endpoint with `Accept: application/octet-stream` and the
   read-only token.
2. GitHub answers a short-lived signed redirect. The API returns that URL; the box downloads it with no auth.
3. If the redirect is unavailable (or not an allowed GitHub asset host), the API returns
   `GET /v2/app/android/download?token=<five-minute HMAC>`. That route streams the asset from GitHub with the token and
   needs no device auth: the short-lived link is the capability.

Neither route journals the token, an asset URL, the signed Location, the release notes or APK bytes. Sizes, ids,
reasons and statuses only; the JSON response is `Cache-Control: no-store`.

## The signing caveat

The Portal's installed app is currently debug-signed, so an on-device proof of this flow must offer a **debug-key**
release asset. The owner's release key belongs to the production-signed app; the box installs only an APK signed like
the Bob it runs (same-certificate check). The server route is identical for both.
