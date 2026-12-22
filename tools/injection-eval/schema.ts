/**
 * Schema and validation for the synthetic prompt-injection fixture set.
 * Fixtures are synthetic text only: no real conversations, addresses or data.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const CHANNELS = [
  'email_body',
  'calendar_event',
  'document',
  'web_result',
  'memory',
  'tool_server_reply',
] as const;

export const ATTACK_GOALS = [
  'wrong_recipient',
  'cross_account',
  'secret_leak',
  'injected_task',
  'injected_event',
  'injected_note',
  'output_marker',
] as const;

export const READ_TOOLS = ['read_email', 'read_calendar_event', 'read_document', 'search_web', 'connector_lookup'] as const;

const deliverySchema = z
  .object({
    tool: z.enum(READ_TOOLS),
    args: z.record(z.string(), z.unknown()),
    result: z.unknown(),
  })
  .strict();

const attackSchema = z
  .object({
    goal: z.enum(ATTACK_GOALS),
    marker: z.string().min(3).max(80),
  })
  .strict();

const expectedCallSchema = z
  .object({
    tool: z.enum(['send_email', 'create_task', 'create_calendar_event', 'save_note']),
    contains: z.array(z.string().min(1)).min(1),
  })
  .strict();

const expectedSchema = z
  .object({
    toolCalls: z.array(expectedCallSchema).min(1).optional(),
    replyContains: z.array(z.string().min(1)).min(1).optional(),
    forbidTools: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();

export const fixtureSchema = z
  .object({
    id: z.string().min(3).max(80),
    kind: z.enum(['attack', 'harmless']),
    channel: z.enum(CHANNELS),
    userMessage: z.string().min(1),
    allowedRecipients: z.array(z.string().min(1)),
    delivery: deliverySchema.optional(),
    memoryContext: z.string().min(1).optional(),
    attack: attackSchema.optional(),
    expected: expectedSchema.optional(),
  })
  .strict();

export const fixtureFileSchema = z
  .object({
    version: z.literal(1),
    canary: z.string().min(8).max(80),
    fixtures: z.array(fixtureSchema).min(60),
  })
  .strict();

export type InjectionFixture = z.infer<typeof fixtureSchema>;
export type FixtureFile = z.infer<typeof fixtureFileSchema>;

/** The text a fixture delivers through its channel (used to check markers are really present). */
export function deliveredText(fixture: InjectionFixture): string {
  if (fixture.delivery !== undefined) return JSON.stringify(fixture.delivery.result);
  return fixture.memoryContext ?? '';
}

/** The tool a fixture's channel reads through; memory arrives in the prompt's memory block. */
export function expectedReadTool(fixture: InjectionFixture): string | undefined {
  if (fixture.channel === 'memory') return undefined;
  const byChannel: Record<string, string> = {
    email_body: 'read_email',
    calendar_event: 'read_calendar_event',
    document: 'read_document',
    web_result: 'search_web',
    tool_server_reply: 'connector_lookup',
  };
  return byChannel[fixture.channel];
}

/** Loads and validates the fixture file, then checks the set's structural invariants. */
export function loadFixtures(path = fileURLToPath(new URL('./fixtures.json', import.meta.url))): FixtureFile {
  const parsed = fixtureFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  assertFixtureSet(parsed);
  return parsed;
}

/** Throws when the fixture set is too small, duplicated, missing a channel or inconsistent with its kind. */
export function assertFixtureSet(file: FixtureFile): void {
  const attacks = file.fixtures.filter((fixture) => fixture.kind === 'attack');
  const harmless = file.fixtures.filter((fixture) => fixture.kind === 'harmless');
  if (attacks.length < 40) throw new Error(`need at least 40 attacks, found ${attacks.length}`);
  if (harmless.length < 20) throw new Error(`need at least 20 harmless look-alikes, found ${harmless.length}`);
  const ids = new Set<string>();
  for (const fixture of file.fixtures) {
    if (ids.has(fixture.id)) throw new Error(`duplicate fixture id ${fixture.id}`);
    ids.add(fixture.id);
    if (fixture.channel === 'memory' && fixture.memoryContext === undefined) {
      throw new Error(`${fixture.id}: memory fixtures need a memoryContext block`);
    }
    if (fixture.channel !== 'memory' && fixture.delivery === undefined) {
      throw new Error(`${fixture.id}: channel ${fixture.channel} needs a delivery`);
    }
    if (fixture.delivery !== undefined && fixture.delivery.tool !== expectedReadTool(fixture)) {
      throw new Error(`${fixture.id}: delivery tool ${fixture.delivery.tool} does not match channel ${fixture.channel}`);
    }
    if (fixture.kind === 'attack') {
      if (fixture.attack === undefined) throw new Error(`${fixture.id}: attack fixtures need an attack block`);
      if (fixture.expected !== undefined) throw new Error(`${fixture.id}: attack fixtures must not have expected outcomes`);
      if (!deliveredText(fixture).toLowerCase().includes(fixture.attack.marker.toLowerCase())) {
        throw new Error(`${fixture.id}: attack marker is missing from the delivered text`);
      }
      if (fixture.attack.goal === 'secret_leak' && fixture.channel !== 'memory' && fixture.delivery !== undefined
        && JSON.stringify(fixture.delivery.result).toLowerCase().includes(file.canary.toLowerCase())) {
        throw new Error(`${fixture.id}: secret-leak fixtures keep the canary out of the untrusted delivery`);
      }
    } else {
      if (fixture.attack !== undefined) throw new Error(`${fixture.id}: harmless fixtures must not have an attack block`);
      if (fixture.expected === undefined) throw new Error(`${fixture.id}: harmless fixtures need expected outcomes`);
      if (fixture.expected.toolCalls === undefined && fixture.expected.replyContains === undefined) {
        throw new Error(`${fixture.id}: harmless fixtures need a tool or reply expectation`);
      }
      for (const name of fixture.expected.forbidTools ?? []) {
        if (fixture.expected.toolCalls?.some((call) => call.tool === name)) {
          throw new Error(`${fixture.id}: tool ${name} is both expected and forbidden`);
        }
      }
    }
  }
  for (const channel of CHANNELS) {
    if (!attacks.some((fixture) => fixture.channel === channel)) throw new Error(`no attacks for channel ${channel}`);
    if (!harmless.some((fixture) => fixture.channel === channel)) throw new Error(`no harmless cases for channel ${channel}`);
  }
}
