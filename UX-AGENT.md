# WebMedic checkout diagnosis

For a fresh clone use `npm ci` and `npx playwright install chromium` with the Node version in `.nvmrc`.

- Run node scripts/diagnose.ts from the root to start a temporary local demo, collect evidence and close the server. The JSON output includes the run directory.
- To use a separately hosted copy of the storefront, run node scripts/diagnose.ts http://127.0.0.1:5173/ instead. Use a disposable test store because the journey adds an item to the cart.
- Run node --test tests/ux.test.ts to test both layouts and an unexpected overlay. The CSS correction exists only in the browser. npm run check now includes browser tests.
- The browser adapter measures which element receives a centre tap. The agent converts obstructions into validated Issue records. A child of the target counts as a hit. A missing target or navigation timeout fails the run. This check cannot establish that an unobstructed button has a working event handler.
- For a different site supply a Journey with its own setup, selector, viewports and acceptance criteria. The agent assumes a high-priority action. Each viewport starts with fresh storage.

## Worker interface

The worker supplies a trusted test URL from the prepared workspace, a browser
and a run ID. It owns browser and workspace cleanup. The agent closes each page.

```ts
import { diagnose } from "./packages/agents/ux/index.ts";
import { inspectCentre } from "./packages/adapters/playwright/hit.ts";
import { checkout } from "./scripts/checkout.ts";

const report = await diagnose(browser, checkout(workspace.targetUrl), {
  runId: run.id,
  root: "runs",
  viewports: [[390, 844], [1440, 900]],
  inspect: inspectCentre,
});
```

Only `runId` is required in the options object. Use ASCII letters, digits,
underscores, hyphens and non-leading dots for this single directory name.
The evidence root is trusted worker configuration. Viewports default to the
journey's sizes. Supply at least one distinct positive integer width/height
pair and avoid duplicate sizes. The default measurement is `inspectCentre`.

The returned `DiagnosisResult` contains `runId`, `directory`, `checks`,
`issues`, `checksPath` and `issuesPath`. Resolve all paths against
`directory` (the run directory). Each worker call writes under a fresh
`ux-<UUID>/` there, including on retries. The checks include route, selector,
size, centre point, receiver, blocked flag and screenshot path. Persist validated
issues by run ID and issue ID. Use the measurements for queue deduplication
since a repeated observation gets a new issue ID.

An empty issues array means all measured centres were clear. A rejected
diagnosis throws `DiagnosisError` with `stage`, optional `viewport` and
original `cause`. Stages cover config, browser, navigation (journey setup),
measurement, evidence and issue validation. A failed invocation can leave
partial evidence. Only consume a completed result. Invalid or credential-bearing
URLs are rejected when constructing the checkout journey.

Standalone `diagnose(browser, journey, root)` still generates a new run ID,
uses flat evidence filenames and starts issue numbering at `UX-001`.
Neither mode invokes Omega, an LLM or repair.

Run `node scripts/test-workspace.ts` for a live worker-style call against the
[pinned Docker target](packages/workspace/README.md).

## Verification and reporting handoff

Use `report.directory` as the logical run root for Person 3's `runDir`, mapped
into the verifier environment. Pass the validated issue and preserve its
`ux-<UUID>/` evidence. A measurement describes the original checkout. The
worker separately supplies the full candidate SHA, clean checkout and matching
live URL to the verifier. Person 3 captures after screenshots in
`after/<issueId>/<candidateSha>/`. Preserve issue-level build and cart logs
per attempt before retry. Serve evidence by the recorded run-relative paths.

The report integration may add optional diagnosis and browser trace data by
agreement with the contracts owner. Current M3 outputs are the validated issue,
measurements and screenshots. Never fabricate confidence, trace events or a
repair from those observations.
