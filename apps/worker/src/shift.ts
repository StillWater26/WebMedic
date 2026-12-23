import { gitExecutable } from "../../../packages/workspace/tools.ts";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  mkdirSync,
  writeFileSync,
  renameSync,
  readFileSync,
  lstatSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { safePath, gateFor } from "./runner.ts";
import { fixture, openStore, pin, root } from "./config.ts";
import { loadModules } from "./modules.ts";
import { execute } from "./runner.ts";
import { github } from "../../../packages/adapters/github/index.ts";
import type { Job, Store } from "../../../packages/storage/index.ts";
import { exportReviewed, validate } from "./submission.ts";

const intervalMs = 300000;
export function shiftId(id: string) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || id === "submission")
    throw Error("Invalid shift ID");
  return id;
}
export async function dispatch(
  id: string,
  lastRunAt: string | undefined,
  work: (key: string) => Promise<boolean>,
  cadenceMs = intervalMs,
) {
  const url = pathToFileURL(
    join(homedir(), "webmedic-tools/omega/packages/core/dist/index.js"),
  );
  const omega = await import(url.href);
  return omega.runDueOmegaDurableTaskSchedules({
    schedules: [
      {
        scheduleId: id,
        taskId: "checkout",
        cadence: "interval",
        intervalMs: cadenceMs,
        lastRunAt,
      },
    ],
    queue: {
      queueDueTask: (
        _: unknown,
        { scheduleRunKey }: { scheduleRunKey: string },
      ) => work(scheduleRunKey),
    },
  });
}
export type Shift = {
  id: string;
  build: string;
  startUtc: string;
  endUtc?: string;
  last?: string;
  heartbeat: string;
  pulses?: string[];
  interrupted: boolean;
  stop: boolean;
  active?: string;
  runIds: string[];
  epochs: string[];
  repo: string;
  projectKey: string;
};
function atomic(dir: string, name: string, body: string | Buffer) {
  const file = join(dir, name),
    tmp = file + "." + randomUUID();
  writeFileSync(tmp, body, { flag: "wx", mode: 0o600 });
  renameSync(tmp, file);
}
const now = () => new Date().toISOString();
function save(db: Store, s: Shift) {
  db.db
    .prepare(
      "INSERT INTO shifts VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
    )
    .run(s.id, JSON.stringify(s));
}
export function evidence(db: Store, s: Shift, dir: string) {
  const jobs = s.runIds.map((id) => db.get(id)!);
  const rows = jobs.flatMap((j) =>
    j.events.map((e) => ({
      ...e,
      mode: j.mode,
      baseSha: j.run.baseSha,
      shift: s.id,
    })),
  );
  const images: string[] = [];
  for (const j of jobs) {
    const items = [
      ...j.issues.flatMap((i) => i.evidence),
      ...j.results.flatMap((v) => v.checks.flatMap((c) => c.evidence)),
    ];
    for (const [index, item] of items.entries()) {
      if (item.kind !== "screenshot") continue;
      if (!safePath(item.path) || !item.path.endsWith(".png"))
        throw Error("Unsafe screenshot");
      let file = j.runDir;
      for (const part of ["", ...item.path.split("/")]) {
        file = join(file, part);
        if (lstatSync(file).isSymbolicLink()) throw Error("Linked screenshot");
      }
      if (
        !lstatSync(file).isFile() ||
        lstatSync(file).nlink !== 1 ||
        lstatSync(file).size > 16000000
      )
        throw Error("Invalid image");
      const name = "screenshots/" + j.run.id + "-" + index + ".png";
      if (lstatSync(join(dir, "screenshots")).isSymbolicLink()) throw Error();
      atomic(dir, name, readFileSync(file));
      images.push(name);
    }
  }
  const lines = (items: unknown[]) =>
    items.map((x) => JSON.stringify(x)).join("\n") + "\n";
  const timeline = [
    ...rows,
    ...(s.pulses ?? []).map((at) => ({
      type: "heartbeat",
      at,
      mode: "live",
      shift: s.id,
    })),
    ...(s.endUtc
      ? [{ type: "termination", at: s.endUtc, mode: "live", shift: s.id }]
      : []),
  ];
  timeline.sort((a, b) => a.at.localeCompare(b.at));
  atomic(
    dir,
    "execution.jsonl",
    lines(timeline.map((e, i) => ({ ...e, shiftSeq: i + 1 }))),
  );
  atomic(
    dir,
    "checkpoints.json",
    JSON.stringify({
      ...s,
      images,
      runs: jobs.map((j) => ({
        id: j.run.id,
        tasks: j.tasks,
        budget: j.run.budget,
        requests: j.requests,
        costMinor: j.costMinor,
        status: j.run.status,
      })),
    }),
  );
  atomic(
    dir,
    "tirion-actions.jsonl",
    lines(
      jobs.flatMap((j) =>
        j.attempts.map((a) => ({
          runId: j.run.id,
          issueId: a.issueId,
          attempt: a.attempt,
          baseSha: a.baseSha,
          candidateSha: a.candidateSha,
          ...j.usage?.find((receipt) => receipt.attempt === a.attempt),
        })),
      ),
    ),
  );
  atomic(
    dir,
    "sonar-results.json",
    JSON.stringify(
      jobs.flatMap((j) =>
        j.results.map((v) => ({
          runId: j.run.id,
          sha: v.candidateSha,
          gate: v.gate,
          prUrl: v.prUrl,
        })),
      ),
    ),
  );
  return { jobs, images };
}
async function main() {
  const [, , command, raw] = process.argv,
    id = shiftId(raw || ""),
    dir = join(root, id);
  const token = process.env.WEBMEDIC_PUBLISH_TOKEN;
  delete process.env.WEBMEDIC_PUBLISH_TOKEN;
  const db = openStore();
  db.db.exec(
    "CREATE TABLE IF NOT EXISTS shifts(id TEXT PRIMARY KEY,body TEXT NOT NULL)",
  );
  const row = db.db.prepare("SELECT body FROM shifts WHERE id=?").get(id);
  let s: Shift = row && JSON.parse(String(row.body));
  if (command === "status") {
    console.log(s ?? "No shift");
    return;
  }
  if (command === "stop") {
    if (!s || s.endUtc) throw Error("No active shift");
    db.db
      .prepare(
        "UPDATE shifts SET body=json_set(body,'$.stop',json('true')) WHERE id=?",
      )
      .run(id);
    return;
  }
  if (command === "validate" || command === "export") {
    if (!s) throw Error("Unknown shift");
    const jobs = s.runIds.map((k) => db.get(k)!);
    validate(s, jobs);
    if (command === "export") {
      if (shiftId(s.id) !== id) throw Error("Mismatched stored shift");
      const review = join(homedir(), "review.json");
      if (process.argv[4] && process.argv[4] !== review) throw Error("Use $HOME/review.json");
      const stat = lstatSync(review);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4000000) throw Error("Unsafe review file");
      exportReviewed(join(root, s.id), s, jobs, review);
    }
    console.log("Validated uninterrupted interval and child runs");
    return;
  }
  if (
    fixture ||
    process.platform !== "linux" ||
    !["start", "resume"].includes(command) ||
    !!s !== (command === "resume") ||
    s?.endUtc
  )
    throw Error(
      "Expected Linux live start with new ID or resume with interrupted ID",
    );
  const owner = db.lock();
  try {
    const projectKey = process.env.SONAR_PROJECT_KEY;
    if (!projectKey) throw Error("Missing target project key");
    const git = (...args: string[]) =>
      execFileSync(gitExecutable, args, { encoding: "utf8" }).trim();
    if (git("status", "--porcelain"))
      throw Error("Pin a clean reviewed build first");
    const build = git("rev-parse", "HEAD");
    const modules = await loadModules(db, true);
    const initial = await pin();
    if (!s) {
      mkdirSync(root, { recursive: true });
      mkdirSync(dir);
      mkdirSync(join(dir, "screenshots"));
      s = {
        id,
        build,
        startUtc: now(),
        heartbeat: now(),
        runIds: [],
        epochs: [],
        interrupted: false,
        stop: false,
        repo: initial.project.repo,
        projectKey,
      };
    } else {
      if (
        s.build !== build ||
        s.repo !== initial.project.repo ||
        s.projectKey !== projectKey ||
        lstatSync(dir).isSymbolicLink()
      )
        throw Error("Shift configuration changed");
      s.interrupted = true;
    }
    save(db, s);
    const stopped = () =>
      !!db.db
        .prepare(
          "SELECT 1 FROM shifts WHERE id=? AND json_extract(body,'$.stop')=1",
        )
        .get(id);
    const pulse = () => {
      s.stop ||= stopped();
      if (Date.now() - Date.parse(s.heartbeat) > 90000) s.interrupted = true;
      s.heartbeat = now();
      (s.pulses ??= []).push(s.heartbeat);
      save(db, s);
    };
    const timer = setInterval(pulse, 15000);
    const halt = () => {
      s.stop = true;
    };
    process.on("SIGTERM", halt);
    process.on("SIGINT", halt);
    async function run(j: Job) {
      await execute(db, j, {
        load: async () => modules,
        projectKey,
        retry: process.env.WEBMEDIC_RETRY === "true",
        remote:
          process.env.WEBMEDIC_PUBLISH === "true"
            ? (job) => github(job, token || "")
            : undefined,
      });
      if (j.run.status !== "completed") {
        s.interrupted = true;
        s.stop = true;
      }
      s.active = undefined;
      pulse();
      evidence(db, s, dir);
    }
    try {
      if (s.active) await run(db.get(s.active)!);
      while (!s.stop && !stopped()) {
        await dispatch(id, s.last, async (key) => {
          if (s.epochs.includes(key)) return false;
          if (
            git("rev-parse", "HEAD") !== build ||
            git("status", "--porcelain")
          )
            throw Error("Build changed");
          const { project, baseSha } = await pin();
          for (const rid of s.runIds) {
            const prior = db.get(rid)!,
              v = prior.results.at(-1);
            if (v?.prUrl && v.gate === "pending") {
              v.gate = await gateFor(modules, projectKey!, v.candidateSha);
              prior.issues[0].status =
                v.gate === "pass"
                  ? "ready_for_review"
                  : v.gate === "pending"
                    ? "gate_pending"
                    : "needs_review";
              db.save(prior, "gate_refresh", "Gate " + v.gate);
            }
          }
          db.db.exec("BEGIN IMMEDIATE");
          let j: Job;
          try {
            j = db.enqueue(project, baseSha, dir, "live");
            if (
              process.env.WEBMEDIC_RETRY === "true" &&
              process.env.WEBMEDIC_MAX_REQUESTS === "2"
            )
              j.run.budget.maxAttemptsPerIssue = j.run.budget.maxRequests = 2;
            j.shiftId = id;
            s.active = j.run.id;
            s.last = now();
            s.runIds.push(j.run.id);
            s.epochs.push(key);
            db.save(j, "dispatch", "Omega dispatched checkout cycle");
            pulse();
            db.db.exec("COMMIT");
          } catch (e) {
            db.db.exec("ROLLBACK");
            throw e;
          }
          await run(j);
          return true;
        });
        if (s.last && Date.parse(s.last) - Date.parse(s.startUtc) >= 21600000)
          break;
        await delay(2000);
      }
      s.endUtc = now();
      pulse();
      const { jobs, images } = evidence(db, s, dir),
        j = jobs.at(-1);
      if (j) {
        const aggregate = aggregateRuns(jobs);
        const markdown = modules.renderReport({
          run: j.run,
          events: aggregate.flatMap((x) => x.events),
          attempts: aggregate.flatMap((x) => x.attempts),
          report: {
            runId: j.run.id,
            issues: aggregate.flatMap((x) => x.issues),
            results: aggregate.flatMap((x) => x.results),
            requests: jobs.reduce((n, x) => n + x.requests, 0),
            costMinor: jobs.some((x) => x.costMinor === null) ? null : 0,
            currency: j.run.budget.currency,
            markdownPath: "morning-report.md",
          },
          shift: {
            startUtc: s.startUtc,
            endUtc: s.endUtc,
            runIds: s.runIds,
            evidence: [
              ...images,
              "execution.jsonl",
              "checkpoints.json",
              "sonar-results.json",
              "tirion-actions.jsonl",
            ],
          },
        });
        atomic(
          dir,
          "morning-report.md",
          markdown +
            "\n" +
            images.map((name) => "![Evidence](" + name + ")").join("\n"),
        );
      }
    } finally {
      clearInterval(timer);
    }
  } finally {
    owner.close();
    db.db.close();
  }
}
// Issue IDs such as UX-001 can recur on every cycle. Scope the report's
// join keys to the child run without modifying its original evidence.
export function aggregateRuns(jobs: Job[]) {
  return structuredClone(jobs).map((job) => {
    const prefix = job.run.id + "-";
    for (const issue of job.issues) issue.id = prefix + issue.id;
    for (const row of [...job.results, ...job.attempts, ...job.events])
      if (row.issueId) row.issueId = prefix + row.issueId;
    return job;
  });
}
if (import.meta.main) await main();
