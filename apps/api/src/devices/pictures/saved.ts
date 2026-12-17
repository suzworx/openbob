/**
 * The saved picture set (plan 42.6, decision O54; the 42.3 vet on every shown image): 14 cleared pictures (cat, dog,
 * elephant, owl, rabbit, butterfly, banana, Moon, rocket, and more; the target is about 20), each admitted by the
 * production vision check (`vetPicture`, model PICTURE_VET_MODEL_ID) when scripts/pictures/build-saved-set.mjs ran.
 * Trigger: showPicture falls back to one when a live search finds nothing, fetches nothing, times out or errors.
 * Steps: the manifest is read and checked once; an entry must carry the shipping model's 'show' vet verdict
 *   (`vet: { model, verdict }`, A8) and its caption/source bounds, or it is dropped, so a hand-added or unvetted
 *   picture is rejected and the set reads as empty rather than showing something unchecked. chooseSaved prefers the
 *   entry whose tags match the most query words, else picks at random.
 * Outcome: a saved picture with its bytes, or null when the set is empty or unreadable.
 * Journal: none here; showPicture journals the outcome.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { PICTURE_VET_MODEL_ID } from '@bob/ai';
import { CAPTION_MAX, SOURCE_MAX } from './limits.ts';

const DIR = new URL('../../../assets/pictures/', import.meta.url);

const points = (max: number) => z.string().min(1).refine((s) => Array.from(s).length <= max);

/** The proof that this file went through the same vision check as a live picture, at build time. */
const SavedVetSchema = z.object({ model: z.literal(PICTURE_VET_MODEL_ID), verdict: z.literal('show') }).strict();

const SavedPictureSchema = z.object({
  file: z.string().regex(/^[a-z0-9-]+\.jpg$/),
  tags: z.array(z.string().min(1)).min(1),
  caption: points(CAPTION_MAX),
  source: points(SOURCE_MAX),
  vet: SavedVetSchema,
}).strict();

export type SavedPicture = z.infer<typeof SavedPictureSchema>;

const EntriesSchema = z.array(z.unknown());

let cached: SavedPicture[] | null = null;

/** The manifest at `url`, checked entry by entry; empty when it is missing, unreadable or malformed. An entry without
 *  the shipping model's 'show' verdict is dropped, never shown. */
export function readManifest(url: URL): SavedPicture[] {
  try {
    return EntriesSchema.parse(JSON.parse(readFileSync(url, 'utf8'))).flatMap((raw) => {
      const parsed = SavedPictureSchema.safeParse(raw);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

/** The committed set, read once; empty when the manifest is missing or malformed. */
export function savedSet(): SavedPicture[] {
  cached ??= readManifest(new URL('manifest.json', DIR));
  return cached;
}

/** The entry whose tags match the most query words, else a random one; null for an empty set. */
export function chooseSaved(query: string, set: readonly SavedPicture[], random: () => number = Math.random): SavedPicture | null {
  if (set.length === 0) return null;
  const words = new Set(query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).flatMap((w) => [w, w.replace(/e?s$/, '')]));
  let best: SavedPicture | null = null;
  let bestScore = 0;
  for (const entry of set) {
    const score = entry.tags.filter((t) => words.has(t.toLowerCase())).length;
    if (score > bestScore) [best, bestScore] = [entry, score];
  }
  return best ?? set[Math.floor(random() * set.length)] ?? null;
}

/** A saved picture's JPEG bytes. */
export function savedBytes(entry: SavedPicture): Uint8Array {
  return new Uint8Array(readFileSync(new URL(entry.file, DIR)));
}
