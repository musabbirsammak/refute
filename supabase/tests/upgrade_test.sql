-- Upgrade test: an installation made with the first release, with a task and
-- a finished attempt, runs every later migration. Existing tasks must keep
-- their grading and existing results must not change.
-- Run in an EMPTY throwaway database, from the project folder:
--   createdb refute_upgrade && psql -d refute_upgrade -v ON_ERROR_STOP=1 -f supabase/tests/upgrade_test.sql

\set ON_ERROR_STOP 1
set client_min_messages = warning;

\ir supabase_shim.sql
\ir ../migrations/20261122000000_initial_schema.sql

insert into public.courses (id, title) values ('10000000-0000-0000-0000-0000000000aa', 'Pilot course');
insert into public.tasks (id, course_id, title, claim, criteria) values
  ('20000000-0000-0000-0000-0000000000aa', '10000000-0000-0000-0000-0000000000aa', 'Pilot task', 'A claim',
   '[{"text":"p1","required":true,"weight":60},{"text":"p2","required":true,"weight":40}]');
insert into public.attempts (id, task_id, student_code, status, score, criteria_met, judge_log, task_snapshot, finished_at) values
  ('30000000-0000-0000-0000-0000000000aa', '20000000-0000-0000-0000-0000000000aa', 'PILOT-1', 'conceded', 100, '[0,1]',
   '[{"turn":1,"met":[1,2],"newly":[0,1],"notes":"x","parsed":true}]',
   '{"criteria":[{"text":"p1","required":true,"weight":60},{"text":"p2","required":true,"weight":40}],"max_turns":15}', now());

insert into public.ai_settings (id, provider, model, api_key) values (true, 'groq', 'llama-3.3-70b-versatile', 'gsk_existing_key_1234');

-- Every later migration, in order, twice (they must be safe to run again).
\ir ../migrations/20261221000000_engagement_check.sql
\ir ../migrations/20261221000100_student_flags.sql
\ir ../migrations/20261221000200_custom_provider.sql
\ir ../migrations/20261221000000_engagement_check.sql
\ir ../migrations/20261221000100_student_flags.sql
\ir ../migrations/20261221000200_custom_provider.sql

create schema if not exists test;
create or replace function test.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL: %', label; end if;
  raise warning 'ok: %', label;
end $$;

select test.ok((select flow_rule from public.tasks where id = '20000000-0000-0000-0000-0000000000aa') = 'off',
  'existing tasks are not checked for ignored questions, so their grading is unchanged');
insert into public.tasks (course_id, title) values ('10000000-0000-0000-0000-0000000000aa', 'New task');
select test.ok((select flow_rule from public.tasks where title = 'New task') = 'warn', 'new tasks default to warn only');
select test.ok((select score from public.attempts where id = '30000000-0000-0000-0000-0000000000aa') = 100, 'existing scores are unchanged');
select test.ok((select public.get_attempt_public('30000000-0000-0000-0000-0000000000aa', token)->>'flow_rule' from public.attempts
                 where id = '30000000-0000-0000-0000-0000000000aa') = 'off', 'existing attempts report no check');

select test.ok((select json_array_length(public.get_attempt_public('30000000-0000-0000-0000-0000000000aa', token)->'flags') from public.attempts
                 where id = '30000000-0000-0000-0000-0000000000aa') = 0, 'existing attempts have no flags');
select test.ok((select original_score from public.attempts where id = '30000000-0000-0000-0000-0000000000aa') is null, 'existing scores were never changed by a teacher');

select test.ok((select provider = 'groq' and api_key = 'gsk_existing_key_1234' and base_url is null and not student_custom from public.ai_settings),
  'existing Groq settings are unchanged');
select test.ok(public.get_site()->>'ai_provider' = 'groq' and public.get_site()->>'ai_provider_label' is null, 'and still reported the same way');

\echo 'Upgrade test passed.'
