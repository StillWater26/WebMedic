# Tirion adapter

M5 can inject a `TirionAdapter` and await one `TirionRequest` at a time. No shared
contract changes are required. The worker retains ownership of the M2 checkout.

```ts
import { createMockTirionAdapter } from "./index.ts";
import { demoSha } from "../../workspace/index.ts";

const invoke = createMockTirionAdapter("#checkout { bottom: 100px; }\n");
const result = await invoke({
  baseSha: demoSha,
  stylesheet: "#checkout { bottom: 20px; }\n",
  prompt: "Keep checkout clear of the mobile chat widget.",
  maxModelRequests: 2,
});
if (result.ok) console.log(result.files, result.diff);
else console.log(result.error);
```

- Supply the pinned base SHA, original UTF-8 `style.css`, a prompt without
  secrets, and a per-turn limit from 1 to 5. Optional `timeoutMs` defaults to
  120000. The repair agent requests 300000 ms, the maximum. An optional `signal` cancels the call.
- `createMockTirionAdapter(replacement?)` exercises patch generation without
  Docker or Tirion. Omit the replacement to test an empty result.
- `createOfflineTirionAdapter(binary)` in `docker.ts` verifies the pinned CSS
  digest and launches the real CLI with a scripted loopback provider. The
  container receives a writable CSS copy, a read-only executable and a
  read-only test script. It has no external network or host credentials.
- `createTirionAdapter(runtime)` accepts trusted worker code only. The runtime
  must isolate the supplied directory at `/target`, pass the prompt over stdin,
  honor the abort signal, stop all processes before returning and report
  cleanup failures. This release supplies no live provider runtime.

A successful call returns a Git unified diff and changed paths. An empty diff
means no change. M5 must reject it before candidate creation. Failures return
a stable error code without raw CLI logs or a usable patch. A cleanup error
requires worker intervention before retrying. No invocation applies a patch to
the checkout, commits changes or updates the queue.

Keep `source` (`mock`, `fixture`, or future `live`) alongside `provider`, `exitCode`
and `usage`. Missing values are `null`. The per-turn model limit does not cap
provider retries or reserve a run budget. Keep model steps and provider attempts
separate. Estimated USD micros are estimates only. Never use fixture values
as live usage. D019 requires P1 reservations and M6 safeguards before live use.

## Checks

Run from the WebMedic root with Node from `.nvmrc` and Git installed.

```sh
node --test tests/tirion.test.ts
# Keep the pinned demo checkout in ../webmedic-target-demo
node scripts/test-tirion.ts
```

The second command needs a local demo clone containing the pinned commit,
a non-root Linux user, local Docker with `node:24.24.0-bookworm-slim` cached,
and a Linux Tirion executable at `~/.local/bin/tirion` or `TIRION_BIN`.
It reads the pinned Git blob, runs the isolated fixture, prints the patch
and checks it with `git apply --check` in a private temporary directory.
No provider account, running demo server or deployed site is required.
