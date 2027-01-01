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

## Coordinated development

- For a development request in ChatGPT Desktop, use [`$dakenbu-dev`](.agents/skills/dakenbu-dev/SKILL.md). Claude Code coordinates one independently testable change at a time. Codex implements and verifies it. For a review-only request, use [`$dakenbu-audit`](.agents/skills/dakenbu-audit/SKILL.md) and leave the product unchanged.
- Respect the requested stopping point. Questions, planning, content production and release operations keep their existing scope. A task assigned to a builder or reviewer ends with that role's report. Never start another workflow from within that role.
- When defining or changing behavior, identify shared state, required outcomes and forbidden actions. Show the user a [specification flowchart](docs/specification-flow.md) before settling the requirements and guarantees. Before implementation, map branches and guarantee IDs to expected results, existing tests and gaps in a short table. Share the diagram and table with the coordinator, implementer and reviewers. Changes that leave behavior intact, such as copy edits, can skip both.
- Before implementation or a standalone audit, show the user the [conditions, expected outcomes, exclusions and stopping criteria](.agents/skills/dakenbu-audit/SKILL.md#保証範囲を決める). Include ordinary use and natural transitions. Proceed when the request and specifications are clear. Ask about ambiguity or expansion. Keep these criteria consistent across the brief, reviews, fixes and rechecks.
- For each protected request, including lookups and retries, the server must verify the caller, the target and the caller's permission to perform that action on that target. If any check fails or is inconclusive, deny the action and return no protected data.
- Stop only the operations that depend on an unverified prerequisite. Never treat an uncertain outcome as success. Use a read-only check of the caller's original operation at the authoritative source. If no safe check is available, leave the outcome unconfirmed. Allow retries only when they cannot duplicate records or notifications. Protect records, input and access rights, and make the UI reflect what is known. Do not require exhaustive combinations of unrelated failures.
- Preserve each verdict. Apply the [same criteria](.agents/skills/dakenbu-audit/SKILL.md#指摘を仕分ける) to review findings and issues found during testing. Check the guarantee, conditions, path and impact. Flag every confirmed breach for repair, even if rare or reported by one reviewer. Report concrete risks to data, access or privacy promptly, including those outside scope.
- When guarantees hold, record concrete inconveniences as optional improvements and harmless differences as notes. Neither alone triggers repairs, further investigation or re-audits. After required checks and reviews, stop unless new evidence or an unresolved decision warrants follow-up. Spare time and Persistent mode do not expand scope.
- Within one assignment, group confirmed violations by cause and test the fixes across all affected paths. If a review after a fix confirms that the same root cause still breaks a guarantee, even on a different path, pause individual fixes. The coordinator must [revisit the principles, agreed scope of guarantees and implementation design](.agents/skills/dakenbu-dev/SKILL.md#3-独立監査と次の判断) before repairs resume.
- For the initial candidate and each consolidated revision, run all required checks and freeze the complete change from the original baseline under the current agreed guarantees.
- Give every part of the same frozen material to three independent, read-only sessions (Claude Code Opus 5.6 high, agy Gemini Neon high, Codex GPT-6.3 Astra xhigh). Report incomplete reviews as such. Track actual tests separately from review verdicts. Neither authorizes a release.

## Commits

- Make a separate commit for each independently testable feature or fix, even when a single request covers several. Include the corresponding tests and documentation in the same commit.
- Before pushing, check the outgoing commits for unrelated changes and keep the feature commits separate.

## Efficient investigation and logging

- Batch independent searches and file reads. Start with `rg` and relevant excerpts, widen the search as needed, and reuse findings for unchanged files.
- Run all required checks and requested reviews in full. For verbose commands, summarize successful output locally. Preserve each command's exit status, relevant warnings, and enough surrounding context to diagnose failures.
- For long-running jobs, wait for completion or space out progress checks. Read only new log lines when checking progress.

## Design & UX Guardrails
- For changes to the UI or share cards, follow the [design guide](docs/ui-design.md).
- For operations whose outcome can be uncertain, apply the [outcome verification rules](docs/specification-flow.md#結果が分からないときは先に確認する) when defining behavior, implementing it, and reviewing the evidence. Include the applicable [recovery checks](docs/specification-flow.md#実装と監査で確かめること) in the test plan.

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

## Video production

- For 打鍵部 video proposals, storyboards, production and revisions, use the project skill [`$dakenbu-video`](.agents/skills/dakenbu-video/SKILL.md) and the [video production guide](docs/video-production.md). Preparing a video, post and reply does not authorize publishing.

## Official X video posts

- For video posts to the official 打鍵部 X account (`@dakenbu`), previews, or delivery checks, use `$dakenbu-x-post` (`~/.codex/skills/dakenbu-x-post/SKILL.md`). Use the existing API workflow without redeploying.
- When a link reply is requested, prepare it before posting the video. Follow 「公式アカウント自身の投稿に返信する」 in the operator CLI's README as soon as the parent post is confirmed. A reply-only request must never republish the video.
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
