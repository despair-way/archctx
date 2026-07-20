import { execFile as execFileCallback } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

const execFile = promisify(execFileCallback);
const repositoryRoot = resolve(import.meta.dirname, "../..");
const cliEntrypoint = join(repositoryRoot, "src", "cli", "main.ts");

describe("Archctx CLI entrypoint", () => {
  it.each([
    {
      args: ["unknown-command"],
      diagnostic: "error: unknown command 'unknown-command'"
    },
    {
      args: ["--unknown-option"],
      diagnostic: "error: unknown option '--unknown-option'"
    }
  ])(
    "reports $diagnostic once without initializing the runtime",
    async ({ args, diagnostic }) => {
      const result = await runCli(args);

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(`${diagnostic}\n`);
      expect(result.stderr.split(diagnostic)).toHaveLength(2);
      expect(result.stderr).not.toContain("CommanderError");
      expect(result.stderr).not.toMatch(/\n\s+at\s/u);
      expect(result.stderr).not.toContain(repositoryRoot);
      expect(result.stderr).not.toContain(homedir());
    }
  );

  it("reports a fixed single-line failure when runtime initialization fails", async () => {
    const temporaryDirectory = await createTemporaryDirectory(
      join(tmpdir(), "archctx-cli-entrypoint-")
    );
    const invalidHome = join(temporaryDirectory, "CLI_SENSITIVE_SENTINEL");
    await writeFile(invalidHome, "not a directory", "utf8");

    try {
      const result = await runCli(["list"], invalidHome);

      expect(result).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: "INTERNAL_ERROR: Archctx process failed\n"
      });
      expect(result.stderr.trim().split(/\r?\n/u)).toHaveLength(1);
      expect(result.stderr).not.toContain(invalidHome);
      expect(result.stderr).not.toContain(temporaryDirectory);
      expect(result.stderr).not.toContain("CLI_SENSITIVE_SENTINEL");
      expect(result.stderr).not.toMatch(
        /EEXIST|ENOTDIR|Error:|\n\s+at\s|package\.json|list/u
      );
    } finally {
      await removeTemporaryDirectory(temporaryDirectory);
    }
  });

  it.each([
    { args: ["--help"], expected: /^Usage: archctx/u },
    { args: ["--version"], expected: /^0\.1\.0$/u }
  ])("keeps $args as a successful parse-only command", async ({ args, expected }) => {
    const result = await runCli(args);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toMatch(expected);
    expect(result.stderr).toBe("");
  });
});

async function runCli(
  args: string[],
  archctxHome = join(repositoryRoot, "package.json")
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  try {
    const result = await execFile(
      process.execPath,
      ["--import", "tsx", cliEntrypoint, ...args],
      {
        cwd: repositoryRoot,
        env: {
          ...process.env,
          ARCHCTX_HOME: archctxHome
        }
      }
    );
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    if (typeof failure.code !== "number") {
      throw error;
    }
    return {
      exitCode: failure.code,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? ""
    };
  }
}
