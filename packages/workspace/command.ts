import { dockerExecutable, gitExecutable } from "./tools.ts";
import { spawn } from "node:child_process";

export type Command = (
  tool: "git" | "docker",
  args: string[],
  cwd: string,
  signal: AbortSignal,
) => Promise<string>;

// The Git transport may fork helpers. Stop the whole Linux process group
// on cancellation and wait for close before removing its working directory.
export const command: Command = (tool, args, cwd, signal) => {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(tool === "git" ? gitExecutable : dockerExecutable, args, {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_ALLOW_PROTOCOL: "https",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => {
      stdout = (stdout + data).slice(-4096);
    });
    child.stderr.on("data", (data) => {
      stderr = (stderr + data).slice(-4096);
    });
    const stop = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") reject(error);
        }
      }
    };
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", reject);
    child.once("close", (code) => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(signal.reason);
      else if (code !== 0)
        reject(
          new Error(`${tool} ${args[0]} failed (${code}): ${stderr.trim()}`),
        );
      else resolve(stdout.trim());
    });
  });
};
