import { inspect } from "../../../packages/adapters/github/index.ts";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { z } from "zod";
import { checkout } from "../../../scripts/checkout.ts";
import { budgetStore } from "../../../packages/storage/ledger.ts";
import type { Store } from "../../../packages/storage/index.ts";
import type { Modules } from "./modules.ts";

type Command = (
  tool: "git" | "docker",
  args: string[],
  cwd: string,
  signal: AbortSignal,
) => Promise<string>;
type Workspace = {
  directory: string;
  targetUrl: string;
  baseSha: string;
  cleanup: () => Promise<void>;
};
type Adapter = ((input: unknown) => Promise<unknown>) & { source: "live" };
type Options = {
  adapter?: Adapter;
  freeAccessConfirmed?: boolean;
  command?: Command;
};
type Lane = Pick<Modules, "prepareTarget" | "diagnose" | "repair"> & {
  requiresProvider?: boolean;
};

// Preserve P2's original active handle. A copied workspace cannot pass its ownership check.
export async function person2(db: Store, options: Options = {}): Promise<Lane> {
  const load = (path: string) =>
    import(new URL("../../../packages/" + path + ".ts", import.meta.url).href);
  const workspace = await load("workspace/index");
  if (typeof workspace.prepareTarget === "function") {
    const ux = await load("agents/ux/run"),
      agent = await load("agents/repair/index");
    if (typeof ux.diagnose !== "function" || typeof agent.repair !== "function")
      throw Error("Incomplete v2 lane");
    return {
      prepareTarget: workspace.prepareTarget,
      diagnose: ux.diagnose,
      repair: agent.repair,
    };
  }
  const command: Command =
      options.command ?? (await load("workspace/command")).command,
    ux = await load("agents/ux/index"),
    agent = await load("agents/repair/index");
  if (
    [workspace.prepareWorkspace, command, ux.diagnose, agent.repair].some(
      (fn) => typeof fn !== "function",
    )
  )
    throw Error("Incomplete P2 lane");
  const store = budgetStore(db);
  const adapter =
    options.adapter ?? (await load("adapters/tirion/index")).liveAdapter;
  const approved =
    options.freeAccessConfirmed ??
    process.env.WEBMEDIC_FREE_ACCESS_CONFIRMED === "true";
  const requiresProvider =
    typeof adapter !== "function" || adapter.source !== "live" || !approved;
  const active = new Map<string, { handle: Workspace; checks?: unknown }>();
  return {
    requiresProvider,
    async prepareTarget({ runId, project, baseSha, resumeSha }) {
      if (active.has(runId) || baseSha !== workspace.demoSha)
        throw Error("P2 requires the pinned demo");
      let container = "";
      let containerId: string | undefined;
      const execute: Command = async (tool, args, cwd, signal) => {
        if (tool === "docker" && args[0] === "create" && args[1] === "--name")
          container = args[2];
        const output = await command(tool, args, cwd, signal);
        if (
          tool === "docker" &&
          args[0] === "create" &&
          /^[a-f0-9]{64}$/.test(output)
        )
          containerId = output;
        return output;
      };
      let handle: Workspace;
      if (resumeSha) {
        const job = db.get(runId);
        const saved = job?.attempts.at(-1);
        if (
          !job?.cwd ||
          job.mode !== "live" ||
          job.run.status !== "running" ||
          job.run.baseSha !== baseSha ||
          job.project.repo !== project.repo ||
          !job.containerId ||
          !/^[a-f0-9]{64}$/.test(job.containerId) ||
          saved?.baseSha !== baseSha ||
          saved.issueId !== job.issues[0]?.id ||
          saved.candidateSha !== resumeSha ||
          inspect(job) !== resumeSha
        )
          throw Error("Cannot recover untrusted candidate");
        const cwd = job.cwd;
        containerId = job.containerId;
        const owned = containerId;
        const info = await command(
          "docker",
          [
            "inspect",
            "--type",
            "container",
            "--format",
            "{{json .HostConfig.Mounts}}",
            owned,
          ],
          cwd,
          AbortSignal.timeout(10000),
        );
        const mounts = z
          .array(
            z.object({
              Type: z.literal("bind"),
              Source: z.literal(cwd),
              Target: z.literal("/app"),
              ReadOnly: z.literal(true),
            }),
          )
          .length(1);
        mounts.parse(JSON.parse(info));
        // Verification only. Never issue another workspace repair capability.
        container = owned;
        handle = {
          directory: cwd,
          baseSha,
          targetUrl: "",
          async cleanup() {
            await command(
              "docker",
              ["rm", "--force", "--volumes", owned],
              cwd,
              AbortSignal.timeout(15000),
            );
          },
        };
      } else {
        handle = await workspace.prepareWorkspace(project, baseSha, {
          execute,
        });
      }
      const ownsTarget = () =>
        active.get(runId)?.handle === handle &&
        (/^webmedic-[a-f0-9-]{36}$/.test(container) ||
          container === containerId);
      active.set(runId, { handle });
      return {
        containerId,
        cwd: handle.directory,
        url: handle.targetUrl,
        async close() {
          try {
            await handle.cleanup();
          } finally {
            active.delete(runId);
          }
        },
        async build() {
          if (!ownsTarget()) throw Error("No owned container");
          const signal = AbortSignal.timeout(120000);
          for (const args of [
            ["typescript/bin/tsc", "--noEmit"],
            [
              "vite/bin/vite.js",
              "build",
              "--outDir",
              "/app/node_modules/.webmedic-dist",
            ],
          ]) {
            const [cli, ...flags] = args;
            await execute(
              "docker",
              ["exec", container, "node", "/app/node_modules/" + cli, ...flags],
              handle.directory,
              signal,
            );
          }
        },
        async restart() {
          if (!ownsTarget()) throw Error("No owned container");
          const signal = AbortSignal.timeout(120000);
          const docker = (...args: string[]) =>
            execute("docker", args, handle.directory, signal);
          await docker("restart", container);
          const port = Number(
            /^127\.0\.0\.1:(\d+)$/.exec(
              await docker("port", container, "5173/tcp"),
            )?.[1],
          );
          if (!port || port > 65535) throw Error("Invalid Docker mapping");
          const url = "http://127.0.0.1:" + port + "/";
          while (!signal.aborted) {
            try {
              const res = await fetch(url, {
                redirect: "manual",
                signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
              });
              await res.body?.cancel();
              if (res.status === 200) return url;
            } catch {
              signal.throwIfAborted();
            }
            await sleep(300, undefined, { signal });
          }
          throw Error("Restart timeout");
        },
      };
    },
    async diagnose({ runId, runDir, url }) {
      const entry = active.get(runId);
      if (!entry || entry.handle.targetUrl !== url)
        throw Error("Unknown target");
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH,
      });
      try {
        const result = await ux.diagnose(browser, checkout(url), {
          runId,
          root: dirname(runDir),
        });
        if (
          result.directory !== runDir ||
          result.runId !== runId ||
          !Array.isArray(result.checks) ||
          result.checks.length !== 2
        )
          throw Error("Incomplete diagnosis");
        entry.checks = result.checks;
        return result.issues;
      } finally {
        await browser.close();
      }
    },
    async repair(input) {
      const { issue, project, baseSha, cwd, attempt, runDir } = input,
        runId = issue.runId;
      const j = db.get(runId),
        entry = active.get(runId);
      if (
        !j ||
        !entry?.checks ||
        entry.handle.directory !== cwd ||
        j.runDir !== runDir ||
        j.mode !== "live" ||
        !j.reserved
      )
        throw Error("Unreserved repair");
      const branch = "webmedic/" + runId;
      const identity = { issueId: issue.id, attempt, baseSha, branch };
      if (attempt !== 1 || baseSha !== workspace.demoSha)
        throw Error("P2 cannot safely rebase this attempt");
      const key = runId + "-repair";
      const task = { runId, issueId: issue.id, attempt, idempotencyKey: key };
      if (requiresProvider) {
        const { reserve } = await load("budget/ledger");
        const reason = await reserve(store, task, j.run.budget, "live", false);
        if (reason !== "free_access_unconfirmed" && reason !== "zero_budget")
          throw Error("Unexpected budget decision");
        return {
          attempt: { ...identity, error: "Free access not confirmed" },
          deferred: true,
          requests: 0,
          costMinor: 0,
        };
      }
      const raw = await agent.repair(
        {
          run: j.run,
          project,
          issue,
          task,
          workspace: entry.handle,
          checks: entry.checks,
          runDir,
          // One durable invocation, up to four local model turns for read, edit and completion.
          maxModelRequests: 4,
          findings: input.findings,
        },
        {
          store,
          adapter,
          freeAccessConfirmed: true,
          authorizeCandidate: async (p: { file: string; baseSha: string }) =>
            p.file === "style.css" && p.baseSha === baseSha,
        },
      );
      const r = z
        .object({
          status: z.enum([
            "failed",
            "deferred",
            "needs_review",
            "proposed",
            "candidate",
          ]),
          attempted: z.boolean(),
          applied: z.boolean(),
          candidateSha: z
            .string()
            .regex(/^[a-f0-9]{40}$/)
            .optional(),
          diffPath: z.string().optional(),
          branch: z.string().optional(),
          receipt: z.object({ source: z.literal("live") }).optional(),
        })
        .parse(raw);
      if (r.status === "failed" || r.status === "needs_review")
        throw Error("P2 repair requires reconciliation");
      if (r.status === "candidate") {
        if (
          !r.receipt ||
          !r.applied ||
          !r.attempted ||
          !r.candidateSha ||
          r.branch !== branch + "/" + issue.id + "-1"
        )
          throw Error("Invalid candidate");
        const git = (...args: string[]) =>
          command("git", args, cwd, AbortSignal.timeout(15000));
        if (
          (await git("branch", "--show-current")) !== r.branch ||
          (await git("rev-parse", "HEAD")) !== r.candidateSha
        )
          throw Error("Unexpected local branch");
        await git("branch", "-m", branch);
      } else if (r.candidateSha || r.applied) throw Error("Unexpected patch");
      return {
        attempt: {
          ...identity,
          candidateSha: r.candidateSha,
          diffPath: r.diffPath,
        },
        requests: Number(r.attempted),
        costMinor: null,
        deferred: r.status === "deferred",
      };
    },
  };
}
