import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Project } from "../contracts/index.ts";
import { demoProject, demoSha, type Workspace } from "../workspace/index.ts";
import { collectChanges, type TirionResult } from "../adapters/tirion/index.ts";

export function approvedProject(project: Project) {
  const p = Project.safeParse(project).data;
  return (
    !!p &&
    p.repo === demoProject.repo &&
    p.baseBranch === demoProject.baseBranch &&
    p.runnerProfile === demoProject.runnerProfile &&
    p.allowedPaths.length === 1 &&
    p.allowedPaths[0] === "style.css"
  );
}

// Keep full, NUL-delimited Git output. Truncation or trimming could conceal
// another path or erase the distinction between staged and unstaged changes.
function git(cwd: string, signal: AbortSignal, ...args: string[]) {
  return promisify(execFile)("git", ["--no-optional-locks", ...args], {
    cwd,
    signal,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
  }).then(({ stdout }) => stdout);
}

type Proposal = Pick<Extract<TirionResult, { ok: true }>, "files" | "diff">;
function scoped({ files, diff }: Proposal) {
  return (
    Array.isArray(files) &&
    files.length === 1 &&
    files[0] === "style.css" &&
    typeof diff === "string" &&
    Buffer.byteLength(diff) <= 512 * 1024 &&
    /^diff --git a\/style\.css b\/style\.css\nindex [a-f0-9]+\.\.[a-f0-9]+ 100644\n--- a\/style\.css\n\+\+\+ b\/style\.css\n@@ /.test(
      diff,
    )
  );
}

// Reproduce only the permitted edit in private scratch space. Extra hunks for
// other paths, mode changes, trailing instructions and false file lists cannot
// match the canonical Git diff. No patch is applied to the worker's checkout.
export async function validateProposal(
  proposal: Proposal,
  stylesheet: string,
  signal: AbortSignal,
) {
  if (!scoped(proposal)) return false;
  const root = await mkdtemp(join(tmpdir(), "webmedic-budget-"));
  try {
    for (const name of ["a", "b"]) {
      await mkdir(join(root, name));
      await writeFile(join(root, name, "style.css"), stylesheet, { signal });
    }
    const directory = join(root, "b");
    await writeFile(join(root, "proposal.diff"), proposal.diff, { signal });
    await git(
      directory,
      signal,
      "apply",
      "--no-index",
      "--include=style.css",
      "--whitespace=nowarn",
      "../proposal.diff",
    );
    const actual = await collectChanges(root, directory, signal);
    return actual.diff === proposal.diff;
  } catch {
    return false;
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

// M5 calls this first without a patch (clean base), then with the authorized
// proposal after materialization, immediately before candidate creation.
export async function validateChanges(
  workspace: Pick<Workspace, "directory" | "baseSha">,
  project: Project,
  proposal?: Proposal,
  signal = AbortSignal.timeout(10000),
) {
  const { directory, baseSha } = workspace;
  if (
    !approvedProject(project) ||
    baseSha !== demoSha ||
    (proposal !== undefined && !scoped(proposal))
  )
    return false;
  const inspect = (...args: string[]) => git(directory, signal, ...args);
  try {
    if (
      !(await lstat(join(directory, ".git"))).isDirectory() ||
      (await inspect("rev-parse", "HEAD")) !== demoSha + "\n"
    )
      return false;
    const file = await lstat(join(directory, "style.css"));
    if (
      !file.isFile() ||
      file.nlink !== 1 ||
      file.size > 65536 ||
      file.mode & 0o111
    )
      return false;
    const flags = await inspect("ls-files", "-v", "-z");
    if (flags.split("\0").some((line) => line && !line.startsWith("H ")))
      return false;
    const status = await inspect(
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      "--ignored",
    );
    if (!proposal) return status === "";
    if (status !== " M style.css\0" && status !== "M  style.css\0")
      return false;
    const diff = await inspect(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "HEAD",
      "--",
    );
    return diff === proposal.diff;
  } catch {
    return false;
  }
}
