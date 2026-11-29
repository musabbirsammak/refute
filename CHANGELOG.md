# Changelog

All notable changes to Refute are listed here. The project follows [Semantic Versioning](https://semver.org).

## [1.1.0] - 2026-11-22

### Added
- "Students choose" mode: each student uses their own key with Gemini or Groq and a model they pick; the teacher's key is used only for previews
- Students can use their own AI key (same provider and model as the teacher's), optionally or as required by the teacher; the key stays in the student's browser and is never stored
- When a student's own key is rejected, the message says why (invalid, expired, API not switched on, or account not allowed) and what to do
- Each AI call stops after 45 seconds with a clear message instead of running until the server stops it

### Fixed
- Deleting a task after visiting its course page also asked, again and again, to delete the course (click handlers from earlier pages piled up)
- Confirming the teacher's email now makes that account the teacher; signing in also claims an unclaimed site
- Saving "Your details" failed on Supabase ("UPDATE requires a WHERE clause")
- The server function couldn't read an attempt back after saving a turn ("permission denied for function get_attempt_public")

## [1.0.0] - 2026-11-22

First public release.

### Added
- One installation per teacher: the first account becomes the teacher, and the teacher's name and institution are set in the app
- Students join by link with a student ID and email, with no account; the same ID continues an unfinished debate
- The teacher's AI provider (Google Gemini or Groq), model and key, set once in Settings and used by every student; the key is stored on the server and never sent to a browser
- The `refute-ai` server function (Supabase Edge Function), which runs every debate turn: prompts, AI calls, judging, scoring and feedback stay on the server
- Courses and debate tasks, with five ready-made scenarios
- An optional class list per course, and an on/off switch for every task link
- Scores, feedback, full transcripts and shareable result links
- Teacher dashboard with a class summary, a per-point breakdown, CSV download, and deleting an attempt so a student can start again
- Teacher preview showing the judge's decisions
- English, Bangla, or match-the-student conversation language
- Deployment configurations for Vercel, Netlify, GitHub Pages and Docker
- Unit tests for the server function, database security tests, and an end-to-end browser test that runs the real server function
