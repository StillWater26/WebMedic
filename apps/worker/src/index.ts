import { setTimeout as delay } from "node:timers/promises";
import { github } from "../../../packages/adapters/github/index.ts";
import { fixture, openStore } from "./config.ts";
import { execute } from "./runner.ts";
import { loadModules } from "./modules.ts";
const token = process.env.WEBMEDIC_PUBLISH_TOKEN;
delete process.env.WEBMEDIC_PUBLISH_TOKEN;
const db = openStore(),
  owner = db.lock();
console.log("Local SQLite worker", fixture ? "fixture" : "live");
try {
  do {
    const j = db.next(fixture ? "fixture" : "live");
    if (j)
      await execute(db, j, {
        load: fixture
          ? async () => (await import("./fixture.ts")).fixtures
          : () => loadModules(db),
        projectKey: process.env.SONAR_PROJECT_KEY,
        remote:
          !fixture && process.env.WEBMEDIC_PUBLISH === "true"
            ? (job) => github(job, token || "")
            : undefined,
      });
    else await delay(500);
  } while (!process.argv.includes("--once"));
} finally {
  owner.close();
  db.db.close();
}
