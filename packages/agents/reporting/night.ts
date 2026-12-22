import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type {
  Issue,
  Run,
  Report,
  RunEvent,
  RepairAttempt,
  VerificationResult,
} from "../../contracts/index.ts";
import { verify, REQUIRED_CHECKS } from "../verification/index.ts";
import { getGate, getFindings, type SonarFinding } from "../../adapters/sonar/index.ts";
import { renderReport } from "./index.ts";

type Shift = {
  startUtc: string;
  endUtc: string;
  runIds: string[];
  evidence: string[];
};

export type NightPipelineInput = {
  issue: Issue;
  candidateSha: string;
  url: string;
  cwd: string;
  runDir: string;
  projectKey: string;
  run: Run;
  report: Report;
  events: RunEvent[];
  attempts: RepairAttempt[];
  shift?: Shift;
};

export type NightPipelineResult = {
  verification: VerificationResult;
  sonarGate: VerificationResult["gate"];
  findings?: SonarFinding[];
  findingsError?: string;
  markdown: string;
  markdownPath: string;
};

/**
 * Runs the independent browser checks, checks Sonar against the same candidate
 * SHA, and renders a handover from the persisted run data supplied by the caller.
 * This function does not create repair attempts or invent missing run records.
 */
export async function runNight(input: NightPipelineInput): Promise<NightPipelineResult> {
  const verification = await verify({
    issue: input.issue,
    candidateSha: input.candidateSha,
    url: input.url,
    cwd: input.cwd,
    runDir: input.runDir,
  });

  const sonarGate = await getGate({
    projectKey: input.projectKey,
    candidateSha: input.candidateSha,
  });

  const observedNames = new Set(verification.checks.map((check) => check.name));
  const missingChecks = REQUIRED_CHECKS.filter((name) => !observedNames.has(name));
  const hasFailure = verification.checks.some((check) => check.result === "fail");
  const hasUnknown = verification.checks.some((check) => check.result === "unknown");

  // The final gate is deliberately conservative: Sonar cannot turn a failed,
  // unknown, pending or incomplete browser verification into a pass.
  const finalGate: VerificationResult["gate"] =
    hasFailure ? "fail" :
    missingChecks.length > 0 || hasUnknown ? "unknown" :
    sonarGate;

  const finalVerification: VerificationResult = {
    ...verification,
    gate: finalGate,
  };

  const updatedReport: Report = {
    ...input.report,
    results: [
      ...input.report.results.filter((result) => result.issueId !== input.issue.id),
      finalVerification,
    ],
  };

  let findings: SonarFinding[] | undefined;
  let findingsError: string | undefined;
  if (sonarGate !== "unknown" && sonarGate !== "pending") {
    try {
      findings = await getFindings({
        projectKey: input.projectKey,
        candidateSha: input.candidateSha,
      });
    } catch (error) {
      findingsError = error instanceof Error ? error.message : String(error);
    }
  }

  // Persist the combined verification result (browser checks + Sonar) over the
  // verifier's provisional pending result so the API can serve the final gate.
  const safeIssueId = input.issue.id.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  if (!safeIssueId || safeIssueId.length > 100) throw new Error("Unsafe issue ID for verification evidence path.");
  const verificationPath = join(resolve(input.runDir), "after", safeIssueId, input.candidateSha, "verification.json");
  await mkdir(dirname(verificationPath), { recursive: true });
  await writeFile(verificationPath, JSON.stringify(finalVerification, null, 2), "utf8");

  const markdown = renderReport({
    shift: input.shift,
    run: input.run,
    report: updatedReport,
    events: input.events,
    attempts: input.attempts,
  });

  const markdownPath = join(resolve(input.runDir), "morning-report.md");
  await writeFile(markdownPath, markdown, "utf8");

  return {
    verification: finalVerification,
    sonarGate,
    ...(findings ? { findings } : {}),
    ...(findingsError ? { findingsError } : {}),
    markdown,
    markdownPath,
  };
}
