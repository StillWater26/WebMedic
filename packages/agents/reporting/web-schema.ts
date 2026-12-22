import { z } from "zod";

/** Shared, versioned contract consumed by the Morning Report browser UI. */
const ArtifactSchema = z.object({
  path: z.string().min(1),
  label: z.string().optional(),
  mimeType: z.string().optional(),
  kind: z.string().optional(),
}).strict();

const MetricSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
  detail: z.string().min(1),
}).strict();

const TaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  note: z.string().optional(),
  priority: z.string().optional(),
  chapterId: z.enum(["01", "02", "03", "04", "05"]).optional(),
}).strict();

const ScreenshotEvidenceSchema = z.object({
  type: z.literal("screenshot"),
  label: z.string().min(1),
  viewport: z.string().optional(),
  url: z.string().optional(),
  annotation: z.string().optional(),
  caption: z.string().optional(),
  artifact: ArtifactSchema.optional(),
  relatedArtifacts: z.array(ArtifactSchema).optional(),
}).strict();

const DiagnosisSchema = z.object({
  target: z.string().optional(),
  viewport: z.string().optional(),
  finding: z.string().optional(),
  suspectedCause: z.string().optional(),
  recommendedAction: z.string().optional(),
  confidence: z.string().optional(),
  confidenceBasis: z.string().optional(),
}).strict();

const TerminalEvidenceSchema = z.object({
  type: z.literal("terminal_and_quote"),
  quote: z.string().optional(),
  speaker: z.string().optional(),
  diagnosis: DiagnosisSchema,
  logLines: z.array(z.string()),
  fullLogLines: z.array(z.string()).optional(),
  logLabel: z.string().optional(),
  artifact: ArtifactSchema.optional(),
}).strict();

const CodeDiffEvidenceSchema = z.object({
  type: z.literal("code_diff"),
  attempted: z.boolean(),
  applied: z.boolean(),
  candidateSha: z.string().optional(),
  file: z.string().optional(),
  linesAdded: z.number().int().nonnegative().optional(),
  linesRemoved: z.number().int().nonnegative().optional(),
  diff: z.string().optional(),
  explanation: z.string().optional(),
  artifact: ArtifactSchema.optional(),
  issueCount: z.number().int().nonnegative().optional(),
  attemptedIssueCount: z.number().int().nonnegative().optional(),
  appliedIssueCount: z.number().int().nonnegative().optional(),
  changes: z.array(z.object({
    issueId: z.string(),
    file: z.string().optional(),
    candidateSha: z.string().optional(),
    applied: z.boolean(),
    linesAdded: z.number().int().nonnegative().optional(),
    linesRemoved: z.number().int().nonnegative().optional(),
    diff: z.string().optional(),
    explanation: z.string().optional(),
    artifact: ArtifactSchema.optional(),
  }).strict()).optional(),
}).strict();

const VerificationCheckSchema = z.object({
  issueId: z.string().optional(),
  name: z.string().min(1),
  result: z.enum(["pass", "fail", "unknown"]),
  critical: z.boolean().optional(),
  detail: z.string().optional(),
  evidence: z.array(ArtifactSchema).default([]),
}).strict();

const IssueOutcomeSchema = z.object({
  issueId: z.string().min(1),
  blocked: z.boolean().optional(),
  repair: z.object({
    attempted: z.boolean(),
    applied: z.boolean(),
    candidateSha: z.string().optional(),
    diffPresent: z.boolean(),
  }).strict(),
  verification: z.object({
    candidateSha: z.string().optional(),
    gate: z.enum(["pending", "pass", "fail", "unknown"]).optional(),
    skipped: z.boolean(),
    checks: z.array(VerificationCheckSchema),
  }).strict(),
}).strict();

const VerdictEvidenceSchema = z.object({
  type: z.literal("verdict_stamp"),
  verificationRunId: z.string().optional(),
  candidateSha: z.string().optional(),
  gate: z.enum(["pending", "pass", "fail", "unknown"]).optional(),
  skipped: z.boolean().optional(),
  checks: z.array(VerificationCheckSchema),
  issueOutcomes: z.array(IssueOutcomeSchema).optional(),
  footnote: z.string().optional(),
}).strict();

const ChecklistEvidenceSchema = z.object({
  type: z.literal("checklist"),
  completed: z.array(TaskSchema),
  needsAttention: z.array(TaskSchema),
  notEstablished: z.array(TaskSchema),
}).strict();

export const WebMedicEvidenceSchema = z.discriminatedUnion("type", [
  ScreenshotEvidenceSchema,
  TerminalEvidenceSchema,
  CodeDiffEvidenceSchema,
  VerdictEvidenceSchema,
  ChecklistEvidenceSchema,
]);

const ChapterSchema = z.object({
  id: z.enum(["01", "02", "03", "04", "05"]),
  badgeLabel: z.string().min(1),
  statusPill: z.string().min(1),
  headline: z.string().min(1),
  plainSummary: z.string().min(1),
  sceneKey: z.enum(["discovery", "investigation", "repair", "verdict", "handover"]),
  repairAttempted: z.boolean().optional(),
  evidence: WebMedicEvidenceSchema,
}).strict();

export const WebMedicReportSchema = z.object({
  /** Contract version. Increment only when a breaking payload change is needed. */
  version: z.literal(1),
  runId: z.string().min(1),
  source: z.enum(["live", "sample"]),
  meta: z.object({
    caseId: z.string().min(1),
    timestamp: z.string().min(1),
    headline: z.string().min(1),
    headlineAccent: z.string().optional(),
    headlineTail: z.string().optional(),
    subheadline: z.string().min(1),
    metrics: z.tuple([MetricSchema, MetricSchema, MetricSchema]),
  }).strict(),
  chapters: z.array(ChapterSchema).length(5),
  closing: z.object({
    kicker: z.string().optional(),
    headline: z.string().optional(),
    note: z.string().optional(),
  }).strict().optional(),
}).strict().superRefine((payload, context) => {
  const expected = ["01", "02", "03", "04", "05"];
  payload.chapters.forEach((chapter, index) => {
    if (chapter.id !== expected[index]) {
      context.addIssue({ code: "custom", path: ["chapters", index, "id"], message: `Expected chapter ${expected[index]} in position ${index + 1}.` });
    }
  });
  const expectedTypes = ["screenshot", "terminal_and_quote", "code_diff", "verdict_stamp", "checklist"];
  payload.chapters.forEach((chapter, index) => {
    if (chapter.evidence.type !== expectedTypes[index]) {
      context.addIssue({ code: "custom", path: ["chapters", index, "evidence", "type"], message: `Chapter ${expected[index]} must use ${expectedTypes[index]} evidence.` });
    }
    if (chapter.id === "03" && chapter.evidence.type === "code_diff" && chapter.repairAttempted !== undefined && chapter.repairAttempted !== chapter.evidence.attempted) {
      context.addIssue({ code: "custom", path: ["chapters", index, "repairAttempted"], message: "repairAttempted must match the chapter 03 code_diff evidence." });
    }
  });
});

export type WebMedicArtifact = z.infer<typeof ArtifactSchema>;
export type WebMedicTask = z.infer<typeof TaskSchema>;
export type WebMedicEvidence = z.infer<typeof WebMedicEvidenceSchema>;
export type WebMedicChapter = z.infer<typeof ChapterSchema>;
export type WebMedicReportData = z.infer<typeof WebMedicReportSchema>;
export type WebMedicVerdict = "VERIFIED" | "NEEDS HUMAN REVIEW" | "FAILED" | "NOT VERIFIED";

export function parseWebMedicReport(value: unknown): WebMedicReportData {
  return WebMedicReportSchema.parse(value);
}
