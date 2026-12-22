import { createServer } from "vite";
import { chromium, type Page } from "playwright";
import type { Journey } from "../packages/agents/ux/index.ts";
export function checkout(url: string): Journey {
  return {
    selector: "#checkout",
    steps: ["Open the first product", "Add it to the cart", "Reload the cart"],
    success: "Checkout opens /checkout on mobile and desktop.",
    viewports: [
      [390, 844],
      [1440, 900],
    ],
    async prepare(page: Page) {
      await page.goto(url);
      await page.getByText("View product").first().click();
      await page.getByText("Add to cart").click();
      await page.waitForURL("**/cart");
      await page.reload();
      await page.locator("#checkout").waitFor();
    },
  };
}
export async function start(url?: string) {
  const server = url
    ? undefined
    : await createServer({
        root: "demo",
        server: { host: "127.0.0.1", port: 5187 },
      });
  try {
    await server?.listen();
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
    });
    return {
      browser,
      journey: checkout(url ?? server!.resolvedUrls!.local[0]),
      async close() {
        try {
          await browser.close();
        } finally {
          await server?.close();
        }
      },
    };
  } catch (error) {
    await server?.close();
    throw error;
  }
}
