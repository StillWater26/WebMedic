import type { Browser, Page } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Issue } from "../../contracts/index.ts";
import { inspectCentre } from "../../adapters/playwright/hit.ts";

export type Journey = {
  prepare: (page: Page) => Promise<void>;
  selector: string;
  steps: string[];
  success: string;
  viewports: [number, number][];
};
export async function diagnose(
  browser: Browser,
  journey: Journey,
  root = "runs",
) {
  const runId = randomUUID();
  const directory = join(root, runId);
  await mkdir(directory, { recursive: true });
  const issues: Issue[] = [];
  const checks = [];
  for (const [width, height] of journey.viewports) {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: true,
    });
    page.setDefaultTimeout(8000);
    try {
      await journey.prepare(page);
      const result = await inspectCentre(page, journey.selector);
      const route = new URL(page.url()).pathname;
      const path = width + "x" + height + ".png";
      await page.screenshot({ path: join(directory, path) });
      checks.push({ width, height, route, path, ...result });
      if (result.blocked) {
        const id = "UX-" + String(issues.length + 1).padStart(3, "0");
        issues.push(
          Issue.parse({
            id,
            runId,
            source: "ux",
            status: "detected",
            severity: "high",
            title:
              result.receiver + " intercepts the centre of " + journey.selector,
            route,
            viewport: [width, height],
            files: [],
            observed:
              "At (" +
              result.point.x +
              ", " +
              result.point.y +
              ") the browser targets " +
              result.receiver +
              " instead of " +
              journey.selector +
              ".",
            steps: [...journey.steps, "Tap the centre of " + journey.selector],
            requiredChanges: [
              "Adjust spacing or positioning so " +
                result.receiver +
                " stays clear of " +
                journey.selector +
                " at " +
                width +
                " × " +
                height +
                ". Keep both controls usable.",
            ],
            acceptanceCriteria: [
              journey.success,
              "The target or its child receives the centre tap at all tested sizes.",
              "The obstructing control remains usable.",
            ],
            evidence: [
              { kind: "screenshot", path },
              { kind: "metric", path: "checks.json" },
            ],
          }),
        );
      }
    } finally {
      await page.close();
    }
  }
  await writeFile(
    join(directory, "checks.json"),
    JSON.stringify(checks, null, 2),
  );
  await writeFile(
    join(directory, "issues.json"),
    JSON.stringify(issues, null, 2),
  );
  return { directory, checks, issues };
}
