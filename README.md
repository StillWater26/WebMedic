# WebMedic

WebMedic investigates a seeded mobile checkout defect in a [demo store](https://github.com/StillWater26/webmedic-target-demo). Chat intercepts the tap intended for Checkout. The goal is to keep both controls usable and give a reviewer evidence for each decision.

## Try the dashboard

Use Node 24.24 and npm 11. From the repository root run

    npm ci
    npx playwright install chromium
    npm run fixture

In a second terminal run

    npx vite --config apps/dashboard/vite.config.ts

Open http://127.0.0.1:5174 and start a run. Follow its ID through Verification and the Morning Report. Fixture mode uses synthetic screenshots and simulated checks. The separate UI preview at http://127.0.0.1:5174/?fixture=dashboard uses sample data.

## How the worker decides

1. The API queues a run in SQLite. Omega schedules checkout cycles on Linux.
2. Playwright reproduces the obstruction on mobile and checks desktop behavior.
3. A durable reservation guards the repair attempt. The optional Tirion adapter receives an isolated copy of style.css.
4. The verifier checks the Git revision, both controls at two viewport sizes, the build and cart persistence.
5. Draft publication is disabled by default. With publication disabled, the worker can still check for an existing analysis of the exact candidate. It never publishes to trigger an analysis. A passing Sonar gate must belong to the candidate revision.
6. The dashboard reads saved events, evidence and reports. Missing evidence cannot establish a verified repair.

## Run the checks

    npm run check:merged
    npx tsc -p apps/dashboard
    npx vite build --config apps/dashboard/vite.config.ts

Set WEBMEDIC_TEST_P2=1 to include the compatibility test. The offline smoke uses a local control and simulated checkout transport and Docker lifecycle. Browser regression tests need the three disposable targets described in tests/verification.test.ts.

## Live rehearsal

See the [worker guide](apps/worker/HANDOFF.md) for Omega setup, recovery and export. Use a separate database and runs directory for rehearsals. Keep publishing and retries disabled. Do not commit credentials.

The optional Linux provider requires an absolute TIRION_BIN, a running network-disabled Ollama container named webmedic-ollama and a preloaded tool-capable model named by WEBMEDIC_OLLAMA_MODEL (name:tag). Confirm local access before setting WEBMEDIC_FREE_ACCESS_CONFIRMED=true. No provider is enabled by default. One reserved local Tirion invocation can take up to four model steps. The worker does not automatically repeat a reserved invocation. Validate Docker, model execution and exact-revision analysis before a qualifying shift.

An accelerated Omega test, a synthetic CSS edit and a fixture are test evidence only. A qualifying six-hour run requires its own continuous log.
