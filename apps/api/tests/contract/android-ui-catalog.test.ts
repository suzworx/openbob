// The Bob box's voice catalog, exactly as the box sends it: apps/android Catalog.wire(), committed by its JVM test
// (CatalogWireFixtureTest) to apps/android/app/src/test/resources/os/ui_catalog.json. The box is the authority: the
// server accepts that shape (risk only where a target asks first, value as the box's own short text), so a catalog
// change on either side fails here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { guestUiState } from '../../src/turn/guest.ts';
import { parseClientControl, UI_CATALOG_LIMIT_BYTES } from '../../src/voice/protocol.ts';
import { BOX_CATALOG_VALUE_RISK_FILE, boxCatalog, uiCatalogText } from '../support/box-catalog.ts';

const BOX_GUEST_TARGETS_FILE = fileURLToPath(new URL('../../../android/app/src/test/resources/os/guest_targets.json', import.meta.url));

describe("the Bob box's real ui_catalog", () => {
  const targets = boxCatalog();

  it('parses as one ui_catalog message within its 6 KB limit', () => {
    const text = uiCatalogText(targets);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(UI_CATALOG_LIMIT_BYTES);
    const parsed = parseClientControl(Buffer.from(text));
    expect(parsed).toMatchObject({ ok: true });
    expect(parsed.ok && parsed.value.type === 'ui_catalog' && parsed.value.payload.targets).toEqual(targets);
  });

  it('keeps risk only on the targets that ask first, and each value as the text the model reads', () => {
    const byId = new Map(targets.map((target) => [target.id, target]));
    expect(targets.filter((target) => target.risk !== undefined).map((target) => [target.id, target.risk])).toEqual([['privacy', 'confirm'], ['guest', 'confirm']]);
    expect(byId.get('qs:volume')?.value).toBe('0..10');
    expect(byId.get('dnd')?.value).toBe('1..720 minutes|on|off|morning');
    expect(byId.get('pin')?.value).toBe('<app>');
    expect(byId.get('home')).toEqual({ id: 'home', label: 'Home', phrases: ['go home', 'home screen', 'home'] });
  });

  // The box's guest set (Catalog.guestTargets, committed by CatalogWireFixtureTest) and the targets a guest's turn may
  // name (turn/guest.ts) are one list: a target added to either side alone fails here.
  it("offers a guest's turn exactly the box's guest set", () => {
    const boxGuestSet = (JSON.parse(readFileSync(BOX_GUEST_TARGETS_FILE, 'utf8')) as string[]).slice().sort();
    const offered = (guestUiState({ uiCatalog: targets }).uiCatalog ?? []).map((target) => target.id).sort();
    expect(offered).toEqual(boxGuestSet);
    expect(boxGuestSet).toEqual(['app:media:gallery', 'app:music', 'app:time:timers', 'back', 'cancel', 'close', 'home', 'qs', 'qs:close', 'qs:volume', 'recents']);
  });
});

// The same catalog with the box's per-value risk on (Catalog.kt WIRE_VALUE_RISK), committed by its JVM test to
// ui_catalog_value_risk.json: turning privacy on is safe, turning privacy or guest mode off is a tap only.
describe("the Bob box's ui_catalog with value_risk", () => {
  const targets = boxCatalog(BOX_CATALOG_VALUE_RISK_FILE);

  it('parses within its 6 KB limit and keeps the privacy and guest maps', () => {
    const text = uiCatalogText(targets);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(UI_CATALOG_LIMIT_BYTES);
    const parsed = parseClientControl(Buffer.from(text));
    expect(parsed).toMatchObject({ ok: true });
    const got = parsed.ok && parsed.value.type === 'ui_catalog' ? parsed.value.payload.targets : [];
    expect(got).toEqual(targets);
    const byId = new Map(got.map((target) => [target.id, target]));
    expect(byId.get('privacy')?.value_risk).toEqual({ on: 'none', off: 'touch_only' });
    expect(byId.get('guest')?.value_risk).toEqual({ on: 'confirm', '<name>': 'confirm', off: 'touch_only' });
    expect(got.filter((target) => target.value_risk !== undefined).map((target) => target.id)).toEqual(['privacy', 'guest']);
  });
});
