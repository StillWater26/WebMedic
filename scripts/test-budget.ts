// Exercise M6 against the real pinned Git tree without launching the app or a provider.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
  symlink,
  unlink,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { createOfflineTirionAdapter } from "../packages/adapters/tirion/docker.ts";
import { createMockTirionAdapter } from "../packages/adapters/tirion/index.ts";
import {
  createMemoryBudgetStore,
  runBudgetedRepair,
  validateChanges,
} from "../packages/budget/index.ts";
import {
  demoProject as project,
  demoSha as baseSha,
} from "../packages/workspace/index.ts";

const source = process.argv[2];
assert(source, "Pass the path to a local webmedic-target-demo clone");
const root = await mkdtemp(join(tmpdir(), "webmedic-m6-"));
const directory = join(root, "target");
const git = (...args: string[]) =>
  promisify(execFile)("git", args, {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "file",
    },
    timeout: 15000,
  });
try {
  const origin = await git(
    "-C",
    resolve(source),
    "remote",
    "get-url",
    "origin",
  );
  assert.equal(origin.stdout.trim(), project.repo);
  await git(
    "clone",
    "--no-local",
    "--no-checkout",
    "--",
    resolve(source),
    directory,
  );
  await git("-C", directory, "checkout", "--detach", baseSha);
  await mkdir(join(directory, "node_modules"));
  const workspace = { directory, baseSha };
  assert(await validateChanges(workspace, project));
  const css = join(directory, "style.css");
  const stylesheet = await readFile(css, "utf8");
  const replacement = stylesheet.replace(
    "    bottom: 20px;",
    "    bottom: 100px;",
  );
  const store = createMemoryBudgetStore();
  const adapter =
    process.argv[3] === "--offline-cli"
      ? createOfflineTirionAdapter(
          process.env.TIRION_BIN ?? join(homedir(), ".local/bin/tirion"),
        )
      : createMockTirionAdapter(replacement);
  const outcome = await runBudgetedRepair(
    {
      run: {
        id: "run",
        projectId: project.id,
        baseSha,
        budget: {
          mode: "free",
          currency: "INR",
          limitMinor: 0,
          maxRequests: 1,
          maxAttemptsPerIssue: 1,
        },
      },
      task: { runId: "run", issueId: "ux", attempt: 1, idempotencyKey: "ux-1" },
      request: {
        baseSha,
        stylesheet,
        prompt: "Move checkout",
        maxModelRequests: 3,
      },
      project,
    },
    { store, adapter },
  );
  assert(outcome.attempted && outcome.result.ok);
  const proposal = outcome.result;
  const ledger = await store.transaction("run", (state) => state);
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0].state, "finished");
  assert.equal(ledger.policy?.source, adapter.source);
  assert.deepEqual(ledger.entries[0].receipt?.usage, proposal.usage);
  console.log("Reserved one call", adapter.source, proposal.usage);
  const valid = () => validateChanges(workspace, project, proposal);
  assert(!(await valid()));
  await writeFile(join(root, "approved.diff"), proposal.diff);
  await git("-C", directory, "apply", join(root, "approved.diff"));
  assert(await valid());
  assert(!(await validateChanges(workspace, project)));
  assert(
    !(await validateChanges(workspace, project, {
      ...proposal,
      diff: proposal.diff.replace("100px", "110px"),
    })),
  );
  await git("-C", directory, "add", "--", "style.css");
  assert(await valid());
  console.log(
    "Accepted the exact CSS patch both staged and unstaged. Rejected missing and mismatched edits.",
  );

  for (const file of [
    "test.spec.ts",
    "odd\nname.txt",
    ".env",
    "node_modules/file.js",
  ]) {
    const path = join(directory, file);
    await writeFile(path, "fixture");
    assert(!(await valid()), file);
    await unlink(path);
  }
  const tracked = join(directory, "main.tsx");
  const original = await readFile(tracked);
  await writeFile(tracked, "changed");
  assert(!(await valid()));
  await git("-C", directory, "add", "--", "main.tsx");
  await writeFile(tracked, original);
  assert(!(await valid()));
  await git("-C", directory, "add", "--", "main.tsx");
  assert(await valid());
  await unlink(css);
  await symlink("main.tsx", css);
  assert(!(await valid()));
  console.log(
    "Rejected untracked, ignored, tracked, staged and symlink changes.",
  );
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
