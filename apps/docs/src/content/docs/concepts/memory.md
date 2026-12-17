---
title: Memory
description: "How Bob remembers across conversations: background extraction, hybrid retrieval, and the private-space rule."
---

Bob remembers facts and action items across conversations. Memory lives in `bob.memories` and
`bob.action_items`, behind forced row-level security, and **only in your private space**.

## The two halves

```mermaid
sequenceDiagram
    participant T as Turn (device or web)
    participant W as Extraction worker
    participant DB as Postgres
    participant E as Embedder (AI Gateway)
    participant A as Agent

    T->>DB: save the user and assistant messages
    T->>W: enqueue(account) — debounced, off the reply path
    W->>DB: list turns not yet extracted
    W->>E: embed the user's text
    W->>DB: find similar memories (hybrid search)
    W->>W: extractor decides add / update / supersede / noop
    W->>DB: apply the operations, mark the turn extracted

    Note over T,A: a later turn
    T->>E: embed the new question (overlaps loading history)
    T->>DB: match_memories + action items due soon
    T->>A: agent with a [BOB MEMORY …] system block and memory tools
```

### Extraction (after a turn)

- Runs in a background worker, debounced per account (`apps/api/src/memory/extract.ts`, the extractor in
  `apps/ai/src/memory-extractor.ts`).
- Compares the new turn with similar existing memories and emits operations: **add**, **update**,
  **supersede** or **noop**.
- A prefilter skips greetings, thanks and control turns (`BOB_MEMORY_PREFILTER_ENFORCE=1`, the default).
- An optional evaluation gate (`BOB_MEMORY_GATE`) can score each turn first. It is off by default because it
  sends the turn text to another model.

### Retrieval (at the start of a turn)

- `bob.match_memories` is a `SECURITY INVOKER` SQL function: full-text search plus HNSW vector search, merged
  with reciprocal rank fusion and a recency boost.
- It runs under a hard timeout, `BOB_MEMORY_RETRIEVAL_TIMEOUT_MS` (2500 ms in the template). If the embedding
  times out, retrieval degrades to full-text plus recency instead of failing the turn.
- The result becomes a sanitized, delimited `[BOB MEMORY …]` **system** section, never a user message. The
  instructions tell the agent not to read it aloud.

### Memory tools

When memory is on, the agent also gets `remember`, `forget`, `list_actions` and `complete_action`
(`apps/ai/src/memory-tools.ts`, callbacks in `apps/api/src/memory/callbacks.ts`). A memory written by
`remember` is embedded at write time, because a row without a vector is invisible to semantic search.

## The private-space rule

Personal memory belongs to the private space. `allowsPersonalMemory(spaceKind)` lets only `private`
conversations read or feed it:

- a device or web turn in a pair or group space gets no memory block, no memory tools and no extraction;
- the worker checks again and marks such a turn done with no operations (`v2.memory_skipped`);
- an `@bob` invocation in a thread passes an explicit empty memory tool set.

## When memory is unavailable

If the database predates the memory migration, or the AI is stubbed, `memoryAvailable()` returns false and the
turn runs exactly as it would without memory. Retrieval and extraction failures never delay or fail a reply.

## Managing memories

The web app's **Memory** page lists, edits and deletes memories (`/api/memories`) and action items
(`/api/action-items`). A memory can also be promoted to a shared space on purpose
(`POST /api/memories/:id/promote`).
