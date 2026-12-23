import { z } from "zod";
import { Issue } from "../../contracts/index.ts";
import type { DiagnosisResult } from "../ux/index.ts";

export type Observations = DiagnosisResult["checks"];
const measurement = z.object({
  width: z.int().positive(),
  height: z.int().positive(),
  route: z.literal("/cart"),
  selector: z.literal("#checkout"),
  receiver: z.literal("#chat"),
  blocked: z.literal(true),
  point: z.object({ x: z.number().nonnegative(), y: z.number().nonnegative() }),
  path: z.string().min(1),
});

export function buildRepairPrompt(input: Issue, checks?: Observations) {
  const issue = Issue.parse(input);
  const [width, height] = issue.viewport ?? [];
  if (
    issue.source !== "ux" ||
    issue.route !== "/cart" ||
    !width ||
    !height ||
    width > 520 ||
    !["detected", "queued", "repairing"].includes(issue.status) ||
    issue.files.some((file) => file !== "style.css") ||
    !/\bchat\b/i.test(issue.observed) ||
    !/\bcheckout\b/i.test(issue.observed)
  )
    throw new Error("Unsupported issue");
  const screenshot = issue.evidence.find((e) => e.kind === "screenshot");
  const check = measurement.safeParse(
    checks?.find(
      (c) =>
        c.width === width && c.height === height && c.path === screenshot?.path,
    ),
  ).data;
  if (
    !screenshot ||
    (!check &&
      !/\bchat\b.*\b(receives|intercepts|blocks|covers|obstructs)\b.*\bcheckout\b/i.test(
        issue.observed,
      )) ||
    ((checks || issue.evidence.some((e) => e.kind === "metric")) && !check) ||
    (check && (check.point.x >= width || check.point.y >= height))
  )
    throw new Error("Inconsistent diagnosis");

  // Never forward arbitrary page text, evidence paths or user-supplied commands.
  const point = check ? ` at (${check.point.x}, ${check.point.y})` : "";
  return [
    "Repair the mobile shopping cart in style.css only. Read the file before editing it.",
    "Call read_slice once with path style.css. Then use apply_patch with one search_replace operation, copying the file SHA-256 from the read into expected_sha256. Match a unique declaration including indentation. Finish with a brief summary after the edit.",
    `At ${width}x${height} on /cart, #chat receives the tap intended for #checkout${point}.`,
    "Reproduction: open a product, add it to the cart, reload the cart, then tap Checkout.",
    "Make a minimal mobile CSS spacing or positioning change so the two controls no longer overlap.",
    "Keep both buttons visible, enabled and reachable by normal taps. Do not hide Chat, disable pointer events or cover either button.",
    "Checkout must navigate to /checkout. Chat must open. Preserve desktop layout and both actions at 1440x900.",
    "Do not change any other file, tests, dependencies or Git state. Do not run commands or access the network.",
  ].join("\n");
}
