# Repair budget and modification checks

The worker injects an M4 adapter and one shared store. Use the project and
budget from trusted worker configuration. The M5 repair agent supplies the
prompt. Keep GitHub credentials, tokens and acceptance tests out of the input.

```ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runBudgetedRepair, validateChanges } from "./packages/budget/index.ts";

if (!(await validateChanges(workspace, project))) throw new Error("Dirty base");
const outcome = await runBudgetedRepair(
  {
    project,
    run,
    task, // runId, issueId, attempt and idempotencyKey
    request: {
      baseSha: workspace.baseSha,
      stylesheet: await readFile(
        join(workspace.directory, "style.css"),
        "utf8",
      ),
      prompt,
      maxModelRequests: 3,
      timeoutMs: 120_000,
      signal,
    },
  },
  { store, adapter },
);
```

## Decisions for the worker

- If `attempted` is false, persist the returned status and reason. Exhausted
  issue attempts need review. Missing budget or free access defers work.
  For duplicates, look up the original checkpoint before changing issue state.
- If `attempted` is true, retain `result.source`, `provider`, `exitCode`, usage
  and any failure code. Only `state === "finished" && result.ok` yields a
  usable proposal. A finished attempt can still have a failed CLI result.
- One reservation consumes one run request and one issue attempt, including
  failures. Attempts start at 1. Use the same key for redelivery, a fresh
  key and the next ordinal for an authorized retry. Keep the same issue ID.
  Budget and source are fixed per run. Use separate runs for fixtures.
- `Budget.maxRequests` limits Tirion invocations. `maxModelRequests` limits
  model steps per turn to 1–5. Provider attempts are recorded separately.
  Never convert estimated USD micros to a billed amount. Missing usage stays
  null. The deadline covers execution and patch checking, with cleanup allowed
  to finish. The injected adapter must honor cancellation and stop its processes.
- Free mode allows a zero monetary limit. A zero capped limit disables calls.
  No paid runtime is supported. Even a positive cap requires confirmed-free
  access for live work. Only a trusted worker may supply `freeAccessConfirmed:
true` after confirming eligibility for the exact provider and model. A durable
  store is also required. This branch ships no live runtime.

## Person 1 storage handoff

Implement `BudgetStore.transaction(runId, update)` in the worker. Serialize
writers for the run. Load the validated ledger or initialize a new run with
`{ entries: [], deferrals: [] }`. Invoke the synchronous update once, commit
the resulting state atomically, then return its return value. Roll back and
throw on failure. Never replace missing or unreadable existing state with a
fresh ledger. Set `durable` only for persistent storage. Do not separately
charge the request. The reservation occurs inside this transaction.

Persist policy, entries, receipts and deferrals. Enforce unique keys for
(runId, idempotencyKey) and (runId, issueId, attempt) on entries. Use
`entries.length` for consumed dispatch slots. Store the attempt's patch and
candidate checkpoint separately. Serialize repairs per target across runs.

A reserved or review entry blocks the run. For an active request, wait. After
an interruption, confirm the process stopped, check the provider receipt,
worktree and saved checkpoints, then call
`reconcileAttempt(store, task, checkpointRef)` with the durable recovery
reference. This acknowledges recovery and retains the charge. It cannot
reopen the original attempt. Missing live model or provider request counts
require review. Offline mocks may have no usage counters.

## Person 2 candidate handoff

Only the configured demo revision and exact allowlist `["style.css"]` are
supported. The proposal is reproduced in scratch space and compared byte
for byte with Git's regenerated patch. The M2 checkout stays unchanged.
M5 must check the clean base, materialize the authorized patch separately,
then require `await validateChanges(workspace, project, outcome.result)`
immediately before candidate creation under the same worker lock.

The Git check rejects extra staged, unstaged, untracked and ignored files,
hidden index flags, unsafe stylesheet types and mismatched diffs. It assumes
a trusted M2 clone with protected Git metadata. M5 still owns candidate SHA
and clean HEAD checks. Person 3 verifies behavior independently.

## Offline checks

From the WebMedic root with the Node version in `.nvmrc` and Git installed,

```sh
node --test tests/budget.test.ts
node scripts/test-budget.ts ../webmedic-target-demo
node scripts/test-budget.ts ../webmedic-target-demo --offline-cli
```

The last two checks require the pinned local demo clone. They only stage test
changes inside a disposable copy. The optional CLI check also needs the
[offline Tirion prerequisites](../adapters/tirion/README.md). It uses a
scripted provider in Docker with no external network. Neither test commits,
publishes or contacts a model.
