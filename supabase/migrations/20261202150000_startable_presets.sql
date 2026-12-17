-- Bob startable presets (I-42.9-c, plan section 42.9, owner item 9: "a new
-- game is a new preset, not new app code"). Purely additive:
--
-- 1. bob.game_sessions.game becomes nullable: a reducer-less preset's session
--    (slideshow, stories) has game null and preset_id set. Exactly one of the
--    two names what runs, except a reducer game started from its preset in a
--    stream, which has both (the 42.8 rows): so the rule is "at least one",
--    and a null game needs a preset. The game enum check stays for reducer games.
-- 2. bob.user_state.games_allowed_games holds preset ids. Today's 5 game ids
--    are their own preset ids (1:1), so every existing row stays valid; the
--    default adds 'slideshow' and 'stories'. The closed enum check becomes a
--    shape check (one dimension, no NULL, empty or comma-holding element, at
--    most 64): the app validates ids against the preset registry, so a new
--    preset needs no migration. Saved parental choices are left as they are.
--
-- Every existing row has game set, so the new check validates with a quick
-- scan under a lock that does not block reads or writes.

-- Fail fast instead of queueing behind a long transaction.
set lock_timeout = '5s';

alter table bob.game_sessions alter column game drop not null;

alter table bob.game_sessions
  add constraint game_sessions_game_or_preset_check
    check (game is not null or preset_id is not null) not valid;
alter table bob.game_sessions validate constraint game_sessions_game_or_preset_check;

alter table bob.user_state
  alter column games_allowed_games
    set default array['animal_riddles', 'simon_says', 'family_quiz', 'twenty_questions', 'silly_stories',
                      'slideshow', 'stories'];

alter table bob.user_state
  add constraint user_state_games_allowed_games_shape_check
    check (cardinality(games_allowed_games) <= 64
      and (cardinality(games_allowed_games) = 0
        or (array_ndims(games_allowed_games) = 1
          -- A comma inside one element would split it into two fields that pass the pattern: count the fields.
          and cardinality(games_allowed_games)
            = cardinality(string_to_array(array_to_string(games_allowed_games, ',', '*'), ','))
          -- NULL elements print as '*' and empty ones as an empty field, so neither matches.
          and array_to_string(games_allowed_games, ',', '*') ~ '^[a-z][a-z0-9_]{0,39}(,[a-z][a-z0-9_]{0,39})*$'))) not valid;
alter table bob.user_state validate constraint user_state_games_allowed_games_shape_check;

alter table bob.user_state drop constraint if exists user_state_games_allowed_games_check;

-- The CLI applies every pending file on one session: put the default back so
-- later migrations never inherit this file's 5 s limit.
reset lock_timeout;
