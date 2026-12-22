import test from "node:test";
import assert from "node:assert/strict";
import { deriveWebMedicVerdict, REQUIRED_WEBMEDIC_CHECKS } from "../packages/agents/reporting/report-data.ts";
import { WebMedicReportSchema } from "../packages/agents/reporting/web-schema.ts";
import { sampleReport001, sampleReport002 } from "../packages/agents/reporting/mock-data.ts";

const candidateSha = "a".repeat(40);
const completeChecks = REQUIRED_WEBMEDIC_CHECKS.map((name) => ({ name, result: "pass" as const, critical: true }));
const repair = { attempted: true, applied: true, candidateSha, diff: "diff --git a/a b/a\n+change" };

 test("sample case 001 is 5/6 and needs human review", () => {
  const parsed = WebMedicReportSchema.parse(sampleReport001);
  const repairEvidence = parsed.chapters[2].evidence;
  const verification = parsed.chapters[3].evidence;
  assert.equal(repairEvidence.type, "code_diff");
  assert.equal(verification.type, "verdict_stamp");
  if (repairEvidence.type !== "code_diff" || verification.type !== "verdict_stamp") return;
  assert.equal(verification.checks.filter((check) => check.result === "pass").length, 5);
  assert.equal(verification.checks.length, 6);
  assert.equal(deriveWebMedicVerdict(
    { attempted: repairEvidence.attempted, applied: repairEvidence.applied, candidateSha: repairEvidence.candidateSha, diff: repairEvidence.diff ?? "" },
    { candidateSha: verification.candidateSha, gate: verification.gate, skipped: verification.skipped === true, checks: verification.checks },
  ), "NEEDS HUMAN REVIEW");
});

test("sample case 002 has no repair and is not verified", () => {
  const parsed = WebMedicReportSchema.parse(sampleReport002);
  const repairEvidence = parsed.chapters[2].evidence;
  const verification = parsed.chapters[3].evidence;
  assert.equal(repairEvidence.type, "code_diff");
  assert.equal(verification.type, "verdict_stamp");
  if (repairEvidence.type !== "code_diff" || verification.type !== "verdict_stamp") return;
  assert.equal(repairEvidence.attempted, false);
  assert.equal(repairEvidence.diff, undefined);
  assert.equal(deriveWebMedicVerdict(
    { attempted: repairEvidence.attempted, applied: repairEvidence.applied, candidateSha: repairEvidence.candidateSha, diff: repairEvidence.diff ?? "" },
    { candidateSha: verification.candidateSha, gate: verification.gate, skipped: verification.skipped === true, checks: verification.checks },
  ), "NOT VERIFIED");
});

test("a candidate is verified only when all six required checks pass for its applied SHA", () => {
  assert.equal(deriveWebMedicVerdict(repair, { candidateSha, gate: "pass", skipped: false, checks: completeChecks }), "VERIFIED");
  assert.equal(deriveWebMedicVerdict(repair, { candidateSha: "b".repeat(40), gate: "pass", skipped: false, checks: completeChecks }), "NOT VERIFIED");
});

test("missing required checks cannot produce a verified stamp", () => {
  const partial = completeChecks.slice(0, 5);
  assert.equal(deriveWebMedicVerdict(repair, { candidateSha, gate: "pass", skipped: false, checks: partial }), "NEEDS HUMAN REVIEW");
});

test("critical failed checks produce FAILED only for the matching applied candidate", () => {
  const criticalFailure = completeChecks.map((check, index) => index === 0 ? { ...check, result: "fail" as const } : check);
  assert.equal(deriveWebMedicVerdict(repair, { candidateSha, gate: "fail", skipped: false, checks: criticalFailure }), "FAILED");
  assert.equal(deriveWebMedicVerdict({ ...repair, applied: false }, { candidateSha, gate: "fail", skipped: false, checks: criticalFailure }), "NOT VERIFIED");
});

test("skipped verification is never a verified pass", () => {
  assert.equal(deriveWebMedicVerdict(repair, { candidateSha, gate: "unknown", skipped: true, checks: completeChecks }), "NOT VERIFIED");
});

test("aggregate verdict supports separate candidate SHAs across multiple issues", async () => {
  const { deriveAggregateWebMedicVerdict } = await import("../packages/agents/reporting/report-data.ts");
  const secondSha = "b".repeat(40);
  const passed = (sha: string) => ({ candidateSha: sha, gate: "pass" as const, skipped: false, checks: completeChecks });
  const appliedRepair = (sha: string) => ({ attempted: true, applied: true, candidateSha: sha, diff: "present", diffPresent: true });
  assert.equal(deriveAggregateWebMedicVerdict([
    { issueId: "UX-01", repair: appliedRepair(candidateSha), verification: passed(candidateSha) },
    { issueId: "UX-02", repair: appliedRepair(secondSha), verification: passed(secondSha) },
  ]), "VERIFIED");
  assert.equal(deriveAggregateWebMedicVerdict([
    { issueId: "UX-01", repair: appliedRepair(candidateSha), verification: passed(candidateSha) },
    { issueId: "UX-02", repair: { ...appliedRepair(secondSha), applied: false }, verification: passed(secondSha) },
  ]), "NEEDS HUMAN REVIEW");
});

test("builder creates all five data-driven chapters from persisted contracts without inventing a repair", async () => {
  const { buildWebMedicReportData } = await import("../packages/agents/reporting/report-data.ts");
  const report = buildWebMedicReportData({
    run: {
      id: "run-no-repair",
      projectId: "demo",
      baseSha: "c".repeat(40),
      status: "completed",
      agents: ["ux"],
      budget: { mode: "capped", currency: "USD", limitMinor: 1000, maxRequests: 10, maxAttemptsPerIssue: 2 },
      startedAt: "2026-12-23T00:00:00.000Z",
      endsAt: "2026-12-23T00:30:00.000Z",
      finishedAt: "2026-12-23T00:30:00.000Z",
    },
    issues: [{
      id: "UX-001", runId: "run-no-repair", source: "ux", status: "detected", severity: "high",
      title: "Checkout button is obstructed", route: "/cart", viewport: [390, 844], files: [],
      observed: "Support panel covers the checkout target.", steps: [], requiredChanges: [], acceptanceCriteria: [], evidence: [],
      diagnosis: { target: "#checkout", finding: "Hit test intercepted", confidence: "High", confidenceBasis: "Observed hit-test output" },
      browserTrace: [{ at: "00:12:08.652", event: "HIT_TEST_FAILED", detail: "#checkout" }],
    }],
    attempts: [],
    results: [],
    events: [],
    mode: "live",
  });
  assert.equal(report.chapters.length, 5);
  assert.equal(report.source, "live");
  assert.equal(report.chapters[2].evidence.type, "code_diff");
  if (report.chapters[2].evidence.type === "code_diff") {
    assert.equal(report.chapters[2].evidence.attempted, false);
    assert.equal(report.chapters[2].evidence.diff, undefined);
  }
  assert.match(report.chapters[1].evidence.type === "terminal_and_quote" ? report.chapters[1].evidence.logLines[0] : "", /HIT_TEST_FAILED/);
  assert.equal(report.chapters[3].evidence.type === "verdict_stamp" ? report.chapters[3].evidence.skipped : false, true);
});
