import {
  lstat,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { basename, join, posix, resolve, sep } from "node:path";
import { z } from "zod";
import { Issue, Project, RepairAttempt, Run } from "../../contracts/index.ts";
import {
  demoSha,
  isActiveWorkspace,
  type Workspace,
} from "../../workspace/index.ts";
import {
  runBudgetedRepair,
  validateChanges,
  type RepairInput,
} from "../../budget/index.ts";
import { attemptKey } from "../../budget/ledger.ts";
import type { TirionResult } from "../../adapters/tirion/index.ts";
import { materialize } from "./candidate.ts";
import { buildRepairPrompt, type Observations } from "./prompt.ts";

export { buildRepairPrompt } from "./prompt.ts";
export { checkCandidate } from "./candidate.ts";
export type RepairOptions = Omit<RepairInput, "request"> & {
  workspace: Workspace;
  issue: Issue;
  checks?: Observations;
  runDir: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxModelRequests?: number;
};
type Proposal = RepairAttempt & {
  diff: string;
  diffPath: string;
  file: "style.css";
  linesAdded: number;
  linesRemoved: number;
  explanation: string;
};
type Receipt = Pick<TirionResult, "source" | "provider" | "exitCode" | "usage">;
type Dependencies = Parameters<typeof runBudgetedRepair>[1] & {
  // Worker capabilities, never derived from issue content or adapter output.
  preview?: boolean;
  authorizeCandidate?: (proposal: Readonly<Proposal>) => Promise<boolean>;
};
export type RepairResult =
  | ({
      status: "failed" | "deferred" | "needs_review";
      error: string;
      attempted: boolean;
      applied: false;
      receipt?: Receipt;
    } & Partial<RepairAttempt>)
  | (Proposal & {
      status: "proposed" | "preview";
      attempted: true;
      applied: false;
      receipt: Receipt;
    })
  | (Proposal & {
      status: "candidate";
      attempted: true;
      applied: true;
      candidateSha: string;
      receipt: Receipt;
    });

const safeId = z
  .string()
  .max(100)
  .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/)
  .refine(
    (id) => !id.includes("..") && !id.endsWith(".") && !id.endsWith(".lock"),
  );
const config = z.object({
  task: attemptKey,
  run: Run.pick({ id: true, projectId: true, budget: true, baseSha: true }),
  issue: Issue,
  project: Project,
  runDir: z.string().min(1),
  timeoutMs: z.int().positive().max(120000).default(120000),
  maxModelRequests: z.int().positive().max(5).default(3),
  signal: z.instanceof(AbortSignal).optional(),
});

export function describePatch(diff: string) {
  const lines = diff.split("\n").slice(4);
  const added = lines.filter((line) => line.startsWith("+"));
  const removed = lines.filter((line) => line.startsWith("-"));
  const offset = (edits: string[]) =>
    edits.length === 1 && /^[+-]\s*bottom:\s*(\d+px);\s*$/.exec(edits[0])?.[1];
  const from = offset(removed),
    to = offset(added);
  const change =
    from && to
      ? `Change the bottom offset from ${from} to ${to}`
      : "Adjust style.css";
  return {
    linesAdded: added.length,
    linesRemoved: removed.length,
    explanation: `${change} to address the mobile Checkout and Chat overlap. Both actions require verification.`,
  };
}

const busy = new WeakSet<Workspace>();
export async function repair(
  input: RepairOptions,
  deps: Dependencies,
): Promise<RepairResult> {
  const parsed = config.safeParse(input);
  const invalid = {
    status: "failed",
    attempted: false,
    applied: false,
    error: "invalid_input",
  } as const;
  if (!parsed.success) return invalid;
  const {
    issue,
    run,
    project,
    task,
    runDir,
    signal,
    timeoutMs,
    maxModelRequests,
  } = parsed.data;
  const { workspace } = input;
  if (
    !isActiveWorkspace(workspace) ||
    workspace.baseSha !== demoSha ||
    run.baseSha !== workspace.baseSha ||
    !safeId.safeParse(run.id).success ||
    !safeId.safeParse(issue.id).success ||
    run.id !== task.runId ||
    run.id !== issue.runId ||
    issue.id !== task.issueId ||
    project.id !== run.projectId ||
    !issue.route ||
    !project.routes.includes(issue.route) ||
    basename(runDir) !== run.id
  )
    return invalid;
  const attempt = RepairAttempt.parse({
    issueId: issue.id,
    attempt: task.attempt,
    baseSha: run.baseSha,
    branch: `webmedic/${run.id}/${issue.id}-${task.attempt}`,
  });
  const skipped = { ...attempt, attempted: false, applied: false } as const;
  if (signal?.aborted)
    return { ...skipped, status: "deferred", error: "cancelled" };
  if (busy.has(workspace))
    return { ...skipped, status: "deferred", error: "workspace_busy" };
  busy.add(workspace);
  let receipt: Receipt | undefined;
  let stage = "unsupported_issue";
  try {
    const prompt = buildRepairPrompt(issue, input.checks);
    stage = "invalid_evidence_directory";
    const directory = await realpath(runDir);
    if (
      directory !== resolve(runDir) ||
      !(await lstat(directory)).isDirectory() ||
      (directory + sep).startsWith(workspace.directory + sep)
    )
      throw new Error();
    stage = "invalid_base";
    if (!(await validateChanges(workspace, project, undefined, signal)))
      throw new Error();
    const stylesheet = await readFile(join(workspace.directory, "style.css"), {
      encoding: "utf8",
      signal,
    });
    stage = "dispatch";
    const decision = await runBudgetedRepair(
      {
        run,
        project,
        task,
        request: {
          baseSha: run.baseSha,
          prompt,
          stylesheet,
          maxModelRequests,
          timeoutMs,
          signal,
        },
      },
      deps,
    );
    if (!decision.attempted)
      return { ...skipped, status: decision.status, error: decision.reason };
    const { result } = decision;
    const { source, provider, exitCode, usage } = result;
    receipt = { source, provider, exitCode, usage };
    if (!result.ok)
      return {
        ...attempt,
        attempted: true,
        applied: false,
        receipt,
        status: decision.state === "review" ? "needs_review" : "failed",
        error: decision.reason ?? result.error,
      };
    const { diff } = result;
    stage = "invalid_base";
    if (
      !isActiveWorkspace(workspace) ||
      !(await validateChanges(workspace, project, undefined, signal))
    )
      throw new Error();
    stage = "evidence";
    const folder = await mkdtemp(
      join(directory, `repair-${issue.id}-${task.attempt}-`),
    );
    const diffPath = posix.join(basename(folder), "style.diff");
    const path = join(directory, diffPath);
    await writeFile(path, diff, { flag: "wx", mode: 0o600, signal });
    const proposal: Proposal = {
      ...attempt,
      file: "style.css",
      diff,
      diffPath,
      ...describePatch(diff),
    };
    const proposed = {
      ...proposal,
      receipt,
      attempted: true,
      applied: false,
    } as const;
    stage = "authorization";
    const authorized =
      source === "live" &&
      (await deps.authorizeCandidate?.(Object.freeze({ ...proposal }))) ===
        true;
    if (!authorized && !(deps.preview && source !== "live"))
      return { ...proposed, status: "proposed" };
    stage = "materialization";
    const deadline = AbortSignal.timeout(30000);
    const sha = await materialize(
      workspace,
      project,
      proposal,
      signal ? AbortSignal.any([deadline, signal]) : deadline,
      authorized,
    );
    if (!sha) return { ...proposed, status: "preview" };
    return {
      ...proposed,
      status: "candidate",
      applied: true,
      candidateSha: sha,
    };
  } catch {
    return {
      ...attempt,
      status: stage === "materialization" ? "needs_review" : "failed",
      attempted: !!receipt,
      applied: false,
      receipt,
      error: signal?.aborted ? "cancelled" : stage,
    };
  } finally {
    busy.delete(workspace);
  }
}
