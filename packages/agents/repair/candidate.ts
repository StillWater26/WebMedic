import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { validateChanges } from "../../budget/index.ts";
import type { Project } from "../../contracts/index.ts";
import { isActiveWorkspace, type Workspace } from "../../workspace/index.ts";

type Patch = { diff: string; branch: string };
type Git = (...args: string[]) => Promise<string>;

function gitIn(workspace: Workspace, signal: AbortSignal, diff?: string): Git {
  return async (...args) => {
    if (!isActiveWorkspace(workspace)) throw new Error("Inactive target");
    const proc = promisify(execFile)(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=WebMedic",
        "-c",
        "user.email=webmedic@example.invalid",
        ...args,
      ],
      {
        cwd: workspace.directory,
        signal,
        timeout: 10000,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );
    if (args[0] === "apply") {
      proc.child.stdin?.on("error", () => {
        /* Git reports a rejected patch on exit. */
      });
      proc.child.stdin?.end(diff);
    }
    return (await proc).stdout;
  };
}

export async function assertRevision(
  git: Git,
  baseSha: string,
  patch: Patch,
  expectedSha?: string,
) {
  const sha = (await git("rev-parse", "HEAD")).trim();
  if (
    !/^[0-9a-f]{40}$/.test(sha) ||
    sha === baseSha ||
    (expectedSha && sha !== expectedSha) ||
    (await git("symbolic-ref", "--short", "HEAD")).trim() !== patch.branch ||
    (await git("rev-list", "--parents", "-1", "HEAD")).trim() !==
      sha + " " + baseSha ||
    (await git(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      baseSha,
      sha,
      "--",
    )) !== patch.diff ||
    (await git(
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--ignored",
    )) !== "" ||
    (await git("ls-files", "-v", "-z"))
      .split("\0")
      .some((line) => line && !line.startsWith("H "))
  )
    throw new Error("Unexpected candidate revision");
  return sha;
}

async function assertServed(workspace: Workspace, signal: AbortSignal) {
  // This version of the Vite demo serves the complete stylesheet with ?direct.
  const response = await fetch(
    new URL("/style.css?direct", workspace.targetUrl),
    {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    },
  );
  const bytes = Buffer.from(await response.arrayBuffer());
  if (
    !response.ok ||
    !response.headers.get("content-type")?.startsWith("text/css") ||
    !bytes.equals(
      await readFile(join(workspace.directory, "style.css"), { signal }),
    )
  )
    throw new Error("Served CSS differs from checkout");
}

// The worker holds its per-target lock throughout verification and publication.
export async function checkCandidate(
  workspace: Workspace,
  candidate: Patch & { candidateSha: string },
  signal = AbortSignal.timeout(15000),
) {
  if (!/^[0-9a-f]{40}$/.test(candidate.candidateSha))
    throw new Error("Invalid SHA");
  await assertRevision(
    gitIn(workspace, signal),
    workspace.baseSha,
    candidate,
    candidate.candidateSha,
  );
  await assertServed(workspace, signal);
}

export async function materialize(
  workspace: Workspace,
  project: Project,
  patch: Patch,
  signal: AbortSignal,
  commitAuthorized: boolean,
) {
  const git = gitIn(workspace, signal, patch.diff);
  if (
    !(await validateChanges(workspace, project, undefined, signal)) ||
    (await git("rev-parse", "--abbrev-ref", "HEAD")).trim() !== "HEAD"
  )
    throw new Error("Expected clean detached target");
  await git("apply", "--include=style.css", "--whitespace=nowarn", "-");
  const proposal = { diff: patch.diff, files: ["style.css"] };
  if (!(await validateChanges(workspace, project, proposal, signal)))
    throw new Error("Invalid edit");
  await assertServed(workspace, signal);
  if (!commitAuthorized) return;
  await git("switch", "-c", patch.branch);
  if (!(await validateChanges(workspace, project, proposal, signal)))
    throw new Error("Target changed");
  await git(
    "commit",
    "--no-gpg-sign",
    "--only",
    "-m",
    "fix(cart): separate mobile checkout and chat",
    "--",
    "style.css",
  );
  const sha = await assertRevision(git, workspace.baseSha, patch);
  await assertServed(workspace, signal);
  return sha;
}
