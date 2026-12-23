# Checkout workspace

From WebMedic's root, select the Node version in `.nvmrc` and install WebMedic
dependencies and Playwright Chromium as described in the root README.

```bash
node --test tests/workspace.test.ts
node scripts/test-workspace.ts
```

The first command uses real temporary directories with simulated Git, Docker
and HTTP responses. The second clones the published demo at the D015 revision,
runs it, checks both viewports with Chromium, prints the evidence directory
and removes the workspace. It requires Linux, Git, access to a local Docker
daemon and outbound access to GitHub, the Node image and npm registry.
Use a host worker with its own local loopback and filesystem visible to Docker.
The script can pull the image and install dependencies. It never pushes changes.

## Worker integration

```ts
import { prepareWorkspace } from "./packages/workspace/index.ts";
import { checkout } from "./scripts/checkout.ts";
import { diagnose } from "./packages/agents/ux/index.ts";

const workspace = await prepareWorkspace(project, run.baseSha, {
  signal: startupSignal,
  timeoutMs: 120_000,
});
try {
  const report = await diagnose(browser, checkout(workspace.targetUrl), {
    runId: run.id,
  });
  // Keep workspace.directory and the URL alive until verification and
  // any required publishing finish. The worker owns the browser.
} finally {
  await workspace.cleanup();
}
```

Use the exported `demoProject` and `demoSha` for the current fixture.
The only approved repository is `https://github.com/StillWater26/webmedic-target-demo.git`
on `main` with profile `vite-react`. Supply a lowercase 40-character commit
SHA reachable from the cloned remote branch. The checkout has a detached HEAD.
The worker is responsible for selecting the run's project and trusted revision.
See the [UX worker interface](../../UX-AGENT.md) for evidence paths and errors.

The startup deadline covers cloning, checkout, container creation, dependency
installation and readiness. The application runs as the image's unprivileged
Node user with read-only source, hidden Git metadata and disposable writable
storage for npm and dependencies. Docker publishes port 5173 on a dynamically
assigned IPv4 loopback port. The manager waits for a direct HTTP 200 at the root.
The application has outbound network access. Do not use this profile for arbitrary
repositories. There is no repair or enforcement of repair paths in this module.

Startup failure triggers cleanup automatically. After success, always await
`cleanup()`, including after cancellation or failed verification. The startup
signal only applies until the handle is returned. Cleanup is idempotent and
can be retried if Docker is unavailable. `WorkspaceError.stage` identifies
config, prepare, clone, checkout, create, start, ready or cleanup. Its `code`
is failed, timeout or cancelled. Inspect `cause` locally for diagnostics.
A simultaneous startup and cleanup failure preserves both in an AggregateError.
The manager has no persistent crash recovery. A hard-killed worker may leave
a webmedic-prefixed Docker container and temporary directory for reconciliation.

## Planned Person 3 handoff

The current runner covers diagnosis. Person 3's verifier at `6246ab6` accepts
`verify({ issue, candidateSha, url, cwd, runDir })`. Pass a clean candidate checkout
at the exact full SHA. The URL must serve that checkout. Use the diagnosis run
directory for persistent evidence. P1 owns cleanup after verification and any
required publication.

M2's host checkout lacks the installed dependencies. Its app container hides
Git metadata and mounts source read-only. For verification, plan a separate
isolated environment containing Git, Chromium, trusted verifier code and the
locked dependencies under `cwd/node_modules`. Allow temporary build output
and resolve the URL from inside the verifier. Keep the verifier signature unchanged.
No candidate creation or verification runtime is implemented in M2.
