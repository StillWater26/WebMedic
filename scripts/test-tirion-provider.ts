// Only run inside the network-disabled M4 container.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

if (process.env.TIRION_OFFLINE !== "1" || process.cwd() !== "/target")
  throw new Error("Expected isolated runner");
const expected_sha256 = createHash("sha256")
  .update(readFileSync("style.css"))
  .digest("hex");
const operation = {
  kind: "search_replace",
  path: "style.css",
  expected_sha256,
  search: "    bottom: 20px;",
  replace: "    bottom: 100px;",
};
let turns = 0;
const server = createServer((req, res) => {
  req.resume();
  const patch = req.url === "/api/chat" && turns++ === 0;
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      models: [{ name: "fixture", model: "fixture" }],
      model: "fixture",
      message: {
        role: "assistant",
        content: patch ? "" : "Offline fixture complete.",
        tool_calls: patch
          ? [
              {
                function: {
                  name: "apply_patch",
                  arguments: { operations: [operation] },
                },
              },
            ]
          : undefined,
      },
      done: true,
      done_reason: "stop",
      prompt_eval_count: 20,
      eval_count: 2,
    }),
  );
}).listen(11434, "127.0.0.1", () => {
  const cli = spawn("/usr/local/bin/tirion", process.argv.slice(2), {
    stdio: "inherit",
  });
  cli.once("close", (code) => {
    process.exitCode = code ?? 1;
    server.close();
  });
});
