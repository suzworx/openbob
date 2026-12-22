import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';
import { McpError } from './errors.ts';

export const MCP_DEFAULT_TIMEOUT_MS = 8000;
export const MCP_DEFAULT_MAX_RESPONSE_BYTES = 262144;
const DEFAULT_MAX_REDIRECTS = 3;
const MAX_URL_LENGTH = 2048;

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type ResolveHost = (hostname: string) => Promise<ResolvedAddress[]>;
export type Dial = (url: URL, init: RequestInit, target: ResolvedAddress) => Promise<Response>;

export interface SafeFetchOptions {
  resolve?: ResolveHost;
  dial?: Dial;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRedirects?: number;
  /** Test-only CA override for a throwaway self-signed certificate; production never sets it. */
  ca?: string | Buffer | Array<string | Buffer>;
}

export type SafeFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

function buildBlockList(): BlockList {
  const list = new BlockList();
  const v4: Array<[string, number]> = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ];
  const v6: Array<[string, number]> = [
    ['::', 96], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
    ['100::', 64], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2001::', 32], ['2001:10::', 28],
    ['2001:db8::', 32], ['2002::', 16],
  ];
  for (const [network, prefix] of v4) list.addSubnet(network, prefix, 'ipv4');
  for (const [network, prefix] of v6) list.addSubnet(network, prefix, 'ipv6');
  return list;
}

const BLOCKED = buildBlockList();

/** True when an IP literal is not a public unicast address (including IPv4-mapped IPv6 and zone IDs). */
export function isBlockedAddress(address: string): boolean {
  const clean = (address.split('%')[0] ?? '').toLowerCase();
  const family = isIP(clean);
  if (family === 0) return true;
  if (family === 4) return BLOCKED.check(clean, 'ipv4');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(clean);
  if (mapped?.[1] && isIP(mapped[1]) === 4) return BLOCKED.check(mapped[1], 'ipv4');
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(clean);
  if (hexMapped?.[1] && hexMapped[2]) {
    const hi = Number.parseInt(hexMapped[1], 16);
    const lo = Number.parseInt(hexMapped[2], 16);
    const v4 = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    return BLOCKED.check(v4, 'ipv4');
  }
  return BLOCKED.check(clean, 'ipv6');
}

/** HTTPS only, no embedded credentials, no fragment, bounded length. */
export function validateMcpUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) throw new McpError('mcp_invalid_url');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new McpError('mcp_invalid_url');
  }
  if (url.protocol !== 'https:') throw new McpError('mcp_https_required');
  if (url.username !== '' || url.password !== '' || url.hash !== '' || url.hostname === '') throw new McpError('mcp_invalid_url');
  return url;
}

function cleanHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

async function defaultResolve(hostname: string): Promise<ResolvedAddress[]> {
  const found = await lookup(hostname, { all: true, verbatim: true });
  return found.map((entry) => ({ address: entry.address, family: entry.family }));
}

function raceLookup<T>(promise: Promise<T>, signal: AbortSignal | undefined, timeoutMs: number | undefined): Promise<T> {
  promise.catch(() => undefined);
  if (signal?.aborted) return Promise.reject(new McpError('mcp_cancelled'));
  if (!signal && timeoutMs === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (complete: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      complete();
    };
    const onAbort = (): void => finish(() => reject(new McpError('mcp_cancelled')));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (timeoutMs !== undefined) timer = setTimeout(() => finish(() => reject(new McpError('mcp_timeout'))), Math.max(1, timeoutMs));
    promise.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
  });
}

/** Resolves every address and blocks the host when any is private, loopback, link-local, metadata or non-global. */
export async function resolvePublicAddress(
  hostname: string,
  resolve: ResolveHost = defaultResolve,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ResolvedAddress> {
  const host = cleanHostname(hostname);
  const literal = isIP(host);
  let addresses: ResolvedAddress[];
  try {
    addresses = literal === 0
      ? await raceLookup(resolve(host), options.signal, options.timeoutMs)
      : [{ address: host, family: literal }];
  } catch (error) {
    if (error instanceof McpError && (error.code === 'mcp_timeout' || error.code === 'mcp_cancelled')) throw error;
    throw new McpError('mcp_ssrf_blocked');
  }
  if (addresses.length === 0 || addresses.some((entry) => isBlockedAddress(entry.address))) {
    throw new McpError('mcp_ssrf_blocked');
  }
  const first = addresses[0];
  if (!first) throw new McpError('mcp_ssrf_blocked');
  return first;
}

function toHeaders(headers: Record<string, string | string[] | undefined>): Headers {
  const result = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) for (const item of value) result.append(key, item);
    else if (value !== undefined) result.set(key, value);
  }
  return result;
}

function bodyBuffer(body: RequestInit['body']): Buffer | undefined {
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  return undefined;
}

function abortOutgoing(req: ReturnType<typeof httpsRequest>, signal?: AbortSignal | null): void {
  if (!signal) return;
  if (signal.aborted) req.destroy(new Error('aborted'));
  else signal.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
}

function pinnedLookup(target: ResolvedAddress): (
  hostname: string,
  options: { all?: boolean } | undefined,
  callback: (error: Error | null, address: string | Array<{ address: string; family: number }>, family?: number) => void,
) => void {
  return (_hostname, options, callback): void => {
    const family = target.family === 6 ? 6 : 4;
    if (options?.all === true) callback(null, [{ address: target.address, family }]);
    else callback(null, target.address, family);
  };
}

/** Production dial: connects to the exact validated address (pinned lookup in both forms), preserving TLS SNI for the URL host. */
export function defaultDial(
  url: URL,
  init: RequestInit,
  target: ResolvedAddress,
  options: { ca?: string | Buffer | Array<string | Buffer> } = {},
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = bodyBuffer(init.body);
    if (body !== undefined) headers['content-length'] = String(body.byteLength);
    const host = cleanHostname(url.hostname);
    const req = httpsRequest(url, {
      method: init.method ?? 'GET',
      headers,
      servername: isIP(host) === 0 ? host : undefined,
      lookup: pinnedLookup(target) as never,
      ...(options.ca !== undefined ? { ca: options.ca } : {}),
    }, (res) => {
      const status = res.statusCode ?? 502;
      const noBody = (init.method ?? 'GET').toUpperCase() === 'HEAD' || [204, 205, 304].includes(status);
      if (noBody) res.resume();
      const stream = noBody ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
      resolve(new Response(stream, { status, headers: toHeaders(res.headers) }));
    });
    req.on('error', reject);
    abortOutgoing(req, init.signal);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function mapFetchError(error: unknown, timedOut: boolean, callerSignal?: AbortSignal | null): McpError {
  if (error instanceof McpError && error.code === 'mcp_response_too_large') return error;
  if (timedOut) return new McpError('mcp_timeout');
  if (callerSignal?.aborted) return new McpError('mcp_cancelled');
  if (error instanceof McpError) return error;
  return new McpError('mcp_unreachable');
}

function timeoutController(init: RequestInit, timeoutMs: number): { state: { timedOut: boolean }; controller: AbortController; cleanup: () => void } {
  const state = { timedOut: false };
  const controller = new AbortController();
  const timer = setTimeout(() => {
    state.timedOut = true;
    controller.abort();
  }, timeoutMs);
  const caller = init.signal;
  const onAbort = (): void => controller.abort();
  if (caller?.aborted) controller.abort();
  else caller?.addEventListener('abort', onAbort, { once: true });
  return {
    state,
    controller,
    cleanup: () => {
      clearTimeout(timer);
      caller?.removeEventListener('abort', onAbort);
    },
  };
}

function pumpBody(
  body: ReadableStream<Uint8Array>,
  streamController: ReadableStreamDefaultController<Uint8Array>,
  state: { done: boolean; reader?: ReadableStreamDefaultReader<Uint8Array>; total: number },
  maxBytes: number,
  emit: { fail: (error: unknown) => void; finish: () => void; mapError: (error: unknown) => McpError },
): void {
  void (async () => {
    try {
      const activeReader = body.getReader();
      state.reader = activeReader;
      for (;;) {
        const { done, value } = await activeReader.read();
        if (done) break;
        state.total += value.byteLength;
        if (state.total > maxBytes) throw new McpError('mcp_response_too_large');
        streamController.enqueue(value);
      }
      if (!state.done) {
        state.done = true;
        emit.finish();
        streamController.close();
      }
    } catch (error) {
      void state.reader?.cancel().catch(() => undefined);
      emit.fail(emit.mapError(error));
    }
  })();
}

function limitedBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  controller: AbortController,
  timed: { state: { timedOut: boolean }; cleanup: () => void },
  callerSignal?: AbortSignal | null,
): ReadableStream<Uint8Array> {
  const state: { done: boolean; reader?: ReadableStreamDefaultReader<Uint8Array>; total: number } = { done: false, total: 0 };
  return new ReadableStream<Uint8Array>({
    start(streamController) {
      const mapError = (error: unknown): McpError => mapFetchError(error, timed.state.timedOut, callerSignal);
      const fail = (error: unknown): void => {
        if (state.done) return;
        state.done = true;
        timed.cleanup();
        controller.abort();
        void state.reader?.cancel().catch(() => undefined);
        try { streamController.error(error); } catch { /* stream already closed */ }
      };
      controller.signal.addEventListener('abort', () => {
        fail(mapError(new Error('aborted')));
        void state.reader?.cancel().catch(() => undefined);
      }, { once: true });
      pumpBody(body, streamController, state, maxBytes, { fail, mapError, finish: timed.cleanup });
    },
    cancel() {
      timed.cleanup();
      return state.reader?.cancel();
    },
  });
}

async function fetchHop(
  url: URL,
  init: RequestInit,
  target: ResolvedAddress,
  dial: Dial,
  timeoutMs: number,
  maxBytes: number,
): Promise<Response> {
  const timed = timeoutController(init, timeoutMs);
  let response: Response;
  try {
    response = await dial(url, { ...init, signal: timed.controller.signal }, target);
  } catch (error) {
    timed.cleanup();
    throw mapFetchError(error, timed.state.timedOut, init.signal);
  }
  if (response.status === 204 || response.status === 205 || response.status === 304 || response.body === null) {
    timed.cleanup();
    return response;
  }
  const body = limitedBody(response.body, maxBytes, timed.controller, timed, init.signal);
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function redirectTarget(response: Response): string | null {
  if (![301, 302, 303, 307, 308].includes(response.status)) return null;
  const location = response.headers.get('location');
  return location && location.length > 0 ? location : null;
}

function nextRequest(previous: RequestInit, status: number, method: string, crossOrigin: boolean): { method: string; body: RequestInit['body']; headers: Headers } {
  const headers = new Headers(previous.headers);
  if (crossOrigin) {
    for (const key of [...headers.keys()]) {
      if (key !== 'accept' && key !== 'content-type') headers.delete(key);
    }
  }
  const switchToGet = status === 303 || ((status === 301 || status === 302) && method === 'POST');
  if (switchToGet) {
    headers.delete('content-type');
    headers.delete('content-length');
    return { method: 'GET', body: undefined, headers };
  }
  return { method, body: previous.body, headers };
}

function nextRedirect(url: URL, response: Response, method: string, request: RequestInit): { url: URL; method: string; request: RequestInit } | null {
  const location = redirectTarget(response);
  if (location === null) return null;
  let next: URL;
  try {
    next = validateMcpUrl(new URL(location, url).toString());
  } catch (error) {
    if (error instanceof McpError && error.code === 'mcp_https_required') throw new McpError('mcp_https_required');
    throw new McpError('mcp_redirect_blocked');
  }
  const changed = nextRequest(request, response.status, method, next.origin !== url.origin);
  return { url: next, method: changed.method, request: { ...request, method: changed.method, body: changed.body, headers: changed.headers } };
}

interface FetchContext {
  resolve: ResolveHost;
  dial: Dial;
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  signal?: AbortSignal | null;
}

async function fetchOneHop(context: FetchContext, url: URL, request: RequestInit, deadline: number): Promise<Response> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new McpError('mcp_timeout');
  const target = await resolvePublicAddress(url.hostname, context.resolve, {
    ...(context.signal ? { signal: context.signal } : {}),
    timeoutMs: remaining,
  });
  return fetchHop(url, request, target, context.dial, Math.max(1, deadline - Date.now()), context.maxBytes);
}

async function fetchFollowing(context: FetchContext, startUrl: URL, init: RequestInit): Promise<Response> {
  let url = startUrl;
  let request = init;
  const deadline = Date.now() + context.timeoutMs;
  for (let hop = 0; ; hop += 1) {
    const response = await fetchOneHop(context, url, request, deadline);
    const redirect = nextRedirect(url, response, String(request.method ?? 'GET'), request);
    if (redirect === null) return response;
    await response.body?.cancel().catch(() => undefined);
    if (hop >= context.maxRedirects) throw new McpError('mcp_redirect_limit');
    url = redirect.url;
    request = redirect.request;
  }
}

/** Fetch with HTTPS only, SSRF resolution and pinned dial per hop, manual validated redirects, timeout and size cap. */
export function createSafeFetch(options: SafeFetchOptions = {}): SafeFetch {
  const context: FetchContext = {
    resolve: options.resolve ?? defaultResolve,
    dial: options.dial ?? ((url, init, target) => defaultDial(url, init, target, options.ca === undefined ? {} : { ca: options.ca })),
    timeoutMs: options.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS,
    maxBytes: options.maxResponseBytes ?? MCP_DEFAULT_MAX_RESPONSE_BYTES,
    maxRedirects: options.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
  };
  return async (input, init = {}) => {
    const url = validateMcpUrl(typeof input === 'string' ? input : input.toString());
    const method = (init.method ?? 'GET').toUpperCase();
    return fetchFollowing({ ...context, signal: init.signal }, url, { ...init, method });
  };
}
