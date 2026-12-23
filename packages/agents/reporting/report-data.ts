import type { Issue, RepairAttempt, Run, RunEvent, VerificationResult } from "../../contracts/index.ts";
import { WebMedicReportSchema, type WebMedicArtifact, type WebMedicReportData, type WebMedicTask, type WebMedicVerdict } from "./web-schema.ts";

type IssueWithReportFields = Issue & {
  diagnosis?: Partial<Record<"target" | "finding" | "suspectedCause" | "recommendedAction" | "confidence" | "confidenceBasis" | "agentQuote", string>>;
  browserTrace?: Array<{ at?: string; event: string; detail?: string }>;
};
type AttemptWithReportFields = RepairAttempt & {
  attempted?: boolean;
  applied?: boolean;
  file?: string;
  diff?: string;
  linesAdded?: number;
  linesRemoved?: number;
  explanation?: string;
};
type CheckWithReportFields = VerificationResult["checks"][number] & { critical?: boolean; detail?: string; issueId?: string };
type VerdictCheck = { name: string; result: "pass" | "fail" | "unknown"; critical?: boolean; detail?: string; issueId?: string; evidence?: WebMedicArtifact[] };
type VerificationWithReportFields = Omit<VerificationResult, "checks"> & { checks: CheckWithReportFields[]; skipped?: boolean };

/**
 * Inputs expected from the orchestration/API layer after records and artifact
 * paths have been persisted. Person 1 supplies Scout issues/events; Person 2
 * supplies repair attempts and verification results.
 */
export interface WebMedicReportSource {
  run: Run & { finishedAt?: string; mode?: "live" | "sample" };
  issues: IssueWithReportFields[];
  attempts: AttemptWithReportFields[];
  results: VerificationWithReportFields[];
  events: RunEvent[];
  mode?: "live" | "sample";
}

export type RepairEvidenceState = {
  attempted: boolean;
  applied: boolean;
  candidateSha?: string;
  diff: string;
};
export type VerificationEvidenceState = {
  candidateSha?: string;
  gate?: VerificationResult["gate"];
  skipped: boolean;
  checks: VerdictCheck[];
};

/** Required by the existing independent verification agent. A partial list is not a verified fix. */
export const REQUIRED_WEBMEDIC_CHECKS = [
  "mobile-checkout", "mobile-chat", "desktop-checkout", "desktop-chat", "build", "tests",
] as const;

function countDiff(diff: string, sign: "+" | "-"): number {
  if (!diff) return 0;
  return diff.split(/\r?\n/).filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length;
}

function safeArtifact(path: string | undefined, label?: string, mimeType?: string): WebMedicArtifact | undefined {
  if (!path || !path.trim()) return undefined;
  const normalized = path.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-z]:/i.test(normalized) || normalized.split("/").includes("..")) return undefined;
  return { path: normalized, ...(label ? { label } : {}), ...(mimeType ? { mimeType } : {}) };
}

function latestAttempt(attempts: AttemptWithReportFields[], issueId: string): AttemptWithReportFields | undefined {
  return attempts.filter((item) => item.issueId === issueId).sort((a, b) => b.attempt - a.attempt)[0];
}

function latestResult(results: VerificationWithReportFields[], issueId: string): VerificationWithReportFields | undefined {
  return [...results].reverse().find((item) => item.issueId === issueId);
}

/**
 * Computes the user-facing verdict. A passing browser set is insufficient on
 * its own: it must be attached to the exact applied candidate and passing gate.
 */
export function deriveWebMedicVerdict(
  repair: RepairEvidenceState | undefined,
  verification: VerificationEvidenceState | undefined,
): WebMedicVerdict {
  if (!repair?.attempted || !repair.diff.trim() || !repair.candidateSha || !repair.applied) return "NOT VERIFIED";
  if (!verification || verification.skipped || !verification.checks.length || !verification.candidateSha) return "NOT VERIFIED";
  if (verification.candidateSha !== repair.candidateSha) return "NOT VERIFIED";

  const failed = verification.checks.filter((check) => check.result === "fail");
  if (verification.gate === "fail" || failed.some((check) => check.critical === true)) return "FAILED";

  const recordedNames = new Set(verification.checks.map((check) => check.name.toLowerCase()));
  const requiredSetPresent = REQUIRED_WEBMEDIC_CHECKS.every((name) => recordedNames.has(name));
  const allPassed = verification.checks.every((check) => check.result === "pass");
  if (requiredSetPresent && allPassed && verification.gate === "pass") return "VERIFIED";
  return "NEEDS HUMAN REVIEW";
}


export type IssueReportOutcome = {
  issueId: string;
  blocked?: boolean;
  repair: RepairEvidenceState & { diffPresent: boolean };
  verification: VerificationEvidenceState;
};

/** Aggregate issue-level outcomes without requiring unrelated issues to share one candidate SHA. */
export function deriveAggregateWebMedicVerdict(outcomes: IssueReportOutcome[]): WebMedicVerdict {
  if (!outcomes.length) return "NOT VERIFIED";
  const verdicts = outcomes.map((outcome) => {
    const verdict = deriveWebMedicVerdict(
      { ...outcome.repair, diff: outcome.repair.diffPresent ? "present" : "" },
      outcome.verification,
    );
    return outcome.blocked && verdict === "VERIFIED" ? "NEEDS HUMAN REVIEW" : verdict;
  });
  if (verdicts.includes("FAILED")) return "FAILED";
  if (verdicts.every((verdict) => verdict === "VERIFIED")) return "VERIFIED";
  if (verdicts.every((verdict) => verdict === "NOT VERIFIED")) return "NOT VERIFIED";
  return "NEEDS HUMAN REVIEW";
}

function formatTimestamp(value: string | undefined): string {
  if (!value) return "Timestamp not recorded";
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : value;
}

function eventLine(event: RunEvent): string {
  return `[${event.at}] ${event.type.toUpperCase()} ${event.message}`;
}

function task(id: string, title: string, note: string, chapterId: "01" | "02" | "03" | "04" | "05", priority?: string): WebMedicTask {
  return { id, title, note, chapterId, ...(priority ? { priority } : {}) };
}

/** Convert persisted run data into the browser-facing five-chapter case file. */
export function buildWebMedicReportData(source: WebMedicReportSource): WebMedicReportData {
  const issues = source.issues ?? [];
  const attempts = source.attempts ?? [];
  const results = (source.results ?? []).filter((result, index, all) => !all.slice(index + 1).some(next => next.issueId === result.issueId));
  const events = [...(source.events ?? [])].sort((a, b) => a.seq - b.seq);
  const runId = source.run.id;
  const mode = source.mode ?? source.run.mode ?? "live";
  const attemptsByIssue = issues.map((issue) => ({ issue, attempt: latestAttempt(attempts, issue.id), result: latestResult(results, issue.id) }));

  const allDiffs = attemptsByIssue.flatMap(({ issue, attempt }) => {
    if (!attempt?.diff?.trim()) return [];
    return [{
      issueId: issue.id,
      file: attempt.file,
      candidateSha: attempt.candidateSha,
      applied: attempt.applied === true,
      linesAdded: attempt.linesAdded ?? countDiff(attempt.diff, "+"),
      linesRemoved: attempt.linesRemoved ?? countDiff(attempt.diff, "-"),
      diff: attempt.diff,
      explanation: attempt.explanation,
      artifact: safeArtifact(attempt.diffPath, `${issue.id} diff`, "text/x-diff"),
    }];
  });
  const attemptedIssueCount = attemptsByIssue.filter(({ attempt }) => attempt && attempt.attempted !== false).length;
  const appliedIssueCount = attemptsByIssue.filter(({ attempt }) => attempt && attempt.attempted !== false && attempt.applied === true).length;
  const repairAttempted = attemptedIssueCount > 0;
  const candidateShas = [...new Set(attempts.map((attempt) => attempt.candidateSha).filter((value): value is string => Boolean(value)))];
  const repairState: RepairEvidenceState = {
    attempted: repairAttempted,
    applied: issues.length > 0 && appliedIssueCount === issues.length,
    ...(candidateShas.length === 1 ? { candidateSha: candidateShas[0] } : {}),
    diff: allDiffs.map((change) => `\n--- ${change.file ?? change.issueId} (${change.issueId}) ---\n${change.diff}`).join("\n"),
  };

  const checkRows: CheckWithReportFields[] = results.flatMap((result) => result.checks.map((check) => ({ ...check, issueId: result.issueId })) as CheckWithReportFields[]);
  const resultShas = [...new Set(results.map((result) => result.candidateSha).filter(Boolean))];
  const gates = results.map((result) => result.gate);
  const aggregateGate: VerificationResult["gate"] = gates.includes("fail") ? "fail" : gates.includes("pending") ? "pending" : gates.includes("unknown") ? "unknown" : gates.length ? "pass" : "unknown";
  const verificationState: VerificationEvidenceState = {
    ...(resultShas.length === 1 ? { candidateSha: resultShas[0] } : {}),
    gate: aggregateGate,
    skipped: results.length === 0 || results.every((result) => result.skipped === true),
    checks: checkRows,
  };
  const issueOutcomes: IssueReportOutcome[] = attemptsByIssue.map(({ issue, attempt, result }) => ({
    issueId: issue.id,
    blocked: ["deferred", "needs_review", "gate_pending", "repairing", "verifying"].includes(issue.status.toLowerCase()),
    repair: {
      attempted: attempt ? attempt.attempted !== false : false,
      applied: attempt?.applied === true,
      ...(attempt?.candidateSha ? { candidateSha: attempt.candidateSha } : {}),
      diff: attempt?.diff ?? "",
      diffPresent: Boolean(attempt?.diff?.trim()),
    },
    verification: {
      ...(result?.candidateSha ? { candidateSha: result.candidateSha } : {}),
      ...(result?.gate ? { gate: result.gate } : {}),
      skipped: !result || result.skipped === true,
      checks: (result?.checks ?? []).map((check) => ({
        issueId: issue.id,
        name: check.name,
        result: check.result,
        ...(check.critical !== undefined ? { critical: check.critical } : {}),
        ...(check.detail ? { detail: check.detail } : {}),
        evidence: check.evidence.map((item) => ({ path: item.path, label: item.path, kind: item.kind })),
      })),
    },
  }));
  const verdict = deriveAggregateWebMedicVerdict(issueOutcomes);

  const issueVerified = new Map<string, boolean>();
  for (const { issue, attempt, result } of attemptsByIssue) {
    const issueRepair: RepairEvidenceState | undefined = attempt ? {
      attempted: attempt.attempted !== false,
      applied: attempt.applied === true,
      ...(attempt.candidateSha ? { candidateSha: attempt.candidateSha } : {}),
      diff: attempt.diff ?? "",
    } : undefined;
    const issueVerification: VerificationEvidenceState | undefined = result ? {
      candidateSha: result.candidateSha,
      gate: result.gate,
      skipped: result.skipped === true,
      checks: result.checks.map((check) => ({ name: check.name, result: check.result, ...(check.critical !== undefined ? { critical: check.critical } : {}) })),
    } : undefined;
    const issueBlocked = ["deferred", "needs_review", "gate_pending", "repairing", "verifying"].includes(issue.status.toLowerCase());
    issueVerified.set(issue.id, !issueBlocked && deriveWebMedicVerdict(issueRepair, issueVerification) === "VERIFIED");
  }

  const firstIssue = issues[0];
  const firstDiagnosis = firstIssue?.diagnosis;
  const firstScreenshot = firstIssue?.evidence.find((item) => item.kind === "screenshot");
  const issueTraces = issues.flatMap((issue) => (issue.browserTrace ?? []).map((item) => {
    const time = item.at ? `[${item.at}] ` : "";
    return `${time}${issue.id} · ${item.event}${item.detail ? ` ${item.detail}` : ""}`;
  }));
  const browserTrace = issueTraces.length
    ? issueTraces
    : events.filter((event) => !event.issueId || issues.some((issue) => issue.id === event.issueId)).map(eventLine);
  const primaryResult = firstIssue ? latestResult(results, firstIssue.id) : undefined;
  const allIssueCount = issues.length;
  const verifiedCount = [...issueVerified.values()].filter(Boolean).length;
  const needsAttentionCount = allIssueCount - verifiedCount;
  const headline = allIssueCount ? "THE NIGHT SHIFT IS OVER." : "THE NIGHT SHIFT IS OVER.";
  const headlineAccent = allIssueCount ? "Your agents" : "No incidents";
  const headlineTail = allIssueCount ? " found something." : " were recorded.";
  const subheadline = allIssueCount
    ? `${allIssueCount} issue(s) recorded. ${verifiedCount} independently verified. ${needsAttentionCount} still need attention.`
    : "No issue records were supplied for this run. No repair or verification result is inferred.";

  const completed = issues.filter((issue) => issueVerified.get(issue.id)).map((issue) =>
    task(`completed-${issue.id}`, `${issue.id} — ${issue.title}`, "Passed the applied candidate verification requirements recorded for this issue.", "04", "RECORDED"));
  const needsAttention = issues.filter((issue) => !issueVerified.get(issue.id)).map((issue) =>
    task(`issue-${issue.id}`, `${issue.id} — ${issue.title}`, `${issue.severity.toUpperCase()} · ${issue.observed}`, "01", "OPEN"));
  for (const [index, check] of checkRows.entries()) {
    if (check.result !== "pass") {
      needsAttention.push(task(`check-${index}`, `Review failed or unknown check: ${check.name}`, check.detail ?? "The recorded result is not a pass.", "04", check.critical ? "CRITICAL" : "REVIEW"));
    }
  }
  const notEstablished: WebMedicTask[] = [];
  if (!repairAttempted) notEstablished.push(task("repair-not-established", "No repair attempt was recorded.", "The report cannot claim a code change or candidate fix.", "03"));
  else {
    const unattemptedIssues = attemptsByIssue.filter(({ attempt }) => !attempt || attempt.attempted === false);
    if (unattemptedIssues.length) notEstablished.push(task("repair-coverage-incomplete", `${unattemptedIssues.length} issue(s) have no repair attempt.`, "The run does not contain a candidate for every discovered issue.", "03"));
    if (!repairState.diff.trim()) notEstablished.push(task("diff-not-established", "No candidate diff was supplied.", "A repair attempt exists, but no inspectable unified diff was attached.", "03"));
  }
  if (!results.length || results.every((result) => result.skipped === true)) {
    notEstablished.push(task("verification-not-established", "Post-repair verification was not run.", "No after-repair checks were supplied for this report.", "04"));
  }
  if (results.some((result) => result.gate === "unknown" || result.gate === "pending")) {
    notEstablished.push(task("quality-gate-not-established", "The final quality gate is not confirmed.", "Pending or unknown gate status is not a successful verification.", "04"));
  }

  const screenshotArtifact = safeArtifact(firstScreenshot?.path, firstScreenshot?.path, "image/*");
  const summaryIssue = firstIssue;
  const diagnosis = {
    target: firstDiagnosis?.target ?? summaryIssue?.title ?? "Not supplied by Scout.",
    viewport: summaryIssue?.viewport ? `${summaryIssue.viewport[0]} × ${summaryIssue.viewport[1]}` : "Not recorded",
    finding: firstDiagnosis?.finding ?? summaryIssue?.observed ?? "No finding was supplied.",
    suspectedCause: firstDiagnosis?.suspectedCause ?? "Not supplied by Scout.",
    recommendedAction: firstDiagnosis?.recommendedAction ?? summaryIssue?.requiredChanges[0] ?? "No recommended action was supplied.",
    confidence: firstDiagnosis?.confidence ?? "Not supplied",
    confidenceBasis: firstDiagnosis?.confidenceBasis ?? "No confidence basis was supplied.",
  };

  const repairStatus = !repairAttempted ? "No repair completed" : !repairState.diff.trim() ? "Repair diff unavailable" : repairState.applied ? "Candidate applied" : "Candidate not applied";
  const verdictStatusLabel: Record<WebMedicVerdict, string> = {
    VERIFIED: "Verified",
    "NEEDS HUMAN REVIEW": "Needs human review",
    FAILED: "Failed",
    "NOT VERIFIED": "Not verified",
  };

  return WebMedicReportSchema.parse({
    version: 1,
    runId,
    source: mode,
    meta: {
      caseId: runId,
      timestamp: formatTimestamp(source.run.finishedAt ?? source.run.startedAt),
      headline,
      headlineAccent,
      headlineTail,
      subheadline,
      metrics: [
        { value: String(allIssueCount).padStart(2, "0"), label: "Issues recorded", detail: "Persisted issue records" },
        { value: String(verifiedCount).padStart(2, "0"), label: "Verified repairs", detail: "Applied candidate + matching passing gate" },
        { value: String(needsAttention.length + notEstablished.length).padStart(2, "0"), label: "Items for handover", detail: "Open issues and missing evidence" },
      ],
    },
    chapters: [
      {
        id: "01", badgeLabel: "EXHIBIT A / DISCOVERY", statusPill: allIssueCount ? `${allIssueCount} issue(s) recorded` : "No issue records",
        headline: summaryIssue?.title ?? "No discovery record was supplied.",
        plainSummary: summaryIssue?.observed ?? "The run did not supply a persisted issue observation.",
        sceneKey: "discovery",
        evidence: {
          type: "screenshot", label: "Exhibit A / Browser evidence", viewport: diagnosis.viewport,
          url: summaryIssue?.route ?? "Route not recorded",
          annotation: summaryIssue?.observed ?? "No screenshot annotation is available.",
          caption: screenshotArtifact ? "Persisted screenshot artifact" : "No screenshot artifact attached; illustration is a visual placeholder.",
          ...(screenshotArtifact ? { artifact: screenshotArtifact } : {}),
          relatedArtifacts: issues.flatMap((issue) => issue.evidence.filter((item) => item.kind === "screenshot").map((item) => ({ path: item.path, label: `${issue.id} screenshot`, mimeType: "image/*" }))),
        },
      },
      {
        id: "02", badgeLabel: "FIELD NOTES / INVESTIGATION", statusPill: firstDiagnosis ? "Structured diagnosis supplied" : "Diagnosis partly recorded",
        headline: firstDiagnosis?.finding ?? summaryIssue?.title ?? "No diagnosis was recorded.",
        plainSummary: firstDiagnosis?.suspectedCause ?? summaryIssue?.observed ?? "No diagnosis details were supplied.",
        sceneKey: "investigation",
        evidence: {
          type: "terminal_and_quote",
          ...(firstDiagnosis?.agentQuote ? { quote: firstDiagnosis.agentQuote, speaker: "Scout / recorded diagnosis" } : {}),
          diagnosis,
          logLines: browserTrace.slice(0, 8),
          fullLogLines: browserTrace,
          logLabel: "scout-trace.log",
        },
      },
      {
        id: "03", badgeLabel: "CHANGE RECORD / REPAIR", statusPill: repairStatus,
        headline: !repairAttempted ? "The investigation ended without a repair candidate." : repairState.diff.trim() ? "The candidate change is attached." : "A repair attempt is recorded, but its diff is missing.",
        plainSummary: attempts.map((attempt) => attempt.explanation).filter((value): value is string => Boolean(value)).join(" ") || (repairState.diff.trim() ? "The repair agent supplied a candidate diff. Inspect the exact changed lines before accepting the change." : repairAttempted ? "A repair attempt was recorded, but no candidate diff was supplied. The changed code cannot be independently inspected." : "No candidate diff was supplied. The report does not invent a patch or claim that code changed."),
        sceneKey: "repair", repairAttempted,
        evidence: {
          type: "code_diff", attempted: repairAttempted, applied: repairState.applied,
          issueCount: issues.length, attemptedIssueCount, appliedIssueCount,
          ...(repairState.candidateSha ? { candidateSha: repairState.candidateSha } : {}),
          ...(allDiffs.length === 1 && allDiffs[0].file ? { file: allDiffs[0].file } : {}),
          linesAdded: allDiffs.reduce((total, item) => total + (item.linesAdded ?? 0), 0),
          linesRemoved: allDiffs.reduce((total, item) => total + (item.linesRemoved ?? 0), 0),
          ...(repairState.diff.trim() ? { diff: repairState.diff.trim() } : {}),
          explanation: attempts.map((attempt) => attempt.explanation).filter((value): value is string => Boolean(value)).join("\n\n") || "No repair explanation was supplied.",
          changes: allDiffs,
        },
      },
      {
        id: "04", badgeLabel: "TEST REPORT / VERDICT", statusPill: verdictStatusLabel[verdict],
        headline: verdict === "VERIFIED" ? "The applied candidate passed its recorded checks." : verdict === "FAILED" ? "A critical verification check failed." : verdict === "NEEDS HUMAN REVIEW" ? "Some evidence is still unresolved." : "No verified repair can be reported.",
        plainSummary: `${checkRows.filter((check) => check.result === "pass").length} of ${checkRows.length} recorded checks passed. Verdict: ${verdict}.`,
        sceneKey: "verdict",
        evidence: {
          type: "verdict_stamp", verificationRunId: runId,
          ...(verificationState.candidateSha ? { candidateSha: verificationState.candidateSha } : {}),
          gate: verificationState.gate, skipped: verificationState.skipped,
          checks: checkRows.map((check) => ({ ...(check.issueId ? { issueId: check.issueId } : {}), name: check.name, result: check.result, ...(check.critical !== undefined ? { critical: check.critical } : {}), ...(check.detail ? { detail: check.detail } : {}), evidence: check.evidence.map((item) => ({ path: item.path, label: item.path, kind: item.kind })) })),
          issueOutcomes: issueOutcomes.map((outcome) => ({
            issueId: outcome.issueId,
            ...(outcome.blocked ? { blocked: true } : {}),
            repair: { attempted: outcome.repair.attempted, applied: outcome.repair.applied, ...(outcome.repair.candidateSha ? { candidateSha: outcome.repair.candidateSha } : {}), diffPresent: outcome.repair.diffPresent },
            verification: { ...(outcome.verification.candidateSha ? { candidateSha: outcome.verification.candidateSha } : {}), ...(outcome.verification.gate ? { gate: outcome.verification.gate } : {}), skipped: outcome.verification.skipped, checks: outcome.verification.checks.map((check) => ({ ...(check.issueId ? { issueId: check.issueId } : { issueId: outcome.issueId }), name: check.name, result: check.result, ...(check.critical !== undefined ? { critical: check.critical } : {}), ...(check.detail ? { detail: check.detail } : {}), evidence: check.evidence ?? [] })) },
          })),
          footnote: primaryResult?.candidateSha ? `Candidate ${primaryResult.candidateSha}` : "No verification candidate SHA recorded.",
        },
      },
      {
        id: "05", badgeLabel: "MORNING FILE / HANDOVER", statusPill: `${needsAttention.length + notEstablished.length} handover item(s)`,
        headline: "What needs a human next?", plainSummary: "The handover separates completed work from unresolved actions and evidence the run did not establish.",
        sceneKey: "handover", evidence: { type: "checklist", completed, needsAttention, notEstablished },
      },
    ],
    closing: {
      kicker: `End of report / ${runId}`,
      headline: verdict === "VERIFIED" ? "The evidence supports the fix." : "Good work is proven. Not declared.",
      note: mode === "sample" ? "Sample payload. This is not a live Night Shift result." : "This report reflects persisted run records and attached evidence only.",
    },
  });
}

/** Public helper for orchestration/API code. */
export function toWebMedicReportJson(source: WebMedicReportSource): string {
  return JSON.stringify(buildWebMedicReportData(source), null, 2);
}
