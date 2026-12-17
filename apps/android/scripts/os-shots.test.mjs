import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { DRIFT_PIN } from './portal-mock.mjs';
import { broadcastResult, CONFIRM, deviceOf, driveArgs, EVENTS, frameStats, frameVerdict, frontActivity, GATE_PAD, gateOcr, gateShowing, gateSum,
  gateTaps, gfxSummary, install, lastLines, link, logs, npmScript, outDir,
  OS_MOVE, parseArgs, parseProps, parseScenario, parseWalk, profileRows, quietHours, record, run, SCENARIOS, scenarioPath, stampOf, walk } from './os-shots.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const GFX = readFileSync(resolve(here, 'fixtures/gfxinfo-framestats.txt'), 'utf8');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const DRIVE = 'shell am broadcast --include-stopped-packages --receiver-foreground -a org.openbob.box.DEBUG_DRIVE -n org.openbob.box/.DebugDriver';
const LINK_OFF = `${DRIVE} --ez link_off true`;
const LINK_ON = `${DRIVE} --ez link_off false`;
const QUERY_HOME = 'shell cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.HOME';
const RESTART = ['shell am force-stop org.openbob.box', 'shell am start -n org.openbob.box/.MainActivity'];
const RESTART_HOME = ['shell am force-stop org.openbob.box', 'shell am start -a android.intent.action.MAIN -c android.intent.category.HOME'];
const PRECONFIRM = "shell settings put global policy_control 'immersive.preconfirms=*'";
const GRANT_MIC = 'shell pm grant org.openbob.box android.permission.RECORD_AUDIO';
const FRONT = 'shell dumpsys activity activities';
/** `dumpsys activity activities` with `component` in front, as Android 10 prints it. */
const resumed = (component) => `  Stack #0: type=home mode=fullscreen\r\n    mResumedActivity: ActivityRecord{1a2b3c4 u0 ${component} t12}\r\n` +
  `  ResumedActivity: ActivityRecord{1a2b3c4 u0 ${component} t12}\r\n`;
const answer = (code, data) => `Broadcasting: Intent { act=org.openbob.box.DEBUG_DRIVE }\r\nBroadcast completed: result=${code}${data ? `, data="${data}"` : ''}\r\n`;

/** An out dir under the git-ignored data/, removed after `fn`. */
async function withOut(fn) {
  const out = resolve(root, `data/portal/qa/.os-shots-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
  try {
    return await fn(out);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** A scenario file of these steps under `out`, so a test never depends on the shipped ones. */
function scenarioFile(out, steps, name = 'demo') {
  mkdirSync(out, { recursive: true });
  const file = join(out, `${name}.json`);
  writeFileSync(file, JSON.stringify({ about: 'A test scenario.', steps }));
  return file;
}

/** One line of Bob's log: his screen changing from one state to the next. */
const stateLine = (change) => `11-28 16:40:13.000  6702  6702 I BobBox  : state ${change}\r\n`;

/**
 * A scripted Bob box: each adb call is recorded (args joined), and so is each npm script (`npm run <name>`, failing with
 * `npmFails`); the driver takes everything unless `refuse` names a needle in the call, and answers "Bob is not started"
 * to the first `notStartedFor` brighten probes; logcat prints `log`, or fails with `logFails`. `sleep` moves the clock
 * (16:40:12, a weekday afternoon) instead of waiting.
 */
function fakeBox({ home = false, notStartedFor = 0, refuse = {}, kind = 'emulator', at = new Date(2026, 10, 28, 16, 40, 12), npmFails = null,
  log = stateLine('Connecting -> Ready'), logFails = null, front = 'org.openbob.box/.MainActivity', replies = {} } = {}) {
  let clock = at.getTime();
  let probes = 0;
  const calls = [];
  const printed = [];
  const fixed = (cmd) => ({
    'exec-out screencap -p': PNG,
    [FRONT]: front === null ? 'Can\'t find service: activity\r\n' : resumed(front),
    [QUERY_HOME]: home ? '  org.openbob.box/.HomeAlias\r\n' : '  com.android.launcher3/.Launcher\r\n',
    'shell date +%s.%N': `${(clock / 1000).toFixed(9)}\r\n`,
    'shell dumpsys gfxinfo org.openbob.box framestats': GFX,
  })[cmd];
  const driver = (cmd) => {
    if (cmd.endsWith('--es event brighten') && probes++ < notStartedFor) return answer(2, 'Bob is not started');
    const refusal = Object.entries(refuse).find(([needle]) => cmd.includes(needle));
    return refusal ? answer(...refusal[1]) : answer(1, 'ok');
  };
  const reply = (cmd, args) => {
    if (args[0] === 'pull') writeFileSync(args[2], 'mp4');
    if (cmd.includes('DEBUG_DRIVE')) return driver(cmd);
    if (cmd.startsWith('logcat ') && logFails) throw new Error(`adb ${cmd} failed (exit 1): ${logFails}`);
    if (cmd.startsWith('logcat ')) return log;
    return replies[cmd] ?? fixed(cmd) ?? '';
  };
  const ctx = {
    // A hardware run's pending copy of the household's values: never the real one under data/.
    pending: join(tmpdir(), `os-shots-household-${process.pid}-${Math.random().toString(36).slice(2)}.json`),
    adb: (args) => {
      const cmd = args.join(' ');
      calls.push(cmd);
      return reply(cmd, args);
    },
    npm: (name) => {
      calls.push(`npm run ${name}`);
      if (npmFails) throw new Error(`npm run ${name} failed (exit 1): ${npmFails}`);
    },
    spawnAdb: (args) => {
      calls.push(`spawn ${args.join(' ')}`);
      return { done: Promise.resolve(0), kill() {} };
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => new Date(clock),
    log: (line) => printed.push(line),
    device: deviceOf(kind === 'emulator' ? { 'ro.product.model': 'Android SDK built for x86_64', 'ro.kernel.qemu': '1', 'ro.build.version.release': '10' }
      : { 'ro.product.model': 'PortalGo', 'ro.build.version.release': '10' }, false),
  };
  return { ctx, calls, printed };
}

describe('arguments', () => {
  test('each command takes its own options; an unknown or misplaced one is refused', () => {
    const opts = parseArgs(['run', 'ready', '--record', '--serial', 'emulator-5554', '--out', 'qa/x', '--force-loud'], { cwd: root });
    expect(opts.command).toBe('run');
    expect(opts.scenario).toBe(resolve(SCENARIOS, 'ready.json'));
    expect(opts.out).toBe(resolve(root, 'qa/x'));
    expect([opts.record, opts.serial, opts.forceLoud, opts.frames, opts.any]).toEqual([true, 'emulator-5554', true, false, false]);
    expect(parseArgs(['frames', 'speaking'], { cwd: root }).frames).toBe(true);
    expect(parseArgs(['install', '--any'], { cwd: root }).any).toBe(true);
    expect(parseArgs(['record', '12'], { cwd: root }).seconds).toBe(12);
    expect(parseArgs(['link', 'on'], { cwd: root }).on).toBe(true);
    expect(parseArgs(['logs'], { cwd: root }).command).toBe('logs');
    for (const bad of [[], ['shoot'], ['run'], ['record'], ['record', '0'], ['record', '181'], ['record', '2.5'], ['link', 'maybe'],
      ['install', '--record'], ['install', '--apk', 'a.apk'], ['logs', '--out'], ['run', 'ready', '--serial'], ['run', 'ready', '--recrod'],
      ['logs', 'extra']]) {
      expect(() => parseArgs(bad, { cwd: root }), bad.join(' ')).toThrow(/usage|unknown|must|needs/);
    }
  });

  test('a scenario is a path from where npm ran, or the name of a shipped one', () => {
    expect(scenarioPath('speaking', root)).toBe(resolve(SCENARIOS, 'speaking.json'));
    expect(scenarioPath('apps/android/scripts/scenarios/ready.json', root)).toBe(resolve(SCENARIOS, 'ready.json'));
  });
});

describe('the device guard', () => {
  const props = parseProps('[ro.product.model]: [PortalGo]\r\n[ro.build.version.release]: [10]\r\n[ro.serialno]: [X]\r\n[empty]: []\r\n');

  test('reads getprop output', () => {
    expect(props).toEqual({ 'ro.product.model': 'PortalGo', 'ro.build.version.release': '10', 'ro.serialno': 'X', empty: '' });
  });

  test('a Portal Go and an emulator are taken; any other device only with --any', () => {
    expect(deviceOf(props, false).kind).toBe('portal');
    expect(deviceOf({ 'ro.product.model': 'Android SDK built for x86_64', 'ro.kernel.qemu': '1' }, false).kind).toBe('emulator');
    expect(deviceOf({ 'ro.product.model': 'sdk_gphone64_x86_64', 'ro.boot.qemu': '1' }, false).kind).toBe('emulator');
    const phone = { 'ro.product.model': 'Pixel 7' };
    expect(() => deviceOf(phone, false)).toThrow(/Pixel 7.*--any/);
    expect(deviceOf(phone, true).kind).toBe('other');
  });
});

describe('scenarios', () => {
  const steps = [{ note: 'hi' }, { msg: { type: 'welcome' } }, { event: 'wake' }, { os: 'go:home' }, { tap: [640, 400] },
    { swipe: [10, 400, 600, 400, 250] }, { key: 'BACK' }, { wait: 1500 }, { shot: 'ready' }];

  test('every step kind is read and kept in order', () => {
    const scenario = parseScenario(JSON.stringify({ about: 'All of them.', steps }), 'demo');
    expect(scenario.name).toBe('demo');
    expect(scenario.about).toBe('All of them.');
    expect(scenario.steps.map((s) => s.kind)).toEqual(['note', 'msg', 'event', 'os', 'tap', 'swipe', 'key', 'wait', 'shot']);
  });

  test('a bad step is refused with its number, before anything reaches the device', () => {
    const bad = [{ dance: 1 }, { msg: 'welcome' }, { msg: { payload: {} } }, { event: 'speech_ended' }, { os: '' }, { tap: [1] },
      { tap: [-1, 2] }, { swipe: [1, 2, 3, 4] }, { key: 'back' }, { wait: -5 }, { wait: 60_001 }, { shot: '../x' }, { shot: 'a', wait: 5 }];
    for (const step of bad) {
      expect(() => parseScenario(JSON.stringify({ steps: [{ note: 'first' }, step] }), 'demo'), JSON.stringify(step)).toThrow(/step 2/);
    }
    expect(() => parseScenario('{"steps": []}', 'demo')).toThrow(/no steps/);
    expect(() => parseScenario('not json', 'demo')).toThrow(/JSON/);
    expect(() => parseScenario(JSON.stringify({ steps: [{ shot: 'a' }, { shot: 'a' }] }), 'demo')).toThrow(/step 2.*twice/);
  });

  test('a Bob OS move is go <target> [value] or back, checked before anything reaches the device', () => {
    for (const move of ['go:home', 'go app:timers', 'go:app:timers', 'go qs:volume 4', 'go guest Grandma Rose', 'go dnd on', 'back']) {
      expect(OS_MOVE.test(move), move).toBe(true);
      expect(parseScenario(JSON.stringify({ steps: [{ os: move }] }), 'demo').steps[0]).toEqual({ kind: 'os', value: move });
    }
    for (const move of ['', 'dance', 'go', 'go ', 'Go home', 'go App:Timers', 'back now', 'go  home', 'home']) {
      expect(OS_MOVE.test(move), move).toBe(false);
      expect(() => parseScenario(JSON.stringify({ steps: [{ os: move }] }), 'demo'), move).toThrow(/step 1: bad os .*go <target> \[value\]/);
    }
  });

  test('every shipped scenario reads, takes at least one shot and drives only with the driver\'s own event names', () => {
    const files = readdirSync(SCENARIOS).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(11);
    for (const file of files) {
      const scenario = parseScenario(readFileSync(join(SCENARIOS, file), 'utf8'), file.replace(/\.json$/, ''));
      expect(scenario.about.length, file).toBeGreaterThan(10);
      expect(scenario.steps.some((s) => s.kind === 'shot'), file).toBe(true);
    }
  });

  test('the Bob OS scenarios move through the shell and save their shots', () => {
    const shots = (name) => parseScenario(readFileSync(join(SCENARIOS, `${name}.json`), 'utf8'), name).steps.filter((s) => s.kind === 'shot').map((s) => s.value);
    expect(shots('os-home')).toEqual(['home', 'back-at-home', 'home-timer', 'tap-beside-bob', 'tap-on-bob', 'home-again']);
    expect(shots('os-open-app')).toEqual(['timers', 'back-home', 'settings', 'home']);
    expect(shots('os-recents')).toEqual(['recents', 'switched', 'closed-one', 'empty', 'home']);
    for (const name of ['os-open-app', 'os-recents']) {
      const steps = parseScenario(readFileSync(join(SCENARIOS, `${name}.json`), 'utf8'), name).steps;
      expect(steps.some((s) => s.kind === 'os'), name).toBe(true);
      expect(steps.some((s) => s.kind === 'tap'), name).toBe(true);
    }
  });

  test('the event names are DebugBus\'s (the driver refuses any other)', () => {
    const bus = readFileSync(resolve(here, '../app/src/main/java/org/openbob/box/DebugBus.kt'), 'utf8');
    expect(EVENTS).toEqual([...bus.matchAll(/"(\w+)" to BoxEvent\./g)].map((m) => m[1]));
  });
});

describe('the driver broadcast', () => {
  test('a message is one quoted word for the device shell, ASCII only', () => {
    const args = driveArgs({ msg: { type: 'reply_text', payload: { reply: "It's pasta time, Zoë!" } } });
    expect(args.slice(0, -3)).toEqual(DRIVE.split(' ').slice(1));
    expect(args.slice(-3)).toEqual(['--es', 'msg', `'{"type":"reply_text","payload":{"reply":"It'\\''s pasta time, Zo\\u00eb!"}}'`]);
    expect(driveArgs({ event: 'wake' }).slice(-3)).toEqual(['--es', 'event', 'wake']);
    expect(driveArgs({ os: 'go:app:timers' }).slice(-3)).toEqual(['--es', 'os', "'go:app:timers'"]);
    expect(driveArgs({ clock: `pin ${DRIFT_PIN}` }).slice(-3)).toEqual(['--es', 'clock', `'pin ${DRIFT_PIN}'`]);
    expect(['shell', ...driveArgs({ linkOff: true })].join(' ')).toBe(LINK_OFF);
  });

  test('reads what the driver answered: taken, refused and why, or no driver at all', () => {
    expect(broadcastResult(answer(1, 'ok'))).toEqual({ code: 1, data: 'ok' });
    expect(broadcastResult(answer(2, 'unknown event dance: one of tap, wake'))).toEqual({ code: 2, data: 'unknown event dance: one of tap, wake' });
    expect(broadcastResult(answer(0))).toEqual({ code: 0, data: null });
    expect(broadcastResult('Error: Bad component name')).toBeNull();
  });
});

describe('portal:shots run', () => {
  test('link off and a fresh Bob, every step in order, the shots, then the link back on and a fresh Bob, and only then his log', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ notStartedFor: 2 });
      const file = scenarioFile(out, [{ note: 'Hello' }, { msg: { type: 'welcome', payload: { assistant_name: true } } }, { wait: 1200 },
        { event: 'wake' }, { os: 'go:home' }, { tap: [640, 400] }, { swipe: [10, 400, 600, 400, 250] }, { key: 'BACK' }, { shot: 'ready' }]);
      await run({ scenario: file, out, frames: false, record: false, forceLoud: false }, ctx);
      const probe = `${DRIVE} --es event brighten`;
      expect(calls).toEqual([
        // A switch an interrupted run left is cleared first.
        LINK_ON,
        PRECONFIRM,
        'shell date +%s.%N',
        LINK_OFF, QUERY_HOME, ...RESTART,
        probe, probe, probe,
        `${DRIVE} --es msg '{"type":"welcome","payload":{"assistant_name":true}}'`,
        `${DRIVE} --es event wake`,
        `${DRIVE} --es os 'go:home'`,
        'shell input tap 640 400',
        'shell input swipe 10 400 600 400 250',
        'shell input keyevent KEYCODE_BACK',
        // A shot is Bob's only while he is in front.
        FRONT,
        'exec-out screencap -p',
        LINK_ON, QUERY_HOME, ...RESTART,
        `logcat -d -t ${new Date(2026, 10, 28, 16, 40, 12).getTime() / 1000}.000 -s BobBox:* AndroidRuntime:E`,
      ]);
      expect(readFileSync(join(out, 'ready.png'))).toEqual(PNG);
      expect(readFileSync(join(out, 'bob.log'), 'utf8')).toMatch(/Connecting -> Ready/);
      const index = readFileSync(join(out, 'index.md'), 'utf8');
      expect(index).toMatch(/^# demo\n/);
      expect(index).toMatch(/Hello/);
      expect(index).toMatch(/msg `welcome`/);
      expect(index).toMatch(/!\[ready\]\(ready\.png\)/);
      expect(index.indexOf('event `wake`')).toBeLessThan(index.indexOf('![ready]'));
    });
  });

  test('an over shot is of what Bob opened over himself: taken whoever is in front, and named once with the shots', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ front: 'com.android.settings/.panel.SettingsPanelActivity' });
      await run({ scenario: scenarioFile(out, [{ over: 'wifi-panel' }]), out }, ctx);
      expect(readFileSync(join(out, 'wifi-panel.png'))).toEqual(PNG);
      expect(calls).not.toContain(FRONT);
      expect(readFileSync(join(out, 'index.md'), 'utf8')).toMatch(/!\[wifi-panel\]\(wifi-panel\.png\)/);
    });
    expect(() => parseScenario(JSON.stringify({ steps: [{ shot: 'a' }, { over: 'a' }] }), 'twice')).toThrow(/shot a twice/);
  });

  test('--package drives another build by its own activity and driver; --live keeps his link on and skips the msg steps', async () => {
    const local = 'org.openbob.box.local';
    const driveLocal = DRIVE.replace('-n org.openbob.box/.DebugDriver', `-n ${local}/org.openbob.box.DebugDriver`);
    const restartLocal = [`shell am force-stop ${local}`, `shell am start -n ${local}/org.openbob.box.MainActivity`];
    const mine = ['11-30 14:00:02.000 10200 1200 1200 I BobBox  : state Connecting -> Ready',
      '11-30 14:00:02.100 10200 1200 1200 I BobBox  : device_state volume=5 guest=true sent=true'];
    const log = `11-30 14:00:01.000 10146  900  900 I BobBox  : state Connecting -> Ready\r\n${mine.join('\r\n')}\r\n`;
    expect(parseArgs(['run', 'os-guest', '--package', local, '--live'], { cwd: root })).toMatchObject({ box: local, live: true });
    expect(parseArgs(['logs'], { cwd: root }).box).toBe('org.openbob.box');
    expect(() => parseArgs(['logs', '--live'], { cwd: root })).toThrow(/unknown option --live/);
    expect(() => parseArgs(['logs', '--package', "x'; reboot"], { cwd: root })).toThrow(/not a package name/);
    await withOut(async (out) => {
      const box = fakeBox({ front: `${local}/org.openbob.box.MainActivity`, log });
      const adb = box.ctx.adb;
      box.ctx.adb = (args) => (args.join(' ') === `shell pm list packages -U ${local}` ? `package:${local} uid:10200\r\n` : adb(args));
      const file = scenarioFile(out, [{ msg: { type: 'welcome', payload: { os_settings: true } } }, { event: 'wake' }, { shot: 'live' }]);
      await run({ scenario: file, out, live: true }, { ...box.ctx, box: local });
      const { calls } = box;
      expect(calls).not.toContain(`${driveLocal} --ez link_off true`);
      expect(calls).not.toContain(QUERY_HOME);
      expect(calls.filter((c) => c.includes('DEBUG_DRIVE')).every((c) => c.startsWith(driveLocal))).toBe(true);
      expect(calls.some((c) => c.includes('--es msg'))).toBe(false);
      expect(calls).toEqual(expect.arrayContaining([...restartLocal, `${driveLocal} --es event wake`, 'exec-out screencap -p']));
      expect(readFileSync(join(out, 'bob.log'), 'utf8')).toBe(`${mine.join('\n')}\n`);
      const index = readFileSync(join(out, 'index.md'), 'utf8');
      expect(index).toMatch(/link on \(the server's own messages/);
      expect(index).toMatch(/msg `welcome` \(skipped: live\)/);
      expect(index).toMatch(/Package: org\.openbob\.box\.local/);
    });
    // A live Bob the server never welcomes (only the household's Bob is Ready): the run stops before its steps.
    await withOut(async (out) => {
      const box = fakeBox({ front: `${local}/org.openbob.box.MainActivity`, log: '11-30 14:00:01.000 10146  900  900 I BobBox  : state Connecting -> Ready\r\n' });
      const adb = box.ctx.adb;
      box.ctx.adb = (args) => (args.join(' ') === `shell pm list packages -U ${local}` ? `package:${local} uid:10200\r\n` : adb(args));
      const file = scenarioFile(out, [{ tap: [1, 2] }]);
      await expect(run({ scenario: file, out, live: true }, { ...box.ctx, box: local })).rejects.toThrow(/reached no Ready.*paired/);
      expect(box.calls).not.toContain('shell input tap 1 2');
    });
    const { ctx } = fakeBox();
    await expect(install({}, { ...ctx, box: local })).rejects.toThrow(/portal:local/);
  });

  test('a shot is taken only while Bob is in front: a key that closed him (Back at his home) fails the run', async () => {
    expect(frontActivity(resumed('org.openbob.box/.MainActivity'))).toBe('org.openbob.box/.MainActivity');
    expect(frontActivity(resumed('com.android.launcher3/.Launcher'))).toBe('com.android.launcher3/.Launcher');
    expect(frontActivity('    topResumedActivity=ActivityRecord{9f8e7d6 u0 org.openbob.box/.MainActivity t3}\n')).toBe('org.openbob.box/.MainActivity');
    // An answer it cannot read names nobody, and the shot is taken as before.
    expect(frontActivity('')).toBeNull();
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ front: 'com.android.launcher3/.Launcher' });
      const file = scenarioFile(out, [{ key: 'BACK' }, { shot: 'still-home' }]);
      await expect(run({ scenario: file, out }, ctx)).rejects.toThrow(/step 2.*Bob is not in front: com\.android\.launcher3\/\.Launcher/);
      expect(calls).not.toContain('exec-out screencap -p');
      expect(calls.slice(-5, -1)).toEqual([LINK_ON, QUERY_HOME, ...RESTART]);
    });
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ front: null });
      await run({ scenario: scenarioFile(out, [{ shot: 'home' }]), out }, ctx);
      expect(calls).toContain('exec-out screencap -p');
    });
  });

  test('a Bob who is HOME restarts through HOME, and a Portal is never pre-confirmed like an emulator', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ home: true, kind: 'portal' });
      await run({ scenario: scenarioFile(out, [{ shot: 'home' }]), out }, ctx);
      expect(calls.slice(0, 6)).toEqual([LINK_ON, 'shell date +%s.%N', LINK_OFF, QUERY_HOME, ...RESTART_HOME]);
      expect(calls.slice(-5, -1)).toEqual([LINK_ON, QUERY_HOME, ...RESTART_HOME]);
      expect(calls).not.toContain(PRECONFIRM);
    });
  });

  test('a step Bob refuses fails the run with his reason, yet the link comes back on and the index says where it stopped', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ refuse: { 'go:home': [2, 'no Bob OS shell is registered'] } });
      const file = scenarioFile(out, [{ event: 'wake' }, { os: 'go:home' }, { shot: 'never' }]);
      await expect(run({ scenario: file, out }, ctx)).rejects.toThrow(/step 2.*no Bob OS shell is registered/);
      expect(calls).not.toContain('exec-out screencap -p');
      expect(calls.slice(-5, -1)).toEqual([LINK_ON, QUERY_HOME, ...RESTART]);
      expect(readFileSync(join(out, 'index.md'), 'utf8')).toMatch(/failed: .*no Bob OS shell is registered/);
    });
  });

  test('Bob is restored before his log is read: a log that cannot be read still leaves him online, then fails the run', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ logFails: 'error: device offline' });
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx)).rejects.toThrow(/logcat .*device offline/);
      const logcat = calls.findIndex((c) => c.startsWith('logcat -d -t '));
      expect(calls.slice(logcat - 4, logcat)).toEqual([LINK_ON, QUERY_HOME, ...RESTART]);
      expect(readFileSync(join(out, 'index.md'), 'utf8')).toMatch(/^# demo\n/);
    });
  });

  test('a hardware run moves the real speaker, then gives the household its volume and brightness back before Bob restarts', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ replies: {
        'shell media volume --stream 3 --get': '[v] will get volume\r\n[v] volume is 6 in range [0..15]\r\n',
        'shell settings get system screen_brightness': '102\r\n',
        'shell settings get system screen_brightness_mode': '0\r\n',
      } });
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ os: 'go qs:volume 2' }, { shot: 'quiet' }] }));
      await run({ scenario: file, out }, ctx);
      const at = (cmd) => calls.indexOf(cmd);
      expect(at(`${DRIVE} --ez real_audio true`)).toBeGreaterThan(at('shell media volume --stream 3 --get'));
      expect(at(`${DRIVE} --ez real_audio true`)).toBeLessThan(at(`${DRIVE} --es os 'go qs:volume 2'`));
      const back = calls.lastIndexOf(LINK_ON);
      expect(calls.slice(back, back + 4)).toEqual([LINK_ON, 'shell media volume --stream 3 --set 6',
        'shell settings put system screen_brightness_mode 0', 'shell settings put system screen_brightness 102']);
      expect(calls.slice(back + 4, back + 7)).toEqual([QUERY_HOME, ...RESTART]);
    });
  });

  test('a hardware run keeps the household\'s values before anything changes, gives them back on Ctrl+C, and the next run gives back what an interrupted one kept', async () => {
    const replies = {
      'shell media volume --stream 3 --get': '[v] volume is 6 in range [0..15]\r\n',
      'shell settings get system screen_brightness': '102\r\n',
      'shell settings get system screen_brightness_mode': '0\r\n',
    };
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ replies });
      let interrupt = null;
      ctx.onInterrupt = (fn) => { interrupt = fn; return () => { interrupt = null; }; };
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ shot: 'a' }] }));
      // A step that throws while the values are out: Ctrl+C there gives them back.
      const adb = ctx.adb;
      let seen = null;
      ctx.adb = (args) => {
        if (args.join(' ') === 'exec-out screencap -p' && interrupt && seen === null) {
          seen = JSON.parse(readFileSync(join(out, 'household.json'), 'utf8'));
          expect(existsSync(ctx.pending)).toBe(true);
          interrupt();
        }
        return adb(args);
      };
      await run({ scenario: file, out }, ctx);
      expect(seen).toEqual({ volume: 6, brightness: '102', mode: '0' });
      expect(calls.filter((c) => c === 'shell media volume --stream 3 --set 6').length).toBe(2);
      expect(existsSync(ctx.pending)).toBe(false);
      expect(interrupt, 'the handler goes with the run').toBe(null);
    });
    // A run killed harder left its pending copy: the next run gives it back before anything else.
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox();
      writeFileSync(ctx.pending, JSON.stringify({ volume: 4, brightness: '90', mode: '1' }));
      await run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx);
      expect(calls.indexOf('shell media volume --stream 3 --set 4')).toBeLessThan(calls.indexOf(LINK_OFF));
      expect(existsSync(ctx.pending)).toBe(false);
    });
  });

  test('a hardware run under --live keeps the link on and never asks for the real speaker, yet still saves and gives back', async () => {
    const local = 'org.openbob.box.local';
    await withOut(async (out) => {
      const box = fakeBox({ front: `${local}/org.openbob.box.MainActivity`, log: '11-30 14:00:02.000 10200 1200 1200 I BobBox  : state Connecting -> Ready\r\n',
        replies: { 'shell media volume --stream 3 --get': 'volume is 5 in range [0..15]\r\n' } });
      const adb = box.ctx.adb;
      box.ctx.adb = (args) => (args.join(' ') === `shell pm list packages -U ${local}` ? `package:${local} uid:10200\r\n` : adb(args));
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ shot: 'a' }] }));
      await run({ scenario: file, out, live: true }, { ...box.ctx, box: local });
      expect(box.calls.some((c) => c.includes('real_audio') || c.includes('link_off true'))).toBe(false);
      expect(box.calls).toContain('shell media volume --stream 3 --set 5');
      expect(existsSync(join(out, 'household.json'))).toBe(true);
    });
  });

  test('every step of a run\'s end is tried on its own: a link that cannot come back on still gives the household its values back and restarts Bob', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ replies: { 'shell media volume --stream 3 --get': 'volume is 6 in range [0..15]\r\n' } });
      // The run's own first switch clears; the one at its end is refused.
      const adb = ctx.adb;
      let ons = 0;
      ctx.adb = (args) => (args.join(' ') === LINK_ON && ++ons > 1 ? (calls.push(LINK_ON), answer(2, 'busy')) : adb(args));
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ shot: 'a' }] }));
      await expect(run({ scenario: file, out }, ctx)).rejects.toThrow(/link on: Bob refused it: busy/);
      const back = calls.lastIndexOf('shell media volume --stream 3 --set 6');
      expect(back).toBeGreaterThan(calls.lastIndexOf(`${DRIVE} --ez link_off false`));
      expect(calls.slice(back + 1)).toEqual(expect.arrayContaining(RESTART));
    });
  });

  test('a hardware run that cannot read the volume never moves the speaker, and an ordinary run never asks for it', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox();
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ shot: 'x' }] }));
      await expect(run({ scenario: file, out }, ctx)).rejects.toThrow(/can't read the speaker's volume/);
      expect(calls.some((c) => c.includes('real_audio'))).toBe(false);
      expect(calls, 'the link was never turned off').not.toContain(LINK_OFF);
    });
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox();
      await run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx);
      expect(calls.some((c) => c.includes('real_audio') || c.includes('media volume'))).toBe(false);
    });
    expect(() => parseScenario(JSON.stringify({ hardware: 'yes', steps: [{ shot: 'a' }] }), 'h')).toThrow(/hardware is true or false/);
    // At night a hardware run's volume tick counts as a sound; a driven run's does not (it holds the speaker).
    const volume = parseScenario(JSON.stringify({ steps: [{ os: 'go qs:volume 3' }] }), 'v').steps;
    const night = new Date(2026, 10, 28, 22, 5);
    expect(() => quietHours(volume, night, false)).not.toThrow();
    expect(() => quietHours(volume, night, false, true)).toThrow(/household sleeps/);
  });

  test('a build without the driver stops the run before Bob is touched', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ refuse: { link_off: [0] } });
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'x' }]), out }, ctx)).rejects.toThrow(/no DebugDriver answered.*debug build/);
      expect(calls.some((c) => c.includes('force-stop'))).toBe(false);
    });
  });

  test('--record films the steps only: from a started Bob to before the link goes back on, then pulls and removes the file', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox();
      await run({ scenario: scenarioFile(out, [{ event: 'wake' }, { shot: 'a' }]), out, record: true }, ctx);
      const film = calls.findIndex((c) => c.startsWith('spawn shell screenrecord --time-limit 180 --bit-rate 4M /data/local/tmp/os-shots-'));
      const remote = calls[film].split(' ').at(-1);
      const stop = calls.findIndex((c) => c.startsWith('shell pkill -l INT -f '));
      expect(film).toBeGreaterThan(calls.indexOf(`${DRIVE} --es event brighten`));
      expect(film).toBeLessThan(calls.indexOf(`${DRIVE} --es event wake`));
      // No match (it already ended) is no failure: the device shell's `|| true`.
      expect(calls[stop]).toMatch(/os-shots-[\w-]+\[\.\]mp4' \|\| true$/);
      expect(stop).toBeGreaterThan(calls.indexOf('exec-out screencap -p'));
      expect(calls.slice(stop + 1, stop + 3)).toEqual([`pull ${remote} ${join(out, 'screen.mp4')}`, `shell rm -f ${remote}`]);
      expect(stop).toBeLessThan(calls.lastIndexOf(LINK_ON));
      expect(readFileSync(join(out, 'index.md'), 'utf8')).toMatch(/screen\.mp4/);
    });
  });

  test('frames: counted from just before the first step, read at least once a second through a long wait, then judged', async () => {
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox();
      await run({ scenario: scenarioFile(out, [{ event: 'wake' }, { wait: 3000 }, { shot: 'a' }]), out, frames: true }, ctx);
      const reset = calls.indexOf('shell dumpsys gfxinfo org.openbob.box reset');
      expect(reset).toBeGreaterThan(calls.lastIndexOf(`${DRIVE} --es event brighten`));
      expect(reset).toBeLessThan(calls.indexOf(`${DRIVE} --es event wake`));
      const reads = calls.map((c, i) => (c.endsWith('framestats') ? i : -1)).filter((i) => i >= 0);
      expect(reads.filter((i) => i < calls.indexOf('exec-out screencap -p')).length).toBeGreaterThanOrEqual(3);
      expect(reads.at(-1)).toBeGreaterThan(calls.indexOf('exec-out screencap -p'));
      const frames = JSON.parse(readFileSync(join(out, 'frames.json'), 'utf8'));
      expect(frames.frames).toEqual({ count: 95, flagged: 0, p50: 6.9, p90: 9.1, p95: 9.9, p99: 20.6, max: 20.6, over16_7ms: 1, over33ms: 0,
        dequeueP50: 0.2 });
      expect(frames.summary.janky).toBe(1);
      expect(frames.pass).toBe(true);
      expect(existsSync(join(out, 'gfxinfo.txt'))).toBe(true);
      expect(printed.some((l) => /^frames: 95 .*PASS/.test(l))).toBe(true);
    });
  });

  test('the household sleeps: a scenario that makes Bob chime or ring is refused at night unless --force-loud', async () => {
    const wake = parseScenario(JSON.stringify({ steps: [{ event: 'wake' }] }), 'w').steps;
    const ring = parseScenario(JSON.stringify({ steps: [{ msg: { type: 'announce', payload: { ring: true } } }] }), 'r').steps;
    const quiet = parseScenario(JSON.stringify({ steps: [{ event: 'socket_closed' }, { shot: 'offline' }] }), 'q').steps;
    const night = new Date(2026, 10, 28, 22, 5);
    expect(() => quietHours(wake, night, false)).toThrow(/22:05.*--force-loud/);
    expect(() => quietHours(ring, new Date(2026, 10, 28, 7, 59), false)).toThrow(/--force-loud/);
    expect(() => quietHours(wake, night, true)).not.toThrow();
    expect(() => quietHours(quiet, night, false)).not.toThrow();
    expect(() => quietHours(ring, new Date(2026, 10, 28, 8, 0), false)).not.toThrow();
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ at: night });
      await expect(run({ scenario: scenarioFile(out, [{ event: 'wake' }]), out }, ctx)).rejects.toThrow(/household sleeps/);
      expect(calls).toEqual([]);
    });
  });

  test('--mock is taken only with an emulator serial; anything else is refused', () => {
    expect(parseArgs(['run', 'ready', '--serial', 'emulator-5554', '--mock'], { cwd: root }).mock).toBe(true);
    expect(parseArgs(['frames', 'ready', '--serial', 'emulator-5556', '--mock'], { cwd: root }).mock).toBe(true);
    expect(parseArgs(['run', 'ready', '--serial', 'PORTALSERIAL01'], { cwd: root }).mock).toBe(false);
    expect(() => parseArgs(['run', 'ready', '--serial', 'PORTALSERIAL01', '--mock'], { cwd: root })).toThrow(/mock emulator only.*PORTALSERIAL01/);
    expect(() => parseArgs(['run', 'ready', '--serial', '192.0.2.46:5555', '--mock'], { cwd: root })).toThrow(/mock emulator only/);
    expect(() => parseArgs(['run', 'ready', '--mock'], { cwd: root })).toThrow(/mock emulator only.*none/);
    expect(() => parseArgs(['walk', 'focus', '--serial', 'emulator-5554', '--mock'], { cwd: root })).toThrow(/unknown option --mock/);
  });

  test('--pin takes an epoch time in ms, for run only', () => {
    const pin = String(DRIFT_PIN);
    expect(parseArgs(['run', 'ready', '--serial', 'emulator-5554', '--mock', '--pin', pin], { cwd: root }).pin).toBe(DRIFT_PIN);
    expect(parseArgs(['run', 'ready', '--serial', 'emulator-5554'], { cwd: root }).pin).toBeUndefined();
    expect(() => parseArgs(['run', 'ready', '--pin', 'noon'], { cwd: root })).toThrow(/not an epoch time/);
    // Never the household's Portal: a Portal serial, no serial, or an emulator without --mock is refused.
    expect(() => parseArgs(['run', 'ready', '--serial', '192.0.2.46:5555', '--pin', pin], { cwd: root })).toThrow(/--pin is for the mock emulator only.*192\.0\.2\.46:5555/);
    expect(() => parseArgs(['run', 'ready', '--serial', 'PORTALSERIAL01', '--pin', pin], { cwd: root })).toThrow(/--pin is for the mock emulator only/);
    expect(() => parseArgs(['run', 'ready', '--pin', pin], { cwd: root })).toThrow(/--pin is for the mock emulator only.*none/);
    expect(() => parseArgs(['run', 'ready', '--serial', 'emulator-5554', '--pin', pin], { cwd: root })).toThrow(/--pin is for the mock emulator only/);
    expect(() => parseArgs(['frames', 'ready', '--pin', '1'], { cwd: root })).toThrow(/unknown option --pin/);
  });

  test('a --mock run skips the household: no quiet hours at night, no volume read or give-back, no pending file', async () => {
    const night = new Date(2026, 10, 28, 22, 5);
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox({ kind: 'emulator', at: night, replies: { 'shell media volume --stream 3 --get': 'volume is 6 in range [0..15]\r\n' } });
      // A pending copy left by a real run is not the mock's to give back.
      writeFileSync(ctx.pending, JSON.stringify({ volume: 4, brightness: '90', mode: '1' }));
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A loud hardware run.', hardware: true, steps: [{ event: 'wake' }, { shot: 'a' }] }));
      await run({ scenario: file, out, mock: true }, ctx);
      expect(calls.filter((c) => c.startsWith('shell media volume') || c.includes(' system '))).toEqual([]);
      // Mock shots are never audio evidence: the real_audio step is skipped, with exactly one line saying so.
      expect(calls.some((c) => c.includes('real_audio'))).toBe(false);
      expect(printed.filter((l) => /real_audio skipped \(mock shots are never audio evidence\)/.test(l))).toHaveLength(1);
      expect(existsSync(join(out, 'household.json'))).toBe(false);
      expect(existsSync(ctx.pending), 'left untouched').toBe(true);
      rmSync(ctx.pending, { force: true });
    });
    // Without --mock the same night run is still refused.
    await withOut(async (out) => {
      const { ctx } = fakeBox({ kind: 'emulator', at: night });
      await expect(run({ scenario: scenarioFile(out, [{ event: 'wake' }]), out }, ctx)).rejects.toThrow(/household sleeps/);
    });
  });

  test('a run writes under data/portal/qa/os-<scenario>-<yyyymmdd-hhmmss> by default', () => {
    const at = new Date(2026, 0, 2, 3, 4, 5);
    expect(stampOf(at)).toBe('20260102-030405');
    expect(outDir('speaking', at)).toBe(resolve(root, 'data/portal/qa/os-speaking-20260102-030405'));
  });

  /** A box whose scenario step (the screenshot) fails `times` times with `why` (adb's server restarting under the run). */
  function flakyBox(times, why, opts = {}) {
    const box = fakeBox(opts);
    const adb = box.ctx.adb;
    let left = times;
    box.ctx.adb = (args) => {
      const cmd = args.join(' ');
      if (cmd === 'exec-out screencap -p' && left-- > 0) {
        box.calls.push(cmd);
        throw new Error(`adb ${cmd} failed (exit 1): ${why}`);
      }
      return adb(args);
    };
    return box;
  }
  const RETRY = 'os-shots retry scenario=demo reason=adb-daemon-restart';

  test('a run that failed while adb\'s server restarted runs once more, saying so in one line, and passes', async () => {
    await withOut(async (out) => {
      const { ctx, printed } = flakyBox(1, '* daemon not running; starting now at tcp:5037');
      await run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx);
      expect(printed.filter((l) => l === RETRY)).toHaveLength(1);
    });
  });

  test('a second adb restart fails the run after its one retry', async () => {
    await withOut(async (out) => {
      const { ctx, printed } = flakyBox(2, 'daemon still not running');
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx)).rejects.toThrow(/daemon still not running/);
      expect(printed.filter((l) => l === RETRY)).toHaveLength(1);
    });
  });

  test('a run whose setup hit an adb restart (before any step played) runs once more and passes', async () => {
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox();
      const adb = ctx.adb;
      let left = 1;
      ctx.adb = (args) => {
        if (args.join(' ') === 'shell date +%s.%N' && left-- > 0) throw new Error('adb shell date +%s.%N failed (exit 1): daemon still not running');
        return adb(args);
      };
      await run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx);
      expect(printed.filter((l) => l === RETRY)).toHaveLength(1);
      expect(calls.filter((c) => c === 'exec-out screencap -p')).toHaveLength(1);
    });
  });

  test('a hardware run whose step stopped on an adb restart after its values were kept: the retry gives them back before it runs', async () => {
    await withOut(async (out) => {
      const { ctx, calls, printed } = flakyBox(1, 'daemon not running; starting now', { replies: {
        'shell media volume --stream 3 --get': 'volume is 6 in range [0..15]\r\n',
        'shell settings get system screen_brightness': '102\r\n',
        'shell settings get system screen_brightness_mode': '0\r\n',
      } });
      // The first end's give-back fails too (adb still down), so the pending copy is what the retry gives back.
      const adb = ctx.adb;
      let sets = 0;
      ctx.adb = (args) => {
        if (args.join(' ') === 'shell media volume --stream 3 --set 6' && sets++ === 0) throw new Error('daemon still not running');
        return adb(args);
      };
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ os: 'go qs:volume 2' }, { shot: 'a' }] }));
      await run({ scenario: file, out }, ctx);
      expect(printed.filter((l) => l === 'os-shots retry scenario=hw reason=adb-daemon-restart')).toHaveLength(1);
      const second = calls.lastIndexOf(LINK_OFF);
      const givenBack = calls.indexOf('shell media volume --stream 3 --set 6');
      expect(givenBack).toBeGreaterThan(calls.indexOf(LINK_OFF));
      expect(givenBack).toBeLessThan(second);
      expect(calls.slice(givenBack, givenBack + 3)).toEqual(['shell media volume --stream 3 --set 6',
        'shell settings put system screen_brightness_mode 0', 'shell settings put system screen_brightness 102']);
      expect(calls.indexOf(`${DRIVE} --es os 'go qs:volume 2'`, givenBack)).toBeGreaterThan(second);
      expect(existsSync(ctx.pending)).toBe(false);
    });
  });

  test('an adb restart only in a finished run\'s end or its log never reruns the scenario', async () => {
    await withOut(async (out) => {
      const { ctx, printed } = fakeBox({ logFails: 'daemon not running; starting now' });
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx)).rejects.toThrow(/daemon not running/);
      expect(printed.some((l) => l.startsWith('os-shots retry'))).toBe(false);
    });
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox();
      const adb = ctx.adb;
      let ons = 0;
      ctx.adb = (args) => (args.join(' ') === LINK_ON && ++ons > 1 ? (calls.push(LINK_ON), (() => { throw new Error('daemon still not running'); })()) : adb(args));
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx)).rejects.toThrow(/link on: daemon still not running/);
      expect(printed.some((l) => l.startsWith('os-shots retry'))).toBe(false);
      expect(calls.filter((c) => c === 'exec-out screencap -p')).toHaveLength(1);
    });
  });

  test('a hardware run with frames whose final framestats read hits an adb restart never reruns (Bob never chimes twice)', async () => {
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox({ replies: {
        'shell media volume --stream 3 --get': 'volume is 6 in range [0..15]\r\n',
        'shell settings get system screen_brightness': '102\r\n',
        'shell settings get system screen_brightness_mode': '0\r\n',
      } });
      const adb = ctx.adb;
      ctx.adb = (args) => {
        const cmd = args.join(' ');
        if (cmd.endsWith('framestats') && calls.includes('exec-out screencap -p')) throw new Error(`adb ${cmd} failed (exit 1): daemon not running; starting now`);
        return adb(args);
      };
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ shot: 'a' }] }));
      await expect(run({ scenario: file, out, frames: true }, ctx)).rejects.toThrow(/daemon not running/);
      expect(printed.some((l) => l.startsWith('os-shots retry'))).toBe(false);
      expect(calls.filter((c) => c === 'exec-out screencap -p')).toHaveLength(1);
    });
  });

  test('a hardware run recorded whose film stop hits an adb restart after its steps never reruns', async () => {
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox({ replies: {
        'shell media volume --stream 3 --get': 'volume is 6 in range [0..15]\r\n',
        'shell settings get system screen_brightness': '102\r\n',
        'shell settings get system screen_brightness_mode': '0\r\n',
      } });
      const adb = ctx.adb;
      const tried = [];
      ctx.adb = (args) => {
        const cmd = args.join(' ');
        tried.push(cmd);
        if (cmd.startsWith('shell pkill -l INT -f ')) throw new Error(`adb ${cmd} failed (exit 1): daemon not running; starting now`);
        return adb(args);
      };
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ shot: 'a' }] }));
      await expect(run({ scenario: file, out, record: true }, ctx)).rejects.toThrow(/film: .*daemon not running/);
      expect(printed.some((l) => l.startsWith('os-shots retry'))).toBe(false);
      expect(calls.filter((c) => c === 'exec-out screencap -p')).toHaveLength(1);
      // The failed pkill still pulls the clip and removes it from the household's storage.
      const stop = tried.findIndex((c) => c.startsWith('shell pkill -l INT -f '));
      expect(tried[stop + 1]).toMatch(/^pull \/data\/local\/tmp\/os-shots-[\w-]+\.mp4 /);
      const remote = tried[stop + 1].split(' ')[1];
      expect(tried[stop + 2]).toBe(`shell rm -f ${remote}`);
    });
  });

  test('a film whose rm throws says in one line where it was left; the pull error stays the one thrown', async () => {
    await withOut(async (out) => {
      const { ctx, printed } = fakeBox();
      const adb = ctx.adb;
      ctx.adb = (args) => {
        const cmd = args.join(' ');
        if (cmd.startsWith('pull ') || cmd.startsWith('shell rm -f ')) throw new Error(`adb ${cmd} failed (exit 1): device offline`);
        return adb(args);
      };
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out, record: true }, ctx)).rejects.toThrow(/film: adb pull /);
      const left = printed.filter((l) => l.startsWith('film left on the device: '));
      expect(left).toHaveLength(1);
      expect(left[0]).toMatch(/^film left on the device: (\/data\/local\/tmp\/os-shots-[\w-]+\.mp4) \(remove it with adb shell rm -f \1\)$/);
    });
  });

  test('a step that throws a non-Error still fails the run with its text', async () => {
    await withOut(async (out) => {
      const { ctx } = fakeBox();
      const adb = ctx.adb;
      ctx.adb = (args) => {
        if (args.join(' ') === 'exec-out screencap -p') throw 'screencap went away';
        return adb(args);
      };
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out, record: true }, ctx)).rejects.toThrow('screencap went away');
    });
  });

  test('a recorded run whose final frames read throws still stops, pulls and removes the film', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ replies: {
        'shell media volume --stream 3 --get': 'volume is 6 in range [0..15]\r\n',
        'shell settings get system screen_brightness': '102\r\n',
        'shell settings get system screen_brightness_mode': '0\r\n',
      } });
      const adb = ctx.adb;
      ctx.adb = (args) => {
        const cmd = args.join(' ');
        if (cmd.endsWith('framestats') && calls.includes('exec-out screencap -p')) throw new Error(`adb ${cmd} failed (exit 1): daemon not running; starting now`);
        return adb(args);
      };
      mkdirSync(out, { recursive: true });
      const file = join(out, 'hw.json');
      writeFileSync(file, JSON.stringify({ about: 'A hardware run.', hardware: true, steps: [{ shot: 'a' }] }));
      await expect(run({ scenario: file, out, record: true, frames: true }, ctx)).rejects.toThrow(/frames: .*daemon not running/);
      const stop = calls.findIndex((c) => c.startsWith('shell pkill -l INT -f '));
      expect(stop).toBeGreaterThan(-1);
      expect(calls[stop + 1]).toMatch(/^pull \/data\/local\/tmp\/os-shots-[\w-]+\.mp4 /);
      expect(calls[stop + 2]).toMatch(/^shell rm -f \/data\/local\/tmp\/os-shots-[\w-]+\.mp4$/);
    });
  });

  test('a film whose pull throws is still removed from the device, and the pull error is the one thrown', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox();
      const adb = ctx.adb;
      const tried = [];
      ctx.adb = (args) => {
        const cmd = args.join(' ');
        tried.push(cmd);
        if (cmd.startsWith('pull ')) throw new Error(`adb ${cmd} failed (exit 1): daemon not running; starting now`);
        return adb(args);
      };
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out, record: true }, ctx)).rejects.toThrow(/film: adb pull .*daemon not running/);
      const pull = tried.findIndex((c) => c.startsWith('pull '));
      const remote = tried[pull].split(' ')[1];
      expect(tried[pull - 1]).toMatch(/^shell pkill -l INT -f /);
      expect(tried[pull + 1]).toBe(`shell rm -f ${remote}`);
      expect(calls).toContain(`shell rm -f ${remote}`);
    });
  });

  test('a step that failed on its own keeps its error when the frames read after it hits an adb restart: no rerun', async () => {
    await withOut(async (out) => {
      const { ctx, calls, printed } = flakyBox(1, 'error: device offline');
      const adb = ctx.adb;
      ctx.adb = (args) => {
        const cmd = args.join(' ');
        if (cmd.endsWith('framestats') && calls.includes('exec-out screencap -p')) throw new Error(`adb ${cmd} failed (exit 1): daemon not running; starting now`);
        return adb(args);
      };
      const failed = run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out, frames: true }, ctx);
      await expect(failed).rejects.toThrow(/device offline.*; frames: .*daemon not running/);
      expect(printed.some((l) => l.startsWith('os-shots retry'))).toBe(false);
      expect(calls.filter((c) => c === 'exec-out screencap -p')).toHaveLength(1);
    });
  });

  test('any other failure is never retried', async () => {
    await withOut(async (out) => {
      const { ctx, printed } = flakyBox(1, 'error: device offline');
      await expect(run({ scenario: scenarioFile(out, [{ shot: 'a' }]), out }, ctx)).rejects.toThrow(/device offline/);
      expect(printed.some((l) => l.startsWith('os-shots retry'))).toBe(false);
    });
  });
});

describe('frame times', () => {
  test('rows of a real framestats dump (Android 10 emulator), and the summary since the reset', () => {
    const rows = profileRows(GFX);
    expect(rows.length).toBe(95);
    expect(rows[0].flags).toBe(0);
    expect(Math.round(rows[0].ms * 100)).toBe(710);
    expect(rows[0].dequeueMs).toBe(0.285);
    expect(gfxSummary(GFX)).toEqual({ total: 95, janky: 1, jankyPct: 1.05, p50: 6, p90: 8, p95: 9, p99: 19, slowUi: 0, slowBitmap: 0, slowDraw: 0 });
  });

  test('a frame that waited on the display says so: its wait for a buffer is counted beside its time', () => {
    // Measured on the emulator: Bob's own work ~6 ms, then ~13 ms waiting for its compositor to free a buffer.
    const held = frameStats([{ key: 'a', flags: 0, ms: 21, dequeueMs: 13.4 }, { key: 'b', flags: 0, ms: 20.6, dequeueMs: 12.9 }]);
    expect(held.dequeueP50).toBe(12.9);
    expect(frameVerdict(held, { janky: 2, total: 2, jankyPct: 100, slowUi: 0, slowDraw: 0 }).line)
      .toMatch(/dequeue p50 12\.9 ms; janky 2 of 2 \(100%\), slow UI thread 0, slow draw 0: FAIL/);
  });

  test('flagged frames are left out of the times; the budget is p95 at most 16.7 ms and none over 33 ms', () => {
    const rows = profileRows(GFX);
    const flagged = { key: 'x', flags: 1, ms: 400 };
    const stats = frameStats([...rows, flagged]);
    expect(stats.flagged).toBe(1);
    expect(stats.max).toBe(20.6);
    expect(frameVerdict(stats, gfxSummary(GFX)).pass).toBe(true);
    const slow = frameStats([...rows, { key: 'y', flags: 0, ms: 34 }]);
    expect(slow.over33ms).toBe(1);
    expect(frameVerdict(slow, gfxSummary(GFX)).line).toMatch(/FAIL/);
    expect(frameVerdict(frameStats(rows.map((r) => ({ ...r, ms: r.ms + 10 }))), gfxSummary(GFX)).pass).toBe(false);
    expect(frameVerdict(frameStats([]), null).line).toMatch(/no frames/);
  });
});

describe('the other commands', () => {
  test('install: npm run install:device (adb install -r keeps the pairing, a left switch cleared, the overlay grant), the mic on an emulator, a fresh Bob', async () => {
    await withOut(async (out) => {
      mkdirSync(out, { recursive: true });
      const apk = join(out, 'bob.apk');
      writeFileSync(apk, 'apk');
      const emulator = fakeBox();
      await install({ apk }, emulator.ctx);
      // install:device itself clears a link-off switch an interrupted run left: no second clear here.
      expect(emulator.calls).toEqual(['npm run install:device', GRANT_MIC, PRECONFIRM, QUERY_HOME, ...RESTART]);
      const portal = fakeBox({ kind: 'portal', home: true });
      await install({ apk }, portal.ctx);
      expect(portal.calls).toEqual(['npm run install:device', QUERY_HOME, ...RESTART_HOME]);
      await expect(install({ apk: join(out, 'none.apk') }, fakeBox().ctx)).rejects.toThrow(/no APK/);
      const mismatch = fakeBox({ npmFails: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' });
      await expect(install({ apk }, mismatch.ctx)).rejects.toThrow(/portal:install/);
      expect(mismatch.calls).toEqual(['npm run install:device']);
      // install:device refuses a build without Hey Bob (portal.mjs check-apk), and so does install, in its words.
      const alexa = fakeBox({ npmFails: 'portal: This build has no Hey Bob model: rebuild with -PbobWakeModel=<path>' });
      await expect(install({ apk }, alexa.ctx)).rejects.toThrow('This build has no Hey Bob model: rebuild with -PbobWakeModel=<path>');
      expect(alexa.calls).toEqual(['npm run install:device']);
    });
  });

  test('install:device runs through npm with no shell, on the serial, with the found adb first on PATH; a failure says why', () => {
    const adb = resolve(root, 'pt', 'adb.exe');
    const seen = [];
    const ok = (cmd, args, options) => {
      seen.push({ cmd, args, options });
      return { status: 0, stdout: '', stderr: '' };
    };
    npmScript('install:device', { adb, serial: 'emulator-5554', env: { Path: 'C:\\bin', HOME: 'h' }, spawn: ok });
    expect(seen[0].cmd).toBe(process.execPath);
    expect(seen[0].args.slice(1)).toEqual(['run', 'install:device']);
    expect(seen[0].options.cwd).toBe(resolve(here, '..'));
    // Windows spells it Path: that one is set, never a second PATH beside it.
    expect(seen[0].options.env).toEqual({ Path: [dirname(adb), 'C:\\bin'].join(delimiter), HOME: 'h', ANDROID_SERIAL: 'emulator-5554' });
    npmScript('logs', { adb: 'adb', env: { PATH: '/usr/bin' }, spawn: ok });
    expect(seen[1].options.env).toEqual({ PATH: '/usr/bin' });
    const failing = (stderr) => () => npmScript('install:device', { adb: 'adb', env: {}, spawn: () => ({ status: 1, stdout: '> adb install -r\n', stderr }) });
    expect(failing('adb: failed to install app-debug.apk: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]\nnpm error code 1\n'))
      .toThrow('npm run install:device failed (exit 1): INSTALL_FAILED_UPDATE_INCOMPATIBLE');
    expect(failing("adb: device 'x' not found\nnpm error code 1\n")).toThrow("npm run install:device failed (exit 1): adb: device 'x' not found");
  });

  test('record reads Bob\'s state first, then films the screen for the seconds asked, pulls the film and removes it from the device', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox();
      await record({ seconds: 5, out }, ctx);
      expect(calls[0]).toBe('logcat -d -s BobBox');
      const remote = calls[1].split(' ').at(-1);
      expect(calls[1]).toMatch(/^shell screenrecord --time-limit 5 --bit-rate 4M \/data\/local\/tmp\/os-shots-[\w-]+\.mp4$/);
      expect(calls.slice(2)).toEqual([`pull ${remote} ${join(out, 'screen.mp4')}`, `shell rm -f ${remote}`]);
    });
  });

  test('record removes a partial clip when screenrecord throws (an adb restart or its timeout), and keeps that error', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox();
      const adb = ctx.adb;
      ctx.adb = (args) => {
        const cmd = args.join(' ');
        if (cmd.startsWith('shell screenrecord ')) {
          calls.push(cmd);
          throw new Error(`adb ${cmd} failed: timed out`);
        }
        return adb(args);
      };
      await expect(record({ seconds: 5, out }, ctx)).rejects.toThrow(/timed out/);
      const remote = calls[1].split(' ').at(-1);
      expect(calls.slice(2)).toEqual([`shell rm -f ${remote}`]);
    });
  });

  test('record refuses while Bob shows a live pairing code (his last state is Pairing) and films nothing', async () => {
    await withOut(async (out) => {
      const pairing = fakeBox({ log: `${stateLine('Connecting -> Ready')}${stateLine('Ready -> Pairing')}` });
      await expect(record({ seconds: 5, out }, pairing.ctx)).rejects.toThrow('Bob is showing a live pairing code: pair him or film inside a run');
      expect(pairing.calls).toEqual(['logcat -d -s BobBox']);
      expect(existsSync(out)).toBe(false);
      // Paired since: his last state is not Pairing, and device_state lines are not states.
      const paired = fakeBox({ log: `${stateLine('Connecting -> Pairing')}${stateLine('Pairing -> Ready')}I BobBox  : device_state volume=3\r\n` });
      await record({ seconds: 5, out }, paired.ctx);
      expect(paired.calls[1]).toMatch(/^shell screenrecord /);
    });
  });

  test('record refuses when Bob\'s log cannot tell what he shows (his Pairing line rotated out): not knowing is not safe', async () => {
    await withOut(async (out) => {
      for (const log of ['', 'I BobBox  : device_state volume=3\r\n']) {
        const unknown = fakeBox({ log });
        await expect(record({ seconds: 5, out }, unknown.ctx)).rejects.toThrow("Can't tell what Bob is showing: film inside a run");
        expect(unknown.calls).toEqual(['logcat -d -s BobBox']);
      }
      expect(existsSync(out)).toBe(false);
    });
  });

  test('logs dumps Bob\'s log and crashes only; link switches the knob and restarts Bob', async () => {
    await withOut(async (out) => {
      const box = fakeBox();
      await logs({ out }, box.ctx);
      expect(box.calls).toEqual(['logcat -d -s BobBox:* AndroidRuntime:E']);
      expect(readFileSync(join(out, 'bob.log'), 'utf8')).toMatch(/BobBox/);
      const off = fakeBox();
      await link({ on: false }, off.ctx);
      expect(off.calls).toEqual([LINK_OFF, QUERY_HOME, ...RESTART]);
    });
  });
});

describe('walk', () => {
  const FOCUS_CMD = 'shell dumpsys window | grep -m1 mCurrentFocus || true';
  const SETTINGS = 'Window{1a2 u0 com.facebook.alohaapps.settings/com.facebook.alohaapps.settings.SettingsActivity}';

  test('each step as typed becomes its scenario step, checked before anything reaches the device', () => {
    const steps = parseWalk(['tap:640,377', 'hold:640,377,800', 'swipe:10,20,30,40,250', 'key:BACK', 'wait:1.5', 'shot:probe', 'focus', 'log']);
    expect(steps.map(({ kind, value }) => [kind, value])).toEqual([['tap', [640, 377]], ['swipe', [640, 377, 640, 377, 800]],
      ['swipe', [10, 20, 30, 40, 250]], ['key', 'BACK'], ['wait', 1500], ['over', 'probe'], ['focus', undefined], ['log', undefined]]);
    expect(steps[1].text).toBe('hold:640,377,800');
    for (const [bad, why] of [['tap:1', /2 whole numbers/], ['tap:1,x', /2 whole numbers/], ['hold:1,2', /3 whole numbers/],
      ['swipe:1,2,3,4', /5 whole numbers/], ['wait:61', /ms from 0 to 60000/], ['wait:soon', /bad wait/], ['key:back', /an Android key/],
      ['shot:../x', /a file name/], ['answer', /is not one of/], ['gate:1', /is not one of/], ['gate-confirm:maybe', /is not one of/], ['tap', /is not one of/], [':1,2', /is not one of/]]) {
      expect(() => parseWalk([bad]), bad).toThrow(why);
    }
    expect(() => parseWalk(['shot:a', 'shot:a'])).toThrow(/shot a twice/);
    const opts = parseArgs(['walk', 'focus', 'shot:probe', '--serial', '192.0.2.46:5555', '--out', 'qa/w'], { cwd: root });
    expect([opts.command, opts.serial, opts.out, opts.steps.map((s) => s.text)]).toEqual(['walk', '192.0.2.46:5555', resolve(root, 'qa/w'),
      ['focus', 'shot:probe']]);
    expect(() => parseArgs(['walk'], { cwd: root })).toThrow(/walk needs steps/);
    expect(() => parseArgs(['walk', 'focus', '--record'], { cwd: root })).toThrow(/unknown option/);
  });

  test('Bob\'s last lines leave out his frames, control messages and update checks, each cut at 150 characters', () => {
    const log = ['--------- beginning of main', 'I BobBox  : ui frame 16 ms', 'I BobBox  : control status', 'I BobBox  : update check none',
      ...Array.from({ length: 7 }, (_, i) => `I BobBox  : state ${i}`), `I BobBox  : ${'x'.repeat(200)}`].join('\r\n');
    const lines = lastLines(log);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe('I BobBox  : state 2');
    expect(lines.at(-1)).toHaveLength(150);
  });

  test('walks the steps on the live Bob (no link switch, no restart), prints what each saw, and writes index.md with the shots', async () => {
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox({ kind: 'portal', front: null, replies: { [FOCUS_CMD]: `  mCurrentFocus=${SETTINGS}\r\n` },
        log: `${stateLine('Connecting -> Ready')}I BobBox  : ui frame 16 ms\r\n` });
      await walk({ out, steps: parseWalk(['tap:936,176', 'hold:640,377,800', 'key:BACK', 'wait:2', 'shot:probe', 'focus', 'log']) }, ctx);
      expect(calls).toEqual(['shell input tap 936 176', 'shell input swipe 640 377 640 377 800', 'shell input keyevent KEYCODE_BACK',
        'exec-out screencap -p', FOCUS_CMD, 'logcat -d -s BobBox:* AndroidRuntime:E']);
      expect(readFileSync(join(out, 'probe.png'))).toEqual(PNG);
      expect(printed).toContain('  5. shot:probe: 16:40:14');
      expect(printed).toContain(`  6. focus: ${SETTINGS}`);
      expect(printed.find((line) => line.startsWith('  7. log'))).not.toContain('ui frame');
      const index = readFileSync(join(out, 'index.md'), 'utf8');
      expect(index).toContain('- Device: PortalGo (portal), Android 10');
      expect(index).toContain('5. `shot:probe`: 16:40:14');
      expect(index).toContain('   ![probe](probe.png)');
      expect(index).toContain(`6. \`focus\`: ${SETTINGS}`);
      expect(index).toContain('7. `log`: 11-28 16:40:13.000  6702  6702 I BobBox  : state Connecting -> Ready');
      // More than one line: a code block under the step.
      const two = fakeBox({ kind: 'portal', log: `${stateLine('Connecting -> Ready')}${stateLine('Ready -> Listening')}` });
      await walk({ out, steps: parseWalk(['log']) }, two.ctx);
      expect(readFileSync(join(out, 'index.md'), 'utf8')).toContain('1. `log`\n\n   ```\n   11-28 16:40:13.000  6702  6702 I BobBox  : state ' +
        'Connecting -> Ready\n   11-28 16:40:13.000  6702  6702 I BobBox  : state Ready -> Listening\n   ```\n');
    });
  });

  test('the gate\'s sum is read from OCR text with its usual misreads, and anything else fails instead of a guess', () => {
    for (const [text, a, b] of [['What is 7 x 4?\r\n', 7, 4], ['What is 7 × 6?', 7, 6], ['What is 9 X 3?', 9, 3], ['What is 5 * 8 ?', 5, 8],
      ['What is 6x9?', 6, 9], ['Grown-ups only\nWhat is\n8 x 5?', 8, 5], ['Wh at is 4 x 7 ?', 4, 7]]) {
      expect(gateSum(text), text).toEqual({ a, b, answer: a * b });
    }
    // O for 0 is read as 0, which no gate sum has: it fails rather than tapping a wrong answer.
    expect(() => gateSum('What is O x 4?')).toThrow('OCR read 0 x 4 in "What is O x 4?", not a gate sum (4..9 x 3..9)');
    expect(() => gateSum('What is 4 x o?')).toThrow(/OCR read 4 x 0/);
    for (const [text, why] of [['', /no "a x b" in ""/], ['What is ? x ?', /no "a x b"/], ['What is 74?', /no "a x b"/],
      ['What is 12 x 4?', /no "a x b"/], ['What is 7 x 4? 6 x 5', /more than one/], ['What is 2 x 3?', /not a gate sum/], [null, /no "a x b"/]]) {
      expect(() => gateSum(text), String(text)).toThrow(why);
    }
    expect([gateShowing('What is 7 x 4?'), gateShowing('What is'), gateShowing('7 × 4'), gateShowing(''), gateShowing('  \r\n'),
      gateShowing('Timers 4:00')]).toEqual([true, true, true, false, false, false]);
  });

  test('the answer is tapped from the pad map in one shell command, with the confirm card\'s button in the same one', () => {
    expect(gateTaps(28)).toBe(`input tap ${GATE_PAD[2].join(' ')}; sleep 0.3; input tap ${GATE_PAD[8].join(' ')}`);
    expect(gateTaps(30)).toBe('input tap 796 376; sleep 0.3; input tap 640 628');
    expect(gateTaps(81, 'yes')).toBe(`input tap 640 544; sleep 0.3; input tap 484 376; sleep 1.5; input tap ${CONFIRM.yes.join(' ')}`);
    expect(gateTaps(12, 'no')).toMatch(/; sleep 1\.5; input tap 464 455$/);
    expect(parseWalk(['tap:600,20', 'gate', 'gate-confirm:no']).map(({ kind, value }) => [kind, value])).toEqual([['tap', [600, 20]],
      ['gate', { n: 2, confirm: null }], ['gate', { n: 3, confirm: 'no' }]]);
  });

  test('the gate OCR runs gate-ocr.ps1 on the shot and fails loudly when it cannot', () => {
    if (process.platform !== 'win32') {
      expect(() => gateOcr('x.png')).toThrow(/run it on Windows/);
      return;
    }
    const seen = [];
    const ok = (cmd, args) => {
      seen.push([cmd, args.at(-2).endsWith('gate-ocr.ps1'), args.at(-1)]);
      return { status: 0, stdout: 'What is 7 x 4?\r\n' };
    };
    expect(gateOcr('D:/qa/gate-2.png', { run: ok })).toBe('What is 7 x 4?\r\n');
    expect(seen).toEqual([['powershell', true, 'D:/qa/gate-2.png']]);
    expect(() => gateOcr('x.png', { run: () => ({ status: 1, stderr: 'no Windows OCR language\r\n' }) }))
      .toThrow('gate-ocr.ps1 failed: no Windows OCR language');
  });

  test('gate reads the sum, taps the answer with the confirm in one command, checks the card closed and keeps both shots', async () => {
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox({ kind: 'portal' });
      const reads = ['What is 7 × 4?', ''];
      const seen = [];
      ctx.ocr = (png) => {
        seen.push(png);
        return reads.shift();
      };
      await walk({ out, steps: parseWalk(['tap:500,212', 'gate-confirm:yes']) }, ctx);
      expect(calls).toEqual(['shell input tap 500 212', 'exec-out screencap -p',
        'shell input tap 640 376; sleep 0.3; input tap 640 544; sleep 1.5; input tap 816 455', 'exec-out screencap -p']);
      expect(seen).toEqual([join(out, 'gate-2.png'), join(out, 'gate-2-after.png')]);
      expect(readFileSync(join(out, 'gate-2-after.png'))).toEqual(PNG);
      expect(printed).toContain('  2. gate-confirm:yes: 7 x 4 = 28, confirm yes');
      expect(readFileSync(join(out, 'index.md'), 'utf8'))
        .toContain('2. `gate-confirm:yes`: 7 x 4 = 28, confirm yes\n\n   ![gate](gate-2.png) ![after](gate-2-after.png)');
    });
  });

  test('gate taps nothing when the sum cannot be read, and fails when the card is still up after the answer', async () => {
    await withOut(async (out) => {
      const blind = fakeBox({ kind: 'portal' });
      blind.ctx.ocr = () => 'What is ? x 4';
      await expect(walk({ out, steps: parseWalk(['gate', 'tap:1,1']) }, blind.ctx)).rejects.toThrow('step 1 (gate): OCR read no "a x b" in "What is ? x 4"');
      expect(blind.calls).toEqual(Array(9).fill('exec-out screencap -p'));
      const stuck = fakeBox({ kind: 'portal' });
      stuck.ctx.ocr = () => 'What is 6 x 9?';
      await expect(walk({ out, steps: parseWalk(['gate']) }, stuck.ctx)).rejects.toThrow('step 1 (gate): the gate still shows "What is 6 x 9?" after answering 54');
      expect(stuck.calls).toEqual(['exec-out screencap -p', 'shell input tap 640 460; sleep 0.3; input tap 484 460', 'exec-out screencap -p']);
    });
  });

  test('text types into the focused field with spaces as %s, and refuses what the device shell would read as syntax', async () => {
    expect(parseWalk(['text:Hi Bob 42', 'text:a.b@c-d_e+f=g/h:i,j']).map(({ kind, value }) => [kind, value]))
      .toEqual([['text', 'Hi Bob 42'], ['text', 'a.b@c-d_e+f=g/h:i,j']]);
    for (const bad of ['text:', 'text:a;b', 'text:a&b', 'text:$HOME', 'text:a|b', 'text:"q"', "text:it's", 'text:a`b', 'text:a>b',
      'text:(x)', 'text:50%', 'text:a\\b', 'text:a*', 'text:a?', 'text:a\nb', 'text:#x', 'text:a!']) {
      expect(() => parseWalk([bad]), bad).toThrow(/text needs letters, digits, spaces or/);
    }
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox({ kind: 'portal' });
      await walk({ out, steps: parseWalk(['tap:640,300', 'text:Hi Bob  2']) }, ctx);
      expect(calls).toEqual(['shell input tap 640 300', 'shell input text Hi%sBob%s%s2']);
      expect(printed).toContain('  2. text:Hi Bob  2: typed 9 characters');
    });
  });

  test('gate-maybe answers a gate that shows, and skips cleanly (no taps) when the gate passed seconds ago is still open', async () => {
    expect(parseWalk(['gate-maybe']).map(({ kind, value }) => [kind, value])).toEqual([['gate', { n: 1, confirm: null, maybe: true }]]);
    expect(() => parseWalk(['gate-maybe-confirm:yes'])).toThrow(/is not one of/);
    await withOut(async (out) => {
      const open = fakeBox({ kind: 'portal' });
      open.ctx.ocr = () => '  \r\n';
      const t0 = open.ctx.now().getTime();
      await walk({ out, steps: parseWalk(['gate-maybe', 'tap:1,1']) }, open.ctx);
      // It skips only after the ~2 s fade-in wait: a shot every 250 ms (9 in all), then the next step.
      expect(open.calls).toEqual([...Array(9).fill('exec-out screencap -p'), 'shell input tap 1 1']);
      expect(open.ctx.now().getTime() - t0).toBe(2000);
      expect(open.printed).toContain('  1. gate-maybe: no gate card, skipped');
      expect(readFileSync(join(out, 'index.md'), 'utf8')).toContain('1. `gate-maybe`: no gate card, skipped\n\n   ![gate](gate-1.png)\n');
      const shown = fakeBox({ kind: 'portal' });
      const reads = ['What is 6 x 9?', ''];
      shown.ctx.ocr = () => reads.shift();
      await walk({ out, steps: parseWalk(['gate-maybe']) }, shown.ctx);
      expect(shown.calls).toEqual(['exec-out screencap -p', 'shell input tap 640 460; sleep 0.3; input tap 484 460', 'exec-out screencap -p']);
      expect(shown.printed).toContain('  1. gate-maybe: 6 x 9 = 54');
      // Plain gate still fails on the same empty read: it never taps blind.
      const plain = fakeBox({ kind: 'portal' });
      plain.ctx.ocr = () => '';
      const p0 = plain.ctx.now().getTime();
      await expect(walk({ out, steps: parseWalk(['gate']) }, plain.ctx)).rejects.toThrow('step 1 (gate): OCR read no "a x b" in ""');
      expect(plain.calls).toEqual(Array(9).fill('exec-out screencap -p'));
      expect(plain.ctx.now().getTime() - p0).toBe(2000);
    });
  });

  test('gate waits out the card\'s fade-in: an empty read is shot again every 250 ms until the sum shows', async () => {
    await withOut(async (out) => {
      const fading = fakeBox({ kind: 'portal' });
      const reads = ['', '', 'What is 7 x 4?\r\n', ''];
      fading.ctx.ocr = () => reads.shift();
      const t0 = fading.ctx.now().getTime();
      await walk({ out, steps: parseWalk(['gate']) }, fading.ctx);
      expect(fading.calls).toEqual(['exec-out screencap -p', 'exec-out screencap -p', 'exec-out screencap -p',
        `shell ${gateTaps(28)}`, 'exec-out screencap -p']);
      expect(fading.printed).toContain('  1. gate: 7 x 4 = 28');
      expect(fading.ctx.now().getTime() - t0).toBe(500 + 1500);
      // A half-faded card shows its title but not the whole sum yet: shot again, not failed.
      const half = fakeBox({ kind: 'portal' });
      const halfReads = ['What is 7 x', 'What is 7 x 4?', ''];
      half.ctx.ocr = () => halfReads.shift();
      await walk({ out, steps: parseWalk(['gate']) }, half.ctx);
      expect(half.calls).toEqual(['exec-out screencap -p', 'exec-out screencap -p', `shell ${gateTaps(28)}`, 'exec-out screencap -p']);
    });
  });

  test.skipIf(process.platform !== 'win32')('the real gate OCR reads 28 off the full card, and the fading card is not showing yet', () => {
    const full = gateOcr(resolve(here, 'fixtures/gate-card-local.png'));
    expect(gateSum(full).answer).toBe(28);
    expect(gateShowing(gateOcr(resolve(here, 'fixtures/gate-card-local-fading.png')))).toBe(false);
  }, 30_000);

  test('confirm opens a confirm card and answers it within one adb shell command', async () => {
    expect(parseWalk(['confirm:936,176,yes', 'confirm:1,2,no']).map(({ kind, value }) => [kind, value]))
      .toEqual([['confirm', { at: [936, 176], answer: 'yes' }], ['confirm', { at: [1, 2], answer: 'no' }]]);
    for (const bad of ['confirm:1,2', 'confirm:1,2,maybe', 'confirm:x,2,yes', 'confirm:yes']) expect(() => parseWalk([bad]), bad).toThrow(/is not one of/);
    await withOut(async (out) => {
      const { ctx, calls, printed } = fakeBox({ kind: 'portal' });
      await walk({ out, steps: parseWalk(['confirm:936,176,yes', 'confirm:500,600,no']) }, ctx);
      expect(calls).toEqual([`shell input tap 936 176; sleep 1.5; input tap ${CONFIRM.yes.join(' ')}`,
        `shell input tap 500 600; sleep 1.5; input tap ${CONFIRM.no.join(' ')}`]);
      expect(printed).toContain('  1. confirm:936,176,yes: tapped 936,176, then yes');
    });
  });

  test('a failed step stops the walk after index.md says so', async () => {
    await withOut(async (out) => {
      const { ctx, calls } = fakeBox({ kind: 'portal', replies: { 'exec-out screencap -p': 'not a png' } });
      await expect(walk({ out, steps: parseWalk(['shot:probe', 'focus']) }, ctx)).rejects.toThrow('step 1 (shot:probe): screencap returned no PNG');
      expect(calls).toEqual(['exec-out screencap -p']);
      expect(readFileSync(join(out, 'index.md'), 'utf8')).toContain('1. `shot:probe` (failed: screencap returned no PNG)');
    });
  });
});
