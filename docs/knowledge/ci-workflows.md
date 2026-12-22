# CI workflows

Source of truth: [CI strategy](../development/ci-strategy.md) and `.github/workflows/`.

- **Fast CI / Quality** (`ci-fast.yml`): every PR commit, including drafts. Runs lockfile install, format, lint, typecheck, unit tests and production build.
- **Database CI / Targeted** (`ci-database.yml`): PRs with matching database, Supabase, QA, integration or workflow paths. Includes database lint, billing gates, pgTAP, credit concurrency and generated-types drift. The separate QA harness integration job runs only when its scripts, test files or workflow change; QA hosted replacement runs at release.
- **Full Regression** (`ci-full.yml`): manual only. No PR, label, main push or nightly trigger. Before a Netlify publish, use **Actions → Full Regression → Run workflow** on `main` and verify success for the release SHA. The run includes full Quality, smoke, Database core, all four browser shards (including `journeys`), and the Database aggregate gate. Keep QA recovery enabled for releases; enable optional Windows coverage when needed. Failed shards can upload screenshots for three days.

Before merge, review and require green Fast CI and applicable Database CI. Use the [private-repository budget notes](../development/ci-strategy.md#private-repository-budget) for runner sizing, included usage and the $0 overcharge backstop.

## Local parity commands

```bash
npm run db:start:ci
npm run db:lint
npm run test:db
npm test
npm run build
```

E2E (representative):

```bash
eval "$(npx supabase status -o env)"
export CI=1 E2E_WITH_SUPABASE=1
npx playwright test …
```

See QA runbooks under `docs/qa/` for hosted smoke (human gates).
