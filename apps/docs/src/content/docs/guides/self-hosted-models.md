---
title: Use a self-hosted model server
description: "Send the chat model to NVIDIA NIM, vLLM or TensorRT-LLM trtllm-serve through their OpenAI-compatible API."
---

`BOB_CHAT_PROVIDER=nim`, `vllm` or `trtllm` sends the **chat model only** to a self-hosted
OpenAI-compatible server at `BOB_SELF_HOSTED_BASE_URL` (ending in `/v1`). The AI Gateway stays the
provider for speech, embeddings, the eval judge, memory gate and picture vetting; memory extraction,
memory judge and routine summaries follow the chat model unless `BOB_MEMORY_EXTRACT_MODEL` is set.
Boot journals `v2.chat_provider` with the provider and model and never the base URL or key.

## Turn it on

Set the variables in the repo-root `.env` (template: `.env.example`) and restart:

```bash
BOB_CHAT_PROVIDER=vllm            # or nim, or trtllm (TensorRT-LLM trtllm-serve)
BOB_CHAT_MODEL=Qwen/Qwen3-8B      # the model id the server serves
BOB_SELF_HOSTED_BASE_URL=http://localhost:8000/v1
# BOB_SELF_HOSTED_API_KEY=<optional bearer token>   # secret; omit for an unauthenticated local server
```

`BOB_SELF_HOSTED_BASE_URL` must be an `http` or `https` URL ending in `/v1`, with no credentials,
query or fragment; partial or bad configuration refuses to boot (`v2.chat_provider_error`) naming
only the variable to fix. The key is optional and sent as `Authorization: Bearer` only when set.

## Serve commands (from each project's official docs, read 2026-12-22)

The presets apply each server's real differences:

| Preset | Example serve command | Tool-call setup | Usage in streams | Structured output | Health path |
| --- | --- | --- | --- | --- | --- |
| `nim` | `docker run --gpus=all -e NIM_SERVED_MODEL_NAME="meta/llama-3.1-8b-instruct" -p 8000:8000 nvcr.io/nim/meta/llama-3.1-8b-instruct:2.1.8` | vLLM backend: `--enable-auto-tool-choice --tool-call-parser <parser>` (pass to `nim-serve`, or `NIM_PASSTHROUGH_ARGS` in orchestrated deployments); SGLang backend: `--tool-call-parser <parser>` | `stream_options.include_usage` defaults to `true`; the preset does not send it | `response_format { type: "json_object" }` (JSON mode; schema checked by Zod) | `/v1/health/ready` (liveness `/v1/health/live`) |
| `vllm` | `vllm serve Qwen/Qwen3-1.7B --enable-auto-tool-choice --tool-call-parser hermes` | requires `--enable-auto-tool-choice` plus `--tool-call-parser` matching the model (e.g. `hermes` for Qwen2.5/Qwen3, `qwen3_coder` for Qwen3-Coder) | preset sends `stream_options: { include_usage: true }` (server can force with `--enable-force-include-usage`) | `response_format { type: "json_schema", json_schema: {...} }` | `/health` (generation readiness `/health_generate`) |
| `trtllm` | `trtllm-serve Qwen/Qwen3-8B --reasoning_parser "qwen3" --tool_parser "qwen3"` | `--tool_parser <parser>` matching the chat template (e.g. `qwen3`, `qwen3_coder`, or `auto`) | preset sends `stream_options: { include_usage: true }` | `response_format { type: "json_schema", json_schema: {...} }` | `/health` |

Sources read 2026-12-22:
[NIM API reference](https://docs.nvidia.com/nim/large-language-models/latest/api-reference.html),
[NIM quickstart](https://docs.nvidia.com/nim/large-language-models/latest/get-started/quickstart.md),
[NIM tool calling](https://docs.nvidia.com/nim/large-language-models/advanced-use-cases/tool-calling-and-mcp.md),
[NIM structured output](https://docs.nvidia.com/nim/large-language-models/2.0.10/get-started/advanced/get-started-nemotron-3.5-lightning),
[vLLM tool calling](https://docs.vllm.ai/en/latest/features/tool_calling.html),
[vLLM online serving](https://docs.vllm.ai/en/latest/serving/online_serving/),
[vLLM structured outputs](https://docs.vllm.ai/en/latest/features/structured_outputs),
[trtllm-serve](https://nvidia.github.io/TensorRT-LLM/commands/trtllm-serve/trtllm-serve.html),
[TensorRT-LLM OpenAI compatibility examples](https://github.com/NVIDIA/TensorRT-LLM/blob/main/examples/serve/compatibility/README.md).

NIM 2.x also accepts `response_format` `json_schema`; the `nim` preset uses JSON mode so it works with
NIM 2.x and avoids the removed 1.x `nvext.guided_json` extension. For a model-free NIM image, pass the
tool flags to `nim-serve` (for example `nim-serve --enable-auto-tool-choice --tool-call-parser llama3_json`)
or through `NIM_PASSTHROUGH_ARGS` when another orchestrator starts the container.

## Check it works

- Health: `curl http://localhost:8000/v1/health/ready` for NIM, or `curl http://localhost:8000/health`
  for vLLM and trtllm-serve (from the server origin, not under `/v1`).
- Start OpenBob (`npm run dev`): `v2.chat_provider` in the boot journal shows the provider and model.
  Send a chat turn; streaming text, a tool call and a structured reply all work over `/v1/chat/completions`.
- Offline protocol suite (real AI SDK against a local HTTP fake for each preset):
  `npx vitest run --config ../../vitest.config.ts tests/self-hosted-provider.test.ts` from `apps/ai`.

**Tested live against Ollama (2026-12-22).** Ollama speaks the same OpenAI-compatible protocol.
Using the `vllm` preset against an Ollama server on `http://127.0.0.1:11435/v1`: `gemma3:4b`
streamed the text `hello` (usage 17 input / 2 output / 19 total tokens), and `qwen3:8b` completed
one `lookup_weather` tool call (city `Paris`) and answered. The default Ollama runner on this PC
crashed while loading models on its Vulkan GPU, so a CPU-only `ollama serve` (`OLLAMA_IGPU_ENABLE=0
OLLAMA_VULKAN=0`) was used for the live check; Ollama is not an NVIDIA GPU server.

## Limits

- **NVIDIA NIM, vLLM and TensorRT-LLM (trtllm-serve) are protocol-tested, not run live** on this
  machine: the tests use a local HTTP fake per preset and this PC has no NVIDIA GPU.
- Chat model only: speech, embeddings, eval judge, memory gate and picture vetting still require
  `AI_GATEWAY_API_KEY`.
- The presets are OpenAI Chat Completions clients; `/v1/responses`-only servers are not used.
- No Gateway cache key, Gateway provider order or Gemini thinking option is sent to a self-hosted
  server. Tool calls work only when the server was started with the matching parser flags above.
- `nim` uses `response_format` JSON mode (not `json_schema`), so the server does not enforce the
  schema; Zod validates the reply and may reject it if the model ignores the requested shape.
- Base URLs, keys and request contents never enter the journal, errors or debug configuration.
