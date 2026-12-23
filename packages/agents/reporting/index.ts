import type {  Run, Report, RunEvent, RepairAttempt } from "../../contracts/index.ts";

type Input = {
  shift?: { startUtc: string; endUtc: string; runIds: string[]; evidence: string[] };
  run: Run;
  report: Report;
  events: RunEvent[];
  attempts: RepairAttempt[];
};
type Row = Record<string, unknown>;
const REQUIRED_CHECKS = ["mobile-checkout", "mobile-chat", "desktop-checkout", "desktop-chat", "build", "tests"];

function row(value: unknown): Row {
  return value && typeof value === "object" ? value as Row : {};
}
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(row) : [];
}
function text(value: unknown, fallback = "Not recorded"): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}
function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
function md(value: unknown): string {
  return text(value).replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").replace(/`/g, "\\`").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function safeLink(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch { return undefined; }
}
function relativeEvidence(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const path = value.replace(/\\/g, "/");
  if (path.startsWith("/") || /^[a-z]:/i.test(path) || path.split("/").includes("..")) return undefined;
  return path;
}
function timestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}
function duration(start: unknown, end: unknown): string {
  const a = timestamp(start); const b = timestamp(end);
  if (a === undefined || b === undefined || b < a) return "Not available";
  const mins = Math.floor((b - a) / 60_000);
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}
function latestAttempt(attempts: Row[], issueId: string): Row | undefined {
  return attempts.filter((item) => item.issueId === issueId)
    .sort((a, b) => count(b.attempt) - count(a.attempt))[0];
}
function isVerified(issue: Row, result: Row, attempts: Row[]): boolean {
  const checks = rows(result.checks);
  const names = new Set(checks.map((check) => text(check.name, "").toLowerCase()));
  const latest = latestAttempt(attempts, text(issue.id, ""));
  const blocked = ["deferred", "needs_review", "gate_pending", "repairing", "verifying"].includes(text(issue.status, "").toLowerCase());
  return !blocked && result.gate === "pass" && checks.length >= REQUIRED_CHECKS.length &&
    REQUIRED_CHECKS.every((name) => names.has(name)) && checks.every((check) => check.result === "pass") &&
    typeof latest?.diffPath === "string" && Boolean(latest.diffPath.trim()) &&
    latest.applied !== false && latest.attempted !== false && result?.skipped !== true &&
    Boolean(latest?.candidateSha) && latest?.candidateSha === result.candidateSha &&
    latest?.deferred !== true && !latest?.error;
}

/** Pure renderer: it never writes a report and never upgrades incomplete data into a pass. */
export function renderReport(input: Input): string {
  const run = row(input.run);
  const report = row(input.report);
  const suppliedIssues = rows(report.issues ?? run.issues);
  const issues = [...new Map(suppliedIssues.map((issue, index) => [text(issue.id, `missing-id-${index}`), issue])).values()];
  const results = rows(report.results ?? run.results);
  const attempts = input.attempts.map(row);
  const events = input.events.map(row).sort((a, b) => count(a.seq) - count(b.seq));
  const runId = text(run.id ?? report.runId, "Unknown run");
  const mode = text(run.mode ?? report.mode, "live");
  const start = input.shift?.startUtc ?? run.startedAt ?? run.startUtc;
  const end = input.shift?.endUtc ?? run.finishedAt ?? run.endUtc;
  const verifiedResults = results.filter((result) => {
    const issue = issues.find((item) => item.id === result.issueId);
    const latest = [...results].reverse().find((item) => item.issueId === result.issueId);
    return issue && latest === result && isVerified(issue, result, attempts);
  });
  const verifiedIds = new Set(verifiedResults.map((item) => item.issueId));
  const pendingActions = issues.filter((issue) => !verifiedIds.has(issue.id));
  const failedChecks = results.flatMap((result) => rows(result.checks)
    .filter((check) => check.result !== "pass")
    .map((check) => ({ result, check })));
  const gateCounts = ["pass", "fail", "pending", "unknown"].map((gate) => ({
    gate,
    value: results.filter((result) => result.gate === gate).length,
  }));
  const requests = typeof report.requests === "number" ? count(report.requests) :
    typeof run.requests === "number" ? count(run.requests) :
    attempts.reduce((total, attempt) => total + count(attempt.requests), 0);
  const costMinor = typeof report.costMinor === "number" ? report.costMinor :
    report.costMinor === null || run.costMinor === null ? null :
    typeof run.costMinor === "number" ? run.costMinor :
    attempts.length > 0 && attempts.every((attempt) => typeof attempt.costMinor === "number")
      ? attempts.reduce((total, attempt) => total + count(attempt.costMinor), 0)
      : null;
  const currency = text(report.currency ?? run.currency, "Unknown currency");
  const severityCounts = ["critical", "high", "medium", "low"].map((severity) => ({
    severity, count: issues.filter((issue) => String(issue.severity ?? "").toLowerCase() === severity).length,
  }));
  const retryCount = attempts.filter((attempt) => count(attempt.attempt) > 1).length;
  const recoveries = events.filter((event) => /recover|restart|resume/i.test(`${event.type ?? ""} ${event.stage ?? ""} ${event.name ?? ""}`)).length;
  const lines: string[] = [
    "# WebMedic — Morning Report",
    "",
    `**Run:** \`${md(runId)}\`  `,
    `**Mode:** ${md(mode)}  `,
    `**Generated:** ${new Date().toISOString()}  `,
    `**Shift:** ${input.shift ? `${md(input.shift.startUtc)} → ${md(input.shift.endUtc)}` : `${md(start)} → ${md(end)}`}  `,
    `**Duration:** ${input.shift ? duration(input.shift.startUtc, input.shift.endUtc) : duration(start, end)}`,
    "",
    "## Human actions first",
    "",
  ];

  if (!issues.length && !results.length) {
    lines.push("No issue or verification records were supplied. The run cannot be declared clean from missing data.", "");
  } else if (!pendingActions.length && !failedChecks.length && results.length > 0 && results.every((result) => result.gate === "pass")) {
    lines.push("No outstanding actions were identified in the supplied records.", "");
  } else {
    if (!pendingActions.length && failedChecks.length) lines.push("Review the failed or incomplete verification checks below.", "");
    for (const issue of pendingActions) {
      const result = [...results].reverse().find((item) => item.issueId === issue.id);
      const attempt = latestAttempt(attempts, text(issue.id, ""));
      lines.push(`- **${md(issue.title ?? `Issue ${issue.id}`)}** — ${md(issue.status)}; gate: **${md(result?.gate ?? "not run")}**; latest candidate: \`${md(attempt?.candidateSha ?? "none") }\`.`);
    }
    for (const item of failedChecks) {
      lines.push(`- **${md(item.check.name)}** — ${md(item.check.result)} for issue \`${md(item.result.issueId)}\` / SHA \`${md(item.result.candidateSha)}\`.`);
    }
    lines.push("");
  }

  lines.push(
    "## At a glance",
    "",
    "| Measure | Result |",
    "|---|---:|",
    `| Unique issues | ${new Set(issues.map((issue) => issue.id)).size} |`,
    `| Repairs with all six checks and matching candidate gate passed | ${verifiedResults.length} |`,
    `| Repair attempts | ${attempts.length} |`,
    `| Retry attempts | ${retryCount} |`,
    `| Recovery / restart events | ${recoveries} |`,
    `| API / model requests recorded | ${requests} |`,
    `| Cost | ${costMinor === null ? "Unknown / not supplied" : `${costMinor} ${md(currency)} minor units`} |`,
    "",
    "### Verification gates",
    "",
    "| Gate | Count |",
    "|---|---:|",
    ...gateCounts.map((item) => `| ${item.gate} | ${item.value} |`),
    "",
    "## Severity breakdown",
    "",
    "| Severity | Issues |",
    "|---|---:|",
    ...severityCounts.map((item) => `| ${item.severity} | ${item.count} |`),
    "",
    "## Verified repairs",
    "",
  );

  if (!verifiedResults.length) lines.push("No repair is recorded as verified. A generated candidate or completed run alone is not proof of a fix.", "");
  for (const result of verifiedResults) {
    const issue = issues.find((item) => item.id === result.issueId);
    const prUrl = safeLink(result.prUrl);
    lines.push(`### ${md(issue?.title ?? `Issue ${result.issueId}`)}`, "", `- Candidate SHA: \`${md(result.candidateSha)}\``, "- Status: **VERIFIED**", `- Pull request: ${prUrl ? `[Open draft](${prUrl})` : "No PR link recorded"}`, "");
  }

  lines.push("## Repair attempts", "");
  if (!attempts.length) lines.push("No repair attempts were recorded.", "");
  for (const attempt of attempts) {
    const diffPath = relativeEvidence(attempt.diffPath);
    lines.push(
      `- Issue \`${md(attempt.issueId)}\`, attempt ${count(attempt.attempt)}: ${attempt.candidateSha ? `candidate \`${md(attempt.candidateSha)}\`` : "no candidate SHA"}; ${attempt.deferred === true ? "deferred" : attempt.error ? `error: ${md(attempt.error)}` : "outcome not fully specified"}${diffPath ? `; diff: \`${md(diffPath)}\`` : ""}.`,
    );
  }
  lines.push("", "## Agent timeline", "");
  if (!events.length) lines.push("No persisted events were supplied.", "");
  for (const event of events) {
    const when = text(event.timestamp ?? event.createdAt ?? event.at, "time unknown");
    const stage = text(event.stage ?? event.type ?? event.name, "event");
    const message = text(event.message ?? event.detail ?? event.outcome, "");
    lines.push(`- ${md(when)} — **${md(stage)}**${message ? `: ${md(message)}` : ""}`);
  }

  lines.push("", "## Issues and evidence", "");
  if (!issues.length) lines.push("No issues were recorded.", "");
  for (const issue of issues) {
    lines.push(`### ${md(issue.title ?? `Issue ${issue.id}`)}`, "", `- ID: \`${md(issue.id)}\``, `- Severity: ${md(issue.severity)}`, `- Status: ${md(issue.status)}`, `- Route: ${md(issue.route)}`, `- Observed: ${md(issue.observed)}`);
    const evidence = rows(issue.evidence);
    if (evidence.length) {
      lines.push("- Evidence:");
      for (const item of evidence) {
        const path = relativeEvidence(item.path);
        if (path) lines.push(`  - ${md(item.kind)}: \`${md(path)}\``);
      }
    }
    lines.push("");
  }

  lines.push("## Verification details", "");
  if (!results.length) lines.push("No verification results were supplied.", "");
  for (const result of results) {
    const prUrl = safeLink(result.prUrl);
    lines.push(`### Issue ${md(result.issueId)}`, "", `- Candidate SHA: \`${md(result.candidateSha)}\``, `- Gate: **${md(result.gate)}**`, `- PR: ${prUrl ? `[Open draft](${prUrl})` : "Not recorded"}`, "", "| Check | Result | Evidence |", "|---|---|---|");
    for (const check of rows(result.checks)) {
      const paths = rows(check.evidence).map((item) => relativeEvidence(item.path)).filter((path): path is string => Boolean(path));
      lines.push(`| ${md(check.name)} | ${md(check.result)} | ${paths.map((path) => `\`${md(path)}\``).join(", ") || "None"} |`);
    }
    lines.push("");
  }

  lines.push("## Shift evidence", "");
  const shiftEvidence = input.shift?.evidence ?? [];
  if (!shiftEvidence.length) lines.push("No aggregate shift evidence index was supplied.", "");
  else for (const item of shiftEvidence) {
    const path = relativeEvidence(item);
    if (path) lines.push(`- \`${md(path)}\``);
  }
  lines.push("", "---", "", "*This report reflects only the persisted records supplied to the renderer. Missing, pending or unknown evidence is not treated as a pass. A passing set of recorded checks is not a guarantee that the entire application is defect-free.*");
  return lines.join("\n");
}


// Structured JSON report contract consumed by Person 3's browser dashboard.
export { buildWebMedicReportData, deriveWebMedicVerdict, toWebMedicReportJson, REQUIRED_WEBMEDIC_CHECKS } from "./report-data.ts";
export { WebMedicReportSchema, WebMedicEvidenceSchema, parseWebMedicReport } from "./web-schema.ts";
export type { WebMedicReportSource, RepairEvidenceState, VerificationEvidenceState, IssueReportOutcome } from "./report-data.ts";
export type { WebMedicReportData, WebMedicChapter, WebMedicEvidence, WebMedicArtifact, WebMedicTask, WebMedicVerdict } from "./web-schema.ts";
