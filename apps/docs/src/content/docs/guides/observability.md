---
title: Observe and debug
description: "Send OpenBob's traces, logs and metrics to any OpenTelemetry backend, read the server journal, and debug a voice turn."
---

OpenBob emits three signals and names no vendor in its logging or telemetry code. The standard `OTEL_*`
environment variables decide where they go.

| Signal | Shape | Where it lands |
| --- | --- | --- |
| Traces | OTLP spans: one trace per agent turn, HTTP request, UI action or workflow | Any OTLP backend |
| Logs | The **journal**: JSON lines on stdout with `level`, `message`, `trace_id`, `span_id` and the event's fields | Your platform's log explorer, or a collector |
| Metrics | OpenTelemetry instruments (counters for 0/1 outcomes, histograms for timings, a gauge for connected devices) | Any OTLP metrics backend |

Traces and logs join on the trace id: every journal line written inside a span carries its `trace_id`.

## Send telemetry to a backend

```bash
# .env
OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp.example.com
OTEL_EXPORTER_OTLP_HEADERS=<auth header for your backend>   # a secret
OTEL_SERVICE_NAME=bob
```

- Tracing starts only when an OTLP endpoint is set and `OTEL_TRACES_EXPORTER` is not `none`.
- `OTEL_METRICS_EXPORTER=none` turns metrics off.
- To send to several backends, run an [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) in
  front. The app supports one optional extra destination of its own (`BOB_OTLP_EXTRA_*`).
- Export failures are reported once per kind as `v2.telemetry_export_failed`.

## Privacy by default

Every span passes one scrub: an attribute allowlist, exception payloads removed. By default a trace carries
**metadata only**: model id, latency, token counts, tool names (never arguments), finish reason and error
class. No prompt, transcript, reply text or tool argument leaves the machine.

| Switch | Effect |
| --- | --- |
| `BOB_TRACE_PAYLOAD=1` | Puts prompts and replies into spans. Development only: with `BOB_PRODUCTION=1` the server refuses to boot |
| `BOB_DEBUG=1` | Writes a second, local debug log with transcripts and prompts (`data/v2-debug.log`). Never share it |

## The journal

The server journal (`v2.*` events) is written to stdout and to `data/v2-journal.log`. It never carries audio,
transcripts, agent text, credentials, URLs or prompts. A healthy device turn reads like this:

| Server journal | Meaning |
| --- | --- |
| `v2.turn_started` | Push-to-talk opened a turn |
| `v2.audio_up` (one per 10 ms frame) | Microphone audio arriving |
| `v2.turn_ended` | Button released |
| `v2.turn_stage_stt_completed` → `v2.turn_stage_agent_completed` → `v2.turn_stage_tts_completed` | Transcript, reply, speech |
| `v2.downlink_started` | The reply starts streaming |
| `v2.turn_completed` | Done, with the number of reply frames |

The full catalogue of events and fields is the repository's `docs/log-reference.md`.

## Debug one turn

1. Reproduce it with the device and server logs side by side: `npm run monitor`.
2. Draw the turn's timing waterfall:

   ```bash
   npm run turn:timeline -- latest
   ```

   It writes `data/turn-timeline/<conversation_id>.html` with recording, end-of-turn, speech-to-text,
   memory retrieval, the model (with steps and tools), speech generation and Bob speaking, on one clock.
3. If the journal cannot explain it (wrong language, a reply too long for speech), rerun under
   `npm run dev:debug -- --once` and read `data/v2-debug.log`.

## Common symptoms

| Symptom in the logs | Likely cause |
| --- | --- |
| Repeated `socket_closed` → `socket_connected` on the device | Server down or restarting; the device reconnects by itself |
| `socket_closed` → `socket_retry` | Server unreachable: wrong host, firewall, or server not running |
| `v2.turn_failed` with `kind=upstream_error` | A model or speech provider error; read `error_name` |
| `v2.turn_stt_rejected` | The STT provider refused the clip; the device hears "I did not hear anything" |
| `v2.error code=SEQUENCE_GAP` | Frame or message ordering violated: a firmware and server version mismatch |
| Device `turn_tap_ignored` | GO was tapped, not held; no turn reached the server |
| Device `playback_overflow` | The device's reply buffer filled and frames were dropped |

## Turn metrics in the database

Each turn's per-stage timings are also saved to `bob.turn_metrics` (`apps/api/src/platform/observability/turn-metrics.ts`).
Where to start when a turn is slow: [Life of a voice turn](/concepts/life-of-a-voice-turn/#measured-numbers).
