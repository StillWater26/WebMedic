import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkout, start } from "../scripts/checkout.ts";
import { Issue } from "../packages/contracts/index.ts";
import { diagnose, DiagnosisError } from "../packages/agents/ux/index.ts";
test("Checkout diagnosis", async (t) => {
  const app = await start();
  t.after(() => app.close());
  const root = await mkdtemp(join(tmpdir(), "ux-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { browser, journey } = app;
  await t.test(
    "detect mobile chat obstruction only and save evidence",
    async () => {
      const report = await diagnose(browser, journey, root);
      assert.deepEqual(
        report.checks.map((c) => c.receiver),
        ["#chat", "#checkout"],
      );
      assert.equal(report.issues.length, 1);
      assert.equal(report.directory, join(root, report.runId));
      assert.equal(report.issues[0].id, "UX-001");
      assert.equal(report.checksPath, "checks.json");
      assert.equal(report.issuesPath, "issues.json");
      assert.equal(report.checks[0].path, "390x844.png");
      assert.deepEqual(report.issues[0].viewport, [390, 844]);
      for (const item of report.issues[0].evidence)
        assert.ok((await stat(join(report.directory, item.path))).size);
    },
  );
  await t.test("corrected layout passes and both controls work", async () => {
    const report = await diagnose(
      browser,
      {
        ...journey,
        async prepare(page) {
          await journey.prepare(page);
          await page.addStyleTag({
            content: "@media(max-width:520px){#chat{bottom:100px!important}}",
          });
          await page.locator("#chat").tap();
          await page.locator("aside").waitFor();
          await page.locator("#chat").tap();
          await page.locator("#checkout").tap();
          await page.waitForURL("**/checkout");
          await page.goBack();
          await page.locator("#checkout").waitFor();
          await page.addStyleTag({
            content: "@media(max-width:520px){#chat{bottom:100px!important}}",
          });
          await page.locator("#checkout").evaluate((el) => {
            el.innerHTML = '<span style="display:block">Checkout</span>';
          });
        },
      },
      { root, runId: "clean-run" },
    );
    assert.equal(report.runId, "clean-run");
    assert.equal(report.checks.length, 2);
    assert.ok(report.checks.every((check) => !check.blocked));
    assert.deepEqual(
      JSON.parse(
        await readFile(join(report.directory, report.issuesPath), "utf8"),
      ),
      [],
    );
    assert.equal(report.issues.length, 0);
  });
  await t.test("unexpected obstruction on desktop", async () => {
    const r = await diagnose(
      browser,
      {
        ...journey,
        viewports: [[1440, 900]],
        async prepare(page) {
          await journey.prepare(page);
          await page.evaluate(() => {
            const overlay = document.createElement("div");
            overlay.id = "notice";
            overlay.style.cssText = "position:fixed;inset:0;z-index:100";
            document.body.append(overlay);
          });
        },
      },
      root,
    );
    assert.match(r.issues[0].title, /#notice/);
  });

  await t.test(
    "concurrent calls share a worker run without collisions",
    async () => {
      const runId = "run-01";
      const reports = await Promise.all(
        [1, 2].map(() =>
          diagnose(browser, journey, {
            root,
            runId,
            viewports: [
              [375, 812],
              [390, 844],
            ],
          }),
        ),
      );
      const ids = new Set<string>();
      const artifacts = new Set<string>();
      for (const report of reports) {
        assert.equal(report.runId, runId);
        assert.equal(report.directory, join(root, runId));
        assert.deepEqual(
          report.checks.map((c) => [c.width, c.height]),
          [
            [375, 812],
            [390, 844],
          ],
        );
        assert.equal(report.issues.length, 2);
        assert.ok(
          report.checks.every(
            (c) =>
              c.selector === "#checkout" && c.receiver === "#chat" && c.blocked,
          ),
        );
        for (const path of [
          report.checksPath,
          report.issuesPath,
          ...report.checks.map((c) => c.path),
        ]) {
          assert.match(path, /^ux-[0-9a-f-]+\/[a-z0-9]+\.(png|json)$/);
          assert.ok((await stat(join(report.directory, path))).size);
          artifacts.add(path);
        }
        for (const [i, issue] of report.issues.entries()) {
          assert.equal(Issue.parse(issue).runId, runId);
          assert.deepEqual(issue.evidence, [
            { kind: "screenshot", path: report.checks[i].path },
            { kind: "metric", path: report.checksPath },
          ]);
          ids.add(issue.id);
        }
        for (const [path, expected] of [
          [report.checksPath, report.checks],
          [report.issuesPath, report.issues],
        ] as const) {
          assert.deepEqual(
            JSON.parse(await readFile(join(report.directory, path), "utf8")),
            expected,
          );
        }
      }
      assert.equal(ids.size, 4);
      assert.equal(artifacts.size, 8);
      assert.equal(browser.contexts().length, 0);
    },
  );
  await t.test("a failed cart reload rejects and closes the page", async () => {
    const runId = "bad-cart";
    await assert.rejects(
      diagnose(
        browser,
        {
          ...journey,
          async prepare(page) {
            let visits = 0;
            await page.route("**/cart", (route) =>
              ++visits === 2
                ? route.fulfill({ status: 503, body: "unavailable" })
                : route.continue(),
            );
            await journey.prepare(page);
          },
        },
        { runId, root },
      ),
      (error) => {
        assert.ok(error instanceof DiagnosisError);
        assert.equal(error.stage, "navigation");
        assert.deepEqual(error.viewport, [390, 844]);
        assert.match(String(error.cause), /503/);
        return true;
      },
    );
    assert.equal(browser.contexts().length, 0);
    const files = await readdir(join(root, runId), { recursive: true });
    assert.ok(!files.some((file) => file.endsWith("issues.json")));
  });
  await t.test(
    "measurement errors remain distinct from a clean result",
    async () => {
      await assert.rejects(
        diagnose(browser, journey, {
          runId: "failed-measurement",
          root,
          inspect: async () => {
            throw new Error("measurement unavailable");
          },
        }),
        { stage: "measurement", viewport: [390, 844] },
      );
      assert.equal(browser.contexts().length, 0);
    },
  );
  await t.test(
    "reject unsafe run IDs and invalid viewports before output",
    async () => {
      const before = await readdir(root);
      for (const runId of ["", "..", "../escape", "a/b", "a\\b", "/absolute"]) {
        await assert.rejects(diagnose(browser, journey, { root, runId }), {
          stage: "config",
        });
      }
      for (const viewports of [
        [],
        [[0, 10]],
        [[1.5, 10]],
        [
          [390, 844],
          [390, 844],
        ],
      ] as [number, number][][]) {
        await assert.rejects(
          diagnose(browser, journey, { root, runId: "bad-size", viewports }),
          { stage: "config" },
        );
      }
      assert.deepEqual(await readdir(root), before);
      await symlink(root, join(root, "linked"));
      await assert.rejects(
        diagnose(browser, journey, { root, runId: "linked" }),
        { stage: "evidence" },
      );
    },
  );
});

test("checkout accepts only HTTP(S) URLs without credentials", () => {
  for (const url of [
    "not a URL",
    "file:///tmp/demo",
    "https://user:secret@example.invalid",
  ]) {
    assert.throws(() => checkout(url));
  }
});
