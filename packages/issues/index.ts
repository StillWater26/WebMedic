import { Issue } from "../contracts/index.ts";
export function queue(issues: Issue[], runId: string, raw: unknown) {
  const key = (i: Issue) =>
    JSON.stringify([i.runId, i.route, "#checkout", i.viewport, i.observed]);
  for (const i of Issue.array().parse(raw)) {
    if (i.runId !== runId || !/^[-_a-z0-9]+$/i.test(i.id))
      throw Error("Invalid issue");
    if (issues.some((old) => key(old) === key(i))) continue;
    if (issues.length) throw Error("Single issue limit");
    issues.push({ ...i, status: "queued" });
  }
}
