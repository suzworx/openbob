-- Bob turn latency and throughput: per-turn time to first token, inter-chunk
-- gaps (p50, p95) and output tokens per second in bob.turn_metrics, and the
-- streaming section of the AI operator aggregate. Gateways batch tokens into
-- chunks, so the gap columns name chunks. Milliseconds and a bounded rate only;
-- no text, ids or account. Additive and idempotent.

-- 1. Columns. Null means not measured (batch turns, or rows from before this
--    migration), never zero.
alter table bob.turn_metrics
  add column if not exists inter_chunk_p50_ms integer null check (inter_chunk_p50_ms between 0 and 600000),
  add column if not exists inter_chunk_p95_ms integer null check (inter_chunk_p95_ms between 0 and 600000),
  add column if not exists output_tokens_per_second numeric(10,2) null check (output_tokens_per_second between 0 and 100000);

-- 2. Write definer, now carrying the three streaming columns.
create or replace function bob_private.record_turn_metric(p jsonb)
returns void
language sql security definer set search_path = ''
as $$
  insert into bob.turn_metrics (
    surface, outcome, failed_stage, failure_kind, upstream_status, intent,
    model, provider, fw_version,
    input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, reasoning_tokens,
    steps, tool_calls, called_tools, streamed, interrupted, tts_cache_hit,
    stt_ms, prep_ms, model_ms, first_token_ms, inter_chunk_p50_ms, inter_chunk_p95_ms,
    output_tokens_per_second, tts_ms, first_audio_ms, total_ms,
    user_bucket, arrival_ms
  )
  select
    r.surface, r.outcome, r.failed_stage, r.failure_kind, r.upstream_status, r.intent,
    r.model, r.provider, r.fw_version,
    r.input_tokens, r.output_tokens, r.cached_input_tokens, r.cache_write_tokens, r.reasoning_tokens,
    r.steps, r.tool_calls, coalesce(r.called_tools, '{}'),
    coalesce(r.streamed, false), coalesce(r.interrupted, false), coalesce(r.tts_cache_hit, false),
    r.stt_ms, r.prep_ms, r.model_ms, r.first_token_ms, r.inter_chunk_p50_ms, r.inter_chunk_p95_ms,
    r.output_tokens_per_second, r.tts_ms, r.first_audio_ms, r.total_ms,
    r.user_bucket, r.arrival_ms
  from jsonb_populate_record(null::bob.turn_metrics, p) as r;
$$;

-- 3. AI and cost aggregate with the streaming section added. Each percentile
--    is across recorded turns; the inter-chunk entries distribute each turn's
--    own p50 / p95 gap. Counts say how many turns carried each measure.
create or replace function bob_private.operator_metrics_ai(
  p_from timestamptz, p_to timestamptz, p_bucket text
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_totals jsonb;
  v_models jsonb;
  v_tools jsonb;
  v_intents jsonb;
  v_series jsonb;
  v_streaming jsonb;
begin
  perform bob_private.operator_metrics_window(p_from, p_to, p_bucket);

  select jsonb_build_object(
           'turns', count(*),
           'tokens', jsonb_build_object(
             'input', coalesce(sum(input_tokens), 0),
             'output', coalesce(sum(output_tokens), 0),
             'cached_input', coalesce(sum(cached_input_tokens), 0),
             'cache_write', coalesce(sum(cache_write_tokens), 0),
             'reasoning', coalesce(sum(reasoning_tokens), 0)),
           'cache_hit_ratio', case when coalesce(sum(input_tokens), 0) = 0 then null
                                   else round(coalesce(sum(cached_input_tokens), 0)::numeric / sum(input_tokens), 4) end,
           'avg_steps', round(avg(steps)::numeric, 1),
           'avg_output_tokens', round(avg(output_tokens)::numeric, 1),
           'interrupted_rate', case when count(*) filter (where outcome = 'completed') = 0 then null
                                    else round(count(*) filter (where interrupted and outcome = 'completed')::numeric
                                               / count(*) filter (where outcome = 'completed'), 4) end)
    into v_totals
    from bob.turn_metrics
   where occurred_at >= p_from and occurred_at < p_to;

  select jsonb_build_object(
           'turns_first_token', count(*) filter (where first_token_ms is not null),
           'turns_inter_chunk', count(*) filter (where inter_chunk_p50_ms is not null),
           'turns_output_rate', count(*) filter (where output_tokens_per_second is not null),
           'first_token_ms', jsonb_build_object(
             'p50', round((percentile_cont(0.5) within group (order by first_token_ms)
                           filter (where first_token_ms is not null))::numeric)::integer,
             'p95', round((percentile_cont(0.95) within group (order by first_token_ms)
                           filter (where first_token_ms is not null))::numeric)::integer),
           'inter_chunk_p50_ms', jsonb_build_object(
             'p50', round((percentile_cont(0.5) within group (order by inter_chunk_p50_ms)
                           filter (where inter_chunk_p50_ms is not null))::numeric)::integer,
             'p95', round((percentile_cont(0.95) within group (order by inter_chunk_p50_ms)
                           filter (where inter_chunk_p50_ms is not null))::numeric)::integer),
           'inter_chunk_p95_ms', jsonb_build_object(
             'p50', round((percentile_cont(0.5) within group (order by inter_chunk_p95_ms)
                           filter (where inter_chunk_p95_ms is not null))::numeric)::integer,
             'p95', round((percentile_cont(0.95) within group (order by inter_chunk_p95_ms)
                           filter (where inter_chunk_p95_ms is not null))::numeric)::integer),
           'output_tokens_per_second', jsonb_build_object(
             'p50', round((percentile_cont(0.5) within group (order by output_tokens_per_second)
                           filter (where output_tokens_per_second is not null))::numeric, 2),
             'p95', round((percentile_cont(0.95) within group (order by output_tokens_per_second)
                           filter (where output_tokens_per_second is not null))::numeric, 2)))
    into v_streaming
    from bob.turn_metrics
   where occurred_at >= p_from and occurred_at < p_to;

  with m as (
    select coalesce(model, 'unknown') as model, count(*) as turns,
           coalesce(sum(input_tokens), 0)::bigint as i,
           coalesce(sum(output_tokens), 0)::bigint as o,
           coalesce(sum(cached_input_tokens), 0)::bigint as c
      from bob.turn_metrics
     where occurred_at >= p_from and occurred_at < p_to
     group by 1
  ),
  ranked as (
    select m.*, row_number() over (order by m.turns desc, m.model) as rn from m
  )
  select coalesce(jsonb_agg(jsonb_build_object('model', x.model, 'turns', x.turns, 'input', x.i,
                                               'output', x.o, 'cached_input', x.c)
                            order by x.ord, x.turns desc, x.model), '[]'::jsonb)
    into v_models
    from (
      select r.model, r.turns, r.i, r.o, r.c, 0 as ord from ranked r where r.rn <= 7
      union all
      select 'other', sum(r.turns)::bigint, sum(r.i)::bigint, sum(r.o)::bigint, sum(r.c)::bigint, 1
        from ranked r where r.rn > 7 having count(*) > 0
    ) x;

  select coalesce(jsonb_agg(jsonb_build_object('tool', t.tool, 'count', t.n) order by t.n desc, t.tool), '[]'::jsonb)
    into v_tools
    from (select u.tool, count(*) as n
            from bob.turn_metrics m
           cross join lateral unnest(m.called_tools) as u(tool)
           where m.occurred_at >= p_from and m.occurred_at < p_to
           group by u.tool
           order by count(*) desc, u.tool
           limit 25) t;

  select coalesce(jsonb_agg(jsonb_build_object(
           'intent', i.intent, 'turns', i.turns,
           'success_rate', case when i.completed + i.failed = 0 then null
                                else round(i.completed::numeric / (i.completed + i.failed), 4) end,
           'p95_total_ms', i.p95) order by i.turns desc, i.intent), '[]'::jsonb)
    into v_intents
    from (select coalesce(intent, 'unknown') as intent, count(*) as turns,
                 count(*) filter (where outcome = 'completed') as completed,
                 count(*) filter (where outcome = 'failed') as failed,
                 round((percentile_cont(0.95) within group (order by total_ms))::numeric)::integer as p95
            from bob.turn_metrics
           where occurred_at >= p_from and occurred_at < p_to
           group by 1) i;

  with x as (
    select date_trunc(p_bucket, occurred_at at time zone 'UTC') as t,
           coalesce(sum(input_tokens), 0) as i, coalesce(sum(output_tokens), 0) as o,
           coalesce(sum(cached_input_tokens), 0) as c
      from bob.turn_metrics
     where occurred_at >= p_from and occurred_at < p_to
     group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           't', to_char(b.t, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'input', coalesce(x.i, 0), 'output', coalesce(x.o, 0), 'cached_input', coalesce(x.c, 0)) order by b.t), '[]'::jsonb)
    into v_series
    from bob_private.operator_metrics_buckets(p_from, p_to, p_bucket) as b
    left join x on x.t = b.t;

  return jsonb_build_object('window', bob_private.operator_metrics_window_doc(p_from, p_to, p_bucket))
      || v_totals
      || jsonb_build_object('by_model', v_models, 'tools', v_tools, 'intents', v_intents,
                            'tokens_by_bucket', v_series, 'streaming', v_streaming);
end;
$$;

revoke all on function bob_private.record_turn_metric(jsonb) from public, anon, authenticated;
grant execute on function bob_private.record_turn_metric(jsonb) to bob_server;
revoke all on function bob_private.operator_metrics_ai(timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function bob_private.operator_metrics_ai(timestamptz, timestamptz, text) to bob_server;
