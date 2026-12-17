-- Bob OS: the photo flag's one backfill, for the messages written before 20261128120000_bob_os.sql added it.
--
-- A message is flagged when its selected version holds an image part: a file part whose media type is an image, by
-- the stored parts and never by size. It is the same exact check as apps/api/src/conversations/schemas.ts holdsPhoto,
-- which flags every message written or given a new version since. A driver that bound the JSON text stored parts as a
-- jsonb string; it is decoded as conversations/store.ts DECODED_PARTS does.
--
-- Its own file, so its own transaction, after the schema file released its exclusive lock on messages. The WHERE is
-- that exact check, so the update locks only the rows it flags, never the table, and reading the versions takes no row
-- lock. Re-runnable: a flagged row is skipped. Nothing to reverse: the flag is derived from the parts, and the schema
-- file's reversal drops it.
update bob.messages m
   set photo = true
 where not m.photo
   and exists (
     select 1
       from bob.message_versions v
      cross join lateral (
        select case jsonb_typeof(v.parts) when 'string' then (v.parts #>> '{}')::jsonb else v.parts end as parts
      ) d
      cross join lateral jsonb_array_elements(case when jsonb_typeof(d.parts) = 'array' then d.parts else '[]'::jsonb end)
        as e(part)
      where v.message_id = m.id
        and v.is_selected
        and e.part->>'type' = 'file'
        and lower(e.part->>'mediaType') like 'image/%'
   );
