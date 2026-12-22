import assert from "node:assert/strict";
import test from "node:test";
import { createDashboardFixture } from "../apps/dashboard/src/demo-fixture.ts";
import { buildWebMedicReportData } from "../packages/agents/reporting/report-data.ts";
import { deriveWebMedicVerdict } from "../packages/agents/reporting/report-data.ts";

test("dashboard fixture is the single source for the Morning Report hand-off", () => {
  const fixture = createDashboardFixture();
  const report = buildWebMedicReportData({
    run: { ...fixture.detail.run, finishedAt: fixture.detail.run.endsAt, mode: "sample" },
    issues: fixture.detail.issues,
    attempts: fixture.detail.attempts,
    results: fixture.detail.results,
    events: fixture.events,
    mode: "sample",
  });

  assert.equal(report.runId, fixture.run.id);
  assert.equal(report.source, "sample");
  assert.equal(report.chapters.length, 5);
  assert.equal(report.meta.metrics.length, 3);
  assert.equal(report.chapters[0].headline, fixture.detail.issues[0].title);
  assert.equal(report.chapters[3].evidence.type, "verdict_stamp");

  const verification = report.chapters[3].evidence;
  assert.equal(verification.type, "verdict_stamp");
  if (verification.type !== "verdict_stamp") return;
  assert.deepEqual(
    verification.checks.map((check) => [check.name, check.result]),
    fixture.detail.results[0].checks.map((check) => [check.name, check.result]),
  );

  const attempt = fixture.detail.attempts[0];
  const result = fixture.detail.results[0];
  assert.equal(deriveWebMedicVerdict(
    { attempted: true, applied: false, candidateSha: attempt.candidateSha, diff: "" },
    { candidateSha: result.candidateSha, gate: result.gate, skipped: false, checks: result.checks },
  ), "NOT VERIFIED");
});
