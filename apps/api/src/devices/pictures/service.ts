/**
 * Show a picture (plan 42.4, I-42.4-a): the one flow behind the show_picture tool, for answers, clues, recipes and
 * stories alike.
 * Trigger: the show_picture device tool's callback (bound in the turn by I-42.5-d) calls showPicture.
 * Steps: within a BUDGET_MS total (AbortSignal.timeout joined with the caller's signal, plus a deadline checked
 *   between steps): for a non-clue purpose, the in-process LRU (A4) first reuses the same normalized query's search
 *   and first vetted image (no search/fetch/vet; a winner only needs storing), then findCleared reuses the owner's live
 *   picture already cleared for the same vetKey (purpose + normalized query; I-42.1-lat-b), with no search, fetch or
 *   vet (a lookup failure is a miss); else findCandidates (5), fetchEach (3, same signal and deadline; a 429 candidate
 *   is skipped at once, a 640 source falls back to 960 on 400/404), then the downloads stay parallel while vetPicture
 *   runs on ONE candidate at a time, in download-completion order (A2: the vet shares the turn's model budget, so
 *   concurrent vets made the agent's own call and the vets time out), and the FIRST image whose vet says 'show' wins
 *   and no later vet starts (a candidate ready earlier is vetted earlier, so a slow download never holds a ready one
 *   behind it). A vet that fails transiently (reason error, unparsed or truncated, never a verdict on the bytes) is
 *   retried once on the same bytes, awaited serially, only while the signal is live and before the deadline (A3:
 *   three of four saved stand-ins in the A2 cold run came from one transient vet error); then insertPicture with the
 *   caption (the model's own query, never the source title, <= 60 code points) and a short source ("creator, licence
 *   version", <= 40). A shown picture is put in the LRU for 15 min
 *   only after that same vet verdict (A8): bytes are never cached or shown before the kid-safe check; a 429 candidate
 *   never reaches a vet or the cache, and a cache hit carries the vet verdict it was written with. An abort after the
 *   insert still gives timeout.
 *   On no_results, no_image, timeout or error (never unsure: an unsafe search is not papered over) and while the
 *   caller has not aborted, for any purpose but a clue (I-42.2-fix10), a saved picture (saved.ts, I-42.6-a; each
 *   admitted by the same vetPicture check at build time and recorded in its manifest `vet`, A8, so no unvetted image is
 *   ever shown) is stored the same way within SAVED_MS and returned as 'saved'; an insert that overruns SAVED_MS keeps
 *   the original none.
 * Outcome: { shown: 'picture' | 'saved', pictureId, caption, source } or { shown: 'none', reason }. Never throws.
 * Journal: v2.picture { outcome, cache, source_cache, ms, turn_id? }; outcome is 'shown', 'saved' or the none reason,
 *   cache is the owner's vet cache 'hit'/'miss', source_cache is the in-process LRU 'hit'/'miss'. v2.picture_stage
 *   splits the flow into search, candidate download, vet and store stages (stage.ts).
 *   Never the query, caption, source, key or URL.
 */
import { createHash } from 'node:crypto';
import { PICTURE_VET_MODEL_ID, vetPicture, type DeviceCallbacks, type PictureVetResult } from '@bob/ai';
import type { Db } from '../../platform/db/db.ts';
import { moduleJournal } from '../../platform/logger.ts';
import { fetchEach, type FetchedImage } from './fetch.ts';
import { pictureCache } from './cache.ts';
import { CAPTION_MAX, SOURCE_MAX } from './limits.ts';
import { chooseSaved, savedBytes, savedSet } from './saved.ts';
import { findCandidates, type PictureCandidate } from './sources.ts';
import { candidateSource, pictureStage } from './stage.ts';
import { findCleared, insertPicture } from './store.ts';

const journal = moduleJournal('devices');

const BUDGET_MS = 2500;
/** The saved stand-in's own bound after the budget: its insert overrunning this keeps the original none. */
const SAVED_MS = 500;
const CANDIDATES = 5;
const FETCHES = 3;

type PicturePurpose = Parameters<NonNullable<DeviceCallbacks['showPicture']>>[0]['purpose'];

type NoneReason = 'no_results' | 'no_image' | 'unsure' | 'timeout' | 'error';

type ShowPictureResult =
  | { shown: 'picture' | 'saved'; pictureId: string; caption: string; source: string }
  | { shown: 'none'; reason: NoneReason };

interface ShowOptions {
  now?: () => number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** The turn the flow runs for; only the stage journal reads it, never the picture or the wire. */
  turnId?: string;
}

class Timeout extends Error {}

/** The none reasons a saved picture stands in for; 'unsure' is not one of them. */
const FALLBACK: ReadonlySet<NoneReason> = new Set(['no_results', 'no_image', 'timeout', 'error']);

const LICENCE_NAMES: Readonly<Record<string, string>> = { cc0: 'CC0', pdm: 'Public domain', by: 'CC BY', 'by-sa': 'CC BY-SA' };

/** `text` cut to `max` code points (never splitting a surrogate pair), with an ellipsis when it was longer. */
const cut = (text: string, max: number): string => {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join('').trimEnd()}…`;
};

/** A clue's caption: neutral, so the answer is never stored or on the wire (plan 42.2); the wire needs one code point. */
const CLUE_CAPTION = 'Clue';
/** The model's own query (never the source title, which is unvetted third-party text, often "IMG 4321"); a clue's is neutral. */
const captionOf = (query: string, purpose: PicturePurpose): string =>
  purpose === 'clue' ? CLUE_CAPTION : cut(query.replace(/\s+/g, ' ').trim(), CAPTION_MAX);

/** "Jane Doe, CC BY-SA 4.0"; the creator is shortened first so the licence always fits in SOURCE_MAX. */
function sourceOf(candidate: PictureCandidate): string {
  const licence = [LICENCE_NAMES[candidate.license] ?? candidate.license.toUpperCase(), candidate.licenseVersion].filter(Boolean).join(' ');
  const creator = candidate.creator.replace(/\s+/g, ' ').trim();
  if (!creator) return cut(licence, SOURCE_MAX);
  const room = SOURCE_MAX - Array.from(licence).length - 2;
  return room < 4 ? cut(licence, SOURCE_MAX) : `${cut(creator, room)}, ${licence}`;
}

/** The vet cache key: sha256 of the purpose and the case- and space-normalized query; null for a clue, which is never
 *  cached (its answer is never stored, not even hashed). A cached 'show' is only ever reused for this exact pair. */
const vetKey = (query: string, purpose: PicturePurpose): string | null =>
  purpose === 'clue' ? null : createHash('sha256').update(`${purpose}\n${query.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()}`).digest('hex');

/** The vet reasons a transient provider or output failure leaves behind. A retry may turn any of them into a show; a
 *  verdict on the bytes (unsafe, off_topic, text) is a decision and is never retried (I-42.1-a3). */
const TRANSIENT_VET: ReadonlySet<PictureVetResult['reason']> = new Set(['error', 'unparsed', 'truncated']);

type Attempt = { candidate: PictureCandidate; image: Promise<FetchedImage | null> };
type Shown = { candidate: PictureCandidate; image: FetchedImage };
type Ready = Shown & { index: number };

/** The first candidate whose image vets 'show', in download-completion order. Downloads stay parallel, but only one
 *  vetPicture runs at a time (A2): the vision call shares the turn's model budget, and 2-3 concurrent vets made both
 *  the agent's own call and the vets time out. A candidate joins the queue the moment its own download lands; the
 *  worker vets one and returns at once on 'show', so no later vet starts. A transient failure (error, unparsed or
 *  truncated) is retried once on the same bytes, awaited serially before the next candidate (A3); a verdict on the
 *  bytes is final. A vet that throws counts as unsure; no vet or retry starts once the signal has aborted or the
 *  deadline has passed. */
async function firstShown(
  attempts: readonly Attempt[],
  input: { query: string; purpose: PicturePurpose },
  ctx: { signal: AbortSignal; deadline: number; now: () => number; turnId?: string | undefined },
): Promise<{ winner: Shown | null; fetchedAny: boolean; late: boolean }> {
  const { signal, deadline, now, turnId } = ctx;
  let fetchedAny = false;
  let late = false;
  const ready: Ready[] = [];
  let unfinished = attempts.length;
  let wake: (() => void) | null = null;
  attempts.forEach(({ candidate, image }, index) => {
    void image.then((bytes) => {
      if (bytes === null) return;
      fetchedAny = true;
      ready.push({ candidate, image: bytes, index });
    }).catch(() => undefined).finally(() => {
      unfinished -= 1;
      wake?.();
      wake = null;
    });
  });
  /** The next landed image, waiting while downloads are in flight; null once every download has settled. */
  const nextReady = async (): Promise<Ready | null> => {
    while (ready.length === 0 && unfinished > 0) {
      await new Promise<void>((resolve) => { wake = resolve; });
    }
    return ready.shift() ?? null;
  };
  for (;;) {
    const next = await nextReady();
    if (next === null) break;
    if (signal.aborted || now() >= deadline) {
      late = true;
      break;
    }
    const pictureSource = candidateSource(next.candidate.sourceName);
    /** One vet of these exact bytes, journaled as its own start/done pair; a throw counts as unsure. */
    const vetOnce = async (retry: boolean): Promise<PictureVetResult> => {
      const started = now();
      pictureStage('vet_start', {
        turnId, candidate: next.index, pictureSource, bytes: next.image.bytes.byteLength, model: PICTURE_VET_MODEL_ID,
        ...(retry ? { reason: 'retry' as const } : {}),
      });
      const verdict = await Promise.resolve()
        .then(() => vetPicture(
          { bytes: next.image.bytes, contentType: next.image.contentType, query: input.query, purpose: input.purpose },
          { signal },
        ))
        .catch(() => ({ verdict: 'unsure' as const, reason: 'error' as const }));
      pictureStage('vet_done', {
        turnId, candidate: next.index, pictureSource, ms: now() - started, bytes: next.image.bytes.byteLength, reason: verdict.reason,
      });
      return verdict;
    };
    let verdict = await vetOnce(false);
    // A3: one retry of the same bytes, awaited before the next candidate, only for a transient failure and only with
    // budget and a live signal left. A 'show' ends the flow here, so a retry can never start after the first show.
    if (verdict.verdict !== 'show' && TRANSIENT_VET.has(verdict.reason) && !signal.aborted && now() < deadline) {
      verdict = await vetOnce(true);
    }
    if (verdict.verdict === 'show') return { winner: { candidate: next.candidate, image: next.image }, fetchedAny, late };
  }
  return { winner: null, fetchedAny, late };
}
interface RunContext {
  signal: AbortSignal;
  deadline: number;
  now: () => number;
  fetchImpl?: typeof fetch;
  onHit: () => void;
  onSourceHit: () => void;
  turnId?: string | undefined;
}

/** Stores and returns the in-process winner for `key`; null when nothing is cached (the flow searches). */
async function reuseCachedWinner(
  db: Db, userId: string, input: { query: string; purpose: PicturePurpose }, key: string | null,
  cached: ReturnType<typeof pictureCache.get>, ctx: RunContext,
): Promise<ShowPictureResult | null> {
  const winner = cached?.winner;
  if (winner === null || winner === undefined) return null;
  // A hit carries the vet verdict it was stored with (A8); anything but a 'show' is a miss, never a shortcut.
  if (winner.vet !== 'show') return null;
  ctx.onSourceHit();
  pictureStage('search_start', { turnId: ctx.turnId, pictureSource: 'openverse', cache: 'hit', reason: 'hit' });
  pictureStage('search_done', { turnId: ctx.turnId, pictureSource: 'openverse', ms: 0, cache: 'hit', reason: 'hit' });
  const caption = captionOf(input.query, input.purpose);
  const source = sourceOf(winner.candidate);
  const storeStarted = ctx.now();
  const pictureId = await insertPicture(db, userId, {
    image: winner.image, contentType: winner.contentType, caption, source, ...(key !== null ? { vetKey: key } : {}),
  });
  pictureStage('stored', {
    turnId: ctx.turnId, ms: ctx.now() - storeStarted, bytes: winner.image.byteLength, pictureSource: candidateSource(winner.candidate.sourceName),
  });
  ctx.onHit();
  if (ctx.signal.aborted) throw new Timeout();
  return { shown: 'picture', pictureId, caption, source };
}

/** The candidate list: a cached search without Openverse, else a fresh search put in the LRU (only when non-empty). */
async function candidateList(
  input: { query: string; purpose: PicturePurpose }, key: string | null,
  cached: ReturnType<typeof pictureCache.get>, ctx: RunContext,
): Promise<PictureCandidate[]> {
  if (cached !== null) {
    // The search is cached: skip Openverse and go straight to the downloads (the winner was not cached).
    ctx.onSourceHit();
    pictureStage('search_start', { turnId: ctx.turnId, pictureSource: 'openverse', cache: 'hit', reason: 'hit' });
    pictureStage('search_done', { turnId: ctx.turnId, pictureSource: 'openverse', ms: 0, cache: 'hit', reason: 'hit' });
    return [...cached.candidates];
  }
  const searchStarted = ctx.now();
  pictureStage('search_start', { turnId: ctx.turnId, pictureSource: 'openverse', cache: 'miss' });
  let candidates: PictureCandidate[];
  try {
    candidates = await findCandidates(input.query, { limit: CANDIDATES, signal: ctx.signal, fetchImpl: ctx.fetchImpl });
  } catch (error) {
    pictureStage('search_done', { turnId: ctx.turnId, pictureSource: 'openverse', ms: ctx.now() - searchStarted, reason: 'error' });
    throw error;
  }
  pictureStage('search_done', {
    turnId: ctx.turnId, pictureSource: 'openverse', ms: ctx.now() - searchStarted, cache: 'miss',
    reason: candidates.length === 0 ? 'no_results' : 'ok',
  });
  // An empty search is not worth caching; a real one saves a 0.3-1.5 s Openverse call next time.
  if (key !== null && candidates.length > 0) pictureCache.search(key, candidates);
  return candidates;
}

/** Throws Timeout once the budget is spent or the caller aborted. */
function ensureInTime(ctx: RunContext): void {
  if (ctx.signal.aborted || ctx.now() >= ctx.deadline) throw new Timeout();
}

/** Downloads the candidates in parallel, vets them one at a time as they land, and stores the first vetted show (A2). */
async function fetchVetStore(
  db: Db,
  userId: string,
  input: { query: string; purpose: PicturePurpose },
  key: string | null,
  candidates: readonly PictureCandidate[],
  ctx: RunContext,
): Promise<ShowPictureResult> {
  const { signal, deadline, now, fetchImpl, turnId } = ctx;
  const attempts = fetchEach(candidates, { limit: FETCHES, signal, deadline, fetchImpl, ...(turnId === undefined ? {} : { turnId }) });
  // Each candidate's download is its own stage: a started line now, a fetched line with its bytes and ms the moment
  // its own download lands (never waiting for the others), so the stage table shows a slow candidate holding nothing up.
  attempts.forEach(({ candidate, image }, index) => {
    const pictureSource = candidateSource(candidate.sourceName);
    const candidateStarted = now();
    pictureStage('candidate_start', { turnId, candidate: index, pictureSource });
    image.then((bytes) => {
      pictureStage('candidate_fetched', {
        turnId, candidate: index, pictureSource, ms: Math.max(0, now() - candidateStarted),
        bytes: bytes?.bytes.byteLength ?? 0, reason: bytes === null ? 'no_image' : 'ok',
      });
    }).catch(() => undefined);
  });
  const { winner, fetchedAny, late } = await firstShown(attempts, input, { signal, deadline, now, turnId });
  if (winner === null) {
    if (late) throw new Timeout();
    return { shown: 'none', reason: signal.aborted ? 'timeout' : fetchedAny ? 'unsure' : 'no_image' };
  }
  ensureInTime(ctx);
  const caption = captionOf(input.query, input.purpose);
  const source = sourceOf(winner.candidate);
  // Only now, after the vet said 'show' for these exact bytes, may the winner be cached (A8). A 429 candidate never
  // got here (its download resolved null, so no vet ran), so an unvetted image can be neither shown nor cached.
  if (key !== null) {
    pictureCache.winner(key, { image: winner.image.bytes, contentType: winner.image.contentType, candidate: winner.candidate, vet: 'show' });
  }
  const storeStarted = now();
  const pictureId = await insertPicture(db, userId, {
    image: winner.image.bytes, contentType: winner.image.contentType, caption, source, ...(key !== null ? { vetKey: key } : {}),
  });
  pictureStage('stored', {
    turnId, ms: now() - storeStarted, bytes: winner.image.bytes.byteLength, pictureSource: candidateSource(winner.candidate.sourceName),
  });
  if (signal.aborted) throw new Timeout();
  return { shown: 'picture', pictureId, caption, source };
}

async function run(
  db: Db,
  userId: string,
  input: { query: string; purpose: PicturePurpose },
  ctx: RunContext,
): Promise<ShowPictureResult> {
  const key = vetKey(input.query, input.purpose);
  const cached = key === null ? null : pictureCache.get(key);
  const reused = await reuseCachedWinner(db, userId, input, key, cached, ctx);
  if (reused !== null) return reused;
  if (key !== null) {
    const cleared = await findCleared(db, userId, key).catch(() => null);
    ensureInTime(ctx);
    if (cleared !== null) {
      ctx.onHit();
      return { shown: 'picture', pictureId: cleared.id, caption: cleared.caption, source: cleared.source };
    }
  }
  const candidates = await candidateList(input, key, cached, ctx);
  if (candidates.length === 0) return { shown: 'none', reason: 'no_results' };
  ensureInTime(ctx);
  return fetchVetStore(db, userId, input, key, candidates, ctx);
}

/** Rejects with Timeout as soon as `signal` aborts, so a step that ignores the signal cannot overrun the budget. */
function abortion(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(new Timeout());
    else signal.addEventListener('abort', () => reject(new Timeout()), { once: true });
  });
}

/** A saved picture for `query`, stored for the owner within SAVED_MS; null when there is none, the store fails or
 *  the store overruns (the caller keeps its original none). */
async function saved(db: Db, userId: string, query: string, now: () => number, turnId?: string): Promise<ShowPictureResult | null> {
  const entry = chooseSaved(query, savedSet());
  if (entry === null) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const overrun = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SAVED_MS); });
  const started = now();
  const bytes = savedBytes(entry);
  const store = insertPicture(db, userId, { image: bytes, contentType: 'image/jpeg', caption: entry.caption, source: entry.source })
    .then((pictureId): ShowPictureResult => {
      pictureStage('stored', { turnId, ms: now() - started, bytes: bytes.byteLength, pictureSource: 'saved' });
      return { shown: 'saved', pictureId, caption: entry.caption, source: entry.source };
    }, () => null);
  try {
    return await Promise.race([store, overrun]);
  } finally {
    clearTimeout(timer);
  }
}

/** Finds, fetches, vets and stores one picture for `query` within BUDGET_MS. Never throws. */
export async function showPicture(
  db: Db,
  userId: string,
  input: { query: string; purpose: PicturePurpose },
  options: ShowOptions = {},
): Promise<ShowPictureResult> {
  const now = options.now ?? Date.now;
  const started = now();
  const signal = AbortSignal.any([AbortSignal.timeout(BUDGET_MS), ...(options.signal ? [options.signal] : [])]);
  let cache: 'hit' | 'miss' = 'miss';
  let sourceCache: 'hit' | 'miss' = 'miss';
  const ctx = {
    signal, deadline: started + BUDGET_MS, now, fetchImpl: options.fetchImpl,
    onHit: (): void => { cache = 'hit'; },
    onSourceHit: (): void => { sourceCache = 'hit'; },
    ...(options.turnId === undefined ? {} : { turnId: options.turnId }),
  };
  let result: ShowPictureResult;
  try {
    result = await Promise.race([run(db, userId, input, ctx), abortion(signal)]);
  } catch (error) {
    result = { shown: 'none', reason: error instanceof Timeout || signal.aborted ? 'timeout' : 'error' };
  }
  // Never for a clue (I-42.2-fix10): a saved picture is unrelated to the word (a moon for "sea") and misleads a child.
  if (result.shown === 'none' && FALLBACK.has(result.reason) && input.purpose !== 'clue' && options.signal?.aborted !== true) {
    result = (await saved(db, userId, input.query, now, options.turnId)) ?? result;
  }
  const ms = Math.max(0, Math.round(now() - started));
  if (result.shown === 'none') pictureStage('failed', { turnId: options.turnId, ms, reason: result.reason });
  journal('v2.picture', {
    ...(options.turnId === undefined ? {} : { turn_id: options.turnId }),
    outcome: result.shown === 'none' ? result.reason : result.shown === 'picture' ? 'shown' : 'saved',
    cache,
    source_cache: sourceCache,
    ms,
  });
  return result;
}
