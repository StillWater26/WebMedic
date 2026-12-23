import { createServer } from "node:http";
import { reportData, reportAttempts } from "./report-data.ts";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, openStore, pin, root } from "../../worker/src/config.ts";
import { safePath } from "../../worker/src/runner.ts";
import type { Job, Store } from "../../../packages/storage/index.ts";

function png(j: Job, path: string) {
  const items = [
    ...j.issues.flatMap((i) => i.evidence),
    ...j.results.flatMap((v) => v.checks.flatMap((c) => c.evidence)),
  ];
  if (
    !safePath(path) ||
    !path.endsWith(".png") ||
    !items.some((e) => e.path === path && e.kind === "screenshot")
  )
    throw Error();
  let file = j.runDir;
  for (const part of ["", ...path.split("/")]) {
    file = join(file, part);
    if (lstatSync(file).isSymbolicLink()) throw Error();
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16000000) throw Error();
  const data = readFileSync(file);
  if (data.readBigUInt64BE() !== 0x89504e470d0a1a0an) throw Error();
  return data;
}
function redact(s: string) {
  if (
    /(?:bearer\s+|(?:token|secret|password|api[_-]?key)\s*[:=]|sk-[\w-]{8,}|-----BEGIN .*PRIVATE KEY|\\\\[^\\]+\\|https?:\/\/[^/\s]+@)/i.test(
      s,
    )
  )
    return "[private]";
  for (const [key, value] of Object.entries(process.env))
    if (value && /TOKEN|SECRET|PASSWORD|API_KEY/.test(key))
      s = s.replaceAll(value, "[private]");
  return s.replace(
    /(?:\b[A-Za-z]:[\\/]|\/(?:home|Users|tmp|var|root|etc|opt|mnt)\/)[^\s"]+|(?:gh[pousr]_|github_pat_)[\w-]+/gi,
    "[private]",
  );
}
export function api(
  db: Store,
  enqueue: () => Promise<Job>,
  buildReport: (job: Job) => Promise<unknown> = reportData,
) {
  return createServer(async (req, res) => {
    const send = (code: number, data: unknown, mime = "application/json") => {
      res.writeHead(code, {
        "Content-Type": mime,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(
        Buffer.isBuffer(data)
          ? data
          : mime === "application/json"
            ? JSON.stringify(data, (_, v) =>
                typeof v === "string" ? redact(v) : v,
              )
            : redact(String(data)),
      );
    };
    const error = (code: number) =>
      send(code, {
        error:
          code === 409
            ? "Report not ready"
            : code === 404
              ? "Not found"
              : "Request failed",
      });
    try {
      const port = req.socket.localPort;
      if (
        req.socket.remoteAddress !== "127.0.0.1" ||
        !["127.0.0.1:" + port, "localhost:" + port, "127.0.0.1:5174"].includes(
          req.headers.host || "",
        ) ||
        (req.headers.origin &&
          !["http://127.0.0.1:5174", "http://127.0.0.1:" + port].includes(
            req.headers.origin,
          ))
      )
        return error(403);
      const raw = req.url || "";
      if (
        !raw.startsWith("/") ||
        raw.includes("..") ||
        raw.includes("\\") ||
        raw.split("?")[0].includes("%")
      )
        return error(400);
      const u = new URL(raw, "http://127.0.0.1");
      if (req.method === "POST" && raw === "/runs") {
        if (req.headers["content-type"]?.split(";")[0] !== "application/json")
          return error(400);
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 256) return error(413);
        }
        if (!/^\s*\{\s*\}\s*$/.test(body)) return error(400);
        return send(202, { runId: (await enqueue()).run.id });
      }
      if (req.method !== "GET") return error(405);
      if (raw === "/sessions") {
        const exists = db.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shifts'").get();
        if (!exists) return send(200, []);
        const sessions = db.db.prepare("SELECT body FROM shifts ORDER BY rowid DESC").all().map(row=>{
          const {id,runIds,startUtc,endUtc,stop,active,interrupted}=JSON.parse(String(row.body));
          return {id,runIds,startUtc,endUtc,stop,active,interrupted,mode:"live"};
        });
        return send(200,sessions);
      }
      if (raw === "/runs") return send(200, db.list());
      const match =
        /^\/runs\/([a-f0-9-]{36})(?:\/(events|report|report-data|evidence))?$/.exec(
          u.pathname,
        );
      if (!match) return error(404);
      const j = db.get(match[1]);
      if (!j) return error(404);
      const { run, issues, results, mode } = j;
      switch (match[2]) {
        case "report-data":
          if (!j.markdown) return error(409);
          try {
            return send(200, await buildReport(j));
          } catch {
            return send(503, {
              error: "Report data unavailable. Check the reporting module.",
            });
          }
        case "events":
          return send(200, j.events);
        case "report":
          return j.markdown
            ? send(200, j.markdown, "text/markdown; charset=utf-8")
            : error(409);
        case "evidence":
          try {
            return send(
              200,
              png(j, u.searchParams.get("path") || ""),
              "image/png",
            );
          } catch {
            return error(404);
          }
        default:
          return send(200, { run, issues, attempts: reportAttempts(j), results, mode });
      }
    } catch {
      return error(503);
    }
  });
}
if (import.meta.main) {
  delete process.env.WEBMEDIC_PUBLISH_TOKEN;
  const db = openStore();
  api(db, async () => {
    const { project, baseSha } = await pin();
    return db.enqueue(project, baseSha, root, fixture ? "fixture" : "live");
  }).listen(3001, "127.0.0.1", () => console.log("http://127.0.0.1:3001"));
}
