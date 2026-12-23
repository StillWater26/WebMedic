import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Project } from "../../../packages/contracts/index.ts";
import { Store } from "../../../packages/storage/index.ts";
const env = process.env;
export const fixture =
  process.argv.includes("--fixture") || env.WEBMEDIC_MODE === "fixture";
export const root = resolve(env.WEBMEDIC_RUNS || "runs");
export function openStore() {
  return new Store(env.WEBMEDIC_DB || "data/webmedic.sqlite");
}
export async function pin() {
  const repo = fixture ? "fixture" : env.WEBMEDIC_REPO || "",
    baseBranch = fixture ? "main" : env.WEBMEDIC_BRANCH || "main";
  const project = Project.parse({
    id: "field-notes-store",
    repo,
    baseBranch,
    routes: ["/cart"],
    allowedPaths: ["style.css"],
    runnerProfile: "vite-react",
  });
  if (fixture) return { project, baseSha: "a".repeat(40) };
  if (
    !/^https:\/\/github\.com\/[\w-]+\/[\w-]+$/.test(
      repo.replace(/\.git$/, ""),
    ) ||
    /\/webmedic(?:\.git)?$/i.test(repo) ||
    !/^\w[\w/-]*$/.test(baseBranch)
  )
    throw Error("Invalid demo");
  const { stdout } = await promisify(execFile)(
    "git",
    [
      "-c",
      "credential.helper=",
      "ls-remote",
      "--exit-code",
      repo,
      "refs/heads/" + baseBranch,
    ],
    { timeout: 15000, env: { ...env, GIT_TERMINAL_PROMPT: "0" } },
  );
  const baseSha = stdout.split("\t")[0];
  if (!/^[a-f0-9]{40}$/.test(baseSha)) throw Error("No base");
  return { project, baseSha };
}
