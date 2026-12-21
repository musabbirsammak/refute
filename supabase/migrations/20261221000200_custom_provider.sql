-- =====================================================================
-- Refute: any OpenAI-compatible AI provider, not only Gemini and Groq (#5)
--
-- Adds the provider 'custom': a name, an https base URL, an optional key,
-- up to 5 extra headers and an optional "Where to get a key" link for
-- students. Existing Gemini and Groq settings keep working unchanged.
-- Only the refute-ai function (service role) reads or writes this table;
-- it checks the address before every request.
--
-- Run it after the earlier migrations. It is safe to run again.
-- =====================================================================

alter table public.ai_settings add column if not exists base_url text
  check (base_url is null or (base_url like 'https://%' and length(base_url) <= 300));
alter table public.ai_settings add column if not exists provider_label text
  check (provider_label is null or length(provider_label) between 1 and 40);
alter table public.ai_settings add column if not exists extra_headers jsonb not null default '{}'::jsonb
  check (jsonb_typeof(extra_headers) = 'object');
alter table public.ai_settings add column if not exists key_url text
  check (key_url is null or (key_url like 'https://%' and length(key_url) <= 300));
-- "Allow students to use [Name] with their own key" (in "Students choose" mode).
alter table public.ai_settings add column if not exists student_custom boolean not null default false;

-- The provider can now be 'custom', which needs a base URL and a name.
alter table public.ai_settings drop constraint if exists ai_settings_provider_check;
alter table public.ai_settings add constraint ai_settings_provider_check
  check (provider in ('gemini', 'groq', 'custom'));
alter table public.ai_settings drop constraint if exists ai_settings_custom_check;
alter table public.ai_settings add constraint ai_settings_custom_check
  check (provider <> 'custom' or (base_url is not null and provider_label is not null));

-- A custom server may need no key; Gemini and Groq keys still need 10 characters.
alter table public.ai_settings drop constraint if exists ai_settings_api_key_check;
alter table public.ai_settings add constraint ai_settings_api_key_check
  check (length(api_key) <= 500 and (provider = 'custom' or length(api_key) >= 10));

-- What every visitor may know about the AI in use.
create or replace function public.get_site()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'teacher_name', s.teacher_name,
    'institution', s.institution,
    'has_owner', s.owner_id is not null,
    'is_owner', s.owner_id is not null and s.owner_id = auth.uid(),
    'ai_ready', exists (select 1 from public.ai_settings),
    'ai_provider', (select a.provider from public.ai_settings a limit 1),
    'ai_model', (select a.model from public.ai_settings a limit 1),
    'student_keys_required', coalesce((select a.require_student_keys from public.ai_settings a limit 1), false),
    'student_choice', coalesce((select a.student_choice from public.ai_settings a limit 1), false),
    -- A custom provider's name, and the link where students get a key.
    -- Never its address, its key or its headers.
    'ai_provider_label', (select case when a.provider = 'custom' then a.provider_label end from public.ai_settings a limit 1),
    'ai_key_url', (select case when a.provider = 'custom' then a.key_url end from public.ai_settings a limit 1),
    'student_custom', coalesce((select a.provider = 'custom' and a.student_custom from public.ai_settings a limit 1), false)
  )
  from public.app_settings s;
$$;

revoke execute on function public.get_site() from public;
grant execute on function public.get_site() to anon, authenticated;
