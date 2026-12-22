# WebMedic checkout diagnosis

Extract into the Stage 0 repository. No package edits or additional dependencies are needed. For a fresh clone use npm ci and npx playwright install chromium.

- Run node scripts/diagnose.ts from the root to start a temporary local demo, collect evidence and close the server. The JSON output includes the run directory.
- To use a separately hosted copy of the storefront, run node scripts/diagnose.ts http://127.0.0.1:5173/ instead. Use a disposable test store because the journey adds an item to the cart.
- Run node --test tests/ux.test.ts to test both layouts and an unexpected overlay. The CSS correction exists only in the browser. npm run check now includes browser tests.
- The browser adapter measures which element receives a centre tap. The agent converts obstructions into validated Issue records. A child of the target counts as a hit. A missing target or navigation timeout fails the run. This check cannot establish that an unobstructed button has a working event handler.
- For a different site supply a Journey with its own setup, selector, viewports and acceptance criteria. The agent assumes a high-priority action. Each viewport starts with fresh storage.
- Import diagnose(browser, journey, root) in a future worker. Persist issues using runId and id together. Resolve evidence paths relative to the run directory. Runs with findings still exit successfully. No LLM, Omega, or repair process is invoked.
