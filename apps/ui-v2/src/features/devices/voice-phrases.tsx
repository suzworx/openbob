import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { List, ListItem } from '@astryxdesign/core/List';
import { Section } from '@astryxdesign/core/Section';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Token } from '@astryxdesign/core/Token';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import {
  getVoiceCatalog, updateDeviceSettings, type Device, type DeviceSettings, type OsSettings, type VoiceCatalog, type VoiceCommands, type VoiceTarget,
} from './devices-api';

// D-25.2-e: the box's voice phrases on its device page. Each target lists the phrases the box knows plus the owner's
// own (aliases); a switch turns a target off for voice (disabled). Both save whole as os_settings.voice_commands
// through the settings PATCH. A phrase another target already answers to shows a warning and is not saved.
// Saves run one at a time (the switches, tokens and Enter wait while one is in flight), so a later save always carries
// the earlier one, and a failure reverts to the last saved state. The field stays editable during a save, so nothing
// typed straight after Enter is lost, and a failed add puts its phrase back in the field.

const EMPTY: VoiceCommands = { aliases: {}, disabled: [] };
/** The server's limits (apps/api/src/devices/settings.ts VOICE_ALIAS_PHRASE_MAX, VOICE_ALIAS_PHRASES_MAX). */
const PHRASE_MAX = 40;
const OWN_MAX = 5;
const norm = (phrase: string): string => phrase.trim().toLowerCase().replace(/\s+/g, ' ');

/** The target (other than `self`) that already answers to `phrase`, from the box's phrases or the owner's. */
function phraseClash(phrase: string, self: string, targets: VoiceTarget[], aliases: Record<string, string[]>): VoiceTarget | undefined {
  const wanted = norm(phrase);
  if (wanted === '') return undefined;
  return targets.find((t) => t.id !== self && [...t.phrases, ...(aliases[t.id] ?? [])].some((p) => norm(p) === wanted));
}

type Props = {
  device: Pick<Device, 'id' | 'name' | 'os_settings'>;
  onSaved: (settings: DeviceSettings, pending: boolean, os_settings?: OsSettings) => void;
};

export function VoicePhrases({ device, onSaved }: Props): ReactElement | null {
  const [catalog, setCatalog] = useState<VoiceCatalog | 'loading' | 'failed'>('loading');
  const [commands, setCommands] = useState<VoiceCommands>(device.os_settings?.voice_commands ?? EMPTY);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const saved = useRef<VoiceCommands>(commands);
  const inFlight = useRef(false);
  const toast = useToast();

  useEffect(() => {
    let live = true;
    getVoiceCatalog(device.id).then((next) => { if (live) setCatalog(next); }, () => { if (live) setCatalog('failed'); });
    return () => { live = false; };
  }, [device.id]);

  if (device.os_settings === undefined) return null;

  const save = async (next: VoiceCommands): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSaving(true);
    setCommands(next);
    const result = await updateDeviceSettings(device.id, { voice_commands: next });
    inFlight.current = false;
    setSaving(false);
    if (result.ok) {
      saved.current = result.os_settings?.voice_commands ?? next;
      setCommands(saved.current); // show what the server stored
      onSaved(result.settings, result.pending, result.os_settings);
      return true;
    }
    setCommands(saved.current);
    toast({ body: "Couldn't save that. Try again in a moment.", type: 'error', isAutoHide: true, uniqueID: `voice-phrases-${device.id}` });
    return false;
  };

  const addPhrase = async (target: VoiceTarget): Promise<void> => {
    if (inFlight.current) return;
    const phrase = (drafts[target.id] ?? '').trim();
    if (phrase === '' || phraseClash(phrase, target.id, targets, commands.aliases) !== undefined) return;
    const own = commands.aliases[target.id] ?? [];
    if (own.length >= OWN_MAX || own.some((p) => norm(p) === norm(phrase)) || target.phrases.some((p) => norm(p) === norm(phrase))) return;
    setDrafts((d) => ({ ...d, [target.id]: '' }));
    const ok = await save({ ...commands, aliases: { ...commands.aliases, [target.id]: [...own, phrase] } });
    // Put the phrase back unless something new was typed meanwhile.
    if (!ok) setDrafts((d) => { const current = d[target.id] ?? ''; return { ...d, [target.id]: current === '' ? phrase : current }; });
  };

  const removePhrase = (target: VoiceTarget, phrase: string): void => {
    const own = (commands.aliases[target.id] ?? []).filter((p) => p !== phrase);
    const rest = Object.fromEntries(Object.entries(commands.aliases).filter(([id]) => id !== target.id));
    // The server keeps no empty alias list, so the last one removes the target's entry.
    void save({ ...commands, aliases: own.length === 0 ? rest : { ...rest, [target.id]: own } });
  };

  const setOn = (target: VoiceTarget, on: boolean): void => {
    const disabled = commands.disabled.filter((id) => id !== target.id);
    void save({ ...commands, disabled: on ? disabled : [...disabled, target.id] });
  };

  const targets = typeof catalog === 'object' ? catalog.targets : [];

  return (
    <Section dividers={['bottom']} paddingInline={6}>
      <VStack gap={3}>
        <Heading level={2}>Voice phrases</Heading>
        {catalog === 'loading' ? <Skeleton height={48} index={0} /> : null}
        {catalog === 'failed' ? <Text color="secondary">Couldn't load the phrases. Try again soon.</Text> : null}
        {typeof catalog === 'object' && !catalog.connected ? (
          <EmptyState isCompact headingLevel={3} title={`${device.name} is offline`} description="Its voice phrases show up here when it's back." />
        ) : null}
        {typeof catalog === 'object' && catalog.connected && catalog.guest ? (
          <Banner status="info" title={`A guest is using ${device.name}, so only guest phrases show.`} />
        ) : null}
        {typeof catalog === 'object' && catalog.connected ? (
          <List hasDividers>
            {targets.map((target) => {
              const draft = drafts[target.id] ?? '';
              const clash = phraseClash(draft, target.id, targets, commands.aliases);
              const own = commands.aliases[target.id] ?? [];
              const full = own.length >= OWN_MAX;
              const on = !commands.disabled.includes(target.id);
              return (
                <ListItem
                  key={target.id}
                  label={target.label}
                  description={
                    <VStack gap={2}>
                      <Text color="secondary">{target.phrases.length === 0 ? 'No phrases yet' : target.phrases.map((p) => `"${p}"`).join(', ')}</Text>
                      {own.length > 0 ? (
                        <HStack gap={2} wrap="wrap">
                          {own.map((p) => (
                            <Token key={p} size="sm" label={p} isDisabled={saving} onRemove={() => removePhrase(target, p)} />
                          ))}
                        </HStack>
                      ) : null}
                      <TextInput
                        label={`Another way to say it, for ${target.label}`}
                        isLabelHidden
                        size="sm"
                        value={draft}
                        placeholder="Another way to say it"
                        isDisabled={!on}
                        // TextInput has no maxLength prop; clamp to what the API accepts.
                        onChange={(value) => setDrafts((d) => ({ ...d, [target.id]: value.slice(0, PHRASE_MAX) }))}
                        onEnter={() => void addPhrase(target)}
                        status={clash !== undefined
                          ? { type: 'warning', message: `That one already goes to ${clash.label}.` }
                          : full ? { type: 'warning', message: `You've added ${OWN_MAX} already. Remove one to add another.` } : undefined}
                      />
                    </VStack>
                  }
                  endContent={
                    <Switch label={`Voice for ${target.label}`} isLabelHidden value={on} isDisabled={saving} onChange={(checked) => setOn(target, checked)} />
                  }
                />
              );
            })}
          </List>
        ) : null}
      </VStack>
    </Section>
  );
}
