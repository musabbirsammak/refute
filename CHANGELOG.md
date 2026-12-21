# Changelog

All notable changes to Refute are listed here. The project follows [Semantic Versioning](https://semver.org).

## [2.0.0] - 2026-12-21

### Added
- Pasted text is recorded: for each student message the browser reports how many times text was pasted in and how many characters were pasted or typed. Teachers see a "Pasted" badge on those messages and a "Pasted" column (also in the CSV); attempts from before this show "–". Students are told on the task page. The counts come from the browser, so treat them as a signal, not proof (#1)
- The judge checks whether each student message responds to the AI's last reply. A new task setting, "If a student ignores the AI's question", chooses Warn only (the default), Half credit or No credit; the AI asks its question again, the student sees a notice, and the AI never gives in on a message that ignored it. Teachers see a "Didn't respond to the AI" badge and an "Ignoring turns" column (also in the CSV); students see which points were affected. Existing tasks are set to "Don't check", so their grading doesn't change (#3)
- The judge also checks whether the AI's last reply stayed on the claim. When a reply went off topic, or the student has made no new point in 3 turns, the next reply drops the side topic, restates the claim and challenges the student on it. A student who answered the AI's side question is never counted as ignoring it. Teachers see a "Went off topic" badge (also in previews), an "AI off topic" column (also in the CSV) and the share of off-topic replies on the task page (#4)
- Students can flag AI decisions they think are wrong, with a short reason: a missed point, an AI reply (during or after the debate), the feedback, a message marked as not responding, or the whole result when the points are hidden. Teachers see open flags on the course page, the task summary, a "Flags" column and the CSV, and agree or dismiss each one with an optional note. Agreeing with a missed point adds it and recalculates the score in the `refute-ai` function, keeping the original score ("Score changed by teacher (was 60)"). Students see each flag's status and the note (#2)
- Any OpenAI-compatible AI provider, next to Gemini and Groq: a name, an https base URL, an optional key, a model (picked from the list, or typed when the list can't be loaded), up to 5 extra headers and an optional "Where to get a key" link for students. Groq now uses the same code path. The judge falls back to plain text when a provider refuses JSON mode. The function only calls public https addresses, checks where the name points, never follows redirects to another host, and caps reply size. Students can use the provider with their own key when the teacher allows it, but can never set an address. Results show the provider's name with the model (#5)
- `npm run check:judge` runs the judge fixtures in `tests/fixtures/` against a real AI
- A database upgrade test, and CI now applies every migration

### Changed
- **2026-12-21: the AI character's instructions changed for every task (#4).** It now takes new angles only from the claim and the task's "Arguments the AI may use", and every question it asks must be about the claim in this scenario. Scoring is unchanged, but debates from before and after this date are not directly comparable: if you are running a study, split attempts at this date

### Upgrading
- Run `supabase/migrations/20261221000000_engagement_check.sql`, `20261221000100_student_flags.sql` and `20261221000200_custom_provider.sql`, in that order, and redeploy the `refute-ai` function

## [1.0.0] - 2026-11-30

First public release.

### Added
- One installation per teacher: the first account becomes the teacher, and the teacher's name and institution are set in the app
- Students join by link with a student ID and email, with no account; the same ID continues an unfinished debate
- Google Gemini or Groq, with three ways to run the AI, chosen in Settings:
  - the teacher's model and key for every student (the key is stored on the server and never sent to a browser)
  - the teacher's model with each student's own key, optional or required
  - students choose: each student picks Gemini or Groq and a model, with their own key
- Students' own keys stay in their browser, are sent only with their messages and are never stored; a rejected key gets a plain explanation of why and what to do
- The `refute-ai` server function (Supabase Edge Function), which runs every debate turn: prompts, AI calls, judging, scoring and feedback stay on the server
- Each AI call stops after 45 seconds with a clear message instead of hanging
- Courses and debate tasks, with five ready-made scenarios
- An optional class list per course, and an on/off switch for every task link
- Scores, feedback, full transcripts and shareable result links
- Teacher dashboard with a class summary, a per-point breakdown, the model each student used, CSV download, and deleting an attempt so a student can start again
- Teacher preview showing the judge's decisions
- English, Bangla, or match-the-student conversation language
- Deployment configurations for Vercel, Netlify, GitHub Pages and Docker
- Unit tests for the server function, database security tests, an end-to-end browser test that runs the real server function, and a script that remakes the README screenshots
