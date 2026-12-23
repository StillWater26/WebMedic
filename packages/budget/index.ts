import { z } from "zod";
import { Project, Run } from "../contracts/index.ts";
import {
  tirionRequest,
  type IdentifiedAdapter,
  type TirionRequest,
  type TirionResult,
} from "../adapters/tirion/index.ts";
import {
  metadata,
  tirionResult,
  type Failure,
} from "../adapters/tirion/result.ts";
import { approvedProject, validateProposal } from "./changes.ts";
import {
  attemptKey,
  reserve,
  settle,
  type AttemptKey,
  type BudgetStore,
} from "./ledger.ts";

export { validateChanges } from "./changes.ts";
export {
  createMemoryBudgetStore,
  reconcileAttempt,
  type BudgetStore,
  type Ledger,
  type AttemptKey,
} from "./ledger.ts";

const config = z.object({
  run: Run.pick({ id: true, projectId: true, baseSha: true, budget: true }),
  project: Project,
  task: attemptKey,
  request: tirionRequest,
});
export type RepairInput = {
  run: Pick<Run, "id" | "projectId" | "baseSha" | "budget">;
  project: Project;
  task: AttemptKey;
  request: TirionRequest;
};
type Dependencies = {
  store: BudgetStore;
  adapter: IdentifiedAdapter;
  // Trusted worker configuration only. An account or a low estimate is insufficient.
  freeAccessConfirmed?: boolean;
};

function reject(result: TirionResult, error: Failure): TirionResult {
  const { source, provider, exitCode, usage } = result;
  return { ok: false, source, provider, exitCode, usage, error };
}

async function invoke(
  adapter: IdentifiedAdapter,
  request: z.output<typeof tirionRequest>,
): Promise<TirionResult> {
  const deadline = AbortSignal.timeout(request.timeoutMs);
  const signal = request.signal
    ? AbortSignal.any([deadline, request.signal])
    : deadline;
  const unknown = {
    ...metadata(adapter.source),
    ok: false as const,
    error: "execution" as const,
  };
  let result: TirionResult = unknown;
  try {
    signal.throwIfAborted();
    const response = tirionResult.safeParse(
      await adapter({ ...request, signal }),
    ).data;
    if (
      !response ||
      response.source !== adapter.source ||
      (response.ok && response.exitCode !== 0)
    )
      return reject(unknown, "invalid_result");
    result = response;
    if (
      result.ok &&
      !(await validateProposal(result, request.stylesheet, signal))
    ) {
      result = reject(result, "invalid_change");
    }
  } catch {
    result = reject(result, "execution");
  }
  if (signal.aborted && (result.ok || result.error !== "cleanup"))
    return reject(
      result,
      signal.reason === deadline.reason ? "timeout" : "cancelled",
    );
  return result;
}

export async function runBudgetedRepair(
  input: RepairInput,
  { store, adapter, freeAccessConfirmed }: Dependencies,
) {
  const parsed = config.safeParse(input);
  if (!parsed.success)
    return {
      attempted: false,
      status: "needs_review",
      reason: "invalid_input",
    } as const;
  const { task, run, project, request } = parsed.data;
  if (
    task.runId !== run.id ||
    run.projectId !== project.id ||
    run.baseSha !== request.baseSha ||
    !approvedProject(project) ||
    !["mock", "fixture", "live"].includes(adapter.source)
  )
    return {
      attempted: false,
      status: "needs_review",
      reason: "invalid_input",
    } as const;
  if (request.signal?.aborted)
    return {
      attempted: false,
      status: "deferred",
      reason: "cancelled",
    } as const;
  try {
    const reason = await reserve(
      store,
      task,
      run.budget,
      adapter.source,
      freeAccessConfirmed === true,
    );
    if (reason !== "reserved")
      return {
        attempted: false,
        status: reason === "attempt_limit" ? "needs_review" : "deferred",
        reason: reason ?? "store_unavailable",
      } as const;
  } catch {
    return {
      attempted: false,
      status: "deferred",
      reason: "store_unavailable",
    } as const;
  }
  const result = await invoke(adapter, request);
  try {
    const state = await settle(store, task, result);
    if (state !== "finished" && state !== "review")
      throw new Error("Missing settlement");
    if (state === "review" && result.ok)
      return {
        attempted: true,
        state,
        reason: "reconciliation_required",
        result: reject(result, "invalid_result"),
      } as const;
    return { attempted: true, state, result } as const;
  } catch {
    // The worker must reconcile the durable reservation before using any patch.
    return {
      attempted: true,
      state: "review",
      reason: "store_unavailable",
      result: reject(result, "execution"),
    } as const;
  }
}
