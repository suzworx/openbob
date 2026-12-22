---
title: Measure token latency and throughput
description: "Record time to first token, inter-chunk gaps and output tokens per second per turn, and read them in the operator metrics."
---

Every turn's privacy-safe metrics now include streaming speed. Gateways can
batch several tokens into one streamed chunk, so the gap measures are
**inter-chunk** gaps, never claimed to be token gaps.

| Measure | What it is |
| --- | --- |
| Time to first token (`first_token_ms`) | Turn start to the first streamed reply text chunk (`text-delta`), including speech-to-text and preparation |
| Inter-chunk gap p50 / p95 (`inter_chunk_p50_ms`, `inter_chunk_p95_ms`) | Per turn, the nearest-rank p50 / p95 of gaps between consecutive streamed text chunks, on the server receipt clock |
| Output tokens per second (`output_tokens_per_second`) | Provider-reported output tokens divided by the agent model-stage wall time (`model_ms`), two decimals |

## Turn it on

Nothing to set: streamed replies record these on every turn. To export them to
an OpenTelemetry backend, set `OTEL_EXPORTER_OTLP_ENDPOINT` as described in
[Observe and debug](/guides/observability/); the samples are histograms
`bob.turn.first_token_ms`, `bob.turn.inter_chunk_p50_ms`,
`bob.turn.inter_chunk_p95_ms` and `bob.turn.output_tokens_per_second`, labelled
only by `surface` (`device`, `web_text`, `web_voice`, `analytics`), and the same
values ride the span as `bob.metric.<name>` attributes.

## Check it works

- Open the operator Metrics page (an account holding the `metrics.operator`
  scope) and pick the **AI** lens: the "Streaming latency and throughput" table
  shows the p50 / p95 across turns and how many turns had each measure.
- Or read the stored rows: `select occurred_at, surface, first_token_ms,
  inter_chunk_p50_ms, inter_chunk_p95_ms, output_tokens_per_second from
  bob.turn_metrics order by occurred_at desc limit 20;`
- The exact definitions are in `docs/observability.md` ("Token latency and
  throughput").

## Limits

- Only streamed replies are measured (MP3 device turns and web chat turns).
  Batch PCM device turns call `generate()` and have no chunk timings or first
  token; their columns are null, which means not measured, never zero.
- A turn with fewer than two text chunks has no gap percentiles. A missing
  provider token count or a non-positive model duration leaves the rate null.
- The output rate uses the whole model stage, so tool waits between steps are
  included in its denominator. Times are server receipt times, not device or
  browser clocks.
