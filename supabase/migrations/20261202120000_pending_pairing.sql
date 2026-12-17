-- D-pair-1: a reconnecting, still-unpaired device resumes its pending pairing
-- instead of being handed a new code. pending_pairing answers whether a pairing
-- is still pending, unexpired and owned by the same claim, and when it expires.
-- Purely additive: one new server-only function, nothing existing is altered.

set lock_timeout = '5s';

create or replace function bob_private.pending_pairing(p_pairing_id uuid, p_claim_hash bytea)
returns timestamptz
language sql stable security definer set search_path = ''
as $$
  select pr.expires_at
    from bob.pairing_requests pr
   where pr.id = p_pairing_id
     and pr.status = 'pending'
     and pr.claim_hash = p_claim_hash
     and pr.expires_at > now();
$$;

revoke all on function bob_private.pending_pairing(uuid, bytea) from public, anon, authenticated;
grant execute on function bob_private.pending_pairing(uuid, bytea) to bob_server;

reset lock_timeout;
