import { describe, expect, test } from 'vitest';
import { API, apiOf, down, LOCAL, LOCAL_APK, OS_ACK, packageOf, pair, parseArgs, up } from './portal-local.mjs';
import { LOCK_STALE_MS } from './portal.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const VOLUME_GET = 'shell media volume --stream 3 --get';
const DRIVE = 'shell am broadcast --include-stopped-packages --receiver-foreground -a fun.openbob.box.DEBUG_DRIVE -n fun.openbob.box.local/fun.openbob.box.DebugDriver';
const answer = (code, data) => `Broadcasting: Intent { act=fun.openbob.box.DEBUG_DRIVE }\r\nBroadcast completed: result=${code}${data ? `, data="${data}"` : ''}\r\n`;
const BADGING = (pkg) => `package: name='${pkg}' versionCode='1' versionName='0.1.0'\r\napplication-debuggable\r\n`;
/** Bob's log as `logcat -v uid` prints it: the local Bob (uid 10200) and the household's (10146) side by side. */
const LOG = '11-30 14:00:01.000 10146  900  900 I BobBox  : device_state volume=5 muted=false mode=wake dnd=false mic_off=false silent=false dnd_timed=false guest=false sent=true\r\n' +
  '11-30 14:00:02.000 10200 1200 1200 I BobBox  : state Pairing -> Ready\r\n' +
  '11-30 14:00:02.100 10200 1200 1200 I BobBox  : device_state volume=5 muted=false mode=wake dnd=false mic_off=false silent=false dnd_timed=false guest=false sent=true\r\n';

/** An adb call that fails, recorded first. */
function fail(calls, args) {
  calls.push(args.join(' '));
  throw new Error('adb shell media volume failed (exit 1)');
}

/**
 * A scripted device and PC: each adb call is recorded (args joined); the driver answers `codes` in turn to pair_code
 * (null: he shows none); logcat prints `log`; the API answers `api` times (true or false) to its health check.
 */
function fake({ api = [true], codes = ['ABCD-2345'], log = LOG, apk = LOCAL, build = 0, http = {}, volume = 5, saved = null, setFails = false } = {}) {
  const calls = [];
  // saved: a number is a fresh record from up; an object is the record as written (old or without savedAt).
  const store = { record: typeof saved === 'number' ? { volume: saved, savedAt: NOW } : saved };
  const printed = [];
  const posts = [];
  let started = 0;
  const apiUrls = [];
  const ctx = {
    adb: (args) => {
      const cmd = args.join(' ');
      calls.push(cmd);
      if (cmd.endsWith('--ez pair_code true')) {
        const code = codes.length > 1 ? codes.shift() : codes[0];
        return code ? answer(1, code) : answer(2, 'Bob shows no pairing code');
      }
      const reply = { [`shell pm list packages -U ${LOCAL}`]: `package:${LOCAL} uid:10200\r\n`,
        [VOLUME_GET]: `[v] will get volume\r\n[v] volume is ${volume} in range [0..15]\r\n` }[cmd];
      if (reply) return reply;
      if (cmd.startsWith('logcat ')) return log;
      if (cmd.includes('DEBUG_DRIVE')) return answer(1, 'ok');
      return '';
    },
    log: (line) => printed.push(line),
    sleep: async () => {},
    apiUp: async (url = API) => { apiUrls.push(url); return api.length > 1 ? api.shift() : api[0]; },
    startApi: () => { started++; },
    signIn: async () => 'token-in-memory',
    fetch: async (url, init) => {
      posts.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
      const path = url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '');
      const status = http[path] ?? 200;
      const body = path === '/api/pair/lookup' ? { pairing_id: '5b6f3c2a-0d3e-4c55-9d1f-2b8a7c9e1f00' } : { device_id: 'd', name: 'Bob (local)' };
      return { ok: status < 300, status, json: async () => body };
    },
    exists: () => true,
    badging: () => BADGING(apk),
    build: () => build,
    now: () => NOW,
    savedVolume: { read: () => store.record, write: (record) => { store.record = record; }, clear: () => { store.record = null; } },
  };
  const adb = ctx.adb;
  if (setFails) ctx.adb = (args) => (args.includes('--set') ? fail(calls, args) : adb(args));
  return { ctx, calls, printed, posts, store, apiUrls, started: () => started };
}

describe('arguments', () => {
  test('up, pair and down; --no-build only for up', () => {
    expect(parseArgs(['up', '--no-build', '--serial', 'emulator-5554'])).toEqual({ command: 'up', build: false, serial: 'emulator-5554', any: false, holder: undefined, forceLock: false, serverPort: 7444 });
    expect(parseArgs(['pair', '--server-port', '7454']).serverPort).toBe(7454);
    expect(parseArgs(['down', '--server-port', '7454']).serverPort).toBe(7454);
    for (const bad of [['up', '--server-port'], ['up', '--server-port', '0'], ['up', '--server-port', 'x'], ['up', '--server-port', '70000']]) {
      expect(() => parseArgs(bad), bad.join(' ')).toThrow(/usage/);
    }
    expect(parseArgs(['pair', '--any']).any).toBe(true);
    for (const bad of [[], ['shots'], ['pair', '--no-build'], ['down', '--serial'], ['up', 'extra']]) {
      expect(() => parseArgs(bad), bad.join(' ')).toThrow(/usage/);
    }
  });

  test('reads the package from aapt2 badging', () => {
    expect(packageOf(BADGING(LOCAL))).toBe(LOCAL);
    expect(packageOf(null)).toBeNull();
  });

  test("Bob OS's keys in his device_state are the server's acknowledgement of os_settings", () => {
    expect(OS_ACK.test('device_state volume=5 muted=false mode=wake dnd=false sent=true')).toBe(false);
    expect(OS_ACK.test('device_state volume=5 muted=false mode=wake dnd=false mic_off=false silent=false dnd_timed=false guest=true sent=true')).toBe(true);
  });
});

describe('up', () => {
  test('reverses the port, builds, checks and installs the local Bob, and starts him in front; the household Bob is never named', async () => {
    const box = fake();
    await up(parseArgs(['up']), box.ctx);
    expect(box.calls).toEqual([
      VOLUME_GET,
      'reverse tcp:7444 tcp:7444',
      `install -r ${LOCAL_APK}`,
      `shell pm grant ${LOCAL} android.permission.RECORD_AUDIO`,
      `${DRIVE} --ez link_off false`,
      `shell am force-stop ${LOCAL}`,
      `shell am start -n ${LOCAL}/fun.openbob.box.MainActivity`,
    ]);
    for (const call of box.calls) expect(call).not.toMatch(/(^|\s)fun\.openbob\.box(\s|\/|$)/);
    expect(box.started()).toBe(0);
    expect(box.printed.join('\n')).toMatch(/portal:local --workspace @bob\/android -- pair/);
  });

  test('starts the local API when nothing answers on 7444, and waits for it', async () => {
    const box = fake({ api: [false, false, false, true] });
    await up(parseArgs(['up', '--no-build']), box.ctx);
    expect(box.started()).toBe(1);
    expect(box.printed[0]).toMatch(/starting npm run dev:offline/);
  });

  test('--server-port: checks the server there and reverses the box\'s 7444 to it; never starts dev:offline', async () => {
    const box = fake();
    await up(parseArgs(['up', '--no-build', '--server-port', '7454']), box.ctx);
    expect(box.apiUrls).toEqual([apiOf(7454)]);
    expect(box.calls).toContain('reverse tcp:7444 tcp:7454');
    const idle = fake({ api: [false] });
    await expect(up(parseArgs(['up', '--server-port', '7454']), idle.ctx)).rejects.toThrow(/no local API on http:\/\/127\.0\.0\.1:7454/);
    expect(idle.started()).toBe(0);
  });

  test('refuses an APK that is not the local build, before installing anything', async () => {
    const box = fake({ apk: 'fun.openbob.box' });
    await expect(up(parseArgs(['up']), box.ctx)).rejects.toThrow(/it is fun\.openbob\.box, not fun\.openbob\.box\.local/);
    expect(box.calls.some((c) => c.startsWith('install'))).toBe(false);
  });

  test('a failed build stops it', async () => {
    const box = fake({ build: 1 });
    await expect(up(parseArgs(['up']), box.ctx)).rejects.toThrow(/local build failed/);
  });
});

describe('pair', () => {
  test("approves the code Bob (local) shows through the local server's pairing API, then sees his welcome with os_settings", async () => {
    const box = fake({ codes: [null, 'ABCD-2345'] });
    await pair(parseArgs(['pair']), box.ctx);
    expect(box.posts).toEqual([
      { url: `${API}/api/pair/lookup`, body: { user_code: 'ABCD-2345' }, auth: 'Bearer token-in-memory' },
      { url: `${API}/api/pair/approve`, body: { pairing_id: '5b6f3c2a-0d3e-4c55-9d1f-2b8a7c9e1f00', name: 'Bob (local)' }, auth: 'Bearer token-in-memory' },
    ]);
    const out = box.printed.join('\n');
    expect(out).not.toContain('ABCD-2345');
    expect(out).not.toContain('token-in-memory');
    expect(out).toMatch(/os_settings acknowledged: device_state .*guest=false/);
  });

  test('--server-port: reverses the box\'s 7444 to it and approves through the server there', async () => {
    const box = fake();
    await pair(parseArgs(['pair', '--server-port', '7454']), box.ctx);
    expect(box.calls[0]).toBe('reverse tcp:7444 tcp:7454');
    expect(box.posts.map((p) => p.url)).toEqual([`${apiOf(7454)}/api/pair/lookup`, `${apiOf(7454)}/api/pair/approve`]);
  });

  test("reads only the local Bob's log lines, never the household Bob's", async () => {
    const box = fake({ log: LOG.split('\r\n')[0] });
    await expect(pair(parseArgs(['pair']), box.ctx)).rejects.toThrow(/no device_state with Bob OS's keys/);
  });

  test('a Bob already paired shows no code: nothing to approve', async () => {
    const box = fake({ codes: [null] });
    await pair(parseArgs(['pair']), box.ctx);
    expect(box.posts).toEqual([]);
    expect(box.printed.join('\n')).toMatch(/paired already/);
  });

  test('a code that does not look like one is never sent', async () => {
    const box = fake({ codes: ['$(reboot)'], log: '' });
    await expect(pair(parseArgs(['pair']), box.ctx)).rejects.toThrow(/shows no pairing code/);
    expect(box.posts).toEqual([]);
  });

  test("the server's refusal stops it, with its status only", async () => {
    const box = fake({ http: { '/api/pair/lookup': 404 } });
    await expect(pair(parseArgs(['pair']), box.ctx)).rejects.toThrow('POST /api/pair/lookup answered 404');
  });

  test('needs the local API', async () => {
    const box = fake({ api: [false] });
    await expect(pair(parseArgs(['pair']), box.ctx)).rejects.toThrow(/no local API/);
  });
});

describe('down', () => {
  test('stops the local Bob, brings HOME back and removes the reverse; an already removed one is fine', async () => {
    const box = fake({ saved: 5 });
    const adb = box.ctx.adb;
    box.ctx.adb = (args) => {
      if (args[0] === 'reverse') {
        box.calls.push(args.join(' '));
        throw new Error("adb reverse --remove tcp:7444 failed (exit 1): error: listener 'tcp:7444' not found");
      }
      return adb(args);
    };
    await down(parseArgs(['down']), box.ctx);
    expect(box.calls).toEqual([`shell am force-stop ${LOCAL}`, 'shell media volume --stream 3 --set 5', 'shell am start -a android.intent.action.MAIN -c android.intent.category.HOME',
      'reverse --remove tcp:7444']);
  });

  test('a missing saved volume is left alone, with one line saying so', async () => {
    const box = fake();
    await down(parseArgs(['down']), box.ctx);
    expect(box.calls.some((c) => c.includes('media volume'))).toBe(false);
    expect(box.printed.filter((line) => /no saved music volume/.test(line))).toHaveLength(1);
  });
});

describe('the music volume (C-19-f2: the household Bob copies the stream Bob (local) left)', () => {
  test('up saves the music stream volume before anything changes, and down gives it back before HOME returns, then forgets it', async () => {
    const box = fake({ volume: 5 });
    await up(parseArgs(['up', '--no-build']), box.ctx);
    expect(box.calls[0]).toBe(VOLUME_GET);
    expect(box.store.record).toEqual({ volume: 5, savedAt: NOW });
    expect(box.printed.join('\n')).toContain('adb shell media volume --stream 3 --get');
    await down(parseArgs(['down']), box.ctx);
    const set = box.calls.indexOf('shell media volume --stream 3 --set 5');
    expect(set).toBeGreaterThan(box.calls.indexOf(`shell am force-stop ${LOCAL}`));
    expect(set).toBeLessThan(box.calls.indexOf('shell am start -a android.intent.action.MAIN -c android.intent.category.HOME'));
    expect(box.printed.join('\n')).toContain('adb shell media volume --stream 3 --set 5');
    expect(box.store.record).toBeNull();
  });

  test('a second up keeps the first saved volume (Bob (local) may already have moved the stream)', async () => {
    const box = fake({ volume: 3, saved: 5 });
    await up(parseArgs(['up', '--no-build']), box.ctx);
    expect(box.store.record.volume).toBe(5);
  });

  test('a file older than the lock timeout, or without savedAt, is replaced on up and ignored on down', async () => {
    for (const record of [{ volume: 3, savedAt: NOW - LOCK_STALE_MS - 1 }, { volume: 3 }]) {
      const stale = fake({ volume: 6, saved: record });
      await up(parseArgs(['up', '--no-build']), stale.ctx);
      expect(stale.store.record).toEqual({ volume: 6, savedAt: NOW });
      expect(stale.printed.filter((line) => /stale/.test(line))).toHaveLength(1);
      const old = fake({ saved: record });
      await down(parseArgs(['down']), old.ctx);
      expect(old.calls.some((c) => c.includes('media volume'))).toBe(false);
      expect(old.printed.filter((line) => /stale/.test(line))).toHaveLength(1);
    }
  });

  test('a failed --set is logged and HOME still comes back', async () => {
    const box = fake({ saved: 5, setFails: true });
    await down(parseArgs(['down']), box.ctx);
    expect(box.calls).toContain('shell am start -a android.intent.action.MAIN -c android.intent.category.HOME');
    expect(box.printed.join('\n')).toMatch(/could not set the music volume back to 5/);
  });
});
