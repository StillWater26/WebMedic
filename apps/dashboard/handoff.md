# Person 3 handoff — v2 verification, Sonar, reporting and dashboard

## Implemented in this bundle

- `packages/agents/verification/index.ts` exports the v2 `verify({issue, candidateSha, url, cwd, runDir})` interface. It validates the issue, requires a full candidate SHA matching `git rev-parse HEAD`, rejects dirty trees, reuses `checkout(url).prepare`, and checks mobile/desktop Checkout and Chat in fresh browser contexts. Checkout uses a normal click and asserts `/checkout` plus the Checkout preview heading. Chat is clicked independently and must set `aria-expanded=true` and display `How can we help?`. It captures run-relative after/failure evidence, runs fixed TypeScript/Vite CLI build steps (not target `package.json` scripts), runs a browser cart-persistence smoke check, and returns `gate: pending` for P1 to combine with Sonar.
- `packages/adapters/sonar/index.ts` exports `getGate`, `getFindings`, `getGateDetails` and `createSonarAdapter`. It checks configured project identity and latest exact candidate revision, supports branch or PR analysis selection, reads gate metrics, rejects stale analysis, applies request timeouts and uses server-side bearer credentials. Findings are only returned after successful exact-revision checks; API errors do not become an empty list.
- `packages/agents/reporting/index.ts` exports the pure v2 `renderReport({shift,run,report,events,attempts})`. It puts human actions first, derives duration/retries/recoveries/usage from supplied records, escapes untrusted text and only calls an issue verified when all six named checks pass, the gate passes and the latest attempt SHA matches.
- `packages/agents/reporting/handover.ts` derives the six comic panels from persisted issues, attempts, results, events and execution mode; it does not invent a successful repair.
- `apps/dashboard/vite.config.ts` proxies `/api/*` to Person 1's API at `127.0.0.1:3001`, stripping `/api`; it removes the earlier local filesystem-backed API.
- `apps/dashboard/src/main.ts` consumes the documented run list/detail/events/report/evidence API, polls at two seconds until terminal state, disables duplicate starts, displays persisted Person 2 repair attempts and evidence, visibly labels fixture mode, provides an initial Start button for an empty run list, and downloads the Markdown report.

## Required integration dependencies

This is a Person 3 source overlay, not a merged WebMedic checkout. It does not implement the other owners' systems.

1. **Person 1 API/worker:** provide `POST /runs`, `GET /runs`, `GET /runs/:id`, `GET /runs/:id/events`, `GET /runs/:id/report`, and `GET /runs/:id/evidence?path=...` at `127.0.0.1:3001`. The run-detail endpoint must include the persisted `issues`, `attempts`, `results`, and `mode`. The worker must invoke `verify`, inject `getGate` and `getFindings`, persist results, and call `renderReport` with the exact v2 types.
2. **Person 2 target workspace/repair:** provide an isolated target `cwd`, live `url`, and real local candidate commit SHA returned from a Tirion-generated repair. The original broken target remains unchanged. No attempt/candidate has been fabricated in this bundle.
3. **Sonar:** configure `SONAR_TOKEN`, `SONAR_PROJECT_KEY` and, where applicable, `SONAR_BRANCH` or `SONAR_PULL_REQUEST` on the server/worker only. Do not expose credentials to Vite/client code. The integration tests use a mocked HTTP transport; no live Sonar instance was available for this handoff.
4. **Tirion requirement:** the Night Shift instructions request Tirion-generated substantive implementation. No Tirion session/tool credentials were supplied here, so this code has not been generated or logged through Tirion. Record the authorized session reference and review status through the event's required process.

## Optional E2E test configuration

`tests/verification.test.ts` includes three skipped-by-default real-browser tests. They run only when the following environment variables are provided with **separate, disposable, clean worktrees**:

- `WEBMEDIC_E2E_ISSUE_JSON`
- `WEBMEDIC_E2E_BASELINE_CWD`, `WEBMEDIC_E2E_BASELINE_URL`, `WEBMEDIC_E2E_BASELINE_SHA`
- `WEBMEDIC_E2E_REPAIRED_CWD`, `WEBMEDIC_E2E_REPAIRED_URL`, `WEBMEDIC_E2E_REPAIRED_SHA`
- `WEBMEDIC_E2E_HIDDEN_CHAT_CWD`, `WEBMEDIC_E2E_HIDDEN_CHAT_URL`, `WEBMEDIC_E2E_HIDDEN_CHAT_SHA`

The tests expect the original baseline to fail only mobile Checkout while Chat and desktop checks pass; the separately repaired candidate to pass all six checks; and a hidden-Chat workaround to fail both Chat checks. Each candidate must have its own exact clean SHA. Do not point these tests at the user's original target checkout for the repaired or hidden-Chat variants.

## Commands in the full repository

Use the project-pinned Node 24.24.0 and npm 11. From the WebMedic repository root:

```powershell
npm ci
npx playwright install chromium
npm run check
node --test tests/verification.test.ts tests/sonar.test.ts tests/reporting.test.ts
npx vite apps/dashboard
```

Start Person 1's API and worker before opening `http://127.0.0.1:5174`. The dashboard's Start button calls `POST /runs` with `{}`; the server must already be configured with the approved demo target. Do not run an event shift or claim a target result until the approved workflow has actually executed.

## Validation status from the supplied material

- 15 Sonar/report unit tests passed using local test doubles.
- 3 verifier preflight tests passed using test-only contract/Playwright/checkout stubs (required check names, SHA mismatch rejection, dirty-tree rejection).
- 3 real-browser E2E tests were skipped because baseline, repaired and hidden-Chat candidate worktrees were unavailable.
- TypeScript checking passed against minimal declarations for the missing contracts, Playwright and Vite modules; this is not a check against the actual shared contract definitions.
- No full WebMedic `npm run check`, full dashboard production build, live API request, live Sonar request, target-demo run or actual repair verification was performed.


## Structured Morning Report integration (Person 3)

- `packages/agents/reporting/web-schema.ts` defines the versioned `WebMedicReportSchema` and exported `WebMedicReportData` TypeScript type.
- `packages/agents/reporting/report-data.ts` exports `buildWebMedicReportData`, `deriveWebMedicVerdict` and `deriveAggregateWebMedicVerdict`. It assembles report chapters only from persisted run/issue/attempt/verification/event records and artifact paths. It performs no agent work and writes no files.
- `packages/agents/reporting/mock-data.ts` contains two clearly labelled visual fixtures: sample 001 (five of six required checks pass, one non-critical failure → `NEEDS HUMAN REVIEW`) and sample 002 (no repair candidate, verification skipped → `NOT VERIFIED`). These are not Night Shift results.
- `apps/dashboard/src/morning-report.ts` validates and renders every report field through `window.renderWebMedicReport(payload)`. `apps/dashboard/morning-report.html` keeps the page shell, editorial CSS, Fraunces/IBM Plex Mono typography and generic SVG scene art; case-specific content is supplied by JSON.
- `apps/dashboard/src/morning-report.css` contains supporting styles for evidence disclosures, terminal blocks, verdicts, handover lists and the artifact viewer.
- The Main Dashboard's selected-run actions navigate to `morning-report.html?runId=...`; the report requests `GET /runs/:runId/report-data` and does not substitute sample data when a live run is selected.
- See `packages/agents/reporting/REPORT_SCHEMA.md` for Person 1/Person 2 field mappings and endpoint requirements.

The uploaded project does not include Person 1's API implementation. The `/runs/:id/report-data` endpoint must be implemented by the API owner; Person 3's UI and server-side data assembler are ready for that connection, but the live endpoint is not present in this source bundle.
