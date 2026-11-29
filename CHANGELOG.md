# Changelog

All notable changes to Refute are listed here. The project follows [Semantic Versioning](https://semver.org).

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
