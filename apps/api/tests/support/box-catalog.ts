/**
 * The Bob box's real voice catalog: apps/android Catalog.wire() with every app on the box, as its JVM test
 * (CatalogWireFixtureTest) commits it. Tests use it instead of a made-up catalog, so a drift on either side fails.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const BOX_CATALOG_FILE = fileURLToPath(new URL('../../../android/app/src/test/resources/os/ui_catalog.json', import.meta.url));
/** The same catalog with the box's per-value risk on (Catalog.kt WIRE_VALUE_RISK). */
export const BOX_CATALOG_VALUE_RISK_FILE = fileURLToPath(new URL('../../../android/app/src/test/resources/os/ui_catalog_value_risk.json', import.meta.url));

type BoxRisk = 'none' | 'confirm' | 'touch_only';
/** One target as the box sends it: `risk` only on a target that asks first, `value` as the box's own short text,
 *  `value_risk` overriding `risk` for the values it lists. */
export type BoxTarget = { id: string; label: string; phrases: string[]; risk?: 'confirm'; value?: string; value_risk?: Record<string, BoxRisk> };

export function boxCatalog(file = BOX_CATALOG_FILE): BoxTarget[] {
  return JSON.parse(readFileSync(file, 'utf8')) as BoxTarget[];
}

/** The ui_catalog message carrying `targets`, as the box frames it. */
export function uiCatalogText(targets: unknown, id = 'uicat_0123456789abcdef0123'): string {
  return JSON.stringify({ v: 1, type: 'ui_catalog', id, payload: { targets } });
}
