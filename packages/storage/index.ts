import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  Run,
  RunEvent,
  AgentTask,
  type Project,
  type Issue,
  type RepairAttempt,
  type VerificationResult,
} from "../contracts/index.ts";

export type Job = {
  run: Run;
  project: Project;
  mode: "live" | "fixture";
  runDir: string;
  issues: Issue[];
  attempts: RepairAttempt[];
  changes?: { issueId: string; attempt: number; candidateSha: string; diff: string }[];
  results: VerificationResult[];
  events: RunEvent[];
  tasks: AgentTask[];
  reserved: boolean;
  shiftId?: string;
  fingerprint?: string;
  requests: number;
  usage?: {
    attempt: number;
    requests: number;
    costMinor: number | null;
    at: string;
    deferred: boolean;
  }[];
  costMinor: number | null;
  markdown?: string;
  cwd?: string;
  containerId?: string;
};
export class Store {
  db: DatabaseSync;
  file: string;
  constructor(file: string) {
    this.file = resolve(file);
    mkdirSync(dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.exec(
      "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, body TEXT NOT NULL)",
    );
  }
  // Separate file so a process crash releases worker ownership without blocking API writes.
  lock() {
    const owner = new DatabaseSync(this.file + ".worker");
    try {
      owner.exec("BEGIN EXCLUSIVE");
      return owner;
    } catch (e) {
      owner.close();
      throw e;
    }
  }
  enqueue(project: Project, baseSha: string, root: string, mode: Job["mode"]) {
    const id = randomUUID(),
      runDir = resolve(root, id);
    mkdirSync(runDir, { recursive: true });
    const run = Run.parse({
      id,
      projectId: project.id,
      baseSha,
      status: "queued",
      agents: ["ux"],
      endsAt: new Date(Date.now() + 3600000).toISOString(),
      budget: {
        mode: "free",
        currency: "INR",
        limitMinor: 0,
        maxRequests: 1,
        maxAttemptsPerIssue: 1,
      },
    });
    const job: Job = {
      run,
      project,
      mode,
      runDir,
      issues: [],
      attempts: [],
      results: [],
      tasks: [],
      events: [],
      reserved: false,
      requests: 0,
      costMinor: 0,
    };
    this.save(job, "queued", "Pinned demo revision and queued run");
    return job;
  }
  save(j: Job, type: string, message: string) {
    const seq = j.events.length + 1;
    j.events.push(
      RunEvent.parse({
        version: 1,
        runId: j.run.id,
        seq,
        at: new Date().toISOString(),
        type,
        message,
        issueId: j.issues[0]?.id,
        taskId: j.tasks.at(-1)?.id,
      }),
    );
    this.db
      .prepare(
        "INSERT INTO jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
      )
      .run(j.run.id, JSON.stringify(j));
  }
  prior(j: Job) {
    return this.db
      .prepare(
        "SELECT id FROM jobs WHERE id<>? AND json_extract(body,'$.mode')='live' AND json_extract(body,'$.reserved')=1 AND json_extract(body,'$.fingerprint')=? LIMIT 1",
      )
      .get(j.run.id, j.fingerprint!);
  }
  get(id: string): Job | undefined {
    const row = this.db.prepare("SELECT body FROM jobs WHERE id=?").get(id);
    if (row) return JSON.parse(String(row.body));
  }
  list(): Run[] {
    return this.db
      .prepare(
        "SELECT json_extract(body,'$.run') AS run FROM jobs ORDER BY rowid DESC",
      )
      .all()
      .map((r) => Run.parse(JSON.parse(String(r.run))));
  }
  next(mode: Job["mode"]) {
    const row = this.db
      .prepare(
        "SELECT id FROM jobs WHERE json_extract(body,'$.mode')=? AND json_extract(body,'$.shiftId') IS NULL AND json_extract(body,'$.run.status') IN ('queued','running') ORDER BY rowid LIMIT 1",
      )
      .get(mode);
    if (row) return this.get(String(row.id));
  }
}
export function task(j: Job, step: string) {
  const id = j.run.id + "-" + step;
  let t = j.tasks.find((t) => t.idempotencyKey === id);
  if (!t) {
    t = AgentTask.parse({
      id,
      runId: j.run.id,
      step,
      attempt: 1,
      idempotencyKey: id,
      state: "running",
      checkpointRef: j.run.id,
      issueId: j.issues[0]?.id,
    });
    j.tasks.push(t);
  }
  return t;
}
