import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { demoSha } from "../packages/workspace/index.ts";
import { createOfflineTirionAdapter } from "../packages/adapters/tirion/docker.ts";

const repository = process.argv[2];
assert(repository, "Pass the path to a local webmedic-target-demo checkout");
const stylesheet = execFileSync(
  "git",
  ["show", demoSha + ":style.css"],
  { cwd: realpathSync(repository), encoding: "utf8" },
);
const adapter = createOfflineTirionAdapter(
  process.env.TIRION_BIN ?? join(homedir(), ".local/bin/tirion"),
);
const request = {
  baseSha: demoSha,
  stylesheet,
  prompt:
    "Offline fixture. Move the mobile checkout button above the chat widget in style.css.",
  maxModelRequests: 3,
};
const result = await adapter(request);
console.log(result);
assert(result.ok);
assert.equal(result.source, "fixture");
assert.equal(result.provider, "ollama");
assert.deepEqual(result.files, ["style.css"]);
assert.match(result.diff, /^\+    bottom: 100px;$/m);
assert.equal(result.usage.modelSteps, 2);
const check = await mkdtemp(join(tmpdir(), "webmedic-patch-"));
try {
  await writeFile(join(check, "style.css"), stylesheet);
  execFileSync("git", ["apply", "--check", "-"], {
    cwd: check,
    input: result.diff,
    env: { PATH: process.env.PATH, HOME: check, GIT_CONFIG_NOSYSTEM: "1" },
  });
  console.log("Git accepted the patch against the pinned stylesheet.");
} finally {
  await rm(check, { recursive: true, force: true });
}
