# WebMedic Morning Report Contract (v1)

Person 3 owns the report schema, report-data assembler, Morning Report renderer and Main Dashboard hand-off link. The schema is the integration boundary for the Scout/UX owner (Person 1) and the repair/verification owner (Person 2).

## Browser contract

- `apps/dashboard/morning-report.html` contains the page shell, styles, fonts and reusable SVG artwork only. It does not contain run-specific case data or sample payloads.
- `apps/dashboard/src/morning-report.ts` validates and renders the payload.
- The browser entry point is `window.renderWebMedicReport(payload: unknown)`. It parses the input with `WebMedicReportSchema`, then renders the hero, exactly three metrics, all five chapters, evidence blocks, sticky scene state and handover.
- The schema and payload types are exported from `packages/agents/reporting/web-schema.ts` and re-exported through `packages/agents/reporting/index.ts`.
- Two preview fixtures live in `packages/agents/reporting/mock-data.ts`; they are not imported into the HTML.

## API contract expected from Person 1

The dashboard already selects a persisted run and opens:

```http
GET /runs/:runId/report-data
Accept: application/json
```

Because `apps/dashboard/vite.config.ts` strips the browser's `/api` prefix, the API process receives `/runs/:runId/report-data`. Return either the `WebMedicReportData` object directly or `{ "reportData": WebMedicReportData }`.

The UI deliberately does not fall back to a sample if a selected live run has no report data. It shows the endpoint error instead. Evidence `path` values must be relative to that run's evidence directory and resolvable through the existing `GET /runs/:runId/evidence?path=...` endpoint.

The intended server-side assembly call is:

```ts
const reportData = buildWebMedicReportData({
  run,       // persisted Run plus optional finishedAt/mode
  issues,    // Scout's persisted Issue records
  attempts,  // repair candidate records
  results,   // independent verification results
  events,    // persisted ordered RunEvent records
  mode: "live",
});
```

Persist the resulting JSON under the run, then serve it from `/runs/:runId/report-data`. `buildWebMedicReportData` is pure: it does not execute agents, write files or invent missing artifacts.

## Person 1 — Scout / UX fields

The shared `Issue` contract now accepts optional backward-compatible fields:

```ts
{
  diagnosis?: {
    target?: string;
    finding?: string;
    suspectedCause?: string;
    recommendedAction?: string;
    confidence?: string;
    confidenceBasis?: string;
    agentQuote?: string;
  };
  browserTrace?: Array<{
    at?: string;
    event: string;
    detail?: string;
    level?: "info" | "warn" | "error";
  }>;
}
```

Keep `confidenceBasis` tied to measured observations (for example, DOM visibility, locator hit-test, screenshot or network response). Do not send private model chain-of-thought. Screenshot/log evidence continues to use the existing run-relative `Issue.evidence` path format.

## Person 2 — Repair / verification fields

`RepairAttempt` accepts these optional output fields while keeping the original fields intact:

```ts
{
  attempted?: boolean;
  applied?: boolean;
  file?: string;
  diff?: string;          // exact unified diff, not a generated summary
  linesAdded?: number;
  linesRemoved?: number;
  explanation?: string;
}
```

`VerificationResult.checks[]` accepts optional `critical` and `detail`; the result accepts optional `skipped`, `startedAt` and `finishedAt`. The `VerificationResult.candidateSha` must identify the exact candidate that was tested. The candidate SHA in the repair record and verification record must match.

The existing verifier requires these check names: `mobile-checkout`, `mobile-chat`, `desktop-checkout`, `desktop-chat`, `build`, `tests`. The report evaluates each issue/candidate independently, so different issues can have different candidate SHAs. It only grants `VERIFIED` when all six required checks exist for every issue, every recorded check passes, the quality gate passes, the candidate is applied and SHA-matched, and the issue is not blocked/deferred. A critical failed check or failed gate produces `FAILED`; incomplete/partial evidence produces `NEEDS HUMAN REVIEW`; absent/skipped candidate verification produces `NOT VERIFIED`.

## Five evidence chapter mapping

| Chapter | Evidence type | Source |
|---|---|---|
| 01 Discovery | `screenshot` | Scout's issue route, viewport, screenshot and browser exhibit |
| 02 Investigation | `terminal_and_quote` | Scout's structured diagnosis, quote, browser trace and optional log artifact |
| 03 Repair | `code_diff` | Exact persisted repair diff, applied state, candidate SHA and explanation |
| 04 Verdict | `verdict_stamp` | Exact candidate verification checks, gate and evidence references |
| 05 Handover | `checklist` | Built from verified issues, open findings, failed checks and missing evidence |

Every chapter carries a narrative heading/summary plus its typed evidence object. Every `chapterId` in the handover list can point back to an exhibit. The renderer displays eight log lines initially and exposes the remaining full log separately.

## Sample payloads

- `sampleReport001`: six required checks, five pass and one non-critical failure; expected outcome `NEEDS HUMAN REVIEW`.
- `sampleReport002`: no repair attempt and skipped verification; expected outcome `NOT VERIFIED`.

Both fixtures have `source: "sample"` and are visibly marked as samples. Their illustrative diff/logs are not evidence from a live Night Shift run.

## Main Dashboard bridge

`apps/dashboard/src/main.ts` keeps the run selector on the Main Dashboard. After selecting a run, use **Open Morning Report**; the link passes its `runId` in the URL. The Morning Report then requests that run's `/report-data` endpoint. The Main Dashboard remains the operational/monitoring view; the Morning Report is the narrative report for the selected run; `verification.html` remains the detailed verification view.
