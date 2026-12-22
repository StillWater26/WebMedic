import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../scripts/checkout.ts";
import { diagnose } from "../packages/agents/ux/index.ts";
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
      root,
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
});
