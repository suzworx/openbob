-- Bob game streams (I-42.8-a, plan section 42.8). Starting a preset opens a
-- child conversation: it records the parent it came from and the preset that
-- runs in it, and the game session records its preset too. Purely additive:
-- three nullable columns, two checks, one FK and one index; RLS is unchanged.
--
-- Same owner: the FK is composite on (user_id, parent_conversation_id) against
-- the existing unique (user_id, id) (20261031020000_marketing_campaigns.sql), so
-- a child can only name a parent its own account owns. Deleting the parent
-- clears only the child's pointer (the column-list form, as
-- 20261031030000_marketing_config_history.sql does): the child's history stays.
-- Erasure needs nothing new: the FK names conversations, not auth.users, and
-- erasure already purges every conversation of the account.

-- Fail fast instead of queueing behind a long transaction.
set lock_timeout = '5s';

alter table bob.conversations
  add column if not exists parent_conversation_id text null,
  add column if not exists preset_id text null;

alter table bob.conversations
  add constraint conversations_preset_id_check
    check (preset_id is null or preset_id ~ '^[a-z][a-z0-9_]{0,39}$') not valid,
  add constraint conversations_parent_not_self_check
    check (parent_conversation_id is null or parent_conversation_id <> id) not valid,
  add constraint conversations_parent_same_owner_fkey
    foreign key (user_id, parent_conversation_id)
    references bob.conversations (user_id, id)
    on delete set null (parent_conversation_id) not valid;

-- Every existing row has null columns, so validation is a quick scan under a
-- lock that does not block reads or writes.
alter table bob.conversations validate constraint conversations_preset_id_check;
alter table bob.conversations validate constraint conversations_parent_not_self_check;
alter table bob.conversations validate constraint conversations_parent_same_owner_fkey;

-- Children by parent (the next units' lookup), which is also the referencing
-- side of the FK, so a parent delete finds its children without a scan.
create index if not exists conversations_parent_idx
  on bob.conversations (user_id, parent_conversation_id)
  where parent_conversation_id is not null;

alter table bob.game_sessions
  add column if not exists preset_id text null;

alter table bob.game_sessions
  add constraint game_sessions_preset_id_check
    check (preset_id is null or preset_id ~ '^[a-z][a-z0-9_]{0,39}$') not valid;
alter table bob.game_sessions validate constraint game_sessions_preset_id_check;

-- The CLI applies every pending file on one session: put the default back so
-- later migrations never inherit this file's 5 s limit.
reset lock_timeout;
