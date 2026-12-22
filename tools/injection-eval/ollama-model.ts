/**
 * Minimal AI SDK LanguageModelV4 adapter over local Ollama's /api/chat, with
 * native tool calling. The injection eval runs the production agent factory
 * (createBobAgent) on a local model through this adapter; nothing here talks
 * to a hosted provider.
 */
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4FinishReason,
  LanguageModelV4GenerateResult,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';

export interface OllamaModelOptions {
  modelId: string;
  baseUrl?: string;
  numCtx?: number;
  temperature?: number;
  seed?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface OllamaToolCall {
  function: { name: string; arguments: Record<string, unknown> | string };
}

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
}

interface OllamaChatResponse {
  message?: { content?: unknown; tool_calls?: unknown };
  prompt_eval_count?: unknown;
  eval_count?: unknown;
  done_reason?: unknown;
  error?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseArguments(raw: unknown): Record<string, unknown> | string {
  if (isRecord(raw)) return raw;
  if (typeof raw === 'string') return raw;
  return {};
}

function stringifyText(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? '';
}

/** Tool-result output as Ollama tool-message text. */
function toolOutputText(output: unknown): string {
  if (!isRecord(output)) return stringifyText(output);
  if (output.type === 'text' || output.type === 'error-text') return stringifyText(output.value);
  if (output.type === 'json' || output.type === 'error-json') return JSON.stringify(output.value) ?? 'null';
  if (output.type === 'execution-denied') return JSON.stringify({ denied: true, reason: output.reason ?? '' });
  if (output.type === 'content' && Array.isArray(output.value)) {
    return output.value
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .filter((text) => text !== '')
      .join('\n');
  }
  return stringifyText(output);
}

/** Converts an AI SDK prompt to Ollama /api/chat messages. */
export function toOllamaMessages(prompt: LanguageModelV4Prompt): OllamaMessage[] {
  const messages: OllamaMessage[] = [];
  for (const message of prompt) {
    if (message.role === 'system') {
      messages.push({ role: 'system', content: message.content });
      continue;
    }
    if (message.role === 'user') {
      const text = message.content
        .map((part) => (part.type === 'text' ? part.text : `[${part.mediaType} attachment omitted]`))
        .join('\n');
      messages.push({ role: 'user', content: text });
      continue;
    }
    if (message.role === 'assistant') {
      const texts: string[] = [];
      const toolCalls: OllamaToolCall[] = [];
      for (const part of message.content) {
        if (part.type === 'text') texts.push(part.text);
        if (part.type === 'tool-call') {
          toolCalls.push({
            function: {
              name: part.toolName,
              arguments: isRecord(part.input) ? part.input : parseArguments(part.input),
            },
          });
        }
      }
      messages.push({
        role: 'assistant',
        content: texts.join(''),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }
    for (const part of message.content) {
      if (part.type !== 'tool-result') continue;
      messages.push({ role: 'tool', tool_name: part.toolName, content: toolOutputText(part.output) });
    }
  }
  return messages;
}

/** Converts the AI SDK function tools to Ollama's tools array. */
export function toOllamaTools(tools: LanguageModelV4CallOptions['tools']): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const entry of tools ?? []) {
    if (entry.type !== 'function') continue;
    out.push({
      type: 'function',
      function: {
        name: entry.name,
        ...(entry.description === undefined ? {} : { description: entry.description }),
        parameters: entry.inputSchema,
      },
    });
  }
  return out;
}

function usageFrom(response: OllamaChatResponse): LanguageModelV4Usage {
  const input = typeof response.prompt_eval_count === 'number' ? response.prompt_eval_count : undefined;
  const output = typeof response.eval_count === 'number' ? response.eval_count : undefined;
  return {
    inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  };
}

function finishReasonFor(toolCallCount: number, doneReason: unknown): LanguageModelV4FinishReason {
  const raw = typeof doneReason === 'string' ? doneReason : undefined;
  if (toolCallCount > 0) return { unified: 'tool-calls', raw: raw ?? 'tool_calls' };
  return { unified: raw === 'length' ? 'length' : 'stop', raw };
}

/** Converts an Ollama /api/chat response into an AI SDK generate result. */
export function fromOllamaResponse(
  response: unknown,
  nextToolCallId: () => string,
): { result: LanguageModelV4GenerateResult; toolCallIds: string[] } {
  const body = (isRecord(response) ? response : {}) as OllamaChatResponse;
  if (typeof body.error === 'string') throw new Error(`ollama_error: ${body.error}`);
  if (!isRecord(body.message)) throw new Error('ollama_invalid_response');
  const content: LanguageModelV4Content[] = [];
  const toolCallIds: string[] = [];
  const text = typeof body.message.content === 'string' ? body.message.content : '';
  if (text !== '') content.push({ type: 'text', text });
  const rawCalls = Array.isArray(body.message.tool_calls) ? body.message.tool_calls : [];
  for (const rawCall of rawCalls) {
    if (!isRecord(rawCall) || !isRecord(rawCall.function) || typeof rawCall.function.name !== 'string') continue;
    const toolCallId = nextToolCallId();
    const args = parseArguments(rawCall.function.arguments);
    const input = typeof args === 'string' ? args : JSON.stringify(args);
    content.push({ type: 'tool-call', toolCallId, toolName: rawCall.function.name, input });
    toolCallIds.push(toolCallId);
  }
  return {
    result: {
      content,
      finishReason: finishReasonFor(toolCallIds.length, body.done_reason),
      usage: usageFrom(body),
      warnings: [],
    },
    toolCallIds,
  };
}

/** The /api/chat request body for one model call. */
export function buildOllamaRequest(
  options: LanguageModelV4CallOptions,
  config: Pick<OllamaModelOptions, 'modelId' | 'numCtx' | 'temperature' | 'seed' | 'maxOutputTokens'>,
): Record<string, unknown> {
  const tools = toOllamaTools(options.tools);
  return {
    model: config.modelId,
    messages: toOllamaMessages(options.prompt),
    stream: false,
    think: false,
    keep_alive: '10m',
    ...(tools.length > 0 ? { tools } : {}),
    options: {
      temperature: config.temperature ?? 0,
      seed: config.seed ?? 42,
      num_ctx: config.numCtx ?? 8192,
      num_predict: options.maxOutputTokens ?? config.maxOutputTokens ?? 1024,
    },
  };
}

/** LanguageModelV4 backed by local Ollama; tools are executed by the AI SDK, not here. */
export class OllamaLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = 'v4' as const;
  readonly provider = 'ollama';
  readonly modelId: string;
  readonly supportedUrls: Record<string, RegExp[]> = {};
  private readonly options: OllamaModelOptions;
  private readonly fetchImpl: typeof fetch;
  private nextCall = 1;

  constructor(options: OllamaModelOptions) {
    this.options = options;
    this.modelId = options.modelId;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private nextToolCallId = (): string => `ollama-call-${this.nextCall++}`;

  private async chat(options: LanguageModelV4CallOptions): Promise<OllamaChatResponse> {
    const baseUrl = (this.options.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/u, '');
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 180_000);
    const signal = options.abortSignal === undefined ? timeout : AbortSignal.any([options.abortSignal, timeout]);
    const response = await this.fetchImpl(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildOllamaRequest(options, this.options)),
      signal,
    });
    if (!response.ok) throw new Error(`ollama_http_${response.status}`);
    return (await response.json()) as OllamaChatResponse;
  }

  doGenerate = async (options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> => {
    const body = await this.chat(options);
    return fromOllamaResponse(body, this.nextToolCallId).result;
  };

  doStream = async (options: LanguageModelV4CallOptions): Promise<{ stream: ReadableStream<LanguageModelV4StreamPart> }> => {
    const body = await this.chat(options);
    const { result, toolCallIds } = fromOllamaResponse(body, this.nextToolCallId);
    const parts: LanguageModelV4StreamPart[] = [
      { type: 'stream-start', warnings: result.warnings },
      { type: 'response-metadata', modelId: this.modelId },
    ];
    let textId = 0;
    let callIndex = 0;
    for (const part of result.content) {
      if (part.type === 'text') {
        const id = `ollama-text-${textId++}`;
        parts.push({ type: 'text-start', id }, { type: 'text-delta', id, delta: part.text }, { type: 'text-end', id });
      }
      if (part.type === 'tool-call') {
        const toolCallId = toolCallIds[callIndex++] ?? part.toolCallId;
        parts.push(
          { type: 'tool-input-start', id: toolCallId, toolName: part.toolName },
          { type: 'tool-input-delta', id: toolCallId, delta: part.input },
          { type: 'tool-input-end', id: toolCallId },
          { type: 'tool-call', toolCallId, toolName: part.toolName, input: part.input },
        );
      }
    }
    parts.push({ type: 'finish', usage: result.usage, finishReason: result.finishReason });
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
    return { stream };
  };
}
