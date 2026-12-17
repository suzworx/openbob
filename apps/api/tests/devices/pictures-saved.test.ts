/** The saved picture set (I-42.6-a): the committed manifest holds its bounds, and the choice prefers a tag match. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PICTURE_VET_MODEL_ID } from '@bob/ai';
import { chooseSaved, readManifest, savedBytes, savedSet, type SavedPicture } from '../../src/devices/pictures/saved.ts';

const VET = { model: PICTURE_VET_MODEL_ID, verdict: 'show' } as const;
const SET: SavedPicture[] = [
  { file: 'cat.jpg', tags: ['cat', 'kitten', 'animal'], caption: 'a cat', source: 'CC0', vet: VET },
  { file: 'moon.jpg', tags: ['moon', 'space'], caption: 'the Moon', source: 'Public domain', vet: VET },
  { file: 'saturn.jpg', tags: ['saturn', 'planet', 'space'], caption: 'the planet Saturn', source: 'Public domain', vet: VET },
];

describe('chooseSaved', () => {
  it('prefers the entry whose tags match the most query words', () => {
    expect(chooseSaved('a fluffy kitten', SET, () => 0.99)?.file).toBe('cat.jpg');
    expect(chooseSaved('Saturn in space', SET, () => 0)?.file).toBe('saturn.jpg');
    expect(chooseSaved('two kittens', SET, () => 0.99)?.file).toBe('cat.jpg');
  });

  it('picks at random when nothing matches, and null for an empty set', () => {
    expect(chooseSaved('okapi', SET, () => 0)?.file).toBe('cat.jpg');
    expect(chooseSaved('okapi', SET, () => 0.99)?.file).toBe('saturn.jpg');
    expect(chooseSaved('okapi', [], () => 0)).toBeNull();
  });
});

describe('readManifest', () => {
  it('gives [] for a missing, unreadable or malformed manifest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'saved-'));
    writeFileSync(join(dir, 'garbage.json'), '{ not json');
    writeFileSync(join(dir, 'wrong.json'), JSON.stringify([{ file: '../x.png', tags: [], caption: '', source: '', vet: VET }]));
    expect(readManifest(pathToFileURL(join(dir, 'missing.json')))).toEqual([]);
    expect(readManifest(pathToFileURL(dir))).toEqual([]);
    expect(readManifest(pathToFileURL(join(dir, 'garbage.json')))).toEqual([]);
    expect(readManifest(pathToFileURL(join(dir, 'wrong.json')))).toEqual([]);
  });

  it('drops an entry without the vet proof, a verdict that is not show, another model, or the old vetted marker (A8)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'saved-'));
    const good = { file: 'cat.jpg', tags: ['cat'], caption: 'a cat', source: 'CC0', vet: VET };
    const noVet = { file: 'dog.jpg', tags: ['dog'], caption: 'a dog', source: 'CC0' };
    const unsure = { ...noVet, file: 'fox.jpg', vet: { model: PICTURE_VET_MODEL_ID, verdict: 'unsure' } };
    const otherModel = { ...noVet, file: 'owl.jpg', vet: { model: 'some/other-model', verdict: 'show' } };
    const oldMarker = { ...noVet, file: 'bear.jpg', vetted: true };
    writeFileSync(join(dir, 'mixed.json'), JSON.stringify([good, noVet, unsure, otherModel, oldMarker]));
    writeFileSync(join(dir, 'none.json'), JSON.stringify([noVet, unsure, otherModel, oldMarker]));
    expect(readManifest(pathToFileURL(join(dir, 'mixed.json')))).toEqual([good]);
    expect(readManifest(pathToFileURL(join(dir, 'none.json')))).toEqual([]);
  });
});

describe('the committed saved set', () => {
  it('has JPEGs with captions <= 60 and sources <= 40 code points, under 1.5 MB in all', () => {
    const set = savedSet();
    expect(set.length).toBeGreaterThan(0);
    let total = 0;
    for (const entry of set) {
      expect(Array.from(entry.caption).length).toBeLessThanOrEqual(60);
      expect(Array.from(entry.source).length).toBeLessThanOrEqual(40);
      expect(entry.source).not.toMatch(/https?:|www\./i);
      const bytes = savedBytes(entry);
      expect(Array.from(bytes.subarray(0, 3))).toEqual([0xff, 0xd8, 0xff]);
      total += bytes.length;
    }
    expect(total).toBeLessThan(1.5 * 1024 * 1024);
  });

  it('was admitted by the shipping vet: every entry carries its show verdict (42.3)', () => {
    const set = savedSet();
    expect(set.length).toBeGreaterThan(0);
    for (const entry of set) expect(entry.vet).toEqual({ model: PICTURE_VET_MODEL_ID, verdict: 'show' });
  });
});
