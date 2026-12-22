import assert from "node:assert/strict";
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
    const report = await diagnose(app.browser, app.journey);
    assert.deepEqual(
      report.checks.map((check) => check.receiver),
      ["#chat", "#checkout"],
    );
    assert.equal(report.issues.length, 1);
    assert.equal(report.issues[0].severity, "high");
    console.log("Baseline reproduced", report.directory);
  } finally {
    await app.close();
  }
} finally {
  await workspace.cleanup();
}
await assert.rejects(stat(workspace.directory), { code: "ENOENT" });
console.log("Workspace removed");
