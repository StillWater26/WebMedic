# WebMedic
Stage 0 provides the shared TypeScript contracts and a deliberately broken React storefront. The planned Omega workflow will diagnose the bug, delegate edits to Tirion, verify the result and request review. No agent runs yet.

## Local setup
Use Node 24.24.0 and npm 11.21.3. Run from the repository root.

```bash
npm ci
npm run check
npx playwright install chromium
npm run baseline
npm run dev
```

Open http://127.0.0.1:5173 and select a product, add it to the cart and reload. Synthetic feedback for UX-001 reads “When I try to check out on my phone, chat opens instead.” The baseline expects chat to cover checkout at 390 × 844 and checkout to work at 1440 × 900. Screenshots go to runs/<width>/UX-001. For verification after a repair, require checkout to work at both sizes and test chat separately. Keep the baseline on the original revision.

## Team workflow
Claim a task before starting. Branch from main using feat/<task> or fix/<task>. Run npm run format and npm run check before review. Keep schemas and fixtures in packages/contracts together. Use demo/ as the only repair target in a disposable checkout.

## Remaining setup
- Confirm the proposed MIT license before publishing.
- Import StillWater26/WebMedic in SonarQube Cloud and verify a main scan on the pushed commit.
- Verify GitHub access locally with gh auth status. Keep credentials outside demo and version control.
- Copy .env.example to .env locally if needed. No credentials are required for this demo. Free mode is a configuration proposal only. Check quota and billing before external requests.
- Test Omega with a single synthetic issue and a free provider. Require a valid Issue from the workflow.
- In a clean disposable branch, ask Tirion to change only demo/style.css to fix UX-001 without prompts. Record version, command, exit code and git diff. Reject unrelated edits. Save evidence without tokens.
