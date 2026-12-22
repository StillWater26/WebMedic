# WebMedic

WebMedic aims to reproduce website problems, propose a change through Tirion and give developers a verified pull request with evidence. The first case is a shopping cart where a floating chat button covers Checkout on mobile.

**Working now** — Run the local UX diagnosis below. It uses Playwright and Zod, needs no account and leaves the website unchanged. It tests the centre point of a specific control. A clear point alone does not prove that checkout works.

**Next milestone** — In a disposable copy of an external demo repository, reproduce the obstruction, fix it through Tirion, verify both controls and open one reviewable PR. Omega orchestration, durable state, external repairs, reporting and the dashboard are planned. Empty directories reserve their locations.

## Run the first diagnosis

Use Node 24.24.0 (see .nvmrc) and npm 11. Run from the repository root.

```bash
npm ci
npx playwright install chromium
npm run check
node scripts/diagnose.ts
```

The last command starts a temporary Vite server, visits the first product, adds it to the cart, reloads and examines Checkout at two sizes. It prints JSON and closes the browser and server. Look in the printed directory under `runs/<runId>/` for checks.json, issues.json and screenshots.

| Viewport | Expected receiver | Result |
| --- | --- | --- |
| 390 × 844 | #chat | One high-severity UX issue |
| 1440 × 900 | #checkout | No obstruction |

A successful diagnosis can find issues. Navigation failures must surface as errors. Use `npm run dev` for manual inspection and `npm run baseline` to reproduce the original defect. The baseline expects a broken mobile layout. Use separate, positive acceptance tests on repaired code.

For a running copy of the same demo, use `node scripts/diagnose.ts http://127.0.0.1:5173/`. Another storefront needs its own [journey](scripts/checkout.ts). Use synthetic data on test stores only. See [UX notes](UX-AGENT.md) and [shared issue fixture](packages/contracts/fixtures/checkout.json).

## Repository map

```text
apps/
  worker/src/          Omega workflows, scheduling, retries and recovery
  api/src/             Express endpoints and event stream
  dashboard/src/       React run controls and evidence viewer
packages/
  contracts/           Zod schemas, inferred types and fixtures
  agents/
    ux/                Checkout obstruction diagnosis
    repair/            Issue to scoped repair instructions
    verification/      Acceptance tests and regression decisions
    reporting/         Markdown morning report
  adapters/
    playwright/        DOM measurements and browser evidence
    tirion/            Coding CLI and usage receipts
    github/            Branches and draft pull requests
    sonar/             Analysis and quality gate lookup
  storage/             SQLite migrations, events and checkpoints
  workspace/           Disposable clones and app processes
  issues/              Deduplication, priority and queue state
  budget/              Call limits and usage ledger
demo/                  Internal React test fixture
scripts/               Local runners and demo journeys
tests/                 Contract and integration tests
runs/                  Generated evidence, ignored by Git
```

Keep the internal demo for repeatable tests. Configure the external target through Project.repo, baseBranch, runnerProfile and allowedPaths. Derive its local URL from the runner. Never direct the repair agent at WebMedic itself.

## Planned runtime

```mermaid
flowchart TD
  UI[Dashboard] --> API[Express API]
  API --> DB[(SQLite)]
  DB --> W[Omega worker]
  W --> X[Isolated target and app runner]
  X --> D[UX diagnosis]
  D --> Q[Issue queue]
  Q --> B{Budget available?}
  B -->|Yes| R[Repair agent and Tirion]
  R --> V{Local verification}
  V -->|Retry within limit| Q
  V -->|Pass| P[Draft GitHub PR]
  P --> G{Sonar gate on candidate}
  G -->|Pass| A[Ready for human review]
  G -->|Fail or unknown| H[Hold for review]
  V -->|Exhausted| H
  B -->|No| H
  A --> M[Morning report]
  H --> M
  M --> DB
```

The worker owns execution even when the browser closes. Every step persists progress. The report reads all outcomes, including clean runs. The API can later expose POST /runs, GET /runs/:id, GET /runs/:id/events and GET /runs/:id/report. A CLI should be able to launch the same workflow first.

## Parallel build plan

An arrow means the upstream task supplies something the downstream task needs to finish. Start A, B and C together. Pick up any unclaimed task when its inputs are ready. Use fixtures to start dependent work early.

```mermaid
flowchart TD
  S[Shared contracts and checkout fixture] --> A[A State and queue]
  S --> B[B External target and diagnosis]
  S --> C[C Tirion and budget]
  A --> D[D Omega workflow]
  B --> E[E Verification]
  C --> E
  D --> F[F Integrate and recover]
  E --> F
  A --> G[G Report and logs]
  S --> H[H GitHub and Sonar adapters]
  H --> I[I Draft PR and gate]
  F --> I
  I --> J[J Overnight rehearsal]
  G --> J
  A --> K[K Optional API and dashboard]
```

| ID | Build and test | Completion evidence |
| --- | --- | --- |
| S | Run the checkout fixture and agree on the schemas | Both screenshots and one validated issue |
| A | Save runs, tasks, issues and events in SQLite. Deduplicate by run, route, selector, viewport and symptom | Replay the fixture twice, restart and find one queued issue |
| B | Create a separate demo repo. Clone a pinned revision, install in isolation, start it, run the journey and clean up | Same finding on a configurable URL, original checkout untouched |
| C | Wrap Tirion with a bounded request count, timeout, path checks and usage capture | In a scratch copy, produce a CSS diff. Deny an unrelated edit and stop at zero budget |
| D | Wire Omega to persisted tasks and a fake repair adapter first | One command runs a fixture through the queue and records ordered events |
| E | Test the same journey before and after the proposed diff | Normal mobile and desktop taps reach checkout, chat opens, build and tests pass. Reject a fake fix that hides chat |
| F | Connect real diagnosis, repair and verification. Interrupt and restart the worker | Reuse saved results, skip completed work and avoid duplicate repairs |
| G | Render Markdown from saved events, attempts, checks, evidence and costs | Report handles success, no issues, deferred work and failures |
| H | Test GitHub and Sonar adapters with recorded responses | Reject stale analysis and reuse an existing PR for the same branch |
| I | Push a locally verified branch to the target, open a draft and check the exact revision | One PR with evidence. Missing or failing gate keeps it in draft |
| J | Run scheduled checks unattended for six hours and archive evidence | Timestamped logs, completed report, links and a separate restart demonstration |
| K | Add API and dashboard after core integration is stable | A closed dashboard does not stop the worker |

Start H whenever someone is available. Defer extra agents, visual AI and analytics until I works. Reserve a second six-hour window for recovery if the first run fails.

## Integration rules

- [Contracts](packages/contracts/index.ts) are authoritative. Update schema, fixture, producer, consumer and tests together. Validate at external boundaries. Import adapters into the worker and pass functions to agents. Keep browser selectors in journeys.
- The standalone diagnosis generates its own run ID. During B, accept the worker's run ID and allocate unique issue IDs across journeys. Store evidence paths relative to the same run directory. Never use model output directly as a file path or shell command.
- Use Issue.status from detected through queued, repairing, verifying, gate_pending and ready_for_review. Use needs_review for exhausted attempts and deferred for missing budget. Keep failures and retries visible.
- Persist AgentTask.idempotencyKey, attempt, step and checkpointRef. Reconcile the worktree, candidate SHA and existing PR before replaying external operations. A saved chat session alone cannot recover an interrupted workflow.
- Parallelize independent observations. Serialize repairs per target. Only Tirion edits target source. Verify against frozen tests outside its writable paths. Never auto-merge.
- Save credentials outside the target. Use a disposable isolated runner with a narrow writable mount. A worktree alone provides no process isolation. Keep GitHub credentials in the publishing process. Reject paid calls in free mode when free access cannot be established. Unknown usage stays unknown.
- Before live integration, verify Omega and Tirion on the worker host. Copy .env.example to .env only if needed. Keep secrets, traces, screenshots and runtime state out of commits. Configure separate Sonar projects for WebMedic and the target. A passing WebMedic scan says nothing about a target patch.

## Working as a team

Claim an ID in a GitHub issue with the expected input, output and test. Use one branch per task, for example feat/B-target-runner. Coordinate changes to shared contracts and the root lockfile. Add package manifests when modules need independent dependencies. Update root TypeScript, lint and build coverage when adding apps. The starter check currently builds the demo and checks packages and tests.

Before opening a PR, run npm run check, inspect git diff and include the task ID, behavior change, test results and remaining limits. Keep the existing mobile defect in the internal fixture. Update this README when commands, responsibilities or integration contracts change.
