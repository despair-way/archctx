#!/usr/bin/env node
import { createCli } from "./program.js";
import { createRuntime } from "../core/runtime.js";
import { CommanderError } from "commander";
import { reportTopLevelFailure } from "../core/process/top-level-failure.js";

export async function main(argv = process.argv): Promise<void> {
  let runtime: ReturnType<typeof createRuntime> | undefined;
  const getRuntime = () => {
    runtime ??= createRuntime();
    return runtime;
  };
  const mcpModulePath = "../mcp/main.js";
  const program = createCli({
    indexService: {
      index: path => getRuntime().indexService.index(path),
      status: path => getRuntime().indexService.status(path)
    },
    registry: { list: () => getRuntime().registry.list() },
    stdout: process.stdout,
    stderr: process.stderr,
    startMcp: async () => {
      const mcp = (await import(mcpModulePath)) as { main(): Promise<void> };
      await mcp.main();
    }
  });

  try {
    try {
      await program.parseAsync(argv);
    } catch (error) {
      if (error instanceof CommanderError) {
        if (error.exitCode !== 0) {
          process.exitCode = error.exitCode;
        }
        return;
      }
      throw error;
    }
  } finally {
    runtime?.registry.close();
  }
}

try {
  await main();
} catch {
  reportTopLevelFailure();
}
