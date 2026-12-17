import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { CheckboxList, CheckboxListItem } from '@astryxdesign/core/CheckboxList';
import { Collapsible, CollapsibleGroup } from '@astryxdesign/core/Collapsible';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { HStack } from '@astryxdesign/core/HStack';
import { Selector } from '@astryxdesign/core/Selector';
import { Slider } from '@astryxdesign/core/Slider';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import { useAnnounce } from '@astryxdesign/core/hooks';
import { SlideshowFolder } from './slideshow-folder';
import {
  AMBIENT_KINDS, isDeviceOnline, updateDeviceSettings, type AmbientKind, type AmbientPhotos, type AmbientSettings, type Device, type DeviceSettings, type DeviceSettingsPatch, type ListeningMode,
  type NotificationPrivacy, type OsSettings, type Personality, type RingSound, type WakeWord,
} from './devices-api';

// #668 "Settings" (#327, #389): the device's settings folded into groups, each
// a row with a one-line summary that expands to its controls. Mute and Do not
// disturb are the header's toggles; they save through the same
// useDeviceSettingsSave as every control here, so the two can never race.
// Firmware that cannot take settings yet says so once, at the top.

// Row 6.4 (O3): the box's name, Hands-free, for the same wake setting.
const MODE_OPTIONS: Array<{ value: ListeningMode; label: string }> = [
  { value: 'ptt', label: 'Push to talk' },
  { value: 'wake', label: 'Hands-free' },
  { value: 'announce_only', label: 'Announcements only' },
];
// Row 6.4 (O3/O4): a Bob OS box's own modes and labels; Mic off and Silent are its OS settings, not a wire mode.
type BoxMode = ListeningMode | 'mic_off' | 'silent';
const BOX_MODE_OPTIONS: Array<{ value: BoxMode; label: string }> = [
  { value: 'wake', label: 'Hands-free' },
  { value: 'ptt', label: 'Push to talk' },
  { value: 'announce_only', label: 'Announce only' },
  { value: 'mic_off', label: 'Mic off' },
  { value: 'silent', label: 'Silent' },
];
// D31: the web turns the mic off, never back on.
const MIC_ON_AT_BOB = 'Turn the mic back on at Bob.';
/** What the box's mode control shows: Mic off over Silent over the wire mode. */
function boxMode(mode: ListeningMode, os: OsSettings): BoxMode {
  if (os.mic_off === true) return 'mic_off';
  if (os.silent === true) return 'silent';
  return mode;
}
/** The PATCH for a chosen box mode; a wire mode also leaves Silent. */
function boxModePatch(choice: BoxMode, os: OsSettings): DeviceSettingsPatch {
  if (choice === 'mic_off') return { mic_off: true };
  if (choice === 'silent') return { silent: true };
  return os.silent === true ? { mode: choice, silent: false } : { mode: choice };
}
// #389: the ring lengths offered, in seconds; the server accepts any whole 10..120.
const RING_SECONDS_CHOICES = [10, 20, 30, 45, 60, 90, 120];
const RING_SOUND_OPTIONS: Array<{ value: RingSound; label: string }> = [
  { value: 'classic', label: 'Classic' },
  { value: 'chime', label: 'Chime' },
  { value: 'pulse', label: 'Pulse' },
];
const WAKE_WORD_OPTIONS: Array<{ value: WakeWord; label: string }> = [
  { value: 'bob', label: 'Hey Bob' },
];
// Row 19 (decision O6): Full and Private; Auto stays hidden until recognition, but a stored Auto still shows.
const PRIVACY_OPTIONS: Array<{ value: NotificationPrivacy; label: string }> = [
  { value: 'full', label: 'Show the message' },
  { value: 'private', label: "Just say there's a message" },
  { value: 'auto', label: 'Decided by Bob' },
];
// Row 16: how Bob talks on a Bob OS box; the server pushes the change to the live box.
const PERSONALITY_OPTIONS: Array<{ value: Personality; label: string }> = [
  { value: 'cheerful', label: 'Cheerful' },
  { value: 'calm', label: 'Calm' },
  { value: 'playful', label: 'Playful' },
  { value: 'gentle', label: 'Gentle' },
];
// Row 2.2: the slideshow's offered timings, in seconds (the server takes 30..3600 and 5..120).
const START_AFTER_CHOICES = [60, 300, 900];
const SLIDE_CHOICES = [10, 30, 60];
const KIND_LABELS: Record<AmbientKind, string> = {
  photos: 'Photos', tasks: 'Tasks', routines: 'Routines', timers: 'Timers', calendar: 'Calendar',
};
const PHOTOS_OPTIONS: Array<{ value: AmbientPhotos; label: string }> = [
  { value: 'selfies', label: "Bob's selfies" },
  { value: 'selfies_and_chat', label: 'Selfies and chat photos' },
];
/** "10 seconds", "1 minute", "5 minutes"; an odd stored value still reads plainly. */
function durationLabel(seconds: number): string {
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  const minutes = seconds / 60;
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}
/** The offered timings, plus the stored one when it is not among them. */
function durationOptions(choices: number[], current: number): Array<{ value: string; label: string }> {
  const seconds = choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);
  return seconds.map((value) => ({ value: String(value), label: durationLabel(value) }));
}
function privacyOptions(current: NotificationPrivacy): Array<{ value: NotificationPrivacy; label: string }> {
  return PRIVACY_OPTIONS.filter((option) => option.value !== 'auto' || option.value === current);
}
/** Hey Bob, plus the stored word when it is the older one, so it still shows. */
function wakeWordOptions(current: WakeWord): Array<{ value: WakeWord; label: string }> {
  return WAKE_WORD_OPTIONS.filter((option) => option.value === 'bob' || option.value === current);
}
const RING_LENGTH_HINT = 'How long a timer or alarm rings, 10 to 120 seconds.';
const SETTINGS_ERROR = 'The setting could not be saved.';
// How long the volume waits for the next key before it saves (c1).
const VOLUME_SETTLE_MS = 400;
const FIRMWARE_NOTE = 'Needs a firmware update';
type SettingKey = keyof DeviceSettingsPatch;
const SETTING_NAMES: Record<SettingKey, string> = {
  volume: 'the volume', muted: 'Mute', mode: 'how it listens', dnd: 'Do not disturb',
  ring_seconds: 'the ring length', ring_sound: 'the ring sound', wake_word: 'the wake word',
  notification_privacy: 'notifications', personality: "Bob's personality", mic_off: 'the mic', silent: 'Silent',
  ambient: 'the slideshow', ambient_photos: 'the slideshow photos', voice_commands: 'the voice phrases',
};
/** A saved change: the device settings, whether the device still has to confirm, and a Bob OS box's OS settings. */
type OnSettingsSaved = (settings: DeviceSettings, pending: boolean, osSettings?: OsSettings) => void;

function ringLengthLabel(seconds: number): string {
  if (seconds === 60) return '1 minute';
  if (seconds === 120) return '2 minutes';
  return `${seconds} seconds`;
}

/** The offered lengths, plus the stored one when it is not among them. */
function ringLengthOptions(current: number): Array<{ value: string; label: string }> {
  const seconds = RING_SECONDS_CHOICES.includes(current)
    ? RING_SECONDS_CHOICES
    : [...RING_SECONDS_CHOICES, current].sort((a, b) => a - b);
  return seconds.map((value) => ({ value: String(value), label: ringLengthLabel(value) }));
}

function label<T extends string>(options: Array<{ value: T; label: string }>, value: T): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

/** Says whether the device has confirmed the stored settings (#327): visible
 *  text beside a StatusDot, and a polite announcement when it changes. */
function SettingsStatus({ device }: { device: Device }): ReactElement {
  const announce = useAnnounce();
  const announced = useRef<boolean | null>(null);
  useEffect(() => {
    const previous = announced.current;
    announced.current = device.pending;
    if (device.pending && previous !== true) announce(`${device.name} settings applying`);
    else if (!device.pending && previous === true) announce(`${device.name} settings applied`);
  }, [announce, device.name, device.pending]);
  const text = device.pending ? 'Applying…' : 'Applied';
  return (
    <HStack gap={1} vAlign="center">
      <StatusDot variant={device.pending ? 'warning' : 'success'} label={text} />
      <Text type="supporting" size="sm">{text}</Text>
    </HStack>
  );
}

/** A group's always-visible row: its name and a one-line summary. */
function GroupRow({ name, summary }: { name: string; summary: string }): ReactElement {
  return (
    <VStack gap={0}>
      <Text weight="semibold">{name}</Text>
      <Text type="supporting">{summary}</Text>
    </VStack>
  );
}

type GroupProps = { value: string; name: string; summary: string; isDisabled?: boolean; children?: ReactNode };

function Group({ value, name, summary, isDisabled = false, children }: GroupProps): ReactElement {
  return (
    <Collapsible value={value} isDisabled={isDisabled} trigger={<GroupRow name={name} summary={summary} />}>
      {children}
    </Collapsible>
  );
}

/**
 * c1: the Volume slider's value and commit. The Astryx Slider ends a "drag" on
 * every key, so a commit waits for the keys to settle and saves the final value
 * once; until the save lands the slider shows where the user put it, and a
 * failed save falls back to the stored value.
 */
function useSettledVolume(stored: number, commit: (volume: number) => Promise<void>) {
  const [drag, setDrag] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onChangeEnd = (value: number): void => {
    setDrag(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      if (value !== stored) await commit(value);
      // A volume moved on while this saved stays where the user put it.
      setDrag((current) => (current === value ? null : current));
    }, VOLUME_SETTLE_MS);
  };
  return { value: drag ?? stored, onChange: setDrag, onChangeEnd };
}

/** Which controls wait, and why: firmware that never reported its settings
 *  (#327) or the ring settings (#389) cannot take them, and every control but
 *  the Volume slider waits while a change saves. The slider stays usable while
 *  its own save is in flight (c1): a key pressed on a disabled slider was dropped. */
function lockState(device: Device, saving: SettingKey | null) {
  const firmwareReason = device.settings_supported ? undefined : FIRMWARE_NOTE;
  const unsupported = firmwareReason !== undefined;
  const locked = saving !== null || unsupported;
  return {
    locked,
    volumeLocked: unsupported || (saving !== null && saving !== 'volume'),
    ringLocked: locked || !device.ring_settings_supported,
    firmwareReason,
    ringNote: device.ring_settings_supported ? undefined : FIRMWARE_NOTE,
  };
}

export type DeviceSettingsSave = {
  /** The setting being saved, or null; every control waits while one saves. */
  saving: SettingKey | null;
  /** True after the last save failed (the control shows the stored value). */
  failed: boolean;
  save: (patch: DeviceSettingsPatch) => Promise<void>;
};

/**
 * The one save path for a device's settings: the header's Mute and Do not
 * disturb toggles and every Settings control share it, so they lock together
 * and fail the same way (an error toast naming the setting; the control keeps
 * the server-acknowledged value).
 */
export function useDeviceSettingsSave(
  device: Pick<Device, 'id'>, onSaved: OnSettingsSaved,
): DeviceSettingsSave {
  const [saving, setSaving] = useState<SettingKey | null>(null);
  const [failed, setFailed] = useState(false);
  const toast = useToast();
  const save = useCallback(async (patch: DeviceSettingsPatch): Promise<void> => {
    const key = Object.keys(patch)[0] as SettingKey;
    setSaving(key);
    setFailed(false);
    const result = await updateDeviceSettings(device.id, patch);
    if (result.ok) onSaved(result.settings, result.pending, ...(result.os_settings ? [result.os_settings] : []));
    else {
      setFailed(true);
      toast({ body: `Couldn't change ${SETTING_NAMES[key]}.`, type: 'error', isAutoHide: true, uniqueID: `device-setting-${device.id}` });
    }
    setSaving(null);
  }, [device.id, onSaved, toast]);
  return { saving, failed, save };
}

type DeviceSettingsGroupsProps = {
  device: Device;
  onSaved: OnSettingsSaved;
  /** The page's shared save (with the header toggles); omitted, its own. */
  settingsSave?: DeviceSettingsSave;
};

/**
 * Every control shows the server-acknowledged value: a change saves at once,
 * all controls wait while it saves, and a failed save leaves the previous value
 * with an error toast and a Banner. Only the volume drag is local. A saved
 * change reads "Applying…" until the device reports it back.
 */
export function DeviceSettingsGroups({ device, onSaved, settingsSave }: DeviceSettingsGroupsProps): ReactElement {
  const { settings } = device;
  const own = useDeviceSettingsSave(device, onSaved);
  const { saving, failed, save } = settingsSave ?? own;
  const volume = useSettledVolume(settings.volume, (value) => save({ volume: value }));
  const { locked, volumeLocked, ringLocked, firmwareReason, ringNote } = lockState(device, saving);
  const soundSummary = `${settings.muted ? 'Muted' : `Volume ${settings.volume}`} · ${label(RING_SOUND_OPTIONS, settings.ring_sound)} ring, ${ringLengthLabel(settings.ring_seconds)}`;


  return (
    <VStack gap={2}>
      {firmwareReason !== undefined && (
        <Banner status="info" title={`Update ${device.name} to change settings from here.`} />
      )}
      {device.settings_supported && device.pending && <SettingsStatus device={device} />}
      {device.settings_supported && !isDeviceOnline(device) && (
        <Text type="supporting" size="sm">{`Changes apply when ${device.name} is back online.`}</Text>
      )}
      <CollapsibleGroup type="single" hasDividers>
        <Group value="sound" name="Sound" summary={soundSummary}>
          <FormLayout>
            <Slider
              label="Volume"
              description={settings.muted ? 'Muted' : undefined}
              min={0}
              max={10}
              step={1}
              valueDisplay="text"
              value={volume.value}
              isDisabled={volumeLocked}
              disabledMessage={firmwareReason}
              onChange={volume.onChange}
              onChangeEnd={volume.onChangeEnd}
            />
            <Selector
              label="Ring sound"
              description={ringNote ?? 'The sound a timer or alarm rings with.'}
              options={RING_SOUND_OPTIONS}
              value={settings.ring_sound}
              isDisabled={ringLocked}
              disabledMessage={ringNote}
              isLoading={saving === 'ring_sound'}
              onChange={(value) => void save({ ring_sound: value as RingSound })}
            />
            <Selector
              label="Timer ring length"
              description={ringNote ?? RING_LENGTH_HINT}
              options={ringLengthOptions(settings.ring_seconds)}
              value={String(settings.ring_seconds)}
              isDisabled={ringLocked}
              disabledMessage={ringNote}
              isLoading={saving === 'ring_seconds'}
              onChange={(value) => void save({ ring_seconds: Number(value) })}
            />
          </FormLayout>
        </Group>
        <ListeningGroup device={device} locked={locked} saving={saving} save={save} />
        {device.os_settings !== undefined && (
          <Group value="personality" name="Personality" summary={label(PERSONALITY_OPTIONS, device.os_settings.personality)}>
            <FormLayout>
              <Selector
                label="How Bob talks"
                description="Pick the mood Bob brings to every chat."
                options={PERSONALITY_OPTIONS}
                value={device.os_settings.personality}
                isDisabled={locked}
                isLoading={saving === 'personality'}
                onChange={(value) => void save({ personality: value as Personality })}
              />
            </FormLayout>
          </Group>
        )}
        {device.os_settings?.ambient !== undefined && (
          <SlideshowGroup
            name={device.name}
            ambient={device.os_settings.ambient}
            photos={device.os_settings.ambient_photos ?? 'selfies'}
            locked={locked}
            saving={saving}
            save={save}
          />
        )}
        {device.os_settings !== undefined && (
          <Group
            value="notifications"
            name="Notifications"
            summary={label(PRIVACY_OPTIONS, device.os_settings.notification_privacy)}
          >
            <FormLayout>
              <Selector
                label="Notifications on Bob"
                description={`What ${device.name} shows when a message comes in.`}
                options={privacyOptions(device.os_settings.notification_privacy)}
                value={device.os_settings.notification_privacy}
                isDisabled={locked}
                isLoading={saving === 'notification_privacy'}
                onChange={(value) => void save({ notification_privacy: value as NotificationPrivacy })}
              />
            </FormLayout>
          </Group>
        )}
      </CollapsibleGroup>
      {saving !== null && <Text type="supporting" size="sm" role="status">Saving…</Text>}
      {failed && <Banner status="error" title={SETTINGS_ERROR} />}
    </VStack>
  );
}

type SlideshowGroupProps = {
  name: string; ambient: AmbientSettings; photos: AmbientPhotos; locked: boolean;
} & Pick<DeviceSettingsSave, 'saving' | 'save'>;

/** Row 2.2: Bob's idle slideshow. The server takes `ambient` whole (strict), so every change sends all of it. */
function SlideshowGroup({ name, ambient, photos, locked, saving, save }: SlideshowGroupProps): ReactElement {
  const saveAmbient = (change: Partial<AmbientSettings>): void => void save({ ambient: { ...ambient, ...change } });
  const busy = saving === 'ambient';
  const summary = ambient.enabled ? `On · starts after ${durationLabel(ambient.start_after_s)}` : 'Off';
  return (
    <Group value="slideshow" name="Slideshow" summary={summary}>
      <FormLayout>
        <Switch
          label="Slideshow"
          description={`${name} shows a few things while it rests.`}
          value={ambient.enabled}
          isDisabled={locked}
          isLoading={busy}
          onChange={(enabled) => saveAmbient({ enabled })}
        />
        <Selector
          label="Starts after"
          options={durationOptions(START_AFTER_CHOICES, ambient.start_after_s)}
          value={String(ambient.start_after_s)}
          isDisabled={locked}
          isLoading={busy}
          onChange={(value) => saveAmbient({ start_after_s: Number(value) })}
        />
        <Selector
          label="Each slide"
          options={durationOptions(SLIDE_CHOICES, ambient.slide_s)}
          value={String(ambient.slide_s)}
          isDisabled={locked}
          isLoading={busy}
          onChange={(value) => saveAmbient({ slide_s: Number(value) })}
        />
        <CheckboxList
          label="Shows"
          value={ambient.kinds}
          isDisabled={locked}
          onChange={(values) => saveAmbient({ kinds: AMBIENT_KINDS.filter((kind) => values.includes(kind)) })}
        >
          {AMBIENT_KINDS.map((kind) => <CheckboxListItem key={kind} value={kind} label={KIND_LABELS[kind]} />)}
        </CheckboxList>
        <Selector
          label="Photos"
          options={PHOTOS_OPTIONS}
          value={photos}
          isDisabled={locked}
          isLoading={saving === 'ambient_photos'}
          onChange={(value) => void save({ ambient_photos: value as AmbientPhotos })}
        />
        <SlideshowFolder isDisabled={locked} />
      </FormLayout>
    </Group>
  );
}

type ListeningGroupProps ={ device: Device; locked: boolean } & Pick<DeviceSettingsSave, 'saving' | 'save'>;

/** How the device listens; a Bob OS box (row 6.4) offers its own modes, Mic off and Silent among them. */
function ListeningGroup({ device, locked, saving, save }: ListeningGroupProps): ReactElement {
  const { settings } = device;
  const os = device.os_settings;
  const mode = os === undefined ? settings.mode : boxMode(settings.mode, os);
  const modeOptions = os === undefined ? MODE_OPTIONS : BOX_MODE_OPTIONS;
  const micOff = mode === 'mic_off';
  const listeningSummary = mode === 'wake' && device.wake_word_supported
    ? `${label(modeOptions, mode)} · "${label(WAKE_WORD_OPTIONS, settings.wake_word)}"`
    : label(modeOptions, mode);
  return (
    <Group value="listening" name="Listening" summary={listeningSummary}>
      <FormLayout>
        <Selector
          label="Listening mode"
          description={micOff ? MIC_ON_AT_BOB : `How ${device.name} starts listening.`}
          options={modeOptions}
          value={mode}
          isDisabled={locked || micOff}
          disabledMessage={micOff ? MIC_ON_AT_BOB : undefined}
          isLoading={saving === 'mode' || saving === 'mic_off' || saving === 'silent'}
          onChange={(value) => void save(os === undefined ? { mode: value as ListeningMode } : boxModePatch(value as BoxMode, os))}
        />
        {mode === 'wake' && device.wake_word_supported && (
          <Selector
            label="Wake word"
            description={`What you say to wake ${device.name}.`}
            options={wakeWordOptions(settings.wake_word)}
            value={settings.wake_word}
            isDisabled={locked}
            isLoading={saving === 'wake_word'}
            onChange={(value) => void save({ wake_word: value as WakeWord })}
          />
        )}
      </FormLayout>
    </Group>
  );
}
