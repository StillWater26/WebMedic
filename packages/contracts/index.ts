import { z } from "zod";
export const RunStatus = z.enum([
  "queued",
  "running",
  "stopping",
  "stopped",
  "completed",
  "failed",
]);
export type RunStatus = z.infer<typeof RunStatus>;
export const IssueStatus = z.enum([
  "detected",
  "queued",
  "repairing",
  "verifying",
  "gate_pending",
  "ready_for_review",
  "needs_review",
  "deferred",
]);
export type IssueStatus = z.infer<typeof IssueStatus>;
export const Source = z.enum(["ux", "performance", "functional", "quality"]);
export type Source = z.infer<typeof Source>;
export const Evidence = z.object({
  kind: z.enum(["screenshot", "trace", "metric", "diff", "log"]),
  path: z.string().min(1),
});
export type Evidence = z.infer<typeof Evidence>;
export const Budget = z.object({
  mode: z.enum(["free", "capped"]),
  currency: z.string().min(1),
  limitMinor: z.int().nonnegative(),
  maxRequests: z.int().nonnegative(),
  maxAttemptsPerIssue: z.int().nonnegative(),
});
export type Budget = z.infer<typeof Budget>;
export const Project = z.object({
  id: z.string().min(1),
  repo: z.string().min(1),
  baseBranch: z.string().min(1),
  routes: z.array(z.string().min(1)),
  allowedPaths: z.array(z.string().min(1)),
  runnerProfile: z.string().min(1),
});
export type Project = z.infer<typeof Project>;
export const Run = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  baseSha: z.string().min(1),
  status: RunStatus,
  agents: z.array(Source),
  budget: Budget,
  startedAt: z.string().min(1).optional(),
  endsAt: z.string().min(1),
});
export type Run = z.infer<typeof Run>;
export const AgentTask = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  issueId: z.string().min(1).optional(),
  step: z.string().min(1),
  state: z.enum(["pending", "running", "done", "failed"]),
  attempt: z.int().nonnegative(),
  idempotencyKey: z.string().min(1),
  checkpointRef: z.string().min(1).optional(),
});
export type AgentTask = z.infer<typeof AgentTask>;
export const Issue = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  source: Source,
  status: IssueStatus,
  severity: z.enum(["critical", "high", "medium", "low"]),
  title: z.string().min(1),
  route: z.string().min(1).optional(),
  viewport: z.tuple([z.int().positive(), z.int().positive()]).optional(),
  files: z.array(z.string().min(1)),
  observed: z.string().min(1),
  steps: z.array(z.string().min(1)),
  requiredChanges: z.array(z.string().min(1)),
  acceptanceCriteria: z.array(z.string().min(1)),
  evidence: z.array(Evidence),
});
export type Issue = z.infer<typeof Issue>;
export const RepairAttempt = z.object({
  issueId: z.string().min(1),
  attempt: z.int().nonnegative(),
  branch: z.string().min(1),
  baseSha: z.string().min(1),
  candidateSha: z.string().min(1).optional(),
  diffPath: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
});
export type RepairAttempt = z.infer<typeof RepairAttempt>;
export const VerificationResult = z.object({
  issueId: z.string().min(1),
  candidateSha: z.string().min(1),
  checks: z.array(
    z.object({
      name: z.string().min(1),
      result: z.enum(["pass", "fail", "unknown"]),
      evidence: z.array(Evidence),
    }),
  ),
  gate: z.enum(["pending", "pass", "fail", "unknown"]),
  prUrl: z.string().min(1).optional(),
});
export type VerificationResult = z.infer<typeof VerificationResult>;
export const RunEvent = z.object({
  version: z.literal(1),
  runId: z.string().min(1),
  seq: z.int().nonnegative(),
  at: z.string().min(1),
  type: z.string().min(1),
  taskId: z.string().min(1).optional(),
  issueId: z.string().min(1).optional(),
  message: z.string().min(1),
});
export type RunEvent = z.infer<typeof RunEvent>;
export const Report = z.object({
  runId: z.string().min(1),
  issues: z.array(Issue),
  results: z.array(VerificationResult),
  requests: z.int().nonnegative(),
  costMinor: z.int().nonnegative().nullable(),
  currency: z.string().min(1),
  markdownPath: z.string().min(1),
});
export type Report = z.infer<typeof Report>;
