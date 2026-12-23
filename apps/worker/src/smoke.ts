import { gitExecutable } from "../../../packages/workspace/tools.ts";
import { createServer } from "vite";
import { person2 } from "./person2.ts";
import { reportData } from "../../api/src/report-data.ts";
import { mkdtempSync, cpSync, rmSync, mkdirSync, realpathSync } from "node:fs";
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
const root = mkdtempSync(join(realpathSync.native(tmpdir()), "wm-merged-"));
const db = new Store(join(root, "db.sqlite"));
const server = await createServer({
  root: "demo", configFile: false, server: { host: "127.0.0.1", port: 5189 },
});
try {
  await server.listen();
  const port = new URL(server.resolvedUrls!.local[0]).port;
  const {demoProject, demoSha} = await import(new URL("../../../packages/workspace/index.ts", import.meta.url).href);
  const modules = await loadModules(db);
  let controlSha = "";
  // Only the clone/checkout transport and Docker lifecycle are simulated.
  // The verifier sees the actual local control revision, never the pinned SHA.
  const lane = await person2(db, {
    freeAccessConfirmed: false,
    command: async (tool, args, cwd) => {
      if (tool === "docker") return args[0] === "port" ? "127.0.0.1:" + port : "running";
      if (args[0] === "clone") {
        const repo = join(cwd, "target");
        mkdirSync(repo);
        const files = ["index.html", "style.css", "main.tsx", "package.json"];
        for (const name of files) cpSync(join("demo", name), join(repo, name));
        const git = (...args: string[]) => execFileSync(gitExecutable, args, {cwd:repo,encoding:"utf8"}).trim();
        git("init","-b","main");
        git("add",...files);
        git("-c","user.name=Smoke","-c","user.email=test@example.invalid","commit","-m","Synthetic control");
        controlSha = git("rev-parse","HEAD");
      }
      return args.includes("rev-parse") ? demoSha : "";
    },
  });
  const j = db.enqueue(demoProject,demoSha,root,"live");
  // Exercise real browser checks against the broken control, with no AI or publication.
  await execute(db, j, {
    load: async () => ({
      ...modules,
      ...lane,
      async repair(input) {
        const targetUrl = await restart();
        const result = VerificationResult.parse(
          await modules.verify({
            issue: input.issue,
            candidateSha: controlSha,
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
        return lane.repair({
          ...input,
          budget: { ...input.budget, maxRequests: 0, maxAttemptsPerIssue: 0 },
        });
      },
      async prepareTarget(input) {
        const t = await lane.prepareTarget(input);
        restart = () => t.restart();
        return t;
      },
    }),
  });
  assert.equal(j.run.status, "completed", JSON.stringify(j.events));
  assert.equal(j.issues[0].status, "deferred");
  assert.ok(j.markdown);
  assert.equal(j.requests, 0);
  const data = await reportData(j);
  assert.ok(data && typeof data === "object" && "runId" in data && data.runId === j.run.id);
  console.log("Offline broken checkout verified and reported");
} finally {
  await server.close();
  db.db.close();
  rmSync(root, { recursive: true, force: true });
}
