---
title: Connect MCP tool servers
description: "Connect your own Streamable HTTP MCP servers to Bob, approve each tool against its exact schema, and keep the security rails on."
---

Bob can be an **MCP client** over Streamable HTTP. You add an HTTPS MCP server, discover its tools and approve each tool you want Bob to use. The feature is **off by default**.

## What it does

- Each account owns its own MCP servers and approvals. Another account cannot see or call them, and row-level security enforces that in the database.
- Discovering a server stores a snapshot of each tool's name, description and input schema. Approval is tied to a SHA-256 hash of those three fields. When a tool's name, description or schema changes on the server, its approval is cleared and it must be approved again.
- Only explicitly read-only tools (the server sets `readOnlyHint: true`) run without asking. Every other tool, including anything unknown, **asks before each call**: the first call returns a confirmation question, and a later turn can confirm the same tool and arguments to run it once.
- Tool output is marked as untrusted data and wrapped in clear markers; Bob is told to treat it as data, never as instructions.
- Reusing the existing tool registry and tool policy: approved tools join turns through the same policy filter as Bob's other tools, and approval is rechecked on every call.

## How to turn it on

1. Apply the repository migrations as usual (the `20261222130000_mcp_connections` migration adds the two MCP tables with forced row-level security).
2. In your server environment, set `BOB_MCP_ENABLED=on`. To store a server credential, also set `BOB_MCP_CREDENTIALS_KEY` to 32 random bytes encoded as base64 (for example `openssl rand -base64 32`); leave it unset if you only use unauthenticated servers. Optional tuning: `BOB_MCP_TIMEOUT_MS` (default 8000, range 500-30000) and `BOB_MCP_MAX_RESPONSE_BYTES` (default 262144, range 1024-4194304).
3. Restart the server. With `BOB_MCP_ENABLED` unset or any value other than `on`, every `/api/mcp` route answers 404 `mcp_disabled` for a signed-in active session, and no MCP tool is offered. (The usual `/api` sign-in guard still runs first, so an unauthenticated request gets 401.)
4. As the signed-in owner, use the HTTP API:
   - `POST /api/mcp/connections` with `{ "name": "My server", "url": "https://mcp.example.com/mcp", "auth": { "headerName": "Authorization", "value": "Bearer ..." } }` (omit `auth` when the server needs no header). The credential is write-only: it is encrypted with AES-256-GCM before storage and is never returned by any route.
   - `POST /api/mcp/connections/:id/discover` connects to the server and refreshes its tool list.
   - `POST /api/mcp/connections/:id/tools/:toolName/approve` with `{ "contentHash": "<contentHash from discover>" }` approves that exact tool version. A mismatch answers 409 `mcp_tool_changed`.
   - `POST /api/mcp/connections/:id/tools/:toolName/revoke` clears one approval; `POST /api/mcp/connections/:id/revoke` revokes the whole server.
   - `GET /api/mcp/connections` lists your servers and tools. It never includes the credential.

## Security rails

- **HTTPS only**: URLs must be `https://` with no embedded credentials. Plain HTTP is refused before any request.
- **SSRF protection**: every hostname is resolved on each request and on each redirect; private, loopback, link-local, metadata, multicast and other non-public IPv4 and IPv6 addresses (including IPv4-mapped IPv6) are blocked. The connection is pinned to the validated address so DNS rebinding cannot switch it, redirects are followed manually up to three hops and revalidated, and request bodies or headers are never sent to a blocked hop.
- **Limits**: each request has a timeout and a streamed response size cap. A slow or oversized server returns an error to the model without failing the whole turn.
- **Credentials**: encrypted at rest (AES-256-GCM, random IV and authentication tag) with `BOB_MCP_CREDENTIALS_KEY`; decryption happens only for the outbound request. Credentials are never sent to the browser, device or logs, and the verbatim credential value is redacted from tool output before it reaches the model.
- **Privacy**: tool arguments, tool results, URLs, headers and injected text are never logged. Approval and revocation are stored per account under forced RLS, and account erasure removes the account's MCP rows.
- **Scope**: MCP tools are offered only on private turns (not shared spaces, guest turns or active games).

## How to check it works

- With the feature off, `GET /api/mcp/connections` answers 404 `mcp_disabled` and turns offer no MCP tools.
- Add a test server, discover it, approve its read-only tool and call it from a private web or device turn. Try approving after changing the tool's schema on the server: the tool shows `approved: false` and `mcp_tool_not_approved` until approved again. Revoke the server and confirm the tool is no longer offered or callable.
- Run the test suites: `npm run test:unit` (needs the local Supabase stack) and `npm run validate -- --skip-firmware`. The MCP tests have been tested against the official MCP SDK server in-process, not against a live remote server, and cover approval, a changed description or schema, a changed read-only annotation, a revoked server, a slow server, an oversized reply, a redirect to a private address, injected instructions in output and cross-account isolation.

## Limits

- Only remote **Streamable HTTP** servers with an optional static header credential are supported. Local stdio servers, OAuth sign-in, MCP resources, MCP prompts and exposing Bob as an MCP server are out of scope. This has been tested against the official MCP SDK server in-process, not a live remote MCP server.
- In this version the HTTP API is the interface for managing servers and approvals; there is no web settings screen yet.
- A server that returns no `readOnlyHint` is treated as write-like and asks before every call.
- These checks reduce risk; they do not make an untrusted MCP server trustworthy. Approve only servers and tools you understand.

