// Older API versions expose mode only on individual runs. Mode is immutable.
const modes = new Map<string, boolean>();

export async function visibleRuns<T extends { id?: string; runId?: string }>(
  runs: T[], requested = ""
): Promise<T[]> {
  const visible: T[] = [];
  for (const run of runs) {
    const id = run.id ?? run.runId;
    if (!id) continue;
    if (id !== requested && !modes.has(id)) {
      const response = await fetch("/api/runs/" + encodeURIComponent(id), {
        headers: { Accept: "application/json" }
      });
      if (!response.ok) throw new Error("Could not load run history. Please refresh.");
      modes.set(id, (await response.json()).mode === "live");
    }
    if (id === requested || modes.get(id)) visible.push(run);
  }
  return visible;
}
