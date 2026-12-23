import type { Job } from "../../../packages/storage/index.ts";

type ReportAttempt = Omit<Job["attempts"][number], "error"> & {
  error?: string;
  applied: boolean;
  diff?: string;
  file?: string;
};

type ReportInput = {
  run: Job["run"] & { finishedAt?: string };
  issues: Job["issues"];
  attempts: ReportAttempt[];
  results: Job["results"];
  events: Job["events"];
  mode: "sample" | "live";
};

type Reporting = {
  buildWebMedicReportData: (input: ReportInput) => unknown;
  parseWebMedicReport: (value: unknown) => unknown;
};

type ReportingLoader = () => Promise<Reporting>;

async function loadReporting(): Promise<Reporting> {
  const reporting: unknown = await import(
    new URL("../../../packages/agents/reporting/index.ts", import.meta.url).href
  );

  if (
    typeof reporting !== "object" ||
    reporting === null ||
    !("buildWebMedicReportData" in reporting) ||
    typeof reporting.buildWebMedicReportData !== "function" ||
    !("parseWebMedicReport" in reporting) ||
    typeof reporting.parseWebMedicReport !== "function"
  ) {
    throw new TypeError("Invalid WebMedic reporting module");
  }

  return reporting as Reporting;
}

export function reportAttempts(job: Job): ReportAttempt[] {
  return job.attempts.map(({error, ...attempt}) => {
    const change = job.mode === "live" && !error && attempt.candidateSha
      ? job.changes?.find(c => c.issueId === attempt.issueId && c.attempt === attempt.attempt && c.candidateSha === attempt.candidateSha)
      : undefined;
    return {
      ...attempt,
      applied: Boolean(change?.diff),
      ...(change?.diff ? { diff: change.diff, file: "style.css" } : {}),
      ...(error !== undefined ? { error: "Repair attempt failed" } : {}),
    };
  });
}

export async function reportData(
  job: Job,
  load: ReportingLoader = loadReporting,
): Promise<unknown> {
  if (!job.markdown) {
    throw new Error("WebMedic report is not available");
  }

  const { status } = job.run;
  if (status !== "completed" && status !== "failed" && status !== "stopped") {
    throw new Error("WebMedic run is not terminal");
  }

  const events = [...job.events].sort((a, b) => a.seq - b.seq);
  const run: ReportInput["run"] = { ...job.run };

  const terminal = [...events].reverse().find((e) => e.type === status);
  if (terminal) run.finishedAt = terminal.at;

  const attempts = reportAttempts(job);

  const input: ReportInput = structuredClone({
    run,
    issues: job.issues,
    attempts,
    results: job.results,
    events,
    mode: job.mode === "fixture" ? "sample" : "live",
  } satisfies ReportInput);

  const { buildWebMedicReportData, parseWebMedicReport } = await load();
  return parseWebMedicReport(buildWebMedicReportData(input));
}
