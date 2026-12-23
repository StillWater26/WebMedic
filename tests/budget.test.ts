import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  createMockTirionAdapter,
  createTirionAdapter,
  type IdentifiedAdapter,
  type TirionAdapter,
} from "../packages/adapters/tirion/index.ts";
import {
  createMemoryBudgetStore,
  reconcileAttempt,
  runBudgetedRepair,
  type BudgetStore,
  type RepairInput,
} from "../packages/budget/index.ts";
import { demoProject, demoSha } from "../packages/workspace/index.ts";

function input(attempt = 1, issueId = "checkout"): RepairInput {
  return {
    project: structuredClone(demoProject),
    run: {
      id: "run-1",
      projectId: demoProject.id,
      baseSha: demoSha,
      budget: {
        mode: "free",
        currency: "INR",
        limitMinor: 0,
        maxRequests: 3,
        maxAttemptsPerIssue: 2,
      },
    },
    task: {
      runId: "run-1",
      issueId,
      attempt,
      idempotencyKey: issueId + "-" + attempt,
    },
    request: {
      stylesheet: "body {}\n",
      baseSha: demoSha,
      prompt: "repair",
      maxModelRequests: 2,
    },
  };
}

const mock = createMockTirionAdapter("body { color: blue; }\n");
function harness(
  source: IdentifiedAdapter["source"] = "mock",
  invoke: TirionAdapter = mock,
) {
  let calls = 0;
  const adapter: IdentifiedAdapter = Object.assign(
    async (request: RepairInput["request"]) => {
      calls++;
      const result = await invoke(request);
      return { ...result, source };
    },
    { source },
  );
  const store = createMemoryBudgetStore();
  const read = () => store.transaction("run-1", (ledger) => ledger);
  const run = (request: RepairInput) =>
    runBudgetedRepair(request, { store, adapter });
  return { adapter, store, run, read, calls: () => calls };
}

test("zero budget, capped zero, and disabled attempts do not dispatch or charge", async () => {
  for (const [patch, reason] of [
    [{ maxRequests: 0 }, "zero_budget"],
    [{ mode: "capped", limitMinor: 0 }, "zero_budget"],
    [{ maxAttemptsPerIssue: 0 }, "attempt_limit"],
  ] as const) {
    const h = harness();
    const request = input();
    Object.assign(request.run.budget, patch);
    for (let repeat = 0; repeat < 2; repeat++)
      assert.partialDeepStrictEqual(await h.run(request), {
        attempted: false,
        reason,
      });
    assert.equal(h.calls(), 0);
    const ledger = await h.read();
    assert.equal(ledger.entries.length, 0);
    assert.equal(ledger.deferrals.length, 1);
    assert.equal(ledger.deferrals[0].reason, reason);
  }
});

test("free-only and capped budgets both deny unconfirmed billing and volatile live stores", async () => {
  for (const mode of ["free", "capped"] as const) {
    const h = harness("live");
    const request = input();
    Object.assign(request.run.budget, { mode, limitMinor: 250 });
    assert.partialDeepStrictEqual(await h.run(request), {
      attempted: false,
      status: "deferred",
      reason: "free_access_unconfirmed",
    });
    assert.partialDeepStrictEqual(
      await runBudgetedRepair(request, { ...h, freeAccessConfirmed: true }),
      { attempted: false, reason: "durable_store_required" },
    );
    assert.equal(h.calls(), 0);
  }
});

test("reject invalid identity, scope, request limits, cancellation and out-of-order attempts before invoking", async () => {
  const h = harness();
  for (const edit of [
    (i: RepairInput) => (i.task.runId = "another"),
    (i: RepairInput) => (i.task.attempt = 0),
    (i: RepairInput) => (i.request.timeoutMs = 120001),
    (i: RepairInput) => (i.request.maxModelRequests = 0),
    (i: RepairInput) => (i.run.budget.maxRequests = -1),
    (i: RepairInput) => (i.run.baseSha = "HEAD"),
    (i: RepairInput) => (i.project.repo = "file:///tmp/unapproved"),
    (i: RepairInput) =>
      (i.project.allowedPaths = ["style.css", "tests/checkout.spec.ts"]),
    (i: RepairInput) => (i.project.allowedPaths = ["../style.css"]),
    (i: RepairInput) => (i.project.allowedPaths = []),
  ]) {
    const request = input();
    edit(request);
    assert.partialDeepStrictEqual(await h.run(request), {
      attempted: false,
      reason: "invalid_input",
    });
  }
  const request = input();
  request.request.signal = AbortSignal.abort();
  assert.partialDeepStrictEqual(await h.run(request), {
    attempted: false,
    reason: "cancelled",
  });
  assert.partialDeepStrictEqual(await h.run(input(2)), {
    attempted: false,
    reason: "out_of_order",
  });
  assert.equal(h.calls(), 0);
});

test("count dispatches once, apply issue/run limits, preserve unknown usage and freeze policy", async () => {
  const h = harness();
  const result = await h.run(input());
  assert(result.attempted && result.result.ok);
  assert.equal(result.state, "finished");
  assert.match(result.result.diff, /\+body \{ color: blue;/);
  const replay = input();
  replay.task.idempotencyKey = "new-key";
  assert.partialDeepStrictEqual(await h.run(replay), {
    attempted: false,
    reason: "duplicate",
  });
  const collision = input(2);
  collision.task.idempotencyKey = input().task.idempotencyKey;
  assert.partialDeepStrictEqual(await h.run(collision), {
    attempted: false,
    reason: "duplicate",
  });
  assert((await h.run(input(2))).attempted);
  assert.partialDeepStrictEqual(await h.run(input(3)), {
    attempted: false,
    status: "needs_review",
    reason: "attempt_limit",
  });
  assert((await h.run(input(1, "chat"))).attempted);
  assert.partialDeepStrictEqual(await h.run(input(2, "chat")), {
    attempted: false,
    status: "deferred",
    reason: "zero_budget",
  });
  const changed = input(2, "chat");
  changed.run.budget.maxRequests = 10;
  assert.partialDeepStrictEqual(await h.run(changed), {
    attempted: false,
    reason: "policy_changed",
  });
  const ledger = await h.read();
  assert.equal(h.calls(), 3);
  assert.equal(ledger.entries.length, 3);
  assert.equal(ledger.entries[0].receipt?.usage.inputTokens, null);
  assert(!JSON.stringify(ledger).includes("body"));
  const other = input();
  other.run.id = other.task.runId = "run-2";
  assert((await h.run(other)).attempted);
});

test("reserve atomically before invocation and deny concurrent work across worker instances", async () => {
  const h = harness("mock", async (request) => {
    assert.equal((await h.read()).entries[0].state, "reserved");
    return mock(request);
  });
  const [first, second] = await Promise.all([
    h.run(input()),
    runBudgetedRepair(input(1, "another"), {
      adapter: h.adapter,
      store: h.store,
    }),
  ]);
  assert(first.attempted && first.result.ok);
  assert.partialDeepStrictEqual(second, {
    attempted: false,
    reason: "reconciliation_required",
  });
  assert.equal(h.calls(), 1);
});

test("failed CLI responses consume a slot and record measured usage without leaking diagnostics", async () => {
  const store = createMemoryBudgetStore();
  const adapter = createTirionAdapter({
    source: "fixture",
    async execute() {
      return {
        exitCode: 1,
        stderr: "invalid API key secret",
        stdout: JSON.stringify({
          schema_version: 1,
          exit_code: 1,
          outcome: { status: "failed" },
          provider: "ollama",
          model_steps: 2,
          usage: {
            session: {
              provider_request_attempts: 4,
              input_tokens: 40,
              output_tokens: 4,
              estimated_usd_micros: 0,
            },
          },
          tools: { errors: 0, denials: 0 },
          approval_bypass: false,
          sandbox_degraded: false,
        }),
      };
    },
  });
  const result = await runBudgetedRepair(input(), { adapter, store });
  assert.partialDeepStrictEqual(result, {
    attempted: true,
    result: { ok: false, error: "authentication" },
  });
  const ledger = await store.transaction("run-1", (state) => state);
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.policy?.source, "fixture");
  assert.deepEqual(ledger.entries[0].receipt?.usage, {
    modelSteps: 2,
    providerRequestAttempts: 4,
    inputTokens: 40,
    outputTokens: 4,
    estimatedUsdMicros: 0,
  });
  assert(!JSON.stringify(ledger).includes("secret"));
});

test("timeouts block retries until reconciliation, which never refunds or repeats the attempt", async () => {
  const h = harness("mock", async (request) => {
    await delay(2000, undefined, { signal: request.signal });
    return mock(request);
  });
  const request = input();
  request.request.timeoutMs = 40;
  assert.partialDeepStrictEqual(await h.run(request), {
    attempted: true,
    state: "review",
    result: { ok: false, error: "timeout" },
  });
  assert.partialDeepStrictEqual(await h.run(input(2)), {
    attempted: false,
    reason: "reconciliation_required",
  });
  await assert.rejects(reconcileAttempt(h.store, input(2).task, "checkpoint"));
  await reconcileAttempt(h.store, request.task, "checkpoint");
  await reconcileAttempt(h.store, request.task, "checkpoint");
  assert.partialDeepStrictEqual(await h.run(request), {
    attempted: false,
    reason: "duplicate",
  });
  const next = await runBudgetedRepair(input(2), {
    adapter: mock,
    store: h.store,
  });
  assert(next.attempted && next.result.ok);
  assert.equal((await h.read()).entries.length, 2);
  assert.equal(h.calls(), 1);
});

test("a lost completion leaves a charged reservation across restart and suppresses the patch", async () => {
  const h = harness();
  let transactions = 0;
  const broken: BudgetStore = {
    durable: false,
    transaction(runId, update) {
      if (++transactions > 1) throw new Error("storage secret");
      return h.store.transaction(runId, update);
    },
  };
  const run = () =>
    runBudgetedRepair(input(), { store: broken, adapter: h.adapter });
  const result = await run();
  assert.partialDeepStrictEqual(result, {
    attempted: true,
    state: "review",
    reason: "store_unavailable",
    result: { ok: false },
  });
  assert(!JSON.stringify(result).includes("diff"));
  assert.partialDeepStrictEqual(await run(), {
    attempted: false,
    reason: "store_unavailable",
  });
  assert.partialDeepStrictEqual(await h.run(input()), {
    attempted: false,
    reason: "reconciliation_required",
  });
  await reconcileAttempt(h.store, input().task, "recovered");
  assert.partialDeepStrictEqual(await h.run(input()), {
    attempted: false,
    reason: "duplicate",
  });
  assert.equal(h.calls(), 1);
});

test("synthetic live receipt with unknown usage requires reconciliation before retry", async () => {
  const h = harness("live");
  // Stand in for P1's store and provider. This adapter only calls the local mock.
  const deps = {
    adapter: h.adapter,
    store: { ...h.store, durable: true },
    freeAccessConfirmed: true,
  };
  const result = await runBudgetedRepair(input(), deps);
  assert.partialDeepStrictEqual(result, {
    attempted: true,
    state: "review",
    reason: "reconciliation_required",
    result: { ok: false },
  });
  assert(!JSON.stringify(result).includes("diff"));
  assert.partialDeepStrictEqual(await runBudgetedRepair(input(2), deps), {
    attempted: false,
    reason: "reconciliation_required",
  });
  assert.equal(h.calls(), 1);
});

test("reject empty patches, forged file lists, path tricks, mode changes and extra protected edits", async () => {
  const baseline = await mock(input().request);
  assert(baseline.ok);
  const { diff } = baseline;
  for (const change of [
    { files: [], diff: "" },
    { files: ["test.spec.ts"] },
    { diff: diff.replaceAll("style.css", "../style.css") },
    { diff: diff.replace("100644", "100755") },
    { diff: diff + diff.replaceAll("style.css", "acceptance.spec.ts") },
    { diff: diff.replace("-body", "-wrong") },
    { diff: diff + "unrelated instructions\n" },
  ]) {
    const h = harness("mock", async () => ({ ...baseline, ...change }));
    const result = await h.run(input());
    assert.partialDeepStrictEqual(result, {
      attempted: true,
      result: { ok: false, error: "invalid_change" },
    });
    assert(!JSON.stringify(result).includes("diff"));
  }
});

test("a missing reservation response never authorizes dispatch", async () => {
  const h = harness();
  const store: BudgetStore = {
    durable: false,
    async transaction<T>() {
      return undefined as T;
    },
  };
  const result = await runBudgetedRepair(input(), {
    store,
    adapter: h.adapter,
  });
  assert.partialDeepStrictEqual(result, {
    attempted: false,
    reason: "store_unavailable",
  });
  assert.equal(h.calls(), 0);
});

test("malformed adapter receipts cannot release patches or leak provider text", async () => {
  const h = harness("fixture", async (request) => {
    const result = await mock(request);
    return {
      ...result,
      usage: { ...result.usage, modelSteps: -1 },
      extra: "secret",
    };
  });
  const result = await h.run(input());
  assert.partialDeepStrictEqual(result, {
    state: "review",
    result: { ok: false, error: "invalid_result" },
  });
  assert(!JSON.stringify([result, await h.read()]).includes("secret"));
});
