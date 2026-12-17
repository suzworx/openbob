---
title: Connect Google Workspace
description: "Configure the optional Gmail and Google Calendar integration: the four server variables, the OAuth bridge, consent and what Bob can then do."
---

:::caution[Pilot]
The Google integration is optional and is documented in the repository as a pilot: it works with a Google
Cloud project in External Testing and a few test users. Gmail read and compose scopes are *restricted*
scopes, so a public deployment needs Google's OAuth verification first.
:::

## How it works

```mermaid
sequenceDiagram
    participant B as Browser
    participant API as API server
    participant Br as OAuth bridge
    participant G as Google

    B->>API: POST /api/google-accounts/authorize {capabilities}
    API->>API: store a 10-minute attempt (hashed state)
    API->>Br: request a consent URL (shared secret)
    API-->>B: consent URL
    B->>G: consent screen
    G-->>B: back to /integrations?state=…
    B->>API: POST /api/google-accounts/callback {state}
    API->>Br: fetch the token for this subject
    API->>API: verify audience, expiry, identity and email
    API-->>B: account connected
```

The API server owns linking, permission checks and the Google operations. The OAuth step itself runs
through a small, separately deployed bridge endpoint that the server calls with a shared secret. Tokens stay
server-side: they never reach the browser, the model, a device or the logs.

## Configure

Set all four variables together on the API server. With none of them set the integration stays dormant;
with only some, the server refuses to start.

| Variable | Value |
| --- | --- |
| `BOB_GOOGLE_BRIDGE_URL` | Full HTTPS URL of the bridge endpoint, with no query or credentials |
| `BOB_GOOGLE_BRIDGE_SECRET` | A random base64url secret of at least 32 characters, per environment |
| `BOB_GOOGLE_CLIENT_ID` | Your Google web client id, checked against the token audience |
| `BOB_GOOGLE_CALLBACK_URLS` | Comma-separated exact HTTPS return URLs, one per origin (for example `https://<your-host>/integrations`) |

The bridge needs the matching `GOOGLE_CONNECT_BRIDGE_SECRET` and `GOOGLE_CONNECT_CALLBACK_URLS`. Apply the
database migrations before deploying code that reads their columns, deploy the bridge before enabling its
caller, then set the variables.

In Google Cloud: create a project in External Testing, enable the Gmail and Calendar APIs, add your test
users, and set the authorized redirect URI the bridge documents.

## Connect an account

In the web app open **Integrations**, choose the capabilities and connect. Capabilities are requested
separately:

| Capability | Google scopes |
| --- | --- |
| `calendar.read` | `calendar.calendarlist.readonly`, `calendar.events.readonly` |
| `calendar.write` | calendar listing and `calendar.events` |
| `gmail.read` | `gmail.readonly` |
| `gmail.draft` | `gmail.readonly` and `gmail.compose` |

You can connect more than one Google account, name them, pick a default, choose which calendars appear in
your agenda, and disconnect any of them. Reconnecting must verify the same Google identity.

## What Bob can do

Once connected, Bob gets the Google tools in **private conversations only**, on the web and on a device.
Each call re-checks the account's ownership and current scopes. The tool list is in
[Agent tools](/reference/agent-tools/#google). Selected Google calendars also appear next to native events
in the agenda.

Turns that read Google content are excluded from automatic memory extraction.

The full engineering notes, including scopes and release evidence, are in the repository's
`docs/google-connect.md`.
