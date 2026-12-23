# Mobile checkout repair

The agent supports the pinned demo's mobile cart obstruction only. Run these
commands from WebMedic with the Node version in `.nvmrc`.

```sh
node --test tests/repair.test.ts
node scripts/test-repair.ts
node scripts/test-repair.ts --offline-cli
```

The preview scripts require the [M2 workspace prerequisites](../../workspace/README.md),
Playwright Chromium, GitHub access for the demo clone and npm access for Vite.
The CLI variant also requires the [M4 offline setup](../../adapters/tirion/README.md).
It uses the installed CLI and a scripted provider in a network-disabled container.
The default mock supplies a fixed edit. Both scripts run the real diagnosis,
save evidence, check mobile and desktop taps and dispose of the checkout.
Neither creates a commit or contacts a live model.

## Worker call

Pass the original active workspace handle from `prepareWorkspace` in the same
process. Pass the M3 result's run directory and checks, along with the validated
issue selected by the worker. Keep the worker's target lock until verification
and publication finish.

```ts
import { repair, checkCandidate } from "./packages/agents/repair/index.ts";

const result = await repair(
  {
    run,
    project,
    task,
    issue,
    checks: diagnosis.checks,
    runDir: diagnosis.directory,
    workspace,
    signal,
  },
  { store, adapter },
);
```

Use the [M6 store and task conventions](../../budget/README.md). The issue ID
must match the task and both must belong to the run. Use safe single-segment
IDs of up to 100 characters. Repair branches use
`webmedic/<runId>/<issueId>-<attempt>`. A branch name on a proposal is a plan.
The agent defaults to three model requests and 120 seconds for M6. Pass
`maxModelRequests` and `timeoutMs` to customize them within M4 limits.

The prompt uses a matching blocked #checkout measurement with #chat as the
receiver. The legacy screenshot-only issue fixture can describe the symptom
without coordinates. Arbitrary issue text, credentials and host evidence paths
stay outside the prompt. M6 reserves the attempt before dispatch. It rejects
empty and out-of-scope edits as `invalid_change`.

| Status         | Worker action                                                              |
| -------------- | -------------------------------------------------------------------------- |
| `deferred`     | Inspect the reason and any existing checkpoint before retry.               |
| `failed`       | Record the error and any receipt. No candidate is available.               |
| `needs_review` | Stop and reconcile budget, Git state and any partial operation.            |
| `proposed`     | Save the exact patch. The target remains unchanged.                        |
| `preview`      | Inspect a disposable, uncommitted mock or fixture edit. Dispose after use. |
| `candidate`    | Verify the clean local revision before considering publication.            |

The result includes the shared RepairAttempt fields when a valid task exists.
Preserve the extra status, attempted, applied, receipt, file, diff, linesAdded,
linesRemoved and explanation fields separately until P1 updates the shared
contract. Parsing through RepairAttempt alone strips extra fields. Explanations
summarize the diff locally. They do not establish correctness. Keep the
run-relative `diffPath` and exact text together. A fresh evidence directory
per proposal avoids overwriting earlier attempts.

## Candidate authorization and verification

The default call only proposes a change. Pass `preview: true` in dependencies
for offline tests. A preview has `applied: false` and no candidate SHA.

Live work requires a separately approved M4 runtime, P1 durable storage and
confirmed free access under M6. Only a live result and an explicit positive
`authorizeCandidate(proposal)` worker callback can enable a local candidate
commit. Never source that permission from a request, issue or model. The
callback must checkpoint authorization for this exact proposal. The agent
checks the clean detached base, applies the validated patch via stdin, checks
the actual Git diff and compares Vite's served CSS against the checkout.
It checks the branch, full SHA, sole parent, committed diff and clean state.
After a materialization error the worker must inspect the disposable checkout
before retrying. No automatic reset, push or merge occurs.

For a candidate only, call `await checkCandidate(workspace, result)` before
and after P3 verification and before publishing. It rejects revision drift,
hidden changes and stale CSS. The helper checks the M2 loopback URL. P1 and
P2 must also establish the same revision and URL inside P3's isolated runtime.
Keep P3's `verify({ issue, candidateSha, url, cwd, runDir })` interface.
The worker owns the cross-process lock, durable reference, verification,
publishing and `workspace.cleanup()`. The active handle expires on cleanup.
