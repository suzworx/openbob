import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Section } from '@astryxdesign/core/Section';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StackItem } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { VStack } from '@astryxdesign/core/VStack';
import { fetchWithAuth } from '@/lib/auth/use-session';
import type { Space } from '@/features/spaces/use-spaces';
import { SPACE_GUTTER } from './space-header';

type SafetyMode = 'off' | 'family' | 'custom';

type SafetyView = {
  space_id: string;
  mode: SafetyMode;
  custom_terms: string[];
  can_edit: boolean;
};

const LOAD_ERROR = "Couldn't load this space's safety rails.";
const SAVE_ERROR = "That safety setting couldn't be saved. Try again.";
const SAVED = 'Safety rails saved.';
const TERMS_LABEL = 'Custom terms';
const TERMS_HELP = 'Up to 20 words or short phrases, one per line. Only used in Custom mode.';

function termsToText(terms: readonly string[]): string {
  return terms.join('\n');
}

function textToTerms(text: string): string[] {
  return [...new Set(text.split(/[\n,]/u).map((term) => term.trim()).filter((term) => term.length > 0))].slice(0, 20);
}

async function loadRails(spaceId: string): Promise<SafetyView> {
  const response = await fetchWithAuth(`/api/spaces/${spaceId}/safety-rails`);
  if (!response.ok) throw new Error('safety_rails_load_failed');
  const body = (await response.json()) as SafetyView | null;
  if (!body || !Array.isArray(body.custom_terms) || typeof body.can_edit !== 'boolean') {
    throw new Error('safety_rails_load_failed');
  }
  return body;
}

async function saveRails(spaceId: string, mode: SafetyMode, termsText: string): Promise<SafetyView> {
  const response = await fetchWithAuth(`/api/spaces/${spaceId}/safety-rails`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode, custom_terms: mode === 'custom' ? textToTerms(termsText) : [] }),
  });
  if (!response.ok) throw new Error('safety_rails_save_failed');
  return (await response.json()) as SafetyView;
}

/**
 * Safety tab of a space: off, the family preset, or custom terms. Owners and
 * admins edit; members read. Every control is an Astryx component, so both
 * themes and both widths inherit the app's system styling.
 */
export function SafetyPanel({ space }: { space: Space }): ReactElement {
  const [view, setView] = useState<SafetyView | null>(null);
  const [mode, setMode] = useState<SafetyMode>('off');
  const [termsText, setTermsText] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const loaded = await loadRails(space.id);
      setView(loaded);
      setMode(loaded.mode);
      setTermsText(termsToText(loaded.custom_terms));
    } catch {
      setError(LOAD_ERROR);
    } finally {
      setLoading(false);
    }
  }, [space.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const canEdit = view?.can_edit === true;
  const save = async (): Promise<void> => {
    if (!canEdit || saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const next = await saveRails(space.id, mode, termsText);
      setView(next);
      setMode(next.mode);
      setTermsText(termsToText(next.custom_terms));
      setSaved(true);
    } catch {
      setError(SAVE_ERROR);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section variant="transparent" padding={SPACE_GUTTER} height="100%" role="region" aria-label="Safety rails">
      <VStack height="100%">
        <StackItem size="fill" isScrollable>
          <VStack gap={4} maxWidth={640}>
            <VStack gap={1}>
              <Heading level={2}>Safety rails</Heading>
              <Text type="supporting">
                Choose how Bob checks messages, replies and tool calls in this space. Off keeps today&apos;s behavior.
              </Text>
            </VStack>

            {loading && (
              <VStack gap={3} role="status" aria-label="Loading safety rails">
                {[0, 1, 2].map((index) => (
                  <Skeleton key={index} index={index} height={40} />
                ))}
              </VStack>
            )}

            {!loading && error !== null && <Banner status="error" title={error} container="card" />}

            {!loading && view !== null && (
              <VStack gap={4}>
                {!canEdit && (
                  <Banner status="info" title="Only owners and admins can change safety rails." container="card" />
                )}

                <VStack gap={2}>
                  <Text weight="medium">Mode</Text>
                  <SegmentedControl
                    label="Safety rail mode"
                    value={mode}
                    onChange={(value) => {
                      setMode(value as SafetyMode);
                      setSaved(false);
                    }}
                    isDisabled={!canEdit || saving}
                    disabledMessage="Only owners and admins can change safety rails."
                    layout="fill"
                  >
                    <SegmentedControlItem value="off" label="Off" />
                    <SegmentedControlItem value="family" label="Family" />
                    <SegmentedControlItem value="custom" label="Custom" />
                  </SegmentedControl>
                  <Text type="supporting">
                    {mode === 'off'
                      ? 'No extra checks run for this space.'
                      : mode === 'family'
                        ? 'Blocks unsafe asks, prompt injection, secrets and sensitive or rude replies.'
                        : 'Runs the family checks and also blocks the custom terms below.'}
                  </Text>
                </VStack>

                {mode === 'custom' && (
                  <StackItem size="fill">
                    <TextArea
                      label={TERMS_LABEL}
                      description={TERMS_HELP}
                      value={termsText}
                      onChange={(value) => {
                        setTermsText(value);
                        setSaved(false);
                      }}
                      rows={5}
                      isDisabled={!canEdit || saving}
                    />
                  </StackItem>
                )}

                <HStack gap={2} vAlign="center" wrap="wrap">
                  <Button
                    label={saving ? 'Saving…' : 'Save safety rails'}
                    variant="primary"
                    type="button"
                    onClick={() => void save()}
                    isDisabled={!canEdit || saving}
                  />
                  {saved && error === null && <Text type="supporting" role="status">{SAVED}</Text>}
                </HStack>
              </VStack>
            )}
          </VStack>
        </StackItem>
      </VStack>
    </Section>
  );
}
