import { chromium } from "playwright";
import { createServer } from "vite";
import assert from "node:assert/strict";
const server = await createServer({
  root: "demo",
  server: { host: "127.0.0.1", port: 5181, strictPort: true },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: true,
    });
    await page.goto("http://127.0.0.1:5181/");
    await page.getByText("View product").first().click();
    await page.getByText("Add to cart").click();
    await page.waitForURL("**/cart");
    await page.reload();
    const target = page.locator("#checkout");
    await target.waitFor();
    const hit = await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        ?.id;
    });
    await page.screenshot({ path: "runs/" + width + "/UX-001/before.png" });
    console.log(width, height, "checkout centre receives", hit);
    assert.equal(hit, width === 390 ? "chat" : "checkout");
    if (width === 390) {
      await page.locator("#chat").tap();
      await page.locator("aside").waitFor();
    } else {
      await target.click();
      await page.waitForURL("**/checkout");
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
