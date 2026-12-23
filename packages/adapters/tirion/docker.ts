import { dockerExecutable } from "../../workspace/tools.ts";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { command } from "../../workspace/command.ts";
import {
  createTirionAdapter,
  RuntimeCleanupError,
  type IdentifiedAdapter,
  type Runtime,
} from "./index.ts";
import type { Capture } from "./result.ts";

const pinnedCss =
  "ea6ff335ce6f47a3982809ac6330292510a4d234eaf454932e072ad21394d6fd";

function start(
  name: string,
  cwd: string,
  prompt: string,
  signal: AbortSignal,
): Promise<Capture> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      dockerExecutable,
      ["start", "-ai", name],
      {
        cwd,
        signal,
        killSignal: "SIGKILL",
        env: { PATH: process.env.PATH, HOME: cwd },
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") return reject(error);
        resolve({
          stdout,
          stderr,
          exitCode: typeof error?.code === "number" ? error.code : 0,
        });
      },
    );
    child.stdin?.on("error", () => {
      /* Docker may exit before reading the prompt. */
    });
    child.stdin?.end(prompt);
  });
}

// This runner has no route to a real provider. The Ollama-compatible fixture
// shares the CLI's private loopback interface and returns a fixed tool call.
export function createOfflineTirionAdapter(binary: string): IdentifiedAdapter {
  return createTirionAdapter(dockerRuntime(binary));
}

export function isolatedProvider(record: string) {
  const [id, running, network, image] = record.trim().split(" ");
  if (!/^[a-f0-9]{64}$/.test(id) || running !== "true" || network !== "none" ||
      !/^ollama\/ollama[:@]/.test(image))
    throw Error("Expected a running network-disabled Ollama container");
  return id;
}

export function dockerRuntime(binary: string, model?: string): Runtime {
  return {
    source: model ? "live" : "fixture",
    async execute(directory, args, prompt, signal) {
      const css = await readFile(join(directory, "style.css"), { signal });
      if (createHash("sha256").update(css).digest("hex") !== pinnedCss)
        throw new Error("Unexpected target");
      const cli = await realpath(binary);
      const fixture = join(
        import.meta.dirname,
        "../../../scripts/test-tirion-provider.ts",
      );
      const uid = process.getuid?.();
      const gid = process.getgid?.();
      if (
        !uid ||
        gid === undefined ||
        !(await stat(cli)).isFile() ||
        [cli, fixture, directory].some((path) => path.includes(","))
      )
        throw new Error("Unsupported worker");
      const name = "webmedic-tirion-" + randomUUID();
      const cwd = dirname(directory);
      const provider = "webmedic-ollama";
      let network = "none";
      if (model) {
        const id = isolatedProvider(await command("docker", [
          "inspect", "--type", "container", "--format",
          "{{.Id}} {{.State.Running}} {{.HostConfig.NetworkMode}} {{.Config.Image}}", provider,
        ], cwd, signal));
        await command("docker", ["exec", id, "ollama", "show", model], cwd, signal);
        network = "container:" + id;
      }
      const cleanup = async () => {
        // Stopping the local Docker client alone can leave the CLI running.
        try {
          await command(
            "docker",
            ["rm", "-f", name],
            cwd,
            AbortSignal.timeout(10000),
          );
        } catch (error) {
          if (!(
            error instanceof Error &&
            error.message.includes("No such container: " + name)
          ))
            throw new RuntimeCleanupError("Container removal failed", {
              cause: error,
            });
        }
      };
      try {
        await command(
          "docker",
          [
            "create",
            "--pull=never",
            "--name",
            name,
            "--interactive",
            "--network=" + network,
            "--read-only",
            "--user",
            uid + ":" + gid,
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--pids-limit=128",
            "--memory=1g",
            "--tmpfs",
            "/tmp:rw,size=64m",
            "--tmpfs",
            `/home/node:uid=${uid},gid=${gid},mode=700,size=64m`,
            "--mount",
            `type=bind,src=${cli},dst=/usr/local/bin/tirion,readonly`,
            ...(model ? [] : ["--mount", `type=bind,src=${fixture},dst=/provider.ts,readonly`]),
            "--mount",
            `type=bind,src=${directory},dst=/target`,
            "--workdir",
            "/target",
            "--env",
            "HOME=/home/node",
            "--env",
            "TIRION_OFFLINE=1",
            "--env",
            "TIRION_BUILD_PROVIDER_PROFILE=ollama",
            "--env",
            "TIRION_BUILD_BASE_MODEL=" + (model ?? "fixture"),
            "node:24.24.0-bookworm-slim",
            ...(model ? ["/usr/local/bin/tirion"] : ["node", "/provider.ts"]),
            ...args,
          ],
          cwd,
          signal,
        );
        return await start(name, cwd, prompt, signal);
      } finally {
        await cleanup();
      }
    },
  };
}
