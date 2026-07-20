import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createCli } from "../../src/cli/program.js";
import { createArchctxMcpServer } from "../../src/mcp/server.js";
import { ARCHCTX_VERSION } from "../../src/version.js";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const pluginRoot = resolve(repositoryRoot, "plugins", "archctx");

describe("release version consistency", () => {
  it("uses the central version for every distributed release surface", async () => {
    const [packageJson, packageLock, codexManifest, claudeManifest] = await Promise.all([
      readJson(resolve(repositoryRoot, "package.json")),
      readJson(resolve(repositoryRoot, "package-lock.json")),
      readJson(resolve(pluginRoot, ".codex-plugin", "plugin.json")),
      readJson(resolve(pluginRoot, ".claude-plugin", "plugin.json"))
    ]);

    const cli = createCli({
      indexService: {
        async index() {
          throw new Error("not used");
        },
        async status() {
          throw new Error("not used");
        }
      },
      registry: { list: () => [] },
      stdout: { write: () => undefined },
      stderr: { write: () => undefined }
    });

    expect(ARCHCTX_VERSION).toBe("0.1.0");
    expect(cli.version()).toBe(ARCHCTX_VERSION);
    const server = createTestMcpServer();
    const client = new Client({ name: "archctx-release-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      expect(client.getServerVersion()?.version).toBe(ARCHCTX_VERSION);
    } finally {
      await client.close();
      await server.close();
    }

    expect(packageJson).toMatchObject({
      name: "archctx",
      version: ARCHCTX_VERSION,
      private: true,
      description: "Graph-backed cross-repository capability discovery for coding agents",
      license: "MIT",
      repository: {
        type: "git",
        url: "git+https://github.com/despair-way/archctx.git"
      },
      homepage: "https://github.com/despair-way/archctx#readme",
      bugs: { url: "https://github.com/despair-way/archctx/issues" },
      keywords: [
        "codebase intelligence",
        "coding agents",
        "developer tools",
        "mcp",
        "repository analysis"
      ]
    });
    expect(packageLock).toMatchObject({
      name: "archctx",
      version: ARCHCTX_VERSION,
      packages: {
        "": { name: "archctx", version: ARCHCTX_VERSION }
      }
    });
    expect(codexManifest).toMatchObject({ version: ARCHCTX_VERSION });
    expect(claudeManifest).toMatchObject({ version: ARCHCTX_VERSION });
  });
});

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

function createTestMcpServer() {
  return createArchctxMcpServer({
    indexService: { async index() { throw new Error("not used"); } },
    registry: {
      list: () => [],
      get: () => null,
      countCapabilitiesByRepository: () => new Map()
    },
    assets: { async readSnapshot() { throw new Error("not used"); } },
    capabilityService: { async save() { throw new Error("not used"); } },
    requirementResolver: { async resolve() { throw new Error("not used"); } },
    contextPackService: {
      async build() { throw new Error("not used"); },
      async traceEvidence() { throw new Error("not used"); }
    }
  });
}
