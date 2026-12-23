import { persistedRunId } from "./api.ts";
import {
  WebMedicReportSchema,
  type WebMedicArtifact,
  type WebMedicChapter,
  type WebMedicReportData,
  type WebMedicTask,
  type WebMedicVerdict,
} from "../../../packages/agents/reporting/web-schema.ts";
import { sampleReport001, sampleReport002 } from "../../../packages/agents/reporting/mock-data.ts";
import { buildWebMedicReportData, deriveAggregateWebMedicVerdict, deriveWebMedicVerdict } from "../../../packages/agents/reporting/report-data.ts";
import { createDashboardFixture } from "./demo-fixture.ts";
import "./morning-report.css";

declare global {
  interface Window {
    /** Validate and render a complete WebMedic case-file payload in the current page. */
    renderWebMedicReport: (payload: unknown) => WebMedicReportData;
  }
}

const sceneNumbers: Record<string, number> = {
  discovery: 1,
  investigation: 2,
  repair: 3,
  verdict: 4,
  handover: 5,
};
const sceneLabels: Record<string, [string, string, string]> = {
  discovery: ["The crime scene", "The recorded browser failure.", "Discovery"],
  investigation: ["Under the microscope", "The Scout's recorded findings.", "Investigation"],
  repair: ["A measured repair", "Only the supplied candidate diff.", "Repair"],
  verdict: ["Proof, not promises", "The computed verification outcome.", "Verification"],
  handover: ["Left on your desk", "The next human decisions.", "Handover"],
};

let currentReport: WebMedicReportData | undefined;
let chapterObserver: IntersectionObserver | undefined;
let revealObserver: IntersectionObserver | undefined;
let currentRunId = "";

const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Morning Report element #${id} was not found.`);
  return element as T;
};
const optionalById = <T extends Element>(id: string): T | null => document.getElementById(id) as T | null;
const esc = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char] ?? char));

function currentVerdict(data: WebMedicReportData): WebMedicVerdict {
  const repair = data.chapters[2].evidence;
  const verification = data.chapters[3].evidence;
  if (repair.type !== "code_diff" || verification.type !== "verdict_stamp") return "NOT VERIFIED";
  if (verification.issueOutcomes?.length) {
    return deriveAggregateWebMedicVerdict(verification.issueOutcomes.map((outcome) => ({
      issueId: outcome.issueId,
      ...(outcome.blocked ? { blocked: true } : {}),
      repair: { ...outcome.repair, diff: outcome.repair.diffPresent ? "present" : "" },
      verification: outcome.verification,
    })));
  }
  return deriveWebMedicVerdict(
    { attempted: repair.attempted, applied: repair.applied, candidateSha: repair.candidateSha, diff: repair.diff ?? "" },
    { candidateSha: verification.candidateSha, gate: verification.gate, skipped: verification.skipped === true, checks: verification.checks },
  );
}

function statusTone(verdict: WebMedicVerdict): string {
  if (verdict === "VERIFIED") return "verified";
  if (verdict === "FAILED") return "failed";
  if (verdict === "NEEDS HUMAN REVIEW") return "review";
  return "unverified";
}

function safeArtifactPath(artifact: WebMedicArtifact | undefined): string | undefined {
  if (!artifact?.path) return undefined;
  const path = artifact.path.replace(/\\/g, "/");
  if (path.startsWith("/") || /^[a-z]:/i.test(path) || path.split("/").includes("..")) return undefined;
  return path;
}

function artifactUrl(path: string): string {
  return `/api/runs/${encodeURIComponent(currentRunId)}/evidence?path=${encodeURIComponent(path)}`;
}

function statusPill(verdict: WebMedicVerdict): string {
  return verdict;
}

function renderMetric(value: string, label: string, detail: string, index: number): string {
  return `<div class="metric"><span class="metric-num">0${index + 1}</span><div><strong>${esc(value)} ${esc(label)}</strong><span>${esc(detail)}</span></div></div>`;
}

function renderEvidenceDisclosure(chapter: WebMedicChapter, data: WebMedicReportData, verdict: WebMedicVerdict): string {
  const status = chapter.id === "04" ? statusPill(verdict) : chapter.statusPill;
  const labelByType: Record<string, string> = {
    screenshot: "Browser exhibit",
    terminal_and_quote: "Scout notes and trace",
    code_diff: "Repair evidence",
    verdict_stamp: "Verification record",
    checklist: "Human handover",
  };
  return `<details class="evidence-disclosure">
    <summary><span>OPEN EVIDENCE / ${esc(labelByType[chapter.evidence.type] ?? "Case evidence")}</span><span class="evidence-summary-right"><span class="evidence-pill ${esc(chapter.id === "04" ? statusTone(verdict) : "neutral")}">${esc(status)}</span><span class="evidence-toggle">[ + ]</span></span></summary>
    <div class="evidence-content">${renderEvidence(chapter, data)}</div>
  </details>`;
}

function renderScreenshotEvidence(chapter: WebMedicChapter): string {
  if (chapter.evidence.type !== "screenshot") return "";
  const evidence = chapter.evidence;
  const artifactPath = safeArtifactPath(evidence.artifact);
  const artifactButton = artifactPath
    ? `<button class="button secondary" type="button" data-inspect-artifact="${esc(artifactPath)}" data-artifact-kind="image">Inspect screenshot ↗</button>`
    : `<span class="artifact-missing">No screenshot artifact was attached to this report.</span>`;
  return `<figure class="exhibit">
    <div class="exhibit-label"><span>${esc(evidence.label)}</span><span>${esc(evidence.viewport ?? "Viewport not recorded")}</span></div>
    <div class="browser-mock"><div class="browser-bar"><i class="browser-dot"></i><i class="browser-dot"></i><i class="browser-dot"></i><span class="browser-url">${esc(evidence.url ?? "Route not recorded")}</span></div>
      <div class="browser-body"><div><div class="mock-heading"></div><div class="mock-line"></div><div class="mock-line short"></div><div class="mock-line"></div><span class="mock-cta">INTERACTION TARGET</span></div><div class="mock-side"><div class="mock-line"></div><div class="mock-line short"></div><div class="mock-line"></div></div><div class="mock-modal"><strong>OVERLAY / RECONSTRUCTION</strong><p>${esc(evidence.annotation ?? "No annotation supplied.")}</p></div><div class="red-circle"></div></div>
    </div>
    <figcaption class="exhibit-caption"><span>${esc(evidence.caption ?? "Browser reconstruction")}</span><span>Reconstruction is not the original screenshot.</span></figcaption>
    <div class="evidence-actions">${artifactButton}${evidence.relatedArtifacts?.length ? evidence.relatedArtifacts.map((artifact) => {
      const path = safeArtifactPath(artifact);
      return path ? `<button class="button secondary" type="button" data-inspect-artifact="${esc(path)}" data-artifact-kind="image">Inspect ${esc(artifact.label ?? "related screenshot")} ↗</button>` : "";
    }).join("") : ""}</div>
  </figure>`;
}

function diagnosisRows(diagnosis: Extract<WebMedicChapter["evidence"], { type: "terminal_and_quote" }>['diagnosis']): string {
  const fields: Array<[string, string | undefined]> = [
    ["Target", diagnosis.target],
    ["Viewport", diagnosis.viewport],
    ["Finding", diagnosis.finding],
    ["Suspected cause", diagnosis.suspectedCause],
    ["Recommended action", diagnosis.recommendedAction],
    ["Confidence", diagnosis.confidence],
    ["Confidence basis", diagnosis.confidenceBasis],
  ];
  return `<dl class="diagnosis-grid">${fields.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value || "Not supplied by agent")}</dd></div>`).join("")}</dl>`;
}

function renderTerminalEvidence(chapter: WebMedicChapter): string {
  if (chapter.evidence.type !== "terminal_and_quote") return "";
  const evidence = chapter.evidence;
  const visible = evidence.logLines.slice(0, 8);
  const full = evidence.fullLogLines ?? evidence.logLines;
  const more = full.length > visible.length;
  const logArtifact = safeArtifactPath(evidence.artifact);
  return `${evidence.quote ? `<blockquote class="bubble">“${esc(evidence.quote)}”<small>— ${esc(evidence.speaker ?? "Recorded agent note")}</small></blockquote>` : `<p class="artifact-missing">No agent quotation was supplied. The structured diagnosis below is the source record.</p>`}
    ${diagnosisRows(evidence.diagnosis)}
    <div class="terminal"><div class="terminal-head"><span>RAW TRACE / DIAGNOSTIC OUTPUT</span><span>${esc(evidence.logLabel ?? "run.log")}</span></div><pre id="visibleTrace">${visible.map(renderLogLine).join("\n") || "No browser trace events were supplied."}</pre>
      ${more ? `<div class="terminal-full" id="fullTrace" hidden><pre>${full.map(renderLogLine).join("\n")}</pre></div><div class="evidence-actions"><button class="button secondary" type="button" id="toggleFullLog">Show full log (${full.length} lines)</button></div>` : ""}
      ${logArtifact ? `<div class="evidence-actions"><button class="button secondary" type="button" data-inspect-artifact="${esc(logArtifact)}" data-artifact-kind="text">Inspect raw log ↗</button></div>` : ""}
    </div>`;
}

function renderLogLine(line: string): string {
  const tone = /fail|error|obstruct|blocked|timeout/i.test(line) ? "bad" : /pass|success|verified/i.test(line) ? "good" : "dim";
  return `<span class="${tone}">${esc(line)}</span>`;
}

function renderDiffLines(diff: string): string {
  return diff.split(/\r?\n/).map((line) => {
    const kind = line.startsWith("+++") || line.startsWith("---") ? "context" : line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : "context";
    const sign = kind === "add" ? "+" : kind === "remove" ? "−" : " ";
    return `<div class="diff-line ${kind}"><span class="sign">${sign}</span><span>${esc(line)}</span></div>`;
  }).join("");
}

function renderRepairEvidence(chapter: WebMedicChapter): string {
  if (chapter.evidence.type !== "code_diff") return "";
  const evidence = chapter.evidence;
  const hasDiff = evidence.attempted && Boolean(evidence.diff?.trim());
  if (!evidence.attempted) {
    return `<div class="diff"><div class="diff-head"><span>${esc(evidence.file ?? "change-set / unavailable")}</span><span>NO PATCH</span></div><div class="no-repair-panel" style="display:block"><strong>NO REPAIR COMPLETED</strong><p>The investigation ended without a repair candidate. No code was changed. The original issue remains unresolved.</p></div></div>`;
  }
  if (!hasDiff) {
    return `<div class="diff"><div class="diff-head"><span>${esc(evidence.file ?? "change-set / unavailable")}</span><span>DIFF MISSING</span></div><div class="no-repair-panel" style="display:block"><strong>REPAIR EVIDENCE INCOMPLETE</strong><p>A repair attempt was recorded, but no candidate diff was supplied. The changed code cannot be inspected, so this report cannot establish that the repair was applied.</p></div></div>`;
  }
  const diffArtifact = safeArtifactPath(evidence.artifact);
  return `<div class="repair-toolbar"><span class="eyebrow">CHANGE SET / ${evidence.applied ? "APPLIED CANDIDATE" : "CANDIDATE NOT APPLIED"}</span><span class="chapter-tag">+${evidence.linesAdded ?? "?"} / −${evidence.linesRemoved ?? "?"}</span></div>
    <div class="diff"><div class="diff-head"><span>${esc(evidence.file ?? "Changed file not supplied")}</span><span>${evidence.applied ? "APPLIED" : "NOT APPLIED"}</span></div><div class="diff-body">${renderDiffLines(evidence.diff ?? "")}</div></div>
    <aside class="annotation"><p>${esc(evidence.explanation ?? "No repair explanation was supplied by the repair agent.")}</p></aside>
    <div class="evidence-actions">${evidence.candidateSha ? `<span class="artifact-missing">Candidate SHA: <code>${esc(evidence.candidateSha)}</code></span>` : `<span class="artifact-missing">Candidate SHA not supplied.</span>`}${diffArtifact ? `<button class="button secondary" type="button" data-inspect-artifact="${esc(diffArtifact)}" data-artifact-kind="text">Inspect diff artifact ↗</button>` : ""}</div>`;
}

function renderVerdictEvidence(data: WebMedicReportData, verdict: WebMedicVerdict): string {
  const evidence = data.chapters[3].evidence;
  if (evidence.type !== "verdict_stamp") return "";
  const checks = evidence.checks;
  const passed = checks.filter((check) => check.result === "pass").length;
  const failed = checks.filter((check) => check.result === "fail").length;
  const unknown = checks.filter((check) => check.result === "unknown").length;
  const tone = statusTone(verdict);
  const countText = checks.length ? `${passed} / ${checks.length} checks passed.` : "No post-repair checks were run.";
  const assertionRows = checks.map((check) => `<div class="assertion ${check.result === "fail" ? "fail" : check.result === "unknown" ? "unknown" : ""}"><span>${check.issueId ? `<small>${esc(check.issueId)} · </small>` : ""}${esc(check.name)}${check.critical ? " · CRITICAL" : ""}${check.detail ? `<small>${esc(check.detail)}</small>` : ""}</span><b>${esc(check.result.toUpperCase())}</b></div>`).join("");
  return `<div class="verdict-card is-${tone}"><div class="verdict-top"><strong>VERIFICATION RUN / ${esc(evidence.verificationRunId ?? data.runId)}</strong><span class="stamp">${esc(verdict)}</span></div>
    <p class="verdict-result">${esc(countText)}</p>
    <div class="verdict-meta"><span>Gate: <b>${esc((evidence.gate ?? "unknown").toUpperCase())}</b></span><span>${passed} passed · ${failed} failed · ${unknown} unknown</span></div>
    <div class="assertions">${assertionRows || `<p class="artifact-missing">No verification assertions were recorded.</p>`}</div>
    <div class="verdict-foot"><span>${checks.length} recorded check(s)</span><span>${esc(evidence.footnote ?? "Verdict computed from repair and verification evidence.")}</span></div>
    ${evidence.candidateSha ? `<p class="candidate-ref">Candidate: <code>${esc(evidence.candidateSha)}</code></p>` : ""}
  </div>`;
}

function renderTaskGroup(title: string, items: WebMedicTask[], marker: string, className: string): string {
  return `<section class="handover-group ${className}"><h4>${marker} ${esc(title)} <span>${items.length}</span></h4>${items.length ? `<ul>${items.map((item) => {
    const href = item.chapterId ? `#chapter-${Number(item.chapterId)}` : undefined;
    return `<li><div><strong>${esc(item.title)}</strong>${item.note ? `<small>${esc(item.note)}</small>` : ""}</div>${item.priority ? `<span class="task-priority">${esc(item.priority)}</span>` : ""}${href ? `<a href="${href}" data-jump="${Number(item.chapterId)}" aria-label="Inspect related evidence">↗</a>` : ""}</li>`;
  }).join("")}</ul>` : `<p class="artifact-missing">No items recorded.</p>`}</section>`;
}

function renderHandoverEvidence(chapter: WebMedicChapter): string {
  if (chapter.evidence.type !== "checklist") return "";
  const evidence = chapter.evidence;
  return `<div class="handover-box">
    ${renderTaskGroup("Completed", evidence.completed, "✓", "completed")}
    ${renderTaskGroup("Needs attention", evidence.needsAttention, "!", "needs-attention")}
    ${renderTaskGroup("Not established", evidence.notEstablished, "—", "not-established")}
    <div class="action-row"><button class="button" type="button" id="copyHandover">Copy handover summary ↗</button><button class="button secondary" type="button" id="copyCase">Copy case reference</button><span class="copy-status" id="copyStatus" role="status"></span></div>
  </div>`;
}

function renderEvidence(chapter: WebMedicChapter, data: WebMedicReportData): string {
  switch (chapter.evidence.type) {
    case "screenshot": return renderScreenshotEvidence(chapter);
    case "terminal_and_quote": return renderTerminalEvidence(chapter);
    case "code_diff": return renderRepairEvidence(chapter);
    case "verdict_stamp": return renderVerdictEvidence(data, currentVerdict(data));
    case "checklist": return renderHandoverEvidence(chapter);
  }
}

function renderChapter(chapter: WebMedicChapter, data: WebMedicReportData, verdict: WebMedicVerdict): string {
  const chapterNumber = Number(chapter.id);
  let status = chapter.statusPill;
  let headline = chapter.headline;
  let summary = chapter.plainSummary;

  if (chapter.id === "03" && chapter.evidence.type === "code_diff") {
    const repair = chapter.evidence;
    if (!repair.attempted) {
      status = "No repair completed";
      headline = "The investigation ended without a repair candidate.";
      summary = "No code was changed. The original issue remains unresolved.";
    } else if (!repair.diff?.trim()) {
      status = "Repair diff unavailable";
      headline = "A repair attempt was recorded, but its diff is missing.";
      summary = "The changed code cannot be inspected. The report cannot establish that the repair was applied.";
    } else if ((repair.attemptedIssueCount ?? repair.issueCount ?? 1) < (repair.issueCount ?? 1)) {
      status = "Partial repair coverage";
      headline = "Not every discovered issue received a repair attempt.";
      summary = `${repair.attemptedIssueCount ?? 0} of ${repair.issueCount ?? "unknown"} issues have a recorded repair attempt. Review the remaining issues before treating the run as complete.`;
    } else if ((repair.appliedIssueCount ?? (repair.applied ? 1 : 0)) < (repair.attemptedIssueCount ?? 1)) {
      status = "Candidate not applied";
      summary = "A candidate diff was supplied, but at least one recorded candidate is not marked as applied to the verification workspace.";
    } else {
      status = "Candidate applied";
    }
  }

  if (chapter.id === "04" && chapter.evidence.type === "verdict_stamp") {
    status = verdict;
    const checks = chapter.evidence.checks;
    const passed = checks.filter((check) => check.result === "pass").length;
    const total = checks.length;
    if (verdict === "VERIFIED") {
      headline = "The applied candidate passed every required check.";
      summary = `${passed} / ${total} recorded checks passed. The exact applied candidate SHA matches the verification result and the gate passed.`;
    } else if (verdict === "FAILED") {
      headline = "A critical verification check or final quality gate failed.";
      summary = `${passed} / ${total} recorded checks passed. The candidate cannot be accepted; inspect the failed evidence before another attempt.`;
    } else if (verdict === "NEEDS HUMAN REVIEW") {
      headline = "The evidence is incomplete or a check remains unresolved.";
      summary = `${passed} / ${total} recorded checks passed. This candidate is not fully verified and needs human review.`;
    } else {
      headline = "No repair can be reported as verified.";
      summary = total ? `${passed} / ${total} checks passed, but no matching applied candidate is established.` : "Verification was skipped or no post-repair checks were recorded.";
    }
  }

  return `<article class="chapter reveal" id="chapter-${chapterNumber}" data-chapter="${chapterNumber}">
    <div class="chapter-meta"><div class="chapter-number"><b>${esc(chapter.id)}</b> ${esc(chapter.badgeLabel)}</div><span class="chapter-tag">${esc(status)}</span></div>
    <h3>${esc(headline)}</h3><p class="chapter-lede">${esc(summary)}</p>
    ${renderEvidenceDisclosure(chapter, data, verdict)}
  </article>`;
}

function updateSceneVerdict(verdict: WebMedicVerdict, data: WebMedicReportData): void {
  const evidence = data.chapters[3].evidence;
  const checks = evidence.type === "verdict_stamp" ? evidence.checks : [];
  const passed = checks.filter((check) => check.result === "pass").length;
  const verdictText = verdict === "NEEDS HUMAN REVIEW" ? "REVIEW" : verdict;
  const color = verdict === "VERIFIED" ? "#1E7E52" : verdict === "FAILED" ? "#C83E2B" : "#9A7620";
  const stamp = byId<HTMLElement>("stageStamp");
  stamp.textContent = verdict;
  stamp.style.color = color;
  byId<HTMLElement>("stageFrame").dataset.verdict = statusTone(verdict);
  const sceneText = optionalById<SVGTextElement>("sceneVerdictText");
  if (sceneText) {
    sceneText.textContent = verdictText;
    sceneText.setAttribute("fill", color);
  }
  const countText = optionalById<SVGTextElement>("sceneVerdictCountText");
  if (countText) countText.textContent = checks.length ? `${passed} / ${checks.length}` : "0 / 0";
  const marks = optionalById<SVGGElement>("sceneVerdictMarks");
  marks?.setAttribute("stroke", color);
  marks?.setAttribute("fill", "none");
}

function renderReport(dataInput: unknown): WebMedicReportData {
  const data = WebMedicReportSchema.parse(dataInput);
  currentReport = data;
  currentRunId = data.runId;
  const verdict = currentVerdict(data);
  const meta = data.meta;

  byId<HTMLElement>("mastCase").textContent = `Overnight incident report · ${meta.caseId}`;
  byId<HTMLElement>("sourceFlag").textContent = data.source === "sample" ? "SAMPLE DATA / NOT A LIVE RUN" : "PERSISTED RUN DATA";
  byId<HTMLElement>("heroKicker").textContent = `The morning edition / Case file ${meta.caseId} · ${meta.timestamp}`;
  const headline = `${esc(meta.headline)}${meta.headlineAccent ? `<br><em>${esc(meta.headlineAccent)}</em>` : ""}${meta.headlineTail ? esc(meta.headlineTail) : ""}`;
  byId<HTMLElement>("hero-title").innerHTML = headline;
  byId<HTMLElement>("heroDeck").textContent = meta.subheadline;
  byId<HTMLElement>("metrics").innerHTML = meta.metrics.map((metric, index) => renderMetric(metric.value, metric.label, metric.detail, index)).join("");
  byId<HTMLElement>("casebook").innerHTML = data.chapters.map((chapter) => renderChapter(chapter, data, verdict)).join("");
  byId<HTMLElement>("closingKicker").textContent = data.closing?.kicker ?? `End of report / ${meta.caseId}`;
  byId<HTMLElement>("closingTitle").textContent = data.closing?.headline ?? "Good work is proven. Not declared.";
  byId<HTMLElement>("closingNote").textContent = data.closing?.note ?? "This report reflects supplied persisted records only.";
  byId<HTMLElement>("footerNote").textContent = `Evidence over assumptions · ${meta.caseId}`;
  updateSceneVerdict(verdict, data);
  byId<HTMLTextAreaElement>("jsonEditor").value = JSON.stringify(data, null, 2);
  bindInteractions();
  setScene(1);
  observeChapters();
  return data;
}

function setScene(chapterNumber: number): void {
  if (!currentReport) return;
  const chapter = currentReport.chapters[chapterNumber - 1];
  if (!chapter) return;
  const sceneNumber = sceneNumbers[chapter.sceneKey] ?? chapterNumber;
  byId<HTMLElement>("stageFrame").dataset.state = String(sceneNumber);
  document.querySelectorAll<SVGGElement>("[data-scene]").forEach((element) => {
    element.classList.toggle("active", Number(element.dataset.scene) === sceneNumber);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-jump]").forEach((button) => {
    if (Number(button.dataset.jump) === chapterNumber) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
  const labels = sceneLabels[chapter.sceneKey] ?? ["Case scene", "Evidence from this chapter.", "Case"];
  byId<HTMLElement>("sceneTitleText").textContent = labels[0];
  byId<HTMLElement>("sceneSubtext").textContent = labels[1];
  byId<HTMLElement>("progressLabel").textContent = labels[2];
  byId<HTMLElement>("stageSerial").textContent = `SCENE 0${chapterNumber} OF 05`;
}

function observeChapters(): void {
  chapterObserver?.disconnect();
  revealObserver?.disconnect();
  const chapters = [...document.querySelectorAll<HTMLElement>("[data-chapter]")];
  if ("IntersectionObserver" in window) {
    chapterObserver = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
      if (visible[0]) setScene(Number((visible[0].target as HTMLElement).dataset.chapter));
    }, { rootMargin: "-22% 0px -42% 0px", threshold: [0, .12, .25, .4, .6] });
    chapters.forEach((chapter) => chapterObserver?.observe(chapter));
    revealObserver = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add("in-view");
        revealObserver?.unobserve(entry.target);
      }
    }), { threshold: .08 });
    chapters.forEach((chapter) => revealObserver?.observe(chapter));
  } else {
    chapters.forEach((chapter) => chapter.classList.add("in-view"));
  }
}

function bindInteractions(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-jump]").forEach((button) => {
    button.onclick = () => {
      const chapter = Number(button.dataset.jump);
      document.getElementById(`chapter-${chapter}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      setScene(chapter);
    };
  });
  optionalById<HTMLButtonElement>("toggleFullLog")?.addEventListener("click", () => {
    const full = byId<HTMLElement>("fullTrace");
    const button = byId<HTMLButtonElement>("toggleFullLog");
    const expanded = full.hidden;
    full.hidden = !expanded;
    const trace = currentReport?.chapters[1].evidence;
    const totalLines = trace?.type === "terminal_and_quote" ? (trace.fullLogLines ?? trace.logLines).length : 0;
    button.textContent = expanded ? "Show fewer log lines" : `Show full log (${totalLines} lines)`;
  });
  optionalById<HTMLButtonElement>("copyHandover")?.addEventListener("click", () => void copyText(makeHandover(), "Handover copied."));
  optionalById<HTMLButtonElement>("copyCase")?.addEventListener("click", () => void copyText(`WebMedic / ${currentReport?.meta.caseId ?? "case"} / ${currentReport?.meta.headline ?? "Morning report"}`, "Case reference copied."));
  document.querySelectorAll<HTMLButtonElement>("[data-inspect-artifact]").forEach((button) => {
    button.addEventListener("click", () => void inspectArtifact(button.dataset.inspectArtifact ?? "", button.dataset.artifactKind ?? "text"));
  });
}

function makeHandover(): string {
  if (!currentReport) return "No report loaded.";
  const handover = currentReport.chapters[4].evidence;
  if (handover.type !== "checklist") return "No structured handover was supplied.";
  const lines = [
    `WEBMEDIC — MORNING HANDOVER / ${currentReport.meta.caseId}`,
    `Report timestamp: ${currentReport.meta.timestamp}`,
    `Verdict: ${currentVerdict(currentReport)}`,
    "",
    "COMPLETED",
    ...handover.completed.map((item) => `✓ ${item.title}`),
    "",
    "NEEDS ATTENTION",
    ...handover.needsAttention.map((item) => `! ${item.title}${item.note ? ` — ${item.note}` : ""}`),
    "",
    "NOT ESTABLISHED",
    ...handover.notEstablished.map((item) => `- ${item.title}${item.note ? ` — ${item.note}` : ""}`),
  ];
  return lines.join("\n");
}

async function copyText(value: string, successMessage: string): Promise<void> {
  const status = optionalById<HTMLElement>("copyStatus") ?? optionalById<HTMLElement>("drawerStatus");
  try {
    await navigator.clipboard.writeText(value);
    if (status) status.textContent = successMessage;
  } catch {
    if (status) status.textContent = "Copy unavailable — select and copy manually.";
  }
}

async function inspectArtifact(path: string, kind: string): Promise<void> {
  const normalized = path.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").includes("..")) return;
  const dialog = optionalById<HTMLDialogElement>("artifactDialog");
  const image = optionalById<HTMLImageElement>("artifactImage");
  const pre = optionalById<HTMLPreElement>("artifactText");
  const title = optionalById<HTMLElement>("artifactTitle");
  if (!dialog || !image || !pre || !title) return;
  title.textContent = path;
  image.hidden = true;
  pre.hidden = true;
  const isImage = kind === "image" || /\.(png|jpe?g|gif|webp|svg)$/i.test(path);
  if (currentReport?.source === "sample") {
    pre.textContent = `Sample fixture reference: ${normalized}\n\nThis preview uses illustrative records. The referenced binary artifact is not included, so no live evidence endpoint is requested.`;
    pre.hidden = false;
  } else if (isImage) {
    image.src = artifactUrl(normalized);
    image.alt = path;
    image.hidden = false;
  } else {
    pre.textContent = "Loading artifact…";
    pre.hidden = false;
    try {
      const response = await fetch(artifactUrl(normalized), { headers: { Accept: "text/plain,application/json,*/*" } });
      if (!response.ok) throw new Error(`Artifact endpoint returned ${response.status}.`);
      pre.textContent = await response.text();
    } catch (error) {
      pre.textContent = error instanceof Error ? error.message : "Unable to load artifact.";
    }
  }
  if (!dialog.open) dialog.showModal();
}

function openDrawer(): void {
  byId<HTMLElement>("reportDrawer").classList.add("open");
  byId<HTMLElement>("drawerBackdrop").classList.add("open");
  byId<HTMLElement>("reportDrawer").setAttribute("aria-hidden", "false");
}
function closeDrawer(): void {
  byId<HTMLElement>("reportDrawer").classList.remove("open");
  byId<HTMLElement>("drawerBackdrop").classList.remove("open");
  byId<HTMLElement>("reportDrawer").setAttribute("aria-hidden", "true");
}

function parseNotesDraft(raw: string): WebMedicReportData {
  const draft = structuredClone(sampleReport002);
  draft.runId = `draft-${Date.now()}`;
  draft.meta.caseId = `DRAFT-${new Date().toISOString().slice(0, 10)}`;
  draft.meta.timestamp = "Draft parsed from pasted notes · not a live run";
  draft.meta.subheadline = "Raw notes were placed into a draft case file. The parser does not infer a repair, test result or verification pass.";
  draft.source = "sample";
  const evidence = draft.chapters[1].evidence;
  if (evidence.type === "terminal_and_quote") {
    const lines = raw.split(/\r?\n/).filter(Boolean);
    evidence.logLines = lines.slice(0, 8);
    evidence.fullLogLines = lines;
    evidence.diagnosis.finding = "Raw pasted notes received; interpretation requires review.";
    evidence.diagnosis.confidence = "Not assessed";
    evidence.diagnosis.confidenceBasis = "The paste parser stores text only and does not independently verify it.";
    delete evidence.quote;
    delete evidence.speaker;
  }
  draft.closing = {
    kicker: `Draft report / ${draft.meta.caseId}`,
    headline: "Notes are not proof. Evidence still needs to be attached.",
    note: "Draft generated from pasted text. No patch or verification outcome was inferred.",
  };
  return WebMedicReportSchema.parse(draft);
}

function setDrawerStatus(message: string): void {
  byId<HTMLElement>("drawerStatus").textContent = message;
}

function installDrawer(): void {
  byId<HTMLButtonElement>("openDrawer").addEventListener("click", openDrawer);
  byId<HTMLButtonElement>("closeDrawer").addEventListener("click", closeDrawer);
  byId<HTMLElement>("drawerBackdrop").addEventListener("click", closeDrawer);
  byId<HTMLButtonElement>("renderJson").addEventListener("click", () => {
    try {
      const parsed = JSON.parse(byId<HTMLTextAreaElement>("jsonEditor").value) as unknown;
      window.renderWebMedicReport(parsed);
      setDrawerStatus("Case file validated and rendered.");
      closeDrawer();
    } catch (error) {
      setDrawerStatus(`Could not render: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  byId<HTMLButtonElement>("copyJson").addEventListener("click", () => {
    if (currentReport) void copyText(JSON.stringify(currentReport, null, 2), "JSON copied.");
  });
  byId<HTMLButtonElement>("loadFailed").addEventListener("click", () => {
    window.renderWebMedicReport(sampleReport002);
    setDrawerStatus("Sample Case #002 loaded · no repair completed · not verified.");
  });
  byId<HTMLButtonElement>("loadPartial").addEventListener("click", () => {
    window.renderWebMedicReport(sampleReport001);
    setDrawerStatus("Sample Case #001 loaded · 5/6 checks passed · needs human review.");
  });
  byId<HTMLButtonElement>("parseNotes").addEventListener("click", () => {
    const raw = byId<HTMLTextAreaElement>("rawNotes").value.trim();
    if (!raw) { setDrawerStatus("Paste notes first."); return; }
    window.renderWebMedicReport(parseNotesDraft(raw));
    setDrawerStatus("Draft created. Pasted notes are not treated as verified run evidence.");
  });
  optionalById<HTMLButtonElement>("closeArtifact")?.addEventListener("click", () => optionalById<HTMLDialogElement>("artifactDialog")?.close());
  optionalById<HTMLDialogElement>("artifactDialog")?.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) (event.currentTarget as HTMLDialogElement).close();
  });
}

async function loadRunReport(runId: string): Promise<void> {
  const status = byId<HTMLElement>("reportState");
  status.textContent = `Loading persisted report for ${runId}…`;
  try {
    const response = await fetch(`/api/runs/${await persistedRunId(runId)}/report-data`, { headers: { Accept: "application/json" } });
    if (response.status === 404 || response.status === 409) {
      throw new Error("The report data has not been generated for this run yet. The backend must persist the /report-data payload first.");
    }
    if (!response.ok) throw new Error(`Report data endpoint returned ${response.status}.`);
    const payload = await response.json() as unknown;
    const maybeWrapped = payload && typeof payload === "object" && "reportData" in payload
      ? (payload as { reportData: unknown }).reportData
      : payload;
    window.renderWebMedicReport(maybeWrapped);
    status.textContent = "Persisted run report loaded.";
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Unable to load report data.";
    status.classList.add("report-load-error");
  }
}

window.renderWebMedicReport = (payload: unknown): WebMedicReportData => renderReport(payload);

installDrawer();
const query = new URLSearchParams(window.location.search);
const requestedRunId = query.get("runId");
const requestedFixture = query.get("fixture");
if (requestedFixture === "dashboard") {
  const fixture = createDashboardFixture();
  const reportData = buildWebMedicReportData({
    run: { ...fixture.detail.run, finishedAt: fixture.detail.run.endsAt, mode: "sample" },
    issues: fixture.detail.issues,
    attempts: fixture.detail.attempts,
    results: fixture.detail.results,
    events: fixture.events,
    mode: "sample",
  });
  window.renderWebMedicReport(reportData);
  byId<HTMLElement>("reportState").textContent = `Fixture mode · shared dashboard run ${fixture.run.id}. This is illustrative data, not a live run.`;
} else if (requestedRunId) {
  void loadRunReport(requestedRunId);
} else {
  const requestedSample = query.get("sample");
  window.renderWebMedicReport(requestedSample === "002" ? sampleReport002 : sampleReport001);
  byId<HTMLElement>("reportState").textContent = "Preview mode · sample data only. Select a run from the Main Dashboard to load persisted evidence.";
}
