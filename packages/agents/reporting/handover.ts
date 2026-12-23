import type { Issue, RepairAttempt, RunEvent, VerificationResult } from "../../contracts/index.ts";

type RecordLike = Record<string, unknown>;
export type ComicPanel = {
  agent: string;
  icon: string;
  title: string;
  caption: string;
  tone: "good" | "bad" | "wait";
  facts: string[];
};
const REQUIRED = ["mobile-checkout", "mobile-chat", "desktop-checkout", "desktop-chat", "build", "tests"];
const obj = (value: unknown): RecordLike => value && typeof value === "object" ? value as RecordLike : {};
const arr = (value: unknown): RecordLike[] => Array.isArray(value) ? value.map(obj) : [];
const str = (value: unknown, fallback = "not recorded") => typeof value === "string" && value.trim() ? value : fallback;

function verifiedIssue(issue: RecordLike, results: RecordLike[], attempts: RecordLike[]): boolean {
  const result = [...results].reverse().find((item) => item.issueId === issue.id);
  const latest = attempts.filter((item) => item.issueId === issue.id).sort((a, b) => Number(b.attempt ?? 0) - Number(a.attempt ?? 0))[0];
  const checks = arr(result?.checks);
  const names = new Set(checks.map((check) => str(check.name, "").toLowerCase()));
  return result?.gate === "pass" && checks.length >= REQUIRED.length &&
    REQUIRED.every((name) => names.has(name)) && checks.every((check) => check.result === "pass") &&
    typeof latest?.diffPath === "string" && Boolean(latest.diffPath.trim()) &&
    latest.applied !== false && latest.attempted !== false && result?.skipped !== true &&
    Boolean(latest?.candidateSha) && latest?.candidateSha === result?.candidateSha &&
    latest?.deferred !== true && !latest?.error &&
    !["deferred", "needs_review", "gate_pending", "repairing", "verifying"].includes(str(issue.status, "").toLowerCase());
}

/** Six panels are derived only from persisted issues, attempts, checks and events. */
export function buildPanels(input: {
  runId: string;
  issues: Issue[];
  attempts: RepairAttempt[];
  results: VerificationResult[];
  events: RunEvent[];
  mode: "live" | "fixture" | "unknown";
}): ComicPanel[] {
  const issues = input.issues.map(obj);
  const attempts = input.attempts.map(obj);
  const results = input.results.map(obj);
  const events = input.events.map(obj).sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const fixed = issues.filter((issue) => verifiedIssue(issue, results, attempts));
  const open = issues.filter((issue) => !fixed.includes(issue));
  const checks = results.flatMap((result) => arr(result.checks));
  const failed = checks.filter((check) => check.result === "fail");
  const unknown = checks.filter((check) => check.result === "unknown");
  const gates = results.map((result) => str(result.gate, "unknown"));
  const latestEvent = (pattern: RegExp) => {
    const event = [...events].reverse().find((item) => pattern.test(`${item.stage ?? ""} ${item.type ?? ""} ${item.name ?? ""} ${item.message ?? ""}`));
    return event ? str(event.message ?? event.outcome ?? event.type) : "No matching event was recorded.";
  };
  const gatesOk = gates.length > 0 && gates.every((gate) => gate === "pass");
  return [
    { agent: "Night Shift", icon: "🌙", title: "The run begins", tone: "wait", caption: input.mode === "fixture" ? "A labelled fixture run—not live activity." : input.mode === "live" ? "A persisted live run, not a promise." : "Execution mode was not supplied by the API.", facts: [`Run ${input.runId}`, `${events.length} persisted events`] },
    { agent: "Detective", icon: "🔎", title: "The bug hunt", tone: issues.length ? "bad" : "wait", caption: issues.length ? `${issues.length} issue(s) recorded.` : "No issue records were supplied.", facts: issues.map((issue) => `${str(issue.severity, "severity unknown").toUpperCase()} · ${str(issue.title, str(issue.id))}`) },
    { agent: "Engineer", icon: "🛠️", title: "The repair attempt", tone: attempts.length ? "wait" : "bad", caption: attempts.length ? "A candidate is not proof of a fix." : "No repair attempt was recorded.", facts: attempts.map((attempt) => `${str(attempt.issueId)} · attempt ${Number(attempt.attempt ?? 0)} · ${attempt.deferred ? "deferred" : attempt.error ? "failed" : attempt.candidateSha ? `candidate ${str(attempt.candidateSha).slice(0, 10)}` : "no candidate SHA"}`) },
    { agent: "Inspector", icon: "🧪", title: "The reality check", tone: failed.length ? "bad" : unknown.length || !checks.length ? "wait" : "good", caption: failed.length ? `${failed.length} failed check(s).` : unknown.length ? `${unknown.length} unknown check(s).` : checks.length ? "Recorded checks passed; gate still decides." : "No verification checks recorded.", facts: checks.map((check) => `${str(check.result).toUpperCase()} · ${str(check.name)}`) },
    { agent: "Guardian", icon: "🛡️", title: "The quality gate", tone: gates.includes("fail") ? "bad" : gatesOk ? "good" : "wait", caption: gatesOk ? "Every recorded result gate passed." : "Sonar or final gate is not confirmed as passing.", facts: gates.map((gate, index) => `Issue ${str(results[index]?.issueId)} · ${gate.toUpperCase()}`) },
    { agent: "Reporter", icon: "📰", title: "Morning handover", tone: open.length ? "bad" : fixed.length ? "good" : "wait", caption: `${fixed.length} verified · ${open.length} need attention.`, facts: [latestEvent(/complete|finished|failed|defer/i), ...open.map((issue) => `Human action: ${str(issue.title, str(issue.id))}`), ...fixed.map((issue) => `Verified: ${str(issue.title, str(issue.id))}`)] },
  ];
}

export function isIssueVerified(issue: Issue, results: VerificationResult[], attempts: RepairAttempt[]): boolean {
  return verifiedIssue(obj(issue), results.map(obj), attempts.map(obj));
}
