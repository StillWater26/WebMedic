import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createOfflineTirionAdapter } from "../packages/adapters/tirion/docker.ts";
import { createMockTirionAdapter } from "../packages/adapters/tirion/index.ts";
import { repair } from "../packages/agents/repair/index.ts";
import { diagnose } from "../packages/agents/ux/index.ts";
import { createMemoryBudgetStore } from "../packages/budget/index.ts";
import {
  demoProject as project,
  demoSha as baseSha,
  prepareWorkspace,
} from "../packages/workspace/index.ts";
import { start } from "./checkout.ts";

const controller = new AbortController();
const cancel = () => controller.abort();
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
const signal = controller.signal;
const workspace = await prepareWorkspace(project, baseSha, { signal });
try {
  const app = await start(workspace.targetUrl);
  try {
    const runId = randomUUID();
    const before = await diagnose(app.browser, app.journey, { runId });
    assert.equal(before.issues.length, 1);
    const issue = before.issues[0];
    const original = await readFile(
      join(workspace.directory, "style.css"),
      "utf8",
    );
    const adapter = process.argv.includes("--offline-cli")
      ? createOfflineTirionAdapter(
          process.env.TIRION_BIN ?? join(homedir(), ".local/bin/tirion"),
        )
      : createMockTirionAdapter(
          original.replace("    bottom: 20px;", "    bottom: 100px;"),
        );
    const store = createMemoryBudgetStore();
    const input = {
      issue,
      checks: before.checks,
      runDir: before.directory,
      workspace,
      project,
      signal,
      run: {
        id: runId,
        baseSha,
        projectId: project.id,
        budget: {
          mode: "free" as const,
          currency: "INR",
          limitMinor: 0,
          maxRequests: 1,
          maxAttemptsPerIssue: 1,
        },
      },
      task: {
        runId,
        issueId: issue.id,
        attempt: 1,
        idempotencyKey: randomUUID(),
      },
    };
    const denied = await repair(
      {
        ...input,
        run: { ...input.run, budget: { ...input.run.budget, maxRequests: 0 } },
      },
      { store: createMemoryBudgetStore(), adapter },
    );
    assert.partialDeepStrictEqual(denied, {
      status: "deferred",
      attempted: false,
      applied: false,
      error: "zero_budget",
    });
    assert(!("diff" in denied || "candidateSha" in denied));
    if (adapter.source === "mock") {
      input.run.budget.maxRequests = 3;
      input.run.budget.maxAttemptsPerIssue = 3;
      const empty = await repair(input, {
        store,
        adapter: createMockTirionAdapter(),
      });
      assert.partialDeepStrictEqual(empty, {
        status: "failed",
        attempted: true,
        applied: false,
        error: "invalid_change",
      });
      assert(!("diff" in empty || "candidateSha" in empty));
      input.task = { ...input.task, attempt: 2, idempotencyKey: randomUUID() };
      const proposed = await repair(input, {
        store,
        adapter,
        authorizeCandidate: async () => assert.fail("mock cannot commit"),
      });
      assert.equal(proposed.status, "proposed");
      assert.equal(
        await readFile(join(workspace.directory, "style.css"), "utf8"),
        original,
      );
      assert.partialDeepStrictEqual(await repair(input, { store, adapter }), {
        status: "deferred",
        attempted: false,
        error: "duplicate",
      });
      input.task = { ...input.task, attempt: 3, idempotencyKey: randomUUID() };
    }
    const result = await repair(input, { store, adapter, preview: true });
    console.log(result);
    assert.equal(result.status, "preview");
    assert.equal(result.applied, false);
    assert.equal(result.candidateSha, undefined);
    assert.equal(
      result.diff,
      await readFile(join(before.directory, result.diffPath), "utf8"),
    );
    assert.equal(result.linesAdded, 1);
    assert.equal(result.linesRemoved, 1);
    const after = await diagnose(app.browser, app.journey, { runId });
    assert.equal(after.issues.length, 0);
    for (const [width, height] of app.journey.viewports) {
      const page = await app.browser.newPage({
        viewport: { width, height },
        hasTouch: true,
      });
      try {
        page.setDefaultTimeout(8000);
        await app.journey.prepare(page);
        await page.locator("#chat").tap();
        await page.locator("aside").waitFor();
        await page.locator("#chat").tap();
        await page.locator("#checkout").tap();
        await page.waitForURL("**/checkout");
        console.log("Chat and checkout passed", width, height);
      } finally {
        await page.close();
      }
    }
    console.log("Preview evidence", join(before.directory, result.diffPath));
  } finally {
    await app.close();
  }
} finally {
  await workspace.cleanup();
}
await assert.rejects(stat(workspace.directory), { code: "ENOENT" });
console.log("Removed disposable preview");
