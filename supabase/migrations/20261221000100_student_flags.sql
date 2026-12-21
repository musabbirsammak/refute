-- =====================================================================
-- Refute: students flag AI decisions they think are wrong (#2)
--
-- A student can flag a missed point, one AI reply, the feedback, the
-- result as a whole (when the points list is hidden) or a turn marked as
-- not responding to the AI, each with a short reason. The teacher agrees
-- or dismisses each flag. Agreeing with a missed point adds it and
-- recalculates the score in the refute-ai function, which keeps the
-- original score.
--
-- Run it after the earlier migrations. It is safe to run again.
-- =====================================================================

-- The score before the teacher first changed it (null if never changed).
alter table public.attempts add column if not exists original_score int check (original_score between 0 and 100);

create table if not exists public.flags (
  id           uuid primary key default gen_random_uuid(),
  attempt_id   uuid not null references public.attempts(id) on delete cascade,
  -- criterion: a missed point (target = point index)
  -- reply: one AI reply (target = message index)
  -- feedback: the written feedback; general: the whole result (points hidden)
  -- engagement: a student turn marked as not responding (target = turn number)
  kind         text not null check (kind in ('criterion', 'reply', 'feedback', 'general', 'engagement')),
  target       int,
  reason       text not null check (length(reason) between 10 and 500),
  status       text not null default 'open' check (status in ('open', 'upheld', 'dismissed')),
  teacher_note text not null default '' check (length(teacher_note) <= 500),
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz
);
create unique index if not exists flags_one_per_item on public.flags (attempt_id, kind, coalesce(target, -1));
create index if not exists flags_attempt_idx on public.flags (attempt_id);

-- A student flags something, given the attempt's secret token. Returns
-- { "ok": true } or an error code: not_found | preview | closed | bad_kind |
-- bad_reason | not_finished | bad_target | duplicate | too_many.
create or replace function public.flag_attempt(p_id uuid, p_token text, p_kind text, p_target int, p_reason text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  a public.attempts;
  t public.tasks;
  v_reason text := trim(coalesce(p_reason, ''));
  reveal boolean;
  v_target int := p_target;
begin
  -- Lock the attempt, so two flags sent at once can't pass the limit.
  select * into a from public.attempts where id = p_id and token = p_token for update;
  if not found then
    return json_build_object('error', 'not_found');
  end if;
  if a.is_preview then
    return json_build_object('error', 'preview');
  end if;
  select * into t from public.tasks where id = a.task_id;
  if not t.is_open then
    return json_build_object('error', 'closed');
  end if;
  if p_kind is null or p_kind not in ('criterion', 'reply', 'feedback', 'general', 'engagement') then
    return json_build_object('error', 'bad_kind');
  end if;
  if length(v_reason) < 10 or length(v_reason) > 500 then
    return json_build_object('error', 'bad_reason');
  end if;
  if p_kind in ('criterion', 'feedback', 'general') and a.status = 'in_progress' then
    return json_build_object('error', 'not_finished');
  end if;
  reveal := coalesce((a.task_snapshot->>'reveal_criteria')::boolean, true);

  if p_kind = 'criterion' then
    -- Only a point the student can see, and only one they missed.
    if not reveal or v_target is null or v_target < 0
       or v_target >= jsonb_array_length(coalesce(a.task_snapshot->'criteria', '[]'::jsonb))
       or a.criteria_met @> to_jsonb(v_target) then
      return json_build_object('error', 'bad_target');
    end if;
  elsif p_kind = 'reply' then
    -- An AI reply (not the teacher's opening message).
    if v_target is null or v_target < 1 or a.messages->v_target is null or a.messages->v_target->>'role' <> 'assistant' then
      return json_build_object('error', 'bad_target');
    end if;
  elsif p_kind = 'engagement' then
    -- A turn the judge marked as not responding to the AI.
    if v_target is null or not exists (
      select 1 from jsonb_array_elements(a.judge_log) e
       where (e->>'turn')::int = v_target and e->>'engaged' = 'false') then
      return json_build_object('error', 'bad_target');
    end if;
  elsif p_kind = 'general' then
    -- Only when the teacher hides the points list.
    if reveal then
      return json_build_object('error', 'bad_target');
    end if;
    v_target := null;
  else
    v_target := null;
  end if;

  if exists (select 1 from public.flags f where f.attempt_id = a.id and f.kind = p_kind and coalesce(f.target, -1) = coalesce(v_target, -1)) then
    return json_build_object('error', 'duplicate');
  end if;
  if (select count(*) from public.flags f where f.attempt_id = a.id) >= 10 then
    return json_build_object('error', 'too_many');
  end if;
  begin
    insert into public.flags (attempt_id, kind, target, reason) values (a.id, p_kind, v_target, v_reason);
  exception when unique_violation then
    return json_build_object('error', 'duplicate');
  end;
  return json_build_object('ok', true);
end;
$$;

-- Open flags per task, for the teacher's course page. Uses the teacher's
-- own access rules (security invoker), so it shows nothing to anyone else.
create or replace function public.open_flag_counts()
returns json language sql stable set search_path = '' as $$
  select coalesce(json_object_agg(x.task_id, x.n), '{}'::json)
  from (
    select a.task_id, count(*) as n
      from public.flags f join public.attempts a on a.id = f.attempt_id
     where f.status = 'open' and not a.is_preview
     group by a.task_id
  ) x;
$$;

-- The student's view of an attempt, now with their flags.
create or replace function public.get_attempt_public(p_id uuid, p_token text)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'id', a.id,
    'task_id', a.task_id,
    'status', a.status,
    'student_code', a.student_code,
    'is_preview', a.is_preview,
    'messages', a.messages,
    'turns', a.turns,
    'max_turns', coalesce((a.task_snapshot->>'max_turns')::int, t.max_turns),
    'met_count', jsonb_array_length(a.criteria_met),
    'criteria_count', jsonb_array_length(coalesce(a.task_snapshot->'criteria', '[]'::jsonb)),
    'score', case when a.status <> 'in_progress' then a.score end,
    'debrief', case when a.status <> 'in_progress' then a.debrief end,
    'criteria', case
      when a.status <> 'in_progress' and coalesce((a.task_snapshot->>'reveal_criteria')::boolean, true)
      then a.task_snapshot->'criteria' end,
    'criteria_met', case
      when a.status <> 'in_progress' and coalesce((a.task_snapshot->>'reveal_criteria')::boolean, true)
      then a.criteria_met end,
    -- Credit for each point (1, 0.5, 0 or null), shown with the points.
    'point_credit', case
      when a.status <> 'in_progress' and coalesce((a.task_snapshot->>'reveal_criteria')::boolean, true)
      then a.point_credit end,
    'flow_rule', coalesce(a.task_snapshot->>'flow_rule', 'off'),
    'allow_retry', coalesce((a.task_snapshot->>'allow_retry')::boolean, t.allow_retry) and t.is_open,
    'is_open', t.is_open,
    -- The score before the teacher changed it, if they did.
    'original_score', case when a.status <> 'in_progress' then a.original_score end,
    -- The student's own flags, with the teacher's decision and note.
    'flags', coalesce((
      select json_agg(json_build_object(
        'id', f.id, 'kind', f.kind, 'target', f.target, 'reason', f.reason, 'status', f.status,
        'teacher_note', f.teacher_note, 'created_at', f.created_at, 'resolved_at', f.resolved_at) order by f.created_at)
      from public.flags f where f.attempt_id = a.id), '[]'::json),
    'model', a.model,
    'started_at', a.started_at,
    'finished_at', a.finished_at,
    'task', json_build_object(
      'id', t.id, 'title', t.title, 'brief', t.brief, 'persona', t.persona,
      'course_title', c.title, 'teacher_name', s.teacher_name)
  )
  from public.attempts a
  join public.tasks t on t.id = a.task_id
  join public.courses c on c.id = t.course_id
  cross join public.app_settings s
  where a.id = p_id and a.token = p_token;
$$;

alter table public.flags enable row level security;
drop policy if exists "flags: teacher" on public.flags;
create policy "flags: teacher" on public.flags
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

-- Students never touch the table: they flag through flag_attempt. The
-- teacher reads and deletes flags; decisions go through the refute-ai
-- function, which also recalculates the score.
revoke all on table public.flags from anon, authenticated;
grant select, delete on table public.flags to authenticated;
grant all on table public.flags to service_role;

revoke execute on function public.flag_attempt(uuid, text, text, int, text) from public;
revoke execute on function public.open_flag_counts()                      from public, anon;
revoke execute on function public.get_attempt_public(uuid, text)          from public;
grant execute on function public.flag_attempt(uuid, text, text, int, text) to anon, authenticated;
grant execute on function public.open_flag_counts()                      to authenticated;
grant execute on function public.get_attempt_public(uuid, text)          to anon, authenticated, service_role;
