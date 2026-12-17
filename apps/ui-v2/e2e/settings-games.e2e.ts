/**
 * Settings #games (unit I-42.9-f): the games list comes from GET /api/game-settings,
 * a checkbox saves through PATCH and survives a reload. Leaves light and dark shots
 * at docs/plans/evidence/42.9/games-settings-<width>-<scheme>.png.
 */
import { join } from 'node:path';
import { expect, ok, test } from './fixtures.ts';
import { REPO_ROOT } from './stack.ts';

const OUT = join(REPO_ROOT, 'docs', 'plans', 'evidence', '42.9');

test('Games settings: toggling Pictionary saves it, light and dark @evidence', async ({ page, api, cleanup }, info) => {
  const width = info.project.name === 'mobile-390' ? 390 : 1280;
  const before = await api.get('/api/game-settings');
  await ok('read game settings', before);
  const { settings } = (await before.json()) as { settings: { allowedGames: string[] } };
  cleanup(async () => ok('restore game settings', await api.patch('/api/game-settings', { data: { allowedGames: settings.allowedGames } })));
  // Start with Pictionary off so the click turns it on.
  await ok('clear pictionary', await api.patch('/api/game-settings', {
    data: { allowedGames: settings.allowedGames.filter((id) => id !== 'pictionary') },
  }));

  await page.goto('/settings#games');
  const section = page.locator('#games');
  const pictionary = section.getByRole('checkbox', { name: 'Pictionary' });
  await expect(pictionary).not.toBeChecked();
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/game-settings') && r.request().method() === 'PATCH');
  await pictionary.click();
  const body = JSON.parse((await saved).request().postData() ?? '{}') as { allowedGames?: string[] };
  expect(body.allowedGames).toContain('pictionary');
  await page.reload();
  await expect(page.locator('#games').getByRole('checkbox', { name: 'Pictionary' })).toBeChecked();

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.locator('#games').scrollIntoViewIfNeeded();
    await page.locator('#games').screenshot({ path: join(OUT, `games-settings-${width}-${scheme}.png`), animations: 'disabled' });
  }
});
