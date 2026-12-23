import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Job } from "../../../packages/storage/index.ts";
import type { Shift } from "./shift.ts";
export function validate(s: Shift, jobs: Job[]) {
  const start = Date.parse(s.startUtc),
    end = Date.parse(s.endUtc || "");
  if (
    !Number.isFinite(start + end) ||
    end - start < 21600000 ||
    s.interrupted ||
    s.active ||
    !jobs.length ||
    jobs.length !== s.runIds.length ||
    new Set(s.runIds).size !== jobs.length ||
    s.epochs.length !== jobs.length ||
    new Set(s.epochs).size !== jobs.length ||
    !/^[a-f0-9]{40}$/.test(s.build)
  )
    throw Error("Incomplete or interrupted shift");
  let prev = start;
  for (const [i, j] of jobs.entries()) {
    if (
      !j ||
      j.mode !== "live" ||
      j.run.status !== "completed" ||
      j.shiftId !== s.id ||
      j.run.id !== s.runIds[i] ||
      j.project.repo !== s.repo ||
      !j.events.some((e) => e.type === "diagnose_done") ||
      !j.events.some((e) => e.type === "completed")
    )
      throw Error("Missing or mixed run");
    const at = Date.parse(
      j.events.find((e) => e.type === "dispatch")?.at ?? "",
    );
    if (!Number.isFinite(at) || at < prev || at - prev > 420000 || at > end)
      throw Error("Missing activity");
    prev = at;
  }
  if (prev - start < 21600000 || end - prev > 420000)
    throw Error("Insufficient observed duration");
}
function directory(path: string) {
  const st = lstatSync(path);
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error("Unsafe directory");
}
const review = z
  .object({
    files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
    checks: z
      .array(
        z
          .string()
          .regex(
            /^https:\/\/(?:github\.com\/[\w-]+\/[\w-]+\/(?:actions\/runs|pull|commit)\/[a-f0-9]+|sonarcloud\.io\/dashboard\?id=[\w.-]+)$/,
          ),
      )
      .nonempty(),
  })
  .strict();
export function exportReviewed(
  dir: string,
  s: Shift,
  jobs: Job[],
  reviewPath: string,
) {
  validate(s, jobs);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(s.id) || s.id === "submission")
    throw Error("Invalid shift");
  directory(dirname(dir));
  directory(dir);
  const approved = review.parse(JSON.parse(readFileSync(reviewPath, "utf8")));
  const required = [
    "execution.jsonl",
    "checkpoints.json",
    "tirion-actions.jsonl",
    "sonar-results.json",
    "morning-report.md",
  ];
  if (required.some((k) => !approved.files[k]))
    throw Error("Review every required artifact");
  const allowedImages = new Set<string>();
  for (const j of jobs) {
    const items = [
      ...j.issues.flatMap((i) => i.evidence),
      ...j.results.flatMap((v) => v.checks.flatMap((c) => c.evidence)),
    ];
    items.forEach((item, index) => {
      if (item.kind === "screenshot")
        allowedImages.add("screenshots/" + j.run.id + "-" + index + ".png");
    });
  }
  const files = Object.entries(approved.files).map(([name, hash]) => {
    const image = /^screenshots\/[a-f0-9-]{36}-\d+\.png$/.test(name);
    if (!required.includes(name) && !image) throw Error("Unexpected file");
    if (image) {
      if (!allowedImages.has(name)) throw Error("Unregistered screenshot");
      directory(join(dir, "screenshots"));
    }
    const path = join(dir, name),
      st = lstatSync(path);
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      st.isSymbolicLink() ||
      st.size > 16000000
    )
      throw Error("Unsafe file");
    const bytes = readFileSync(path);
    if (createHash("sha256").update(bytes).digest("hex") !== hash)
      throw Error("Review outdated");
    if (image) {
      if (bytes.readBigUInt64BE() !== 0x89504e470d0a1a0an)
        throw Error("Not PNG");
    } else {
      const body = bytes.toString();
      if (name === "execution.jsonl") {
        const expected = new Map(
          jobs.flatMap((j) =>
            j.events.map((e) => [e.runId + "/" + e.seq, e] as const),
          ),
        );
        for (const [i, line] of body.trim().split("\n").entries()) {
          const { shiftSeq, mode, shift, baseSha, ...event } = JSON.parse(line);
          if (shiftSeq !== i + 1 || mode !== "live" || shift !== s.id)
            throw Error("Mixed timeline");
          if (event.type === "heartbeat" || event.type === "termination")
            continue;
          const key = event.runId + "/" + event.seq;
          if (
            JSON.stringify(expected.get(key)) !== JSON.stringify(event) ||
            jobs.find((j) => j.run.id === event.runId)?.run.baseSha !== baseSha
          )
            throw Error("Event mismatch");
          expected.delete(key);
        }
        if (expected.size) throw Error("Missing events");
      }
      if (name === "checkpoints.json") {
        const saved = JSON.parse(body);
        if (
          saved.build !== s.build ||
          saved.id !== s.id ||
          saved.interrupted ||
          JSON.stringify(saved.runIds) !== JSON.stringify(s.runIds)
        )
          throw Error("Checkpoint mismatch");
      }
      if (
        /(?:gh[pousr]_|github_pat_|sk-|Bearer\s|PRIVATE KEY|password|api[_-]?key|authorization|\.\.\/|[a-z]:\\\\|\/(?:home|Users|tmp|var)\/|"mode"\s*:\s*"fixture")/i.test(
          body,
        )
      )
        throw Error("Sensitive or fixture content");
      for (const [k, v] of Object.entries(process.env))
        if (v && /TOKEN|SECRET|PASSWORD|API_KEY/.test(k) && body.includes(v))
          throw Error("Secret");
      if (name === "morning-report.md")
        for (const link of body.matchAll(/\]\(([^)]+)\)/g))
          if (
            !Object.hasOwn(approved.files, link[1]) &&
            !approved.checks.includes(link[1])
          )
            throw Error("Unreviewed link");
    }
    return { name, bytes };
  });
  const parent = join(dirname(dir), "submission"),
    dest = join(parent, s.id);
  mkdirSync(parent, { recursive: true });
  directory(parent);
  mkdirSync(dest);
  mkdirSync(join(dest, "screenshots"));
  for (const file of files)
    writeFileSync(join(dest, file.name), file.bytes, { flag: "wx" });
  writeFileSync(
    join(dest, "manifest.json"),
    JSON.stringify(
      {
        ...approved,
        startUtc: s.startUtc,
        endUtc: s.endUtc,
        durationMs: Date.parse(s.endUtc!) - Date.parse(s.startUtc),
        build: s.build,
        runIds: s.runIds,
        revisions: jobs.map((j) => ({
          base: j.run.baseSha,
          candidates: j.results.map((v) => v.candidateSha),
        })),
      },
      null,
      2,
    ),
    { flag: "wx" },
  );
}
