import assert from "node:assert/strict";
import {
  mkdir,
  readFile,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  createTirionAdapter,
  localConfig,
  RuntimeCleanupError,
  createMockTirionAdapter,
  type Runtime,
} from "../packages/adapters/tirion/index.ts";
import { isolatedProvider, createOfflineTirionAdapter } from "../packages/adapters/tirion/docker.ts";
import { demoSha } from "../packages/workspace/index.ts";

const request = {
  baseSha: demoSha,
  stylesheet: "body { color: red; }\n",
  prompt: "Change color. $(echo secret)",
  maxModelRequests: 2,
};
const completed = {
  schema_version: 1,
  exit_code: 0,
  outcome: { status: "completed" },
  sandbox_degraded: false,
  approval_bypass: false,
  provider: "ollama",
  model_steps: 2,
  tools: { errors: 0, denials: 0 },
  usage: {
    session: {
      input_tokens: 40,
      output_tokens: 4,
      provider_request_attempts: 4,
      estimated_usd_micros: 0,
    },
  },
  final_text: "secret",
};
function capture(fields: object = {}, exitCode = 0, stderr = "secret") {
  return {
    stdout: JSON.stringify({ ...completed, ...fields }),
    exitCode,
    stderr,
  };
}
function fixture(execute: Runtime["execute"]) {
  return createTirionAdapter({ source: "fixture", execute });
}

test("Tirion uses a private copy, sends instructions separately and returns a Git patch", async () => {
  let root = "";
  const adapter = fixture(async (directory, args, prompt, signal) => {
    root = dirname(directory);
    assert.equal(
      await readFile(join(directory, "style.css"), "utf8"),
      request.stylesheet,
    );
    assert.equal(prompt, request.prompt);
    assert(!args.join(" ").includes("secret"));
    assert.equal(args[args.indexOf("--prompt") + 1], "-");
    assert.equal(args[args.indexOf("--cd") + 1], "/target");
    assert.equal(args[args.indexOf("--max-model-requests") + 1], "2");
    assert.equal(args[args.indexOf("--timeout") + 1], "120");
    assert.deepEqual(
      args.flatMap((arg, i) => (arg === "--allow-tool" ? [args[i + 1]] : [])),
      ["read_slice", "apply_patch"],
    );
    assert(!signal.aborted);
    await writeFile(join(directory, "style.css"), "body { color: blue; }\n");
    return capture();
  });
  const result = await adapter(request);
  assert(result.ok);
  assert.equal(result.source, "fixture");
  assert.equal(result.provider, "ollama");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.usage, {
    inputTokens: 40,
    outputTokens: 4,
    modelSteps: 2,
    providerRequestAttempts: 4,
    estimatedUsdMicros: 0,
  });
  assert.deepEqual(result.files, ["style.css"]);
  assert.match(result.diff, /--- a\/style.css\n\+\+\+ b\/style.css/);
  assert.match(
    result.diff,
    /-body \{ color: red; \}\n\+body \{ color: blue; \}\n$/,
  );
  assert(!JSON.stringify(result).includes("secret"));
  await assert.rejects(stat(root), { code: "ENOENT" });
});

test("mock returns a deterministic diff or an explicit no-op with unknown usage", async () => {
  const result = await createMockTirionAdapter()(request);
  assert(result.ok);
  assert.equal(result.source, "mock");
  assert.deepEqual(result.files, []);
  assert.equal(result.diff, "");
  assert.equal(result.provider, null);
  assert(Object.values(result.usage).every((value) => value === null));
  const edited = await createMockTirionAdapter("body {}\n")(request);
  assert(edited.ok);
  assert.match(edited.diff, /\+body \{\}/);
});

test("invalid targets, prompt and execution limits fail before invoking the CLI", async () => {
  let calls = 0;
  const adapter = fixture(async () => {
    calls++;
    return capture();
  });
  for (const patch of [
    { baseSha: "HEAD" },
    { prompt: " " },
    { timeoutMs: 0 },
    { timeoutMs: 120001 },
    { maxModelRequests: 0 },
    { maxModelRequests: 6 },
    { maxModelRequests: 1.5 },
  ]) {
    assert.partialDeepStrictEqual(await adapter({ ...request, ...patch }), {
      ok: false,
      error: "invalid_input",
    });
  }
  assert.partialDeepStrictEqual(
    await adapter({ ...request, signal: AbortSignal.abort() }),
    { ok: false, error: "cancelled" },
  );
  assert.equal(calls, 0);
  const offline = createOfflineTirionAdapter("/missing");
  assert.partialDeepStrictEqual(await offline(request), {
    ok: false,
    error: "execution",
    source: "fixture",
  });
});

test("failed turns retain reported usage and redact CLI and provider errors", async () => {
  const result = await fixture(async () =>
    capture(
      {
        outcome: { status: "failed" },
        exit_code: 1,
        error: "401 invalid API key secret",
        provider: "secret",
      },
      1,
    ),
  )(request);
  assert(!result.ok);
  assert.equal(result.error, "authentication");
  assert.equal(result.exitCode, 1);
  assert.equal(result.provider, null);
  assert.equal(result.usage.inputTokens, 40);
  assert(!JSON.stringify(result).includes("secret"));
  const thrown = await fixture(async () => {
    throw new Error("secret");
  })(request);
  assert.partialDeepStrictEqual(thrown, {
    ok: false,
    error: "execution",
    exitCode: null,
  });
  assert(!JSON.stringify(thrown).includes("secret"));
});

test("reject inconsistent, malformed, degraded or unsuccessful CLI outcomes", async () => {
  for (const [response, error] of [
    [
      { stdout: "", stderr: "unauthorized secret", exitCode: 1 },
      "authentication",
    ],
    [{ stdout: "not JSON", stderr: "", exitCode: 0 }, "invalid_result"],
    [capture({ schema_version: 2 }), "invalid_result"],
    [capture({ exit_code: 1 }), "invalid_result"],
    [capture({ usage: { session: { input_tokens: -5 } } }), "invalid_result"],
    [capture({ approval_bypass: true }), "restricted"],
    [capture({ sandbox_degraded: true }), "restricted"],
    [capture({ tools: { denials: 1, errors: 0 } }), "restricted"],
    [capture({}, 1), "execution"],
    [capture({}, 143), "timeout"],
    [capture({}, 130), "cancelled"],
  ] as const) {
    const result = await fixture(async () => response)(request);
    assert.partialDeepStrictEqual(result, { ok: false, error });
    assert(!("diff" in result));
  }
});

test("reject hidden additions, directories, deletions, symlinks, oversized and binary changes", async () => {
  for (const edit of [
    (dir: string) => writeFile(join(dir, ".env"), "secret"),
    (dir: string) => mkdir(join(dir, "tests")),
    (dir: string) => unlink(join(dir, "style.css")),
    async (dir: string) => {
      await unlink(join(dir, "style.css"));
      await symlink("../a/style.css", join(dir, "style.css"));
    },
    (dir: string) => writeFile(join(dir, "style.css"), "x".repeat(65537)),
    (dir: string) => writeFile(join(dir, "style.css"), "x\0"),
  ]) {
    const result = await fixture(async (dir) => {
      await edit(dir);
      return capture();
    })(request);
    assert.partialDeepStrictEqual(result, {
      ok: false,
      error: "invalid_change",
    });
    assert(!("diff" in result));
  }
});

test("abort and deadline stop the injected runtime and remove the temporary directory", async () => {
  for (const error of ["cancelled", "timeout"]) {
    let root = "";
    const controller = new AbortController();
    const adapter = fixture(async (dir, _args, _prompt, signal) => {
      root = dirname(dir);
      if (error === "cancelled") controller.abort();
      await delay(2000, undefined, { signal });
      return capture();
    });
    const result = await adapter({
      ...request,
      signal: controller.signal,
      timeoutMs: 200,
    });
    assert.partialDeepStrictEqual(result, { ok: false, error });
    assert(root);
    await assert.rejects(stat(root), { code: "ENOENT" });
  }
});

test("runtime cleanup failure takes priority over cancellation", async () => {
  const controller = new AbortController();
  const adapter = fixture(async () => {
    controller.abort();
    throw new RuntimeCleanupError("private details");
  });
  const result = await adapter({ ...request, signal: controller.signal });
  assert.partialDeepStrictEqual(result, { ok: false, error: "cleanup" });
  assert(!JSON.stringify(result).includes("private details"));
});

test("local provider needs explicit confirmation and a local model tag", () => {
  const env = {TIRION_BIN:"/opt/tirion", WEBMEDIC_OLLAMA_MODEL:"local:7b"};
  assert.equal(localConfig(env), undefined);
  const approved = {...env, WEBMEDIC_FREE_ACCESS_CONFIRMED:"true"};
  assert.equal(localConfig(approved)?.model, "local:7b");
  for (const model of ["foo:cloud", "fixture:latest", "https://example.com", "--help", ""])
    assert.equal(localConfig({...approved, WEBMEDIC_OLLAMA_MODEL:model}), undefined);
});

test("provider must have no external route and be pinned by container ID", () => {
  const id = "a".repeat(64);
  const valid = id + " true none ollama/ollama:latest";
  assert.equal(isolatedProvider(valid), id);
  for (const bad of ["host", "bridge", "default", "container:other"])
    assert.throws(() => isolatedProvider(valid.replace("none", bad)));
  assert.throws(() => isolatedProvider(valid.replace("true", "false")));
  assert.throws(() => isolatedProvider(valid.replace("ollama/ollama", "other")));
});
