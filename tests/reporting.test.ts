import { test } from "node:test";
import assert from "node:assert/strict";
import { renderReport } from "../packages/agents/reporting/index.ts";

const issue = {
  id: "ISSUE-1", runId: "run-1", title: "Mobile checkout is blocked", severity: "high",
  status: "needs_review", route: "/cart", observed: "Chat intercepts checkout.",
  evidence: [{ kind: "screenshot", path: "before/ISSUE-1/mobile.png" }],
};
const sixChecks = ["mobile-checkout", "mobile-chat", "desktop-checkout", "desktop-chat", "build", "tests"]
  .map((name) => ({ name, result: "pass", evidence: [{ kind: "screenshot", path: `after/${name}.png` }] }));
const input = (overrides: Record<string, unknown> = {}) => ({
  run: { id: "run-1", status: "completed", startedAt: "2026-12-22T00:00:00Z", finishedAt: "2026-12-22T00:15:00Z" },
  report: { runId: "run-1", issues: [issue], results: [], requests: 2, costMinor: null, currency: "INR" },
  events: [{ seq: 1, timestamp: "2026-12-22T00:01:00Z", type: "diagnosis", message: "Issue detected" }],
  attempts: [],
  ...overrides,
}) as never;

test("report puts unresolved human actions first and does not fabricate repairs", () => {
  const markdown = renderReport(input());
  assert.ok(markdown.indexOf("Human actions first") < markdown.indexOf("At a glance"));
  assert.match(markdown, /No repair is recorded as verified/i);
  assert.match(markdown, /Unknown \/ not supplied/);
  assert.match(markdown, /Issue detected/);
});

test("a candidate is verified only with all required checks, exact latest attempt and passing gate", () => {
  const markdown = renderReport(input({
    report: { runId: "run-1", issues: [{ ...issue, status: "resolved" }], results: [{ issueId: "ISSUE-1", candidateSha: "a".repeat(40), gate: "pass", checks: sixChecks, prUrl: "https://github.com/example/repo/pull/1" }], requests: 1, costMinor: 4, currency: "INR" },
    attempts: [{ issueId: "ISSUE-1", attempt: 1, candidateSha: "a".repeat(40), diffPath: "patches/fix.diff" }],
    shift: { startUtc: "2026-12-22T00:00:00Z", endUtc: "2026-12-22T01:00:00Z", runIds: ["run-1"], evidence: ["screenshots/mobile.png"] },
  }));
  assert.match(markdown, /VERIFIED/);
  assert.match(markdown, /github.com\/example\/repo\/pull\/1/);
  assert.match(markdown, /screenshots\/mobile.png/);
});

test("a mismatched latest attempt prevents a stale result from being called fixed", () => {
  const markdown = renderReport(input({
    report: { runId: "run-1", issues: [{ ...issue, status: "resolved" }], results: [{ issueId: "ISSUE-1", candidateSha: "a".repeat(40), gate: "pass", checks: sixChecks }], requests: 1, costMinor: null, currency: "INR" },
    attempts: [{ issueId: "ISSUE-1", attempt: 2, candidateSha: "b".repeat(40) }],
  }));
  assert.doesNotMatch(markdown, /\*\*VERIFIED\*\*/);
  assert.match(markdown, /No repair is recorded as verified/i);
});

test("untrusted Markdown is escaped", () => {
  const markdown = renderReport(input({
    report: { runId: "run-1", issues: [{ ...issue, title: "<script>alert(1)</script> | title" }], results: [], requests: 0, costMinor: null, currency: "INR" },
  }));
  assert.doesNotMatch(markdown, /<script>/);
  assert.match(markdown, /&lt;script&gt;/);
});
