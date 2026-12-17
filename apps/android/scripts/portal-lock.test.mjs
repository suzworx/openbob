// One driver at a time: the Portal lock every device-changing command takes (portal.mjs, "one driver at a time").
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parseArgs as converseArgs } from './converse.mjs';
import { parseArgs as shotsArgs, takesLock as shotsTakesLock } from './os-shots.mjs';
import { parseArgs as localArgs } from './portal-local.mjs';
import { LOCK_HELD, LOCK_STALE_MS, lockHold, lockKey, lockRelease, locksDir, lockStatus, parseArgs as portalArgs, takeLock,
  takesLock as portalTakesLock } from './portal.mjs';

const DIR = '/main/data/portal/locks';
const T0 = Date.parse('2026-11-30T18:00:00.000Z');

/** An in-memory lock folder: `files` by path, `alive` the pids still running, `now` the clock in ms. */
function fakeIo({ pid = 100, alive = [100], now = T0, files = {} } = {}) {
  const io = {
    dir: DIR, pid, files: new Map(Object.entries(files)), logs: [], now: () => io.at, at: now,
    alive: (p) => alive.includes(p),
    read: (file) => io.files.get(file) ?? null,
    create: (file, text) => {
      if (io.files.has(file)) return false;
      io.files.set(file, text);
      return true;
    },
    remove: (file) => { io.files.delete(file); },
    list: () => [...io.files.keys()].map((file) => file.slice(DIR.length + 1)),
    log: (line) => io.logs.push(line),
  };
  return io;
}

const FILE = join(DIR, 'SERIAL1.json');
const lockText = (lock) => `${JSON.stringify(lock, null, 2)}\n`;
const LEAD = { holder: 'portal-bob-os', pid: 200, started_at: '2026-11-30T17:30:00.000Z', command: 'os-shots.mjs walk' };

describe('takeLock', () => {
  test('a free Portal: the lock file names the holder, pid, start and command; release removes it', () => {
    const io = fakeIo();
    const release = takeLock({ key: 'SERIAL1', holder: 'helper', command: 'portal.mjs install' }, io);
    expect(JSON.parse(io.files.get(FILE))).toEqual({ holder: 'helper', pid: 100, started_at: '2026-11-30T18:00:00.000Z', command: 'portal.mjs install' });
    release();
    expect(io.files.has(FILE)).toBe(false);
  });

  test('held by a running driver: exit 3 with who, since when and what; the lock stays theirs', () => {
    const io = fakeIo({ alive: [100, 200], files: { [FILE]: lockText(LEAD) } });
    let error;
    try {
      takeLock({ key: 'SERIAL1', holder: 'helper', command: 'portal.mjs install' }, io);
    } catch (caught) {
      error = caught;
    }
    expect(error.message).toBe('Portal held by portal-bob-os since 2026-11-30T17:30:00.000Z (os-shots.mjs walk); wait, or --force-lock to take it');
    expect(error.exitCode).toBe(LOCK_HELD);
    expect(LOCK_HELD).toBe(3);
    expect(JSON.parse(io.files.get(FILE)).holder).toBe('portal-bob-os');
  });

  test('a lock whose pid is gone is stale: taken over with a note', () => {
    const io = fakeIo({ alive: [100], files: { [FILE]: lockText(LEAD) } });
    takeLock({ key: 'SERIAL1', holder: 'helper', command: 'portal.mjs install' }, io);
    expect(JSON.parse(io.files.get(FILE)).holder).toBe('helper');
    expect(io.logs).toEqual(['taking over a stale Portal lock (pid 200 is gone): portal-bob-os since 2026-11-30T17:30:00.000Z (os-shots.mjs walk)']);
  });

  test('a lock older than 2 hours is stale even while its pid runs', () => {
    const old = { ...LEAD, started_at: new Date(T0 - LOCK_STALE_MS - 1000).toISOString() };
    const io = fakeIo({ alive: [100, 200], files: { [FILE]: lockText(old) } });
    takeLock({ key: 'SERIAL1', holder: 'helper', command: 'portal.mjs install' }, io);
    expect(JSON.parse(io.files.get(FILE)).holder).toBe('helper');
    expect(io.logs[0]).toContain('(older than 2 hours)');
    // Just under 2 hours is still held.
    const fresh = fakeIo({ alive: [100, 200], files: { [FILE]: lockText({ ...LEAD, started_at: new Date(T0 - LOCK_STALE_MS + 1000).toISOString() }) } });
    expect(() => takeLock({ key: 'SERIAL1', holder: 'helper', command: 'x' }, fresh)).toThrow(/^Portal held by/);
  });

  test('an unreadable lock is stale', () => {
    const io = fakeIo({ files: { [FILE]: '{not json' } });
    takeLock({ key: 'SERIAL1', holder: 'helper', command: 'portal.mjs install' }, io);
    expect(io.logs[0]).toMatch(/^taking over a stale Portal lock \(unreadable\)/);
  });

  test('--force-lock takes a held Portal with a warning; the old holder\'s release then leaves the new lock alone', () => {
    const io = fakeIo({ alive: [100, 200] });
    const lead = { ...io, pid: 200 };
    const leadRelease = takeLock({ key: 'SERIAL1', holder: 'portal-bob-os', command: 'os-shots.mjs walk' }, lead);
    takeLock({ key: 'SERIAL1', holder: 'helper', command: 'portal.mjs install', force: true }, io);
    expect(io.logs[0]).toBe('warning: --force-lock takes the Portal from portal-bob-os since 2026-11-30T18:00:00.000Z (os-shots.mjs walk); their run may now fail');
    expect(JSON.parse(io.files.get(FILE)).holder).toBe('helper');
    leadRelease();
    expect(JSON.parse(io.files.get(FILE)).holder).toBe('helper');
  });

  test('release removes only its own lock', () => {
    const io = fakeIo({ alive: [100, 300] });
    const release = takeLock({ key: 'SERIAL1', holder: 'helper', command: 'x' }, io);
    io.files.set(FILE, lockText({ ...LEAD, pid: 300 }));
    release();
    expect(io.files.has(FILE)).toBe(true);
  });
});

describe('lock status and release', () => {
  test('status lists each lock with its holder, start, command and whether it is stale', () => {
    const io = fakeIo({ alive: [100, 200], files: { [FILE]: lockText(LEAD), [join(DIR, 'SERIAL2.json')]: lockText({ ...LEAD, holder: 'helper', pid: 999 }) } });
    expect(lockStatus(io)).toEqual([
      'SERIAL1: held by portal-bob-os since 2026-11-30T17:30:00.000Z (os-shots.mjs walk), pid 200 running',
      'SERIAL2: held by helper since 2026-11-30T17:30:00.000Z (os-shots.mjs walk), pid 999 gone (stale)',
    ]);
    expect(lockStatus(io, 'SERIAL2')).toHaveLength(1);
    expect(lockStatus(fakeIo())).toEqual(['no Portal is locked']);
    expect(lockStatus(io, 'NONE')).toEqual(['NONE: not locked']);
  });

  test('release clears the one lock, or the named one; more than one needs --serial', () => {
    const one = fakeIo({ alive: [100, 200], files: { [FILE]: lockText(LEAD) } });
    expect(lockRelease(one)).toBe('released SERIAL1: was held by portal-bob-os since 2026-11-30T17:30:00.000Z (os-shots.mjs walk)');
    expect(one.files.size).toBe(0);
    expect(lockRelease(one)).toBe('no Portal is locked');
    const two = fakeIo({ files: { [FILE]: lockText(LEAD), [join(DIR, 'SERIAL2.json')]: lockText(LEAD) } });
    expect(() => lockRelease(two)).toThrow('more than one Portal is locked (SERIAL1, SERIAL2): pass --serial <id>');
    lockRelease(two, 'SERIAL2');
    expect([...two.files.keys()]).toEqual([FILE]);
  });
});

describe('where the lock lives and what it is keyed by', () => {
  test('the main checkout\'s data dir: the folder above git\'s common dir, so every worktree shares it', () => {
    const main = resolve('/main-checkout');
    const spawn = (cmd, args) => {
      expect([cmd, ...args]).toEqual(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir']);
      return { status: 0, stdout: `${join(main, '.git')}\n` };
    };
    expect(locksDir({ spawn })).toBe(join(main, 'data', 'portal', 'locks'));
  });

  test('the hardware serial (the same over USB and Wi-Fi), else the adb serial, never a network address', () => {
    expect(lockKey('PORTALSERIAL01', '192.0.2.46:5555')).toBe('PORTALSERIAL01');
    expect(lockKey('', '192.0.2.46:5555')).toBe('wifi-adb');
    expect(lockKey('', 'emulator-5554')).toBe('emulator-5554');
    expect(lockKey('', undefined)).toBe('device');
  });
});

describe('which commands take it', () => {
  test('portal.mjs: install, provision, restore and reboot, never a dry run, check-apk or lock', () => {
    for (const action of ['install', 'provision', 'restore', 'reboot']) {
      expect(portalTakesLock(portalArgs([action, '--serial', 'S'], {}))).toBe(true);
      expect(portalTakesLock(portalArgs([action, '--dry-run', '--serial', 'S'], {}))).toBe(false);
    }
    expect(portalTakesLock(portalArgs(['check-apk'], {}))).toBe(false);
    expect(portalTakesLock(portalArgs(['lock', 'status'], {}))).toBe(false);
  });

  test('portal.mjs reads --holder and --force-lock on the commands that lock, and lock status|release', () => {
    expect(portalArgs(['install', '--holder', 'helper', '--force-lock'], {})).toMatchObject({ holder: 'helper', forceLock: true });
    expect(() => portalArgs(['check-apk', '--force-lock'], {})).toThrow('unknown option --force-lock');
    expect(portalArgs(['lock', 'status'], {})).toMatchObject({ action: 'lock', lock: 'status', serial: undefined });
    expect(portalArgs(['lock', 'release', '--serial', 'S'], {})).toMatchObject({ lock: 'release', serial: 'S' });
    expect(() => portalArgs(['lock'], {})).toThrow('usage: portal.mjs lock status|release|hold [--serial <id>] [--holder <name>] [--minutes <n>]');
  });

  test('os-shots: run, frames, walk, install and link; never logs or record', () => {
    for (const argv of [['run', 'boot'], ['frames', 'boot'], ['walk', 'focus'], ['install'], ['link', 'on']]) {
      expect(shotsTakesLock(shotsArgs([...argv, '--holder', 'helper', '--force-lock']))).toBe(true);
    }
    expect(shotsArgs(['install', '--holder', 'helper'])).toMatchObject({ holder: 'helper', forceLock: false });
    expect(shotsTakesLock(shotsArgs(['logs']))).toBe(false);
    expect(shotsTakesLock(shotsArgs(['record', '5']))).toBe(false);
    expect(() => shotsArgs(['logs', '--force-lock'])).toThrow('unknown option --force-lock for logs');
  });

  test('portal-local up and down, and converse, read --holder and --force-lock', () => {
    expect(localArgs(['up', '--holder', 'helper', '--force-lock'])).toMatchObject({ holder: 'helper', forceLock: true });
    expect(localArgs(['down'])).toMatchObject({ holder: undefined, forceLock: false });
    expect(() => localArgs(['pair', '--force-lock'])).toThrow(/unknown argument --force-lock for pair/);
    expect(converseArgs(['--holder', 'helper', '--force-lock'])).toMatchObject({ holder: 'helper', forceLock: true });
  });
});

describe('lock hold: a prover holds the Portal across many adb steps', () => {
  const HOLD = { key: 'SERIAL1', holder: 'barge-prover', minutes: 15 };

  test('parses hold --holder <name> [--minutes N] (default 15), and release --holder', () => {
    expect(portalArgs(['lock', 'hold', '--holder', 'barge-prover'], {})).toMatchObject({ lock: 'hold', holder: 'barge-prover', minutes: 15 });
    expect(portalArgs(['lock', 'hold', '--holder', 'p', '--minutes', '40', '--serial', 'S'], {})).toMatchObject({ minutes: 40, serial: 'S' });
    expect(portalArgs(['lock', 'release', '--holder', 'p'], {})).toMatchObject({ lock: 'release', holder: 'p' });
    expect(() => portalArgs(['lock', 'hold'], {})).toThrow('lock hold needs --holder <name>');
    expect(() => portalArgs(['lock', 'hold', '--holder', 'p', '--minutes', '0'], {})).toThrow('--minutes takes a positive number');
    expect(() => portalArgs(['lock', 'status', '--minutes', '5'], {})).toThrow('--minutes belongs to lock hold');
    expect(portalTakesLock(portalArgs(['lock', 'hold', '--holder', 'p'], {}))).toBe(false);
  });

  /** The hold's timers, captured: `wait` the N-minute limit, `every` the poll, `end` the process exit. */
  const timers = () => {
    const t = { waits: [], polls: [], ended: 0 };
    return Object.assign(t, { wait: (done, ms) => t.waits.push({ done, ms }), every: (check, ms) => t.polls.push({ check, ms }), end: () => { t.ended += 1; } });
  };

  test('takes the lock as "portal.mjs lock hold" with expires_at, prints the pid, and lets go and exits after N minutes', () => {
    const io = fakeIo();
    const t = timers();
    const line = lockHold(HOLD, io, t);
    expect(JSON.parse(io.files.get(FILE))).toMatchObject({ holder: 'barge-prover', pid: 100, command: 'portal.mjs lock hold',
      expires_at: '2026-11-30T18:15:00.000Z' });
    expect(line).toBe('holding SERIAL1 for barge-prover, pid 100, until 15 minutes pass or `portal.mjs lock release --holder barge-prover` clears it');
    expect(t.waits.map((w) => w.ms)).toEqual([15 * 60 * 1000]);
    t.waits[0].done();
    expect(io.files.has(FILE)).toBe(false);
    expect(t.ended).toBe(1);
  });

  test('the hold polls its lock every 2 s and exits once the lock is gone or no longer its own', () => {
    const io = fakeIo();
    const t = timers();
    lockHold(HOLD, io, t);
    expect(t.polls.map((p) => p.ms)).toEqual([2000]);
    t.polls[0].check();
    expect(t.ended).toBe(0);
    io.files.delete(FILE);
    t.polls[0].check();
    expect(t.ended).toBe(1);
    const other = fakeIo();
    const t2 = timers();
    lockHold(HOLD, other, t2);
    other.files.set(FILE, lockText({ ...LEAD, pid: 200 }));
    t2.polls[0].check();
    expect(t2.ended).toBe(1);
    expect(other.files.has(FILE)).toBe(true);
  });

  test('a hold past its expires_at is stale even while its pid runs (a reused pid cannot keep it)', () => {
    const held = { holder: 'barge-prover', pid: 300, started_at: '2026-11-30T17:50:00.000Z', command: 'portal.mjs lock hold',
      expires_at: '2026-11-30T17:55:00.000Z' };
    const io = fakeIo({ alive: [100, 300], files: { [FILE]: lockText(held) } });
    expect(lockStatus(io)[0]).toContain('(stale)');
    takeLock({ key: 'SERIAL1', holder: 'helper', command: 'portal.mjs install' }, io);
    expect(JSON.parse(io.files.get(FILE)).holder).toBe('helper');
  });

  test('--minutes is capped at the 2 hour stale window', () => {
    expect(portalArgs(['lock', 'hold', '--holder', 'p', '--minutes', '120'], {})).toMatchObject({ minutes: 120 });
    expect(() => portalArgs(['lock', 'hold', '--holder', 'p', '--minutes', '121'], {})).toThrow('--minutes takes at most 120');
  });

  test('a Portal held by another driver is refused with exit 3, like every locked command', () => {
    const io = fakeIo({ alive: [100, 200], files: { [FILE]: lockText(LEAD) } });
    expect(() => lockHold(HOLD, io, () => {})).toThrow(expect.objectContaining({ exitCode: LOCK_HELD }));
  });

  test("release --holder only clears that holder's lock file, never kills, and never touches another holder's lock", () => {
    const held = { holder: 'barge-prover', pid: 300, started_at: '2026-11-30T17:50:00.000Z', command: 'portal.mjs lock hold' };
    const io = fakeIo({ alive: [100, 200, 300], files: { [FILE]: lockText(held), [join(DIR, 'SERIAL2.json')]: lockText(LEAD) } });
    let reads = 0;
    const read = io.read;
    io.read = (file) => { reads += 1; return read(file); };
    io.kill = () => { throw new Error('release must never kill'); };
    expect(lockRelease(io, 'SERIAL1', 'barge-prover')).toBe('released SERIAL1: was held by barge-prover since 2026-11-30T17:50:00.000Z (portal.mjs lock hold)');
    expect(reads).toBe(1);
    expect([...io.files.keys()]).toEqual([join(DIR, 'SERIAL2.json')]);
    expect(lockRelease(io, undefined, 'barge-prover')).toBe('no Portal is locked by barge-prover');
    expect(lockRelease(io, 'SERIAL2', 'barge-prover')).toBe('SERIAL2: not locked by barge-prover');
    expect(io.files.size).toBe(1);
    expect(lockRelease(io, 'SERIAL2')).toContain('released SERIAL2');
  });

  test('lock status takes neither --holder nor --force-lock; release takes --holder only', () => {
    expect(() => portalArgs(['lock', 'status', '--holder', 'p'], {})).toThrow('--holder belongs to lock release|hold');
    expect(() => portalArgs(['lock', 'status', '--force-lock'], {})).toThrow('--force-lock belongs to lock hold');
    expect(() => portalArgs(['lock', 'release', '--force-lock'], {})).toThrow('--force-lock belongs to lock hold');
    expect(portalArgs(['lock', 'hold', '--holder', 'p', '--force-lock'], {})).toMatchObject({ forceLock: true });
  });

  const HELD = { holder: 'barge-prover', pid: 300, started_at: '2026-11-30T17:50:00.000Z', command: 'portal.mjs lock hold',
    expires_at: '2026-11-30T18:05:00.000Z' };

  test("the hold's own --holder runs under the hold: no new lock, and its end leaves the hold's lock untouched", () => {
    const io = fakeIo({ alive: [100, 300], files: { [FILE]: lockText(HELD) } });
    const release = takeLock({ key: 'SERIAL1', holder: 'barge-prover', command: 'portal.mjs install' }, io);
    expect(io.files.get(FILE)).toBe(lockText(HELD));
    release();
    expect(io.files.get(FILE)).toBe(lockText(HELD));
  });

  test('another holder is still refused under a live hold, and an expired hold is stale even for its own holder', () => {
    const io = fakeIo({ alive: [100, 300], files: { [FILE]: lockText(HELD) } });
    expect(() => takeLock({ key: 'SERIAL1', holder: 'helper', command: 'portal.mjs install' }, io))
      .toThrow(expect.objectContaining({ exitCode: LOCK_HELD }));
    const late = fakeIo({ alive: [100, 300], now: Date.parse('2026-11-30T18:10:00.000Z'), files: { [FILE]: lockText(HELD) } });
    takeLock({ key: 'SERIAL1', holder: 'barge-prover', command: 'portal.mjs install' }, late);
    expect(JSON.parse(late.files.get(FILE))).toMatchObject({ holder: 'barge-prover', pid: 100, command: 'portal.mjs install' });
  });

  test('a same-named holder of a non-hold lock (another run) is still refused', () => {
    const io = fakeIo({ alive: [100, 200], files: { [FILE]: lockText(LEAD) } });
    expect(() => takeLock({ key: 'SERIAL1', holder: 'portal-bob-os', command: 'portal.mjs install' }, io))
      .toThrow(expect.objectContaining({ exitCode: LOCK_HELD }));
  });

  test('the top-level usage names lock hold', () => {
    expect(() => portalArgs(['nope'], {})).toThrow('lock status|release|hold [--serial <id>] [--holder <name>] [--minutes <n>]');
  });
});
