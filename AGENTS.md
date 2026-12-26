# 打鍵部 (dakenbu) — Project Guide for AI Agents

## Overview
**打鍵部 (`dakenbu.com`)** is a typing-practice & weekly ranking web app for university research labs and engineering teams, with frictionless participant entry, AI-importable custom vocabulary packs, and 1-click Slack / Discord OAuth notifications.

## Tech Stack
- **Frontend**: Vite 8, React 19, TypeScript 7, Tailwind CSS v4
- **Backend**: Hono on Cloudflare Workers (Static Assets + API + Cron Trigger)
- **Database**: Cloudflare D1 (SQLite) + Drizzle ORM (`src/worker/db/schema.ts`, `drizzle/*.sql`)
- **Tests**: Vitest (`vitest.config.ts`, separate from the Cloudflare Vite plugin)

## Directory Layout
- `src/shared/` — Pure shared logic & unit tests:
  - `typing-engine.ts`: Flexible Japanese Romaji (`shi/si/ci`, `tsu/tu`, `chi/ti`, `fu/hu`, context-aware `n/nn`, sokuon `っ`) + alphanumeric passthrough
  - `scoring.ts`: Score formula `round(correctKeys * accuracy^2 * 10)`, grades `S+..D`, JST ISO week/day keys
  - `csv-import.ts`: AI prompt generator & CSV/TSV/Markdown table parser (normalizes kana/full-width, strips stray whitespace in Japanese readings)
  - `presets.ts`: Built-in packs (`日常`, `論文・レポート`, `情報科学・AI`, 300 prompts each)
- `src/worker/` — Hono API (`routes/auth.ts`, `routes/rooms.ts`, `routes/play.ts`, `routes/integrations.ts`), crypto (`lib/crypto.ts`), webhook formatting & SSRF guard (`lib/webhook.ts`), weekly digest Cron (`lib/digest.ts`)
- `src/client/` — React pages & components (`TypingGame.tsx`, `ScoreResult.tsx`, `Navbar.tsx`, `Footer.tsx`, etc.)
- `public/` — Brand icons (`icon-512.png`, `favicon.png`, `apple-touch-icon.png`) and 1280×640 OGP image (`og-image.png`)

## Common Commands
```bash
npm run dev               # Local dev server (Vite + Workers + local D1)
npm run db:migrate:local  # Apply D1 migrations locally
npm run db:migrate:remote # Apply D1 migrations to production D1
npm run typecheck         # TypeScript check
npm test                  # Run Vitest unit tests
npm run build             # Type-check + build Worker & client bundle
npm run deploy:dry-run    # Build and validate without deploying
npm run deploy            # Build + deploy to Cloudflare Workers (dakenbu.com)
```
> Note: On macOS non-login shells, ensure `/opt/homebrew/bin` is in `PATH` if `node`/`npm` is not found.

## Design & UX Guardrails
- For changes to the UI or share cards, follow the [design guide](docs/ui-design.md).
- **Palette (strict)**: Warm kinari `#F7F6F0`, sumi `#202622`, deep pine `#176448`. Keep the Japanese club bulletin / editorial feel.
- **Forbidden styles**: No dark slate/indigo defaults, no gradient text or glowing buttons, no sparkle badges (`✦`), no rainbow icon-card grids, no negative `letter-spacing` on Japanese headings.
- **Typography**: `Zen Kaku Gothic New` (`0` to `0.02em` letter-spacing) for Japanese copy; `JetBrains Mono` for romaji, timers, and leaderboard numbers.
- **Navbar alignment**: Float the `だけんぶ` ruby above `打鍵部` (`position: absolute`) so the emblem, title, and nav buttons share the exact vertical center. Keep scroll shrink hysteresis (`y > 60` shrink, `y <= 12` expand) to prevent height oscillation.
- **Typing flow invariants**:
  - Keep `<TypingGame>` in a fixed JSX tree position when entering/exiting focus mode (do not conditionally unmount/remount it on `isPlaying`).
  - For countdown starts (solo rooms, public courses, endurance, and both kinds of group practice), keep Q1, its reading, romaji, and the next word out of the DOM until timing starts. Keep the same mobile input mounted through the countdown.
  - Reserve space for the playing board while waiting. Keep the title, countdown and first prompt centered at the same position. Allow wrapping and adapt to the on-screen keyboard.
  - Keep the demo and ordered practice previews identical to Q1. Always keep the "次" preview identical to the actual next word (including across shuffle wraparound).
  - Never hijack `Enter` or `Space` when focus is on links, buttons, inputs, or switches.
  - Keep copy concrete and natural Japanese (avoid generic SaaS buzzwords and avoid surfacing internal crypto specs on public LP copy).

## Slack and X link previews

- Every new, renamed or moved browser page must ship with its share card and tests in the same change. Update the card when the page's purpose changes. Only `/` uses the home card. Related pages may explicitly share a suitable image. See [the page checklist](README.md#ページごとの共有カード).
- Register normal pages and room subpages in `src/shared/page-routes.ts`. Use that matcher in both the SPA and the Worker. Map each page to a card in `src/worker/lib/ogp.ts` and supply its copy in `page-cards.json`. Public courses require `og` in `src/shared/challenges.ts`. Published long texts use the manuscript title.
- Cover both trailing-slash forms in `wrangler.jsonc` (`assets.run_worker_first`) and `src/worker/index.ts`. A direct GET without JavaScript must return the page title, description, canonical `og:url`, matching Open Graph and X tags, and a working 1280×640 PNG. Test old URLs that redirect.
- Use only public information. Omit query strings, credentials, room names, participant details and results. Keep temporary invite IDs out of all HTML, use `/live` for their card URL and preserve `no-store`, `no-referrer` and `noindex`.
- Add representative URLs for new dynamic routes and assert the expected title and image in `src/worker/lib/ogp.test.ts`. Run `npm run typecheck` and `npm test -- src/worker/lib/ogp.test.ts`. Inspect new or regenerated images and include them with the change.

## Basic training

- For 「基礎練習」, follow the [lesson rules](docs/training-course.md#基礎練習の教材ルール) and [revision and progress rules](docs/training-revisions.md). Identify the finger, two keys and direction before choosing examples.
- For new keys in 4級〜2級 and regular 初段〜五段 lessons, follow two round trips with an example, then repeat the drill with a different example. Each example must use the same two keys consecutively in either direction. Only 4級〜2級 may use the documented exception at a prompt boundary.
- For 段位, use two pairs per lesson with at least one same-finger movement on each of JIS and US. Keep lesson length stable and add lessons for more practice. Keep 力だめし separate.
- Preserve published lesson IDs, passes and completion marks. Follow the [revision procedure](docs/training-course.md#通常練習を改訂する手順) for content, reading, order or fingering changes. Keep the latest two revisions per lesson in the ledger and just the last completed attempt per learner and lesson in browser progress.
- Run the [curriculum and browser checks](docs/training-course.md#確認する) for lesson changes. Verify the actual transitions and examples as well as totals. When a three-way audit is requested, have each reviewer assess the same material independently and recheck the final revision after fixes.

## Long-text typing manuscripts

- For 「長文打ち」 topics, additions and revisions, follow [the manuscript workflow](data/practice/README.md). Start with the reader, the question each passage answers and sources for the key claims.
- Choose one to three suitable levels per topic from 教養編, 学部編 and 専門編, unless the user specifies the audience. Each passage stands alone and answers a distinct question. Any single level is valid.
- Keep drafts and review notes in `data/practice-drafts/`. Every JSON file directly under `data/practice/` enters the public catalog and supplies a page title. Preserve published IDs.
- Check drafts with `npm run practice:check -- <file>...` and generate each review prompt with `npm run --silent practice:review -- <file>`. Verify the sources, Japanese, readings and typing experience separately. Report any checks still outstanding. A generated prompt alone does not constitute a review.

## Official X video posts

- For video posts to the official 打鍵部 X account (`@dakenbu`), previews, or delivery checks, use `$dakenbu-x-post` (`~/.codex/skills/dakenbu-x-post/SKILL.md`). Use the existing API workflow without redeploying.
- Publish only on an explicit posting request. Preserve the selected copy and video revision. If either is unclear, ask even when only one candidate exists. Use the current checkout. If the skill or CLI is missing, stop.
- Never retry automatically. If delivery is uncertain, ask the operator to compare the operations history and official X account. Wait for confirmation of non-delivery and an explicit retry request. Never bypass duplicate or budget checks.

## Security & Operations Rules
- **Secrets**: `.dev.vars` is gitignored. Never commit, log, or print secret values.
- **Production encryption key**: Never overwrite or rotate `WEBHOOK_ENCRYPTION_KEY` in Cloudflare Secrets. It encrypts stored webhook URLs and is also the server-side pepper for new password and room passcode hashes. Rotation requires webhook migration and password/passcode resets. When adding new OAuth secrets, upload only the new keys.
- **Production env guard**: `src/worker/lib/env.ts` must throw if `SESSION_SECRET` or `WEBHOOK_ENCRYPTION_KEY` is missing/`< 16` chars in production (dev fallback is strictly for `localhost` / `127.0.0.1`).
- **SSRF guard**: Keep strict webhook URL allowlist (`hooks.slack.com/services/`, `discord.com/api/webhooks/`) in `src/worker/lib/webhook.ts`.
- **Verification**: Run `npm run typecheck`, `npm test`, and `npm run build` before committing or deploying.

## Production release order

**Verify → commit → push → confirm remote revisions → deploy.** A commit or push alone does not authorize a production release.

1. Check every repository included in the build separately and follow its `AGENTS.md` where present. Stop if you cannot confirm that all components and configuration required for the deployment target are present.
2. Verify the changes, commit by feature with tests, and push each changed repository to its release branch (default `main`). Preserve unrelated work. Use a separate clean checkout if necessary.
3. Before production D1 migrations or deployment, require empty `git status --porcelain --untracked-files=all` output in every release checkout. Compare each `git rev-parse HEAD` with the live SHA from `git ls-remote --exit-code origin refs/heads/main` (substitute the release branch if different). Stop on any error, mismatch or failed required CI check. Never deploy first and commit or push later.
4. Rebuild from those exact revisions with production settings. Run verification and `npm run deploy:dry-run`. Check the target, pending migrations and changes against production. Skip deployment if nothing needs to change. Never reuse an unverified prebuilt bundle.
5. Recheck revisions and clean status immediately before release. After deployment, verify production including the demo and report the Git SHAs and Cloudflare version ID.
