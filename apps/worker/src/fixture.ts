import { join } from "node:path";
import { chromium } from "playwright";
import sample from "../../../packages/contracts/fixtures/checkout.json" with { type: "json" };
import { Issue } from "../../../packages/contracts/index.ts";
import { required } from "../../../packages/adapters/github/index.ts";
import type { Modules } from "./modules.ts";
async function shot(dir: string, path: string, fixed: boolean) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await p.setContent(
      `<body style="font:18px system-ui;padding:24px;background:#eff6ff"><small>WEBMEDIC / FIXTURE</small><h1>Your cart</h1>Canvas bag × 1<hr>Total ₹450<button style="position:fixed;bottom:30px;left:30px;width:330px;height:54px;background:#164;color:white;border:none;border-radius:12px">Checkout</button><button style="position:fixed;bottom:${fixed ? 110 : 30}px;right:${fixed ? 30 : 165}px;width:60px;height:60px;border-radius:50%;background:#fd8">Chat</button>`,
    );
    await p.screenshot({ path: join(dir, path) });
  } finally {
    await browser.close();
  }
  return { kind: "screenshot" as const, path };
}
const url = "http://127.0.0.1:5187/";
export const fixtures: Modules = {
  async getFindings() {
    return [];
  },
  async prepareTarget({ runDir }) {
    return {
      cwd: runDir,
      url,
      restart: async () => url,
      close: async () => {},
    };
  },
  async diagnose({ runId, runDir }) {
    return [
      Issue.parse({
        ...sample,
        runId,
        evidence: [await shot(runDir, "before/UX-001/mobile.png", false)],
      }),
    ];
  },
  async repair({ issue, baseSha }) {
    return {
      attempt: {
        issueId: issue.id,
        branch: "webmedic/" + issue.runId,
        attempt: 1,
        baseSha,
        candidateSha: "b".repeat(40),
      },
      requests: 1,
      costMinor: null,
      deferred: false,
    };
  },
  async verify({ issue, candidateSha, runDir }) {
    const image = await shot(
      runDir,
      "after/" + issue.id + "/" + candidateSha + "/mobile.png",
      true,
    );
    return {
      issueId: issue.id,
      candidateSha,
      gate: "pending",
      checks: required.map((name, i) => ({
        name,
        result: "pass",
        evidence: i ? [] : [image],
      })),
    };
  },
  async getGate() {
    return "pending";
  },
  renderReport({ run, report, events }) {
    return [
      "# Fixture • " + run.status,
      "Simulated checks. No publication.",
      ...report.issues.map((i) => i.title + " — " + i.status),
      ...events.map((e) => "- " + e.message),
    ].join("\n\n");
  },
};
