/**
 * Picture-latency stages (plan 42.1, Lever A instrumentation): one bounded journal line per stage of a show_picture
 * flow, so a cold run can be split into search, candidate download, vet, store and send instead of one whole-flow `ms`.
 * Trigger: service.ts (search, vet, store), fetch.ts (a 429 retry hop) and voice/device-tools.ts (the send) call
 * pictureStage.
 * Steps: writes v2.picture_stage with the stage, the optional turn, the candidate index, the picture source, the
 *   stage's ms and bytes, the cache decision and a closed reason.
 * Outcome: one journal line; a caller's throw is not this module's (the logger never throws).
 * Journal: v2.picture_stage. Never a query, URL, caption, source text, image bytes, picture, user or device id.
 */
import { moduleJournal } from '../../platform/logger.ts';

const journal = moduleJournal('devices');

/** The picture source a stage belongs to; the Openverse search is `openverse`, a candidate its Openverse source. */
export type PictureSource = 'openverse' | 'wikimedia' | 'nasa' | 'saved';

/** The closed stage set; a new stage is a deliberate change to the measurement table. */
export type PictureStage =
  | 'search_start'
  | 'search_done'
  | 'candidate_start'
  | 'candidate_fetched'
  | 'vet_start'
  | 'vet_done'
  | 'stored'
  | 'sent'
  | 'failed';

/**
 * The closed reason set. `retry` and `fallback` are not failures: they mark a 429 retry hop and a 640->960 width
 * fallback that both belong to the stage table. Vet verdicts reuse their fixed codes.
 */
type StageReason =
  | 'ok'
  | 'retry'
  | 'fallback'
  | 'hit'
  | 'miss'
  | 'no_results'
  | 'no_image'
  | 'unsure'
  | 'timeout'
  | 'error'
  | 'oversize'
  | 'type'
  | 'redirect'
  | 'http'
  | 'abort'
  | 'rate_limited'
  | 'not_connected'
  | 'pass'
  | 'unsafe'
  | 'off_topic'
  | 'text'
  | 'unparsed'
  | 'truncated';

export interface StageFields {
  /** The turn the flow ran for, when the caller knows it (a device turn or a speculative start). */
  turnId?: string | undefined;
  /** The 0-based candidate index within the flow's fetch set. */
  candidate?: number | undefined;
  pictureSource?: PictureSource | undefined;
  ms?: number | undefined;
  bytes?: number | undefined;
  cache?: 'hit' | 'miss' | undefined;
  reason?: StageReason | undefined;
  /** The vet's model id on a vet stage (a fixed constant, never a user or provider id). */
  model?: string | undefined;
}

/** Writes one stage line; absent fields are left out rather than sent as null. */
export function pictureStage(stage: PictureStage, fields: StageFields = {}): void {
  journal('v2.picture_stage', {
    ...(fields.turnId === undefined || fields.turnId === '' ? {} : { turn_id: fields.turnId }),
    stage,
    ...(fields.candidate === undefined ? {} : { candidate: fields.candidate }),
    ...(fields.pictureSource === undefined ? {} : { picture_source: fields.pictureSource }),
    ...(fields.ms === undefined ? {} : { ms: Math.max(0, Math.round(fields.ms)) }),
    ...(fields.bytes === undefined ? {} : { bytes: Math.max(0, Math.round(fields.bytes)) }),
    ...(fields.cache === undefined ? {} : { cache: fields.cache }),
    ...(fields.reason === undefined ? {} : { reason: fields.reason }),
    ...(fields.model === undefined ? {} : { model: fields.model }),
  });
}

/** The stage source of an Openverse candidate: `nasa` is the Flickr-hosted NASA source, every other allowlisted one
 *  is Wikimedia (the only other source the query asks for). */
export function candidateSource(sourceName: string): PictureSource {
  return sourceName.toLowerCase() === 'nasa' ? 'nasa' : 'wikimedia';
}
