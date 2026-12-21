-- =====================================================================
-- Refute: detect turns where a student ignores the AI's question (#3)
--
-- Adds the task setting "If a student ignores the AI's question"
-- (tasks.flow_rule) and the per-point credit of each attempt.
-- Existing tasks get 'off', so tasks already running (including pilot
-- tasks) keep exactly the same grading. New tasks default to 'warn'.
--
-- Run it after the earlier migrations (SQL Editor, or supabase db push).
-- It is safe to run again.
-- =====================================================================

--   off  - no check: same behaviour as before (the judge still records it)
--   warn - the AI asks its question again and the student sees a notice
--   half - as warn, and points first made in such a turn count half
--   none - as warn, and such points count only once made again in a turn
--          that responds to the AI
-- The column is added with the default 'off', which fills existing rows,
-- and the default for new tasks is then changed to 'warn'.
alter table public.tasks add column if not exists flow_rule text not null default 'off'
  check (flow_rule in ('off', 'warn', 'half', 'none'));
alter table public.tasks alter column flow_rule set default 'warn';

-- Credit for each point, set by the refute-ai function:
-- 1 = full, 0.5 = half, 0 = made but not counted, null = not made.
alter table public.attempts add column if not exists point_credit jsonb not null default '[]'::jsonb;

-- The snapshot taken when an attempt starts now includes the rule, so
-- changing the setting never regrades an attempt in progress.
create or replace function public.start_attempt(p_task uuid, p_code text, p_email text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  t public.tasks;
  c public.courses;
  a public.attempts;
  code text := upper(trim(coalesce(p_code, '')));
  email text := lower(trim(coalesce(p_email, '')));
begin
  if code = '' or length(code) > 64 then
    return json_build_object('error', 'bad_code');
  end if;
  if email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(email) > 200 then
    return json_build_object('error', 'bad_email');
  end if;
  select * into t from public.tasks where id = p_task;
  if not found then
    return json_build_object('error', 'not_found');
  end if;
  select * into c from public.courses where id = t.course_id;

  -- An unfinished attempt with this ID reopens, even if the class list changed.
  select * into a from public.attempts
   where task_id = t.id and student_code = code and status = 'in_progress' and not is_preview
   order by started_at desc limit 1;
  if found then
    if not t.is_open then
      return json_build_object('error', 'closed');
    end if;
    return json_build_object('attempt_id', a.id, 'token', a.token, 'resumed', true);
  end if;

  if not t.is_open then
    return json_build_object('error', 'closed');
  end if;
  if cardinality(c.roster) > 0 and not (code = any (c.roster)) then
    return json_build_object('error', 'not_on_list');
  end if;
  if not t.allow_retry then
    select * into a from public.attempts
     where task_id = t.id and student_code = code and status <> 'in_progress' and not is_preview
     order by finished_at desc nulls last limit 1;
    if found then
      return json_build_object('error', 'done', 'attempt_id', a.id, 'token', a.token);
    end if;
  end if;

  insert into public.attempts (task_id, student_code, student_email, messages, task_snapshot)
  values (
    t.id, code, email,
    jsonb_build_array(jsonb_build_object(
      'role', 'assistant',
      'content', coalesce(nullif(trim(t.opening), ''), t.claim),
      'at', now())),
    jsonb_build_object(
      'title', t.title, 'course_title', c.title, 'persona', t.persona,
      'criteria', t.criteria, 'reveal_criteria', t.reveal_criteria,
      'max_turns', t.max_turns, 'language', t.language, 'allow_retry', t.allow_retry,
      'flow_rule', t.flow_rule)
  )
  returning * into a;
  return json_build_object('attempt_id', a.id, 'token', a.token, 'resumed', false);
end;
$$;

create or replace function public.start_preview(p_task uuid)
returns json language plpgsql security definer set search_path = '' as $$
declare
  t public.tasks;
  c public.courses;
  a public.attempts;
begin
  if not public.is_owner() then
    raise exception 'Only the teacher can preview tasks.';
  end if;
  select * into t from public.tasks where id = p_task;
  if not found then
    return json_build_object('error', 'not_found');
  end if;
  select * into c from public.courses where id = t.course_id;
  delete from public.attempts where task_id = t.id and is_preview;
  insert into public.attempts (task_id, student_code, student_email, is_preview, messages, task_snapshot)
  values (
    t.id, 'PREVIEW', '', true,
    jsonb_build_array(jsonb_build_object(
      'role', 'assistant', 'content', coalesce(nullif(trim(t.opening), ''), t.claim), 'at', now())),
    jsonb_build_object(
      'title', t.title, 'course_title', c.title, 'persona', t.persona,
      'criteria', t.criteria, 'reveal_criteria', true,
      'max_turns', t.max_turns, 'language', t.language, 'allow_retry', true,
      'flow_rule', t.flow_rule)
  )
  returning * into a;
  return json_build_object('attempt_id', a.id, 'token', a.token, 'resumed', false);
end;
$$;

-- The student's view of an attempt, now with the rule and the credit.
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

revoke execute on function public.start_attempt(uuid, text, text)     from public;
revoke execute on function public.start_preview(uuid)                 from public, anon;
revoke execute on function public.get_attempt_public(uuid, text)      from public;
grant execute on function public.start_attempt(uuid, text, text)  to anon, authenticated;
grant execute on function public.start_preview(uuid)              to authenticated;
grant execute on function public.get_attempt_public(uuid, text)   to anon, authenticated, service_role;
