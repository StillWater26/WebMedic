import type { Browser, Page } from "playwright";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { randomUUID } from "node:crypto";
import { Issue, Run } from "../../contracts/index.ts";
import { inspectCentre } from "../../adapters/playwright/hit.ts";

type Viewport = [number, number];
export type Journey = {
  prepare: (page: Page) => Promise<void>;
  selector: string;
  steps: string[];
  success: string;
  viewports: Viewport[];
};

export type DiagnosisOptions = {
  runId: Run["id"];
  root?: string;
  viewports?: Viewport[];
  inspect?: typeof inspectCentre;
};

type Stage =
  "config" | "browser" | "navigation" | "measurement" | "evidence" | "issue";
export class DiagnosisError extends Error {
  readonly stage: Stage;
  readonly viewport?: Viewport;
  constructor(stage: Stage, cause: unknown, viewport?: Viewport) {
    super(`Diagnosis failed during ${stage}`, { cause });
    this.name = "DiagnosisError";
    this.stage = stage;
    this.viewport = viewport;
  }
}

const runIdSchema = Run.shape.id.regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/);
const viewportSchema = Issue.shape.viewport.unwrap().array().min(1);

function configuration(journey: Journey, options: DiagnosisOptions | string) {
  const standalone = typeof options === "string";
  const config = standalone ? { runId: randomUUID(), root: options } : options;
  const runId = runIdSchema.parse(config.runId);
  const viewports = viewportSchema.parse(config.viewports ?? journey.viewports);
  if (
    new Set(viewports.map(([w, h]) => `${w}x${h}`)).size !== viewports.length
  ) {
    throw new Error("Duplicate viewport");
  }
  return {
    runId,
    viewports,
    directory: join(config.root ?? "runs", runId),
    inspect: config.inspect ?? inspectCentre,
    // Multiple worker calls can share a run, even for the same selector and size.
    invocationId: standalone ? undefined : randomUUID(),
  };
}

export async function diagnose(
  browser: Browser,
  journey: Journey,
  options: DiagnosisOptions | string = "runs",
) {
  let stage: Stage = "config";
  let viewport: Viewport | undefined;
  try {
    const { runId, viewports, directory, inspect, invocationId } =
      configuration(journey, options);
    const prefix = invocationId ? "ux-" + invocationId : "";
    stage = "evidence";
    await mkdir(directory, { recursive: true });
    if (!(await lstat(directory)).isDirectory())
      throw new Error("Invalid run directory");
    if (prefix) await mkdir(join(directory, prefix));
    const checksPath = posix.join(prefix, "checks.json");
    const issuesPath = posix.join(prefix, "issues.json");
    const issues: Issue[] = [];
    const checks = [];
    for (viewport of viewports) {
      const [width, height] = viewport;
      stage = "browser";
      const page = await browser.newPage({
        viewport: { width, height },
        hasTouch: true,
      });
      try {
        page.setDefaultTimeout(8000);
        stage = "navigation";
        await journey.prepare(page);
        stage = "measurement";
        const result = await inspect(page, journey.selector);
        const route = new URL(page.url()).pathname;
        stage = "evidence";
        const path = posix.join(prefix, `${width}x${height}.png`);
        await page.screenshot({ path: join(directory, path) });
        checks.push({
          width,
          height,
          route,
          selector: journey.selector,
          path,
          ...result,
        });
        if (result.blocked) {
          stage = "issue";
          const number = String(issues.length + 1).padStart(3, "0");
          const id = invocationId
            ? `UX-${invocationId}-${number}`
            : "UX-" + number;
          issues.push(
            Issue.parse({
              id,
              runId,
              source: "ux",
              status: "detected",
              severity: "high",
              title: `${result.receiver} intercepts the centre of ${journey.selector}`,
              route,
              viewport,
              files: [],
              observed: `At (${result.point.x}, ${result.point.y}) the browser targets ${result.receiver} instead of ${journey.selector}.`,
              steps: [
                ...journey.steps,
                "Tap the centre of " + journey.selector,
              ],
              requiredChanges: [
                `Adjust spacing or positioning so ${result.receiver} stays clear of ${journey.selector} at ${width} × ${height}. Keep both controls usable.`,
              ],
              acceptanceCriteria: [
                journey.success,
                "The target or its child receives the centre tap at all tested sizes.",
                "The obstructing control remains usable.",
              ],
              evidence: [
                { kind: "screenshot", path },
                { kind: "metric", path: checksPath },
              ],
            }),
          );
        }
      } finally {
        await page.close();
      }
    }
    viewport = undefined;
    stage = "evidence";
    await writeFile(
      join(directory, checksPath),
      JSON.stringify(checks, null, 2),
    );
    await writeFile(
      join(directory, issuesPath),
      JSON.stringify(issues, null, 2),
    );
    return { runId, directory, checksPath, issuesPath, checks, issues };
  } catch (cause) {
    throw new DiagnosisError(stage, cause, viewport);
  }
}

export type DiagnosisResult = Awaited<ReturnType<typeof diagnose>>;
