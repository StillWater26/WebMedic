import test from "node:test";
import assert from "node:assert/strict";
import { visibleRuns } from "../apps/dashboard/src/run-history.ts";

test("show live runs by default and allow a directly linked demo", async (t) => {
  const runs = [{ id: "demo" }, { id: "real" }];
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string) =>
    Response.json({ mode: url.endsWith("/real") ? "live" : "fixture" }));
  assert.deepEqual(await visibleRuns(runs), [runs[1]]);
  assert.deepEqual(await visibleRuns([runs[0]]), []);
  assert.deepEqual(await visibleRuns(runs, "demo"), runs);
  assert.equal(fetchMock.mock.callCount(), 2);
});
