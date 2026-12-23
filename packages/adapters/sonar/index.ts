import type { VerificationResult } from "../../contracts/index.ts";

type Gate = VerificationResult["gate"];
type SonarFinding = { key: string; path: string; message: string };
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type SonarConfig = {
  baseUrl?: string;
  token?: string;
  projectKey?: string;
  branch?: string;
  pullRequest?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
};
type Analysis = { key: string; revision?: string; date?: string };
type AnalysisSearch = { analyses?: Analysis[]; paging?: { total?: number; pageIndex?: number; pageSize?: number } };
type MeasuresResponse = {
  component?: {
    measures?: Array<{ metric?: string; value?: string }>;
  };
};
type GateDetailsValue = {
  level?: string;
  conditions?: Array<{ level?: string; metric?: string; actual?: string; error?: string }>;
};
type IssueSearch = {
  issues?: Array<{ key?: string; component?: string; message?: string }>;
  paging?: { total?: number; pageIndex?: number; pageSize?: number };
};

export type SonarGateDetails = {
  status: Gate;
  projectKey: string;
  candidateSha: string;
  analysisId?: string;
  reason: string;
  conditions: Array<{ metric: string; actual: string; threshold: string; status: string }>;
};

function readConfig(overrides: SonarConfig = {}): Required<Pick<SonarConfig, "timeoutMs" | "fetchImpl">> & SonarConfig {
  return {
    baseUrl: overrides.baseUrl ?? process.env.SONAR_HOST_URL ?? "https://sonarcloud.io",
    token: overrides.token ?? process.env.SONAR_TOKEN,
    projectKey: overrides.projectKey ?? process.env.SONAR_PROJECT_KEY,
    branch: overrides.branch ?? process.env.SONAR_BRANCH,
    pullRequest: overrides.pullRequest ?? process.env.SONAR_PULL_REQUEST,
    timeoutMs: overrides.timeoutMs ?? 12_000,
    fetchImpl: overrides.fetchImpl ?? fetch,
  };
}

function assertConfig(config: ReturnType<typeof readConfig>, requestedProject: string): void {
  if (!config.token) throw new Error("SONAR_TOKEN is not configured.");
  if (!config.projectKey) throw new Error("SONAR_PROJECT_KEY is not configured.");
  if (config.projectKey !== requestedProject) {
    throw new Error(`Sonar project mismatch: configured ${config.projectKey}, requested ${requestedProject}.`);
  }
  if (!/^https?:\/\//i.test(config.baseUrl ?? "")) throw new Error("SONAR_HOST_URL must be an HTTP(S) URL.");
  if (process.env.NODE_ENV === "production" && config.baseUrl?.startsWith("http://")) {
    throw new Error("SONAR_HOST_URL must use HTTPS in production.");
  }
}

async function getJson<T>(config: ReturnType<typeof readConfig>, endpoint: string, params: Record<string, string>): Promise<T> {
  const url = new URL(`${config.baseUrl!.replace(/\/+$/, "")}/api/${endpoint}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await config.fetchImpl(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${config.token}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) throw new Error(`Sonar API ${endpoint} returned HTTP ${response.status}.`);
  return await response.json() as T;
}

function branchParams(config: ReturnType<typeof readConfig>): Record<string, string> {
  if (config.branch && config.pullRequest) throw new Error("Set only one of SONAR_BRANCH or SONAR_PULL_REQUEST.");
  if (config.branch) return { branch: config.branch };
  if (config.pullRequest) return { pullRequest: config.pullRequest };
  return {};
}

async function findExactAnalysis(
  config: ReturnType<typeof readConfig>,
  projectKey: string,
  candidateSha: string,
): Promise<Analysis | undefined> {
  const body = await getJson<AnalysisSearch>(config, "project_analyses/search", {
    project: projectKey,
    ps: "100",
    p: "1",
    ...branchParams(config),
  });
  if (!Array.isArray(body.analyses)) throw new Error("Sonar analysis response did not contain an analyses array.");
  // Sonar returns the newest analyses first. Sort by date when supplied, then
  // require the newest analysis on this branch/PR to match the requested SHA.
  // Finding an older matching analysis is not enough: it may be stale.
  const analyses = [...body.analyses];
  if (analyses.length > 1 && analyses.every((item) => typeof item.date === "string")) {
    analyses.sort((a, b) => Date.parse(b.date!) - Date.parse(a.date!));
  }
  const latest = analyses[0];
  if (!latest?.key || latest.revision?.toLowerCase() !== candidateSha.toLowerCase()) return undefined;
  return latest;
}

async function isAnalysisPending(config: ReturnType<typeof readConfig>, projectKey: string): Promise<boolean> {
  const body = await getJson<{
    queue?: Array<{ status?: string }>;
    current?: { status?: string } | null;
  }>(config, "ce/component", { component: projectKey, ...branchParams(config) });
  return Boolean(body.queue?.length || body.current?.status === "IN_PROGRESS" || body.current?.status === "PENDING");
}

export function createSonarAdapter(overrides: SonarConfig = {}) {
  async function getGateDetails(input: { projectKey: string; candidateSha: string }): Promise<SonarGateDetails> {
    const config = readConfig(overrides);
    const base = {
      projectKey: input.projectKey,
      candidateSha: input.candidateSha,
      conditions: [] as SonarGateDetails["conditions"],
    };
    if (!/^[a-f0-9]{40,64}$/i.test(input.candidateSha)) {
      return { ...base, status: "unknown", reason: "A full candidate SHA is required." };
    }
    try {
      assertConfig(config, input.projectKey);
      const analysis = await findExactAnalysis(config, input.projectKey, input.candidateSha);
      if (!analysis) {
        const pending = await isAnalysisPending(config, input.projectKey);
        return {
          ...base,
          status: pending ? "pending" : "unknown",
          reason: pending
            ? "Sonar analysis for the requested revision is still running."
            : "No Sonar analysis was found for this exact candidate SHA; stale analyses were ignored.",
        };
      }
      const measures = await getJson<MeasuresResponse>(config, "measures/component", {
        component: input.projectKey,
        metricKeys: "alert_status,quality_gate_details",
        ...branchParams(config),
      });
      if (!Array.isArray(measures.component?.measures)) {
        throw new Error("Sonar measures response did not contain component measures.");
      }
      const metricMap = new Map(measures.component.measures.map((item) => [item.metric, item.value]));
      const status = metricMap.get("alert_status");
      let detailValue: GateDetailsValue = {};
      const rawDetails = metricMap.get("quality_gate_details");
      if (rawDetails) {
        try { detailValue = JSON.parse(rawDetails) as GateDetailsValue; }
        catch { throw new Error("Sonar returned malformed quality_gate_details JSON."); }
      }
      const conditions = (detailValue.conditions ?? []).map((condition) => ({
        metric: condition.metric ?? "unknown",
        actual: condition.actual ?? "unknown",
        threshold: condition.error ?? "unknown",
        status: condition.level ?? "unknown",
      }));
      const latestAfterRead = await findExactAnalysis(config, input.projectKey, input.candidateSha);
      if (!latestAfterRead || latestAfterRead.key !== analysis.key) {
        return { ...base, status: "unknown", reason: "Sonar branch analysis changed while reading the quality gate; result discarded." };
      }
      const gateStatus = status ?? detailValue.level;
      if (gateStatus === "OK") return { ...base, status: "pass", analysisId: analysis.key, reason: "Quality gate passed for the latest analysis of the exact candidate SHA.", conditions };
      if (gateStatus === "ERROR") return { ...base, status: "fail", analysisId: analysis.key, reason: "Quality gate failed for the latest analysis of the exact candidate SHA.", conditions };
      if (gateStatus === "WARN" || gateStatus === "NONE") {
        return { ...base, status: "unknown", analysisId: analysis.key, reason: `Sonar quality gate returned ${gateStatus}; it is not a pass.`, conditions };
      }
      return { ...base, status: "pending", analysisId: analysis.key, reason: `Sonar quality gate status is ${gateStatus ?? "missing"}.`, conditions };
    } catch (error) {
      return {
        ...base,
        status: "unknown",
        reason: error instanceof Error ? error.message : "Sonar request failed.",
      };
    }
  }

  async function getGate(input: { projectKey: string; candidateSha: string }): Promise<Gate> {
    return (await getGateDetails(input)).status;
  }

  async function getFindings(input: { projectKey: string; candidateSha: string }): Promise<SonarFinding[]> {
    const config = readConfig(overrides);
    assertConfig(config, input.projectKey);
    if (!/^[a-f0-9]{40,64}$/i.test(input.candidateSha)) throw new Error("A full candidate SHA is required for Sonar findings.");
    const matched = await findExactAnalysis(config, input.projectKey, input.candidateSha);
    if (!matched) throw new Error("Cannot retrieve findings: no Sonar analysis matches the requested SHA.");

    const selector = branchParams(config);
    const findings: SonarFinding[] = [];
    for (let page = 1; page <= 20; page++) {
      const body = await getJson<IssueSearch>(config, "issues/search", {
        componentKeys: input.projectKey,
        resolved: "false",
        ps: "100",
        p: String(page),
        ...selector,
      });
      if (!Array.isArray(body.issues)) throw new Error("Sonar issues response did not contain an issues array.");
      for (const issue of body.issues) {
        if (!issue.key || !issue.message) continue;
        const component = issue.component ?? input.projectKey;
        const path = component.startsWith(`${input.projectKey}:`)
          ? component.slice(input.projectKey.length + 1)
          : component;
        findings.push({
          key: issue.key.slice(0, 256),
          path: path.slice(0, 1024),
          message: issue.message.replace(/[\r\n\u0000-\u001f]+/g, " ").slice(0, 1200),
        });
      }
      const total = body.paging?.total ?? body.issues.length;
      if (page * 100 >= total || body.issues.length === 0) break;
      if (page === 20) throw new Error("Sonar findings exceed the 2,000-item safety limit; refusing to return a partial list.");
    }

    // Prevent findings from being attached if the branch was rescanned while the query ran.
    const after = await findExactAnalysis(config, input.projectKey, input.candidateSha);
    if (!after || after.key !== matched.key || after.revision?.toLowerCase() !== input.candidateSha.toLowerCase()) {
      throw new Error("Sonar analysis changed during findings retrieval; results are not bound to the requested SHA.");
    }
    return findings;
  }

  return { getGate, getGateDetails, getFindings };
}

const defaultAdapter = createSonarAdapter();

export const getGate = defaultAdapter.getGate;
export const getFindings = defaultAdapter.getFindings;
export const getGateDetails = defaultAdapter.getGateDetails;
export type { SonarFinding };
