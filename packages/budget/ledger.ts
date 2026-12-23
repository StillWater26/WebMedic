import { isDeepStrictEqual } from "node:util";
import { AgentTask, type Budget } from "../contracts/index.ts";
import type { TirionResult } from "../adapters/tirion/index.ts";
import type { Failure } from "../adapters/tirion/result.ts";

export const attemptKey = AgentTask.pick({
  runId: true,
  idempotencyKey: true,
}).extend({
  issueId: AgentTask.shape.issueId.unwrap(),
  attempt: AgentTask.shape.attempt.positive(),
});
export type AttemptKey = ReturnType<typeof attemptKey.parse>;
type Source = TirionResult["source"];
type Receipt = Pick<TirionResult, "provider" | "exitCode" | "usage"> & {
  error: Failure | null;
};
type Entry = AttemptKey & {
  state: "reserved" | "review" | "finished" | "reconciled";
  receipt?: Receipt;
  checkpointRef?: string;
};
type Reason =
  | "zero_budget"
  | "attempt_limit"
  | "duplicate"
  | "out_of_order"
  | "reconciliation_required"
  | "free_access_unconfirmed"
  | "durable_store_required"
  | "policy_changed";
export type Ledger = {
  policy?: { budget: Budget; source: Source };
  entries: Entry[];
  deferrals: (AttemptKey & { reason: Reason })[];
};

// P1 must commit the mutation atomically before resolving. Never run external
// work inside this transaction. A missing receipt is a charged reservation.
export type BudgetStore = {
  durable: boolean;
  transaction<T>(runId: string, update: (ledger: Ledger) => T): Promise<T>;
};

export function createMemoryBudgetStore(): BudgetStore {
  const runs = new Map<string, Ledger>();
  return {
    durable: false,
    async transaction(runId, update) {
      const ledger = structuredClone(
        runs.get(runId) ?? { entries: [], deferrals: [] },
      );
      const result = update(ledger);
      runs.set(runId, structuredClone(ledger));
      return result;
    },
  };
}

export function reserve(
  store: BudgetStore,
  key: AttemptKey,
  budget: Budget,
  source: Source,
  freeAccessConfirmed: boolean,
) {
  return store.transaction(key.runId, (ledger): Reason | "reserved" => {
    const { entries, deferrals } = ledger;
    const deny = (reason: Reason) => {
      if (
        !deferrals.some(
          (d) => d.idempotencyKey === key.idempotencyKey && d.reason === reason,
        )
      )
        deferrals.push({ ...key, reason });
      return reason;
    };
    const policy = { budget, source };
    if (ledger.policy && !isDeepStrictEqual(ledger.policy, policy))
      return deny("policy_changed");
    ledger.policy = policy;
    if (entries.some((e) => e.state === "reserved" || e.state === "review"))
      return deny("reconciliation_required");
    const attempts = entries.filter((e) => e.issueId === key.issueId).length;
    if (
      entries.some((e) => e.idempotencyKey === key.idempotencyKey) ||
      key.attempt <= attempts
    )
      return deny("duplicate");
    if (attempts >= budget.maxAttemptsPerIssue) return deny("attempt_limit");
    if (key.attempt !== attempts + 1) return deny("out_of_order");
    if (
      entries.length >= budget.maxRequests ||
      (budget.mode === "capped" && budget.limitMinor === 0)
    )
      return deny("zero_budget");
    // M4 has no enforceable monetary ceiling. Even capped runs require free access.
    if (source === "live" && !freeAccessConfirmed)
      return deny("free_access_unconfirmed");
    if (source === "live" && store.durable !== true)
      return deny("durable_store_required");
    entries.push({ ...key, state: "reserved" });
    return "reserved";
  });
}

function findEntry(ledger: Ledger, key: AttemptKey) {
  const entry = ledger.entries.find(
    (e) =>
      e.idempotencyKey === key.idempotencyKey &&
      e.issueId === key.issueId &&
      e.attempt === key.attempt,
  );
  if (!entry || entry.runId !== key.runId)
    throw new Error("Missing reservation");
  return entry;
}

export function settle(
  store: BudgetStore,
  key: AttemptKey,
  result: TirionResult,
) {
  return store.transaction(key.runId, (ledger) => {
    const entry = findEntry(ledger, key);
    if (entry.state !== "reserved")
      throw new Error("Reservation already settled");
    const { provider, exitCode, usage } = result;
    const error = result.ok ? null : result.error;
    entry.receipt = { provider, exitCode, usage, error };
    const uncertain =
      error === "timeout" ||
      error === "cancelled" ||
      error === "cleanup" ||
      error === "invalid_result" ||
      (error === "execution" && exitCode === null) ||
      (result.source === "live" &&
        (usage.modelSteps === null || usage.providerRequestAttempts === null));
    entry.state = uncertain ? "review" : "finished";
    return entry.state;
  });
}

// Only the worker may acknowledge a stopped/reconciled attempt. Never refund
// a slot, infer missing usage, or let the same attempt execute a second time.
export function reconcileAttempt(
  store: BudgetStore,
  task: AttemptKey,
  checkpointRef: string,
) {
  const key = attemptKey.parse(task);
  const ref = AgentTask.shape.checkpointRef
    .unwrap()
    .trim()
    .parse(checkpointRef);
  return store.transaction(key.runId, (ledger) => {
    const entry = findEntry(ledger, key);
    if (entry.state === "reconciled" && entry.checkpointRef === ref) return;
    if (entry.state !== "reserved" && entry.state !== "review")
      throw new Error("No pending reconciliation");
    entry.state = "reconciled";
    entry.checkpointRef = ref;
  });
}
