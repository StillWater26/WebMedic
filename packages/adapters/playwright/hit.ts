import type { Page } from "playwright";
export async function inspectCentre(page: Page, selector: string) {
  const target = page.locator(selector);
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return target.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const point = { x: x + width / 2, y: y + height / 2 };
    const hit = document.elementFromPoint(point.x, point.y);
    if (!hit || !width || !height) throw Error("Cannot measure target centre");
    const owner = hit.closest("button,a,[role=button]") ?? hit;
    return {
      point,
      blocked: !el.contains(hit),
      receiver: owner.id ? "#" + owner.id : owner.tagName.toLowerCase(),
    };
  });
}
