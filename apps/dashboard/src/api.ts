export function validatedRunId(value: string): string {
  const match = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.exec(value);
  if (!match) throw new Error("Invalid persisted run ID");
  return match[0];
}
