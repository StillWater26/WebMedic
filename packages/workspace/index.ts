import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Project, Run } from "../contracts/index.ts";
import { command, type Command } from "./command.ts";

const approvedRepo = "https://github.com/StillWater26/webmedic-target-demo.git";
export const demoProject: Project = {
  id: "field-notes-store",
  repo: approvedRepo,
  baseBranch: "main",
  routes: ["/cart"],
  runnerProfile: "vite-react",
  allowedPaths: ["style.css"],
};
export const demoSha = "3e15b0f41971ee5543695488b8e8215cdde49f28";

type Stage =
  | "config"
  | "prepare"
  | "clone"
  | "checkout"
  | "create"
  | "start"
  | "ready"
  | "cleanup";
export class WorkspaceError extends Error {
  readonly stage: Stage;
  readonly code: "failed" | "timeout" | "cancelled";
  constructor(
    stage: Stage,
    cause: unknown,
    code: WorkspaceError["code"] = "failed",
  ) {
    super(`Workspace ${stage}: ${code}`, { cause });
    this.name = "WorkspaceError";
    this.stage = stage;
    this.code = code;
  }
}

export type Workspace = {
  readonly directory: string;
  readonly baseSha: string;
  readonly targetUrl: string;
  cleanup(): Promise<void>;
};

// A plain object containing a path is never authorization to edit a checkout.
const active = new WeakSet<Workspace>();
export function isActiveWorkspace(workspace: Workspace) {
  return active.has(workspace);
}

type Options = {
  timeoutMs?: number;
  signal?: AbortSignal;
  execute?: Command;
  probe?: typeof fetch;
};

function containerArgs(name: string, directory: string) {
  return [
    "create",
    "--name",
    name,
    "--init",
    "--user",
    "node",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--pids-limit=128",
    "--memory=768m",
    "--mount",
    `type=bind,src=${directory},dst=/app,readonly`,
    "--tmpfs",
    "/app/.git:ro",
    "--tmpfs",
    "/app/node_modules:rw,exec,uid=1000,gid=1000,size=256m",
    "--tmpfs",
    "/tmp:rw,size=128m",
    "--env",
    "HOME=/tmp",
    "--workdir",
    "/app",
    "--publish",
    "127.0.0.1::5173",
    "node:24.24.0-bookworm-slim",
    "sh",
    "-ec",
    "npm ci --no-audit --no-fund && exec npm run dev -- --host 0.0.0.0 --port 5173",
  ];
}

async function waitForTarget(
  url: string,
  running: () => Promise<string>,
  signal: AbortSignal,
  probe: typeof fetch,
) {
  for (;;) {
    signal.throwIfAborted();
    if ((await running()) !== "running")
      throw new Error("Target exited before HTTP readiness");
    try {
      const response = await probe(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
        redirect: "manual",
      });
      await response.body?.cancel();
      if (response.status === 200) return;
    } catch (error) {
      signal.throwIfAborted();
      // The port is published before npm has installed the dependencies.
      if (!(
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "TimeoutError")
      ))
        throw error;
    }
    await delay(250, undefined, { signal });
  }
}

export async function prepareWorkspace(
  project: Project,
  baseSha: Run["baseSha"],
  options: Options = {},
): Promise<Workspace> {
  const { timeoutMs = 120_000, execute = command, probe = fetch } = options;
  let stage: Stage = "config";
  let root: string | undefined;
  let handle: Workspace | undefined;
  let mayHaveContainer = false;
  const name = "webmedic-" + randomUUID();
  let cleanupTask: Promise<void> | undefined;
  async function dispose() {
    if (handle) active.delete(handle);
    if (!root) return;
    try {
      if (mayHaveContainer) {
        try {
          await execute(
            "docker",
            ["rm", "--force", "--volumes", name],
            root,
            AbortSignal.timeout(15_000),
          );
        } catch (error) {
          if (!(
            error instanceof Error &&
            error.message.includes("No such container: " + name)
          ))
            throw error;
        }
        mayHaveContainer = false;
      }
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    } catch (cause) {
      cleanupTask = undefined;
      throw new WorkspaceError("cleanup", cause);
    }
  }
  const cleanup = () => (cleanupTask ??= dispose());
  let deadline: AbortSignal | undefined;
  try {
    const config = Project.parse(project);
    const sha = Run.shape.baseSha.regex(/^[0-9a-f]{40}$/).parse(baseSha);
    if (
      config.repo !== approvedRepo ||
      config.baseBranch !== "main" ||
      config.runnerProfile !== "vite-react" ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 2_147_483_647
    ) {
      throw new Error("Unsupported target, branch, runner profile or timeout");
    }
    deadline = AbortSignal.timeout(timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([deadline, options.signal])
      : deadline;
    stage = "prepare";
    signal.throwIfAborted();
    const cwd = await mkdtemp(join(tmpdir(), "webmedic-"));
    root = cwd;
    const directory = join(cwd, "target");
    const git = (...args: string[]) => execute("git", args, cwd, signal);
    const docker = (...args: string[]) => execute("docker", args, cwd, signal);

    stage = "clone";
    await git(
      "clone",
      "--no-checkout",
      "--single-branch",
      "--branch",
      config.baseBranch,
      "--",
      config.repo,
      directory,
    );
    stage = "checkout";
    await git(
      "-C",
      directory,
      "merge-base",
      "--is-ancestor",
      sha,
      "refs/remotes/origin/" + config.baseBranch,
    );
    await git("-C", directory, "checkout", "--detach", sha);
    if ((await git("-C", directory, "rev-parse", "HEAD")) !== sha)
      throw new Error("Unexpected checkout revision");

    stage = "create";
    // Mount targets must already exist on a read-only checkout.
    await mkdir(join(directory, "node_modules"));
    mayHaveContainer = true; // Also clean up a partially successful create.
    await docker(...containerArgs(name, directory));
    stage = "start";
    await docker("start", name);
    const mapping = await docker("port", name, "5173/tcp");
    const port = Number(/^127\.0\.0\.1:(\d{1,5})$/.exec(mapping)?.[1]);
    if (!port || port > 65535) throw new Error("Invalid loopback port mapping");
    const targetUrl = `http://127.0.0.1:${port}/`;
    stage = "ready";
    await waitForTarget(
      targetUrl,
      () => docker("inspect", "--format", "{{.State.Status}}", name),
      signal,
      probe,
    );
    signal.throwIfAborted();
    handle = Object.freeze({ directory, baseSha: sha, targetUrl, cleanup });
    active.add(handle);
    return handle;
  } catch (cause) {
    const failure = new WorkspaceError(
      stage,
      cause,
      deadline?.aborted
        ? "timeout"
        : options.signal?.aborted
          ? "cancelled"
          : "failed",
    );
    try {
      await cleanup();
    } catch (error) {
      // No handle will be returned to retry cleanup. Even if the daemon
      // is unreachable, release the private clone and identify the container.
      const errors = [failure, error];
      if (root && mayHaveContainer) {
        await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(
          (cause) => errors.push(cause),
        );
      }
      throw new WorkspaceError(
        "cleanup",
        new AggregateError(errors, `Inspect ${name} and ${root}`),
      );
    }
    throw failure;
  }
}
