-- Security tests for the Refute schema.
-- Run against a throwaway Postgres after supabase_shim.sql and the migration:
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/supabase_shim.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/20261122000000_initial_schema.sql
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/rls_test.sql
-- Any failed check raises an error and stops the script.

\set ON_ERROR_STOP 1
set client_min_messages = warning;

create schema if not exists test;

create or replace function test.login(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', p)::text, false);
end $$;

create or replace function test.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL: %', label; end if;
  raise warning 'ok: %', label;
end $$;

create or replace function test.rejects(stmt text, label text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    raise warning 'ok: % (%)', label, sqlerrm;
    return;
  end;
  raise exception 'FAIL: % (statement was allowed)', label;
end $$;

grant usage on schema test to anon, authenticated;
grant execute on all functions in schema test to anon, authenticated;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'teacher@example.edu'),
  ('00000000-0000-0000-0000-00000000000b', 'stranger@example.edu');

-- ── Claiming the installation ───────────────────────────────────────
set role anon;
select test.login(null);
select test.ok((public.get_site()->>'has_owner')::boolean = false, 'a new installation has no teacher');
select test.rejects($$select public.claim_site('x')$$, 'signed-out visitors cannot claim the installation');

set role authenticated;
select test.login('00000000-0000-0000-0000-00000000000a');
select test.ok(public.claim_site('Musabbir Hasan'), 'the first account becomes the teacher');
select test.ok((public.get_site()->>'is_owner')::boolean, 'the teacher is recognised');
select test.ok(public.get_site()->>'teacher_name' = 'Musabbir Hasan', 'the teacher name is saved');

select test.login('00000000-0000-0000-0000-00000000000b');
select test.ok(public.claim_site('Intruder') = false, 'a second account cannot take over');
select test.ok(public.get_site()->>'teacher_name' = 'Musabbir Hasan', 'the name is unchanged');
select test.ok((select count(*) from public.courses) = 0, 'other accounts see no courses');
select test.rejects($$insert into public.courses (title) values ('x')$$, 'other accounts cannot create courses');
select test.rejects($$select public.update_site('x', 'y')$$, 'other accounts cannot rename the installation');
select test.rejects($$select public.start_preview(gen_random_uuid())$$, 'other accounts cannot preview');

-- ── The teacher sets up a course and tasks ──────────────────────────
select test.login('00000000-0000-0000-0000-00000000000a');
insert into public.courses (id, title, roster) values
  ('10000000-0000-0000-0000-000000000001', 'Statistics 101', array['221-35-1', ' 221-35-2 ', '221-35-1', '', 'ab-3']),
  ('10000000-0000-0000-0000-000000000002', 'Open course', '{}');
select test.ok((select roster from public.courses where id = '10000000-0000-0000-0000-000000000001') = array['221-35-1', '221-35-2', 'AB-3'],
  'class lists are trimmed, upper-cased and de-duplicated');
insert into public.tasks (id, course_id, title, claim, opening, criteria, allow_retry, reveal_criteria) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Sampling', 'Big n fixes bias', '', '[{"text":"secret point","required":true,"weight":50}]', false, true),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'Open task', 'Claim two', 'Hello!', '[{"text":"p","required":true,"weight":10}]', true, false);
select test.ok(public.update_site('Musabbir Hasan Sammak', 'DIU')->>'institution' = 'DIU', 'the teacher can update their details');
select test.rejects($$select * from public.ai_settings$$, 'even the teacher cannot read the stored AI key');
select test.ok((public.start_preview('20000000-0000-0000-0000-000000000001')->>'attempt_id') is not null, 'the teacher can preview');
select test.ok((public.start_preview('20000000-0000-0000-0000-000000000001')->>'attempt_id') is not null, 'a second preview works');
select test.ok((select count(*) from public.attempts where is_preview) = 1, 'old previews are removed');

-- ── A student (no account) ───────────────────────────────────────────
reset role;
set role anon;
select test.login(null);
select test.rejects($$select count(*) from public.tasks$$, 'students cannot read tables');
select test.rejects($$select count(*) from public.attempts$$, 'students cannot read attempts');
select test.rejects($$select public.start_preview('20000000-0000-0000-0000-000000000001')$$, 'students cannot preview');
select test.ok(public.get_task_public('20000000-0000-0000-0000-000000000001')->>'title' = 'Sampling', 'students can open a task by its link');
select test.ok(public.get_task_public('20000000-0000-0000-0000-000000000001')::text not like '%secret point%'
  and public.get_task_public('20000000-0000-0000-0000-000000000001')::text not like '%Big n fixes bias%', 'the task page never contains the claim or the points');
select test.ok((public.get_task_public('20000000-0000-0000-0000-000000000001')->>'has_roster')::boolean, 'students learn that a class list applies');
select test.ok(public.start_attempt('20000000-0000-0000-0000-000000000001', '221-35-1', 'not-an-email')->>'error' = 'bad_email', 'a bad email is refused');
select test.ok(public.start_attempt('20000000-0000-0000-0000-000000000001', '  ', 'a@b.co')->>'error' = 'bad_code', 'an empty ID is refused');
select test.ok(public.start_attempt('20000000-0000-0000-0000-000000000001', '999-99-9', 'a@b.co')->>'error' = 'not_on_list', 'an ID not on the class list is refused');
create temp table t_ids as select public.start_attempt('20000000-0000-0000-0000-000000000001', ' 221-35-1 ', 'Ayesha@Example.EDU') as r;
select test.ok((select (r->>'resumed')::boolean = false from t_ids), 'an ID on the list starts a new attempt');
select test.ok((select public.start_attempt('20000000-0000-0000-0000-000000000001', '221-35-1', 'x@y.zz')->>'attempt_id' = r->>'attempt_id' from t_ids),
  'the same ID reopens the unfinished attempt');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, 'wrong') is null from t_ids), 'a wrong token shows nothing');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->>'student_code' = '221-35-1' from t_ids), 'the right token shows the attempt');
select test.ok((select json_array_length(public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->'messages') = 1 from t_ids), 'the attempt starts with the opening message');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->>'criteria' is null from t_ids), 'the points stay hidden during the debate');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')::text not like '%secret point%' from t_ids), 'the points never reach the student during the debate');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->>'flow_rule' = 'warn' from t_ids), 'new tasks warn students who ignore the AI, and the student page knows the rule');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->>'point_credit' is null from t_ids), 'credit per point stays hidden during the debate');
select test.rejects($$update public.attempts set score = 100$$, 'students cannot change attempts directly');

-- The debate ends (the server function does this with the service role)
reset role;
select test.ok((select task_snapshot->>'flow_rule' from public.attempts where id = (select (r->>'attempt_id')::uuid from t_ids)) = 'warn',
  'the rule is copied into the attempt when it starts');
select test.rejects($$update public.tasks set flow_rule = 'sometimes'$$, 'only known rules can be set');
update public.attempts set status = 'conceded', score = 85, criteria_met = '[0]', finished_at = now()
 where id = (select (r->>'attempt_id')::uuid from t_ids);
select test.ok((select email from (select student_email as email from public.attempts where id = (select (r->>'attempt_id')::uuid from t_ids)) x) = 'ayesha@example.edu', 'emails are stored in lower case');
set role anon;
select test.ok((select (public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->>'score')::int = 85 from t_ids), 'the finished result shows the score');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->'criteria'->0->>'text' = 'secret point' from t_ids), 'the points appear after the debate when allowed');
select test.ok((select json_typeof(public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->'point_credit') = 'array' from t_ids), 'credit per point appears with the points');
select test.ok(public.start_attempt('20000000-0000-0000-0000-000000000001', '221-35-1', 'a@b.co')->>'error' = 'done', 'no retry when the task allows one attempt');

-- ── Students flag AI decisions (#2) ─────────────────────────────────
reset role;
insert into public.tasks (id, course_id, title, claim, criteria) values
  ('20000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000002', 'Flag task', 'Claim',
   '[{"text":"a","required":true,"weight":50},{"text":"b","required":true,"weight":50}]');
set role anon;
create temp table t_flag as select public.start_attempt('20000000-0000-0000-0000-000000000003', 'flagger', 'f@b.co') as r;
create or replace function pg_temp.flag(p_kind text, p_target int, p_reason text, p_token text default null) returns text language sql as $$
  select coalesce(public.flag_attempt((r->>'attempt_id')::uuid, coalesce(p_token, r->>'token'), p_kind, p_target, p_reason)->>'error', 'ok') from t_flag
$$;
select test.ok(pg_temp.flag('criterion', 1, 'I explained this point in my second message.') = 'not_finished', 'missed points can be flagged only after the debate');
select test.ok(pg_temp.flag('reply', 0, 'This is the opening message, not a reply.') = 'bad_target', 'the opening message is not an AI decision');
reset role;
update public.attempts set
  messages = '[{"role":"assistant","content":"open"},{"role":"user","content":"u1"},{"role":"assistant","content":"r1"},{"role":"user","content":"u2"},{"role":"assistant","content":"r2"}]',
  judge_log = '[{"turn":1,"met":[0],"newly":[0],"engaged":true},{"turn":2,"met":[0],"newly":[],"engaged":false}]'
 where id = (select (r->>'attempt_id')::uuid from t_flag);
set role anon;
select test.ok(pg_temp.flag('reply', 2, 'The AI ignored my correct argument here.') = 'ok', 'a student can flag an AI reply during the debate');
select test.ok(pg_temp.flag('reply', 1, 'That is my own message, not the AI.') = 'bad_target', 'only AI replies can be flagged as replies');
select test.ok(pg_temp.flag('engagement', 2, 'I did answer the question about the volunteers.') = 'ok', 'a student can flag a turn marked as not responding');
select test.ok(pg_temp.flag('engagement', 1, 'This turn was not marked as ignoring at all.') = 'bad_target', 'only turns marked as not responding');
select test.ok(pg_temp.flag('reply', 2, 'Flagging the same reply a second time.') = 'duplicate', 'one flag per item');
select test.ok(pg_temp.flag('reply', 4, 'too short') = 'bad_reason', 'a reason needs at least 10 characters');
select test.ok(pg_temp.flag('reply', 4, repeat('x', 501)) = 'bad_reason', 'a reason has at most 500 characters');
select test.ok(pg_temp.flag('reply', 4, 'A reason that is long enough.', 'wrong-token') = 'not_found', 'a wrong token flags nothing');
select test.ok(pg_temp.flag('nonsense', 4, 'A reason that is long enough.') = 'bad_kind', 'only known kinds of flag');
reset role;
update public.attempts set status = 'max_turns', score = 50, criteria_met = '[0]', finished_at = now()
 where id = (select (r->>'attempt_id')::uuid from t_flag);
set role anon;
select test.ok(pg_temp.flag('criterion', 1, 'I explained point b in my second message.') = 'ok', 'a student can flag a missed point after the debate');
select test.ok(pg_temp.flag('criterion', 0, 'I made this one and it was counted.') = 'bad_target', 'points already made cannot be flagged');
select test.ok(pg_temp.flag('criterion', 7, 'There is no such point in this task.') = 'bad_target', 'only real points');
select test.ok(pg_temp.flag('feedback', null, 'The feedback says I missed a point I made.') = 'ok', 'a student can flag the feedback');
select test.ok(pg_temp.flag('general', null, 'My result is wrong for this attempt.') = 'bad_target', 'a general flag only when the points are hidden');
select test.ok((select json_array_length(public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->'flags') = 4 from t_flag), 'the student sees their flags');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->'flags'->0->>'status' = 'open' from t_flag), 'with their status');
select test.rejects($$select count(*) from public.flags$$, 'students cannot read the flags table');
select test.rejects($$insert into public.flags (attempt_id, kind, reason) select (r->>'attempt_id')::uuid, 'feedback', 'sneaky direct insert' from t_flag$$, 'students cannot insert flags directly');
select test.rejects($$select public.open_flag_counts()$$, 'students cannot count flags');
-- the limit of 10 flags per attempt
reset role;
update public.attempts set messages = messages || '[{"role":"user","content":"u"},{"role":"assistant","content":"r3"},{"role":"user","content":"u"},{"role":"assistant","content":"r4"},{"role":"user","content":"u"},{"role":"assistant","content":"r5"},{"role":"user","content":"u"},{"role":"assistant","content":"r6"},{"role":"user","content":"u"},{"role":"assistant","content":"r7"},{"role":"user","content":"u"},{"role":"assistant","content":"r8"},{"role":"user","content":"u"},{"role":"assistant","content":"r9"}]'
 where id = (select (r->>'attempt_id')::uuid from t_flag);
set role anon;
-- 4 flags so far; replies at messages 4 to 14 make 10
select test.ok((select bool_and(pg_temp.flag('reply', n, 'Flagging reply number ' || n || ' as wrong.') = 'ok') from generate_series(4, 14, 2) as n), 'up to 10 flags are accepted');
select test.ok(pg_temp.flag('reply', 16, 'The eleventh flag on this attempt.') = 'too_many', 'an 11th flag is refused');
reset role;
select test.ok((select count(*) from public.flags where attempt_id = (select (r->>'attempt_id')::uuid from t_flag)) = 10, 'at most 10 flags per attempt');
set role anon;
-- teacher access
set role authenticated;
select test.login('00000000-0000-0000-0000-00000000000a');
select test.ok((select count(*) from public.flags) = 10, 'the teacher sees every flag');
select test.ok((public.open_flag_counts()->>'20000000-0000-0000-0000-000000000003')::int = 10, 'the teacher sees open flags per task');
select test.rejects($$update public.flags set status = 'upheld'$$, 'decisions go through the server function, which also fixes the score');
select test.login('00000000-0000-0000-0000-00000000000b');
select test.ok((select count(*) from public.flags) = 0, 'other accounts see no flags');
select test.ok(public.open_flag_counts()::text = '{}', 'other accounts count no flags');
-- closed tasks and previews
reset role;
update public.tasks set is_open = false where id = '20000000-0000-0000-0000-000000000003';
set role anon;
select test.ok(pg_temp.flag('reply', 18, 'The task is closed now, so no.') = 'closed', 'a switched-off task takes no flags');
reset role;
update public.tasks set is_open = true where id = '20000000-0000-0000-0000-000000000003';
update public.attempts set is_preview = true where id = (select (r->>'attempt_id')::uuid from t_flag);
set role anon;
select test.ok(pg_temp.flag('reply', 18, 'A preview cannot be flagged at all.') = 'preview', 'previews take no flags');
reset role;
delete from public.attempts where id = (select (r->>'attempt_id')::uuid from t_flag);
select test.ok((select count(*) from public.flags) = 0, 'deleting an attempt deletes its flags');
set role anon;

-- An open course, retries allowed, points hidden afterwards
create temp table t_open as select public.start_attempt('20000000-0000-0000-0000-000000000002', 'anyone-1', 'a@b.co') as r;
select test.ok((select r->>'attempt_id' is not null from t_open), 'with no class list, any ID can start');
reset role;
update public.attempts set status = 'gave_up', score = 0, finished_at = now() where id = (select (r->>'attempt_id')::uuid from t_open);
set role anon;
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->>'criteria' is null from t_open), 'points stay hidden when the teacher hides them');
select test.ok((select public.get_attempt_public((r->>'attempt_id')::uuid, r->>'token')->>'point_credit' is null from t_open), 'credit per point stays hidden when the teacher hides the points');
select test.ok((select public.start_attempt('20000000-0000-0000-0000-000000000002', 'anyone-1', 'a@b.co')->>'attempt_id' <> r->>'attempt_id' from t_open), 'retries start a new attempt');

-- Closing the link stops new and unfinished attempts
reset role;
update public.tasks set is_open = false where id = '20000000-0000-0000-0000-000000000002';
set role anon;
select test.ok(public.start_attempt('20000000-0000-0000-0000-000000000002', 'anyone-1', 'a@b.co')->>'error' = 'closed', 'a closed link reopens nothing');
select test.ok(public.start_attempt('20000000-0000-0000-0000-000000000002', 'anyone-2', 'a@b.co')->>'error' = 'closed', 'a closed link starts nothing');
select test.rejects($$select * from public.ai_settings$$, 'students cannot read the AI key');

-- ── A custom (OpenAI-compatible) provider (#5) ──────────────────────
reset role;
insert into public.ai_settings (id, provider, model, api_key, base_url, provider_label, extra_headers, key_url)
values (true, 'custom', 'my-model', '', 'https://llm.example.org/v1', 'OpenRouter', '{"X-Secret-Header":"hidden-value"}', 'https://openrouter.ai/keys')
on conflict (id) do update set provider = excluded.provider, model = excluded.model, api_key = excluded.api_key,
  base_url = excluded.base_url, provider_label = excluded.provider_label, extra_headers = excluded.extra_headers, key_url = excluded.key_url;
select test.ok((select count(*) from public.ai_settings where provider = 'custom' and api_key = '') = 1, 'a custom server may have no key');
select test.rejects($$update public.ai_settings set base_url = 'http://llm.example.org/v1'$$, 'only https base URLs are stored');
select test.rejects($$update public.ai_settings set base_url = null$$, 'a custom provider needs a base URL');
select test.rejects($$update public.ai_settings set provider_label = repeat('x', 41)$$, 'a name has at most 40 characters');
select test.rejects($$update public.ai_settings set provider = 'groq'$$, 'Gemini and Groq still need a real key');
select test.rejects($$update public.ai_settings set provider = 'anthropic'$$, 'only known providers');
set role anon;
select test.ok(public.get_site()->>'ai_provider_label' = 'OpenRouter' and public.get_site()->>'ai_key_url' = 'https://openrouter.ai/keys', 'students see the name and where to get a key');
select test.ok(public.get_site()::text not like '%llm.example.org%' and public.get_site()::text not like '%hidden-value%', 'never the address or the headers');
select test.ok((public.get_site()->>'student_custom')::boolean = false, 'students may not use it with their own key until the teacher allows it');
select test.rejects($$select base_url from public.ai_settings$$, 'students cannot read the AI settings');
set role authenticated;
select test.login('00000000-0000-0000-0000-00000000000a');
select test.rejects($$update public.ai_settings set base_url = 'https://evil.example.com/v1'$$, 'even the teacher changes the address only through the server function');
reset role;

-- ── Clean-up rules ───────────────────────────────────────────────────
reset role;
delete from public.courses where id = '10000000-0000-0000-0000-000000000001';
select test.ok((select count(*) from public.tasks where id = '20000000-0000-0000-0000-000000000001') = 0
  and (select count(*) from public.attempts a join public.tasks t on t.id = a.task_id where t.course_id = '10000000-0000-0000-0000-000000000001') = 0,
  'deleting a course removes its tasks and results');

\echo 'All security tests passed.'
