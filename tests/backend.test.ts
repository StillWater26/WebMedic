import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { Store, task } from "../packages/storage/index.ts";
import { Issue } from "../packages/contracts/index.ts";
import { queue } from "../packages/issues/index.ts";
import sample from "../packages/contracts/fixtures/checkout.json" with { type: "json" };
import { execute } from "../apps/worker/src/runner.ts";
import { type Modules, loadModules } from "../apps/worker/src/modules.ts";
import { api } from "../apps/api/src/index.ts";
import { reportData, reportAttempts } from "../apps/api/src/report-data.ts";
import { fixtures } from "../apps/worker/src/fixture.ts";
import { publish, required } from "../packages/adapters/github/index.ts";

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "wm-test-"));
  const db = new Store(join(root, "state.sqlite"));
  t.after(() => {
    if (db.db.isOpen) db.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const create = () =>
    db.enqueue(
      {
        id: "demo",
        repo: "fixture",
        baseBranch: "main",
        routes: ["/cart"],
        allowedPaths: ["style.css"],
        runnerProfile: "demo",
      },
      "a".repeat(40),
      root,
      "fixture",
    );
  const j = create(),
    issue = Issue.parse({ ...sample, runId: j.run.id });
  const modules: Modules = {
    ...fixtures,
    async diagnose() {
      return [issue];
    },
    async verify({ issue, candidateSha }) {
      return {
        issueId: issue.id,
        candidateSha,
        gate: "pending",
        checks: required.map((name) => ({
          name,
          result: "pass",
          evidence: [],
        })),
      };
    },
  };
  return { db, j, create, issue, modules, root };
}
test("replay twice, exclusive owner, reopen", (t) => {
  const { db, j, issue } = setup(t);
  for (let i = 0; i < 2; i++) {
    queue(j.issues, j.run.id, [{ ...issue, id: "UX-" + i }]);
    task(j, "diagnose");
    db.save(j, "replay", "Replay");
  }
  const owner = db.lock();
  assert.throws(() => db.lock());
  owner.close();
  db.db.close();
  const again = new Store(db.file);
  try {
    const saved = again.next("fixture")!;
    assert.equal(saved.tasks.length, 1);
    assert.equal(saved.issues.length, 1);
    assert.deepEqual(
      saved.events.map((e) => e.seq),
      [1, 2, 3],
    );
  } finally {
    again.db.close();
  }
});
test("interrupted repair never repeats request", async (t) => {
  const { db, j, issue, modules } = setup(t);
  j.run.status = "running";
  j.reserved = true;
  j.issues.push(issue);
  task(j, "repair");
  db.save(j, "repair", "Reserved");
  let calls = 0;
  modules.repair = async () => {
    calls++;
    throw Error();
  };
  const saved = db.next("fixture")!;
  await execute(db, saved, { load: async () => modules });
  await execute(db, saved, { load: async () => modules });
  assert.equal(calls, 0);
  assert.equal(saved.issues[0].status, "needs_review");
  assert.equal(db.next("fixture"), undefined);
});
test("missing modules fail visibly with safe report", async (t) => {
  const { db, j } = setup(t);
  await execute(db, j, {
    load: async () => {
      throw Error("secret");
    },
  });
  assert.equal(j.run.status, "failed");
  assert.doesNotMatch(j.markdown!, /secret/);
  assert.match(j.markdown!, /module loading/);
  if (!process.env.WEBMEDIC_SKIP_IMPORT_TEST)
    await loadModules(db).catch((e) =>
      assert.equal(e.code, "ERR_MODULE_NOT_FOUND"),
    );
});
for (const outcome of [
  "clean",
  "deferred",
  "no candidate",
  "missing",
  "wrong SHA",
  "throw",
  "pending",
  "fail",
  "pass",
]) {
  test(outcome, async (t) => {
    const { db, j, modules } = setup(t);
    let closed = false,
      repaired = false;
    modules.prepareTarget = async () => ({
      cwd: j.runDir,
      url: "http://localhost:5173",
      restart: async () => "http://localhost:5179/",
      close: async () => {
        closed = true;
      },
    });
    if (outcome === "clean") modules.diagnose = async () => [];
    if (outcome === "deferred") j.run.budget.maxRequests = 0;
    modules.repair = async (input) => {
      repaired = true;
      const r = await fixtures.repair(input);
      if (outcome === "no candidate") delete r.attempt.candidateSha;
      return r;
    };
    const verify = modules.verify;
    modules.verify = async (input) => {
      assert.equal(input.url, "http://localhost:5179/");
      if (outcome === "throw") throw Error("private");
      const v = await verify(input);
      if (outcome === "missing") v.checks.pop();
      if (outcome === "wrong SHA") v.candidateSha = "c".repeat(40);
      return v;
    };
    modules.getGate = async () =>
      outcome === "pass" ? "pass" : outcome === "fail" ? "fail" : "pending";
    await execute(db, j, { load: async () => modules });
    assert.ok(closed && j.markdown);
    assert.equal(repaired, !["clean", "deferred"].includes(outcome));
    assert.equal(
      j.run.status,
      ["throw", "wrong SHA"].includes(outcome) ? "failed" : "completed",
    );
    assert.equal(
      j.issues[0]?.status,
      outcome === "clean"
        ? undefined
        : outcome === "deferred"
          ? "deferred"
          : outcome === "pending"
            ? "gate_pending"
            : outcome === "pass"
              ? "ready_for_review"
              : "needs_review",
    );
  });
}
test("API queue without worker then real fixture evidence and Markdown", async (t) => {
  const { db, create, root } = setup(t);
  const server = api(
    db,
    async () => create(),
    (job) =>
      reportData(job, async () => ({
        buildWebMedicReportData: (input) => input,
        parseWebMedicReport: (value) => value,
      })),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const url = "http://127.0.0.1:" + addr.port + "/runs";
  const post = (body: string, origin = "http://127.0.0.1:5174") =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin },
      body,
    });
  assert.equal((await post("{}", "https://evil.invalid")).status, 403);
  assert.equal((await post('{"repo":"other"}')).status, 400);
  const response = await post("{}");
  assert.equal(response.status, 202);
  const { runId } = await response.json();
  const path = url + "/" + runId;
  assert.equal((await (await fetch(url)).json())[0].id, runId);
  assert.equal((await fetch(path + "/report")).status, 409);
  assert.equal((await fetch(path + "/report-data")).status, 409);
  const j = db.get(runId)!;
  assert.equal(j.run.status, "queued");
  await execute(db, j, { load: async () => fixtures });
  assert.equal(j.run.status, "completed", JSON.stringify(j.events));
  const detail = await (await fetch(path)).json();
  assert.equal(detail.mode, "fixture");
  assert.equal(detail.runDir, undefined);
  assert.deepEqual(
    await (await fetch(path + "/events")).json(),
    db.get(runId)!.events,
  );
  assert.match(await (await fetch(path + "/report")).text(), /Fixture/);
  const payload = await (await fetch(path + "/report-data")).json();
  assert.equal(payload.mode, "sample");
  assert.equal(payload.run.finishedAt, j.events.at(-1)?.at);
  assert.equal(payload.runDir, undefined);
  assert.equal(payload.project, undefined);
  assert.equal(payload.results[0].candidateSha, j.results[0].candidateSha);
  const evidence = (p: string) =>
    fetch(path + "/evidence?path=" + encodeURIComponent(p));
  assert.equal(
    (await evidence(j.issues[0].evidence[0].path)).headers.get("content-type"),
    "image/png",
  );
  assert.notEqual((await evidence("../x.png")).status, 200);
  assert.equal((await evidence("report.md")).status, 404);
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "x.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  symlinkSync(outside, join(j.runDir, "link"), "junction");
  j.issues[0].evidence.push({ kind: "screenshot", path: "link/x.png" });
  db.save(j, "test", "Registered link");
  assert.equal((await evidence("link/x.png")).status, 404);
});
test("real Git checks with mock transport reuse one verified draft", async (t) => {
  const { db, j, modules } = setup(t);
  const cwd = join(j.runDir, "checkout");
  mkdirSync(cwd);
  modules.prepareTarget = async (input) => ({
    ...(await fixtures.prepareTarget(input)),
    cwd,
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-b", "main");
  function commit(content: string) {
    writeFileSync(join(cwd, "style.css"), content);
    git("add", "style.css");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "synthetic",
    );
    return git("rev-parse", "HEAD");
  }
  j.run.baseSha = commit("a{}");
  git("switch", "-c", "webmedic/" + j.run.id);
  const sha = commit("b{}");
  modules.repair = async (input) => {
    const r = await fixtures.repair(input);
    r.attempt.candidateSha = sha;
    return r;
  };
  let pushes = 0,
    creates = 0,
    existing: string | undefined;
  const remote = {
    base: async () => j.run.baseSha,
    find: async () => existing,
    push: async () => {
      pushes++;
    },
    create: async () => {
      creates++;
      return (existing = "https://github.com/example/demo/pull/1");
    },
  };
  j.mode = "live";
  db.save(j, "test", "Synthetic live adapter test");
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {Store} from './packages/storage/index.ts'
    import {execute} from './apps/worker/src/runner.ts'
    import {fixtures} from './apps/worker/src/fixture.ts'
    import sample from './packages/contracts/fixtures/checkout.json' with {type:'json'}
    const db=new Store(process.argv[1]),owner=db.lock(),j=db.get(process.argv[2])
    await execute(db,j,{load:async()=>({...fixtures,
      prepareTarget:async input=>({...await fixtures.prepareTarget(input),cwd:process.argv[3],restart:async()=>{process.send('checkpoint');return new Promise(()=>setInterval(()=>{},5000))}}),
      diagnose:async()=>[{...sample,runId:j.run.id}],
      repair:async input=>{const r=await fixtures.repair(input);r.attempt.candidateSha=process.argv[4];return r}
    })})
    owner.close()
  `,
      db.file,
      j.run.id,
      cwd,
      sha,
    ],
    { stdio: ["ignore", "ignore", "inherit", "ipc"] },
  );
  const exited = once(child, "exit");
  try {
    await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(20000) }),
      exited.then(() => {
        throw Error("worker exited before checkpoint");
      }),
    ]);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
  const lock = db.lock();
  lock.close();
  Object.assign(j, db.get(j.run.id));
  assert.equal(j.attempts[0].candidateSha, sha);
  assert.equal(j.requests, 1);
  const restore = modules.prepareTarget;
  modules.prepareTarget = async input => {
    assert.equal(input.baseSha, j.run.baseSha);
    assert.equal(input.resumeSha, sha);
    return restore(input);
  };
  let repeats = 0;
  modules.repair = async () => {
    repeats++;
    throw Error("duplicate");
  };
  modules.getGate = async () => "pass";
  await execute(db, j, {
    load: async () => modules,
    remote: () => remote,
    projectKey: "demo",
  });
  assert.ok(existing);
  assert.equal(repeats, 0);
  assert.equal(j.results[0].candidateSha, sha);
  const lost = structuredClone(j);
  lost.run.status = "running";
  delete lost.results[0].prUrl;
  await execute(db, lost, {
    load: async () => modules,
    remote: () => remote,
    projectKey: "demo",
  });
  assert.equal(lost.results[0].prUrl, existing);
  assert.equal(j.results[0].prUrl, existing);
  assert.equal(await publish(j, remote), existing);
  assert.equal(pushes, 1);
  assert.equal(creates, 1);
  const check = j.results[0].checks.pop()!;
  await assert.rejects(publish(j, remote));
  j.results[0].checks.push(check);
  writeFileSync(join(cwd, "bad.txt"), "extra");
  await assert.rejects(publish(j, remote));
  j.mode = "fixture";
  await assert.rejects(publish(j, remote));
});

import {
  dispatch,
  evidence,
  shiftId,
  type Shift,
} from "../apps/worker/src/shift.ts";
if (process.env.WEBMEDIC_TEST_OMEGA === "1")
  test("Omega dispatches two actual cycles and suppresses the duplicate", async (t) => {
    const { db, j, create, modules } = setup(t);
    const keys = new Set<string>();
    let repairs = 0;
    const work = async (key: string) => {
      assert.ok(!keys.has(key));
      keys.add(key);
      const job = keys.size === 1 ? j : create();
      job.mode = "live";
      await execute(db, job, {
        load: async () => ({
          ...modules,
          diagnose: async () => [Issue.parse({ ...sample, runId: job.run.id })],
          repair: async (input) => {
            repairs++;
            const result = await fixtures.repair(input);
            delete result.attempt.candidateSha;
            return result;
          },
        }),
      });
      assert.equal(job.run.status, "completed");
      return true;
    };
    await dispatch("offline-test", undefined, work, 2000);
    const last = new Date().toISOString();
    await dispatch("offline-test", last, work, 2000);
    assert.equal(keys.size, 1);
    await new Promise((resolve) => setTimeout(resolve, 2200));
    await dispatch("offline-test", last, work, 2000);
    assert.equal(keys.size, 2);
    assert.equal(repairs, 1);
  });
import { validate, exportReviewed } from "../apps/worker/src/submission.ts";
import { randomUUID, createHash } from "node:crypto";
test("export requires six hours, reviewed hashes, continuous live cycles and a fresh destination", (t) => {
  const { j, root, db } = setup(t);
  assert.throws(() => shiftId("submission"));
  assert.throws(() => shiftId("../escape"));
  const time = (i: number) => new Date(i * 300000).toISOString();
  const jobs = Array.from({ length: 73 }, (_, i) => {
    const job = structuredClone(j);
    job.mode = "live";
    job.run.status = "completed";
    job.shiftId = "test";
    job.run.id = randomUUID();
    job.events = ["dispatch", "diagnose_done", "completed"].map((type, k) => ({
      ...job.events[0],
      type,
      runId: job.run.id,
      seq: k + 1,
      at: time(i),
    }));
    return job;
  });
  const s: Shift = {
    id: "test",
    build: "b".repeat(40),
    repo: j.project.repo,
    projectKey: "test",
    startUtc: time(0),
    endUtc: time(72),
    heartbeat: time(72),
    stop: false,
    interrupted: false,
    runIds: jobs.map((j) => j.run.id),
    epochs: jobs.map((j) => j.run.id),
  };
  validate(s, jobs);
  const dir = join(root, "test");
  mkdirSync(dir);
  const review = join(root, "review.json");
  assert.throws(
    () => exportReviewed(dir, { ...s, interrupted: true }, jobs, review),
    /interrupted/,
  );
  jobs[1].mode = "fixture";
  assert.throws(() => exportReviewed(dir, s, jobs, review), /mixed/);
  jobs[1].mode = "live";
  const files: Record<string, string> = {};
  for (const job of jobs)
    db.db
      .prepare("INSERT INTO jobs VALUES(?,?)")
      .run(job.run.id, JSON.stringify(job));
  evidence(db, s, dir);
  writeFileSync(join(dir, "morning-report.md"), "synthetic");
  for (const name of [
    "execution.jsonl",
    "checkpoints.json",
    "tirion-actions.jsonl",
    "sonar-results.json",
    "morning-report.md",
  ]) {
    files[name] = createHash("sha256")
      .update(readFileSync(join(dir, name)))
      .digest("hex");
  }
  writeFileSync(
    review,
    JSON.stringify({ files, checks: ["https://github.com/test/demo/pull/1"] }),
  );
  exportReviewed(dir, s, jobs, review);
  assert.throws(() => exportReviewed(dir, s, jobs, review), /EEXIST/);
  writeFileSync(join(dir, "execution.jsonl"), "changed");
  assert.throws(() => exportReviewed(dir, s, jobs, review), /outdated/);
});
test("stable fingerprint prevents repeat reservation across child runs", (t) => {
  const { db, j, create } = setup(t);
  j.mode = "live";
  j.reserved = true;
  j.fingerprint = "repo/base/chat";
  db.save(j, "repair", "Reserved");
  const next = create();
  next.fingerprint = j.fingerprint;
  assert.equal(db.prior(next)?.id, j.run.id);
  next.fingerprint = "repo/changed/chat";
  assert.equal(db.prior(next), undefined);
});

import { gateFor } from "../apps/worker/src/runner.ts";
test("Sonar timeout and errors are unknown", async () => {
  assert.equal(
    await gateFor(
      { ...fixtures, getGate: async () => new Promise(() => {}) },
      "test",
      "sha",
      10,
    ),
    "unknown",
  );
  assert.equal(
    await gateFor(
      {
        ...fixtures,
        getGate: async () => {
          throw Error();
        },
      },
      "test",
      "sha",
    ),
    "unknown",
  );
});
test("opt-in retry validates cumulative Git diff and reuses the first draft", async (t) => {
  const { j, db, modules } = setup(t);
  const cwd = join(j.runDir, "target");
  mkdirSync(cwd);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  function commit(css: string) {
    writeFileSync(join(cwd, "style.css"), css);
    git("add", "style.css");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "test",
    );
    return git("rev-parse", "HEAD");
  }
  git("init", "-b", "main");
  j.run.baseSha = commit("#checkout {\n  bottom: 20px;\n}\n");
  git("switch", "-c", "webmedic/" + j.run.id);
  j.mode = "live";
  j.run.budget.maxAttemptsPerIssue = j.run.budget.maxRequests = 2;
  modules.prepareTarget = async (input) => ({
    ...(await fixtures.prepareTarget(input)),
    cwd,
  });
  modules.getFindings = async () => [
    { key: "id", path: "style.css", message: "checkout overlaps chat" },
    { key: "ignore", path: "other.ts", message: "checkout" },
  ];
  modules.repair = async (input) => {
    assert.equal(input.findings?.length, 1);
    assert.equal(input.baseSha, git("rev-parse", "HEAD"));
    const r = await fixtures.repair(input);
    r.attempt.attempt = input.attempt;
    r.attempt.candidateSha = commit(input.attempt === 1 ? "#checkout {\n  bottom: 100px;\n}\n" : "/* private text */\nbody{}\n");
    return r;
  };
  modules.getGate = async ({ candidateSha }) =>
    candidateSha === j.results[0].candidateSha ? "fail" : "pass";
  let pushes = 0,
    creates = 0,
    url: string | undefined;
  const remote = {
    base: async () => j.run.baseSha,
    find: async () => url,
    push: async () => {
      pushes++;
    },
    create: async () => {
      creates++;
      return (url = "https://github.com/example/demo/pull/1");
    },
  };
  await execute(db, j, {
    load: async () => modules,
    projectKey: "demo",
    retry: true,
    remote: () => remote,
  });
  assert.equal(j.run.status, "completed", JSON.stringify(j.events));
  const attempts = reportAttempts(db.get(j.run.id)!);
  assert.match(attempts[0].diff ?? "", /bottom: 100px/);
  assert.equal(attempts[1].diff, undefined);
  assert.equal(attempts[1].applied, false);
  const stale = structuredClone(j);
  stale.attempts[0].candidateSha = "0".repeat(40);
  assert.equal(reportAttempts(stale)[0].diff, undefined);
  assert.equal(pushes, 2);
  assert.equal(creates, 1);
  assert.equal(j.requests, 2);
  assert.deepEqual(
    j.usage?.map((x) => x.requests),
    [1, 1],
  );
  assert.equal(j.results[1].prUrl, j.results[0].prUrl);
  assert.equal(j.issues[0].status, "ready_for_review");
});

import { aggregateRuns } from "../apps/worker/src/shift.ts";
test("local queue leaves interrupted shifts to Omega and reports isolate identical issue IDs", (t) => {
  const { db, j, create, issue } = setup(t);
  j.shiftId = "night01";
  j.run.status = "running";
  j.issues = [issue];
  db.save(j, "repair", "Reserved");
  assert.equal(db.next("fixture"), undefined);
  const other = create();
  other.issues = [{ ...issue, runId: other.run.id }];
  db.save(other, "repair", "Reserved");
  assert.equal(db.next("fixture")?.run.id, other.run.id);
  const [a, b] = aggregateRuns([j, other]);
  assert.notEqual(a.issues[0].id, b.issues[0].id);
  assert.equal(a.events.at(-1)?.issueId, a.issues[0].id);
  assert.equal(j.issues[0].id, issue.id);
});

import { budgetStore } from "../packages/storage/ledger.ts";
import { person2 } from "../apps/worker/src/person2.ts";
import { createServer as viteServer } from "vite";
test("durable P2 ledger rolls back duplicates and rejects lost state", async (t) => {
  const { db, j } = setup(t);
  const id = j.run.id,
    store = budgetStore(db);
  const entry = {
    runId: id,
    issueId: "ux",
    attempt: 1,
    idempotencyKey: "once",
    state: "reserved" as const,
  };
  await store.transaction(id, (data) => data.entries.push(entry));
  await assert.rejects(
    store.transaction(id, (data) => data.entries.push(entry)),
    /Duplicate/,
  );
  const reopened = new Store(db.file);
  try {
    assert.equal(
      await budgetStore(reopened).transaction(id, (d) => d.entries.length),
      1,
    );
  } finally {
    reopened.db.close();
  }
  db.db.prepare("DELETE FROM repair_budget WHERE id=?").run(id);
  await assert.rejects(
    store.transaction(id, () => 0),
    /missing/,
  );
});
if (process.env.WEBMEDIC_TEST_P2 === "1")
  test("P2 checkout, browser diagnosis, restart and durable free-access deferral", async (t) => {
    const { db, j } = setup(t);
    const p2 = await import(
      new URL("../packages/workspace/index.ts", import.meta.url).href
    );
    j.mode = "live";
    j.project = p2.demoProject;
    j.run.baseSha = p2.demoSha;
    j.run.projectId = j.project.id;
    const server = await viteServer({
      root: "demo",
      server: { host: "127.0.0.1", port: 5188 },
    });
    await server.listen();
    t.after(() => server.close());
    const url = server.resolvedUrls!.local[0];
    const builds: string[][] = [];
    let restarts = 0,
      closed = 0;
    const lane = await person2(db, {
      freeAccessConfirmed: false,
      command: async (tool, args, cwd) => {
        if (tool === "git") {
          if (args[0] === "clone") mkdirSync(join(cwd, "target"));
          return args.includes("rev-parse") ? p2.demoSha : "";
        }
        if (args[0] === "exec") builds.push(args);
        if (args[0] === "restart") restarts++;
        if (args[0] === "rm") closed++;
        if (args[0] === "port") return "127.0.0.1:" + new URL(url).port;
        return "running";
      },
    });
    const context = { runId: j.run.id, runDir: j.runDir };
    const target = await lane.prepareTarget({
      ...context,
      baseSha: j.run.baseSha,
      project: j.project,
    });
    try {
      assert.equal(await target.restart(), url);
      await target.build!();
      const issues = await lane.diagnose({ ...context, url });
      assert.equal(issues.length, 1);
      assert.match(issues[0].title, /#chat/);
      j.reserved = true;
      db.save(j, "repair", "Intent");
      const result = await lane.repair({
        ...context,
        cwd: target.cwd,
        baseSha: j.run.baseSha,
        project: j.project,
        budget: j.run.budget,
        issue: issues[0],
        attempt: 1,
      });
      assert.ok(result.deferred);
      assert.equal(result.requests, 0);
      assert.equal(
        await budgetStore(db).transaction(
          j.run.id,
          (d) => d.deferrals[0].reason,
        ),
        "free_access_unconfirmed",
      );
    } finally {
      await target.close();
    }
    await assert.rejects(target.build!(), /No owned container/);
    assert.equal(builds.length, 2);
    assert.deepEqual(builds[0].slice(2), ["node", "/app/node_modules/typescript/bin/tsc", "--noEmit"]);
    assert.deepEqual(builds[1].slice(-3), ["build", "--outDir", "/app/node_modules/.webmedic-dist"]);
    assert.equal(restarts, 1);
    assert.equal(closed, 1);
  });
