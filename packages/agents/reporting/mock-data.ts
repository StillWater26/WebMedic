import { WebMedicReportSchema } from "./web-schema.ts";

/** Explicit preview fixture: partial verification (5/6), never labelled VERIFIED. */
export const sampleReport001 = WebMedicReportSchema.parse({
  version: 1,
  runId: "sample-run-001",
  source: "sample",
  meta: {
    caseId: "WM-SAMPLE-001",
    timestamp: "Illustrative sample · 06:42",
    headline: "THE NIGHT SHIFT IS OVER.",
    headlineAccent: "Your agents",
    headlineTail: " found something.",
    subheadline: "One checkout obstruction was isolated. A candidate diff was recorded. Five of six verification checks passed; one still needs a human decision.",
    metrics: [
      { value: "01", label: "Bug isolated", detail: "Checkout obstruction · mobile" },
      { value: "00", label: "Fixes verified", detail: "One check remains unresolved" },
      { value: "02", label: "Items for handover", detail: "Review failed check · inspect candidate" },
    ],
  },
  chapters: [
    {
      id: "01", badgeLabel: "EXHIBIT A / DISCOVERY", statusPill: "Baseline failed",
      headline: "The checkout control could not receive the tap.",
      plainSummary: "The sample Scout trace records the checkout target and a hit-test failure at the mobile viewport. This is illustrative data, not a live target result.",
      sceneKey: "discovery",
      evidence: {
        type: "screenshot", label: "Exhibit A / Browser reconstruction", viewport: "390 × 844",
        url: "sample.local / cart", annotation: "The support panel overlaps the checkout action.",
        caption: "Illustrative reconstruction · no real screenshot artifact attached",
      },
    },
    {
      id: "02", badgeLabel: "FIELD NOTES / INVESTIGATION", statusPill: "Diagnosis recorded",
      headline: "The button exists. Its hit area is obstructed.",
      plainSummary: "The diagnosis points to an overlay collision at a narrow viewport, rather than a missing checkout control.",
      sceneKey: "investigation",
      evidence: {
        type: "terminal_and_quote",
        quote: "The button is present in the DOM. The support panel is covering the hit area at this viewport.",
        speaker: "Scout / sample diagnosis",
        diagnosis: {
          target: "#checkout", viewport: "390 × 844",
          finding: "The checkout action is present but cannot reliably receive the centre tap.",
          suspectedCause: "The support widget overlaps the checkout target.",
          recommendedAction: "Inspect mobile support-widget positioning and checkout spacing.",
          confidence: "Medium",
          confidenceBasis: "Illustrative hit-test result and overlap observation in the sample trace.",
        },
        logLabel: "scout-trace.log",
        logLines: [
          "[00:12:08.114] RUN_STARTED target=sample.local",
          "[00:12:08.621] ROUTE_LOADED /cart",
          "[00:12:08.633] SELECTOR_FOUND #checkout",
          "[00:12:08.640] ELEMENT_VISIBLE true",
          "[00:12:08.652] HIT_TEST_FAILED point=(184,792)",
          "[00:12:08.654] BLOCKING_ELEMENT .support-widget__panel",
          "[00:12:08.661] DIAGNOSIS INTERACTION_OBSTRUCTED",
          "[00:12:08.665] BASELINE_RESULT FAILED",
        ],
        fullLogLines: [
          "[00:12:08.114] RUN_STARTED target=sample.local",
          "[00:12:08.621] ROUTE_LOADED /cart",
          "[00:12:08.633] SELECTOR_FOUND #checkout",
          "[00:12:08.640] ELEMENT_VISIBLE true",
          "[00:12:08.652] HIT_TEST_FAILED point=(184,792)",
          "[00:12:08.654] BLOCKING_ELEMENT .support-widget__panel",
          "[00:12:08.661] DIAGNOSIS INTERACTION_OBSTRUCTED",
          "[00:12:08.665] BASELINE_RESULT FAILED",
          "[00:12:08.701] SCREENSHOT_CAPTURED viewport=390x844",
          "[00:12:08.718] ISSUE_PERSISTED id=UX-SAMPLE-001",
        ],
      },
    },
    {
      id: "03", badgeLabel: "CHANGE RECORD / REPAIR", statusPill: "Candidate applied · sample",
      headline: "A narrow layout patch was proposed.",
      plainSummary: "The sample repair record includes a candidate diff and an explanation. The diff is illustrative and does not represent a change to the target repository.",
      sceneKey: "repair", repairAttempted: true,
      evidence: {
        type: "code_diff", attempted: true, applied: true,
        candidateSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
        file: "src/styles.css", linesAdded: 3, linesRemoved: 2,
        diff: "diff --git a/src/styles.css b/src/styles.css\nindex 73f81c2..8a2902d 100644\n--- a/src/styles.css\n+++ b/src/styles.css\n@@ -41,2 +41,3 @@\n .support-widget {\n-  right: 0;\n+  right: 16px;\n+  max-width: calc(100vw - 32px);\n }\n@@ -58,1 +59,1 @@\n-  bottom: 0;\n+  bottom: 16px;",
        explanation: "Illustrative repair note: constrain the support panel within the mobile viewport and avoid placing it directly over the checkout hit area. Verify the measured layout before merging.",
      },
    },
    {
      id: "04", badgeLabel: "TEST REPORT / VERDICT", statusPill: "Needs human review",
      headline: "Five checks passed. One test did not.",
      plainSummary: "The sample verification record includes the six required check names, with five passes and one non-critical test failure. The report must not mark this candidate as fully verified.",
      sceneKey: "verdict",
      evidence: {
        type: "verdict_stamp", verificationRunId: "sample-verification-001",
        candidateSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", gate: "pass", skipped: false,
        checks: [
          { name: "mobile-checkout", result: "pass", critical: true, evidence: [] },
          { name: "mobile-chat", result: "pass", critical: true, evidence: [] },
          { name: "desktop-checkout", result: "pass", critical: true, evidence: [] },
          { name: "desktop-chat", result: "pass", critical: true, evidence: [] },
          { name: "build", result: "pass", critical: true, evidence: [] },
          { name: "tests", result: "fail", critical: false, detail: "Illustrative non-critical test timeout. Inspect the attached test log in a live report.", evidence: [] },
        ],
        footnote: "Illustrative sample: 5/6 checks passed. The non-critical failure still requires review.",
      },
    },
    {
      id: "05", badgeLabel: "MORNING FILE / HANDOVER", statusPill: "Human review required",
      headline: "One edge case remains on your desk.",
      plainSummary: "The checklist distinguishes the sample diagnosis from the unresolved test-suite check and anything not established by this run.",
      sceneKey: "handover",
      evidence: {
        type: "checklist",
        completed: [
          { id: "c1", title: "Mobile checkout obstruction reproduced.", note: "Recorded in the sample baseline trace.", chapterId: "01", priority: "RECORDED" },
        ],
        needsAttention: [
          { id: "a1", title: "Review the failed test-suite check.", note: "One of six sample verification checks failed.", chapterId: "04", priority: "REVIEW" },
          { id: "a2", title: "Inspect the sample candidate before merge.", note: "The sample diff is illustrative, not a live repository change.", chapterId: "03", priority: "REVIEW" },
        ],
        notEstablished: [
          { id: "n1", title: "Production behaviour is not established.", note: "No production run or real Night Shift result is represented here.", chapterId: "04" },
        ],
      },
    },
  ],
  closing: {
    kicker: "End of report / WM-SAMPLE-001",
    headline: "Good work is proven. Not declared.",
    note: "Sample case #001 · 5/6 checks passed · NEEDS HUMAN REVIEW · not a live run.",
  },
});

/** Explicit preview fixture: no repair candidate and no post-repair verification. */
export const sampleReport002 = WebMedicReportSchema.parse({
  version: 1,
  runId: "sample-run-002",
  source: "sample",
  meta: {
    caseId: "WM-SAMPLE-002",
    timestamp: "Illustrative sample · 07:18",
    headline: "THE NIGHT SHIFT IS OVER.",
    headlineAccent: "One repair",
    headlineTail: " never materialised.",
    subheadline: "The bug was isolated. No repair candidate was completed. The original failure remains open and post-repair verification was not run.",
    metrics: [
      { value: "01", label: "Bug isolated", detail: "Checkout obstruction · mobile" },
      { value: "00", label: "Fixes verified", detail: "No candidate was produced" },
      { value: "03", label: "Items for handover", detail: "Investigate · repair · retest" },
    ],
  },
  chapters: [
    {
      id: "01", badgeLabel: "EXHIBIT A / DISCOVERY", statusPill: "Baseline failed",
      headline: "The checkout control could not be reached.",
      plainSummary: "The illustrative Scout record identifies a mobile checkout obstruction. No screenshot artifact is attached to this sample.",
      sceneKey: "discovery",
      evidence: { type: "screenshot", label: "Exhibit A / Browser reconstruction", viewport: "390 × 844", url: "sample.local / cart", annotation: "The support panel overlaps the checkout action.", caption: "Illustrative reconstruction · no screenshot artifact attached" },
    },
    {
      id: "02", badgeLabel: "FIELD NOTES / INVESTIGATION", statusPill: "Diagnosis recorded",
      headline: "The support panel occupies the checkout hit area.",
      plainSummary: "The sample diagnosis identifies an overlay collision and recommends inspecting the mobile support-widget layout.",
      sceneKey: "investigation",
      evidence: {
        type: "terminal_and_quote", quote: "The observed obstruction is real in this sample, but there is no repair output to inspect.", speaker: "Scout / sample note",
        diagnosis: { target: "#checkout", viewport: "390 × 844", finding: "Hit test is intercepted by the support panel.", suspectedCause: "Overlapping support-widget positioning.", recommendedAction: "Inspect the mobile widget position and checkout spacing.", confidence: "Medium", confidenceBasis: "Illustrative sample trace." },
        logLabel: "scout-trace.log", logLines: [
          "[00:17:01.114] RUN_STARTED target=sample.local",
          "[00:17:01.621] ROUTE_LOADED /cart",
          "[00:17:01.633] SELECTOR_FOUND #checkout",
          "[00:17:01.652] HIT_TEST_FAILED",
          "[00:17:01.654] BLOCKING_ELEMENT .support-widget__panel",
          "[00:17:01.661] DIAGNOSIS INTERACTION_OBSTRUCTED",
        ],
      },
    },
    {
      id: "03", badgeLabel: "CHANGE RECORD / REPAIR", statusPill: "No repair completed",
      headline: "The investigation ended without a repair candidate.",
      plainSummary: "No candidate diff or changed file was recorded. The report does not infer a code change from the diagnosis.",
      sceneKey: "repair", repairAttempted: false,
      evidence: { type: "code_diff", attempted: false, applied: false, explanation: "No repair output was supplied." },
    },
    {
      id: "04", badgeLabel: "TEST REPORT / VERDICT", statusPill: "Not verified",
      headline: "No candidate. No post-repair retest.",
      plainSummary: "Because no repair candidate was produced, the post-repair verification step was skipped. This case cannot receive a passing repair verdict.",
      sceneKey: "verdict",
      evidence: { type: "verdict_stamp", verificationRunId: "sample-verification-002", gate: "unknown", skipped: true, checks: [], footnote: "No post-repair verification was run." },
    },
    {
      id: "05", badgeLabel: "MORNING FILE / HANDOVER", statusPill: "Three actions remain",
      headline: "The case stays open for a human.",
      plainSummary: "The developer has the diagnosis, but must arrange a candidate repair and a fresh verification run.",
      sceneKey: "handover",
      evidence: {
        type: "checklist", completed: [],
        needsAttention: [
          { id: "a1", title: "Investigate the checkout overlay collision.", note: "The original mobile issue remains open.", chapterId: "01", priority: "PRIORITY 01" },
          { id: "a2", title: "Produce a repair candidate.", note: "No patch was generated during this sample run.", chapterId: "03", priority: "PRIORITY 02" },
          { id: "a3", title: "Run independent verification.", note: "Retest the exact candidate after a repair is available.", chapterId: "04", priority: "PRIORITY 03" },
        ],
        notEstablished: [
          { id: "n1", title: "Repair outcome is not established.", note: "There is no diff, candidate SHA or post-repair test evidence.", chapterId: "03" },
        ],
      },
    },
  ],
  closing: {
    kicker: "End of report / WM-SAMPLE-002",
    headline: "An honest unresolved case is still a useful report.",
    note: "Sample case #002 · no repair completed · NOT VERIFIED · not a live run.",
  },
});
