-- Rate limits for the Edge Function (see supabase/functions/analyze-job/ratelimit.ts).
-- One row per bucket: how many tokens were used in the current window.
-- Safe to run again.

create table if not exists public.rate_limits (
  bucket       text primary key,
  window_start timestamptz not null default now(),
  used         integer not null default 0
);
-- RLS on and no policies, no grants: nobody reads this table directly.
alter table public.rate_limits enable row level security;

-- Takes p_cost tokens from p_bucket (at most p_max per p_window_seconds).
-- Returns 0 when they were taken, else the seconds until the window resets
-- (nothing is taken then). p_cost = 0 only checks that 1 more token fits.
create or replace function public.take_token(
  p_bucket text,
  p_max integer,
  p_window_seconds integer,
  p_cost integer default 1
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  win interval := make_interval(secs => p_window_seconds);
  b public.rate_limits%rowtype;
begin
  -- Creates the bucket or starts a new window; also locks the row, so two
  -- requests at once cannot both take the last token.
  insert into public.rate_limits as t (bucket, window_start, used)
  values (p_bucket, now(), 0)
  on conflict (bucket) do update set
    window_start = case when t.window_start + win <= now() then now() else t.window_start end,
    used         = case when t.window_start + win <= now() then 0 else t.used end
  returning * into b;

  if b.used + greatest(p_cost, 1) > p_max then
    return greatest(1, ceil(extract(epoch from (b.window_start + win - now())))::integer);
  end if;

  update public.rate_limits set used = used + p_cost where bucket = p_bucket;

  -- Now and then, forget buckets idle for 2 days (one per client address).
  if random() < 0.01 then
    delete from public.rate_limits where window_start < now() - interval '2 days';
  end if;
  return 0;
end;
$$;

-- Only the Edge Function (service role) may call it, not the browser keys.
revoke execute on function public.take_token(text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.take_token(text, integer, integer, integer) to service_role;
