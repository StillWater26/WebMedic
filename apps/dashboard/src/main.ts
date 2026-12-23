import { sessions, complete } from "./session.ts";
import { visibleRuns } from "./run-history.ts";
import { isIssueVerified } from "../../../packages/agents/reporting/handover.ts";
import { createDashboardFixture, type DashboardRun, type DashboardRunDetail } from "./demo-fixture.ts";
import type { Issue, RunEvent } from "../../../packages/contracts/index.ts";
import "./styles.css";

type AnyRow = Record<string, unknown>;
type RunDetail = DashboardRunDetail;

type ViewState = {
  runs: DashboardRun[];
  selectedId: string;
  detail?: RunDetail;
  events: RunEvent[];
  reportReady: boolean;
  loading: boolean;
  busy: boolean;
  error: string;
  notice: string;
};

function loadDashboardFixture(): void {
  const fixture = createDashboardFixture();
  state.runs = [fixture.run];
  state.selectedId = runIdOf(fixture.run);
  state.detail = fixture.detail;
  state.events = fixture.events;
  state.reportReady = false;
  state.loading = false;
  state.error = "";
  state.notice = "";
  render();
}

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("Dashboard root #app was not found.");
const state: ViewState = {
  runs: [], selectedId: "", events: [], reportReady: false, loading: true, busy: false, error: "", notice: "",
};
let pollHandle: number | undefined;
let pollBusy = false;
let destroyed = false;

const text = (value: unknown, fallback = "Not recorded"): string =>
  typeof value === "string" && value.trim() ? value : fallback;
const rows = (value: unknown): AnyRow[] => Array.isArray(value) ? value.filter((item) => item && typeof item === "object") as AnyRow[] : [];
const runIdOf = (run: DashboardRun): string => text(run.id ?? run.runId, "");
const escapeHtml = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char] ?? char));
const isTerminal = (status: unknown): boolean => /^(completed|complete|succeeded|success|failed|failure|cancelled|canceled|deferred|needs_review|aborted)$/i.test(text(status, ""));
const apiPath = (id: string, suffix = ""): string => `/api/runs/${encodeURIComponent(id)}${suffix}`;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { Accept: "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = await response.json() as { error?: string };
      if (body.error) message = body.error;
    } catch { /* The report endpoint can return plain text. */ }
    throw new Error(message);
  }
  return await response.json() as T;
}

function formatDate(value: unknown): string {
  const date = new Date(String(value ?? ""));
  return Number.isNaN(date.getTime()) ? "Time not recorded" : date.toLocaleString();
}
function statusClass(value: unknown): string {
  const normal = text(value, "unknown").toLowerCase();
  return ["pass", "fail", "pending", "unknown"].includes(normal) ? normal : "neutral";
}
function safeExternalUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch { return undefined; }
}
function unresolvedIssues(detail: RunDetail): Issue[] {
  return detail.issues.filter(issue => {
    const latest = detail.attempts.filter(a => a.issueId === issue.id).sort((a,b) => b.attempt-a.attempt)[0];
    return !latest?.applied || !latest.diff?.trim() || !isIssueVerified(issue, detail.results, detail.attempts);
  });
}
function renderEmpty(title: string, body: string, canStart = false): void {
  root!.innerHTML = `<main class="mission-shell"><header class="command-bar"><div class="brand-lockup"><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a> <span>//</span> MISSION CONTROL</div></header><section class="p3-empty"><span class="eyebrow">RUN HISTORY</span><h2>${escapeHtml(title)}</h2><p>${escapeHtml(body)}</p><div class="empty-actions">
    <a class="demo-open" href="/?fixture=dashboard">Open demo ↗</a>
    <button id="retry" class="button-quiet">${state.error ? "Retry" : "Check for runs"}</button>${canStart ? `<button class="button-primary" id="start-run" ${state.busy ? "disabled" : ""}>${state.busy ? "Starting…" : "Start first run"}</button>` : ""}</div><p role="status" id="run-status"></p></section></main>`;
  const retry = root!.querySelector<HTMLButtonElement>("#retry")!;
  retry.addEventListener("click", async () => {
    retry.disabled = true;
    retry.textContent = "Checking…";
    await loadRuns();
    const status = root!.querySelector("#run-status");
    if (status && !state.error && !state.runs.length) {
      status.textContent = "Checked at " + new Date().toLocaleTimeString() + ". No live runs found on this device.";
    }
  });
  root!.querySelector("#start-run")?.addEventListener("click", () => void startRun());
}

function render(): void {
  if (state.loading && !state.runs.length && !state.detail) {
    root!.innerHTML = `<main class="mission-shell"><header class="command-bar"><div class="brand-lockup"><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a> <span>//</span> MISSION CONTROL</div><span class="connection fixture">◌ CONNECTING</span></header><div class="loading-line">Connecting to persisted run stream…</div></main>`;
    return;
  }
  const detail = state.detail;
  const current = state.runs.find((run) => runIdOf(run) === state.selectedId);
  if (!detail || !current) {
    renderEmpty(state.error ? "API unavailable" : "No runs yet", state.error || "Start a run to see checkout checks, screenshots and a morning report.", !state.error);
    return;
  }
  const run = detail.run;
  const openIssues = unresolvedIssues(detail);
  const verified = detail.issues.length - openIssues.length;
  const checks = detail.results.flatMap((result) => rows(result.checks));
  const passedChecks = checks.filter((check) => check.result === "pass").length;
  const failedChecks = checks.filter((check) => check.result === "fail").length;
  const gates = detail.results.map((result) => text(result.gate, "unknown"));
  const gate = gates.some((g) => /fail|blocked/i.test(g)) ? "FAILED" : gates.some((g) => /pass|verified/i.test(g)) && !openIssues.length ? "PASSED" : "NEEDS REVIEW";
  const live = detail.mode === "live";
  const preview = new URLSearchParams(location.search).get("fixture") === "dashboard";
  const canViewReport = state.reportReady || preview;
  const latest = [...state.events].slice(-9).reverse();
  const candidate = detail.attempts.at(-1)?.candidateSha ?? "—";
  const stages = [
    { name: "UX SCOUT", match: /scout|ux/i },
    { name: "DIAGNOSTICIAN", match: /diagnos|investigat/i },
    { name: "REPAIR SURGEON", match: /repair|candidate|patch/i },
    { name: "VERIFIER", match: /verif|quality|check/i },
  ];
  const activeStage = Math.max(-1, ...stages.map((s, i) => state.events.some((e) => s.match.test(`${e.type} ${e.message}`)) ? i : -1));
  const stageMarkup = stages.map((stage, i) => {
    const status = activeStage > i ? "DONE" : activeStage === i ? (simulationActive || !isTerminal(run.status) ? "RUNNING" : "DONE") : "IDLE";
    return `<div class="pipeline-stage ${status.toLowerCase()}"><div class="stage-index">0${i+1}</div><div class="stage-main"><strong>${stage.name}</strong><small>${status === "RUNNING" ? "PROCESSING" : status}</small></div><span class="stage-indicator"></span></div>`;
  }).join("");
  root!.innerHTML = `
    <main class="mission-shell">
      <header class="command-bar">
        <div class="brand-lockup"><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a> <span>//</span> MISSION CONTROL</div>
        <div class="command-right"><span class="connection ${live ? "live" : "fixture"}">${live ? "LIVE RUN" : "DEMO · SIMULATED"}</span>
          <label class="history-label" for="run-select">RUN HISTORY</label>
          <select id="run-select">${state.runs.map((item) => { const id=runIdOf(item); return `<option value="${escapeHtml(id)}" ${id===state.selectedId?"selected":""}>${escapeHtml(formatDate(item.startedAt ?? item.createdAt))} · ${escapeHtml(item.status ?? "unknown")}</option>`; }).join("")}</select>
          <button id="refresh-run" class="button-quiet">REFRESH</button>
          <button id="open-verification" class="button-quiet">Verification →</button>
          <button id="open-morning-report" class="button-primary" ${canViewReport ? "" : "disabled"}>${canViewReport ? "Morning Report →" : "REPORT PENDING"}</button>
        </div>
      </header>
      ${state.notice ? `<div class="fixture-note">${escapeHtml(state.notice)}</div>` : ""}
      <section class="run-heading"><div><div class="eyebrow">${live ? "RUN " + escapeHtml(state.selectedId.slice(0,8)) : "CHECKOUT PREVIEW"}</div><h1>${escapeHtml(String(run.projectId || "Checkout monitoring").replace(/[-_]+/g, " ").replace(/\b[a-z]/g, letter => letter.toUpperCase()))}</h1><p>Started ${escapeHtml(formatDate(run.startedAt ?? run.createdAt))} <span class="sep">/</span> STATUS <b>${escapeHtml(run.status ?? "UNKNOWN")}</b></p></div>${live && candidate !== "—" ? `<div class="run-heading-meta"><span class="label-small">CURRENT CANDIDATE</span><code title="${escapeHtml(candidate)}">${escapeHtml(String(candidate).slice(0,7))}</code><button class="text-action" id="copy-sha">COPY HASH</button></div>` : ""}</section>
      <section class="top-split">
        <div class="panel pipeline-panel"><div class="panel-heading"><div><span class="eyebrow">EXECUTION CONTROL</span><h2>Agent pipeline</h2></div><span class="live-mark">${live ? "LIVE" : "SIMULATED"}</span></div><div class="pipeline-list">${stageMarkup}</div><div class="pipeline-foot"><span>4 STAGES</span><span>${escapeHtml(run.status ?? "UNKNOWN").toUpperCase()}</span></div></div>
        <div class="panel feed-panel"><div class="panel-heading"><div><span class="eyebrow">EVENT TELEMETRY</span><h2>Execution feed</h2></div><button id="simulate-run" class="button-quiet" ${preview ? "" : "hidden"}>▶ REPLAY DEMO</button></div><div class="terminal-feed" id="terminal-feed">${latest.map((event) => `<div class="feed-row"><time>${escapeHtml(new Date(event.at).toLocaleTimeString())}</time><span class="feed-type">${escapeHtml(event.type)}</span><span>${escapeHtml(event.message)}</span></div>`).join("") || `<div class="feed-empty">Waiting for agent events…</div>`}</div></div>
      </section>
      <section class="telemetry-strip"><div class="metric"><span>ISSUES DETECTED</span><strong>${detail.issues.length}</strong></div><div class="metric"><span>VERIFIED FIXES</span><strong>${verified}</strong></div><div class="metric"><span>CHECKS PASSED</span><strong>${passedChecks}<i> / ${checks.length}</i></strong><small>${failedChecks} failed</small></div><div class="metric"><span>QUALITY GATE</span><strong class="gate-${gate === "PASSED" ? "pass" : gate === "FAILED" ? "fail" : "pending"}">${gate}</strong></div></section>
      <section class="ledger-section"><div class="section-title"><div><span class="eyebrow">DETECTED ISSUES / VERIFICATION EVIDENCE</span><h2>Issue & verification ledger</h2></div><span>${detail.issues.length} ISSUE(S) · ${checks.length} CHECK(S)</span></div>
        <div class="table-frame"><table class="ledger-table"><thead><tr><th>ISSUE</th><th>SEVERITY</th><th>CANDIDATE</th><th>CHECK</th><th>RESULT</th><th>ARTIFACT</th></tr></thead><tbody>
        ${detail.issues.map((issue) => { const sha=detail.attempts.filter(a=>a.issueId===issue.id).sort((a,b)=>b.attempt-a.attempt)[0]?.candidateSha ?? "—"; const issueChecks=rows(detail.results.filter(r=>r.issueId===issue.id && r.candidateSha===sha).at(-1)?.checks); return issueChecks.length ? issueChecks.map((check) => `<tr><td><strong>${escapeHtml(issue.id)}</strong><small>${escapeHtml(issue.title ?? "Untitled issue")}</small></td><td>${escapeHtml(issue.severity ?? "—")}</td><td>${live && sha !== "—" ? `<code title="${escapeHtml(sha)}">${escapeHtml(String(sha).slice(0,7))}</code><button class="copy-inline" data-copy="${escapeHtml(sha)}" aria-label="Copy candidate hash">⧉</button>` : "—"}</td><td>${escapeHtml(check.name)}</td><td><span class="result ${statusClass(check.result)}">${escapeHtml(check.result)}</span></td><td>${rows(check.evidence)[0]?.path && live ? `<button class="text-action artifact-open" data-kind="${escapeHtml(rows(check.evidence)[0]?.kind ?? "log")}" data-path="${escapeHtml(rows(check.evidence)[0]?.path ?? "No artifact path recorded")}">VIEW ARTIFACT ↗</button>` : "—"}</td></tr>`).join("") : `<tr><td><strong>${escapeHtml(issue.id)}</strong><small>${escapeHtml(issue.title ?? "Untitled issue")}</small></td><td>${escapeHtml(issue.severity ?? "—")}</td><td><code>${live ? escapeHtml(String(sha).slice(0,7)) : "—"}</code></td><td colspan="3">No verification checks recorded</td></tr>`; }).join("") || `<tr><td colspan="6" class="empty-table">No issues have been recorded for this run.</td></tr>`}
        </tbody></table></div>
      </section>
      <section class="bottom-grid"><div class="panel compact-panel"><div class="panel-heading"><div><span class="eyebrow">RUN ACTIVITY</span><h2>Persisted event log</h2></div><span>${state.events.length} EVENTS</span></div><div class="event-list">${state.events.slice(-6).reverse().map(e=>`<div><time>${escapeHtml(formatDate(e.at))}</time><strong>${escapeHtml(e.type)}</strong><p>${escapeHtml(e.message)}</p></div>`).join("") || "No events recorded."}</div></div><div class="panel compact-panel"><div class="panel-heading"><div><span class="eyebrow">HANDOVER</span><h2>Human review</h2></div><span class="result ${gate === "PASSED" ? "pass" : gate === "FAILED" ? "fail" : "pending"}">${gate}</span></div><p class="handover-copy">${openIssues.length ? `${openIssues.length} issue(s) remain unverified and require human attention.` : "No unresolved issue records. Confirm the quality gate before release."}</p>${detail.results.map(r=>{const url=safeExternalUrl(r.prUrl);return `<p class="pr-line">${escapeHtml(r.issueId)} · ${url?`<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">OPEN DRAFT PR ↗</a>`:"No draft PR recorded"}</p>`}).join("")}<button id="download-report" class="button-quiet" ${state.reportReady?"":"disabled"}>DOWNLOAD MORNING REPORT ↓</button></div></section>
      ${state.error ? `<p class="inline-error">${escapeHtml(state.error)}</p>` : ""}
      <div class="artifact-modal" id="artifact-modal" hidden><div class="modal-scrim" data-close-modal></div><section class="modal-window"><div class="modal-head"><div><span class="eyebrow">EVIDENCE INSPECTOR</span><h2 id="modal-title">Artifact preview</h2></div><button class="button-quiet" data-close-modal>CLOSE ×</button></div><div id="modal-body" class="modal-body"></div></section></div>
    </main>`;

  root!.querySelector<HTMLSelectElement>("#run-select")?.addEventListener("change", (event) => { state.selectedId=(event.target as HTMLSelectElement).value; history.replaceState(null, "", "/?runId="+encodeURIComponent(state.selectedId)); state.detail=undefined; state.loading=true; render(); void loadSelectedRun(); });
  root!.querySelector<HTMLButtonElement>("#refresh-run")?.addEventListener("click", () => void refreshAll());
  root!.querySelector<HTMLButtonElement>("#open-morning-report")?.addEventListener("click", () => {
    if (!state.selectedId || !state.detail) return;
    window.location.href = new URLSearchParams(location.search).get("fixture") === "dashboard"
      ? `morning-report.html?fixture=dashboard&runId=${encodeURIComponent(state.selectedId)}`
      : `morning-report.html?source=${state.detail.mode === "fixture" ? "sample" : "live"}&runId=${encodeURIComponent(state.selectedId)}`;
  });
  root!.querySelector<HTMLButtonElement>("#open-verification")?.addEventListener("click", () => {
    if (!state.selectedId || !state.detail) return;
    window.location.href = new URLSearchParams(location.search).get("fixture") === "dashboard"
      ? `verification.html?fixture=dashboard&runId=${encodeURIComponent(state.selectedId)}`
      : `verification.html?runId=${encodeURIComponent(state.selectedId)}`;
  });
  root!.querySelector<HTMLButtonElement>("#download-report")?.addEventListener("click", () => void downloadReport());
  root!.querySelector<HTMLButtonElement>("#copy-sha")?.addEventListener("click", () => { if(candidate !== "—") void navigator.clipboard.writeText(String(candidate)); });
  root!.querySelectorAll<HTMLButtonElement>(".copy-inline").forEach(button => button.addEventListener("click", () => void navigator.clipboard.writeText(button.dataset.copy ?? "")));
  root!.querySelectorAll<HTMLButtonElement>(".artifact-open").forEach(button => button.addEventListener("click", () => {
    const modal=root!.querySelector<HTMLElement>("#artifact-modal")!; const body=root!.querySelector<HTMLElement>("#modal-body")!; const path=button.dataset.path ?? ""; const kind=button.dataset.kind ?? "artifact";
    root!.querySelector<HTMLElement>("#modal-title")!.textContent=path.split("/").pop() || "Artifact preview";
    body.innerHTML=`<div class="artifact-placeholder"><span class="artifact-symbol">${kind.toLowerCase()==="screenshot"?"▧":"≡"}</span><strong>${escapeHtml(kind.toUpperCase())} PREVIEW</strong><code>${escapeHtml(path)}</code><p>${detail.mode === "fixture" ? "This fixture references an illustrative artifact. No binary file is attached to the local sample." : "Artifact preview is not available inline for this record. Use the persisted artifact endpoint when provided by the API."}</p></div>`;
    if (kind.toLowerCase()==="screenshot" && new URLSearchParams(location.search).get("fixture")!=="dashboard") {
      const image = new Image();
      image.alt = "Recorded screenshot for " + state.selectedId;
      image.style.maxWidth = "100%";
      image.onerror = () => { image.alt = "Screenshot unavailable"; };
      image.src = apiPath(state.selectedId, "/evidence") + "?path=" + encodeURIComponent(path);
      body.replaceChildren(image);
    }
    modal.hidden=false;
  }));
  root!.querySelectorAll<HTMLElement>("[data-close-modal]").forEach(el=>el.addEventListener("click",()=>{root!.querySelector<HTMLElement>("#artifact-modal")!.hidden=true;}));
  root!.querySelector<HTMLButtonElement>("#simulate-run")?.addEventListener("click", () => simulateRun());
}

let simulationTimer: number | undefined;
let simulationActive = false;
function simulateRun(): void {
  if (simulationTimer !== undefined) window.clearInterval(simulationTimer);
  simulationActive = true;
  const sequence = [
    ["run.started", "Night Shift fixture execution started."],
    ["scout.issue_detected", "UX Scout detected a delayed mobile checkout confirmation."],
    ["diagnosis.completed", "Diagnostician attached browser evidence and isolated the state transition."],
    ["repair.candidate_created", "Repair Surgeon recorded candidate a1b2c3d for ISSUE-001."],
    ["verification.started", "Verifier started six independent checks."],
    ["verification.completed", "Five checks passed; one test check failed. Human review required."],
  ];
  let index=0;
  state.events=[];
  const add=()=>{const [type,message]=sequence[index]; state.events.push({version:1,runId:state.selectedId,seq:index+1,at:new Date().toISOString(),type,message}); render(); index++; if(index>=sequence.length && simulationTimer!==undefined){window.clearInterval(simulationTimer);simulationTimer=undefined;simulationActive=false; render();}};
  add(); simulationTimer=window.setInterval(add,1100);
}

async function loadRuns(): Promise<void> {
  if (new URLSearchParams(location.search).get("fixture") === "dashboard") return loadDashboardFixture();
  try {
    state.error = "";
    state.loading = true;
    const historyRows = await request<DashboardRun[]>("/api/runs");
    if (!Array.isArray(historyRows)) throw new Error("GET /runs did not return a run array.");
    const groups = await sessions();
    const members = new Set(groups.flatMap(s=>s.runIds));
    const group = groups.find(s=>s.runIds.includes(state.selectedId || new URLSearchParams(location.search).get("runId") || ""));
    if(group){ location.replace("/?session="+encodeURIComponent(group.id));return; }
    const list = await visibleRuns(historyRows.filter(r=>!members.has(runIdOf(r))), state.selectedId || new URLSearchParams(location.search).get("runId") || "");
    if (historyView) {
      state.loading = false;
      state.runs = list;
      root!.innerHTML = `<main class="wm-landing"><header><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a><button id="refresh-history" class="button-quiet">Refresh</button></header>
        <section class="wm-intro"><h1>Run history</h1>
        ${groups.map(s=>{
          const done=s.runIds.filter(id=>historyRows.some(r=>r.id===id&&r.status==="completed")).length;
          return `<a class="history-row" href="/?session=${encodeURIComponent(s.id)}"><strong>${s.mode==="fixture"?"Demo":"Live"} · ${escapeHtml(s.id)}</strong><span>${done}${s.expected?"/"+s.expected:""} cycles · ${complete(s,done)?"Report ready":s.stop||s.endUtc?"Incomplete":"In progress"} →</span></a>`;
        }).join("")}
        ${list.length || groups.length ? list.map(run => `<a class="history-row" href="/?runId=${encodeURIComponent(runIdOf(run))}"><strong>${escapeHtml(run.projectId)} · ${escapeHtml(runIdOf(run).slice(0,8))}</strong><span>${escapeHtml(formatDate(run.startedAt ?? run.createdAt))} · ${escapeHtml(run.status)} →</span></a>`).join("") : "<p>No live runs saved on this device yet.</p>"}
        <p role="status">Checked at ${new Date().toLocaleTimeString()}</p></section></main>`;
      root!.querySelector("#refresh-history")?.addEventListener("click", () => void loadRuns());
      return;
    }
    if (!list.length && historyRows.length && !new URLSearchParams(location.search).has("runId")) {
      state.loading = false;
      state.runs = [];
      state.detail = undefined;
      renderEmpty("Explore WebMedic", "No live runs on this device yet. Explore a simulated checkout investigation. The demo runs entirely in your browser.");
      return;
    }
    state.runs = list;
    state.loading = false;
    if (!state.selectedId) {
      const requested = new URLSearchParams(location.search).get("runId");
      if (requested && !list.some(run => runIdOf(run) === requested)) throw new Error("Requested run unavailable");
      state.selectedId = requested ?? "";
    }
    if (!state.selectedId || !list.some((run) => runIdOf(run) === state.selectedId)) {
      state.selectedId = list.length ? runIdOf(list[0]) : "";
    }
    if (state.selectedId) await loadSelectedRun(true);
    else { state.detail = undefined; render(); }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load runs.";
    state.loading = false;
    state.error = message;
    render();
  } finally {
    state.loading = false;
  }
}

async function loadSelectedRun(renderOnError = true): Promise<void> {
  if (!state.selectedId) { render(); return; }
  try {
    const selected = state.selectedId;
    const [detail, events] = await Promise.all([
      request<RunDetail>(apiPath(state.selectedId)),
      request<RunEvent[]>(apiPath(state.selectedId, "/events")),
    ]);
    if (selected !== state.selectedId) return;
    if (!detail?.run || runIdOf(detail.run) !== selected || !Array.isArray(detail.issues) || !Array.isArray(detail.attempts) || !Array.isArray(detail.results)) {
      throw new Error("GET /runs/:id returned an invalid detail payload.");
    }
    state.detail = detail;
    state.events = Array.isArray(events) ? events : [];
    state.loading = false;
    state.reportReady = false;
    try {
      const report = await fetch(apiPath(state.selectedId, "/report"));
      if (selected !== state.selectedId) return;
      state.reportReady = report.ok && report.status !== 409;
    } catch { state.reportReady = false; }
    state.error = "";
    render();
    updatePolling();
  } catch (error) {
    state.error = error instanceof Error ? error.message : "Unable to load run detail.";
    state.loading = false;
    if (renderOnError) render();
  }
}

async function refreshAll(): Promise<void> {
  await loadRuns();
}

async function startRun(): Promise<void> {
  if (state.busy || state.runs.some((run) => !isTerminal(run.status))) return;
  state.busy = true;
  state.notice = "";
  render();
  try {
    const response = await request<{ runId: string }>("/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!response.runId) throw new Error("POST /runs did not return runId.");
    state.selectedId = response.runId;
    await loadRuns();
    state.notice = `Run queued.`;
  } catch (error) {
    state.error = error instanceof Error ? error.message : "Unable to start run.";
  } finally {
    state.busy = false;
    render();
  }
}

async function downloadReport(): Promise<void> {
  if (!state.selectedId || !state.reportReady) return;
  try {
    const response = await fetch(apiPath(state.selectedId, "/report"));
    if (response.status === 409) throw new Error("The report is not ready yet.");
    if (!response.ok) throw new Error(`Report endpoint returned ${response.status}.`);
    const markdown = await response.text();
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `webmedic-${state.selectedId}-morning-report.md`;
    anchor.click();
    URL.revokeObjectURL(href);
  } catch (error) {
    state.error = error instanceof Error ? error.message : "Unable to download report.";
    render();
  }
}

function updatePolling(): void {
  if (pollHandle !== undefined) window.clearInterval(pollHandle);
  const status = state.detail?.run.status;
  if (!state.selectedId || isTerminal(status)) return;
  pollHandle = window.setInterval(() => {
    if (pollBusy || destroyed) return;
    pollBusy = true;
    void loadRuns().finally(() => { pollBusy = false; });
  }, 2_000);
}

window.addEventListener("beforeunload", () => {
  destroyed = true;
  if (pollHandle !== undefined) window.clearInterval(pollHandle);
});

async function sessionPage(id:string){
  try {
    const session=(await sessions()).find(s=>s.id===id)
    if(!session)throw Error("Session unavailable")
    const details:RunDetail[]=[]
    for(let i=0;i<session.runIds.length;i+=6){
      details.push(...await Promise.all(session.runIds.slice(i,i+6).map(async key=>{
        if(!/^[a-f0-9-]{36}$/.test(key))throw Error("Invalid cycle")
        const d=await request<RunDetail>(apiPath(key))
        if(d.mode!==session.mode||d.run.id!==key)throw Error("Cycle mismatch")
        return d
      })))
    }
    const done=details.filter(d=>d.run.status==="completed").length
    const ready=complete(session,done)
    const report=ready&&params.get("report")==="1"
    const link="/?session="+encodeURIComponent(id)
    const issues=new Set(details.flatMap(d=>d.issues.map(i=>i.title)))
    const results=details.flatMap(d=>d.results)
    const checks=results.flatMap(r=>rows(r.checks))
    const attempts=details.reduce((n,d)=>n+d.attempts.length,0)
    const pending=results.filter(r=>r.gate==="pending").length
    const review=details.filter(d=>unresolvedIssues(d).length).length
    const demo=session.mode==="fixture"
    const title=report?"Morning Report":"Mission Control"
    document.title="WebMedic | "+title
    const expanded=new Set(Array.from(document.querySelectorAll("details[open]"),e=>e.id))
    root!.innerHTML=`<main class="wm-landing shift-view" id="${report?"reportMain":"missionMain"}">
      <header><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a><a href="${report?link:"/?view=history"}">← ${report?"Mission Control":"Run History"}</a></header>
      <section class="wm-intro">
      <strong>${demo?"SIMULATED DEMO":"LIVE SESSION"} · ${escapeHtml(id)} ${session.interrupted?" · INTERRUPTED / RESUMED":""}</strong>
      <h1>${title}</h1>
      <p>Started ${escapeHtml(formatDate(session.startUtc))} ${session.endUtc?" · Ended "+escapeHtml(formatDate(session.endUtc)):""}</p>
      <div class="shift-stats"><div><b>${done}${session.expected?" / "+session.expected:""}</b>Cycles complete</div><div><b>${issues.size}</b>Distinct findings</div><div><b>${attempts}</b>Repair attempts</div><div><b>${checks.filter(c=>c.result==="pass").length} / ${checks.length}</b>Checks passed</div></div>
      ${report?`<h2>Findings and next steps</h2><p>${[...issues].map(escapeHtml).join(" · ")||"No issues recorded."}</p>
      <p>${pending} pending gate results. ${review} cycles contain findings that need review.</p>
      <p>${demo?"All checks and repairs were simulated. No live fix was published. ":""}${review||pending?"Review the affected cycles and confirm the candidate quality gate before approval.":"Review the recorded evidence before release."}</p>
      <button class="button-quiet" onclick="window.print()">Print / Save PDF</button>`:ready?`<nav><button class="button-primary" id="open-morning-report">Open Morning Report →</button></nav>`:`<p role="status">${session.stop||session.endUtc?"Session incomplete. No final report.":"One Morning Report will be available after all cycles finish."}</p>`}
      <h2>Execution timeline</h2>
      ${details.map((d,i)=>`<details id="cycle-${i}" ${expanded.has("cycle-"+i)?"open":""}><summary>Cycle ${i+1} · ${escapeHtml(formatDate(d.run.startedAt))} · ${escapeHtml(d.run.status)}</summary>
      <p>${escapeHtml(d.run.id)}</p><p>${d.issues.map(x=>escapeHtml(x.title)).join(", ")||"No findings recorded"} · ${d.attempts.length} attempts</p>
      ${d.results.map(r=>`<p>Gate · ${escapeHtml(r.gate)}<br>${rows(r.checks).map(c=>escapeHtml(c.name)+" · "+escapeHtml(c.result)).join("<br>")}</p>`).join("")}</details>`).reverse().join("")}</section></main>`
    root!.querySelector("#open-morning-report")?.addEventListener("click",()=>location.assign(link+"&report=1"));
    if(!session.endUtc&&!session.stop)window.setTimeout(()=>void sessionPage(id),10000)
  }catch{renderEmpty("Session unavailable","Refresh to retry loading the saved cycles.");root!.querySelector("#retry")?.replaceWith(Object.assign(document.createElement("a"),{href:location.href,textContent:"Retry"}))}
}

const params = new URLSearchParams(location.search);
const historyView = params.get("view") === "history" && !params.has("runId") && !params.has("fixture");
if (params.get("session")) void sessionPage(params.get("session")!);
else if (historyView || params.has("runId") || params.has("fixture") || params.get("view") === "mission") {
  if (historyView) document.title = "WebMedic | Run history";
  void loadRuns();
} else {
  document.title = "WebMedic | Overnight website maintenance";
  root.innerHTML = `
    <main class="wm-landing">
      <header><a class="wm-home" href="/" aria-label="WebMedic home"><img src="/webmedic.svg" alt="WebMedic"></a></header>
      <section class="wm-intro wm-overview">
        <h1>Your website never sleeps.<br><span>Neither does WebMedic.</span></h1>
        <p>WebMedic is an AI-powered website maintenance assistant that detects usability issues, investigates their causes, attempts targeted repairs and verifies the results while you sleep.</p>
        <p>Its autonomous agents work together to test mobile and desktop experiences, preserve progress through interruptions and flag issues that need human attention.</p>
        <p>Our current implementation focuses on checkout usability, detecting problems such as overlapping buttons and blocked customer interactions.</p>
        <p><strong>Wake up to a Morning Report</strong> showing what went wrong, what was repaired, what passed verification and what still needs your attention.</p>
        <nav aria-label="Workspace">
          <a href="/?fixture=dashboard">Explore Demo →</a>
          <a href="/?view=history">Run History →</a>
        </nav>
      </section>
    </main>`;
}
