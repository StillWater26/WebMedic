import { gitExecutable } from "../../workspace/tools.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import type { Job } from "../../storage/index.ts";
import type { VerificationResult } from "../../contracts/index.ts";

export const required = [
  "mobile-checkout",
  "mobile-chat",
  "desktop-checkout",
  "desktop-chat",
  "build",
  "tests",
];
export function passed(v: VerificationResult) {
  return (
    required.every((n) => v.checks.filter((c) => c.name === n).length === 1) &&
    v.checks.every((c) => c.result === "pass")
  );
}
export type Transport = {
  base: () => Promise<string>;
  find: (expected?: string) => Promise<string | undefined>;
  push: () => Promise<void>;
  create: () => Promise<string>;
};
function git(cwd: string, args: string[], extra = {}) {
  return execFileSync(
    gitExecutable,
    ["--no-replace-objects", "-c", "core.hooksPath=NUL", ...args],
    {
      cwd,
      encoding: "utf8",
      timeout: 60000,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        ...extra,
      },
    },
  ).trim();
}
export function inspect(j: Job) {
  const cwd = j.cwd!,
    base = j.run.baseSha,
    branch = "webmedic/" + j.run.id;
  const read = (...args: string[]) => git(cwd, args);
  const sha = read("rev-parse", "HEAD");
  if (
    read("branch", "--show-current") !== branch ||
    read("status", "--porcelain") ||
    read("rev-list", "--parents", "-1", sha) !==
      sha + " " + (j.attempts.at(-1)?.baseSha ?? base) ||
    read("diff", "--name-status", base, sha) !== "M\tstyle.css" ||
    !read("ls-tree", sha, "style.css").startsWith("100644 blob ")
  )
    throw Error("Unsafe candidate");
  return sha;
}
// Only numeric layout declarations from the inspected commit can reach the UI.
// Never read a path supplied by a repair agent or forward arbitrary CSS.
export function layoutDiff(j: Job, sha: string) {
  const attempt = j.attempts.at(-1);
  if (!attempt || attempt.candidateSha !== sha || inspect(j) !== sha) return;
  const patch = git(j.cwd!, [
    "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-U0",
    attempt.baseSha, sha, "--", "style.css",
  ]);
  const lines = patch.split("\n").filter(line => /^[+-]/.test(line) && !/^(--- a|\+\+\+ b)\/style\.css$/.test(line));
  if (!lines.length || lines.length > 32 || !lines.every(line =>
    /^[+-][ \t]*(?:bottom|right|left|top|margin(?:-bottom)?|padding(?:-bottom)?|z-index):[ \t]*-?\d{1,4}(?:px|rem|em|%)?;[ \t]*$/.test(line)
  )) return;
  return ["--- a/style.css", "+++ b/style.css", ...lines].join("\n");
}

export async function publish(j: Job, remote: Transport, recover = false) {
  const a = j.attempts.at(-1)!,
    v = j.results.at(-1)!;
  if (
    j.mode !== "live" ||
    !a?.candidateSha ||
    a.branch !== "webmedic/" + j.run.id ||
    j.attempts[0].baseSha !== j.run.baseSha ||
    (a.attempt === 2 && j.attempts[0].candidateSha !== a.baseSha) ||
    a.issueId !== j.issues[0].id ||
    v.issueId !== a.issueId ||
    v.candidateSha !== a.candidateSha ||
    !passed(v) ||
    inspect(j) !== a.candidateSha ||
    (await remote.base()) !== j.run.baseSha
  )
    throw Error("Publication refused");
  if (a.attempt !== j.attempts.length || a.attempt > 2)
    throw Error("Invalid attempt");
  if (a.attempt === 2 && !recover) {
    const prior = j.results[0];
    if (
      !prior.prUrl ||
      prior.gate !== "fail" ||
      prior.candidateSha !== a.baseSha ||
      (await remote.find(a.baseSha)) !== prior.prUrl
    )
      throw Error("Draft changed");
    await remote.push();
  }
  const existing = await remote.find();
  if (existing) return existing;
  if (recover || a.attempt === 2) throw Error("Ambiguous publication");
  await remote.push();
  return (await remote.find()) ?? (await remote.create());
}
export function github(j: Job, token: string): Transport {
  const { baseBranch } = j.project,
    repo = j.project.repo.replace(/\.git$/, ""),
    branch = "webmedic/" + j.run.id,
    sha = j.attempts.at(-1)!.candidateSha!;
  if (
    !token ||
    j.project.repo !== process.env.WEBMEDIC_REPO ||
    !/^https:\/\/github\.com\/[\w-]+\/[\w-]+$/.test(repo) ||
    /\/webmedic$/i.test(repo)
  )
    throw Error("Untrusted remote");
  const slug = repo.slice("https://github.com/".length);
  async function api(path: string, body?: object) {
    const r = await fetch("https://api.github.com/repos/" + slug + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw Error("GitHub failed");
    return r.json();
  }
  const pr = (expected: string) =>
    z.object({
      number: z.int().positive(),
      draft: z.literal(true),
      state: z.literal("open"),
      head: z.object({
        sha: z.literal(expected),
        ref: z.literal(branch),
        repo: z.object({ full_name: z.literal(slug) }),
      }),
      base: z.object({ ref: z.literal(baseBranch) }),
    });
  const url = (x: unknown, expected = sha) =>
    repo + "/pull/" + pr(expected).parse(x).number;
  return {
    async base() {
      return z
        .object({ sha: z.string() })
        .parse(await api("/commits/" + encodeURIComponent(baseBranch))).sha;
    },
    async find(expected = sha) {
      const rows = z
        .array(z.unknown())
        .max(1)
        .parse(
          await api(
            "/pulls?state=all&head=" +
              encodeURIComponent(slug.split("/")[0] + ":" + branch),
          ),
        );
      if (rows.length) return url(rows[0], expected);
    },
    async create() {
      return url(
        await api("/pulls", {
          draft: true,
          head: branch,
          base: baseBranch,
          title: "WebMedic checkout repair",
          body:
            "Mobile chat obstructed Checkout. The candidate changes style.css. Local checkout, chat, build and test checks passed on " +
            sha +
            ". Review required.",
        }),
      );
    },
    async push() {
      // Keep authentication out of candidate-controlled Git configuration.
      const dir = mkdtempSync(join(tmpdir(), "wm-publish-"));
      try {
        git(dir, ["init", "--bare"]);
        git(dir, [
          "fetch",
          "--no-tags",
          "--no-recurse-submodules",
          j.cwd!,
          sha,
        ]);
        git(
          dir,
          [
            "-c",
            "http.followRedirects=false",
            "--config-env=http.extraHeader=WM_AUTH",
            "push",
            repo,
            sha + ":refs/heads/" + branch,
          ],
          {
            WM_AUTH:
              "Authorization: Basic " +
              Buffer.from("x-access-token:" + token).toString("base64"),
          },
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
