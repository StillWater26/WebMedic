import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  lstat,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { Run } from "../../contracts/index.ts";
import { demoSha } from "../../workspace/index.ts";
import {
  inspectResult,
  metadata,
  type Capture,
  type Failure,
  type TirionResult,
} from "./result.ts";

export type { TirionResult } from "./result.ts";
export const tirionRequest = z.object({
  baseSha: Run.shape.baseSha.refine((sha) => sha === demoSha),
  stylesheet: z
    .string()
    .min(1)
    .max(65536)
    .regex(/^[^\0]+$/),
  prompt: z.string().trim().min(1).max(32768),
  maxModelRequests: z.int().min(1).max(5),
  timeoutMs: z.int().positive().max(120000).default(120000),
  signal: z.instanceof(AbortSignal).optional(),
});

export type TirionRequest = z.input<typeof tirionRequest>;
export type TirionAdapter = (request: TirionRequest) => Promise<TirionResult>;

export class RuntimeCleanupError extends Error {}

// The worker injects a trusted, isolated runtime. No host CLI fallback.
export type Runtime = {
  source: TirionResult["source"];
  execute: (
    directory: string,
    args: string[],
    prompt: string,
    signal: AbortSignal,
  ) => Promise<Capture>;
};

export async function collectChanges(
  root: string,
  directory: string,
  signal: AbortSignal,
) {
  const files = await readdir(directory);
  if (files.length !== 1 || files[0] !== "style.css")
    throw new Error("Unexpected paths");
  const path = join(directory, "style.css");
  const stat = await lstat(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 65536 ||
    stat.mode & 0o111
  )
    throw new Error("Unexpected file");
  const content = new TextDecoder("utf-8", { fatal: true }).decode(
    await readFile(path, { signal }),
  );
  if (content.includes("\0")) throw new Error("Binary change");
  // The comparison runs outside both WebMedic and the target Git checkout.
  try {
    await promisify(execFile)(
      "git",
      [
        "diff",
        "--no-index",
        "--no-prefix",
        "--no-ext-diff",
        "--no-textconv",
        "--",
        "a/style.css",
        "b/style.css",
      ],
      {
        cwd: root,
        signal,
        env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
      },
    );
    return { files: [], diff: "" };
  } catch (error) {
    // git diff --no-index exits 1 when it finds a difference.
    const result = error as { code?: number; stdout?: string };
    if (
      result.code !== 1 ||
      !result.stdout?.startsWith("diff --git a/style.css b/style.css\n")
    )
      throw error;
    return { files, diff: result.stdout };
  }
}

// Bind provenance before dispatch so the worker can check access before any call.
export type IdentifiedAdapter = TirionAdapter & {
  readonly source: TirionResult["source"];
};

export function createTirionAdapter(runtime: Runtime): IdentifiedAdapter {
  const { source } = runtime;
  const execute = runtime.execute.bind(runtime);
  const invoke: TirionAdapter = async (request) => {
    const meta = metadata(source);
    const fail = (error: Failure): TirionResult => ({
      ...meta,
      ok: false,
      error,
    });
    const parsed = tirionRequest.safeParse(request);
    if (!parsed.success) return fail("invalid_input");
    const {
      prompt,
      stylesheet,
      timeoutMs,
      maxModelRequests,
      signal: cancel,
    } = parsed.data;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = cancel ? AbortSignal.any([cancel, deadline]) : deadline;
    let root: string | undefined;
    let stage: Failure = "execution";
    let outcome: TirionResult;
    try {
      signal.throwIfAborted();
      root = await mkdtemp(join(tmpdir(), "webmedic-tirion-"));
      const directory = join(root, "b");
      for (const name of ["a", "b"]) {
        await mkdir(join(root, name));
        await writeFile(join(root, name, "style.css"), stylesheet, { signal });
      }
      const args = [
        "--cd",
        "/target",
        "--mode",
        "build",
        "--prompt",
        "-",
        "--format",
        "result-json",
        "--ephemeral",
        "--access",
        "workspace",
        "--shell-sandbox",
        "required",
        "--allow-tool",
        "read_slice",
        "--allow-tool",
        "apply_patch",
        "--prompt-permission-mode",
        "fail-on-ask",
        "--no-subagents",
        "--no-memory-auto-save",
        "--max-model-requests",
        String(maxModelRequests),
        "--timeout",
        String(Math.ceil(timeoutMs / 1000)),
      ];
      const capture = await execute(directory, args, prompt, signal);
      const failure = inspectResult(meta, capture);
      signal.throwIfAborted();
      stage = "invalid_change";
      outcome = failure
        ? fail(failure)
        : {
            ...meta,
            ok: true,
            ...(await collectChanges(root, directory, signal)),
          };
    } catch (error) {
      outcome = fail(error instanceof RuntimeCleanupError ? "cleanup" : stage);
    }
    if (root) {
      try {
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        return fail("cleanup");
      }
    }
    // A leaked runtime needs attention even if cancellation triggered cleanup.
    if (!outcome.ok && outcome.error === "cleanup") return outcome;
    if (signal.aborted)
      return fail(signal.reason === deadline.reason ? "timeout" : "cancelled");
    return outcome;
  };
  return Object.freeze(Object.assign(invoke, { source }));
}

export function createMockTirionAdapter(
  replacement?: string,
): IdentifiedAdapter {
  return createTirionAdapter({
    source: "mock",
    async execute(directory) {
      if (replacement !== undefined)
        await writeFile(join(directory, "style.css"), replacement);
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({
          schema_version: 1,
          exit_code: 0,
          outcome: { status: "completed" },
          tools: { errors: 0, denials: 0 },
          sandbox_degraded: false,
          approval_bypass: false,
        }),
      };
    },
  });
}

// The worker may opt in only to a pre-provisioned, network-disabled Ollama
// container. No host API keys, paid provider fallback, pull or auto-start.
export function localConfig(env: NodeJS.ProcessEnv) {
  const binary = env.TIRION_BIN;
  const model = env.WEBMEDIC_OLLAMA_MODEL;
  if (env.WEBMEDIC_FREE_ACCESS_CONFIRMED !== "true" ||
      !binary?.startsWith("/") || binary.includes(",") ||
      !model || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,70}:[a-zA-Z0-9_.-]{1,40}$/.test(model) ||
      /cloud|fixture/i.test(model)) return;
  return {binary, model};
}

const local = localConfig(process.env);
export const liveAdapter = local && process.platform === "linux"
  ? createTirionAdapter({
      source: "live",
      async execute(...args) {
        const { dockerRuntime } = await import("./docker.ts");
        return dockerRuntime(local.binary, local.model).execute(...args);
      },
    })
  : undefined;
