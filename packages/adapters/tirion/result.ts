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
const failure = z.enum([
  "invalid_input",
  "execution",
  "invalid_result",
  "authentication",
  "timeout",
  "cancelled",
  "restricted",
  "invalid_change",
  "cleanup",
]);
export type Failure = z.infer<typeof failure>;
const receipt = z.object({
  source: z.enum(["fixture", "live", "mock"]),
  provider: z.enum(["google", "ollama"]).nullable(),
  exitCode: count.nullable(),
  usage: z.object({
    modelSteps: count.nullable(),
    providerRequestAttempts: count.nullable(),
    inputTokens: count.nullable(),
    outputTokens: count.nullable(),
    estimatedUsdMicros: count.nullable(),
  }),
});
type Metadata = z.infer<typeof receipt>;
export const tirionResult = z.discriminatedUnion("ok", [
  receipt.extend({ ok: z.literal(false), error: failure }),
  receipt.extend({
    ok: z.literal(true),
    files: z.array(z.string()),
    diff: z.string(),
  }),
]);
export type TirionResult = z.infer<typeof tirionResult>;

export function metadata(source: Metadata["source"]): Metadata {
  return {
    source,
    provider: null,
    exitCode: null,
    usage: {
      modelSteps: null,
      providerRequestAttempts: null,
      inputTokens: null,
      outputTokens: null,
      estimatedUsdMicros: null,
    },
  };
}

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
