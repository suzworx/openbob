/**
 * Local Ollama chat model for evals (and any local run that opts in with
 * BOB_CHAT_PROVIDER=ollama). Implements the AI SDK language-model v4 seam over
 * Ollama's native `/api/chat` endpoint: non-streaming generate plus a stream
 * wrapper that emits the single generated response. `think: false` keeps
 * Qwen3's reasoning tokens out of the eval budget; tool calls and JSON-schema
 * output (used by the eval judge and memory extractor) are passed through.
 */
import type { LanguageModel } from 'ai';

type LanguageModelV4 = Extract<LanguageModel, { specificationVersion: 'v4' }>;
type CallOptions = Parameters<LanguageModelV4['doGenerate']>[0];
type GenerateResult = Awaited<ReturnType<LanguageModelV4['doGenerate']>>;
type StreamResult = Awaited<ReturnType<LanguageModelV4['doStream']>>;
type Prompt = CallOptions['prompt'];
type Content = GenerateResult['content'][number];
type StreamPart = StreamResult['stream'] extends ReadableStream<infer Part> ? Part : never;

export interface OllamaModelOptions {
  modelId: string;
  /** Ollama server origin, default http://127.0.0.1:11434. */
  baseUrl?: string;
  /** Context window; the full agent prompt and tool schemas need room. */
  numCtx?: number;
  /** Default num_predict when the caller does not set maxOutputTokens. */
  maxOutputTokens?: number;
  /** Per-call wall-clock timeout, default 5 minutes. */
  timeoutMs?: number;
  /** Injectable fetch for tests. */
  fetch?: typeof globalThis.fetch;
}

interface OllamaToolCall {
  id?: string;
  function?: { name?: string; arguments?: unknown };
}

interface OllamaChatResponse {
  model?: string;
  message?: {
    role?: string;
    content?: string;
    thinking?: string;
    tool_calls?: OllamaToolCall[];
  };
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
}

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> } }>;
  tool_name?: string;
}

function textOf(parts: ReadonlyArray<{ type: string; text?: unknown }>): string {
  return parts
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('');
}

function toolResultText(output: Extract<Extract<Prompt[number], { role: 'tool' }>['content'][number], { type: 'tool-result' }>['output']): string {
  switch (output.type) {
    case 'text':
    case 'error-text':
      return output.value;
    case 'json':
    case 'error-json':
      return JSON.stringify(output.value);
    case 'execution-denied':
      return output.reason ?? 'tool execution denied';
    case 'content':
      return output.value
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join('');
    default:
      return JSON.stringify(output);
  }
}

function assistantMessage(
  content: Extract<Prompt[number], { role: 'assistant' }>['content'],
): OllamaMessage {
  const toolCalls = content
    .filter((part): part is Extract<(typeof content)[number], { type: 'tool-call' }> => part.type === 'tool-call')
    .map((part) => ({
      function: {
        name: part.toolName,
        arguments: typeof part.input === 'object' && part.input !== null && !Array.isArray(part.input)
          ? (part.input as Record<string, unknown>)
          : {},
      },
    }));
  return {
    role: 'assistant',
    content: textOf(content),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  };
}

function toolMessages(content: Extract<Prompt[number], { role: 'tool' }>['content']): OllamaMessage[] {
  const messages: OllamaMessage[] = [];
  for (const part of content) {
    if (part.type !== 'tool-result') continue;
    messages.push({
      role: 'tool',
      content: toolResultText(part.output),
      tool_name: part.toolName,
    });
  }
  return messages;
}

function toOllamaMessages(prompt: Prompt): OllamaMessage[] {
  const messages: OllamaMessage[] = [];
  for (const message of prompt) {
    if (message.role === 'system') {
      messages.push({ role: 'system', content: message.content });
    } else if (message.role === 'user') {
      if (message.content.some((part) => part.type !== 'text')) {
        throw new Error('ollama eval model supports text prompts only');
      }
      messages.push({ role: 'user', content: textOf(message.content) });
    } else if (message.role === 'assistant') {
      messages.push(assistantMessage(message.content));
    } else {
      messages.push(...toolMessages(message.content));
    }
  }
  return messages;
}

function toolChoiceOf(choice: CallOptions['toolChoice']): unknown {
  if (choice === undefined) return undefined;
  if (choice.type === 'auto') return 'auto';
  if (choice.type === 'none') return 'none';
  if (choice.type === 'required') return 'required';
  return { type: 'function', function: { name: choice.toolName } };
}

function parseArguments(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim() === '' ? '{}' : raw;
  return JSON.stringify(raw ?? {});
}

function buildContent(response: OllamaChatResponse, nextGeneratedId: () => string): Content[] {
  const content: Content[] = [];
  const text = response.message?.content;
  if (typeof text === 'string' && text !== '') content.push({ type: 'text', text });
  const calls = response.message?.tool_calls ?? [];
  for (const call of calls) {
    const name = call.function?.name;
    if (typeof name !== 'string' || name === '') continue;
    content.push({
      type: 'tool-call',
      // Ollama sends no id; the model instance counter keeps the generated
      // ids unique across every step of a turn, not just within one response.
      toolCallId: call.id === undefined || call.id === '' ? nextGeneratedId() : call.id,
      toolName: name,
      input: parseArguments(call.function?.arguments),
    });
  }
  return content;
}

function finishReasonOf(response: OllamaChatResponse): GenerateResult['finishReason'] {
  const raw = response.done_reason;
  if ((response.message?.tool_calls ?? []).length > 0) return { unified: 'tool-calls', raw };
  if (raw === 'length') return { unified: 'length', raw };
  if (raw === 'stop') return { unified: 'stop', raw };
  return { unified: 'other', raw };
}

function positiveInt(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

interface OllamaRequestConfig {
  modelId: string;
  numCtx: number;
  defaultMaxTokens: number;
}

function samplingOptions(call: CallOptions, config: OllamaRequestConfig): Record<string, unknown> {
  return {
    temperature: call.temperature ?? 0,
    num_ctx: config.numCtx,
    num_predict: call.maxOutputTokens ?? config.defaultMaxTokens,
    ...(call.seed !== undefined ? { seed: call.seed } : {}),
    ...(call.topP !== undefined ? { top_p: call.topP } : {}),
    ...(call.topK !== undefined ? { top_k: call.topK } : {}),
    ...(call.presencePenalty !== undefined ? { presence_penalty: call.presencePenalty } : {}),
    ...(call.frequencyPenalty !== undefined ? { frequency_penalty: call.frequencyPenalty } : {}),
    ...(call.stopSequences !== undefined && call.stopSequences.length > 0 ? { stop: call.stopSequences } : {}),
  };
}

function ollamaTools(call: CallOptions): Array<Record<string, unknown>> | undefined {
  if (call.tools === undefined || call.tools.length === 0) return undefined;
  const functionTools = call.tools.filter(
    (tool): tool is Extract<(typeof call.tools)[number], { type: 'function' }> => tool.type === 'function',
  );
  return functionTools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.inputSchema,
    },
  }));
}

function requestBody(call: CallOptions, config: OllamaRequestConfig): Record<string, unknown> {
  const tools = ollamaTools(call);
  const toolChoice = toolChoiceOf(call.toolChoice);
  const body: Record<string, unknown> = {
    model: config.modelId,
    messages: toOllamaMessages(call.prompt),
    stream: false,
    think: false,
    keep_alive: '10m',
    options: samplingOptions(call, config),
  };
  if (tools !== undefined) body.tools = tools;
  if (toolChoice !== undefined) body.tool_choice = toolChoice;
  if (call.responseFormat?.type === 'json') body.format = call.responseFormat.schema ?? 'json';
  return body;
}

function callSignal(call: CallOptions, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return call.abortSignal === undefined ? timeout : AbortSignal.any([call.abortSignal, timeout]);
}

function parseResult(parsed: OllamaChatResponse, modelId: string, nextGeneratedId: () => string): GenerateResult {
  const inputTokens = parsed.prompt_eval_count;
  const outputTokens = parsed.eval_count;
  return {
    content: buildContent(parsed, nextGeneratedId),
    finishReason: finishReasonOf(parsed),
    usage: {
      inputTokens: { total: inputTokens, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: outputTokens, text: outputTokens, reasoning: undefined },
    },
    response: { timestamp: new Date(), modelId: parsed.model ?? modelId },
    warnings: [],
  };
}

/** Creates a language-model v4 object backed by one local Ollama server. */
export function createOllamaModel(options: OllamaModelOptions): LanguageModelV4 {
  const baseUrl = (options.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/u, '');
  const config: OllamaRequestConfig = {
    modelId: options.modelId,
    numCtx: positiveInt(options.numCtx, 16_384),
    defaultMaxTokens: positiveInt(options.maxOutputTokens, 512),
  };
  const timeoutMs = positiveInt(options.timeoutMs, 5 * 60_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  let generatedToolCallCount = 0;
  const nextGeneratedId = (): string => {
    const id = `ollama_call_${generatedToolCallCount}`;
    generatedToolCallCount += 1;
    return id;
  };

  async function generate(call: CallOptions): Promise<GenerateResult> {
    const response = await fetchImpl(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(requestBody(call, config)),
      signal: callSignal(call, timeoutMs),
    });
    if (!response.ok) throw new Error(`ollama /api/chat returned HTTP ${response.status}`);
    const parsed = (await response.json()) as OllamaChatResponse;
    return parseResult(parsed, options.modelId, nextGeneratedId);
  }

  return {
    specificationVersion: 'v4',
    provider: 'ollama',
    modelId: options.modelId,
    supportedUrls: {},
    doGenerate: generate,
    async doStream(call: CallOptions): Promise<StreamResult> {
      const result = await generate(call);
      const stream = new ReadableStream<StreamPart>({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: result.warnings });
          const text = result.content
            .filter((part): part is Extract<Content, { type: 'text' }> => part.type === 'text')
            .map((part) => part.text)
            .join('');
          if (text !== '') {
            controller.enqueue({ type: 'text-start', id: 'text-0' });
            controller.enqueue({ type: 'text-delta', id: 'text-0', delta: text });
            controller.enqueue({ type: 'text-end', id: 'text-0' });
          }
          for (const part of result.content) {
            if (part.type === 'tool-call') controller.enqueue(part);
          }
          controller.enqueue({ type: 'finish', usage: result.usage, finishReason: result.finishReason });
          controller.close();
        },
      });
      return { stream };
    },
  };
}
