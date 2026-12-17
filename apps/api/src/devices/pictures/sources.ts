/**
 * Picture sources (plan 42.1, D-42.1-a, owner decision O51: Openverse only): find a few safe, licensed pictures
 * for a child's word. Same pipeline as the measured probe (scripts/pictures/probe-sources.mjs, evidence
 * docs/plans/evidence/42.1/sources-2026-12-02.md).
 * Trigger: the picture flow calls findCandidates(query, { signal }) and enforces its own 2.5 s budget on the signal.
 * Steps: one Openverse /v1/images/ search (mature=false, page_size 20, source wikimedia, plus nasa only for space
 *   words) with a generic User-Agent; drop results narrower than 400 px, NC/ND or other unusable licences,
 *   SVG/TIFF/GIF/PDF files and titles that read as maps, logos, insignia or charts; ask for the 640 px source thumb
 *   first (A1: the box screen is 1280x800 and a 640 source is the measured target), with Wikimedia's 960 px thumb as
 *   the fallback and the JPEG original itself for a 641-960 px JPEG when 640 does not exist; originals 640 px or
 *   narrower as they are; Flickr's NASA item as its `_z` 640 size with `_b` as the fallback; drop any fetch URL whose
 *   host is not in ALLOWLIST_HOSTS.
 *   Measured on 2026-12-05: Wikimedia serves no 640 thumb (HTTP 400 for every file tried; 500, 960 and 1280 exist),
 *   so `noteThumbWidth` learns the first 400 and later searches use 960 first. Flickr's `_z` is 640 and works.
 * Outcome: up to `limit` candidates with attribution; throws when the signal aborts or the search fails.
 * Journal: none; the query and URLs are never logged.
 * Note: the downloader (fetch.ts) must not follow redirects off ALLOWLIST_HOSTS; it re-checks every hop with isAllowedUrl.
 */
import { z } from 'zod';
import { pictureFetch } from './network.ts';

const API = 'https://api.openverse.org/v1/images/';
/** Generic on purpose: names no project, repo, user or household. */
export const USER_AGENT = 'PictureFetch/1.0';
const MIN_WIDTH = 400;
/** The target source width (A1): a 640-wide image is what the server vets and stores for the 1280x800 box. */
const PREFERRED_THUMB = 640;
/** Wikimedia's next standard step when 640 does not exist; its 960 thumb is what the measured source probe found. */
const FALLBACK_THUMB = 960;
/** The small step for a 641-960 px non-JPEG original, whose native file may be over the fetch cap. */
const SMALL_THUMB = 500;
const USABLE_LICENSES = new Set(['cc0', 'pdm', 'by', 'by-sa']);

/** Hosts a candidate's fetchUrl may point at: Wikimedia uploads, and Flickr where Openverse's NASA items live. */
export const ALLOWLIST_HOSTS: ReadonlySet<string> = new Set(['upload.wikimedia.org', 'live.staticflickr.com']);

const SPACE_WORDS = /\b(rocket|astronaut|space|moon|planet|mars|jupiter|saturn|satellite|shuttle|galaxy|comet|stars?|nebula|telescope)\b/i;
/** Title shapes that read as a non-picture. Shapes, not bare words: "Harbor seal" and "Mountain range" stay. */
const NON_PICTURE_TITLE = /\b(range maps?|distribution (?:area|map)|native area|seal of|coat of arms|postage stamps?|flag of|logos?|maps?|diagrams?|insignia|charts?|emblems?|order of)\b/i;
/** Licences that need a named creator to be credited. */
const NEEDS_CREATOR = new Set(['by', 'by-sa']);
const BAD_FORMAT = /\.(svg|tiff?|pdf|djvu|gif)$/i;
/** Originals in this format are fetched whole when 641-960 px wide instead of downsized to the 500 px thumb. */
const JPEG = /\.jpe?g$/i;
const WIKIMEDIA_ORIGINAL = /^https:\/\/upload\.wikimedia\.org\/wikipedia\/(commons|[a-z]+)\/([0-9a-f])\/([0-9a-f]{2})\/([^/]+)$/;
/** A Wikimedia thumb URL for PREFERRED_THUMB, the one shape whose 400/404 teaches that Commons serves no 640. */
const WIKIMEDIA_640 = /^https:\/\/upload\.wikimedia\.org\/wikipedia\/(?:commons|[a-z]+)\/thumb\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+\/640px-/;
/** A Flickr photo's `_b` (1024 px) URL, rewritten to `_z` (640 px) when the original is wider than 640. */
const FLICKR_B = /^(https:\/\/live\.staticflickr\.com\/[0-9]+\/[0-9]+_[0-9a-z]+)_b\.(jpe?g|png)$/i;

/**
 * Whether Commons serves a 640 px thumb, learned from the first 400 (see the module comment): null until a fetch or
 * the boot warm-up proves it, false turns every later search to the 960 fallback without another 400.
 */
let thumbWidth640: boolean | null = null;

/** Records the 640 availability a Wikimedia 640 fetch answered; anything else leaves the learned value alone. */
export function noteThumbWidth(url: string, status: number): void {
  if (!WIKIMEDIA_640.test(url)) return;
  if (status === 200) thumbWidth640 = true;
  else if (status === 400 || status === 404) thumbWidth640 = false;
}

/** Test seam: forget the learned 640 availability. */
export function resetThumbWidths(): void {
  thumbWidth640 = null;
}

const ResultSchema = z.object({
  url: z.string(),
  width: z.coerce.number().nullish(),
  license: z.string().nullish(),
  license_version: z.string().nullish(),
  title: z.string().nullish(),
  creator: z.string().nullish(),
  source: z.string().nullish(),
});
const BodySchema = z.object({ results: z.array(z.unknown()).default([]) });

type OpenverseResult = z.infer<typeof ResultSchema>;

export interface PictureCandidate {
  fetchUrl: string;
  /** The 960 (or original) URL to try when the 640 source does not exist; omitted when fetchUrl is already the best. */
  fallbackUrl?: string;
  creator: string;
  license: string;
  licenseVersion: string;
  sourceName: string;
  title: string;
}

interface FindOptions {
  space?: boolean;
  limit?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

function searchUrl(query: string, space: boolean): string {
  const params = new URLSearchParams({
    q: query,
    mature: 'false',
    source: space ? 'wikimedia,nasa' : 'wikimedia',
    page_size: '20',
  });
  return `${API}?${params.toString()}`;
}

function usable(r: OpenverseResult): boolean {
  const license = String(r.license ?? '').toLowerCase();
  return (r.width ?? 0) >= MIN_WIDTH
    && USABLE_LICENSES.has(license)
    && !(NEEDS_CREATOR.has(license) && !r.creator?.trim())
    && !NON_PICTURE_TITLE.test(r.title ?? '')
    && !BAD_FORMAT.test(r.url);
}

/** A Wikimedia thumb URL for `width` at the original's path. */
function wikiThumb(m: RegExpExecArray, width: number): string {
  return `https://upload.wikimedia.org/wikipedia/${m[1]}/thumb/${m[2]}/${m[3]}/${m[4]}/${width}px-${m[4]}`;
}

/** A Flickr photo: `_z` (640) for a wider original, `_b` as the fallback; the original itself when it is 640 or less. */
function flickrUrls(match: RegExpExecArray, original: number, originalUrl: string): { fetchUrl: string; fallbackUrl?: string } {
  if (original <= PREFERRED_THUMB) return { fetchUrl: originalUrl };
  return { fetchUrl: `${match[1]}_z.${match[2]}`, fallbackUrl: originalUrl };
}

/** A Wikimedia original wider than 960: the 640 thumb with the 960 fallback, or 960 directly once 640 is known absent. */
function wideWikiUrls(m: RegExpExecArray): { fetchUrl: string; fallbackUrl?: string } {
  if (thumbWidth640 === false) return { fetchUrl: wikiThumb(m, FALLBACK_THUMB) };
  return { fetchUrl: wikiThumb(m, PREFERRED_THUMB), fallbackUrl: wikiThumb(m, FALLBACK_THUMB) };
}

/** A 641-960 px Wikimedia original: the 640 thumb, else the JPEG original / the 500 px thumb for other formats. */
function midWikiUrls(m: RegExpExecArray, url: string): { fetchUrl: string; fallbackUrl?: string } {
  const fallbackUrl = JPEG.test(url) ? url : wikiThumb(m, SMALL_THUMB);
  if (thumbWidth640 === false) return { fetchUrl: fallbackUrl };
  return { fetchUrl: wikiThumb(m, PREFERRED_THUMB), fallbackUrl };
}

/**
 * The 640 fetch first, with the fallback to use when Commons has no such width (URLs, never bytes):
 * - a Wikimedia original wider than 960: the 640 thumb, else the 960 thumb (and 960 first once 640 is known absent);
 * - a 641-960 px Wikimedia original: the 640 thumb, else the JPEG original / the 500 px thumb for other formats;
 * - a 640 px or narrower original: itself (a 640 thumb of it would be an upscale);
 * - a Flickr photo wider than 640: `_z` (640), else `_b`.
 */
function fetchUrlsFor(r: OpenverseResult): { fetchUrl: string; fallbackUrl?: string } {
  const original = r.width ?? 0;
  const flickr = FLICKR_B.exec(r.url);
  if (flickr) return flickrUrls(flickr, original, r.url);
  const m = WIKIMEDIA_ORIGINAL.exec(r.url);
  if (!m || original <= PREFERRED_THUMB) return { fetchUrl: r.url };
  return original > FALLBACK_THUMB ? wideWikiUrls(m) : midWikiUrls(m, r.url);
}

/** True for an https URL on an ALLOWLIST_HOSTS host with no port and no userinfo; the one check for every fetch hop. */
export function isAllowedUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.port === '' && u.username === '' && u.password === '' && ALLOWLIST_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

function toCandidate(raw: unknown): PictureCandidate | null {
  const parsed = ResultSchema.safeParse(raw);
  if (!parsed.success || !usable(parsed.data)) return null;
  const r = parsed.data;
  const { fetchUrl, fallbackUrl } = fetchUrlsFor(r);
  if (!isAllowedUrl(fetchUrl) || (fallbackUrl !== undefined && !isAllowedUrl(fallbackUrl))) return null;
  return {
    fetchUrl,
    ...(fallbackUrl === undefined ? {} : { fallbackUrl }),
    creator: r.creator ?? '',
    license: String(r.license).toLowerCase(),
    licenseVersion: r.license_version ?? '',
    sourceName: r.source ?? '',
    title: r.title ?? '',
  };
}

/** Up to `limit` safe, licensed, allowlisted picture candidates for `query`. Rejects when `signal` aborts. */
export async function findCandidates(query: string, options: FindOptions = {}): Promise<PictureCandidate[]> {
  const { limit = 5, fetchImpl = pictureFetch, signal } = options;
  const space = options.space ?? SPACE_WORDS.test(query);
  signal?.throwIfAborted();
  const res = await fetchImpl(searchUrl(query, space), { headers: { 'User-Agent': USER_AGENT }, signal });
  if (!res.ok) throw new Error(`picture search failed: http ${res.status}`);
  const body = BodySchema.parse(await res.json());
  signal?.throwIfAborted();
  const out: PictureCandidate[] = [];
  for (const raw of body.results) {
    const cand = toCandidate(raw);
    if (cand) out.push(cand);
    if (out.length >= limit) break;
  }
  return out;
}
