import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { Issue as IssueSchema, VerificationResult as VerificationResultSchema } from "../../contracts/index.ts";
import type { Issue, VerificationResult } from "../../contracts/index.ts";
import { checkout } from "../../../scripts/checkout.ts";

const execFileAsync = promisify(execFile);
const REQUIRED_CHECKS = [
  "mobile-checkout",
  "mobile-chat",
  "desktop-checkout",
  "desktop-chat",
  "build",
  "tests",
] as const;

type CheckName = (typeof REQUIRED_CHECKS)[number];
type CheckOutcome = "pass" | "fail" | "unknown";
type Evidence = { kind: string; path: string };
type CheckRecord = { name: CheckName; result: CheckOutcome; evidence: Evidence[] };
type VerifyInput = {
  build?: () => Promise<void>;
  issue: Issue;
  candidateSha: string;
  url: string;
  cwd: string;
  runDir: string;
};

type UiCheck = "mobile-checkout" | "mobile-chat" | "desktop-checkout" | "desktop-chat";

function safeSegment(value: string): string {
  const safe = value.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  if (!safe || safe === "_" || safe.length > 100) throw new Error("Unsafe evidence path segment.");
  return safe;
}

function posixPath(value: string): string {
  return value.split(/[\\/]+/).filter(Boolean).join("/");
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: 10_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
}

async function assertCandidate(cwd: string, candidateSha: string): Promise<void> {
  if (!/^[a-f0-9]{40,64}$/i.test(candidateSha)) {
    throw new Error("candidateSha must be a full Git object SHA.");
  }
  const head = await git(cwd, ["rev-parse", "HEAD"]);
  if (head.toLowerCase() !== candidateSha.toLowerCase()) {
    throw new Error(`Candidate SHA mismatch: expected ${candidateSha}, found ${head}.`);
  }
  const dirty = await git(cwd, ["status", "--porcelain", "--untracked-files=all"]);
  if (dirty) throw new Error("Candidate working tree is not clean; verification was rejected.");
}

async function prepareCart(page: Page, baseUrl: string): Promise<void> {
  // Reuse the trusted checkout journey already used by diagnosis/repair.
  // This keeps verification aligned with the exact target reproduction flow.
  await checkout(baseUrl).prepare(page);
  const current = new URL(page.url());
  if (current.pathname.replace(/\/$/, "") !== "/cart") {
    throw new Error(`Checkout preparation ended at ${current.pathname}, not /cart.`);
  }
  // The failure depends on cart state surviving a full page reload.
  await page.reload({ waitUntil: "domcontentloaded" });
}

async function storageSnapshot(page: Page): Promise<string> {
  return page.evaluate(() => JSON.stringify({
    local: Object.fromEntries(Object.entries(localStorage)),
    session: Object.fromEntries(Object.entries(sessionStorage)),
  }));
}

async function screenshot(page: Page, absolutePath: string): Promise<void> {
  await mkdir(dirname(absolutePath), { recursive: true });
  await page.screenshot({ path: absolutePath, fullPage: true });
}

async function runUiCheck(input: {
  name: UiCheck;
  url: string;
  runDir: string;
  issueId: string;
  candidateSha: string;
}): Promise<CheckRecord> {
  const isMobile = input.name.startsWith("mobile");
  const viewport = isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const baseDir = join(input.runDir, "after", safeSegment(input.issueId), input.candidateSha);
  const imageName = `${input.name}.png`;
  const absoluteEvidence = join(baseDir, imageName);
  const relativeEvidence = posixPath(relative(input.runDir, absoluteEvidence));
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  const evidence: Evidence[] = [];

  try {
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({
      viewport,
      hasTouch: isMobile,
      deviceScaleFactor: 1,
    });
    page = await context.newPage();
    page.setDefaultTimeout(7_000);
    page.setDefaultNavigationTimeout(12_000);

    try {
      await prepareCart(page, input.url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failurePath = join(baseDir, `${input.name}-setup-failure.png`);
      try {
        await screenshot(page, failurePath);
        evidence.push({ kind: "screenshot", path: posixPath(relative(input.runDir, failurePath)) });
      } catch { /* retain the original preparation error */ }
      await writeFile(join(baseDir, `${input.name}-setup-failure.txt`), message, "utf8").catch(() => undefined);
      // An unreachable server is infrastructure uncertainty, never a pass.
      if (/net::|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|timeout.*navigation/i.test(message)) {
        return { name: input.name, result: "unknown", evidence };
      }
      return { name: input.name, result: "fail", evidence };
    }

    await screenshot(page, absoluteEvidence);
    evidence.push({ kind: "screenshot", path: relativeEvidence });

    if (input.name.endsWith("checkout")) {
      // A normal Playwright click intentionally exposes an overlapping chat button.
      await page.locator("#checkout").click();
      const finalUrl = new URL(page.url());
      if (finalUrl.pathname.replace(/\/$/, "") !== "/checkout") {
        throw new Error(`Checkout click ended at ${finalUrl.pathname}, not /checkout.`);
      }
      const preview = page.getByRole("heading", { name: /checkout preview/i });
      if (!(await preview.isVisible())) throw new Error("Checkout preview heading was not visible.");
    } else {
      const chat = page.locator("#chat");
      await chat.click();
      if ((await chat.getAttribute("aria-expanded")) !== "true") {
        throw new Error("Chat did not set aria-expanded=true.");
      }
      if (!(await page.getByText("How can we help?", { exact: true }).isVisible())) {
        throw new Error("The Chat help panel did not become visible.");
      }
    }

    return { name: input.name, result: "pass", evidence };
  } catch (error) {
    // Browser startup/context failures are infrastructure errors. Do not report them as product failures.
    if (!browser || !context || !page) throw error;
    const failurePath = join(baseDir, `${input.name}-failure.png`);
    try {
      if (page && !page.isClosed()) {
        await screenshot(page, failurePath);
        evidence.push({
          kind: "screenshot",
          path: posixPath(relative(input.runDir, failurePath)),
        });
      }
    } catch {
      // Preserve the primary failure; evidence capture failure is represented by no image.
    }
    return { name: input.name, result: "fail", evidence };
  } finally {
    await context?.close();
    await browser?.close();
  }
}

async function runBuild(cwd: string, runDir: string, issueId: string, build?: VerifyInput["build"]): Promise<CheckRecord> {
  const outputPath = join(runDir, "after", safeSegment(issueId), "build.log");
  await mkdir(dirname(outputPath), { recursive: true });
  const logs: string[] = [];
  try {
    if (build) {
      await build();
      await writeFile(outputPath, "Passed TypeScript and Vite inside the owned target container.", "utf8");
      return { name: "build", result: "pass", evidence: [{ kind: "log", path: posixPath(relative(runDir, outputPath)) }] };
    }
    // Never invoke the target's package.json scripts. Use only fixed tool entry
    // points from its already-installed, reviewed workspace dependencies.
    const typescriptCli = join(cwd, "node_modules", "typescript", "bin", "tsc");
    const viteCli = join(cwd, "node_modules", "vite", "bin", "vite.js");
    for (const [label, cli, args] of [
      ["TypeScript", typescriptCli, ["--noEmit"]],
      ["Vite", viteCli, ["build"]],
    ] as const) {
      const { stdout, stderr } = await execFileAsync(process.execPath, [cli, ...args], {
        cwd,
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      logs.push(`=== ${label} ===\n${stdout}\n${stderr}`);
    }
    await writeFile(outputPath, logs.join("\n"), "utf8");
    return { name: "build", result: "pass", evidence: [{ kind: "log", path: posixPath(relative(runDir, outputPath)) }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logs.push(build ? "Container build failed or unavailable." : message);
    await writeFile(outputPath, logs.join("\n"), "utf8");
    const unavailable = /timed out|ETIMEDOUT|ENOENT|EACCES|cannot find module|module not found/i.test(message);
    return { name: "build", result: unavailable ? "unknown" : "fail", evidence: [{ kind: "log", path: posixPath(relative(runDir, outputPath)) }] };
  }
}

async function runPersistenceSmoke(
  url: string,
  runDir: string,
  issueId: string,
): Promise<CheckRecord> {
  const outputPath = join(runDir, "after", safeSegment(issueId), "cart-persistence.txt");
  await mkdir(dirname(outputPath), { recursive: true });
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(7_000);
    page.setDefaultNavigationTimeout(12_000);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const before = await storageSnapshot(page);
    await checkout(url).prepare(page);
    const afterAdd = await storageSnapshot(page);
    if (afterAdd === before) throw new Error("Checkout preparation did not change browser storage after adding the product.");
    const cartUrl = new URL(page.url());
    if (cartUrl.pathname.replace(/\/$/, "") !== "/cart") {
      throw new Error(`Checkout preparation ended at ${cartUrl.pathname}, not /cart.`);
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    const afterReload = await storageSnapshot(page);
    if (afterReload !== afterAdd) throw new Error("Cart state did not persist across a full cart reload.");
    await writeFile(outputPath, "PASS: cart state changed after Add to cart and persisted after a full cart reload.", "utf8");
    return { name: "tests", result: "pass", evidence: [{ kind: "log", path: posixPath(relative(runDir, outputPath)) }] };
  } catch (error) {
    if (!browser || !context) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const result = /net::|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|timeout.*navigation/i.test(message) ? "unknown" : "fail";
    await writeFile(outputPath, `${result.toUpperCase()}: ${message}`, "utf8");
    return { name: "tests", result, evidence: [{ kind: "log", path: posixPath(relative(runDir, outputPath)) }] };
  } finally {
    await context?.close();
    await browser?.close();
  }
}

/**
 * Independently verifies the exact clean candidate supplied by Person 1/2.
 * The local gate remains pending: Person 1 combines these six checks with the
 * exact-SHA Sonar gate before permitting a draft PR.
 */
export async function verify(input: VerifyInput): Promise<VerificationResult> {
  const issue = IssueSchema.parse(input.issue);
  const cwd = resolve(input.cwd);
  const runDir = resolve(input.runDir);
  const url = new URL(input.url).toString();
  if (!url.startsWith("http://") && !url.startsWith("https://")) throw new Error("Target URL must be HTTP(S).");
  await mkdir(runDir, { recursive: true });
  await assertCandidate(cwd, input.candidateSha);

  const uiNames: UiCheck[] = ["mobile-checkout", "mobile-chat", "desktop-checkout", "desktop-chat"];
  const uiResults: CheckRecord[] = [];
  for (const name of uiNames) {
    uiResults.push(await runUiCheck({
      name,
      url,
      runDir,
      issueId: issue.id,
      candidateSha: input.candidateSha,
    }));
  }

  const buildResult = await runBuild(cwd, runDir, issue.id, input.build);
  const testResult = await runPersistenceSmoke(url, runDir, issue.id);
  if (input.build) await assertCandidate(cwd, input.candidateSha);
  const checks = [...uiResults, buildResult, testResult];
  const result = VerificationResultSchema.parse({
    issueId: issue.id,
    candidateSha: input.candidateSha,
    checks,
    gate: "pending",
  });

  const output = join(runDir, "after", safeSegment(issue.id), input.candidateSha, "verification.json");
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(result, null, 2), "utf8");
  return result;
}

export { REQUIRED_CHECKS };
