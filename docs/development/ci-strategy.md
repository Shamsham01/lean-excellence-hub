# CI strategy

Lean Excellence Hub uses GitHub-hosted runners only. Run targeted checks while developing, then run the full suite on the exact commit being released.

## Before merge: Fast CI and Targeted Database CI

- **Fast CI / Quality** runs on every PR commit, including drafts. It installs from the lockfile, checks formatting, lint and types, runs all unit tests, and builds for production. npm, ESLint and Next.js compiler caches accelerate these same checks; neither dependencies nor build outputs are restored wholesale.
- **Database CI / Targeted** runs when a PR changes the database, Supabase integration, QA tenant or workflow/action paths listed in `ci-database.yml`. It starts local Supabase and runs database lint, billing gate verification, pgTAP, LeanAI credit concurrency, and generated-types drift checks.
- **Database CI / QA harness integration** runs on changes to `scripts/qa-tenant/**`, its two integration specs, or `ci-database.yml`. A migration-only PR runs the Targeted checks, not this harness job. Both QA recovery integrations still run at the release gate by default.
- Review the PR and require Fast CI plus applicable Database CI checks to pass before merge. Full Regression no longer runs on PRs, draft transitions, labels or pushes to `main`. The `full-regression` label no longer triggers anything.

If branch protection is enabled later, only **Fast CI / Quality** should be a universal required check among these workflows. Review the conditional database results on relevant PRs; do not make path-filtered jobs or manual release checks universally required on PRs, where they may never appear. This change does not modify branch protection.

## Before Netlify publish: manual Full Regression

1. Open **Actions → Full Regression → Run workflow**, select `main`, and record the selected commit SHA. A branch dispatch can verify CI changes, but does not replace running the release gate for the `main` commit being published.
2. Leave **Run QA hosted replacement and harness integration on local Supabase** (`run_qa_recovery`) enabled for release verification. Select **Run the Windows QA harness** (`run_windows`) when Windows coverage is needed; it is off by default.
3. Wait for a green run on that SHA before publishing. If the release SHA changes, validate the new SHA. A dispatch does not publish to Netlify or apply hosted migrations.

| Check                                                            | Coverage                                                               |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Detect regression scope                                          | Record and verify the selected ref, commit and optional suites         |
| Full Regression / Quality                                        | Full format, lint, typecheck, unit and production build suite          |
| Full Regression / E2E smoke                                      | Playwright smoke                                                       |
| Full Regression / Database core                                  | Database lint, pgTAP and type drift                                    |
| Full Regression / QA hosted replacement                          | Replacement safety against disposable local Supabase                   |
| Full Regression / QA harness integration                         | Harness and primary-placement reseed against disposable local Supabase |
| Full Regression / E2E platform, workforce, improvement, journeys | Supabase-backed Playwright shards                                      |
| Full Regression / Windows QA harness                             | Optional portability checks                                            |
| Full Regression / Database                                       | Aggregate release gate for all applicable jobs                         |

Each Playwright shard seeds its own Supabase stack and runs with one worker. Platform installs Chromium and WebKit; the others install Chromium. The `journeys` shard combines CookieWorks, AI closure and 5S authoring, retaining all specs without repeating runner setup. Screenshot artifacts are uploaded only on shard failure, when files exist, and retained for three days.

Newer PR commits cancel older runs of the same PR workflow. A new manual Full Regression dispatch cancels an older run on the same ref. The weekly schedule is commented out; enabling it would add an estimated 475–640 runner minutes/month.

## Private-repository budget

The standard Linux hosted runner is 2 vCPU / 8 GB for private repositories versus 4 vCPU / 16 GB for public repositories. Public timings are a baseline, not a private performance guarantee. [GitHub-hosted runner specs](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)

| Plan        | Included compute/month | Standard Linux x64 equivalent | Included artifact storage |
| ----------- | ---------------------- | ----------------------------- | ------------------------- |
| GitHub Free | $12                    | 2,000 min                     | 500 MB                    |
| GitHub Pro  | $18                    | 3,000 min                     | 1 GB                      |

Compute is a shared allowance, not a dedicated LEH runner quota. Standard Linux x64 is $0.006/min; Windows consumes more per minute. Artifact storage is shared with GitHub Packages, and the default free cache allowance is 10 GB per repository. [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

At approximately 118 PRs and three to four manual releases per month, the workflow-only projection is about 2,025–2,135 Linux-equivalent minutes before savings from the new caches, or about 2,735–2,885 with a 35% private-runner slowdown. Free is not guaranteed to fit; the Pro projection is below its allowance before other account usage, Windows runs, or unusual reruns. After switching, measure the first 10 private Fast CI runs and one manual Full Regression, then reassess. Further test-configuration changes are separate work.

Before making the repo private, the owner should verify a **$0 GitHub Actions budget with Stop usage enabled** in the relevant billing scope as the overcharge backstop. An alert alone does not stop spend. The backstop can block CI when included usage runs out; it does not guarantee uninterrupted runs at this volume. [GitHub budgets](https://docs.github.com/en/billing/how-tos/set-up-budgets)

## Bounded local Supabase startup

Database CI and Full Regression use `.github/actions/supabase-local-start`:

1. Each attempt is wrapped in `timeout` (default **8–10 minutes** per attempt).
2. Up to **2** attempts with `npm run db:stop` cleanup between attempts.
3. On failure: prints `supabase status`, matching Docker containers, and recent container logs.
4. `npm run db:stop` always runs at job end (`if: always()`).

### CI-minimal local Supabase services

CI starts Supabase with these services excluded after local validation:

- `studio`
- `realtime`
- `logflare`
- `vector`
- `imgproxy`

**Still required and kept enabled:** Postgres, Kong, GoTrue, PostgREST, Storage API, Mailpit (invitation lifecycle E2E), Edge Runtime (workforce provisioning/import E2E), and other API dependencies.

Local proof on the minimal stack:

- `npm run db:lint` — pass
- `npm run test:db` — 95 pgTAP files / 1460 tests pass

Script entry point: `npm run db:start:ci`.

## Playwright browser caching

`Full Regression / E2E smoke` and each Supabase-backed E2E shard use `.github/actions/playwright-chromium`:

1. Cache `~/.cache/ms-playwright` keyed by `package-lock.json`.
2. Always install Linux system dependencies via `playwright install-deps chromium`.
3. Install browser binaries via `playwright install chromium` (cache hit avoids re-download).

## Hosted safety

All CI database jobs use local Supabase. They do not use hosted Supabase credentials or mutate hosted database, Auth or Storage.
