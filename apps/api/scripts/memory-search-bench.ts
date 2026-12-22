/**
 * Memory search latency benchmark.
 *
 * Seeds a realistic synthetic account (default 10,000 memories) plus other
 * accounts' rows in a local Postgres + pgvector database under the real
 * bob_server role and forced RLS (through the test harness's template copy),
 * runs the REAL startMemoryRetrieval() function after warm-up, and prints
 * p50 / p95 / p99, fallback rate, recall against exact hybrid search, sample
 * size and hardware.
 *
 * Usage (from the repo root; needs the local Supabase Postgres stack):
 *   npm run memory:bench -- --embedder=replay [--queries=500] [--warmup=25]
 *   npm run memory:bench -- --embedder=live   (needs AI_GATEWAY_API_KEY)
 *
 * Modes:
 *  - replay: query embedding latency is drawn from a log-normal distribution
 *    calibrated to the measured gateway query embedding p50 399 ms and
 *    p95 1162 ms (mu = ln(399), sigma = ln(1162/399) / 1.6448536; independent
 *    draw per embedding attempt, deterministic seed). REPLAY IS NOT LIVE
 *    LATENCY PROOF.
 *  - live: a real AI Gateway embedder (createEmbedder) answers each query.
 *
 * Exit status: non-zero when p95 >= --max-p95-ms (default 1200 ms), the
 * fallback rate exceeds --max-fallback-rate (default 0.02 = 2%), recall@K
 * against exact search is below --min-recall (default 0.95), or any foreign
 * account row leaks into a result.
 *
 * Never prints memory content or the database URL. Every number it reports is
 * measured in the run that printed it.
 */
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { createEmbedder, refuseProductionKey, type Embedder } from '@bob/ai';
import { withUser, type Db } from '../src/platform/db/db.ts';
import { DEFAULT_EMBED_HEDGE_MS, resolveEmbedHedgeMs, startMemoryRetrieval, type RetrievalResult } from '../src/memory/retrieval.ts';
import { vectorLiteral } from '../src/memory/rows.ts';
import { ensurePrivateSpace } from '../src/spaces/store.ts';

const DIMS = 1536;
const VECTOR_NONZEROS = 64;
const QUERY_NOISE_DIMS = 12;
const SEED_BATCH_SIZE = 100;

/** Measured gateway query-embedding latency the replay distribution matches. */
export const REPLAY_LATENCY = { medianMs: 399, p95Ms: 1162 } as const;
const REPLAY_MU = Math.log(REPLAY_LATENCY.medianMs);
const REPLAY_SIGMA = Math.log(REPLAY_LATENCY.p95Ms / REPLAY_LATENCY.medianMs) / 1.6448536269514722;

const TOPICS = ['travel', 'coffee', 'family', 'work', 'music', 'cooking', 'fitness', 'garden', 'books', 'movies', 'pets', 'finance', 'health', 'learning', 'home', 'weekend'];
const DETAILS = ['a quiet morning routine', 'a favourite neighbourhood cafe', 'a weekend trip', 'a new recipe', 'a good book series', 'a long walk', 'a family dinner', 'a music playlist', 'a tidy desk', 'a rainy afternoon'];
const KINDS = ['fact', 'preference', 'fact', 'intent', 'fact'] as const;

export type EmbedderMode = 'live' | 'replay';

export interface BenchOptions {
  embedder: EmbedderMode;
  queries: number;
  warmup: number;
  memories: number;
  otherAccounts: number;
  otherRows: number;
  seed: number;
  topK: number;
  maxP95Ms: number;
  maxFallbackRate: number;
  minRecall: number;
}

export const BENCH_DEFAULTS: BenchOptions = {
  embedder: 'replay',
  queries: 500,
  warmup: 25,
  memories: 10_000,
  otherAccounts: 2,
  otherRows: 2_000,
  seed: 1,
  topK: 8,
  maxP95Ms: 1_200,
  maxFallbackRate: 0.02,
  minRecall: 0.95,
};

export interface BenchSummary {
  mode: EmbedderMode;
  seed: number;
  queries: number;
  warmup: number;
  memories: number;
  otherAccounts: number;
  otherRows: number;
  topK: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  fallbackCount: number;
  fallbackRate: number;
  recallMean: number;
  exactChecked: number;
  foreignLeaks: number;
  maxP95Ms: number;
  maxFallbackRate: number;
  minRecall: number;
  hardware: string;
  hedgeDelayMs: number;
}

/** Deterministic 32-bit PRNG (mulberry32). */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = random();
  while (v === 0) v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** One replay query-embedding delay in ms from the documented log-normal distribution. */
export function replayDelayMs(random: () => number): number {
  return Math.exp(REPLAY_MU + REPLAY_SIGMA * gaussian(random));
}

/** Nearest-rank percentile over ascending values (0..1). */
export function percentile(sortedAscending: readonly number[], fraction: number): number {
  if (sortedAscending.length === 0) throw new Error('percentile needs at least one value');
  const rank = Math.ceil(fraction * sortedAscending.length);
  const index = Math.min(sortedAscending.length - 1, Math.max(0, rank - 1));
  return sortedAscending[index] ?? Number.NaN;
}

function parsePositiveInteger(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} requires a positive integer, got "${raw}"`);
  return value;
}

function parseNonNegativeInteger(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} requires a non-negative integer, got "${raw}"`);
  return value;
}

function parseFraction(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} requires a number from 0 to 1, got "${raw}"`);
  return value;
}

function parsePositiveNumber(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} requires a positive number, got "${raw}"`);
  return value;
}

function applyOption(options: BenchOptions, key: string, raw: string): void {
  switch (key) {
    case 'embedder':
      if (raw !== 'live' && raw !== 'replay') throw new Error(`--embedder must be live or replay, got "${raw}"`);
      options.embedder = raw;
      return;
    case 'queries':
      options.queries = parsePositiveInteger('--queries', raw);
      return;
    case 'warmup':
      options.warmup = parseNonNegativeInteger('--warmup', raw);
      return;
    case 'memories':
      options.memories = parsePositiveInteger('--memories', raw);
      return;
    case 'other-accounts':
      options.otherAccounts = parseNonNegativeInteger('--other-accounts', raw);
      return;
    case 'other-rows':
      options.otherRows = parseNonNegativeInteger('--other-rows', raw);
      return;
    case 'seed':
      options.seed = parseNonNegativeInteger('--seed', raw);
      return;
    case 'top-k':
      options.topK = parsePositiveInteger('--top-k', raw);
      return;
    case 'max-p95-ms':
      options.maxP95Ms = parsePositiveNumber('--max-p95-ms', raw);
      return;
    case 'max-fallback-rate':
      options.maxFallbackRate = parseFraction('--max-fallback-rate', raw);
      return;
    case 'min-recall':
      options.minRecall = parseFraction('--min-recall', raw);
      return;
    default:
      throw new Error(`unknown option --${key}`);
  }
}

export function parseArgs(argv: readonly string[]): BenchOptions {
  const options: BenchOptions = { ...BENCH_DEFAULTS };
  for (const arg of argv) {
    if (!arg.startsWith('--')) throw new Error(`unknown argument "${arg}"`);
    const separator = arg.indexOf('=');
    const key = separator < 0 ? arg.slice(2) : arg.slice(2, separator);
    const raw = separator < 0 ? '' : arg.slice(separator + 1);
    if (separator < 0 || raw === '') throw new Error(`option --${key} needs =value`);
    applyOption(options, key, raw);
  }
  if (options.memories < options.warmup + options.queries) {
    throw new Error(`--memories (${options.memories}) must be at least --warmup + --queries (${options.warmup + options.queries})`);
  }
  return options;
}

/** Failures against the stated bounds; empty means go. */
export function evaluateBounds(
  summary: Pick<BenchSummary, 'p95Ms' | 'fallbackRate' | 'recallMean' | 'maxP95Ms' | 'maxFallbackRate' | 'minRecall' | 'foreignLeaks'>,
): string[] {
  const failures: string[] = [];
  if (summary.p95Ms >= summary.maxP95Ms) {
    failures.push(`p95 ${summary.p95Ms.toFixed(1)} ms is >= the ${summary.maxP95Ms} ms bound`);
  }
  if (summary.fallbackRate > summary.maxFallbackRate) {
    failures.push(`fallback rate ${(summary.fallbackRate * 100).toFixed(2)}% is above the ${(summary.maxFallbackRate * 100).toFixed(2)}% bound`);
  }
  if (summary.recallMean < summary.minRecall) {
    failures.push(`recall@K ${summary.recallMean.toFixed(3)} is below the ${summary.minRecall.toFixed(3)} bound`);
  }
  if (summary.foreignLeaks > 0) failures.push(`${summary.foreignLeaks} other-account row(s) appeared in results`);
  return failures;
}

function seedFor(baseSeed: number, index: number, salt = 0): number {
  return (Math.imul(baseSeed + 0x9e3779b9, 0x85ebca6b) + Math.imul(index + 1, 0xc2b2ae35) + Math.imul(salt + 1, 0x27d4eb2f)) >>> 0;
}

function sparseVector(seed: number): number[] {
  const random = createSeededRandom(seed);
  const values = new Array<number>(DIMS).fill(0);
  for (let entry = 0; entry < VECTOR_NONZEROS; entry += 1) {
    const dim = Math.floor(random() * DIMS);
    const raw = Math.round((random() * 2 - 1) * 10000) / 10000;
    const value = raw === 0 ? 0.01 : raw;
    const current = values[dim] ?? 0;
    values[dim] = Math.round((current + value) * 10000) / 10000;
  }
  return values;
}

function queryVector(baseSeed: number, index: number): number[] {
  const values = sparseVector(seedFor(baseSeed, index));
  const random = createSeededRandom(seedFor(baseSeed, index, 1));
  for (let entry = 0; entry < QUERY_NOISE_DIMS; entry += 1) {
    const dim = Math.floor(random() * DIMS);
    const delta = (random() < 0.5 ? -1 : 1) * 0.03;
    const current = values[dim] ?? 0;
    values[dim] = Math.round((current + delta) * 10000) / 10000;
  }
  return values;
}

function syntheticContent(prefix: string, index: number): string {
  const topic = TOPICS[index % TOPICS.length] ?? 'life';
  const detail = DETAILS[(index * 7 + 3) % DETAILS.length] ?? 'the day';
  return `Synthetic ${prefix} memory ${index}: the user mentioned ${topic} during ${detail} (synthnote${index}).`;
}

function syntheticQuery(index: number): string {
  const topic = TOPICS[index % TOPICS.length] ?? 'life';
  return `${topic} synthnote${index}`;
}

function accountPrefix(accountIndex: number): string {
  return String.fromCharCode(97 + (accountIndex % 26));
}

async function seedAccountMemories(
  db: Db,
  userId: string,
  prefix: string,
  count: number,
  baseSeed: number,
  includeDetails: boolean,
): Promise<void> {
  const space = await ensurePrivateSpace(db, userId);
  const now = Date.now();
  await withUser(db, userId, async (tx) => {
    for (let start = 0; start < count; start += SEED_BATCH_SIZE) {
      const end = Math.min(count, start + SEED_BATCH_SIZE);
      const params: unknown[] = [];
      const rows: string[] = [];
      for (let index = start; index < end; index += 1) {
        const offset = params.length;
        params.push(
          `mem_bench_${prefix}_${index}`,
          userId,
          KINDS[index % KINDS.length] ?? 'fact',
          syntheticContent(prefix, index),
          0.65 + (index % 30) / 100,
          includeDetails && index % 23 === 0,
          space.id,
          vectorLiteral(sparseVector(seedFor(baseSeed, index))),
          'openai/text-embedding-3-small',
          DIMS,
          new Date(now - index * 3_600_000).toISOString(),
        );
        rows.push(`($${offset + 1}, $${offset + 2}::uuid, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}::uuid, $${offset + 8}::extensions.vector, $${offset + 9}, $${offset + 10}, $${offset + 11})`);
      }
      await tx.query(
        `INSERT INTO bob.memories (id, user_id, kind, content, confidence, sensitive, space_id, embedding, embedding_model, embedding_dim, created_at)
         VALUES ${rows.join(', ')}`,
        params,
      );
    }
  });
}

async function exactHybridIds(
  db: Db,
  userId: string,
  queryText: string,
  embedding: number[],
  topK: number,
): Promise<string[]> {
  return withUser(db, userId, async (tx) => {
    // Force brute-force exact search: the same SQL function without the HNSW/GIN indexes.
    await tx.query(
      `select set_config('enable_indexscan', 'off', true),
              set_config('enable_bitmapscan', 'off', true),
              set_config('enable_indexonlyscan', 'off', true)`,
    );
    const rows = await tx.query<{ id: string }>(
      'SELECT id FROM bob.match_memories($1, $2::extensions.vector, $3)',
      [queryText, vectorLiteral(embedding), topK],
    );
    return rows.map((row) => String(row.id));
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function recordingEmbedder(inner: Embedder, seen: Map<string, number[]>): Embedder {
  return {
    modelId: inner.modelId,
    dim: inner.dim,
    embedMany: (texts) => inner.embedMany(texts),
    async embed(text, options) {
      const vector = await inner.embed(text, options);
      seen.set(text, vector);
      return vector;
    },
  };
}

function replayEmbedder(vectors: ReadonlyMap<string, number[]>, random: () => number): Embedder {
  return {
    modelId: 'replay-log-normal-p50-399-p95-1162',
    dim: DIMS,
    embedMany: async (texts) => texts.map((text) => vectors.get(text) ?? sparseVector(seedFor(1, text.length))),
    async embed(text) {
      await delay(replayDelayMs(random));
      const vector = vectors.get(text);
      if (vector === undefined) throw new Error('replay embedder has no vector for the query text');
      return [...vector];
    },
  };
}

async function readHardware(db: Db): Promise<string> {
  const cpu = os.cpus()[0];
  const totalGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const freeGb = Math.round((os.freemem() / 1024 ** 3) * 10) / 10;
  let pgVersion = 'unknown';
  try {
    const [row] = await db.query<{ version: string }>("select current_setting('server_version') as version");
    if (row !== undefined) pgVersion = `PostgreSQL ${row.version}`;
  } catch {
    // The hardware line is best-effort; the measurement below still fails loudly if the DB is unusable.
  }
  return `${os.platform()} ${os.arch()} ${os.release()}, ${os.cpus().length} vCPU (${cpu?.model ?? 'unknown CPU'}), ${totalGb} GB RAM (${freeGb} GB free), Node ${process.version}, ${pgVersion}`;
}

function latencySummary(values: readonly number[]): { p50Ms: number; p95Ms: number; p99Ms: number } {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
  };
}

async function exactRecall(
  db: Db,
  targetUserId: string,
  queryText: string,
  vector: number[],
  retrievalIds: readonly string[],
  topK: number,
): Promise<number> {
  const exact = await exactHybridIds(db, targetUserId, queryText, vector, topK);
  if (exact.length === 0) return 1;
  const returned = new Set(retrievalIds);
  return exact.filter((id) => returned.has(id)).length / exact.length;
}

interface MeasuredSample {
  elapsedMs: number;
  retrieval: RetrievalResult;
  vector: number[] | undefined;
}

async function measureOneQuery(
  db: Db,
  targetUserId: string,
  index: number,
  text: string,
  embedder: Embedder,
  options: BenchOptions,
  seen: ReadonlyMap<string, number[]>,
): Promise<MeasuredSample> {
  const started = performance.now();
  const { result } = startMemoryRetrieval(db, targetUserId, text, {
    embedder,
    journal: () => undefined,
    topK: options.topK,
  });
  const retrieval = await result;
  return {
    elapsedMs: performance.now() - started,
    retrieval,
    vector: options.embedder === 'replay' ? queryVector(options.seed, index) : seen.get(text),
  };
}

function countForeignIds(ids: readonly string[], ownPrefix: string): number {
  let count = 0;
  for (const id of ids) if (!id.startsWith(ownPrefix)) count += 1;
  return count;
}

async function measureQueries(
  db: Db,
  targetUserId: string,
  queries: readonly string[],
  embedder: Embedder,
  options: BenchOptions,
): Promise<{ latencies: number[]; fallbackCount: number; recallMean: number; exactChecked: number; foreignLeaks: number }> {
  const latencies: number[] = [];
  const seen = new Map<string, number[]>();
  const measuredEmbedder = options.embedder === 'live' ? recordingEmbedder(embedder, seen) : embedder;
  let fallbackCount = 0;
  let recallSum = 0;
  let exactChecked = 0;
  let foreignLeaks = 0;
  const ownPrefix = 'mem_bench_a_';
  for (let index = 0; index < options.warmup + options.queries; index += 1) {
    const text = queries[index] ?? '';
    const sample = await measureOneQuery(db, targetUserId, index, text, measuredEmbedder, options, seen);
    if (index < options.warmup) continue;
    latencies.push(sample.elapsedMs);
    if (sample.retrieval.degraded) fallbackCount += 1;
    const returnedIds = sample.retrieval.memories.map((memory) => memory.id);
    foreignLeaks += countForeignIds(returnedIds, ownPrefix);
    if (sample.vector === undefined) continue;
    recallSum += await exactRecall(db, targetUserId, text, sample.vector, returnedIds, options.topK);
    exactChecked += 1;
  }
  return {
    latencies,
    fallbackCount,
    recallMean: exactChecked === 0 ? 0 : recallSum / exactChecked,
    exactChecked,
    foreignLeaks,
  };
}

function liveEmbedder(): Embedder {
  if ((process.env.AI_GATEWAY_API_KEY ?? '') === '') {
    throw new Error('--embedder=live needs AI_GATEWAY_API_KEY for the real AI Gateway query embedder');
  }
  refuseProductionKey();
  return createEmbedder();
}

async function runBenchmark(options: BenchOptions): Promise<BenchSummary> {
  const live = options.embedder === 'live' ? liveEmbedder() : null;
  const [{ createTestDb, addAccount, asDb, closeTestDb }, { releaseDatabase }] = await Promise.all([
    import('../tests/support/test-db.ts'),
    import('../tests/support/pg-template.ts'),
  ]);
  const testDb = await createTestDb();
  const db = asDb(testDb);
  const databaseName = (testDb as unknown as { databaseName?: string }).databaseName;
  try {
    const target = await addAccount(testDb);
    const others = [];
    for (let index = 0; index < options.otherAccounts; index += 1) others.push(await addAccount(testDb));
    const startedSeed = performance.now();
    await seedAccountMemories(db, target.userId, accountPrefix(0), options.memories, options.seed, true);
    for (let index = 0; index < others.length; index += 1) {
      const other = others[index];
      if (other === undefined) continue;
      await seedAccountMemories(db, other.userId, accountPrefix(index + 1), options.otherRows, options.seed + 1000 * (index + 1), false);
    }
    const seedMs = performance.now() - startedSeed;
    const queries = Array.from({ length: options.warmup + options.queries }, (_, index) => syntheticQuery(index));
    const vectors = new Map<string, number[]>();
    for (let index = 0; index < queries.length; index += 1) {
      const text = queries[index];
      if (text !== undefined) vectors.set(text, queryVector(options.seed, index));
    }
    const embedder = live ?? replayEmbedder(vectors, createSeededRandom(options.seed));
    const measured = await measureQueries(db, target.userId, queries, embedder, options);
    const latencies = latencySummary(measured.latencies);
    const hardware = await readHardware(db);
    console.error(`seeded ${options.memories} target memories + ${options.otherAccounts} x ${options.otherRows} other-account rows in ${Math.round(seedMs)} ms`);
    return {
      mode: options.embedder,
      seed: options.seed,
      queries: measured.latencies.length,
      warmup: options.warmup,
      memories: options.memories,
      otherAccounts: options.otherAccounts,
      otherRows: options.otherRows,
      topK: options.topK,
      ...latencies,
      fallbackCount: measured.fallbackCount,
      fallbackRate: measured.fallbackCount / Math.max(1, measured.latencies.length),
      recallMean: measured.recallMean,
      exactChecked: measured.exactChecked,
      foreignLeaks: measured.foreignLeaks,
      maxP95Ms: options.maxP95Ms,
      maxFallbackRate: options.maxFallbackRate,
      minRecall: options.minRecall,
      hardware,
      hedgeDelayMs: resolveEmbedHedgeMs(),
    };
  } finally {
    await closeTestDb(testDb);
    if (databaseName !== undefined) await releaseDatabase(databaseName).catch(() => undefined);
  }
}

function reportLines(summary: BenchSummary): string[] {
  const lines = [
    `memory search benchmark — mode: ${summary.mode === 'replay' ? 'REPLAY (NOT live latency proof)' : 'LIVE (real AI Gateway query embeddings)'}`,
    `sample: ${summary.queries} measured queries after ${summary.warmup} warm-up (seed ${summary.seed}); memories: ${summary.memories} target + ${summary.otherAccounts} x ${summary.otherRows} other-account rows; topK=${summary.topK}`,
    `hardware: ${summary.hardware}`,
    `p50 ${summary.p50Ms.toFixed(1)} ms | p95 ${summary.p95Ms.toFixed(1)} ms | p99 ${summary.p99Ms.toFixed(1)} ms`,
    `fallback rate ${(summary.fallbackRate * 100).toFixed(2)}% (${summary.fallbackCount}/${summary.queries}); recall@${summary.topK} vs exact hybrid ${summary.recallMean.toFixed(3)} over ${summary.exactChecked} exact checks; foreign-account leaks ${summary.foreignLeaks}`,
    `bounds: p95 < ${summary.maxP95Ms} ms, fallback <= ${(summary.maxFallbackRate * 100).toFixed(2)}%, recall >= ${summary.minRecall.toFixed(3)}; retrieval hedge BOB_MEMORY_EMBED_HEDGE_MS code default ${DEFAULT_EMBED_HEDGE_MS} ms (this run resolves ${summary.hedgeDelayMs} ms)`,
  ];
  if (summary.mode === 'replay') {
    lines.push(
      `replay distribution: log-normal, median ${REPLAY_LATENCY.medianMs} ms, p95 ${REPLAY_LATENCY.p95Ms} ms (mu=${REPLAY_MU.toFixed(4)}, sigma=${REPLAY_SIGMA.toFixed(4)}), independent draw per embedding attempt`,
    );
  }
  return lines;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const summary = await runBenchmark(options);
  for (const line of reportLines(summary)) console.log(line);
  const failures = evaluateBounds(summary);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL: ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log('GO: all bounds passed');
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
