import test from "node:test";
import assert from "node:assert/strict";
import { Issue } from "../packages/contracts/index.ts";
import fixture from "../packages/contracts/fixtures/checkout.json" with { type: "json" };
test("accept checkout issue", () =>
  assert.deepEqual(Issue.parse(fixture), fixture));
test("reject unknown severity", () =>
  assert.equal(
    Issue.safeParse({ ...fixture, severity: "urgent" }).success,
    false,
  ));
