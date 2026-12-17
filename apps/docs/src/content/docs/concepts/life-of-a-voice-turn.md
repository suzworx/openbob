---
title: Life of a voice turn
description: "From the button press to the saved conversation: every stage of a device voice turn."
---

A **turn** is one exchange: what you said or typed, then Bob's reply. This page follows a device voice turn
from the button press to the saved conversation. The entry point is
`apps/api/src/workflows/workflow-voice-turn.ts`; the stages are in `apps/api/src/voice/turn/`, and the parts
shared with the web chat turn are in `apps/api/src/turn/`.

## The whole turn

```mermaid
sequenceDiagram
    participant D as Device
    participant S as Session (voice/session.ts)
    participant P as Turn pipeline
    participant STT as Gateway STT
    participant AI as Agent (@bob/ai)
    participant TTS as Gateway TTS
    participant DB as Postgres

    D->>S: turn_start { turn_ref }
    Note over S: stage = capturing<br/>memory prep can start early
    loop every 10 ms of audio
        D->>S: BOB2 audio_up frame (PCM16, 16 kHz, mono)
    end
    D->>S: turn_end { turn_ref, seq }
    S-->>D: status { stage: thinking }
    S->>P: run the turn
    P->>STT: transcribe the captured audio
    STT-->>P: transcript
    P->>DB: load history + retrieve memories
    P->>AI: generate the reply (tools may run)
    AI-->>P: reply text, sentence by sentence
    P->>TTS: synthesize speech
    TTS-->>P: MP3 or PCM audio
    P-->>D: reply_text, playback_start
    loop downlink
        P-->>D: BOB2 audio_down frames
    end
    P-->>D: playback_end, status { stage: idle }
    P->>DB: save the turn (persistDeviceTurn)
    P-->>P: queue memory extraction, record metrics
```

## Stage by stage

| # | Stage | Code | What happens |
| --- | --- | --- | --- |
| 1 | Capture | `voice/session.ts`, `voice/turn/uplink.ts` | `turn_start` moves the session to `capturing`. Audio arrives as 10 ms PCM16 frames. Uplink is capped at 1 MB (`QUEUE_FULL` beyond it) |
| 2 | Early prep | `turn/early-prep.ts`, `turn/device-prep.ts` | Memory and context preparation can start at `turn_start`, so it overlaps your speech |
| 3 | Speech-to-text | `voice/turn/transcribe.ts`, `voice/turn/stream-stt.ts` | Empty, too-short or silent audio skips STT. Otherwise the audio is transcribed. With `BOB_STT_STREAMING=1` the server transcribes while you talk |
| 4 | Context | `voice/turn/context.ts`, `memory/retrieval.ts` | History plus a sanitized `[BOB MEMORY …]` system block, retrieved under a hard timeout |
| 5 | Agent | `voice/turn/generate.ts`, `turn/device-agent.ts`, `turn/tool-wiring.ts` | The agent runs with the tools allowed for this turn. An MP3 device hears each sentence as the agent writes it |
| 6 | Text-to-speech and playback | `voice/turn/playback.ts`, `voice/audio/` | Speech is synthesized and streamed as `audio_down` frames, bracketed by `playback_start` and `playback_end` |
| 7 | Persist | `voice/turn/persist.ts`, `voice/cardputer-conversation.ts` | One `persistDeviceTurn` saves the turn, as a private or a shared-space turn depending on the conversation's space kind |
| 8 | After the turn | `voice/turn/metrics.ts`, `memory/extract-queue.ts` | Per-stage timings go to `bob.turn_metrics` and the journal; memory extraction runs in the background |

## Making it fast

- **Sentence streaming:** an MP3 device starts playing the first sentence while the agent is still writing
  the rest.
- **Streaming STT** (opt-in, `BOB_STT_STREAMING=1`): the transcript is ready about when you stop talking. Any
  error or empty stream falls back to batch STT on the buffered audio.
- **Server end of turn:** with streaming STT, the server can decide you have finished from the hypothesis
  and trailing silence (`voice/turn/end-of-turn.ts`) and tell a capable device with `end_of_turn`.
- **Speculative reply:** at the server's end of turn the model can start on the stable hypothesis
  (`voice/turn/speculate.ts`). A matching final transcript commits it; anything else discards it.
- **STT hedging:** if the main STT model has not answered after `BOB_STT_HEDGE_MS` (2500 ms by default), the
  same audio goes to `BOB_STT_BACKUP_MODEL`; the first success wins.
- **Early prep:** memory retrieval and history loading start at `turn_start`, not after STT.

## Measured numbers

The repository has no end-to-end latency budget. These are the numbers it does record, each with its source;
measure your own deployment with `npm run turn:timeline`.

| What | Number | Source |
| --- | --- | --- |
| A whole turn (STT + agent + TTS) | 2 to 4 s typical | `apps/api/README.md` |
| Server end of turn, with streaming STT | about 300 ms after you stop talking | `apps/api/src/voice/turn/end-of-turn.ts` |
| Memory retrieval | 380 to 750 ms typical; embedding p95 1162 ms; hard timeout 2500 ms | `.env.example` (`BOB_MEMORY_RETRIEVAL_TIMEOUT_MS`) |
| First spoken sentence from the default TTS voice | p50 about 0.75 s | `.env.example` (`BOB_TTS_TIMEOUT_MS`) |
| STT hedge to the backup model | after 2500 ms | `BOB_STT_HEDGE_MS` default |

## Cancel, failure and what gets saved

- **Cancel** (`cancel` from the device) aborts the turn through one `AbortSignal` that reaches STT, the agent,
  TTS and the stream. If playback had started, the device still gets `playback_end`. A reply cut short is
  saved truncated and marked `interrupted`.
- **STT failure** fails the turn and saves nothing. A clip the provider rejects becomes an empty turn.
- **TTS failure** before any audio played fails the turn with `INTERNAL`; the reply text is still saved with
  zero heard characters. A TTS failure after audio started is a "speech cut": playback ends and the turn
  completes.
- **Agent failure** after text streamed saves the streamed text, cut to what was heard.

## The web chat turn

The web chat turn (`apps/api/src/workflows/workflow-web-chat-turn.ts`) shares the prep, the tool wiring
and the agent build in `apps/api/src/turn/` with the device turn. It streams the reply as an AI SDK UI
message stream over `POST /api/chat`, and saves it in the same transaction as the conversation's active
pointer. See [Web app](/guides/web-app/).

## Background loops

Besides turns, the server runs:

1. the **outbox worker** (`platform/outbox/worker.ts`), which delivers queued side effects such as email,
   and the **reminder fan-out**, which ticks every 60 seconds and rings devices;
2. the **device timer scheduler** (`timers/scheduler.ts`);
3. the **memory extraction worker** (`memory/extract-queue.ts`).

The outbox is transactional: a row is enqueued in the same transaction as the change it reports, and an
effect key makes each side effect happen at most once.
