import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactElement } from 'react';
import { Activity, ArrowLeft, Camera, Download, House, Monitor, MonitorOff, MonitorPlay, MonitorUp, Play, RefreshCw, RotateCcw, SlidersHorizontal, Volume2 } from 'lucide-react';
import { useAppShellMobile } from '@astryxdesign/core/AppShell';
import { AspectRatio } from '@astryxdesign/core/AspectRatio';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { List, ListItem } from '@astryxdesign/core/List';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Section } from '@astryxdesign/core/Section';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Slider } from '@astryxdesign/core/Slider';
import { StackItem } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import { useRefreshOnFocus } from '@/lib/use-refresh-on-focus';
import {
  batteryLevel, downloadDiagnostics, getControl, getControlLogs, getMirrorFrame, sendControlCommand,
  type ControlCommand, type ControlCrash, type ControlErrorCode, type ControlHealth, type ControlReply, type ControlStatus,
  type ControlUpdate, type Device, type DeviceControl, type LogStopReason, type MirrorRead, type UpdateState,
} from './devices-api';

// Remote control (Bob box control channel v1 + v1.1): the device page's section
// for a Bob box on Android (the Portal). What the Portal's control service last
// reported, read every 5 s while the page is visible, one button per command,
// then its update, a live log stream, the diagnostics bundle and recent crashes.
// A command waits for the box's answer (the server gives it up to 10 s); every
// button waits with it, and the answer is a toast. The buttons use onClick, not
// clickAction: clickAction runs as a transition, which holds the "busy" state
// back until the answer, so the others stayed live.

const POLL_MS = 5_000;
const LOG_POLL_MS = 2_000;
/** As many lines as the server keeps per device. */
const LOG_KEEP = 2_000;
const WIFI_WORDS = ['Very weak', 'Weak', 'Fair', 'Good', 'Excellent'];
const NOT_CONNECTED = "Bob's control service hasn't connected yet. It runs with Bob on a Portal.";
const LOAD_FAILED = "Couldn't load Bob's status. Trying again.";
/** The server refuses owner commands this long after Stop at the box (row 15.4). */
const STOP_HOLD_MS = 120_000;
const STOPPED_AT_BOX = 'Stopped at the box. You can try again in 2 minutes.';
const CONTROLLING = "You're controlling Bob.";
const NATIVE_NOTE = "Native crashes aren't visible to apps on Android 10, so they aren't listed.";

// The model the device paired with: a microcontroller board (Cardputer, Bob's
// Waveshare) has no control service; an Android box names its Build.MODEL (the
// Portal Go is "PortalGo"; a blank one pairs as "Android").
const BOARD_MODEL = /cardputer|waveshare/i;
const BOB_BOX_MODEL = /portal|android/i;

type IconSource = ComponentProps<typeof Icon>['icon'];
type ControlDevice = Pick<Device, 'id' | 'name' | 'model'>;
type Snapshot = { state: 'loading' | 'ready' | 'failed'; control: DeviceControl | null };

/**
 * GET /control now and every 5 s while the document is visible; nothing while
 * it is hidden or after unmount, and at once when the reader comes back. A
 * failed read keeps the last good one.
 */
function useDeviceControl(deviceId: string): Snapshot & { refresh: () => Promise<void> } {
  const [snapshot, setSnapshot] = useState<Snapshot>({ state: 'loading', control: null });
  const alive = useRef(true);
  const reading = useRef(false);
  const back = useRefreshOnFocus();
  const refresh = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    try {
      const control = await getControl(deviceId);
      if (alive.current) setSnapshot({ state: 'ready', control });
    } catch {
      if (alive.current) setSnapshot((last) => (last.control === null ? { state: 'failed', control: null } : last));
    } finally {
      reading.current = false;
    }
  }, [deviceId]);
  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void refresh();
    }, POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refresh]);
  useEffect(() => {
    if (back > 0) void refresh();
  }, [back, refresh]);
  return { ...snapshot, refresh };
}

function successText(command: ControlCommand, reply: Extract<ControlReply, { ok: true }>, name: string): string {
  switch (command.name) {
    case 'ping': return `${name} answered in ${reply.ms} ms.`;
    case 'bring_to_front': return 'Bob is in front.';
    case 'restart_bob': return 'Bob is restarting.';
    case 'take_selfie': return 'Say cheese! Bob is taking a selfie.';
    case 'set_volume': return `Volume set to ${reply.result.volume ?? command.args.volume}.`;
    case 'screen': return command.args.on ? 'Screen turned on.' : 'Screen turned off.';
    case 'check_update': return `${name} is checking for updates.`;
    case 'logs_start': return `${name} is sending its logs.`;
    case 'logs_stop': return 'Stopping the log stream.';
    case 'collect_diagnostics': return `${name} is collecting diagnostics.`;
    case 'go': return 'Done.';
    case 'mirror_start': return 'Mirror started.';
    case 'mirror_stop': return 'Mirror stopped.';
  }
}

function errorText(code: ControlErrorCode, name: string): string {
  const texts: Partial<Record<ControlErrorCode, string>> = {
    offline: `${name} is offline.`,
    timeout: `${name} didn't answer. Try again.`,
    no_private_chat: `Switch ${name} to your private chat to take a selfie.`,
    busy: `${name} is busy. Try again in a moment.`,
    unsupported: `${name} can't do that yet.`,
    unknown_command: `Update Bob on ${name} to use this.`,
    stopped_at_box: STOPPED_AT_BOX,
  };
  return texts[code] ?? `Couldn't do that on ${name}. Try again.`;
}

/** Sends one command at a time and says how it went; a success re-reads the status. */
function useControlCommand(
  device: Pick<Device, 'id' | 'name'>, refresh: () => Promise<void>,
): { busy: string | null; run: (label: string, command: ControlCommand) => Promise<boolean> } {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const sending = useRef(false);
  const run = async (label: string, command: ControlCommand): Promise<boolean> => {
    if (sending.current) return false;
    sending.current = true;
    setBusy(label);
    const reply = await sendControlCommand(device.id, command);
    sending.current = false;
    setBusy(null);
    toast({
      body: reply.ok ? successText(command, reply, device.name) : errorText(reply.error.code, device.name),
      type: reply.ok ? 'info' : 'error',
      isAutoHide: true,
      uniqueID: `device-control-${device.id}`,
    });
    if (reply.ok || reply.error.code === 'stopped_at_box') void refresh();
    return reply.ok;
  };
  return { busy, run };
}

/** The section's one command queue, and whether the box takes a command now (online, not held by Stop at the box). */
type Runner = ReturnType<typeof useControlCommand> & { online: boolean; offlineReason: string | undefined };

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * When Stop at the box still holds the commands: the end time, or null. One
 * timer to that end re-renders the section; the 5 s status read does the rest.
 */
function useStopHold(stoppedAt: string | null): number | null {
  const [, tick] = useState(0);
  const until = stoppedAt === null ? 0 : Date.parse(stoppedAt) + STOP_HOLD_MS;
  useEffect(() => {
    const left = until - Date.now();
    if (left <= 0) return undefined;
    const timer = setTimeout(() => tick((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [until]);
  return until > Date.now() ? until : null;
}

type CommandButtonProps = {
  runner: Runner;
  label: string;
  icon: IconSource;
  command: ControlCommand;
  isDisabled?: boolean;
  /** After the box said yes. */
  onDone?: () => void;
};

/** A command's button: off while the box is offline or another command is in flight. */
function CommandButton({ runner, label, icon, command, isDisabled = false, onDone }: CommandButtonProps): ReactElement {
  const { busy, online, offlineReason, run } = runner;
  const send = async (): Promise<void> => {
    if (await run(label, command)) onDone?.();
  };
  return (
    <Button
      label={label}
      variant="secondary"
      size="sm"
      icon={<Icon icon={icon} size="sm" />}
      isDisabled={isDisabled || !online || (busy !== null && busy !== label)}
      isLoading={busy === label}
      tooltip={offlineReason}
      onClick={() => void send()}
    />
  );
}

function wifiText({ rssi_dbm, level }: ControlStatus['wifi']): string {
  if (level === null) return 'Not on Wi-Fi';
  const word = WIFI_WORDS[level] ?? 'Unknown';
  return rssi_dbm === null ? word : `${word} · ${rssi_dbm} dBm`;
}

const permissionText = (value: 'granted' | 'denied'): string => (value === 'granted' ? 'Allowed' : 'Not allowed');

function StatusFacts({ online, lastSeen, status }: { online: boolean; lastSeen: string | null; status: ControlStatus }): ReactElement {
  const { isMobile } = useAppShellMobile();
  const presence = online ? 'Online' : 'Offline';
  return (
    <MetadataList columns={isMobile ? 'single' : 5}>
      <MetadataListItem label="Control">
        <HStack gap={1} vAlign="center">
          <StatusDot variant={online ? 'success' : 'neutral'} label={presence} />
          <Text type="inherit">{presence}</Text>
        </HStack>
      </MetadataListItem>
      <MetadataListItem label="Last seen">
        {lastSeen === null ? 'Unknown' : <Timestamp value={lastSeen} format="relative" type="inherit" color="inherit" isLive />}
      </MetadataListItem>
      <MetadataListItem label="Bob">{status.bob_in_front ? 'In front' : 'In the background'}</MetadataListItem>
      <MetadataListItem label="Battery">{batteryLevel(status.battery)}</MetadataListItem>
      <MetadataListItem label="Microphone">{permissionText(status.permissions.mic)}</MetadataListItem>
      <MetadataListItem label="Camera">{permissionText(status.permissions.camera)}</MetadataListItem>
      <MetadataListItem label="Wi-Fi">{wifiText(status.wifi)}</MetadataListItem>
      <MetadataListItem label="Screen">{status.screen_on ? 'On' : 'Off'}</MetadataListItem>
    </MetadataList>
  );
}

const COMMANDS: Array<{ label: string; icon: IconSource; command: ControlCommand }> = [
  { label: 'Bring Bob to front', icon: MonitorUp, command: { name: 'bring_to_front', args: {} } },
  { label: 'Restart Bob', icon: RotateCcw, command: { name: 'restart_bob', args: {} } },
  { label: 'Take a selfie', icon: Camera, command: { name: 'take_selfie', args: {} } },
  { label: 'Screen on', icon: Monitor, command: { name: 'screen', args: { on: true } } },
  { label: 'Screen off', icon: MonitorOff, command: { name: 'screen', args: { on: false } } },
  { label: 'Ping', icon: Activity, command: { name: 'ping', args: {} } },
];
/** Moving Bob's screen stays one labelled group, so Home, Back and Quick settings never split across rows. */
const NAV_COMMANDS: Array<{ label: string; icon: IconSource; command: ControlCommand }> = [
  // ui_catalog target ids (apps/android/app/src/test/resources/os/ui_catalog.json).
  { label: 'Home', icon: House, command: { name: 'go', args: { target: 'home' } } },
  { label: 'Back', icon: ArrowLeft, command: { name: 'go', args: { target: 'back' } } },
  { label: 'Quick settings', icon: SlidersHorizontal, command: { name: 'go', args: { target: 'qs' } } },
];
const SET_VOLUME = 'Set volume';

/** Every command needs the box: offline, all of them are off with the reason. */
function Commands({ runner, volume }: { runner: Runner; volume: number }): ReactElement {
  const [draft, setDraft] = useState<number | null>(null);
  const target = draft ?? volume;
  return (
    <VStack gap={4}>
      <HStack gap={2} wrap="wrap" vAlign="center">
        {COMMANDS.map(({ label, icon, command }) => (
          <CommandButton key={label} runner={runner} label={label} icon={icon} command={command} />
        ))}
      </HStack>
      <VStack gap={2}>
        <Heading level={4}>Move Bob's screen</Heading>
        <HStack gap={2} wrap="wrap" vAlign="center">
          {NAV_COMMANDS.map(({ label, icon, command }) => (
            <CommandButton key={label} runner={runner} label={label} icon={icon} command={command} />
          ))}
        </HStack>
      </VStack>
      <HStack gap={2} vAlign="end">
        <StackItem size="fill">
          <Slider
            label="Volume"
            description="Bob's playback volume, 0 to 10."
            min={0}
            max={10}
            step={1}
            valueDisplay="text"
            value={target}
            isDisabled={!runner.online || (runner.busy !== null && runner.busy !== SET_VOLUME)}
            disabledMessage={runner.offlineReason}
            onChange={setDraft}
          />
        </StackItem>
        <CommandButton
          runner={runner}
          label={SET_VOLUME}
          icon={Volume2}
          command={{ name: 'set_volume', args: { volume: target } }}
          onDone={() => setDraft(null)}
        />
      </HStack>
    </VStack>
  );
}

// The live mirror (row 15.2): 2 fps asked of the box, read every 500 ms so neither 1 nor 2 fps misses a frame.
const MIRROR_POLL_MS = 500;
const MIRROR_FPS = 2;
const MIRROR_START: ControlCommand = { name: 'mirror_start', args: { fps: MIRROR_FPS } };
const MIRROR_STOP: ControlCommand = { name: 'mirror_stop', args: {} };

/** What the hook keeps between reads: the ETag last served, and the object URL on screen. */
type MirrorPicture = { etag: string | null; url: string | null };

/**
 * One frame read's effect on the picture: `undefined` keeps what is shown (304, or a failed read),
 * null clears it (204: no frame, stopped, expired), a string is the new object URL.
 */
function applyMirrorRead(result: MirrorRead, picture: MirrorPicture): string | null | undefined {
  switch (result.kind) {
    case 'same':
    case 'failed':
      return undefined;
    case 'none':
      picture.etag = null;
      if (picture.url !== null) URL.revokeObjectURL(picture.url);
      picture.url = null;
      return null;
    case 'frame': {
      picture.etag = result.etag;
      const next = URL.createObjectURL(result.blob);
      if (picture.url !== null) URL.revokeObjectURL(picture.url);
      picture.url = next;
      return next;
    }
  }
}

/**
 * The live frame while the mirror is on: GET .../mirror/frame every 500 ms with
 * the last frame's ETag (an unchanged one answers 304, no bytes), one object
 * URL per frame, each revoked when the next arrives. A hidden document stops
 * reading; the server's 204 (no frame, stopped, expired) clears the picture.
 */
function useMirrorFrame(deviceId: string, active: boolean): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!active) {
      setSrc(null);
      return undefined;
    }
    let alive = true;
    let reading = false;
    const picture: MirrorPicture = { etag: null, url: null };
    const read = async (): Promise<void> => {
      if (reading || document.visibilityState === 'hidden') return;
      reading = true;
      const result = await getMirrorFrame(deviceId, picture.etag);
      reading = false;
      if (!alive) return;
      const next = applyMirrorRead(result, picture);
      if (next !== undefined) setSrc(next);
    };
    void read();
    const timer = setInterval(() => void read(), MIRROR_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
      if (picture.url !== null) URL.revokeObjectURL(picture.url);
    };
  }, [deviceId, active]);
  return src;
}

/** "2 frames a second", or "1 frame a second": the fps the box acked, the request's while it has not. */
function mirrorSpeed(fps: number | null): string {
  const value = fps ?? MIRROR_FPS;
  return value === 1 ? '1 frame a second' : `${value} frames a second`;
}

type MirrorProps = { runner: Runner; deviceId: string; mirror: DeviceControl['mirror'] };

/** The mirror section: Start/Stop and Bob's screen, refreshed while it is on. The camera preview is blacked out on the box. */
function Mirror({ runner, deviceId, mirror }: MirrorProps): ReactElement {
  const frame = useMirrorFrame(deviceId, mirror.active);
  return (
    <VStack gap={3}>
      <Heading level={3}>Mirror</Heading>
      <Text type="supporting">
        {`A live picture of Bob's screen, ${mirrorSpeed(mirror.fps)}. The camera preview is blacked out on the box.`}
      </Text>
      <HStack gap={2} wrap="wrap" vAlign="center">
        <CommandButton runner={runner} label="Start mirror" icon={MonitorPlay} command={MIRROR_START} isDisabled={mirror.active} />
        <CommandButton runner={runner} label="Stop mirror" icon={MonitorOff} command={MIRROR_STOP} isDisabled={!mirror.active} />
      </HStack>
      <AspectRatio ratio={16 / 10} fit="cover">
        {frame === null ? <Skeleton /> : <img src={frame} alt="Bob's screen, live" />}
      </AspectRatio>
      {mirror.active && frame === null && <Text type="supporting">Waiting for Bob's screen...</Text>}
      {!mirror.active && <Text type="supporting">Start the mirror to see Bob's screen.</Text>}
    </VStack>
  );
}

const UPDATE_TEXT: Record<UpdateState, string> = {
  idle: 'Up to date',
  checking: 'Checking for updates',
  downloading: 'Downloading',
  ready: 'Ready: waiting for a tap on the Portal',
  installing: 'Installing',
  installed: 'Update installed',
  failed: 'Failed',
  // A check that could not run (no release source set up yet, or no answer): never "up to date".
  unavailable: 'Update check unavailable',
};

function updateText(update: ControlUpdate | null): string {
  if (update === null) return 'Not reported yet';
  if (update.state === 'failed' && update.error !== null) return `Failed: ${update.error.message}`;
  return UPDATE_TEXT[update.state];
}

// Row 27.1: the new build's bounded health after an overnight install. A failed check means the last good build is
// re-released with a higher version (roll-forward): the box does not downgrade.
const HEALTH_TEXT: Record<ControlHealth['state'], string> = {
  checking: 'Checking the update',
  ok: 'Update healthy',
  failed: 'Update failed, rolling forward',
};

const HEALTH_REASON: Partial<Record<NonNullable<ControlHealth['reason']>, string>> = {
  crash: 'Bob crashed after the update.',
  welcome_timeout: "Bob didn't come back in time.",
};

/** The one health line under the Updates facts; null while no install window runs. */
function healthNote(health: ControlHealth): string | null {
  return health.reason === null ? null : (HEALTH_REASON[health.reason] ?? null);
}

/** The newer version the box found, when there is one. */
function targetText(update: ControlUpdate | null): string | null {
  const code = update?.target_version_code ?? null;
  if (update === null || code === null || code <= update.current_version_code) return null;
  return update.target_version_name === null ? String(code) : `${update.target_version_name} (${code})`;
}

/** There is no install from here: installing needs a tap on the Portal's "Bob update ready" prompt. */
function Updates({ runner, status, update }: { runner: Runner; status: ControlStatus; update: ControlUpdate | null }): ReactElement {
  const { isMobile } = useAppShellMobile();
  const target = targetText(update);
  const health = update?.health ?? null;
  const note = health === null ? null : healthNote(health);
  return (
    <VStack gap={3}>
      <Heading level={3}>Updates</Heading>
      <MetadataList columns={isMobile ? 'single' : 3}>
        <MetadataListItem label="Installed">{`${status.app_version} (${status.version_code})`}</MetadataListItem>
        <MetadataListItem label="Update">{updateText(update)}</MetadataListItem>
        {target !== null && <MetadataListItem label="Available">{target}</MetadataListItem>}
        {health !== null && <MetadataListItem label="Update health">{HEALTH_TEXT[health.state]}</MetadataListItem>}
      </MetadataList>
      {note !== null && <Text type="supporting">{note}</Text>}
      {update?.state === 'downloading' && (
        <ProgressBar label="Downloading update" value={update.progress ?? 0} isIndeterminate={update.progress === null} hasValueLabel />
      )}
      <HStack gap={2} wrap="wrap" vAlign="center">
        <CommandButton runner={runner} label="Check now" icon={RefreshCw} command={{ name: 'check_update', args: {} }} />
      </HStack>
    </VStack>
  );
}

type LogEnd = LogStopReason | 'unknown';

const LOG_END: Record<LogEnd, string> = {
  stopped: 'Stopped: you stopped it.',
  time: 'Stopped: time limit reached.',
  bytes: 'Stopped: size limit reached.',
  error: "Stopped: Bob couldn't read its logs.",
  unknown: 'Stopped.',
};

type LogStream = {
  lines: string[];
  streaming: boolean;
  /** Why the last stream seen here ended; null before one ends. */
  ended: LogEnd | null;
  started: () => void;
  stopped: () => void;
};

/**
 * Bob's own log lines while a stream runs: GET .../control/logs after the last
 * seq at once, then every 2 s while the document is visible, the last 2000
 * kept. A stream starts here (Start) or is picked up when the status says one
 * runs; it ends when a read says it no longer streams, which stops the reads.
 */
function useLogStream(deviceId: string, serverStreaming: boolean): LogStream {
  const [lines, setLines] = useState<string[]>([]);
  const [streaming, setStreaming] = useState(serverStreaming);
  const [ended, setEnded] = useState<LogEnd | null>(null);
  const next = useRef(0);
  const reading = useRef(false);
  const stoppedHere = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (serverStreaming) setStreaming(true);
  }, [serverStreaming]);
  const read = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    try {
      const page = await getControlLogs(deviceId, next.current);
      if (!alive.current) return;
      next.current = page.next;
      if (page.lines.length > 0) setLines((old) => [...old, ...page.lines.map((line) => line.text)].slice(-LOG_KEEP));
      if (!page.streaming) {
        setStreaming(false);
        setEnded(page.reason ?? (stoppedHere.current ? 'stopped' : 'unknown'));
      }
    } catch {
      // A failed read keeps the stream: the next tick reads again.
    } finally {
      reading.current = false;
    }
  }, [deviceId]);
  useEffect(() => {
    if (!streaming) return undefined;
    void read();
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void read();
    }, LOG_POLL_MS);
    return () => clearInterval(timer);
  }, [streaming, read]);
  const started = useCallback(() => {
    stoppedHere.current = false;
    setLines([]);
    setEnded(null);
    setStreaming(true);
  }, []);
  // The box sends its last batch before it acks the stop, so read it now.
  const stopped = useCallback(() => {
    stoppedHere.current = true;
    void read();
  }, [read]);
  return { lines, streaming, ended, started, stopped };
}

/** The box's defaults: five minutes or 256 KiB, whichever comes first. */
const LOGS_START: ControlCommand = { name: 'logs_start', args: { max_seconds: 300, max_bytes: 262_144 } };

function logStatus({ streaming, ended }: LogStream): string {
  if (streaming) return 'Streaming. New lines show up every 2 seconds.';
  return ended === null ? "Start a stream to see Bob's own log lines here." : LOG_END[ended];
}

function Logs({ runner, stream }: { runner: Runner; stream: LogStream }): ReactElement {
  return (
    <VStack gap={3}>
      <Heading level={3}>Logs</Heading>
      <HStack gap={2} wrap="wrap" vAlign="center">
        <CommandButton runner={runner} label="Start logs" icon={Play} command={LOGS_START} onDone={stream.started} />
        <CommandButton
          runner={runner}
          label="Stop logs"
          icon="stop"
          command={{ name: 'logs_stop', args: {} }}
          isDisabled={!stream.streaming}
          onDone={stream.stopped}
        />
      </HStack>
      <Text type="supporting">{logStatus(stream)}</Text>
      {stream.lines.length > 0 && (
        <CodeBlock code={stream.lines.join('\n')} title="Bob's log" size="sm" width="100%" maxHeight={320} isWrapped data-testid="bob-log" />
      )}
    </VStack>
  );
}

function sizeText(bytes: number): string {
  if (bytes < 1_048_576) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

type DiagnosticsProps = { runner: Runner; deviceId: string; diagnostics: DeviceControl['diagnostics'] };

/** The latest bundle lives on the server (24 h), so it downloads while the box is offline. */
function Diagnostics({ runner, deviceId, diagnostics }: DiagnosticsProps): ReactElement {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const download = async (): Promise<void> => {
    setSaving(true);
    const saved = await downloadDiagnostics(deviceId);
    setSaving(false);
    if (!saved) {
      toast({ body: "Couldn't download the diagnostics. Try again.", type: 'error', isAutoHide: true, uniqueID: `device-diagnostics-${deviceId}` });
    }
  };
  return (
    <VStack gap={3}>
      <Heading level={3}>Diagnostics</Heading>
      <Text type="supporting">
        {diagnostics === null ? 'Nothing collected yet.' : (
          <>
            {'Collected '}
            <Timestamp value={diagnostics.received_at} format="relative" type="inherit" color="inherit" isLive />
            {` · ${sizeText(diagnostics.bytes)}`}
          </>
        )}
      </Text>
      <HStack gap={2} wrap="wrap" vAlign="center">
        <CommandButton runner={runner} label="Collect diagnostics" icon="wrench" command={{ name: 'collect_diagnostics', args: {} }} />
        {diagnostics !== null && (
          <Button
            label="Download diagnostics"
            variant="secondary"
            size="sm"
            icon={<Icon icon={Download} size="sm" />}
            isLoading={saving}
            onClick={() => void download()}
          />
        )}
      </HStack>
    </VStack>
  );
}

const PROCESS: Record<ControlCrash['process'], string> = { ui: 'Bob', control: 'Control service' };

function Crashes({ crashes }: { crashes: ControlCrash[] }): ReactElement {
  const heading = <Heading level={3}>Recent crashes</Heading>;
  return (
    <VStack gap={2}>
      {crashes.length === 0 ? (
        <>
          {heading}
          <Text type="supporting">No crashes recorded.</Text>
        </>
      ) : (
        <List header={heading} hasDividers density="compact">
          {crashes.map((crash, index) => (
            <ListItem
              key={`${crash.at}-${index}`}
              label={crash.exception}
              description={`${PROCESS[crash.process]} · ${crash.frame === '' ? "No frame in Bob's code" : crash.frame}`}
              endContent={<Timestamp value={crash.at} format="relative" type="supporting" />}
            />
          ))}
        </List>
      )}
      <Text type="supporting" size="sm">{NATIVE_NOTE}</Text>
    </VStack>
  );
}

type PanelProps = { device: ControlDevice; control: DeviceControl; status: ControlStatus; refresh: () => Promise<void> };

function ControlPanel({ device, control, status, refresh }: PanelProps): ReactElement {
  const { busy, run } = useControlCommand(device, refresh);
  const stream = useLogStream(device.id, control.logs.streaming);
  const heldUntil = useStopHold(control.remote.stopped_at_box);
  const offlineReason = !control.online ? `${device.name} is offline` : heldUntil !== null ? `Try again at ${clock(heldUntil)}` : undefined;
  const runner: Runner = { busy, run, online: control.online && heldUntil === null, offlineReason };
  return (
    <VStack gap={6}>
      <VStack gap={4}>
        <StatusFacts online={control.online} lastSeen={control.last_seen} status={status} />
        {heldUntil !== null && (
          <Text type="supporting">{`Stopped at the box at ${clock(heldUntil - STOP_HOLD_MS)}. You can try again at ${clock(heldUntil)}.`}</Text>
        )}
        {heldUntil === null && control.remote.active && <Text type="supporting">{CONTROLLING}</Text>}
        <Commands runner={runner} volume={status.volume} />
      </VStack>
      <Mirror runner={runner} deviceId={device.id} mirror={control.mirror} />
      <Updates runner={runner} status={status} update={control.update} />
      <Logs runner={runner} stream={stream} />
      <Diagnostics runner={runner} deviceId={device.id} diagnostics={control.diagnostics} />
      <Crashes crashes={control.crashes} />
    </VStack>
  );
}

/** Shown for a Bob box: a Portal (or "Android") model, or any model whose control service has reported. */
function RemoteControl({ device }: { device: ControlDevice }): ReactElement | null {
  const { state, control, refresh } = useDeviceControl(device.id);
  const status = control?.status ?? null;
  if (status === null && !BOB_BOX_MODEL.test(device.model)) return null;
  let body: ReactElement;
  if (state === 'loading') body = <Skeleton height={48} />;
  else if (control === null || status === null) body = <Text type="supporting">{state === 'failed' ? LOAD_FAILED : NOT_CONNECTED}</Text>;
  else body = <ControlPanel device={device} control={control} status={status} refresh={refresh} />;
  return (
    <Section dividers={['bottom']} paddingInline={6}>
      <VStack gap={3}>
        <Heading level={2}>Remote control</Heading>
        {body}
      </VStack>
    </Section>
  );
}

/** The device page's Remote control section; never on a board (Cardputer, Waveshare), which has no control service. */
export function PortalControl({ device }: { device: ControlDevice }): ReactElement | null {
  return BOARD_MODEL.test(device.model) ? null : <RemoteControl device={device} />;
}
