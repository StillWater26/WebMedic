import { z } from "zod";

const count = z.int().nonnegative();
const session = z.object({
  input_tokens: count.nullish(),
  output_tokens: count.nullish(),
  provider_request_attempts: count.nullish(),
  estimated_usd_micros: count.nullish(),
});
const envelope = z.object({
  schema_version: z.literal(1),
  exit_code: count,
  outcome: z.object({ status: z.string() }),
  provider: z.string().optional(),
  model_steps: count.optional(),
  usage: z.object({ session: session.nullish() }).optional(),
  sandbox_degraded: z.boolean(),
  approval_bypass: z.boolean(),
  tools: z.object({ errors: count, denials: count }),
});

export type Capture = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
};
export type Failure =
  | "invalid_input"
  | "execution"
  | "invalid_result"
  | "authentication"
  | "timeout"
  | "cancelled"
  | "restricted"
  | "invalid_change"
  | "cleanup";

export function metadata(source: "fixture" | "live" | "mock") {
  return {
    source,
    provider: null as string | null,
    exitCode: null as number | null,
    usage: {
      modelSteps: null as number | null,
      providerRequestAttempts: null as number | null,
      inputTokens: null as number | null,
      outputTokens: null as number | null,
      estimatedUsdMicros: null as number | null,
    },
  };
}

type Metadata = ReturnType<typeof metadata>;
export type TirionResult = Metadata &
  ({ ok: false; error: Failure } | { ok: true; files: string[]; diff: string });

// CLI diagnostics and final_text can echo credentials, file contents or prompts.
// Return only known fields, including any usage reported on failed turns.
export function inspectResult(
  meta: Metadata,
  capture: Capture,
): Failure | undefined {
  const { stdout, stderr, exitCode } = capture;
  meta.exitCode = exitCode;
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    /* Early CLI errors can be plain text. */
  }
  const result = envelope.safeParse(raw).data;
  if (result) {
    const usage = result.usage?.session;
    meta.provider =
      result.provider === "ollama" || result.provider === "google"
        ? result.provider
        : null;
    meta.usage = {
      modelSteps: result.model_steps ?? null,
      providerRequestAttempts: usage?.provider_request_attempts ?? null,
      inputTokens: usage?.input_tokens ?? null,
      outputTokens: usage?.output_tokens ?? null,
      estimatedUsdMicros: usage?.estimated_usd_micros ?? null,
    };
  }
  if (exitCode !== 0 || result?.outcome.status === "failed") {
    if (exitCode === 143) return "timeout";
    if (exitCode === 130) return "cancelled";
    const error = z.object({ error: z.string() }).safeParse(raw).data?.error;
    if (
      /unauthenticated|unauthorized|authentication|not logged in|credentials|api[ _-]?key|\b401\b/i.test(
        stderr + " " + (error ?? (raw ? "" : stdout)),
      )
    )
      return "authentication";
    return "execution";
  }
  if (
    !result ||
    result.exit_code !== exitCode ||
    result.outcome.status !== "completed"
  )
    return "invalid_result";
  if (
    result.sandbox_degraded ||
    result.approval_bypass ||
    result.tools.denials ||
    result.tools.errors
  )
    return "restricted";
}
