import { mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { Store } from "../packages/storage/index.ts";
import { budgetStore } from "../packages/storage/ledger.ts";
import { loadModules } from "../apps/worker/src/modules.ts";
import { execute } from "../apps/worker/src/runner.ts";
import { demoProject, demoSha } from "../packages/workspace/index.ts";
import { reportData } from "../apps/api/src/report-data.ts";
import { passed } from "../packages/adapters/github/index.ts";

if (
  process.env.WEBMEDIC_PUBLISH === "true" ||
  process.env.WEBMEDIC_RETRY === "true"
)
  throw Error("Disable publishing and retry for rehearsal");
const root = mkdtempSync(resolve("../webmedic-rehearsal-"));
console.log("Private rehearsal directory", root);
const db = new Store(resolve(root, "state.sqlite"));
try {
  const modules = await loadModules(db, true);
  const job = db.enqueue(demoProject, demoSha, root, "live");
  await execute(db, job, { load: async () => modules });
  const result = job.results[0];
  const ledger = await budgetStore(db).transaction(
    job.run.id,
    (data) => data.entries,
  );
  console.log(
    job.run.status,
    job.events.map((e) => e.type),
  );
  console.log(
    "Provider receipts",
    ledger.map((entry) => entry.receipt),
  );
  console.log(
    "Checks",
    result?.checks.map((c) => [c.name, c.result]),
  );
  if (
    job.run.status !== "completed" ||
    job.requests !== 1 ||
    ledger.length !== 1 ||
    ledger[0].state !== "finished" ||
    !result ||
    !passed(result) ||
    result.candidateSha !== job.attempts[0]?.candidateSha
  )
    throw Error(
      "Live rehearsal incomplete. Inspect the saved run before starting a shift.",
    );
  await reportData(job);
  console.log(
    "Local AI rehearsal passed. Candidate Sonar analysis remains separate.",
  );
} finally {
  db.db.close();
}
