import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Issue } from "../packages/contracts/index.ts";
import { REQUIRED_CHECKS, verify } from "../packages/agents/verification/index.ts";

const exec = promisify(execFile);
const issue = Issue.parse({
  id: "ISSUE-VERIFY", runId: "run-verify", source: "ux", status: "verifying", severity: "high",
  title: "Checkout is covered by Chat", route: "/cart", files: [],
  observed: "The Chat control overlaps Checkout on a narrow viewport.",
  steps: ["Open the product", "Add to cart", "Reload the cart", "Tap Checkout"],
  requiredChanges: ["Keep Checkout and Chat independently usable."],
  acceptanceCriteria: ["Checkout navigates to /checkout and Chat opens at both viewport sizes."],
  evidence: [],
});

async function makeGitRepo(): Promise<{ root: string; sha: string }> {
  const root = await mkdtemp(join(tmpdir(), "webmedic-verifier-"));
  await exec("git", ["init"], { cwd: root });
  await exec("git", ["config", "user.email", "webmedic-test@example.invalid"], { cwd: root });
  await exec("git", ["config", "user.name", "WebMedic Test"], { cwd: root });
  await writeFile(join(root, "README.md"), "test fixture\n", "utf8");
  await exec("git", ["add", "README.md"], { cwd: root });
  await exec("git", ["commit", "-m", "fixture"], { cwd: root });
  const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: root });
  return { root, sha: stdout.trim() };
}

test("the verifier exposes all six contract check names", () => {
  assert.deepEqual(REQUIRED_CHECKS, [
    "mobile-checkout", "mobile-chat", "desktop-checkout", "desktop-chat", "build", "tests",
  ]);
});

test("a mismatched candidate SHA is rejected before any browser or target command runs", async () => {
  const { root, sha } = await makeGitRepo();
  const runDir = await mkdtemp(join(tmpdir(), "webmedic-run-"));
  try {
    await assert.rejects(() => verify({
      issue, candidateSha: "f".repeat(40), url: "http://127.0.0.1:4173", cwd: root, runDir,
    }), /Candidate SHA mismatch/);
    assert.notEqual(sha, "f".repeat(40));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(runDir, { recursive: true, force: true });
  }
});

test("a dirty candidate worktree is rejected", async () => {
  const { root, sha } = await makeGitRepo();
  const runDir = await mkdtemp(join(tmpdir(), "webmedic-run-"));
  try {
    await writeFile(join(root, "uncommitted.txt"), "must not be verified\n", "utf8");
    await assert.rejects(() => verify({
      issue, candidateSha: sha, url: "http://127.0.0.1:4173", cwd: root, runDir,
    }), /working tree is not clean/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(runDir, { recursive: true, force: true });
  }
});


// Optional real-browser regression checks. These remain skipped until P2 supplies
// disposable, clean baseline/candidate workspaces and the exact candidate URLs/SHAs.
const e2eIssuePath = process.env.WEBMEDIC_E2E_ISSUE_JSON;
const e2eIssueConfigured = Boolean(e2eIssuePath);
const e2eConfigured = (prefix: "BASELINE" | "REPAIRED" | "HIDDEN_CHAT") => {
  const cwd = process.env[`WEBMEDIC_E2E_${prefix}_CWD`];
  const url = process.env[`WEBMEDIC_E2E_${prefix}_URL`];
  const sha = process.env[`WEBMEDIC_E2E_${prefix}_SHA`];
  return cwd && url && sha ? { cwd, url, sha } : undefined;
};

async function runConfiguredE2E(prefix: "BASELINE" | "REPAIRED" | "HIDDEN_CHAT") {
  const target = e2eConfigured(prefix);
  if (!target || !e2eIssuePath) throw new Error(`Missing ${prefix} E2E configuration.`);
  const e2eIssue = Issue.parse(JSON.parse(await readFile(e2eIssuePath, "utf8")));
  const temp = await mkdtemp(join(tmpdir(), `webmedic-${prefix.toLowerCase()}-`));
  try {
    return await verify({ issue: e2eIssue, candidateSha: target.sha, url: target.url, cwd: target.cwd, runDir: temp });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

test("real target baseline reproduces the mobile checkout obstruction", {
  skip: !e2eIssueConfigured || !e2eConfigured("BASELINE"),
}, async () => {
  const result = await runConfiguredE2E("BASELINE");
  const byName = Object.fromEntries(result.checks.map((check) => [check.name, check.result]));
  assert.equal(byName["mobile-checkout"], "fail");
  assert.equal(byName["mobile-chat"], "pass");
  assert.equal(byName["desktop-checkout"], "pass");
  assert.equal(byName["desktop-chat"], "pass");
  assert.equal(result.gate, "pending");
});

test("a separately repaired disposable candidate passes all six checks", {
  skip: !e2eIssueConfigured || !e2eConfigured("REPAIRED"),
}, async () => {
  const result = await runConfiguredE2E("REPAIRED");
  assert.equal(result.checks.length, REQUIRED_CHECKS.length);
  assert.ok(REQUIRED_CHECKS.every((name) => result.checks.find((check) => check.name === name)?.result === "pass"));
  assert.equal(result.gate, "pending");
});

test("a hidden-chat workaround is rejected by both Chat checks", {
  skip: !e2eIssueConfigured || !e2eConfigured("HIDDEN_CHAT"),
}, async () => {
  const result = await runConfiguredE2E("HIDDEN_CHAT");
  const byName = Object.fromEntries(result.checks.map((check) => [check.name, check.result]));
  assert.equal(byName["mobile-chat"], "fail");
  assert.equal(byName["desktop-chat"], "fail");
  assert.notEqual(result.gate, "pass");
});
