# Backend integration

Branch `feat/backend-omega-github` starts at `703ed3d3c268f896271ed72ef33540b5087bd122`. The default queue worker remains local. Use the Linux shift command below for Omega scheduling. The standalone local runner uses a SQLite exclusive lock in a sibling .worker file. Use one worker per database on local disk. Each checkpoint atomically replaces a run snapshot with tasks, reservations and sequential events. Only the shift command schedules new runs.

## From the repository root

Use Node 24.24.0 and npm 11. Run the following in order.

```sh
npm ci
npx playwright install chromium
npm run test:backend
npm run check
npm run fixture
```

The last command starts both processes' roles in one fixture process on 127.0.0.1:3001. From another PowerShell window run

```powershell
$base = 'http://127.0.0.1:3001/runs'
$id = (Invoke-RestMethod -Method Post -Uri $base -ContentType application/json -Body '{}').runId
do {
  Start-Sleep -Seconds 2
  $detail = Invoke-RestMethod "$base/$id"
} while ($detail.run.status -in 'queued','running','stopping')
$detail.issues
Invoke-RestMethod "$base/$id/events"
Invoke-RestMethod "$base/$id/report"
```

Fixture uses synthetic Chromium screenshots, a simulated local pass and a pending gate. No publication. For a stopped-worker rehearsal stop the combined command, start `npm run api -- --fixture`, submit a new run, observe queued and HTTP 409 for the report, then start `npm run worker -- --fixture --once` in another shell. Use an empty test database. Vite should proxy /api with the prefix stripped. Run completion alone does not establish verification.

## After merge

Run `npm run check:merged` for the baseline, backend, all app TypeScript and lint checks and `npm run smoke:merged`. The latter loads all seven fixed exports. It needs P2 to support a disposable local Git repo containing the four demo files, profile vite-react, offline dependencies and zero-budget deferral on webmedic/<runId>. P3 must accept the original revision for a negative mobile-checkout verification. The smoke script restarts the target and calls real verification before requesting zero-budget repair. Gate and publisher are skipped. Run in an offline environment with the dependency cache populated. A positive real repair rehearsal still requires an agreed offline Tirion double. The frozen signatures provide no injection point for it. Request the integration lead update README and run the dashboard's own build after merging.

## Server configuration

Export variables in the shell before startup. The commands do not load .env automatically. Start `npm run api` and `npm run worker` separately with the same WEBMEDIC_DB (default ./data/webmedic.sqlite), WEBMEDIC_RUNS (./runs) and WEBMEDIC_MODE (live or fixture). Use separate databases for different environments. Set WEBMEDIC_REPO to a trusted public https://github.com/OWNER/REPO demo with or without .git and WEBMEDIC_BRANCH to main or another trusted base. Only style.css is allowed. Use an isolated synthetic target. Default budget is free, INR 0, one request and one attempt. The legacy budget variables do not raise it.

Keep WEBMEDIC_PUBLISH unset during development. Live publication requires exactly true and a separate worker-only WEBMEDIC_PUBLISH_TOKEN. Never supply it to the API or target. The worker removes it from the inherited environment before loading agents. Git pushes from a temporary bare repository. No auto-merge. Configure SONAR_PROJECT_KEY for the target and supply the credentials required by P3 only in the isolated live environment. Gate lookup uses bounded backoff after draft publication. Scheduled shifts revisit pending gates. Pending stays pending and unknown or failed requires review.

Interrupted work is held for review or failed if the target cannot be established. An interrupted publication requires the original clean checkout and a matching open draft for reconciliation. Missing or conflicting state never triggers automatic republishing or another request. Inspect orphaned target processes after hard kills. A reservation with no receipt cannot establish usage. External services and the actual GitHub transport have not been exercised.

## Night Shift v2

Audit on 22 December 2026 found main at the base above, P2 and P3 share the same base. Last inspected tips on 23 December were 2bf45ed and 6246ab6 respectively. The local P1 handoff covers changes in apps/api, apps/worker, packages/storage, packages/issues, packages/adapters/github, tests/backend.test.ts, package.json, tsconfig.json, .env.example and .gitignore. No branch was merged. Reused the baseline schema, diagnosis, demo and scripts. The original mobile defect remains intentional.

Ubuntu WSL 24.04 has Docker Engine 29.1.3, Tirion CLI 0.6.0.998 and Omega built at 7a8d395b9aba9d19bbd08053443070005428153a. Node 24.24.0 and npm 11.21.3 are installed under the tools directory in Ubuntu. Use a dedicated Linux checkout with its own dependencies and local persistent SQLite file. Avoid sharing node_modules between operating systems.

```sh
export PATH="$HOME/webmedic-tools/node-v24.24.0-linux-x64/bin:$HOME/.local/bin:$PATH"
node -v
npm -v
tirion --version
docker info
(cd ~/webmedic-tools/omega && node --import tsx examples/docs/get-started/hello-no-key.ts)
npm ci
npx playwright install chromium
WEBMEDIC_TEST_OMEGA=1 node --test --test-name-pattern=Omega tests/backend.test.ts
npm run check:merged
```

The two-cycle Omega test accelerates dispatch to two seconds in temporary storage. It uses synthetic diagnosis and repair, never publishes and never creates qualifying evidence. The separate crash test kills a child worker after saving a real synthetic Git commit, reopens the database and verifies the same candidate. A simulated missing draft response exercises reconciliation against a mocked remote.

Before live start, obtain a reviewed clean build with the merged modules, approved target and confirmed no-cost Tirion setup. Use the target Sonar project key, separate from WebMedic main. Confirm Docker access for the unprivileged worker. Do not run the workflow as root. Only start when permitted to execute real target work. Leave publication disabled unless separately authorized. Only an explicitly approved two-request budget with WEBMEDIC_RETRY=true and WEBMEDIC_MAX_REQUESTS=2 enables the additional gate-failure attempt during a shift.

```sh
export WEBMEDIC_MODE=live WEBMEDIC_DB="$HOME/webmedic-state/worker.sqlite" WEBMEDIC_RUNS="$PWD/runs"
export WEBMEDIC_REPO=https://github.com/StillWater26/webmedic-target-demo.git WEBMEDIC_BRANCH=main
export WEBMEDIC_PUBLISH=false
: "${SONAR_PROJECT_KEY:?Set the approved target key}"
npm run shift -- start night01
```

Use the same environment in a second terminal. Run only the command needed.

```sh
npm run shift -- status night01
npm run shift -- stop night01
npm run shift -- resume night01
npm run shift -- validate night01
npm run shift -- export night01 "$HOME/review.json"
```

Omega evaluates a five-minute interval. The worker serializes jobs using SQLite and saves the active ID and schedule keys. Heartbeats run every 15 seconds. Normal completion follows a dispatch at least six hours after start. Stop ends the shift after current work. Resume is for unexpected interruption only and disqualifies that interval. Use a new ID for the qualifying run. Validation rejects mixed modes, interrupted or failed cycles and dispatch gaps above seven minutes. Keep the host awake. Use a separate rehearsal database.

Inspect the private raw artifacts and every screenshot manually. Review JSON must contain a files object mapping each reviewed relative filename to its lowercase SHA-256 digest, plus a nonempty checks array of verified GitHub check or Sonar dashboard URLs. Use sha256sum on the five raw artifacts and reviewed screenshots. Include execution.jsonl, checkpoints.json, tirion-actions.jsonl, sonar-results.json and morning-report.md. Export rejects unexpected names, unsafe links, stale hashes, missing reviews and existing destinations. Review the resulting runs/submission/night01 directory before any authorized staging. Automated checks cannot detect every private detail in an image.

### Integration requests and blockers

P2 must expose prepareTarget with restart and close, support reattachment at a saved candidate and provide real diagnose and repair. Published P2 currently exposes prepareWorkspace. Confirm the field-notes-store target and vite-react profile before live use. P3 must supply verify, getGate, getFindings and renderReport with shift support. P3 must reject mismatched analysis revisions since the gate result itself is only an enum. Agree on sanitized Tirion action and Sonar analysis references. Current receipts show attempts and gate states only. Verify required GitHub checks and human approvals independently. No auto-merge.

See Development evidence below for the Tirion session. Never count the Omega quickstart, accelerated cycles or synthetic tests as the qualifying run. Live Docker workspace, real repair, Sonar, GitHub publication, six-hour execution, submission and integration README remain unverified.

Validation on Windows with Node 24.24.0 and npm 11.6.2 passed npm ci, npm run test:backend (18 tests) and npm run check (24 tests). Ubuntu passed the two-cycle Omega test and the privileged isolated Docker hello-world test. The merged smoke command stopped at the absent Sonar adapter. The Ubuntu worker account still needs Docker access.

## 23 December host handoff for Person 2

Use one Linux host, one unprivileged account and a local Docker daemon. These preparation commands do not merge branches, publish changes or start a shift. In your P2 checkout, confirm the Docker daemon is reachable without sudo and the image is available.

```bash
node -v
npm -v
git rev-parse HEAD
docker version
docker pull node:24.24.0-bookworm-slim
export TIRION_BIN="${TIRION_BIN:-$HOME/.local/bin/tirion}"
"$TIRION_BIN" --version
"$TIRION_BIN" auth status
npm ci
npx playwright install chromium
node --test tests/workspace.test.ts tests/tirion.test.ts
node scripts/test-workspace.ts
```

Use Node 24.24.0, npm 11 and pnpm 10. Confirm a working browser with the workspace test. For missing system libraries use the Playwright Linux dependency installer with the host owner's approval. Use a separately authenticated, authorized no-extra-cost model on this host. Do not transfer another person's credentials. The isolated Tirion test is a fixture. Confirm real provider support separately before claiming a live repair.

The P1 scheduler currently imports a fixed Omega source build. Run these setup commands once if that directory does not exist. If it exists, inspect its revision and preserve local work.

```bash
(
  set -e
  mkdir -p "$HOME/webmedic-tools"
  cd "$HOME/webmedic-tools"
  git clone https://github.com/future-agi/omega.git omega
  cd omega
  git switch --detach 7a8d395b9aba9d19bbd08053443070005428153a
  pnpm install --frozen-lockfile
  pnpm build
  node --import tsx examples/docs/get-started/hello-no-key.ts
)
```

Send back the tested branch SHA, versions, test summaries and blockers only. Keep credentials and raw logs private. Wait for the approved integrated revision before running the following checks from a separate clean checkout on the same host.

```bash
npm ci
npx playwright install chromium
WEBMEDIC_TEST_OMEGA=1 node --test --test-name-pattern=Omega tests/backend.test.ts
npm run check:merged
```

For live rehearsal export SONAR_PROJECT_KEY=StillWater26_name-webmedic-target-demo and SONAR_ORGANIZATION=stillwater26 along with the other variables above. The scripts do not automatically load .env.example. Check that the target analysis tracks the correct SHA. Do not enable publication or retry. Confirm the worker can actually run a diagnosis, scoped repair, restart, verification and report on the spare rehearsal database. Check the morning report in a browser on the host or through a private loopback tunnel. Keep the laptop plugged in, awake and connected. Run one shift worker only. Use a fresh database for the qualification run, after ensuring there are no outstanding or ambiguous requests against the target. Do not reset reservations to repeat paid work.

## Development evidence

Tirion ChatGPT session sess_9f4925c015c57e7e generated the TypeScript adapter in apps/api/src/report-data.ts for a validated dashboard payload from stored records. Codex corrected terminal event mapping, wired GET /runs/:id/report-data, and added API tests. Tirion displayed $0.10, billing unverified. No token or raw chat transcript included. The handoff message supplies the local commit SHA. Tests passed 18/18 backend and 24/24 full suite. Isolated P3 builder/schema probe passed a clean sample with a temporary filename correction. Integrated dashboard still requires the corrected P3 files and contract-compatible types. Report JSON derives from SQLite records on demand. HTTP 409 means not ready and 503 means generation failed or the module is unavailable. Rich diff evidence requires the P2 sanitized diff contract. Never return raw file contents by arbitrary path.

## Local commit verification

Node 24.24.0 and npm 11 on Windows passed npm run test:backend (19/19) and npm run check (25/25 including backend). The Ubuntu Omega filter passed 2/2, including accelerated dispatch with synthetic adapters. npm run smoke:merged stopped at the missing packages/adapters/sonar/index.ts on this isolated branch. The ordinary worker excludes scheduled jobs, aggregate report IDs are scoped by run, and request receipts track each attempt individually. No live execution, publishing or teammate branch integration occurred.
## Person 2 compatibility

Tested against e1fc81d in an isolated tree. Set WEBMEDIC_TEST_P2=1 and run node --test --test-name-pattern=P2 tests/backend.test.ts with both lanes present. This uses Chromium against the demo and simulates Git and Docker. The generic smoke fixture uses an arbitrary repository and cannot exercise P2's pinned demo.

Keep retries off. The compatibility path supports the pinned demo and attempt 1 only. For live shifts P2 must supply the isolated liveAdapter function (source "live") from packages/adapters/tirion/index.ts. Leave WEBMEDIC_FREE_ACCESS_CONFIRMED=false until free access is verified. Test real Docker restart, candidate repair and verification before starting a six-hour shift.
