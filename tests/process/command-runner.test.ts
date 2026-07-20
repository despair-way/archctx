import { describe, expect, it } from "vitest";

import { NodeCommandRunner } from "../../src/core/process/command-runner.js";

describe("NodeCommandRunner", () => {
  it("rejects a command that exceeds its timeout", async () => {
    const runner = new NodeCommandRunner();

    await expect(
      runner.run(process.execPath, ["-e", "setTimeout(() => {}, 1000)"], {
        timeoutMs: 25
      })
    ).rejects.toMatchObject({ code: "COMMAND_TIMED_OUT" });
  });

  it("rejects when stdout exceeds the byte limit", async () => {
    const runner = new NodeCommandRunner();

    await expect(
      runner.run(
        process.execPath,
        ["-e", "process.stdout.write('界'.repeat(128))"],
        { maxOutputBytes: 256 }
      )
    ).rejects.toMatchObject({ code: "COMMAND_OUTPUT_LIMIT" });
  });

  it("rejects when stderr exceeds the byte limit", async () => {
    const runner = new NodeCommandRunner();

    await expect(
      runner.run(
        process.execPath,
        ["-e", "process.stderr.write('界'.repeat(128))"],
        { maxOutputBytes: 256 }
      )
    ).rejects.toMatchObject({ code: "COMMAND_OUTPUT_LIMIT" });
  });
});
