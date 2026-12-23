import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import {
  demoProject,
  demoSha,
  prepareWorkspace,
} from "../packages/workspace/index.ts";
import { diagnose } from "../packages/agents/ux/index.ts";
import { start } from "./checkout.ts";

const controller = new AbortController();
const cancel = () => controller.abort();
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);

const workspace = await prepareWorkspace(demoProject, demoSha, {
  signal: controller.signal,
});
try {
  console.log("Ready", workspace.targetUrl, workspace.baseSha);
  const app = await start(workspace.targetUrl);
  try {
    controller.signal.throwIfAborted();
    const runId = randomUUID();
    const report = await diagnose(app.browser, app.journey, { runId });
    assert.equal(report.runId, runId);
    assert.deepEqual(
      report.checks.map((check) => check.receiver),
      ["#chat", "#checkout"],
    );
    assert.equal(report.issues.length, 1);
    assert.equal(report.issues[0].severity, "high");
    assert.equal(report.issues[0].runId, runId);
    for (const { path } of report.issues[0].evidence) {
      assert.ok((await stat(join(report.directory, path))).size);
    }
    console.log(
      "Baseline reproduced",
      join(report.directory, report.issuesPath),
    );
  } finally {
    await app.close();
  }
} finally {
  await workspace.cleanup();
}
await assert.rejects(stat(workspace.directory), { code: "ENOENT" });
console.log("Workspace removed");
