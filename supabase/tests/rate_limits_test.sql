-- Checks take_token on a real Postgres (CI job "database").
-- Run after the migrations; any failed assert stops psql with an error.

do $$
declare
  wait integer;
begin
  -- 3 tokens per minute: 3 taken, the 4th refused with a wait.
  for i in 1..3 loop
    assert public.take_token('t:a', 3, 60) = 0, 'token ' || i || ' should be taken';
  end loop;
  wait := public.take_token('t:a', 3, 60);
  assert wait between 1 and 60, 'a full bucket should say how long to wait, got ' || wait;
  assert (select used from public.rate_limits where bucket = 't:a') = 3,
    'a refused call takes nothing';

  -- Cost 0 only looks: full bucket → wait; fresh bucket → 0 and nothing taken.
  assert public.take_token('t:a', 3, 60, 0) > 0, 'peek on a full bucket';
  assert public.take_token('t:b', 1, 60, 0) = 0, 'peek on a fresh bucket';
  assert (select used from public.rate_limits where bucket = 't:b') = 0, 'peek takes nothing';

  -- A cost larger than what is left is refused as a whole.
  assert public.take_token('t:c', 3, 60, 2) = 0, 'cost 2 of 3';
  assert public.take_token('t:c', 3, 60, 2) > 0, 'cost 2 with 1 left';
  assert public.take_token('t:c', 3, 60, 1) = 0, 'cost 1 with 1 left';

  -- Once the window is over, the bucket starts again.
  update public.rate_limits set window_start = now() - interval '61 seconds' where bucket = 't:a';
  assert public.take_token('t:a', 3, 60) = 0, 'new window';
  assert (select used from public.rate_limits where bucket = 't:a') = 1, 'count restarted';
end $$;

-- The browser roles may not call it; the Edge Function's role may.
do $$
begin
  assert not has_function_privilege('anon', 'public.take_token(text, integer, integer, integer)', 'execute'),
    'anon must not call take_token';
  assert not has_function_privilege('authenticated', 'public.take_token(text, integer, integer, integer)', 'execute'),
    'authenticated must not call take_token';
  assert has_function_privilege('service_role', 'public.take_token(text, integer, integer, integer)', 'execute'),
    'service_role must call take_token';
  assert not has_table_privilege('anon', 'public.rate_limits', 'select'), 'anon must not read rate_limits';
  assert not has_table_privilege('anon', 'public.job_history', 'select'), 'anon must not read job_history';
  assert not has_table_privilege('anon', 'public.private_settings', 'select'), 'anon must not read private_settings';
end $$;

delete from public.rate_limits where bucket like 't:%';
select 'rate limit checks passed';
