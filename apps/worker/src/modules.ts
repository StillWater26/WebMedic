import type { Store } from "../../../packages/storage/index.ts";
import { person2 } from "./person2.ts";
import type {
  Project,
  Issue,
  Budget,
  RepairAttempt,
  VerificationResult,
  Report,
  RunEvent,
  Run,
} from "../../../packages/contracts/index.ts";
type Context = { runId: string; runDir: string };
export type Finding = { key: string; path: string; message: string };
export type ShiftSummary = {
  startUtc: string;
  endUtc: string;
  runIds: string[];
  evidence: string[];
};
export type Target = {
  containerId?: string;
  cwd: string;
  url: string;
  build?: () => Promise<void>;
  restart: () => Promise<string>;
  close: () => Promise<void>;
};
export type Modules = {
  prepareTarget: (
    input: Context & { project: Project; baseSha: string; resumeSha?: string },
  ) => Promise<Target>;
  diagnose: (input: Context & { url: string }) => Promise<Issue[]>;
  repair: (input: {
    findings?: Finding[];
    issue: Issue;
    project: Project;
    cwd: string;
    baseSha: string;
    runDir: string;
    budget: Budget;
    attempt: number;
  }) => Promise<{
    attempt: RepairAttempt;
    requests: number;
    costMinor: number | null;
    deferred: boolean;
  }>;
  verify: (input: {
    build?: () => Promise<void>;
    issue: Issue;
    candidateSha: string;
    url: string;
    cwd: string;
    runDir: string;
  }) => Promise<VerificationResult>;
  getGate: (input: {
    projectKey: string;
    candidateSha: string;
  }) => Promise<VerificationResult["gate"]>;
  getFindings: (input: {
    projectKey: string;
    candidateSha: string;
  }) => Promise<Finding[]>;
  renderReport: (input: {
    shift?: ShiftSummary;
    run: Run;
    report: Report;
    events: RunEvent[];
    attempts: RepairAttempt[];
  }) => string;
};
const paths = {
  getFindings: "adapters/sonar/index",
  renderReport: "agents/reporting/index",
  verify: "agents/verification/index",
  getGate: "adapters/sonar/index",
};
export async function loadModules(db: Store, requireLive = false) {
  const lane = await person2(db);
  if (requireLive && lane.requiresProvider)
    throw Error("Missing P2 isolated live adapter or confirmed free access");
  const entries = await Promise.all(
    Object.entries(paths).map(async ([name, path]) => {
      const fn = (
        await import(
          new URL("../../../packages/" + path + ".ts", import.meta.url).href
        )
      )[name];
      if (typeof fn !== "function") throw Error("Missing " + name);
      return [name, fn];
    }),
  );
  return { ...Object.fromEntries(entries), ...lane } as Modules;
}
