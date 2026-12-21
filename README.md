# Refute

[![CI](https://github.com/musabbirsammak/refute-personal/actions/workflows/ci.yml/badge.svg)](https://github.com/musabbirsammak/refute-personal/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/github/package-json/v/musabbirsammak/refute-personal)](CHANGELOG.md)

**Students learn by arguing an AI out of its mistakes.**

You write a flawed claim, such as "a huge online poll represents the whole country", the character who believes it, and the points a student must make to refute it. You share a link. Each student enters their student ID and email, and the AI defends the claim politely and stubbornly. After every message a hidden judge checks which points the student has properly explained, and the AI gives in only when every required point has been made. Students get a score and feedback. You see every argument and which concepts the class keeps missing.

Refute is free, open-source software for individual teachers. You run your own copy, on your own free Supabase project, with your own AI key, or your students use their own free keys. Students don't need accounts, and they never see your key, the points to make or the correct answer.

**Live:** [refute-personal.vercel.app](https://refute-personal.vercel.app)

![A student debating the AI](docs/screenshots/debate.png)

| Your dashboard | A student's result |
|---|---|
| ![Teacher dashboard: class summary, points made and every result](docs/screenshots/teacher-dashboard.png) | ![Student result: score, points made and written feedback](docs/screenshots/result.png) |

| Choosing which AI students use | A student adding their own key |
|---|---|
| ![Settings: provider, model and the three modes](docs/screenshots/settings.png) | ![Student key panel: provider, key and model](docs/screenshots/student-key.png) |

## Features

**For you, the teacher**
- Courses, with any number of debate tasks in each
- Five ready-made scenarios (sampling bias, misreading p-values, correlation vs causation, survivorship bias, the gambler's fallacy), or write your own for any subject
- Google Gemini, Groq, or any OpenAI-compatible API (OpenAI, OpenRouter, Mistral, DeepSeek, your university's or your own server), with three ways to run the AI:
  - **Your model and key:** every student argues with the same AI, on your key
  - **Your model, students' keys:** the same AI for everyone, but each student uses their own free key, so your limits aren't shared
  - **Students choose:** each student picks Gemini or Groq (or your other provider, if you allow it) and a model, with their own key
- Control how stubborn the AI is, the conversation language (English, Bangla or the student's language), the message limit, retries, and whether students see the points afterwards
- An optional class list per course: only those student IDs can join
- A switch on every task link: turn it off when the class is done
- A preview that shows what the hidden judge decides after each message
- A class summary, which points students made or missed, every conversation, the model each student used, and a CSV download

**For students**
- Open the link, type a student ID and email, and argue: no account needed. If you ask, they paste a free AI key once
- Progress is saved after every message. Closed the page? Open the link again and enter the same ID to continue
- A scored result with written feedback, on a phone or a computer

---

## How it works

```
Student's browser ──► refute-ai server function ──► Gemini, Groq or an OpenAI-compatible API
        │                    │  (your key, your prompts,
        │                    │   judging and scoring)
        └──────────────► Supabase database ◄──┘
```

- The website is static files: host it anywhere for free.
- **Supabase** stores your courses, tasks and results, and signs you in. Students don't sign in.
- **The `refute-ai` server function** (a Supabase Edge Function) runs every debate turn: it builds the prompts, calls the AI with your key, judges the student's points, scores the result and saves it. Your key, the points and the correct explanation never leave the server.

## Setting up your copy

You need [Node.js](https://nodejs.org) 18.17 or newer, a free [Supabase](https://supabase.com) account, and a free API key from [Google AI Studio](https://aistudio.google.com/apikey) or [GroqCloud](https://console.groq.com/keys). It takes about 20 minutes. Refute has no npm dependencies.

### 1. Create the database

1. Create a project at [supabase.com](https://supabase.com). Pick the region closest to your students.
2. Open **SQL Editor → New query**. For each file in `supabase/migrations/`, oldest first (the file names start with the date), paste its contents and press **Run**. Each file is safe to run again.

### 2. Deploy the AI function

In the Supabase dashboard:

1. Open **Edge Functions → Deploy a new function → Via editor**.
2. Name it exactly `refute-ai`.
3. Replace the example code with the contents of `supabase/functions/refute-ai/index.ts`, and press **Deploy**.
4. Open the function's settings and switch off **Enforce JWT verification** (sometimes called "Verify JWT"), then save. The function checks access itself; students don't have accounts, so this check must be off.

With the [Supabase CLI](https://supabase.com/docs/guides/cli) you can instead run:

```bash
supabase link
supabase db push
supabase functions deploy refute-ai --no-verify-jwt
```

If the app later says the server is "missing its Supabase settings", open **Edge Functions → Secrets** and add a secret named `REFUTE_SERVICE_KEY` holding your project's secret key (Project Settings → API Keys).

### 3. Configure and put the website online

Copy `.env.example` to `.env` and fill in:

| Variable | Required | What it is |
|---|---|---|
| `SUPABASE_URL` | Yes | Project Settings → Data API → Project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Yes | Project Settings → API Keys → publishable key (`sb_publishable_...`). Older projects can set `SUPABASE_ANON_KEY`. Never a secret key: the build refuses it. |
| `REFUTE_APP_NAME` | No | Rename the app. Default `Refute`. |
| `REFUTE_SOURCE_URL` | No | Link to the source code you run, in the footer. |

Then deploy. `npm run build` writes the site to `dist/`, and ready-made configurations are included:

- **Vercel:** import the repository, add the variables above, and deploy. `vercel.json` sets the build.
- **Netlify:** import the repository and add the variables. `netlify.toml` sets the build.
- **GitHub Pages:** Settings → Pages → Source: GitHub Actions, then add the variables under Settings → Secrets and variables → Actions → Variables. The workflow in `.github/workflows/deploy-pages.yml` publishes on every push to `main`.
- **Docker:** `cp .env.example .env`, fill it in, then `docker compose up -d`. Put HTTPS in front of it.
- **On your own computer:** `npm run dev`, then open http://127.0.0.1:8000.

### 4. Tell Supabase your site's address

In Supabase, open **Authentication → URL Configuration**. Set **Site URL** to your site's address and add it to **Redirect URLs**.

### 5. Create your teacher account

Open your site and press **Set up Refute**. The first account created becomes the teacher; any account made after it gets no access.

Supabase sends a confirmation email. Its built-in email service only delivers to the people on your Supabase account, so either sign up with the same email as your Supabase account, or switch off **Confirm email** first (Authentication → Sign In / Providers → Email). Once your account exists, you can also switch off **Allow new users to sign up** there.

### 6. Set your AI key and model

Open **Settings**, choose Google Gemini or Groq, paste your key, press **Load models**, pick a model and press **Save AI settings**. Refute checks that the key and model work before saving. The key is stored on the server: even you can't read it back from the website, only replace it. To use another provider, see [Using another AI provider](#using-another-ai-provider).

Then choose **Which AI students use**: your model and key, your model with students' own keys, or students choose (see [Students' own keys](#students-own-keys)).

## Running a class

1. **Courses → New course.** Optionally paste your students' IDs into the course's **class list**.
2. **New task.** Start from a scenario, edit it, and press **Create and try it** to argue with it once yourself.
3. **Copy the student link** from the task page and share it in class.
4. Watch results arrive on the task page. Press **View** to read a conversation, or **Download CSV** for grading.
5. **Switch the link off** when the class is done.

### When students ignore the AI's question

Some students don't debate: they send the expected points one after another, whatever the AI asked. After every message the judge also checks whether the message responded to the AI's last reply. Each task's **If a student ignores the AI's question** setting decides what happens then:

- **Warn only** (the default for new tasks): the AI points out, in character, that the student didn't answer and asks again, and the student sees a short notice. Points count in full.
- **Half credit**: as above, and points first made in such a turn count at half weight.
- **No credit**: as above, and such points don't count until the student makes them again in a message that responds to the AI.
- **Don't check**: tasks made before this setting existed. No notice and no effect on the score.

With any of the first three, the AI never gives in on a message that ignored it; it gives in on the next one that responds. You see a "Didn't respond to the AI" badge on those messages and an "Ignoring turns" column in the results and the CSV, whatever the setting. The judge is told to be lenient, and a judge error never counts against a student.

### Keeping the AI on the claim

The character only argues from the claim and the task's **Arguments the AI may use**, and its questions must be about the claim. The judge also checks each AI reply: when one goes off topic, or a student has made no new point in three messages, the next reply drops the side topic, restates the claim and challenges the student on it. A student who answered the AI's side question is never counted as ignoring it. Off-topic replies get a "Went off topic" badge (in previews too), and the task page shows what share of replies went off topic. If that number is high, edit the character or its arguments and try the task again.

### When a student thinks the AI got it wrong

Students can flag an AI decision with a short reason (10 to 500 characters): a point marked as missed ("I made this point"), any AI reply, during or after the debate ("This reply was wrong or unfair"), the feedback, a message marked as not responding to the AI, or, when you hide the points, the result as a whole. One flag per item and at most 10 per attempt; previews and switched-off tasks take none.

Open flags show on the course page, in the task summary, in a **Flags** column and in the CSV. On a result, each flag sits next to what it is about, with **Agree** and **Dismiss** and an optional note. Agreeing that a point was made adds it and recalculates the score on the server; the result then says "Score changed by teacher (was 60)", and the outcome and the AI's feedback stay as they were. Agreeing with any other kind of flag records your decision without changing the score. The student sees each flag's status and your note on their result link.

## Updating your copy

When you update to a newer version of Refute, run any new files in `supabase/migrations/` (in date order, in the SQL Editor or with `supabase db push`), and redeploy the `refute-ai` function with the new `supabase/functions/refute-ai/index.ts`. Do both: the new function expects the new database columns. New migrations never change existing results.

## Protecting your AI key

Unless students use their own keys, every student uses yours, so its free limits are shared by the whole class. Refute limits how it can be used:

- The key never leaves the server, so nobody can copy it.
- The server function only runs debate turns for real attempts on open tasks. It can't be used as a general chatbot.
- Each attempt is capped at the task's message limit, and each message at 2,000 characters.
- With a **class list**, made-up student IDs are refused.
- When a task's **link is switched off**, nobody can start or continue it.

Each student message uses two AI requests (the judge and the reply), plus one for the feedback at the end. Check your provider's per-minute and per-day limits; for a whole class at once, a paid key may be needed.

### Students' own keys

For a large class on free keys, let students use their own. Each student pastes a free key (same provider and model you chose) under the chat. It stays in the student's browser, is sent only with their messages, and is never stored on the server.

- **Optional (default):** students may add their own key; anyone who doesn't uses yours.
- **Required:** in **Settings**, tick **Students must use their own key**. Students can't send a message until they add one, and your key is used only for your own previews.
- **Students choose:** in **Settings → Which AI students use**, pick **Students choose**. Each student picks Gemini or Groq, pastes their own free key, checks it and picks a model. Your key is used only for your previews, and the results show the model each student used. (The judge uses the student's model too, so scores are less comparable than with one model for everyone.) If you use another provider, you can also tick **Allow students to use [its name] with their own key**.

## Using another AI provider

Most AI providers accept the OpenAI chat-completions format, so in **Settings** you can choose **Another provider** and fill in:

| Field | Example | Notes |
|---|---|---|
| Name | `OpenRouter` | Shown to you and your students (up to 40 characters) |
| Base URL | `https://openrouter.ai/api/v1` | Must be `https://`. Refute adds `/chat/completions` and `/models` |
| API key | `sk-or-…` | Optional, for servers without a key. Stored on the server only |
| Model | `meta-llama/llama-3.3-70b-instruct:free` | Pick from the list, or type it if the list can't be loaded |
| Extra headers | `HTTP-Referer: https://your-site.example` | Optional, up to 5. Some providers ask for these |
| Where students get a key | `https://openrouter.ai/keys` | Optional, shown to students who need their own key |

Refute sends one short test message before saving, as it does for Gemini and Groq. If the provider doesn't support JSON mode, the judge is asked again without it, and still works.

**Example 1: a free model on OpenRouter.** Create a key at openrouter.ai/keys. Name `OpenRouter`, base URL `https://openrouter.ai/api/v1`, your key, then **Load models** and pick a model whose name ends in `:free`. If OpenRouter asks you to identify your app, add an extra header such as `HTTP-Referer: https://your-site.example`.

**Example 2: OpenAI.** Name `OpenAI`, base URL `https://api.openai.com/v1`, a key from platform.openai.com, then **Load models** and pick a small, fast chat model. Other providers work the same way, for example Mistral (`https://api.mistral.ai/v1`), DeepSeek (`https://api.deepseek.com/v1`) or Together (`https://api.together.xyz/v1`). Check your provider's documentation for its current base URL.

**Example 3: a server you run.** vLLM, LiteLLM and Ollama all offer an OpenAI-compatible address, usually ending in `/v1`. Give it a public **https** address (for example behind a reverse proxy with a certificate), enter that as the base URL, and tick **This server needs no key** if it has none. If the model list doesn't load, type the model's name.

The `refute-ai` function runs on Supabase's servers, not on your computer, so it can't reach `localhost`, an address on your home or university network, or a plain `http://` address. Ollama on your laptop won't work unless you give it a public https address.

For your safety, the function calls only `https://` addresses with no user name or password in them, refuses private, loopback and link-local addresses (it looks the name up and checks the address it points to), never follows a redirect to a different host, stops each call after 45 seconds and refuses very large replies. Only you, signed in as the teacher, can save or change the address, and students can never send one. The key is never sent back to a browser: Settings shows only its last 4 characters. Each student's result shows the provider's name with the model, for example "OpenRouter · llama-3.3-70b", also in the CSV.

## What students can and can't see

- Students see the task's instructions, the character and the conversation. The points to make appear only after the debate, and only if you allow it. The correct explanation is never shown, except in the feedback.
- Scores are calculated on the server, so they can't be faked from the browser. That includes a score you change by agreeing with a student's flag.
- A student's flags (their reasons, your decision and your note) are shown on their result link.
- There are no student accounts. Anyone who types a student's ID can continue that student's unfinished debate, and the result link works for anyone who has it. This is meant for class use, where you can see who is doing what.

## Limits of the free services

- **Supabase free plan:** about 500 MB of database (tens of thousands of debates). A free project pauses after a week without activity. The data is kept, and you resume it from the dashboard. Check [supabase.com/pricing](https://supabase.com/pricing) for current numbers.
- **Free AI keys:** limited requests per minute and per day, shared by your students unless they use their own keys. When a limit is hit, the student sees a message and presses Retry; nothing is lost.
- **Gemini's free tier isn't available on every Google account:** some accounts, often university ones, get "free tier is not available for this project". Use a personal Gmail account, or Groq (free, no card).

## Customising

| What | Where |
|---|---|
| Ready-made scenarios | `js/templates.js` |
| How the AI argues, judges and writes feedback | the prompts in `supabase/functions/refute-ai/index.ts` (redeploy the function after changing them) |
| Colours and fonts | the variables at the top of `css/style.css` |

## Project structure

```
index.html                        page shell
css/style.css                     all styling
js/app.js                         routing and sign-in
js/session.js                     who is signed in; the site's name
js/db.js                          all database calls
js/ai.js                          calls to the refute-ai server function
js/views/                         screens
js/templates.js                   ready-made scenarios
supabase/migrations/              database schema, security rules, public functions
supabase/functions/refute-ai/     the server function that runs debates
supabase/tests/                   database security and upgrade tests
tests/fixtures/                   debates with the judge decisions they should get
                                  (npm run check:judge tries them on a real AI)
scripts/                          config generator, build and local server
tests/unit/                       server function and config tests (npm test)
tests/e2e/                        browser test with a fake Supabase and a fake AI;
                                  screenshots.py remakes the README screenshots
```

## Contributing

Contributions are welcome, especially new scenarios, translations and accessibility improvements. See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Musabbir Hasan Sammak
