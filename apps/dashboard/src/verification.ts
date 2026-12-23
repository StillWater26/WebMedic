import { visibleRuns } from "./run-history.ts";
import { z } from "zod";
import { Run as RunSchema, Issue as IssueSchema, RepairAttempt, VerificationResult } from "../../../packages/contracts/index.ts";
import { persistedRunId } from "./api.ts";

import "./styles.css";
import "./verification.css";
import { createDashboardFixture, type DashboardFixture } from "./demo-fixture.ts";
import { deriveWebMedicVerdict } from "../../../packages/agents/reporting/report-data.ts";

type Issue = { id: string; title: string; severity: string; observed: string };
type DiagnosticCheck = {
  width: number;
  height: number;
  path: string;
  blocked?: boolean;
  receiver: string;
  point?: { x: number; y: number };
};
type Run = {
  id: string;
  issues: Issue[];
  checks: DiagnosticCheck[];
};

const app = document.querySelector<HTMLDivElement>("#verification-app")!;
let runs: Run[] = [];
let activeRun = "";
let activeIssue = "";

const query = new URLSearchParams(location.search);
const dashboardFixtureMode = query.get("fixture") === "dashboard";
let dashboardFixtureData: DashboardFixture | undefined;
let liveRunDetail: DashboardFixture["detail"] | undefined;
let previewMode = query.get("preview") === "1" || dashboardFixtureMode;

function previewImage(width: number, height: number, blocked: boolean) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="360" viewBox="0 0 600 360">
    <rect width="600" height="360" fill="#111827"/>
    <rect x="155" y="35" width="290" height="290" rx="18" fill="#1f2937" stroke="#64748b"/>
    <text x="300" y="85" text-anchor="middle" fill="white" font-size="22">WebMedic Store</text>
    <rect x="190" y="120" width="220" height="55" rx="8" fill="#374151"/>
    <text x="300" y="154" text-anchor="middle" fill="white" font-size="16">Your cart</text>
    <rect x="190" y="205" width="220" height="55" rx="8" fill="#2563eb"/>
    <text x="300" y="239" text-anchor="middle" fill="white" font-size="16">Checkout</text>
    ${blocked ? '<rect x="190" y="195" width="220" height="75" rx="8" fill="#dc2626" opacity=".85"/><text x="300" y="239" text-anchor="middle" fill="white" font-size="16">Chat overlay</text>' : ""}
    <text x="300" y="345" text-anchor="middle" fill="#9ca3af" font-size="13">${width} × ${height} · SAMPLE EVIDENCE</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function loadPreview() {
  previewMode = true;
  runs = [{
    id: "preview-run-001",
    issues: [{
      id: "UX-001",
      title: "Chat overlay blocks mobile checkout",
      severity: "high",
      observed: "The floating chat widget intercepts taps on the Checkout button at mobile viewport sizes."
    }],
    checks: [
      { width: 390, height: 844, path: "mobile.png", blocked: true, receiver: "Chat widget", point: { x: 300, y: 232 } },
      { width: 1440, height: 900, path: "desktop.png", blocked: false, receiver: "Checkout button", point: { x: 720, y: 450 } }
    ]
  }];
  activeRun = runs[0].id;
  activeIssue = runs[0].issues[0].id;
  render();
}

const escapeHTML = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);

const evidenceUrl = (runId: string, path: string) =>
  `/api/runs/${encodeURIComponent(runId)}/evidence?path=${encodeURIComponent(path)}`;

function render() {
  const run = runs.find((item) => item.id === activeRun);
  const issue = run?.issues.find((item) => item.id === activeIssue);

  if (!run || !issue) {
    app.innerHTML = `<main class="live-shell"><header class="live-header"><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a><a href="/?view=mission">Mission Control</a></header><div class="live-welcome"><h1>Repair verification</h1></div><section class="live-panel"><h2>No issues to verify</h2><p>This run has no recorded diagnostic issues.</p></section></main>`;
    return;
  }

  app.innerHTML = `
    <main class="live-shell">
      <header class="live-header">
      ${previewMode ? `<div class="pill unknown">${dashboardFixtureMode ? "SHARED DASHBOARD FIXTURE · NOT A LIVE RUN" : "DEMO PREVIEW · SAMPLE DATA · NOT A REAL RUN"}</div>` : ""}
        <a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a>
        <a href="${dashboardFixtureMode ? "/?fixture=dashboard" : previewMode ? "/?view=mission" : "/?runId=" + encodeURIComponent(run.id)}">← Mission Control</a>
        <a href="${dashboardFixtureMode ? `morning-report.html?fixture=dashboard&runId=${encodeURIComponent(run.id)}` : previewMode ? "morning-report.html?sample=001" : `morning-report.html?source=${liveRunDetail?.mode === "fixture" ? "sample" : "live"}&runId=${encodeURIComponent(run.id)}`}">Morning Report →</a>
      </header>
      <section class="live-welcome">
        <div>
          <p class="eyebrow">INDEPENDENT REPAIR VALIDATION</p>
          <h1>Did the fix work<span class="brand-dot">?</span></h1>
          <p>Same issue. Same acceptance checks. Evidence before accepting a repair.</p>
        </div>
        <div class="live-run-select">
          <label for="run-select">DIAGNOSTIC RUN</label>
          <select id="run-select">
            ${runs.map((item) => `<option value="${escapeHTML(item.id)}" ${item.id === activeRun ? "selected" : ""}>${escapeHTML(item.id.slice(0, 8))}</option>`).join("")}
          </select>
          <label for="issue-select">ISSUE</label>
          <select id="issue-select">
            ${run.issues.map((item) => `<option value="${escapeHTML(item.id)}" ${item.id === activeIssue ? "selected" : ""}>${escapeHTML(item.id)} · ${escapeHTML(item.title)}</option>`).join("")}
          </select>
        </div>
      </section>
      <section id="verification-result" class="live-panel">
        <p>Loading verification result…</p>
      </section>
      <section class="live-section">
        <div class="live-section-heading">
          <div><p class="eyebrow">BASELINE</p><h2>Before the repair</h2></div>
          <span>Original diagnostic evidence</span>
        </div>
        <div class="live-evidence">
          ${run.checks.map((check) => `
            <article class="live-evidence-card">
              <div class="live-evidence-heading">
                <strong>${check.width && check.height ? `${check.width} × ${check.height}` : "Viewport not recorded"}</strong>
                <span class="pill ${check.blocked === undefined ? "unknown" : check.blocked ? "fail" : "pass"}">${check.blocked === undefined ? "NOT RECORDED" : check.blocked ? "BLOCKED" : "CLEAR"}</span>
              </div>
              <img src="${previewMode ? previewImage(check.width, check.height, check.blocked ?? false) : evidenceUrl(run.id, check.path)}" alt="Before repair ${check.width} by ${check.height}" />
              <p>Observed receiver / cause: <b>${escapeHTML(check.receiver || "Not recorded")}</b></p>
              <p>Tap position: <b>${check.point ? `${check.point.x}, ${check.point.y}` : "Not recorded"}</b></p>
            </article>
          `).join("")}
        </div>
      </section>
    </main>
  `;

  document.querySelector<HTMLSelectElement>("#run-select")!.onchange = (event) => {
    activeRun = (event.target as HTMLSelectElement).value;
    activeIssue = runs.find((item) => item.id === activeRun)?.issues[0]?.id ?? "";
    render();
  };

  document.querySelector<HTMLSelectElement>("#issue-select")!.onchange = (event) => {
    activeIssue = (event.target as HTMLSelectElement).value;
    render();
  };

  loadVerification(run.id, issue.id);
}

function loadVerification(runId: string, issueId: string) {
  const panel = document.querySelector<HTMLDivElement>("#verification-result");
  if (!panel) return;

    const sourceDetail = dashboardFixtureData?.detail ?? liveRunDetail;
    if (sourceDetail) {
      const result = [...sourceDetail.results].reverse().find((item) => item.issueId === issueId);
      const attempt = [...sourceDetail.attempts].sort((a, b) => b.attempt - a.attempt).find((item) => item.issueId === issueId);
      const checks = result?.checks ?? [];
      const passed = checks.filter((check) => check.result === "pass").length;
      const failed = checks.filter((check) => check.result === "fail").length;
      const verdict = deriveWebMedicVerdict(
        { attempted: Boolean(attempt) && attempt?.attempted !== false, applied: attempt?.applied === true, candidateSha: attempt?.candidateSha, diff: attempt?.diff ?? "" },
        { candidateSha: result?.candidateSha, gate: result?.gate, skipped: !result || result.skipped === true, checks },
      );
      const status = sourceDetail.issues.find(issue => issue.id === issueId)?.status;
      const outcome = sourceDetail.mode === "fixture" ? "NOT VERIFIED" : verdict === "VERIFIED" && status !== "ready_for_review" ? "NEEDS HUMAN REVIEW" : verdict;
      const isFixture = dashboardFixtureMode || sourceDetail.mode === "fixture";
      const evidenceList = (path: string) => dashboardFixtureMode
        ? escapeHTML(path)
        : `<a href="${evidenceUrl(runId, path)}" target="_blank" rel="noreferrer">Open screenshot ↗</a>`;
      panel.innerHTML = `
        <p class="eyebrow">INDEPENDENT VERIFICATION RESULT · ${isFixture ? "DEMO DATA" : "PERSISTED RUN RECORDS"}</p>
        <div class="live-section-heading"><h2>Outcome: <span>${outcome}</span></h2><span>${passed} passed · ${failed} failed · ${checks.length - passed - failed} unknown</span></div>
        ${isFixture ? "" : `<p>Candidate <code>${escapeHTML(result?.candidateSha ?? attempt?.candidateSha ?? "Not recorded")}</code></p>`}
        <span class="pill ${failed ? "fail" : outcome === "VERIFIED" ? "pass" : "unknown"}">QUALITY GATE: ${escapeHTML((result?.gate ?? "unknown").toUpperCase())}</span>
        <p class="honesty">${isFixture ? "These checks are simulated. This demo has no applied repair or verified candidate commit." : !attempt?.applied || !attempt.diff?.trim() ? "Missing evidence of an applied change. The checks alone cannot verify a repair." : result?.candidateSha !== attempt.candidateSha ? "No matching verification result for this candidate." : "Review the checks and candidate quality gate together."}</p>
        <div class="live-issues">
          ${checks.map((check) => `<article class="live-issue"><div class="live-issue-top"><strong>${escapeHTML(check.name)}</strong><span class="pill ${check.result === "pass" ? "pass" : check.result === "fail" ? "fail" : "unknown"}">${escapeHTML(check.result.toUpperCase())}</span></div><p>${isFixture ? "Simulated check" : check.evidence.length ? `Recorded evidence: ${check.evidence.map((item) => evidenceList(item.path)).join(", ")}` : "No attachment"}</p></article>`).join("") || `<p>No verification result is recorded for this issue.</p>`}
        </div>

      `;
      return;
    }

    if (previewMode) {
    panel.innerHTML = `
      <p class="eyebrow">INDEPENDENT VERIFICATION RESULT</p>
      <div class="live-section-heading">
        <h2>Repair gate: <span> PENDING</span></h2>
        <span>0 passed · 0 failed · 4 awaiting verification</span>
      </div>
      <p>Candidate: <code>Not generated</code></p>
      <span class="pill unknown">PENDING — NO SUCCESS CLAIMED</span>
      <div class="live-issues">
        ${["Checkout opens on mobile", "Chat remains accessible on mobile", "Checkout opens on desktop", "Chat remains accessible on desktop"].map((name) => `
          <article class="live-issue">
            <div class="live-issue-top">
              <strong>${name}</strong>
              <span class="pill unknown">NOT RUN</span>
            </div>
            <p>Waiting for a real repair candidate and verification run.</p>
          </article>
        `).join("")}
      </div>
      <p class="honesty">This is a visual preview using sample data. No repair has been tested or verified.</p>
    `;
    return;
  }

  panel.innerHTML = `<p class="eyebrow">VERIFICATION DATA NOT AVAILABLE</p><h2>No run details were supplied.</h2><p>Open a selected run from the Main Dashboard or choose an explicit sample preview.</p>`;
}

function toVerificationRun(detail: DashboardFixture["detail"]): Run {
  const issues = detail.issues.map((issue) => ({
    id: issue.id, title: issue.title, severity: issue.severity, observed: issue.observed,
  }));
  const checks = detail.issues.flatMap((issue) => issue.evidence
    .filter((item) => item.kind === "screenshot")
    .map((item) => ({
      width: issue.viewport?.[0] ?? 0,
      height: issue.viewport?.[1] ?? 0,
      path: item.path,
      blocked: /block|obstruct|intercept/i.test(`${issue.title} ${issue.observed}`) ? true : undefined,
      receiver: issue.diagnosis?.suspectedCause ?? "Not supplied by the issue record",
    })));
  return { id: String(detail.run.id ?? detail.run.runId), issues, checks };
}

async function loadLiveRun(runId: string): Promise<void> {
  const response = await fetch(`/api/runs/${await persistedRunId(runId)}`, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Run detail API returned ${response.status}.`);
  const detail = z.object({
    run: RunSchema,
    mode: z.enum(["live","fixture"]),
    issues: z.array(IssueSchema.extend({ diagnosis: z.object({ suspectedCause: z.string().optional() }).optional() })),
    attempts: z.array(RepairAttempt.extend({ applied: z.boolean().optional(), attempted: z.boolean().optional(), diff: z.string().optional() })),
    results: z.array(VerificationResult.extend({ skipped: z.boolean().optional() })),
  }).parse(await response.json());
  if (!detail?.run || detail.run.id !== runId || !Array.isArray(detail.issues) || !Array.isArray(detail.attempts) || !Array.isArray(detail.results)) {
    throw new Error("Run detail response is missing issues, attempts or verification results.");
  }
  liveRunDetail = detail;
  runs = [toVerificationRun(detail)];
  activeRun = runs[0].id;
  activeIssue = runs[0].issues[0]?.id ?? "";
  render();
}

async function start() {
  if (dashboardFixtureMode) {
    dashboardFixtureData = createDashboardFixture();
    runs = [toVerificationRun(dashboardFixtureData.detail)];
    runs[0].checks = dashboardFixtureData.baselineChecks;
    activeRun = runs[0].id;
    activeIssue = runs[0].issues[0]?.id ?? "";
    render();
    return;
  }
  if (previewMode) {
    loadPreview();
    return;
  }

  const requestedRunId = query.get("runId");
  try {
    if (requestedRunId) {
      await loadLiveRun(requestedRunId);
      return;
    }
    const response = await fetch("/api/runs", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Run API returned ${response.status}`);
    const rows = await response.json() as Array<{ id?: string; runId?: string }>;
    const [first] = await visibleRuns(rows);
    const firstId = first?.id ?? first?.runId;
    if (!firstId) {
      app.innerHTML = '<main class="live-shell"><header class="live-header"><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a></header><section class="live-panel"><p class="eyebrow">REPAIR VERIFICATION</p><h1>Awaiting a live run</h1><p>Once a run starts, its checks and evidence will appear here.</p><a href="/?view=mission">Mission Control</a></section></main>';
      return;
    }
    await loadLiveRun(firstId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Live verification is unavailable.";
    app.innerHTML = `<main class="live-shell"><header class="live-header"><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a><a href="/?view=mission">Mission Control</a></header><section class="live-panel"><p class="eyebrow">LIVE DATA UNAVAILABLE</p><h1>Verification could not be loaded.</h1><p>${escapeHTML(message)}</p><p>Use <a href="verification.html?preview=1">the standalone sample preview</a> to inspect the page without a backend.</p></section></main>`;
  }
}

void start();
