import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { boxTurns, checkLines, DEFAULT_LINES, doneSince, estimateOffset, findAdb, findRailway, formatReport, p95, pairNearest, parseArgs,
  parseBoxLog, shotName, screenshot, SHOT_ARGS, copyIn, injectArgs, injected, nightGuard, parseEpochRealtime, parseJournal, quietHours,
  turnRows, verdict, voicedSpan } from './converse.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, 'converse.mjs');
const fixture = (name) => readFileSync(resolve(here, 'fixtures', name), 'utf8');
const BOX_LOG = fixture('multiturn-1.logcat.txt');
const JOURNAL = fixture('journal-multiturn-1.jsonl');
const PICTURES = fixture('pictures-1.logcat.txt');

/** The PC-clock speech of the fixture's three turns: the Portal's clock ran 648 ms behind the PC's. */
const OFFSET = -648;
const SPOKEN = [
  { chars: 38, startMs: 1795742525100, endMs: 1795742527800 },
  { chars: 37, startMs: 1795742550600, endMs: 1795742553200 },
  { chars: 53, startMs: 1795742575900, endMs: 1795742579300 },
];
const rows = () => turnRows({ spoken: SPOKEN, box: boxTurns(parseBoxLog(BOX_LOG)), server: parseJournal(JOURNAL), offsetMs: OFFSET });

/** The picture fixture's two turns: the Portal's clock is the PC's (offset 0); turn 1 shows a picture, turn 2 has none. */
const PICTURE_SPOKEN = [
  { chars: 31, startMs: 1796488681700, endMs: 1796488683700 },
  { chars: 29, startMs: 1796488690900, endMs: 1796488692900 },
];
const pictureRows = () => turnRows({ spoken: PICTURE_SPOKEN, box: boxTurns(parseBoxLog(PICTURES)), server: [], offsetMs: 0 });

/** Runs the CLI with an empty PATH, so a run that tried to reach adb, PowerShell or railway would fail instead. */
function cli(args) {
  const run = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { PATH: '' } });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

describe('clock offset', () => {
  test('takes the sample with the shortest round trip, the Portal clock minus the PC midpoint', () => {
    expect(estimateOffset([
      { beforeMs: 1000, portalMs: 400.5, afterMs: 1120 },
      { beforeMs: 2000, portalMs: 1370, afterMs: 2030 },
      { beforeMs: 3000, portalMs: 2400, afterMs: 3100 },
    ])).toEqual({ offsetMs: -645, rttMs: 30 });
  });

  test('refuses no samples', () => {
    expect(() => estimateOffset([])).toThrow(/no clock sample/);
  });

  test("reads the Portal shell's $EPOCHREALTIME as ms, and refuses a shell without it", () => {
    expect(parseEpochRealtime('1795742967.297117\r\n')).toBeCloseTo(1795742967297.117, 2);
    expect(() => parseEpochRealtime('\r\n')).toThrow(/EPOCHREALTIME/);
    expect(() => parseEpochRealtime('$EPOCHREALTIME')).toThrow(/EPOCHREALTIME/);
  });
});

/** A PCM16 mono WAV at `rate`: `parts` are [ms, amplitude] runs of a 440 Hz tone (amplitude 0 is silence). */
function wav(rate, parts) {
  const samples = parts.flatMap(([ms, amp]) => Array.from({ length: (rate * ms) / 1000 }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * 440 * i) / rate))));
  const out = Buffer.alloc(44 + 2 * samples.length);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + 2 * samples.length, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(2 * samples.length, 40);
  samples.forEach((s, i) => out.writeInt16LE(s, 44 + 2 * i));
  return out;
}

describe('spoken audio', () => {
  test("finds where SAPI's voice starts and ends in its clip: its trailing silence is not speech", () => {
    const span = voicedSpan(wav(22050, [[100, 0], [500, 8000], [800, 0]]));
    expect(span.totalMs).toBe(1400);
    expect(span.startMs).toBeGreaterThanOrEqual(100);
    expect(span.startMs).toBeLessThan(102);
    expect(span.endMs).toBeGreaterThan(598);
    expect(span.endMs).toBeLessThanOrEqual(600);
  });

  test('a quiet voice is found as well (the threshold follows the peak), and a clip that is not a WAV is refused', () => {
    const span = voicedSpan(wav(16000, [[200, 0], [300, 600], [100, 0]]));
    expect(Math.round(span.startMs)).toBe(200);
    expect(Math.round(span.endMs)).toBe(500);
    expect(() => voicedSpan(Buffer.from('not a wav file at all, really not'))).toThrow(/not a PCM16 WAV/);
    expect(() => voicedSpan(wav(16000, [[100, 0]]))).toThrow(/silent/);
  });
});

describe('box log', () => {
  test('parses the BobBox wake, capture and state lines with their epoch ms', () => {
    const events = parseBoxLog(BOX_LOG);
    expect(events[0]).toEqual({ ms: 1795742525231, kind: 'wake', verified: true, tookMs: 133 });
    expect(events[1]).toEqual({ ms: 1795742525233, kind: 'state', from: 'Ready', to: 'Listening' });
    expect(events[2]).toEqual({ ms: 1795742527531, kind: 'capture', by: 'EndOfTurn' });
    expect(events.filter((e) => e.kind === 'state')).toHaveLength(15);
    expect(events.some((e) => e.kind === 'other')).toBe(false);
  });

  test('splits it into three turns: wake, listening, capture end, thinking, speaking, speaking end, ready', () => {
    const turns = boxTurns(parseBoxLog(BOX_LOG));
    expect(turns).toHaveLength(3);
    expect(turns[0]).toEqual({ wakeMs: 1795742525231, verifyMs: 133, listeningMs: 1795742525233, captureEndMs: 1795742527531,
      captureBy: 'EndOfTurn', thinkingMs: 1795742527531, speakingMs: 1795742529534, speakEndMs: 1795742534296, readyMs: 1795742542649,
      pictureMs: null, pictureShownMs: null, pictureFailed: null, pictureFetchMs: null, pictureDecodeMs: null, pictureBytes: null,
      pictureCache: null });
    expect(turns.map((t) => t.verifyMs)).toEqual([133, 123, 125]);
    expect(turns.map((t) => t.readyMs)).toEqual([1795742542649, 1795742567456, 1795742594824]);
  });

  test('parses the picture lines: shown, failed, and fetch/decode/bytes/cache', () => {
    const log = [
      '1000.100 1 1 I BobBox  : picture_fetch_ms=180 picture_decode_ms=45 bytes=84000 cache=miss',
      '1000.200 1 1 I BobBox  : picture_shown ms=210',
      '1000.300 1 1 I BobBox  : picture_failed',
      '1000.400 1 1 I BobBox  : picture_fetch_ms=0 picture_decode_ms=7 bytes=4096 cache=hit',
      '1000.500 1 1 I BobBox  : some other line',
    ].join('\n');
    expect(parseBoxLog(log)).toEqual([
      { ms: 1000100, kind: 'picture_fetch', fetchMs: 180, decodeMs: 45, bytes: 84000, cache: 'miss' },
      { ms: 1000200, kind: 'picture_shown', shownMs: 210 },
      { ms: 1000300, kind: 'picture_failed' },
      { ms: 1000400, kind: 'picture_fetch', fetchMs: 0, decodeMs: 7, bytes: 4096, cache: 'hit' },
    ]);
  });

  test('a turn with a picture carries its first frame, fetch, decode, bytes and cache; a turn without one has none', () => {
    const turns = boxTurns(parseBoxLog(PICTURES));
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ wakeMs: 1796488682853, pictureMs: 1796488684500, pictureShownMs: 210, pictureFetchMs: 180,
      pictureDecodeMs: 45, pictureBytes: 84000, pictureCache: 'miss', pictureFailed: null });
    expect(turns[1]).toMatchObject({ wakeMs: 1796488692000, pictureMs: null, pictureShownMs: null, pictureFetchMs: null,
      pictureDecodeMs: null, pictureBytes: null, pictureCache: null, pictureFailed: null });
  });

  test('a picture that lands just after Ready still belongs to the turn it answers', () => {
    const log = [
      '1000.000 1 1 I BobBox  : wake word heard verified=true took_ms=100',
      '1000.010 1 1 I BobBox  : state Ready -> Listening',
      '1002.000 1 1 I BobBox  : state Listening -> Thinking',
      '1004.000 1 1 I BobBox  : state Thinking -> Speaking',
      '1006.000 1 1 I BobBox  : state Speaking -> Ready',
      '1007.500 1 1 I BobBox  : picture_shown ms=1400',
      '1010.000 1 1 I BobBox  : wake word heard verified=true took_ms=90',
    ].join('\n');
    const turns = boxTurns(parseBoxLog(log));
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ readyMs: 1006000, pictureMs: 1007500, pictureShownMs: 1400 });
    expect(turns[1]).toMatchObject({ wakeMs: 1010000, pictureMs: null });
  });

  test('a picture that failed is recorded and shows no first frame', () => {
    const log = [
      '1000.000 1 1 I BobBox  : wake word heard verified=true took_ms=100',
      '1000.010 1 1 I BobBox  : state Ready -> Listening',
      '1002.000 1 1 I BobBox  : state Listening -> Thinking',
      '1003.000 1 1 I BobBox  : picture_fetch_ms=1200 picture_decode_ms=0 bytes=0 cache=miss',
      '1004.000 1 1 I BobBox  : state Thinking -> Speaking',
      '1006.000 1 1 I BobBox  : picture_failed',
      '1006.100 1 1 I BobBox  : state Speaking -> Ready',
    ].join('\n');
    const [row] = turnRows({ spoken: [{ chars: 10, startMs: 999000, endMs: 999500 }], box: boxTurns(parseBoxLog(log)), server: [], offsetMs: 0 });
    expect(row).toMatchObject({ picture: 'failed', endToPicture: null, pictureShownMs: null, pictureFetchMs: 1200, pictureBytes: 0,
      pictureCache: 'miss' });
  });

  test('a follow-up turn opens on Listening without a wake word, and a refused wake opens none', () => {
    const log = [
      '1000.000 1 1 I BobBox  : wake word heard verified=false took_ms=90',
      '2000.000 1 1 I BobBox  : wake word heard verified=true took_ms=120',
      '2000.010 1 1 I BobBox  : state Ready -> Listening',
      '2002.000 1 1 I BobBox  : turn capture ended by=EndOfTurn frames=20 peak=0.2',
      '2002.000 1 1 I BobBox  : state Listening -> Thinking',
      '2004.000 1 1 I BobBox  : state Thinking -> Speaking',
      '2008.000 1 1 I BobBox  : state Speaking -> Listening',
      '2010.000 1 1 I BobBox  : turn capture ended by=EndOfTurn frames=20 peak=0.2',
      '2010.000 1 1 I BobBox  : state Listening -> Thinking',
      '2012.000 1 1 I BobBox  : state Thinking -> Speaking',
      '2015.000 1 1 I BobBox  : state Speaking -> Ready',
    ].join('\n');
    const turns = boxTurns(parseBoxLog(log));
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ wakeMs: 2000000, speakEndMs: 2008000, readyMs: null });
    expect(turns[1]).toMatchObject({ wakeMs: null, verifyMs: null, listeningMs: 2008000, speakingMs: 2012000, readyMs: 2015000 });
  });

  test('a follow-up window that heard nothing (Speaking -> Listening, NoSpeech, Ready) belongs to the turn before it', () => {
    const turns = boxTurns(parseBoxLog(fixture('converse-1.logcat.txt')));
    expect(turns).toHaveLength(3);
    expect(turns[0]).toMatchObject({ wakeMs: 1795743822819, speakEndMs: 1795743837939, readyMs: 1795743845949 });
    expect(turns[1]).toMatchObject({ wakeMs: 1795743848818, captureBy: 'EndOfTurn', readyMs: 1795743869800 });
  });

  test('the wait ends at -> Ready, or with --follow-up once Bob stops speaking, never on an older line', () => {
    const events = parseBoxLog(BOX_LOG);
    expect(doneSince(events, 1795742525000, false)).toBe(true);
    expect(doneSince(events, 1795742594900, false)).toBe(false);
    const spoke = parseBoxLog('10.000 1 1 I BobBox  : state Speaking -> Listening');
    expect(doneSince(spoke, 9000, false)).toBe(false);
    expect(doneSince(spoke, 9000, true)).toBe(true);
  });
});

describe('server journal', () => {
  test('reads each turn by turn_id in start order; the sent end of turn and the last agent run win', () => {
    const turns = parseJournal(JOURNAL);
    expect(turns).toHaveLength(4);
    expect(turns[0]).toEqual({ startMs: Date.parse('2026-11-27T01:22:05.350Z'), audioMs: 2100, silenceMs: 330, sttMs: 63, prepMs: 667,
      modelMs: 667, agentMs: 1334, replyChars: 60, firstTokenMs: 1046, firstAudioMs: 1654, speculation: 'used', savedMs: 223, toolCalls: 0 });
    expect(turns[1]).toMatchObject({ audioMs: 2100, silenceMs: 340, agentMs: 1584, prepMs: 715, replyChars: 75, speculation: 'discarded',
      savedMs: null });
    expect(turns[2]).toMatchObject({ firstAudioMs: 1803, toolCalls: 1 });
  });

  test('a line that is not a turn event is skipped', () => {
    expect(parseJournal('{"event":"v2.hello"}\n[]\nnull\n{"turn_id":"x"}\n')).toEqual([]);
  });
});

describe('turn matching', () => {
  test('pairs each item with the nearest unused one within the limit, in order', () => {
    const at = (ms) => ({ ms });
    const key = (x) => x.ms;
    const out = pairNearest([at(100), at(200), at(1000), null], [at(190), at(120), at(5000)], key, key, 500);
    expect(out).toEqual([at(120), at(190), null, null]);
  });

  test("lines meet the box's turns on the PC clock and the box's turns meet the server's", () => {
    const out = rows();
    expect(out.map((r) => [r.endToEot, r.thinkToSpeak, r.endToSpeak, r.speaking, r.wakeToReady, r.serverFirstAudio])).toEqual([
      [379, 2003, 2382, 4762, 17418, 1654],
      [402, 2182, 2585, 4305, 16699, 1805],
      [374, 2123, 2497, 5646, 18785, 1803],
    ]);
    expect(out[1].server).toMatchObject({ prepMs: 715 });
  });

  test('a line the box never heard keeps its row, with nothing measured', () => {
    const [row] = turnRows({ spoken: [{ chars: 9, startMs: 1, endMs: 2 }], box: boxTurns(parseBoxLog(BOX_LOG)), server: [],
      offsetMs: OFFSET });
    expect(row).toMatchObject({ turn: 1, chars: 9, captureBy: 'not heard', endToSpeak: null, wakeToReady: null, server: null });
  });

  test('a picture turn measures clip end to its first frame; the turn without a picture keeps dashes', () => {
    const [withPicture, without] = pictureRows();
    expect(withPicture).toMatchObject({ turn: 1, endToEot: 200, endToPicture: 800, picture: 'shown', pictureShownMs: 210,
      pictureFetchMs: 180, pictureDecodeMs: 45, pictureBytes: 84000, pictureCache: 'miss' });
    expect(without).toMatchObject({ turn: 2, endToEot: 200, endToPicture: null, picture: null, pictureShownMs: null,
      pictureFetchMs: null, pictureDecodeMs: null, pictureBytes: null, pictureCache: null });
  });
});

describe('p95', () => {
  test('nearest rank over the non-null values, odd and even counts', () => {
    expect(p95([])).toBeNull();
    expect(p95([null, undefined, NaN])).toBeNull();
    expect(p95([42])).toBe(42);
    expect(p95([10, 20, 30])).toBe(30);
    expect(p95([10, 20, 30, 40])).toBe(40);
    expect(p95(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(19);
    expect(p95(Array.from({ length: 21 }, (_, i) => i + 1))).toBe(20);
    expect(p95([null, 5, null, 1, 9, 3, null])).toBe(9);
  });
});

describe('report', () => {
  test('a timing table and a journal table with p50, p95 and max, and the verdict against the plan targets', () => {
    const text = formatReport(rows(), { stamp: '2026-11-27 17:30', server: 'prod', volume: 60, followUp: false,
      offset: { offsetMs: OFFSET, rttMs: 24 } });
    expect(text).toContain('| Turn | Chars | Wake verify | Speech end -> EOT | EOT by | Server first audio | Think -> speak | Speech end -> ' +
      'Bob speaks | Speaking | Speech end -> picture | Picture | Message -> frame | Fetch | Decode | Bytes | Cache | Wake -> Ready |');
    expect(text).toContain("clip end to the picture's first frame");
    expect(text).toContain('| 1 | 38 | 133 | 379 | EndOfTurn | 1654 | 2003 | 2382 | 4762 | - | - | - | - | - | - | - | 17418 |');
    expect(text).toContain('| p50 |  |  | 379 |  | 1803 | 2123 | 2497 | 4762 | - |  | - | - | - |  |  | 17418 |');
    expect(text).toContain('| p95 |  |  | 402 |  | 1805 | 2182 | 2585 | 5646 | - |  | - | - | - |  |  | 18785 |');
    expect(text).toContain('| max |  |  | 402 |  | 1805 | 2182 | 2585 | 5646 | - |  | - | - | - |  |  | 18785 |');
    expect(text).toContain('| 2 | 2100 | 340 | 65 | 715 | 869 | 1584 | 1224 | 1805 | discarded | - | 75 | 0 |');
    expect(text).toContain('PC-Portal clock offset -648 ms');
    expect(text).toContain('Verdict: speech end -> Bob speaking p50 2.50 s, target <= 1.5 s: MISSED; server first audio p50 1.80 s, target <= 1.2 s: MISSED.');
    expect(text).not.toMatch(/turn_t|favourite|colour/);
  });

  test('the picture metric is in the table with p50, p95 and max; a turn without a picture is all dashes', () => {
    const text = formatReport(pictureRows(), { stamp: '2026-12-05 16:40', server: 'local', volume: 60, followUp: true,
      offset: { offsetMs: 0, rttMs: 18 }, shots: 'data/portal/qa/shots' });
    expect(text).toContain('| 1 | 31 | 120 | 200 | SpeechEnded | - | 518 | 720 | 3580 | 800 | shown | 210 | 180 | 45 | 84000 | miss | 6647 |');
    expect(text).toContain('| 2 | 29 | 118 | 200 | EndOfTurn | - | 1398 | 1600 | 2500 | - | - | - | - | - | - | - | 6200 |');
    expect(text).toContain('| p50 |  |  | 200 |  | - | 958 | 1160 | 3040 | 800 |  | 210 | 180 | 45 |  |  | 6424 |');
    expect(text).toContain('| p95 |  |  | 200 |  | - | 1398 | 1600 | 3580 | 800 |  | 210 | 180 | 45 |  |  | 6647 |');
    expect(text).toContain('| max |  |  | 200 |  | - | 1398 | 1600 | 3580 | 800 |  | 210 | 180 | 45 |  |  | 6647 |');
    expect(text).toContain('Verdict: speech end -> Bob speaking p50 1.16 s, target <= 1.5 s: MET; server first audio p50 unknown; ' +
      'speech end -> picture p50 0.80 s, target <= 2 s: MET (1 shown).');
    expect(text).toContain('Screenshots: data/portal/qa/shots');
    expect(text).not.toMatch(/caption|https?:/);
  });

  test('the verdict says so when Bob never spoke, and meets a target it meets', () => {
    expect(verdict([{ endToSpeak: null, serverFirstAudio: null }])).toMatch(/never started speaking/);
    expect(verdict([{ endToSpeak: 1400, serverFirstAudio: 1100 }, { endToSpeak: 1500, serverFirstAudio: 1300 }]))
      .toBe('Verdict: speech end -> Bob speaking p50 1.45 s, target <= 1.5 s: MET; server first audio p50 1.20 s, target <= 1.2 s: MET.');
  });
});

describe('night volume guard', () => {
  const at = (h, m = 0) => new Date(2026, 10, 26, h, m);
  test('refuses more than 30 from 21:00 to 08:00: the household sleeps', () => {
    for (const time of [at(21), at(23, 30), at(2), at(7, 59)]) expect(() => quietHours(60, time, false)).toThrow(/household sleeps.*--volume 30/);
  });
  test('--inject plays nothing on the PC, so the night guard has nothing to refuse', () => {
    expect(() => nightGuard({ volume: 60, forceLoud: false, inject: false }, at(23))).toThrow(/household sleeps/);
    expect(() => nightGuard({ volume: 60, forceLoud: false, inject: true }, at(23))).not.toThrow();
  });
  test('allows 30 or less at night, anything by day, and --force-loud', () => {
    expect(() => quietHours(30, at(22), false)).not.toThrow();
    expect(() => quietHours(60, at(8), false)).not.toThrow();
    expect(() => quietHours(60, at(20, 59), false)).not.toThrow();
    expect(() => quietHours(60, at(23), true)).not.toThrow();
  });
});

describe('arguments and lines', () => {
  test('defaults: the three colour lines at volume 60, a 1 s gap, prod, no follow-up', () => {
    expect(parseArgs([])).toMatchObject({ lines: DEFAULT_LINES, volume: 60, gapS: 1, server: 'prod', followUp: false, forceLoud: false,
      dryRun: false });
    expect(DEFAULT_LINES).toHaveLength(3);
  });

  test('reads --turns, --volume, --gap-s, --server, --follow-up and --force-loud', () => {
    expect(parseArgs(['--turns', ' Hey Bob, hi | what now ', '--volume', '25', '--gap-s', '0.5', '--server', 'local', '--follow-up',
      '--force-loud'])).toMatchObject({ lines: ['Hey Bob, hi', 'what now'], volume: 25, gapS: 0.5, server: 'local', followUp: true,
      forceLoud: true });
  });

  test('--inject is off by default and on when passed', () => {
    expect(parseArgs([]).inject).toBe(false);
    expect(parseArgs(['--inject']).inject).toBe(true);
  });

  test("--inject hands the clip to a debug build's driver, and says so when no driver took it", () => {
    expect(injectArgs('bob-hear.wav')).toEqual(['shell', 'am', 'broadcast', '--include-stopped-packages', '--receiver-foreground', '-a',
      'org.openbob.box.DEBUG_DRIVE', '-n', 'org.openbob.box/.DebugDriver', '--es', 'hear', 'bob-hear.wav']);
    const answer = (code, data) => `Broadcasting: Intent { act=org.openbob.box.DEBUG_DRIVE }\r\nBroadcast completed: result=${code}${data ? `, data="${data}"` : ''}\r\n`;
    expect(() => injected(answer(1, 'ok'))).not.toThrow();
    expect(() => injected(answer(0))).toThrow(/no debug build answered/);
    expect(() => injected(answer(2, 'the clip is not a 16 kHz mono PCM16 WAV'))).toThrow(/refused the clip: the clip is not a 16 kHz/);
    expect(() => injected('Error: device offline')).toThrow(/did not complete/);
  });

  test('--package drives another build: the driver broadcast and run-as name it; org.openbob.box by default', () => {
    expect(parseArgs([]).pkg).toBe('org.openbob.box');
    expect(parseArgs(['--package', 'org.openbob.box.local']).pkg).toBe('org.openbob.box.local');
    expect(() => parseArgs(['--package', 'not a package'])).toThrow(/--package must be an Android package id/);
    expect(() => parseArgs(['--package'])).toThrow(/unknown option --package/);
    expect(injectArgs('bob-hear.wav', 'org.openbob.box.local')).toEqual(['shell', 'am', 'broadcast', '--include-stopped-packages',
      '--receiver-foreground', '-a', 'org.openbob.box.DEBUG_DRIVE', '-n', 'org.openbob.box.local/org.openbob.box.DebugDriver', '--es', 'hear',
      'bob-hear.wav']);
    expect(copyIn()).toEqual(['shell', 'run-as', 'org.openbob.box', 'cp', '/data/local/tmp/bob-hear.wav', 'files/bob-hear.wav']);
    expect(copyIn('org.openbob.box.local')[2]).toBe('org.openbob.box.local');
  });

  test('--shots takes a directory (off by default) and refuses an empty path', () => {
    expect(parseArgs([]).shots).toBeNull();
    expect(parseArgs(['--shots', 'data/portal/qa/shots']).shots).toBe(resolve(process.env.INIT_CWD || process.cwd(), 'data/portal/qa/shots'));
    expect(() => parseArgs(['--shots', ''])).toThrow(/--shots must be a directory path/);
    expect(() => parseArgs(['--shots', '   '])).toThrow(/--shots must be a directory path/);
    expect(() => parseArgs(['--shots'])).toThrow(/unknown option --shots/);
  });

  test('a screenshot is written as case-NN.png; no PNG or a failed adb is skipped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-converse-shots-'));
    try {
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('not really a picture')]);
      const answer = (stdout, status = 0) => () => ({ status, stdout });
      expect(screenshot('adb', dir, 1, answer(png))).toBe(join(dir, 'case-01.png'));
      expect(readFileSync(join(dir, 'case-01.png'))).toEqual(png);
      expect(shotName(1)).toBe('case-01.png');
      expect(shotName(12)).toBe('case-12.png');
      expect(shotName(100)).toBe('case-100.png');
      expect(SHOT_ARGS).toEqual(['exec-out', 'screencap', '-p']);
      expect(screenshot('adb', dir, 2, answer(Buffer.from('not a png')))).toBeNull();
      expect(screenshot('adb', dir, 3, answer(png, 1))).toBeNull();
      expect(screenshot('adb', dir, 4, () => ({ error: new Error('no adb'), status: null, stdout: null }))).toBeNull();
      expect(screenshot('adb', dir, 5, () => { throw new Error('adb vanished'); })).toBeNull();
      expect(existsSync(join(dir, 'case-02.png'))).toBe(false);
      expect(existsSync(join(dir, 'case-05.png'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with a uid, Bob's log keeps only that app's lines (both Bobs log as BobBox)", () => {
    const log = '10.000 10146 1 1 I BobBox  : state Ready -> Listening\n11.000 10200 2 2 I BobBox  : state Listening -> Thinking\n';
    expect(parseBoxLog(log, '10200')).toEqual([{ ms: 11000, kind: 'state', from: 'Listening', to: 'Thinking' }]);
    expect(parseBoxLog(log, 10146)).toEqual([{ ms: 10000, kind: 'state', from: 'Ready', to: 'Listening' }]);
  });

  test('refuses a bad volume, gap, server or option', () => {
    expect(() => parseArgs(['--volume', '101'])).toThrow(/--volume/);
    expect(() => parseArgs(['--volume', 'loud'])).toThrow(/--volume/);
    expect(() => parseArgs(['--gap-s', '-1'])).toThrow(/--gap-s/);
    expect(() => parseArgs(['--server', 'staging'])).toThrow(/--server/);
    expect(() => parseArgs(['--turns'])).toThrow(/unknown option --turns/);
    expect(() => parseArgs(['--fast'])).toThrow(/unknown option --fast/);
  });

  test('every line starts with "Hey Bob", only the first with --follow-up, and the error never repeats the line', () => {
    expect(() => checkLines(['Hey Bob, hi', 'how are you'], false)).toThrow('line 2 does not start with "Hey Bob": pass --follow-up to omit it');
    expect(() => checkLines(['Hey Bob, hi', 'how are you'], true)).not.toThrow();
    expect(() => checkLines(['hello there'], true)).toThrow(/line 1 does not start with "Hey Bob"$/);
    expect(() => checkLines([], false)).toThrow(/no lines/);
  });

  test('adb: ADB, then WinGet platform-tools, then ANDROID_HOME, then PATH', () => {
    const winget = 'L/Microsoft/WinGet/Packages/Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe/platform-tools/adb.exe';
    const has = (...paths) => (p) => paths.includes(p.replaceAll('\\', '/'));
    expect(findAdb({ env: { ADB: 'X/adb', LOCALAPPDATA: 'L' }, exists: has('X/adb', winget) })).toBe('X/adb');
    expect(findAdb({ env: { LOCALAPPDATA: 'L' }, exists: has(winget) }).replaceAll('\\', '/')).toBe(winget);
    expect(findAdb({ env: { ANDROID_HOME: 'S' }, exists: has('S/platform-tools/adb.exe', 'S/platform-tools/adb') }).replaceAll('\\', '/'))
      .toMatch(/^S\/platform-tools\/adb(\.exe)?$/);
    expect(findAdb({ env: {}, exists: () => false })).toBe('adb');
  });

  test("railway: RAILWAY, then the binary behind npm's railway.cmd shim (spawn without a shell cannot run a .cmd), then PATH", () => {
    const npmBinary = 'R/npm/node_modules/@railway/cli/bin/railway.exe';
    const has = (...paths) => (p) => paths.includes(p.replaceAll('\\', '/'));
    expect(findRailway({ env: { RAILWAY: 'X/railway', APPDATA: 'R' }, exists: has('X/railway', npmBinary) })).toBe('X/railway');
    expect(findRailway({ env: { APPDATA: 'R' }, exists: has(npmBinary) }).replaceAll('\\', '/')).toBe(npmBinary);
    expect(findRailway({ env: {}, exists: () => false })).toBe('railway');
  });
});

describe('dry run', () => {
  test('prints the plan without running anything, and never the lines themselves', () => {
    const run = cli(['--dry-run', '--volume', '25']);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("$ adb shell 'echo $EPOCHREALTIME'");
    expect(run.stdout).toContain('$ adb shell pm list packages -U org.openbob.box ');
    expect(run.stdout).toContain('$ adb logcat -T 1 -v epoch -v uid -s BobBox');
    expect(run.stdout).toContain('line 1 (38 chars): speak at volume 25, then wait for -> Ready (45 s at most), then 1 s');
    expect(run.stdout).toContain('line 3 (53 chars)');
    expect(run.stdout).toContain('$ railway logs -s bob --json --since');
    expect(run.stdout).toMatch(/would write .*converse-\d{8}-\d{6}\.md/);
    expect(run.stdout).not.toMatch(/favourite|colour|joke/);
  });

  test('--follow-up waits for Bob to stop speaking; --server local reads the local journal', () => {
    const run = cli(['--dry-run', '--volume', '25', '--follow-up', '--server', 'local', '--turns', 'Hey Bob, hi|and then']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('line 2 (8 chars): speak at volume 25, then wait for Bob to stop speaking (45 s at most), then 1 s');
    expect(run.stdout).toMatch(/read the newest of .*v2-journal\.log/);
  });

  test('--inject plays each line into Bob\'s mic through the debug driver, not the speaker', () => {
    const run = cli(['--dry-run', '--inject', '--follow-up', '--turns', 'Hey Bob, hi|and then']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('line 1 (11 chars): render a 16 kHz clip at volume 60, play it into Bob\'s mic, then wait for Bob to stop speaking');
    expect(run.stdout).toContain('$ adb push <clip> /data/local/tmp/bob-hear.wav');
    expect(run.stdout).toContain('$ adb shell run-as org.openbob.box cp /data/local/tmp/bob-hear.wav files/bob-hear.wav');
    expect(run.stdout).toContain('--es hear bob-hear.wav');
    expect(run.stdout).not.toContain('speak at volume');
  });

  test('--shots says where each line\'s screenshot goes, and the lines themselves are never printed', () => {
    // --inject keeps the dry run off the night guard's clock, so this test passes at any local hour.
    const run = cli(['--dry-run', '--inject', '--shots', 'data/portal/qa/shots', '--turns', 'Hey Bob, a very private question']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('$ adb exec-out screencap -p >');
    expect(run.stdout).toMatch(/shots[\\/]case-NN\.png/);
    expect(run.stdout).toContain('screenshots in');
    expect(run.stdout).not.toContain('a very private question');
  });

  test('stops before anything runs on a line without "Hey Bob"', () => {
    const run = cli(['--dry-run', '--volume', '25', '--turns', 'Hey Bob, hi|how are you']);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe('portal: line 2 does not start with "Hey Bob": pass --follow-up to omit it\n');
  });
});
