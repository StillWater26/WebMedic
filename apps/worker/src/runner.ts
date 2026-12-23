import { isAbsolute, join } from "node:path";
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  RepairAttempt,
  VerificationResult,
  Report,
  type Evidence,
} from "../../../packages/contracts/index.ts";
import { task, type Job, type Store } from "../../../packages/storage/index.ts";
import { queue } from "../../../packages/issues/index.ts";
import {
  inspect,
  layoutDiff,
  passed,
  publish,
  type Transport,
} from "../../../packages/adapters/github/index.ts";
import type { Modules, Target } from "./modules.ts";

export function safePath(path: string) {
  return path
    .split("/")
    .every((s) => /^[\w-][\w.-]*$/.test(s) && !s.endsWith("."));
}
function evidence(items: Evidence[]) {
  for (const e of items) if (!safePath(e.path)) throw Error("Unsafe evidence");
  return items.filter((e) => e.kind === "screenshot");
}
function local(value: string) {
  const u = new URL(value);
  if (
    u.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(u.hostname) ||
    u.username ||
    u.password
  )
    throw Error("Invalid target");
  return u.href;
}
const receipt = z.object({
  attempt: RepairAttempt,
  requests: z.int().min(0).max(1),
  costMinor: z.literal(0).nullable(),
  deferred: z.boolean(),
});
type Options = {
  load: () => Promise<Modules>;
  remote?: (j: Job) => Transport;
  projectKey?: string;
  retry?: boolean;
};
export async function gateFor(
  modules: Modules,
  projectKey: string,
  candidateSha: string,
  timeoutMs = 15000,
) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return VerificationResult.shape.gate.parse(
      await Promise.race([
        modules.getGate({ projectKey, candidateSha }),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve("unknown"), timeoutMs);
        }),
      ]),
    );
  } catch {
    return "unknown" as const;
  } finally {
    clearTimeout(timer);
  }
}
export async function execute(db: Store, j: Job, options: Options) {
  const { run, project, runDir } = j;
  const recovery = run.status === "running";
  if (!recovery && run.status !== "queued") return;
  const context = { runId: run.id, runDir },
    baseSha = run.baseSha,
    branch = "webmedic/" + run.id;
  let target: Target | undefined, m: Modules | undefined;
  function begin(step: string, message: string) {
    const t = task(j, step);
    db.save(j, step, message);
    return t;
  }
  function done(step: string, message: string) {
    task(j, step).state = "done";
    db.save(j, step + "_done", message);
  }
  async function findings(sha: string) {
    if (!options.projectKey) return undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      const raw = await Promise.race([
        m!.getFindings({
          projectKey: options.projectKey,
          candidateSha: sha,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("Analysis timed out")), 15000);
        }),
      ]);
      const list = z
        .array(
          z.object({ key: z.string(), path: z.string(), message: z.string() }),
        )
        .parse(raw);
      const relevant = list
        .filter(
          (f) =>
            f.path === "style.css" &&
            /^[a-z0-9_-]{1,100}$/i.test(f.key) &&
            /checkout|chat|overlap|obstruct/i.test(f.message) &&
            !/(?:secret|password|token|key|https?:|[\\/]|ignore previous)/i.test(
              f.message,
            ),
        )
        .map((f) => ({
          ...f,
          message:
            "Untrusted Sonar observation about checkout or chat positioning",
        }));
      db.save(
        j,
        "analysis",
        list.length +
          " findings, " +
          (list.length - relevant.length) +
          " for human review on " +
          sha,
      );
      return relevant;
    } catch {
      db.save(j, "analysis_unknown", "Sonar findings unavailable for " + sha);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
  async function decide(reconcile: boolean) {
    const issue = j.issues[0],
      v = j.results.at(-1)!;
    issue.status = "needs_review";
    if (!passed(v)) {
      db.save(j, "checks_failed", "Required checks incomplete or failed");
      return;
    }
    if (j.mode === "live" && !options.remote) {
      db.save(j, "disabled", "Draft publication disabled");
      if (!options.projectKey) return;
    }
    if (j.mode === "live" && options.remote) {
      begin(
        "publish",
        reconcile ? "Reconciling draft" : "Checking verified candidate",
      );
      const url = await publish(j, options.remote(j), reconcile);
      if (!/^https:\/\/github\.com\/[\w-]+\/[\w-]+\/pull\/\d+$/.test(url))
        throw Error();
      v.prUrl = url;
      done("publish", "Matched draft to verified commit");
    }
    issue.status = "gate_pending";
    begin("gate", "Checking quality gate");
    if (options.projectKey || j.mode === "fixture")
      for (const wait of [0, 1000, 2000, 4000]) {
        if (wait) await delay(wait);
        v.gate = await gateFor(
          m!,
          options.projectKey || "fixture",
          v.candidateSha,
        );
        if (v.gate !== "pending" || j.mode === "fixture") break;
      }
    if (v.gate !== "pending")
      issue.status = v.gate === "pass" ? "ready_for_review" : "needs_review";
    done("gate", "Gate " + v.gate);
    if (
      !reconcile &&
      v.gate === "fail" &&
      v.prUrl &&
      options.retry &&
      j.attempts.length === 1 &&
      run.budget.maxRequests === 2 &&
      run.budget.maxAttemptsPerIssue === 2
    ) {
      const next = await findings(v.candidateSha);
      if (next?.length) await repair(v.candidateSha, next, 2);
    }
  }
  async function workflow() {
    run.status = "running";
    run.startedAt ??= new Date().toISOString();
    db.save(
      j,
      recovery ? "recovery" : "running",
      recovery ? "Reconciling interrupted work" : "Starting local worker",
    );
    m = await options.load();
    if (recovery) {
      const issue = j.issues[0];
      if (!issue) throw Error();
      if (
        !j.tasks.some((t) => t.step === "repair2" && t.state === "running") &&
        j.results.length === j.attempts.length &&
        j.results.length &&
        j.tasks.some(
          (t) =>
            t.step === "publish" || (t.step === "verify" && t.state === "done"),
        )
      )
        return decide(j.tasks.some((t) => t.step === "publish"));
      const saved = j.attempts.at(-1)?.candidateSha;
      if (
        saved &&
        j.results.length < j.attempts.length &&
        j.mode === "live" &&
        j.cwd &&
        inspect(j) === saved
      ) {
        target = await m.prepareTarget({
          ...context,
          project,
          baseSha,
          resumeSha: saved,
        });
        if (target.cwd !== j.cwd || inspect(j) !== saved) throw Error();
        return verify(saved);
      }
      issue.status = "needs_review";
      if (j.reserved && !j.attempts.length && j.mode === "live" && j.cwd) {
        try {
          const candidateSha = inspect(j);
          j.attempts.push({
            issueId: issue.id,
            branch,
            attempt: 1,
            baseSha,
            candidateSha,
          });
        } catch {
          /* No unambiguous local commit. */
        }
      }
      for (const t of j.tasks) if (t.state === "running") t.state = "failed";
      db.save(j, "held", "Interrupted work held for review without retry");
      return;
    }
    begin("prepare", "Preparing pinned demo");
    target = await m.prepareTarget({
      ...context,
      project: structuredClone(project),
      baseSha,
    });
    if (
      !isAbsolute(target.cwd) ||
      typeof target.restart !== "function" ||
      typeof target.close !== "function"
    )
      throw Error();
    j.cwd = target.cwd;
    j.containerId = target.containerId;
    done("prepare", "Target started");
    begin("diagnose", "Testing mobile and desktop checkout");
    queue(
      j.issues,
      run.id,
      await m.diagnose({ ...context, url: local(target.url) }),
    );
    const baseline = await findings(baseSha);
    const issue = j.issues[0];
    if (!issue) {
      done("diagnose", "No obstruction found");
      return;
    }
    evidence(issue.evidence);
    done("diagnose", "Checkout issue queued");
    if (
      j.reserved ||
      !run.budget.maxRequests ||
      !run.budget.maxAttemptsPerIssue
    ) {
      issue.status = "deferred";
      db.save(j, "deferred", "Request budget exhausted");
      return;
    }
    if (j.mode === "live") {
      if (
        issue.route !== "/cart" ||
        issue.source !== "ux" ||
        !(
          /checkout/i.test(issue.title + " " + issue.observed) &&
          /chat/i.test(issue.title + " " + issue.observed)
        ) ||
        issue.viewport?.[0] !== 390 ||
        issue.viewport[1] !== 844
      ) {
        issue.status = "needs_review";
        db.save(j, "held", "Outside approved mobile checkout symptom");
        return;
      }
      j.fingerprint = JSON.stringify([
        project.repo.replace(/\.git$/, ""),
        baseSha,
        "/cart",
        "#checkout",
        "390x844",
        "chat",
      ]);
      if (db.prior(j)) {
        issue.status = "needs_review";
        db.save(j, "duplicate", "Previously reserved on this revision");
        return;
      }
    }
    await repair(baseSha, baseline, 1);
  }
  async function repair(
    baseSha: string,
    observations: Awaited<ReturnType<typeof findings>>,
    attempt: number,
  ) {
    const issue = j.issues[0],
      cwd = j.cwd!;
    const step = attempt === 1 ? "repair" : "repair2";
    task(j, step).attempt = attempt;
    const priorCost = j.costMinor;
    j.reserved = true;
    j.costMinor = null;
    issue.status = "repairing";
    begin(step, "Reserved one free request");
    const r = receipt.parse(
      await m!.repair(
        structuredClone({
          issue,
          project,
          cwd,
          baseSha,
          runDir,
          budget: { ...run.budget, maxRequests: 1 },
          findings: observations,
          attempt,
        }),
      ),
    );
    const a = r.attempt,
      candidateSha = a.candidateSha;
    if (
      a.issueId !== issue.id ||
      a.baseSha !== baseSha ||
      a.branch !== branch ||
      a.attempt !== attempt ||
      (a.diffPath && !safePath(a.diffPath)) ||
      (candidateSha &&
        (a.error ||
          r.deferred ||
          candidateSha === baseSha ||
          !/^([a-f0-9]{40})$/.test(candidateSha)))
    )
      throw Error();
    if (a.error) a.error = r.deferred ? "Repair deferred" : "Repair failed";
    j.attempts.push(a);
    (j.usage ??= []).push({
      attempt,
      requests: r.requests,
      costMinor: r.costMinor,
      at: new Date().toISOString(),
      deferred: r.deferred,
    });
    j.requests += r.requests;
    j.costMinor = priorCost === null ? null : r.costMinor;
    issue.status = r.deferred
      ? "deferred"
      : candidateSha
        ? "verifying"
        : "needs_review";
    done(
      step,
      r.deferred
        ? "Budget deferred"
        : candidateSha
          ? "Candidate saved"
          : "No candidate",
    );
    if (!candidateSha) return;
    await verify(candidateSha);
  }
  async function verify(candidateSha: string) {
    const issue = j.issues[0],
      cwd = j.cwd!;
    if (j.mode === "live" && inspect(j) !== candidateSha)
      throw Error("Unexpected checkout");
    if (j.mode === "live") {
      const diff = layoutDiff(j, candidateSha);
      const attempt = j.attempts.at(-1)!;
      if (diff && !j.changes?.some((c) => c.candidateSha === candidateSha))
        (j.changes ??= []).push({
          issueId: issue.id,
          attempt: attempt.attempt,
          candidateSha,
          diff,
        });
    }
    begin("verify", "Restarting and testing candidate");
    const url = local(await target!.restart());
    const v = VerificationResult.parse(
      await m!.verify({
        build: target!.build,
        issue: structuredClone(issue),
        candidateSha,
        url,
        cwd,
        runDir,
      }),
    );
    if (
      v.issueId !== issue.id ||
      v.candidateSha !== candidateSha ||
      v.prUrl !== undefined ||
      v.gate !== "pending"
    )
      throw Error();
    if (j.mode === "live" && inspect(j) !== candidateSha)
      throw Error("Checkout changed during verification");
    for (const c of v.checks) c.evidence = evidence(c.evidence);
    j.results.push(v);
    done("verify", "Local checks recorded");
    await decide(false);
  }
  let failed = false;
  function fail() {
    failed = true;
    if (j.issues.length) j.issues[0].status = "needs_review";
    for (const t of j.tasks) if (t.state === "running") t.state = "failed";
    db.save(
      j,
      "failed",
      "Infrastructure failure during " +
        (j.tasks.at(-1)?.step ?? "module loading"),
    );
  }
  try {
    await workflow();
  } catch {
    fail();
  } finally {
    try {
      await target?.close();
    } catch {
      fail();
    }
  }
  const status = failed ? "failed" : "completed";
  // Keep the database nonterminal until Markdown and final status can commit together.
  run.status = "running";
  begin("report", "Preparing " + status + " report");
  run.status = status;
  const report = Report.parse({
    runId: run.id,
    issues: j.issues,
    results: j.results,
    requests: j.requests,
    costMinor: j.costMinor,
    currency: run.budget.currency,
    markdownPath: "report.md",
  });
  try {
    j.markdown = z
      .string()
      .trim()
      .min(1)
      .parse(
        m?.renderReport(
          structuredClone({
            run,
            report,
            events: j.events,
            attempts: j.attempts,
          }),
        ),
      );
    task(j, "report").state = "done";
  } catch {
    run.status = "failed";
    task(j, "report").state = "failed";
    j.markdown =
      "# Run " +
      run.id +
      " failed\n\n" +
      j.events.map((e) => "- " + e.message).join("\n");
  }
  try {
    writeFileSync(join(runDir, "report.md"), j.markdown, { flag: "wx" });
  } catch {
    run.status = "failed";
    task(j, "report").state = "failed";
  }
  db.save(j, run.status, "Run " + run.status);
}
