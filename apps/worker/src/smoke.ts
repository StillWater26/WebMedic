import { mkdtempSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { loadModules } from "./modules.ts";
import { Store } from "../../../packages/storage/index.ts";
import { execute } from "./runner.ts";
import { VerificationResult } from "../../../packages/contracts/index.ts";
import { passed } from "../../../packages/adapters/github/index.ts";

for (const key of Object.keys(process.env))
  if (/TOKEN|SECRET|PASSWORD|API_KEY|SONAR|TIRION|WEBMEDIC/i.test(key))
    delete process.env[key];
process.env.npm_config_offline = "true";
let restart: () => Promise<string>;
const root = mkdtempSync(join(tmpdir(), "wm-merged-"));
const db = new Store(join(root, "db.sqlite"));
try {
  const modules = await loadModules(db);
  const repo = join(root, "target");
  for (const name of ["index.html", "style.css", "main.tsx", "package.json"])
    cpSync(join("demo", name), join(repo, name));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-b", "main");
  git("add", "index.html", "style.css", "main.tsx", "package.json");
  git(
    "-c",
    "user.name=Smoke",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "Synthetic store",
  );
  const baseSha = git("rev-parse", "HEAD");
  const j = db.enqueue(
    {
      repo,
      id: "field-notes-store",
      baseBranch: "main",
      runnerProfile: "vite-react",
      routes: ["/cart"],
      allowedPaths: ["style.css"],
    },
    baseSha,
    root,
    "live",
  );
  // Exercise real browser checks against the broken control, with no AI or publication.
  await execute(db, j, {
    load: async () => ({
      ...modules,
      async repair(input) {
        const targetUrl = await restart();
        const result = VerificationResult.parse(
          await modules.verify({
            issue: input.issue,
            candidateSha: baseSha,
            cwd: input.cwd,
            url: targetUrl,
            runDir: input.runDir,
          }),
        );
        assert.equal(passed(result), false);
        assert.ok(
          result.checks.some(
            (c) => c.name === "mobile-checkout" && c.result === "fail",
          ),
        );
        return modules.repair({
          ...input,
          budget: { ...input.budget, maxRequests: 0, maxAttemptsPerIssue: 0 },
        });
      },
      async prepareTarget(input) {
        const t = await modules.prepareTarget(input);
        restart = () => t.restart();
        return t;
      },
    }),
  });
  assert.equal(j.run.status, "completed", JSON.stringify(j.events));
  assert.equal(j.issues[0].status, "deferred");
  assert.ok(j.markdown);
  console.log("Offline broken checkout verified and reported");
} finally {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
}
