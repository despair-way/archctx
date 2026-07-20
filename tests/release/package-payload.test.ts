import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../..");

describe("npm package payload", () => {
  it("publishes the complete build output required by the CLI and MCP entrypoints", async () => {
    const packageJson = JSON.parse(
      await readFile(resolve(repositoryRoot, "package.json"), "utf8")
    ) as { files?: string[] };

    expect(packageJson.files).toContain("dist");
  });

  it("keeps the generated plugin bundle free of trailing whitespace", async () => {
    const bundle = await readFile(
      resolve(repositoryRoot, "plugins/archctx/mcp/archctx.mjs"),
      "utf8"
    );

    expect(bundle.match(/[\t ]+(?:\r?\n|$)/)).toBeNull();
  });
});
