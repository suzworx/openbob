---
title: Choose models and voices
description: "Change the chat, speech-to-text, text-to-speech and embedding models, and tune speech timeouts and fallbacks."
---

By default every model call goes through the [Vercel AI Gateway](https://vercel.com/ai-gateway) with one key,
`AI_GATEWAY_API_KEY`. Models are named `provider/model`, so switching provider is a change of one variable,
not of code. The optional [direct Gemini or Vertex AI provider](/guides/google-provider/) or
[self-hosted OpenAI-compatible server](/guides/self-hosted-models/) (NIM, vLLM, TensorRT-LLM) can serve the
chat model only; speech, embeddings, the judges, memory gate and picture vetting stay on the Gateway.
All variables live in the root `.env` (template: `.env.example`); never put them in browser or
device files.

## Defaults

| Role | Variable | Code default |
| --- | --- | --- |
| Chat (the agent) | `BOB_CHAT_MODEL` | `openai/gpt-4o` |
| Speech to text | `BOB_STT_MODEL` | `fish-audio/transcribe-1` |
| STT backup (hedged) | `BOB_STT_BACKUP_MODEL` | `openai/gpt-4o-mini-transcribe` |
| Streaming STT (opt-in) | `BOB_STT_STREAMING_MODEL` | `microsoft/mai-transcribe-2-streaming` |
| Text to speech | `BOB_TTS_MODEL` / `BOB_TTS_VOICE` | `microsoft/mai-voice-2.1-flash` / `en-US-Harper` |
| Embeddings (memory) | fixed in `apps/ai/src/embeddings.ts` | `openai/text-embedding-3-small` |
| Memory extraction | `BOB_MEMORY_EXTRACT_MODEL` | empty: follows `BOB_CHAT_MODEL` |
| Eval judge | `BOB_EVAL_JUDGE_MODEL` | empty: follows `BOB_CHAT_MODEL` |

The `.env.example` file explains each choice, including bake-off results for the speech defaults.

## Change the chat model

```bash
# .env
BOB_CHAT_MODEL=google/gemini-3.5-flash-lite
```

Restart the server. `npm run dev:debug` logs the model and tool registry at start-up (`logAgentConfig`).
Before switching for real, run the evals against the new model ([Run the evals](/guides/evals/)): they
check the reply rules the device depends on and whether the agent calls the right tools.

## Speech to text

- **Language.** `BOB_STT_LANGUAGE=en` pins the language. Unpinned, short noisy clips are misdetected often
  enough that replies come back in the wrong language. Set `auto` to auto-detect.
- **Hedging.** If `BOB_STT_MODEL` has not answered after `BOB_STT_HEDGE_MS` (2500 ms), the same audio also
  goes to `BOB_STT_BACKUP_MODEL`; the first success wins and the other is aborted. `0` turns hedging off.
- **Streaming.** `BOB_STT_STREAMING=1` transcribes device speech while you talk; any error or empty stream
  falls back to batch STT on the buffered audio. Off by default.
- **Timeouts.** `BOB_STT_TIMEOUT_MS` (8000 ms).
- The batch STT model decodes wav, mp3, m4a and ogg, but not webm.

## Text to speech

- `BOB_TTS_MODEL` and `BOB_TTS_VOICE` choose the voice for every client, so the device and the web sound the
  same.
- `BOB_MAX_TTS_CHARS` (700) caps the spoken text at a sentence boundary. The agent's voice reply rules aim
  under that.
- `BOB_TTS_TIMEOUT_MS` (8000 ms) bounds each call.
- `BOB_TTS_CACHE=on` caches short results (up to 200 characters) in memory for an hour, useful for repeated
  phrases such as reminders sent to several devices.

## Run without a provider

| Variable | Effect |
| --- | --- |
| `BOB_AI_STUB=1` (or `dev:offline --stub-ai`) | Stubs the AI; Bob replies "System test response" |
| `BOB_SYSTEM_TEST=1` | Stubs the agent and STT for keyless system tests |
| `BOB_SYSTEM_TEST_REAL_TTS=1` | Keeps TTS real inside system-test mode |

All speech and model variables, with their comments, are in the generated
[Configuration reference](/reference/configuration/#models-and-speech).
