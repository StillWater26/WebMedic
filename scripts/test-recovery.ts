import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, task } from "../packages/storage/index.ts";
import { gitExecutable } from "../packages/workspace/tools.ts";
import { demoProject, demoSha } from "../packages/workspace/index.ts";
import { person2 } from "../apps/worker/src/person2.ts";
import { loadModules } from "../apps/worker/src/modules.ts";
import { execute } from "../apps/worker/src/runner.ts";
import { Issue } from "../packages/contracts/index.ts";
import sample from "../packages/contracts/fixtures/checkout.json" with { type: "json" };

// Disposable recovery rehearsal. No provider, Sonar or publication call.
const simulated = process.argv.includes("--simulate-docker");
const root = mkdtempSync(join(tmpdir(), "wm-resume-"));
const file = join(root, "test.sqlite");
const db = new Store(file);
const job = db.enqueue(demoProject, demoSha, root, "live");
const context = {
  runId: job.run.id,
  runDir: job.runDir,
  project: demoProject,
  baseSha: demoSha,
};
const target = simulated
  ? undefined
  : await (await person2(db)).prepareTarget(context);
const cwd = target?.cwd ?? join(root, "control");
const git = (...args: string[]) =>
  execFileSync(gitExecutable, args, { cwd, encoding: "utf8" }).trim();
if (simulated) {
  execFileSync(gitExecutable, [
    "clone",
    "--config",
    "core.autocrlf=false",
    "--quiet",
    "--no-hardlinks",
    demoProject.repo,
    cwd,
  ]);
  git("checkout", "--detach", demoSha);
}
try {
  assert.equal(git("rev-parse", "HEAD"), demoSha);
  const branch = "webmedic/" + job.run.id;
  git("switch", "-c", branch);
  const css = join(cwd, "style.css");
  writeFileSync(
    css,
    readFileSync(css, "utf8").replace(
      "    bottom: 20px;",
      "    bottom: 100px;",
    ),
  );
  git(
    "-c",
    "user.name=Recovery test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-am",
    "Synthetic recovery candidate",
  );
  const candidateSha = git("rev-parse", "HEAD");
  job.cwd = cwd;
  job.containerId = simulated ? "a".repeat(64) : target?.containerId;
  assert.ok(job.containerId);
  job.run.status = "running";
  job.run.startedAt = new Date().toISOString();
  job.reserved = true;
  job.issues = [
    Issue.parse({ ...sample, runId: job.run.id, status: "verifying" }),
  ];
  job.attempts = [
    {
      issueId: job.issues[0].id,
      attempt: 1,
      branch,
      baseSha: demoSha,
      candidateSha,
    },
  ];
  task(job, "verify");
  db.save(job, "verify", "Synthetic checkpoint before verification");
  db.db.close();
  const reopened = new Store(file);
  try {
    const persisted = reopened.get(job.run.id)!;
    if (simulated) {
      let source = "wrong";
      const lane = await person2(reopened, {
        command: async (tool, args) => {
          assert.equal(tool, "docker");
          if (args[0] === "rm") return "";
          assert.equal(args[0], "inspect");
          assert.equal(args.at(-1), job.containerId);
          return JSON.stringify([
            { Type: "bind", Source: source, Target: "/app", ReadOnly: true },
          ]);
        },
      });
      const input = { ...context, resumeSha: candidateSha };
      await assert.rejects(lane.prepareTarget(input));
      source = cwd;
      await assert.rejects(
        lane.prepareTarget({ ...input, resumeSha: demoSha }),
      );
      const restored = await lane.prepareTarget(input);
      assert.equal(restored.cwd, cwd);
      await restored.close();
      console.log(
        "Real Git + simulated Docker: wrong mount and SHA rejected, original checkout restored",
      );
    } else {
      const modules = await loadModules(reopened);
      await execute(reopened, persisted, {
        load: async () => ({
          ...modules,
          repair: async () => assert.fail("Repeated repair"),
        }),
      });
      assert.equal(persisted.run.status, "completed");
      assert.equal(persisted.results[0]?.candidateSha, candidateSha);
      assert.equal(persisted.results[0].checks.length, 6);
      assert.ok(persisted.results[0].checks.every((c) => c.result === "pass"));
      assert.equal(persisted.requests, 0);
      console.log(
        "Docker recovery: verified saved commit without another repair",
      );
    }
  } finally {
    reopened.db.close();
  }
} finally {
  if (db.db.isOpen) db.db.close();
  await target?.close();
}
