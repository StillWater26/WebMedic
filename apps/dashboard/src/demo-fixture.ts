import type { WebMedicReportSource } from "../../../packages/agents/reporting/report-data.ts";
import type { Issue, Run, RunEvent, VerificationResult } from "../../../packages/contracts/index.ts";

export type DashboardRun = Run & { id?: string; runId?: string; status?: string; createdAt?: string };
export type DashboardRunDetail = {
  run: DashboardRun;
  issues: WebMedicReportSource["issues"];
  attempts: WebMedicReportSource["attempts"];
  results: WebMedicReportSource["results"];
  mode: "live" | "fixture";
};
export type DashboardFixture = {
  run: DashboardRun;
  detail: DashboardRunDetail;
  events: RunEvent[];
  baselineChecks: Array<{width:number;height:number;path:string;blocked:boolean;receiver:string;point:{x:number;y:number}}>;
};

/** Clearly labelled local data so Person 3 can preview the dashboard without Person 1's API. */
export function createDashboardFixture(): DashboardFixture {
  const runId = "sample-dashboard-001";
  const candidateSha = "a1b2c3d4e5f6071829384b5c6d7e8f9012345678";
  const issue: Issue = {
    id: "ISSUE-001", runId, source: "functional", status: "ready_for_review", severity: "high",
    title: "Mobile checkout confirmation is delayed", route: "/checkout", viewport: [390, 844],
    files: ["src/checkout/Confirmation.tsx"],
    observed: "After submitting checkout on a narrow viewport, the confirmation panel appears only after an inconsistent delay.",
    steps: ["Open /checkout at 390 × 844", "Submit a valid checkout", "Observe the confirmation panel"],
    requiredChanges: ["Stabilise the confirmation state transition", "Preserve desktop checkout behaviour"],
    acceptanceCriteria: ["Confirmation appears after successful submission", "No duplicate submission is triggered"],
    evidence: [{ kind: "screenshot", path: "evidence/checkout-mobile.png" }, { kind: "log", path: "evidence/checkout-console.log" }],
  };
  const checks: VerificationResult["checks"] = [
    { name: "mobile-checkout", result: "pass", evidence: [{ kind: "screenshot", path: "evidence/mobile-checkout.png" }] },
    { name: "mobile-chat", result: "pass", evidence: [{ kind: "screenshot", path: "evidence/mobile-chat.png" }] },
    { name: "desktop-checkout", result: "pass", evidence: [{ kind: "screenshot", path: "evidence/desktop-checkout.png" }] },
    { name: "desktop-chat", result: "pass", evidence: [{ kind: "screenshot", path: "evidence/desktop-chat.png" }] },
    { name: "build", result: "pass", evidence: [{ kind: "log", path: "evidence/build.log" }] },
    { name: "tests", result: "fail", evidence: [{ kind: "log", path: "evidence/tests.log" }] },
  ];
  const run: DashboardRun = {
    id: runId, projectId: "webmedic-demo", baseSha: "0123456789abcdef0123456789abcdef01234567",
    status: "completed", agents: ["ux", "functional", "quality"],
    budget: { mode: "capped", currency: "USD", limitMinor: 500, maxRequests: 30, maxAttemptsPerIssue: 2 },
    startedAt: "2026-12-22T01:10:00.000Z", endsAt: "2026-12-22T01:18:42.000Z",
  };
  const detail: DashboardRunDetail = {
    run, issues: [issue],
    attempts: [{ issueId: issue.id, attempt: 1, branch: "webmedic/repair-issue-001", baseSha: run.baseSha, candidateSha, diffPath: "evidence/checkout-fix.diff" }],
    results: [{ issueId: issue.id, candidateSha, checks, gate: "pass", prUrl: "https://github.com/example/webmedic/pull/42" }],
    mode: "fixture",
  };
  const eventRows: RunEvent[] = [
    [1, "run.started", "Night Shift run started for the configured target."],
    [2, "scout.issue_detected", "Scout recorded a delayed mobile checkout confirmation."],
    [3, "diagnosis.completed", "Investigation attached browser evidence and a suspected state-transition issue."],
    [4, "repair.candidate_created", "A candidate change was recorded for ISSUE-001."],
    [5, "verification.completed", "Five checks passed; the tests check failed."],
    [6, "run.completed", "Run completed. The issue remains unverified pending human review."],
  ].map(([seq, type, message]) => ({ version: 1, runId, seq: Number(seq), at: new Date(Date.parse("2026-12-22T01:10:00.000Z") + (Number(seq) - 1) * 90_000).toISOString(), type: String(type), message: String(message) }));
  return {
    run, detail, events: eventRows,
    baselineChecks: [
      { width: 390, height: 844, path: "evidence/checkout-mobile.png", blocked: true, receiver: "Chat widget", point: { x: 195, y: 422 } },
      { width: 1440, height: 900, path: "evidence/checkout-desktop.png", blocked: false, receiver: "Checkout button", point: { x: 720, y: 450 } },
    ],
  };
}

