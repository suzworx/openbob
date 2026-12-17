// The Bob box's Games app (Bob OS row 39.4) shows one tile per game, committed by its JVM test (GamesAppTest) to
// apps/android/app/src/test/resources/os/games.json. A tile's tap asks to play the game by its title, so the box's list
// must be exactly the server's registry: a game added, renamed or removed on either side fails here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { registeredGames } from '@bob/ai';

const BOX_GAMES_FILE = fileURLToPath(new URL('../../../android/app/src/test/resources/os/games.json', import.meta.url));

describe("the Bob box's Games tiles", () => {
  it('are the registered games, by id and title', () => {
    const box = JSON.parse(readFileSync(BOX_GAMES_FILE, 'utf8')) as Array<{ id: string; title: string }>;
    const server = registeredGames().map((game) => ({ id: game.definition.id, title: game.title }));
    expect(box).toEqual(server);
  });
});
