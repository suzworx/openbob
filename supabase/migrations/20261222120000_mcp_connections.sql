-- User-connected MCP tool servers (Streamable HTTP): per-account connections,
-- discovered tools and per-tool consent. Off by default: nothing here is
-- offered to a turn until the owner enables MCP and approves a tool.
--
-- Privacy: the static credential is stored encrypted (AES-256-GCM, application
-- key from the server environment) and is never returned to a browser, model,
-- device or log. No tool arguments or results are stored here; the one
-- discovered snapshot keeps the tool's name, description and input schema so
-- approval can be tied to their hash. RLS is enabled and forced on both tables:
-- an account sees only its own connections and their tools.

create table bob.mcp_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  url text not null check (url ~ '^https://' and char_length(url) <= 2048),
  auth_header_name text null check (auth_header_name is null or auth_header_name ~ '^[A-Za-z0-9-]{1,40}$'),
  credential_ciphertext text null,
  revoked_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mcp_connections_credential_pair check ((auth_header_name is null) = (credential_ciphertext is null))
);

create unique index mcp_connections_active_name
  on bob.mcp_connections (user_id, lower(name))
  where revoked_at is null;

create table bob.mcp_tools (
  connection_id uuid not null references bob.mcp_connections(id) on delete cascade,
  tool_name text not null check (char_length(tool_name) between 1 and 128),
  tool_id text not null check (char_length(tool_id) between 1 and 64),
  description text not null check (char_length(description) <= 2000),
  input_schema jsonb not null,
  requires_confirmation boolean not null,
  content_hash text not null check (content_hash ~ '^[a-f0-9]{64}$'),
  approval_hash text null check (approval_hash is null or approval_hash ~ '^[a-f0-9]{64}$'),
  approved_at timestamptz null,
  discovered_at timestamptz not null default now(),
  primary key (connection_id, tool_name),
  unique (connection_id, tool_id),
  constraint mcp_tools_approval_pair check ((approval_hash is null) = (approved_at is null))
);

create unique index mcp_tools_tool_id on bob.mcp_tools (tool_id);

alter table bob.mcp_connections enable row level security;
alter table bob.mcp_connections force row level security;
alter table bob.mcp_tools enable row level security;
alter table bob.mcp_tools force row level security;

create policy mcp_connections_owner on bob.mcp_connections
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy mcp_tools_owner on bob.mcp_tools
  for all to authenticated
  using (exists (select 1 from bob.mcp_connections c where c.id = connection_id and c.user_id = auth.uid()))
  with check (exists (select 1 from bob.mcp_connections c where c.id = connection_id and c.user_id = auth.uid()));

grant select, insert, update, delete on bob.mcp_connections, bob.mcp_tools to authenticated;
revoke all on bob.mcp_connections, bob.mcp_tools from public, anon;
