import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  demoProject,
  demoSha,
  prepareWorkspace,
  WorkspaceError,
} from "../packages/workspace/index.ts";
import type { Command } from "../packages/workspace/command.ts";

function fixture() {
  const calls: string[][] = [];
  const roots = new Set<string>();
  const execute: Command = async (tool, args, cwd, signal) => {
    signal.throwIfAborted();
    calls.push([tool, ...args]);
    roots.add(cwd);
    if (args[0] === "clone") await mkdir(join(cwd, "target"));
    if (args.includes("rev-parse")) return demoSha;
    if (args[0] === "port") return "127.0.0.1:31570";
    if (args[0] === "inspect") return "running";
    return "";
  };
  const probe = async () => new Response("ok");
  const removals = () => calls.filter(([, action]) => action === "rm");
  async function assertRemoved() {
    assert.ok(roots.size);
    for (const path of roots)
      await assert.rejects(stat(path), { code: "ENOENT" });
  }
  return { calls, execute, probe, removals, assertRemoved };
}

test("reject unapproved targets and malformed input before running commands", async () => {
  const f = fixture();
  for (const patch of [
    { repo: "https://github.com/StillWater26/WebMedic.git" },
    { repo: "file:///tmp/target" },
    { baseBranch: "--help" },
    { runnerProfile: "custom" },
    { id: "" },
  ]) {
    await assert.rejects(
      prepareWorkspace({ ...demoProject, ...patch }, demoSha, f),
      { stage: "config" },
    );
  }
  await assert.rejects(prepareWorkspace(demoProject, "HEAD", f), {
    stage: "config",
  });
  await assert.rejects(
    prepareWorkspace(demoProject, demoSha, { ...f, timeoutMs: 0 }),
    { stage: "config" },
  );
  assert.equal(f.calls.length, 0);
});

test("pin Git revision, publish loopback only and wait for HTTP 200", async () => {
  const f = fixture();
  let attempts = 0;
  const workspace = await prepareWorkspace(demoProject, demoSha, {
    ...f,
    probe: async (url, init) => {
      assert.equal(url, "http://127.0.0.1:31570/");
      assert.equal(init?.redirect, "manual");
      if (++attempts === 1) throw new TypeError("connection refused");
      return new Response(null, { status: attempts === 2 ? 503 : 200 });
    },
  });
  try {
    assert.equal(attempts, 3);
    assert.equal(workspace.targetUrl, "http://127.0.0.1:31570/");
    assert.ok(f.calls[0].includes(demoProject.repo));
    assert.ok(f.calls[1].includes("--is-ancestor"));
    assert.deepEqual(f.calls[2].slice(-3), ["checkout", "--detach", demoSha]);
    const create = f.calls.find(([, action]) => action === "create")!;
    assert.ok(create.includes("127.0.0.1::5173"));
    assert.ok(
      create.includes(`type=bind,src=${workspace.directory},dst=/app,readonly`),
    );
    assert.ok(create.includes("--read-only"));
    assert.equal(create[create.indexOf("--user") + 1], "node");
    assert.equal(f.removals().length, 0);
  } finally {
    await Promise.all([workspace.cleanup(), workspace.cleanup()]);
    await workspace.cleanup();
  }
  assert.equal(f.removals().length, 1);
  await f.assertRemoved();
});

test("workspaces own independent resources", async () => {
  const f = fixture();
  const a = await prepareWorkspace(demoProject, demoSha, f);
  try {
    const b = await prepareWorkspace(demoProject, demoSha, f);
    try {
      assert.notEqual(a.directory, b.directory);
      await a.cleanup();
      assert.ok((await stat(b.directory)).isDirectory());
    } finally {
      await b.cleanup();
    }
  } finally {
    await a.cleanup();
  }
  assert.notEqual(f.removals()[0].at(-1), f.removals()[1].at(-1));
  await f.assertRemoved();
});

for (const [action, stage, output] of [
  ["clone", "clone", null],
  ["rev-parse", "checkout", "b".repeat(40)],
  ["create", "create", null],
  ["start", "start", null],
  ["port", "start", "0.0.0.0:1234"],
  ["inspect", "ready", "exited"],
] as const) {
  test(`release owned resources on ${action} failure`, async () => {
    const f = fixture();
    const execute: Command = async (...args) => {
      const result = await f.execute(...args);
      if (!args[1].includes(action)) return result;
      if (output === null) throw new Error("simulated failure");
      return output;
    };
    await assert.rejects(
      prepareWorkspace(demoProject, demoSha, { ...f, execute }),
      { stage, code: "failed" },
    );
    assert.equal(
      f.removals().length,
      stage === "clone" || stage === "checkout" ? 0 : 1,
    );
    await f.assertRemoved();
  });
}

test("deadline interrupts a hanging HTTP probe and cleanup gets a fresh signal", async () => {
  const f = fixture();
  await assert.rejects(
    prepareWorkspace(demoProject, demoSha, {
      ...f,
      timeoutMs: 150,
      probe: async (_, init) => {
        await delay(5000, undefined, { signal: init?.signal ?? undefined });
        return new Response();
      },
    }),
    { stage: "ready", code: "timeout" },
  );
  assert.equal(f.removals().length, 1);
  await f.assertRemoved();
});

test("cancellation during startup still cleans up", async () => {
  const controller = new AbortController();
  const f = fixture();
  const execute: Command = async (...args) => {
    const result = await f.execute(...args);
    if (args[1][0] === "start") controller.abort();
    return result;
  };
  await assert.rejects(
    prepareWorkspace(demoProject, demoSha, {
      ...f,
      signal: controller.signal,
      execute,
    }),
    { code: "cancelled" },
  );
  await f.assertRemoved();
});

test("worker can retry a failed container removal", async () => {
  const f = fixture();
  const execute: Command = async (...args) => {
    const result = await f.execute(...args);
    if (args[1][0] === "rm" && f.removals().length === 1)
      throw new Error("Docker unavailable");
    return result;
  };
  const workspace = await prepareWorkspace(demoProject, demoSha, {
    ...f,
    execute,
  });
  await assert.rejects(
    workspace.cleanup(),
    (error) => error instanceof WorkspaceError && error.stage === "cleanup",
  );
  await workspace.cleanup();
  await f.assertRemoved();
});

test("daemon loss during startup reports both errors and releases the clone", async () => {
  const f = fixture();
  const execute: Command = async (...args) => {
    const result = await f.execute(...args);
    if (args[0] === "docker") throw new Error("Docker unavailable");
    return result;
  };
  await assert.rejects(
    prepareWorkspace(demoProject, demoSha, { ...f, execute }),
    (error) => {
      assert.ok(error instanceof WorkspaceError && error.stage === "cleanup");
      assert.ok(error.cause instanceof AggregateError);
      assert.deepEqual(
        error.cause.errors.map((e) => e.stage),
        ["create", "cleanup"],
      );
      return true;
    },
  );
  await f.assertRemoved();
});
