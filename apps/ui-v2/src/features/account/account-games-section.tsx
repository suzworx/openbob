import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useAppShellMobile } from '@astryxdesign/core/AppShell';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { ListItem } from '@astryxdesign/core/List';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TimeInput, type ISOTimeString } from '@astryxdesign/core/TimeInput';
import { VStack } from '@astryxdesign/core/VStack';
import { BRAND } from '@/lib/brand';
import { fetchWithAuth } from '@/lib/auth/use-session';

// The wire shapes of GET/PATCH /api/game-settings (apps/api/src/voice/game-settings-http.ts).
type Band = 'little' | 'kid' | 'grown';
type QuietHours = { start: string; end: string } | null;
export type GameSettings = {
  enabled: boolean;
  kidsMode: boolean;
  maxBand: Band;
  allowedGames: string[];
  dailyLimitMinutes: number;
  quietHours: QuietHours;
};
type GameChoice = { id: string; title: string; bands: Band[] };

const BAND_OPTIONS: ReadonlyArray<{ value: Band; label: string }> = [
  { value: 'little', label: 'Little kids' },
  { value: 'kid', label: 'Kids' },
  { value: 'grown', label: 'Grown-ups' },
];
const DEFAULT_QUIET_HOURS = { start: '20:00', end: '07:00' };
const JSON_HEADERS = { 'content-type': 'application/json' };
/** A time is saved this long after its last step, so arrowing through minutes sends one PATCH. */
export const QUIET_HOURS_SAVE_DELAY_MS = 500;

async function loadGameSettings(): Promise<{ settings: GameSettings; games: GameChoice[] }> {
  const response = await fetchWithAuth('/api/game-settings');
  if (!response.ok) throw new Error('game_settings_load_failed');
  const body = (await response.json()) as { settings?: GameSettings; games?: GameChoice[] } | null;
  if (!body?.settings || !Array.isArray(body.games)) throw new Error('game_settings_load_failed');
  return { settings: body.settings, games: body.games };
}

async function saveGameSettings(patch: Partial<GameSettings>): Promise<GameSettings> {
  const response = await fetchWithAuth('/api/game-settings', {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(patch),
  });
  if (!response.ok) throw new Error('game_settings_save_failed');
  return ((await response.json()) as { settings: GameSettings }).settings;
}

/** HH:MM from a TimeInput value (which may carry seconds). */
function clock(value: string | undefined, fallback: string): string {
  return value ? value.slice(0, 5) : fallback;
}

type LoadState = 'loading' | 'ready' | 'failed';

/**
 * Settings #games: the parental game settings. Each change saves at once and
 * the section shows what the server saved. The Settings page owns the heading.
 */
export function GamesSettingsSection(): ReactElement {
  const { isMobile } = useAppShellMobile();
  const [state, setState] = useState<LoadState>('loading');
  const [settings, setSettings] = useState<GameSettings | null>(null);
  const [games, setGames] = useState<GameChoice[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  // Saves run one at a time; only the newest one's reply is shown, and a failed
  // newest save falls back to what the server last confirmed.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);
  const confirmed = useRef<GameSettings | null>(null);
  const quietTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setState('loading');
    try {
      const loaded = await loadGameSettings();
      confirmed.current = loaded.settings;
      setSettings(loaded.settings);
      setGames(loaded.games);
      setState('ready');
    } catch {
      setState('failed');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback((key: string, patch: Partial<GameSettings>): void => {
    const turn = ++latest.current;
    setSaveFailed(false);
    setSettings((current) => (current === null ? current : { ...current, ...patch }));
    setSaving(key);
    chain.current = chain.current.then(async () => {
      try {
        const saved = await saveGameSettings(patch);
        confirmed.current = saved;
        if (turn === latest.current) setSettings(saved);
      } catch {
        if (turn === latest.current) setSettings(confirmed.current);
        setSaveFailed(true);
      } finally {
        if (turn === latest.current) setSaving(null);
      }
    });
  }, []);

  // A quiet-hours time shows at once and saves after the last arrow step.
  const saveQuietHoursSoon = useCallback(
    (quietHours: QuietHours): void => {
      setSettings((current) => (current === null ? current : { ...current, quietHours }));
      if (quietTimer.current !== null) clearTimeout(quietTimer.current);
      quietTimer.current = setTimeout(() => {
        quietTimer.current = null;
        save('quietHours', { quietHours });
      }, QUIET_HOURS_SAVE_DELAY_MS);
    },
    [save],
  );

  useEffect(
    () => (): void => {
      if (quietTimer.current !== null) clearTimeout(quietTimer.current);
    },
    [],
  );

  if (state === 'loading') {
    return (
      <VStack gap={3} role="status" aria-label="Loading game settings">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} height={40} index={index} />
        ))}
      </VStack>
    );
  }

  if (state === 'failed' || settings === null) {
    return (
      <Banner
        status="error"
        title="Couldn't load game settings."
        container="card"
        endContent={<Button label="Retry" size="sm" variant="secondary" onClick={() => void load()} />}
      />
    );
  }

  const toggleGame = (id: string, checked: boolean): void => {
    const allowedGames = checked
      ? [...settings.allowedGames.filter((game) => game !== id), id]
      : settings.allowedGames.filter((game) => game !== id);
    save(`game:${id}`, { allowedGames });
  };
  const off = !settings.enabled;
  const offMessage = 'Turn games on to change this.';
  const quiet = settings.quietHours;

  const enabledSwitch = (
    <Switch
      label="Games"
      description={`Let ${BRAND.assistantName} play games.`}
      isLabelHidden={isMobile}
      value={settings.enabled}
      isLoading={saving === 'enabled'}
      labelPosition="start"
      labelSpacing="spread"
      onChange={(checked) => save('enabled', { enabled: checked })}
    />
  );
  const gameBoxes = games.map((game) => (
    <CheckboxInput
      key={game.id}
      label={game.title}
      value={settings.allowedGames.includes(game.id)}
      isLoading={saving === `game:${game.id}`}
      isDisabled={off}
      disabledMessage={offMessage}
      onChange={(checked) => toggleGame(game.id, checked)}
    />
  ));
  const bandSelector = (
    <Selector
      label="Oldest age band"
      isLabelHidden={isMobile}
      options={BAND_OPTIONS.map((option) => ({ ...option }))}
      value={settings.maxBand}
      isDisabled={off}
      disabledMessage={offMessage}
      onChange={(value) => save('maxBand', { maxBand: value as Band })}
    />
  );
  const dailyLimit = (
    <NumberInput
      label="Daily limit"
      isLabelHidden={isMobile}
      value={settings.dailyLimitMinutes}
      min={1}
      max={600}
      isIntegerOnly
      units="min"
      width={isMobile ? 96 : undefined}
      isDisabled={off}
      disabledMessage={offMessage}
      onChange={(value) => save('dailyLimitMinutes', { dailyLimitMinutes: value })}
    />
  );
  const quietSwitch = (
    <Switch
      label="Quiet hours"
      description="No games during these hours."
      isLabelHidden={isMobile}
      value={quiet !== null}
      isLoading={saving === 'quietHours'}
      isDisabled={off}
      disabledMessage={offMessage}
      labelPosition="start"
      labelSpacing="spread"
      onChange={(checked) => save('quietHours', { quietHours: checked ? DEFAULT_QUIET_HOURS : null })}
    />
  );
  const quietTimes: ReactNode =
    quiet === null ? null : (
      <>
        <TimeInput
          label="Quiet from"
          value={quiet.start as ISOTimeString}
          isDisabled={off}
          disabledMessage={offMessage}
          onChange={(value) => saveQuietHoursSoon({ ...quiet, start: clock(value, quiet.start) })}
        />
        <TimeInput
          label="Quiet until"
          value={quiet.end as ISOTimeString}
          isDisabled={off}
          disabledMessage={offMessage}
          onChange={(value) => saveQuietHoursSoon({ ...quiet, end: clock(value, quiet.end) })}
        />
      </>
    );

  // On a phone each setting is one row of the section's grouped card, its control at the end.
  if (isMobile) {
    return (
      <>
        {saveFailed && <Banner status="error" title="Couldn't save that setting. Try again." />}
        <ListItem label="Games" description={`Let ${BRAND.assistantName} play games.`} endContent={enabledSwitch} />
        <ListItem label="Allowed games" description={<VStack gap={2}>{gameBoxes}</VStack>} />
        <ListItem label="Oldest age band" description="Games for older players stay hidden." endContent={bandSelector} />
        <ListItem label="Daily limit" description="Minutes of games a day." endContent={dailyLimit} />
        <ListItem
          label="Quiet hours"
          description={quiet === null ? 'No games during these hours.' : <VStack gap={2}>{quietTimes}</VStack>}
          endContent={quietSwitch}
        />
      </>
    );
  }

  return (
    <VStack gap={3}>
      {saveFailed && <Banner status="error" title="Couldn't save that setting. Try again." container="card" />}
      <Text type="supporting">Choose which games {BRAND.assistantName} can play, and when.</Text>
      {enabledSwitch}
      <Text type="label">Allowed games</Text>
      {gameBoxes}
      {bandSelector}
      {dailyLimit}
      {quietSwitch}
      {quietTimes}
    </VStack>
  );
}
