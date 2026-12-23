export function validatedRunId(value: string): string {
  const match = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.exec(value);
  if (!match) throw new Error("Invalid persisted run ID");
  return match[0];
}

// Only build request paths from IDs returned by our own persisted run list.
export async function persistedRunId(requested: string): Promise<string> {
  validatedRunId(requested);
  const response = await fetch("/api/runs", { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Run list unavailable");
  const runs: unknown = await response.json();
  if (!Array.isArray(runs)) throw new Error("Invalid run list");
  for (const row of runs) {
    if (row && typeof row.id === "string" && row.id === requested)
      return encodeURIComponent(validatedRunId(row.id));
  }
  throw new Error("Requested run unavailable");
}
