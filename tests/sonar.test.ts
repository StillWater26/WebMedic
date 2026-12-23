import { test } from "node:test";
import assert from "node:assert/strict";
import { createSonarAdapter } from "../packages/adapters/sonar/index.ts";

const PROJECT = "demo_org_webmedic";
const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);

type MockState = { revision: string; gate: string; queued?: boolean; issueCount?: number; fail?: boolean; history?: Array<{key:string;revision:string;date:string}> };
function mockFetch(state: MockState): typeof fetch {
  return async (input: RequestInfo | URL) => {
    if (state.fail) throw new Error("simulated timeout");
    const url = new URL(String(input));
    if (url.pathname.endsWith("/project_analyses/search")) {
      const analyses = state.history ?? (state.revision ? [{ key: "analysis-1", revision: state.revision, date: "2026-12-22T10:00:00Z" }] : []);
      return new Response(JSON.stringify({ analyses, paging: { total: analyses.length } }), { status: 200 });
    }
    if (url.pathname.endsWith("/ce/component")) {
      return new Response(JSON.stringify({ queue: state.queued ? [{ status: "PENDING" }] : [], current: null }), { status: 200 });
    }
    if (url.pathname.endsWith("/measures/component")) {
      const details = { level: state.gate, conditions: [{ level: state.gate === "ERROR" ? "ERROR" : "OK", metric: "new_coverage", actual: "55", error: "80" }] };
      return new Response(JSON.stringify({ component: { measures: [
        { metric: "alert_status", value: state.gate },
        { metric: "quality_gate_details", value: JSON.stringify(details) },
      ] } }), { status: 200 });
    }
    if (url.pathname.endsWith("/issues/search")) {
      const issues = state.issueCount ? [{ key: "issue-1", component: `${PROJECT}:src/App.tsx`, message: "Review this finding" }] : [];
      return new Response(JSON.stringify({ issues, paging: { total: issues.length } }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
}

const config = (state: MockState) => ({
  baseUrl: "https://sonarcloud.io",
  token: "test-token",
  projectKey: PROJECT,
  fetchImpl: mockFetch(state),
});

test("passes only when an analysis for the exact SHA and project has an OK gate", async () => {
  const adapter = createSonarAdapter(config({ revision: SHA, gate: "OK" }));
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA }), "pass");
});

test("wrong project is UNKNOWN rather than borrowing another project's pass", async () => {
  const adapter = createSonarAdapter(config({ revision: SHA, gate: "OK" }));
  assert.equal(await adapter.getGate({ projectKey: "another_project", candidateSha: SHA }), "unknown");
});

test("stale or missing analysis cannot pass", async () => {
  const adapter = createSonarAdapter(config({ revision: SHA, gate: "OK" }));
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA2 }), "unknown");
});

test("an older matching analysis is stale when a newer revision exists", async () => {
  const adapter = createSonarAdapter(config({
    revision: SHA2, gate: "OK",
    history: [
      { key: "analysis-new", revision: SHA2, date: "2026-12-22T12:00:00Z" },
      { key: "analysis-old", revision: SHA, date: "2026-12-22T10:00:00Z" },
    ],
  }));
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA }), "unknown");
});

test("in-progress analysis is pending", async () => {
  const adapter = createSonarAdapter(config({ revision: "", gate: "NONE", queued: true }));
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA }), "pending");
});

test("failed gate exposes actionable findings only for the matching SHA", async () => {
  const adapter = createSonarAdapter(config({ revision: SHA, gate: "ERROR", issueCount: 1 }));
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA }), "fail");
  assert.deepEqual(await adapter.getFindings({ projectKey: PROJECT, candidateSha: SHA }), [{
    key: "issue-1", path: "src/App.tsx", message: "Review this finding",
  }]);
});

test("findings are not represented as an empty list when the analysis is stale", async () => {
  const adapter = createSonarAdapter(config({ revision: SHA, gate: "OK" }));
  await assert.rejects(() => adapter.getFindings({ projectKey: PROJECT, candidateSha: SHA2 }), /no Sonar analysis matches/i);
});

test("timeouts and inaccessible Sonar remain UNKNOWN", async () => {
  const adapter = createSonarAdapter(config({ revision: SHA, gate: "OK", fail: true }));
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA }), "unknown");
  await assert.rejects(() => adapter.getFindings({ projectKey: PROJECT, candidateSha: SHA }), /timeout/i);
});

test("a successful empty issues query returns an empty findings list", async () => {
  const adapter = createSonarAdapter(config({ revision: SHA, gate: "OK", issueCount: 0 }));
  assert.deepEqual(await adapter.getFindings({ projectKey: PROJECT, candidateSha: SHA }), []);
});

test("the gate is UNKNOWN if the branch advances while its metrics are read", async () => {
  let analysisReads = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/project_analyses/search")) {
      analysisReads += 1;
      const key = analysisReads === 1 ? "analysis-before" : "analysis-after";
      return new Response(JSON.stringify({ analyses: [{ key, revision: SHA, date: "2026-12-22T10:00:00Z" }] }), { status: 200 });
    }
    if (url.pathname.endsWith("/measures/component")) {
      return new Response(JSON.stringify({ component: { measures: [{ metric: "alert_status", value: "OK" }] } }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const adapter = createSonarAdapter({ baseUrl: "https://sonarcloud.io", token: "test-token", projectKey: PROJECT, fetchImpl });
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA }), "unknown");
});

test("a new candidate SHA is independently checked", async () => {
  const state: MockState = { revision: SHA, gate: "OK" };
  const adapter = createSonarAdapter({ ...config(state), fetchImpl: mockFetch(state) });
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA2 }), "unknown");
  state.revision = SHA2;
  assert.equal(await adapter.getGate({ projectKey: PROJECT, candidateSha: SHA2 }), "pass");
});
