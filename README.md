# WebMedic Person 3 — v2 drop-in files

This bundle contains the Person 3-owned files implemented against the Night Shift `3-Verification.md` v2 contracts. It is a source overlay, not a full WebMedic repository.

## Copy into the WebMedic repository root

Preserve the existing repository and copy the contents of this folder into its root, reviewing same-path files before replacing them. The overlay intentionally does not include Person 1/2 modules, contracts, `scripts/checkout.ts`, root manifests, lockfiles, or the target demo.

## Files

- `packages/agents/verification/index.ts` — v2 `verify()`; exact candidate SHA + clean tree preflight; reuses `checkout(url).prepare`; mobile/desktop Checkout and Chat checks; fixed TypeScript/Vite CLI build; cart-state persistence smoke check; run-relative screenshots/logs; returns `gate: pending` for Person 1 to combine with Sonar.
- `packages/adapters/sonar/index.ts` — `getGate()`, `getFindings()`, injectable fetch transport, bearer token, project/branch selection, exact latest revision matching, bounded timeouts, stale-analysis rejection.
- `packages/agents/reporting/index.ts` — pure v2 `renderReport()` using run, report, event, attempt and optional shift records.
- `packages/agents/reporting/handover.ts` — six comic panels derived from actual persisted records.
- `apps/dashboard/**` — Person 1 API proxy and run dashboard using documented endpoints; no filesystem fake API.
- `tests/**` — Sonar/report tests, verifier preflight tests and optional real-target E2E checks.
- `apps/dashboard/HANDOFF.md` — integration requirements and known validation gaps.

## Expected dependencies supplied by the main repository

The code expects the existing shared Zod exports in `packages/contracts/index.ts`, `scripts/checkout.ts` exporting `checkout(url).prepare(page)`, Playwright, Vite, TypeScript and the repo's Node ESM configuration. Those files/dependencies are not included or redefined here.

## Validation performed for this bundle

- 15 Sonar + reporting unit tests passed using local test doubles.
- 3 verifier preflight tests passed using local test doubles (six required check names, wrong SHA rejection, dirty-tree rejection).
- 3 optional browser E2E checks were skipped because no target baseline, repaired candidate or hidden-chat candidate workspace was supplied.
- A strict TypeScript check passed against minimal local declarations for the absent contracts, Playwright and Vite packages. It was not a typecheck against the real repo contracts.

No full WebMedic build, real Chromium target run, live API test, live Sonar test, or repaired-candidate verification has been performed from this environment.
