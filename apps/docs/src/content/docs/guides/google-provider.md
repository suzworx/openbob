---
title: Use Gemini or Vertex AI directly
description: "Send the chat model straight to the Gemini API or Vertex AI instead of the AI Gateway, keeping every other role on the Gateway."
---

By default every model call goes through the Vercel AI Gateway (`BOB_CHAT_PROVIDER=gateway`).
This optional provider sends the **chat model only** direct to Google:

- `google` — the Gemini API with an API key (`GEMINI_API_KEY`).
- `vertex` — Vertex AI with Application Default Credentials (ADC), a project and a location.

Speech (STT and TTS), memory embeddings, the eval judge, memory gate and picture vetting always
stay on the AI Gateway. Memory extraction, the memory judge and routine summaries follow the chat
model unless `BOB_MEMORY_EXTRACT_MODEL` is set, which puts them back on the Gateway. This split is
journaled at boot as `v2.chat_provider`, so it is never a silent mix.

## Turn it on

Set the variables in the repo-root `.env` (template: `.env.example`) and restart. `BOB_CHAT_MODEL`
must be a Gemini model id, bare or `google/` prefixed.

Direct Gemini API:

```bash
BOB_CHAT_PROVIDER=google
BOB_CHAT_MODEL=gemini-3.5-flash-lite
GEMINI_API_KEY=<your-key>
```

Vertex AI (ADC from `GOOGLE_APPLICATION_CREDENTIALS`, `gcloud auth application-default login`, or
the metadata server on Google Cloud):

```bash
BOB_CHAT_PROVIDER=vertex
BOB_CHAT_MODEL=gemini-3.5-flash-lite
GOOGLE_VERTEX_PROJECT=your-project-id
GOOGLE_VERTEX_LOCATION=global
# GOOGLE_APPLICATION_CREDENTIALS=/path/to/adc.json   # optional; ambient ADC works unset
```

`gemini-3.5-flash-lite` is a current stable Flash model on both the Gemini API and Vertex AI
([Gemini API deprecations](https://ai.google.dev/gemini-api/docs/deprecations) and
[Vertex AI model versions](https://cloud.google.com/vertex-ai/generative-ai/docs/learn/model-versions),
read 2026-12-22; `gemini-2.5-flash` is retired or routed). Any Gemini model id works; pick one
still served on both APIs, and set `GOOGLE_VERTEX_LOCATION` to a location the model lists on its
Vertex AI page (`gemini-3.5-flash-lite` lists `global`, `us`, `eu` and `asia-south1`).

Leave `GOOGLE_VERTEX_API_KEY` unset: Vertex uses ADC, not Express Mode API keys. Set only the
variables for the chosen provider. Missing or partial configuration refuses to boot with
`v2.chat_provider_error` naming the variable to fix; the message and journal never include a key,
URL, or credential value. An unknown `BOB_CHAT_PROVIDER` is refused the same way.

## Check it works

- Start the server (`npm run dev`): the boot journal carries `v2.chat_provider` with the provider,
  resolved model and the roles that stay on the Gateway, and debug mode logs the same under
  `server.config`.
- Send one chat turn; the reply streams from the configured provider. A bad key or quota returns a
  normal upstream error (the turn still fails cleanly, and 401/429 keep their status).
- The offline suite drives the real AI SDK packages against a local fake of the Google endpoints:
  `npx vitest run --config ../../vitest.config.ts tests/chat-provider.test.ts` from `apps/ai`.

## Limits

- Chat model only. Speech, embeddings, eval judge, memory gate and picture vetting require
  `AI_GATEWAY_API_KEY`; the direct provider does not replace the Gateway for them.
- Prompt caching is Gemini's implicit cache (the byte-stable instructions and context layout still
  apply); `BOB_GATEWAY_ORDER` and the OpenAI `promptCacheKey` are Gateway-only and are not sent to a
  direct provider. Gemini 2.5 non-`-pro` models get `thinkingConfig.thinkingBudget = 0`; Gemini 3
  and later models use the lowest supported `thinkingConfig.thinkingLevel` (`minimal` through
  Gemini 3.6, `low` from Gemini 3.7 and Gemini 4) because the newer family rejects the legacy
  budget. `-pro` models keep their defaults.
- Vertex checks only the local shape of `GOOGLE_APPLICATION_CREDENTIALS` at boot (readable JSON
  object); credentials valid for Google are verified by Google on the first request.
- `BOB_GOOGLE_BASE_URL` and `BOB_VERTEX_BASE_URL` are undocumented seams for tests against a local
  fake; leave them unset in production. For self-hosted OpenAI-compatible servers (NIM, vLLM,
  TensorRT-LLM), see [Use a self-hosted model server](/guides/self-hosted-models/).
