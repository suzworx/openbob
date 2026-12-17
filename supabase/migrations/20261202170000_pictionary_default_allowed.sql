-- Pictionary on demand (I-42.9-e, lead decision on owner item 2). Purely
-- additive: the games_allowed_games column default gains 'pictionary', in step
-- with DEFAULT_GAME_SETTINGS.allowedGames in games-store.ts. A default only
-- applies to rows inserted later; saved parental lists are never changed.

-- Fail fast instead of queueing behind a long transaction.
set lock_timeout = '5s';

alter table bob.user_state
  alter column games_allowed_games
    set default array['animal_riddles', 'simon_says', 'family_quiz', 'twenty_questions', 'silly_stories',
                      'slideshow', 'stories', 'pictionary'];

-- The CLI applies every pending file on one session: put the default back so
-- later migrations never inherit this file's 5 s limit.
reset lock_timeout;
