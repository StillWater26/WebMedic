import { z } from "zod";
import { Budget } from "../contracts/index.ts";
import type { Store } from "./index.ts";

const key = z.object({
  runId: z.string().min(1),
  issueId: z.string().min(1),
  attempt: z.int().positive(),
  idempotencyKey: z.string().min(1),
});
const schema = z.object({
  policy: z
    .object({ budget: Budget, source: z.enum(["live", "mock", "fixture"]) })
    .optional(),
  entries: z.array(
    key
      .extend({
        state: z.enum(["reserved", "finished", "review", "reconciled"]),
      })
      .passthrough(),
  ),
  deferrals: z.array(key.extend({ reason: z.string() })),
});
type Ledger = z.infer<typeof schema>;
function check(id: string, raw: unknown) {
  const data = schema.parse(raw);
  const keys = new Set<string>(),
    attempts = new Set<string>();
  for (const row of [...data.entries, ...data.deferrals])
    if (row.runId !== id) throw Error("Wrong budget owner");
  for (const row of data.entries) {
    const k = JSON.stringify([row.issueId, row.attempt]);
    if (keys.has(row.idempotencyKey) || attempts.has(k))
      throw Error("Duplicate budget entry");
    keys.add(row.idempotencyKey);
    attempts.add(k);
  }
  return data;
}
export function budgetStore(store: Store) {
  const db = store.db;
  db.exec(
    "CREATE TABLE IF NOT EXISTS repair_budget(id TEXT PRIMARY KEY, body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS budget_owners(id TEXT PRIMARY KEY)",
  );
  return {
    durable: true,
    async transaction<T>(id: string, update: (data: Ledger) => T) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const job = store.get(id);
        if (!job) throw Error("Run missing");
        const row = db
          .prepare("SELECT body FROM repair_budget WHERE id=?")
          .get(id);
        if (
          !row &&
          db.prepare("SELECT id FROM budget_owners WHERE id=?").get(id)
        )
          throw Error("Budget missing");
        if (!row) db.prepare("INSERT INTO budget_owners VALUES(?)").run(id);
        const data = check(
          id,
          row ? JSON.parse(String(row.body)) : { entries: [], deferrals: [] },
        );
        const result = update(data);
        if (result instanceof Promise)
          throw Error("Budget update must be synchronous");
        db.prepare(
          "INSERT INTO repair_budget VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
        ).run(id, JSON.stringify(check(id, data)));
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
