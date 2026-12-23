# WebMedic

When a shopper taps **Checkout** on the [demo store](https://github.com/StillWater26/webmedic-target-demo), the chat widget can intercept the tap. WebMedic reproduces the problem, proposes a CSS repair and checks that shoppers can still use both controls on mobile and desktop.

[Open the read-only dashboard](https://aryashi17.github.io/webmedic-dashboard/) · [Inspect the worker](apps/worker/src/runner.ts) · [Read the setup guide](apps/worker/HANDOFF.md)

The public dashboard shows repository activity and published shift evidence. A green check on WebMedic's main branch covers WebMedic itself. Each proposed repair needs its own quality gate on the target repository.

## AI tools used besides Tirion

- **OpenAI Codex** helped integrate the report API, fix dashboard and recovery issues, write and run tests, and prepare documentation.
- **ChatGPT** helped generate the [report data adapter](apps/api/src/report-data.ts) through a Tirion session documented in the [worker guide](apps/worker/HANDOFF.md#development-evidence).

These contributions describe development work. The live setup below uses Ollama and Qwen 2.5 3B as a configuration example. Check the shift evidence to see which model actually ran.

## What the agents do

These are stages of one worker. Omega schedules checkout cycles on Linux. You start the worker once for the shift.

| Agent | Task | What to review |
| --- | --- | --- |
| UX Scout | Uses Playwright to try checkout and chat on mobile and desktop. | Browser observations and screenshots of the obstruction. |
| Diagnostician | Turns the observed failure into an issue with a suspected cause and acceptance checks. | The issue and the behavior a repair must preserve. |
| Repair Surgeon | Reserves a repair attempt and gives Tirion an isolated copy of the allowed file, `style.css`. | The proposed change and candidate Git revision, if created. |
| Verifier | Checks the candidate revision, retries both controls at both sizes, builds the store and tests cart persistence. | Six local checks, recorded evidence and the Sonar gate for that revision. |

The Morning Report summarizes what happened and what needs human review. Missing evidence or a pending gate leaves the repair unverified. WebMedic never auto-merges a change.

## Try a simulated run locally

**Quick preview** — After installing dependencies with `npm ci`, run `npm run demo` to open the sample dashboard. This starts only the web interface. If the dashboard is already running, [open the demo directly](http://127.0.0.1:5174/?fixture=dashboard).

Use Node 24.24 and npm 11. Run these commands from the repository root in a separate development checkout. The fixture starts a local API and worker with simulated browser and repair results. It needs no model or credentials.

**Terminal 1**

~~~sh
npm ci
npx playwright install chromium
npm run fixture
~~~

**Terminal 2**

~~~sh
npx vite --config apps/dashboard/vite.config.ts
~~~

**Terminal 3** — queue a fixture only while the fixture API is running on port 3001.

~~~sh
node -e "fetch('http://127.0.0.1:3001/runs',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json()).then(d=>console.log(d.runId?'http://127.0.0.1:5174/?runId='+d.runId:d))"
~~~

Open the printed URL. Follow the execution feed, then open **Verification** and **Morning Report** when processing finishes. The [default dashboard](http://127.0.0.1:5174/) hides simulated runs. For a UI-only preview, run Terminal 2 after installing dependencies and open the [sample dashboard](http://127.0.0.1:5174/?fixture=dashboard).

## Run the live agents on Linux

Use a clean, dedicated checkout on local disk with Git, non-root Docker access, Chromium, the Tirion CLI and a built Omega checkout. Follow the [worker setup guide](apps/worker/HANDOFF.md) for the pinned Omega build under ~/webmedic-tools/omega. Install dependencies with npm ci and npx playwright install chromium. Close any fixture processes in this checkout first.

### 1. Configure the target and local provider

Run in Bash from the repository root. The worker reads exported variables directly. It does not load .env files. Keep any required SONAR_TOKEN private. The example uses the demo store's Sonar project and a preloaded tool-capable model. Substitute your installed model tag if needed.

~~~bash
export WEBMEDIC_MODE=live WEBMEDIC_PUBLISH=false WEBMEDIC_RETRY=false
export WEBMEDIC_REPO=https://github.com/StillWater26/webmedic-target-demo.git WEBMEDIC_BRANCH=main
export SONAR_PROJECT_KEY=StillWater26_name-webmedic-target-demo SONAR_ORGANIZATION=stillwater26
export TIRION_BIN="$(command -v tirion)"
"$TIRION_BIN" --version
export WEBMEDIC_OLLAMA_MODEL=qwen2.5:3b
docker inspect -f '{{.HostConfig.NetworkMode}}' webmedic-ollama
docker exec webmedic-ollama ollama list
~~~

Continue only if the running container reports network mode **none**, the model is listed and you have confirmed free local access. Publishing and retries stay disabled. One reserved Tirion invocation allows up to four model steps. The worker does not automatically repeat a reserved invocation.

### 2. Rehearse before starting the clock

~~~bash
export WEBMEDIC_FREE_ACCESS_CONFIRMED=true
WEBMEDIC_TEST_OMEGA=1 WEBMEDIC_TEST_P2=1 npm run check:merged
node scripts/test-tirion.ts
node scripts/test-recovery.ts
node scripts/test-live.ts
git status --porcelain
~~~

Stop at any failed check. The last script exercises the local model in a separate rehearsal directory. Look for **Local AI rehearsal passed** and an empty Git status. Rehearsals and accelerated scheduler tests do not count toward the six-hour interval.

### 3. Start one uninterrupted shift

Use a fresh database and unused shift ID. Keep the terminal open and the machine awake and connected. Leave the checkout unchanged until completion.

~~~bash
mkdir -p "$HOME/webmedic-state"
export WEBMEDIC_DB="$HOME/webmedic-state/night01.sqlite" WEBMEDIC_RUNS="$PWD/runs"
npm run shift -- start night01
~~~

Omega checks the schedule every five minutes. Allow the worker to finish a dispatch at least six hours after startup. To inspect progress from a second Bash terminal in the same checkout, run

~~~bash
export WEBMEDIC_MODE=live WEBMEDIC_DB="$HOME/webmedic-state/night01.sqlite" WEBMEDIC_RUNS="$PWD/runs"
npm run shift -- status night01
~~~

### 4. Recover or publish evidence

**After an unexpected interruption**, restore the original environment, checkout, database and runs directory. Confirm the old worker has exited, then run **npm run shift -- resume night01** to continue from saved checkpoints. A resumed interval is ineligible for the uninterrupted run. Use a fresh ID and database for a new attempt. Demonstrate recovery separately with **node scripts/test-recovery.ts**.

**After normal completion**, validate the shift in the original shell.

~~~bash
npm run shift -- validate night01
~~~

Review the logs and screenshots privately. Follow the [export instructions](apps/worker/HANDOFF.md) to prepare the file hashes and verified links in ~/review.json. Then run

~~~bash
npm run shift -- export night01 "$HOME/review.json"
~~~

Inspect the export before publishing. The public dashboard reads runs/submission/night01/manifest.json from main and links to the Morning Report, timeline, checkpoints, repair attempts and gate results. Keep the database, raw run directory, provider transcripts and secrets private.

## Run the checks

    npm run check:merged
    npx tsc -p apps/dashboard
    npx vite build --config apps/dashboard/vite.config.ts

Set WEBMEDIC_TEST_P2=1 to include the compatibility test. The offline smoke uses a local control and simulated checkout transport and Docker lifecycle. Browser regression tests need the three disposable targets described in tests/verification.test.ts.
