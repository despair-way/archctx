import { execFile as execFileCallback } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import type { CapabilityDraft } from "../../src/core/assets/models.js";
import { createRuntime } from "../../src/core/runtime.js";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

const execFile = promisify(execFileCallback);
const describeE2e = process.env.ARCHCTX_RUN_GRAPH_E2E === "1" ? describe : describe.skip;
const repositoryRoot = resolve(import.meta.dirname, "../..");
const pluginRoot = join(repositoryRoot, "plugins", "archctx");
const sourceFixture = {
  entrypointFile: "src/notification.js",
  entrypointSymbol: "sendNotification",
  requirement: "sendNotification notification delivery",
  capabilityName: "Existing notification service capability"
};

describeE2e("external service cross-project context", () => {
  const temporaryDirectories: string[] = [];
  const clients: Client[] = [];

  afterEach(async () => {
    const results = await Promise.allSettled([
      ...clients.splice(0).map(client => client.close()),
      ...temporaryDirectories.splice(0).map(removeTemporaryDirectory)
    ]);
    const failures = results.flatMap(result =>
      result.status === "rejected" ? [result.reason] : []
    );
    if (failures.length > 0) {
      throw new AggregateError(failures, "Graph E2E cleanup failed");
    }
  });

  it("indexes, enriches, resolves, and serves a generated notification service", async () => {
    const stateDirectory = await createTrackedTemporaryDirectory(
      temporaryDirectories,
      join(tmpdir(), "archctx-e2e-state-")
    );
    const sourceRoot = await createTrackedTemporaryDirectory(
      temporaryDirectories,
      join(tmpdir(), "archctx-e2e-source-")
    );
    const consumerRoot = await createTrackedTemporaryDirectory(
      temporaryDirectories,
      join(tmpdir(), "archctx-e2e-consumer-")
    );
    const backendHome = await createTrackedTemporaryDirectory(
      temporaryDirectories,
      join(tmpdir(), "archctx-e2e-backend-home-")
    );
    const backendCache = await createTrackedTemporaryDirectory(
      temporaryDirectories,
      join(tmpdir(), "archctx-e2e-backend-cache-")
    );
    const previousBackendEnvironment = {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      XDG_CACHE_HOME: process.env.XDG_CACHE_HOME
    };
    process.env.HOME = backendHome;
    process.env.XDG_CACHE_HOME = backendCache;
    let runtime: ReturnType<typeof createRuntime> | undefined;
    try {
      await selectPinnedGraphBackend();
      await initializeSourceRepository(sourceRoot);
      await initializeConsumerRepository(consumerRoot);
      const canonicalSourceRoot = await realpath(sourceRoot);
      const canonicalConsumerRoot = await realpath(consumerRoot);
      runtime = createRuntime({
        environment: {
          ARCHCTX_HOME: stateDirectory,
          ARCHCTX_ALLOWED_ROOTS: `${canonicalSourceRoot}${delimiter}${canonicalConsumerRoot}`
        }
      });
      const indexed = await runtime.indexService.index(canonicalSourceRoot);
      const draft = capabilityDraft(
        indexed.repositoryId,
        indexed.indexedCommit,
        sourceFixture
      );
      const profile = await runtime.capabilityService.save({
        repositoryId: indexed.repositoryId,
        capabilities: [draft]
      });

      const resolution = await runtime.requirementResolver.resolve({
        requirement: sourceFixture.requirement,
        currentPath: canonicalConsumerRoot,
        limit: 5
      });
      const selected = resolution.candidates.find(
        candidate => candidate.capability?.id === profile.capabilities[0]?.id
      );
      expect(selected).toMatchObject({
        repository: {
          repositoryId: indexed.repositoryId,
          indexedCommit: indexed.indexedCommit,
          rootPath: canonicalSourceRoot
        },
        capability: { name: sourceFixture.capabilityName },
        graphCandidates: [
          {
            name: sourceFixture.entrypointSymbol,
            qualifiedName: expect.stringContaining(sourceFixture.entrypointSymbol),
            filePath: sourceFixture.entrypointFile
          }
        ],
        status: "confirmed",
        stale: false
      });
      expect(resolution.uncertainties).toEqual([]);

      const contextPack = await runtime.contextPackService.build({
        requirement: resolution.query,
        candidateIds: [selected!.candidateId],
        currentPath: canonicalConsumerRoot,
        tokenBudget: 4_096
      });
      expect(contextPack.currentRepository).toEqual({
        rootPath: canonicalConsumerRoot,
        registered: false
      });
      expect(contextPack.candidateRepositories[0]).toMatchObject({
        repositoryId: indexed.repositoryId,
        indexedCommit: indexed.indexedCommit
      });
      expect(contextPack.entrypoints[0]).toMatchObject({
        repositoryId: indexed.repositoryId,
        graphProjectName: indexed.graphProjectName,
        kind: "function",
        file: sourceFixture.entrypointFile,
        symbol: sourceFixture.entrypointSymbol
      });
      expect(contextPack.evidence[0]).toMatchObject({
        repositoryId: indexed.repositoryId,
        commit: indexed.indexedCommit,
        file: sourceFixture.entrypointFile,
        symbol: sourceFixture.entrypointSymbol,
        relation: "DEFINED_IN"
      });
      expect(contextPack.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            snippet: expect.stringMatching(
              /export function sendNotification[\s\S]*delivered: true/u
            )
          })
        ])
      );
      expect(contextPack.staleness).toEqual([
        {
          repositoryId: indexed.repositoryId,
          indexedCommit: indexed.indexedCommit,
          currentCommit: indexed.indexedCommit,
          stale: false
        }
      ]);
      expect(contextPack.truncated).toBe(false);
      expect(contextPack.uncertainties).toEqual([]);
      expect(JSON.stringify(contextPack).length).toBeLessThanOrEqual(4_096 * 4);
      expect(JSON.stringify(contextPack)).not.toMatch(
        /OPENAI_API_KEY|ANTHROPIC_API_KEY|sk-[A-Za-z0-9]/u
      );

      const persistedProfile = JSON.parse(
        await readFile(
          join(canonicalSourceRoot, ".archctx", "capability-profile.json"),
          "utf8"
        )
      ) as { commit: string; capabilities: unknown[] };
      expect(persistedProfile.commit).toBe(indexed.indexedCommit);
      expect(persistedProfile.capabilities).toHaveLength(1);

      runtime.registry.close();
      const client = new Client({ name: "archctx-e2e-client", version: "1.0.0" });
      clients.push(client);
      const transport = new StdioClientTransport({
        command: "node",
        args: [join(pluginRoot, "mcp", "archctx.mjs")],
        cwd: pluginRoot,
        env: {
          ...stringEnvironment(),
          ARCHCTX_HOME: stateDirectory,
          ARCHCTX_ALLOWED_ROOTS: `${canonicalSourceRoot}${delimiter}${canonicalConsumerRoot}`,
          HOME: backendHome,
          XDG_CACHE_HOME: backendCache
        },
        stderr: "inherit"
      });
      await client.connect(transport);
      const projects = await client.callTool({
        name: "list_projects",
        arguments: {}
      });
      const resolvedThroughPlugin = await client.callTool({
        name: "resolve_requirement",
        arguments: {
          requirement: sourceFixture.requirement,
          currentPath: canonicalConsumerRoot,
          limit: 3
        }
      });
      const contextThroughPlugin = await client.callTool({
        name: "get_context_pack",
        arguments: {
          requirement: resolution.query,
          candidateIds: [selected!.candidateId],
          currentPath: canonicalConsumerRoot,
          tokenBudget: 4_096
        }
      });

      expect(projects.structuredContent).toMatchObject({
        projects: [
          {
            repositoryId: indexed.repositoryId,
            capabilityCount: 1
          }
        ]
      });
      expect(resolvedThroughPlugin.structuredContent).toMatchObject({
        resolution: {
          currentRepository: { rootPath: canonicalConsumerRoot, registered: false },
          candidates: [
            {
              repository: { repositoryId: indexed.repositoryId },
              capability: { name: sourceFixture.capabilityName },
              graphCandidates: [
                {
                  name: sourceFixture.entrypointSymbol,
                  qualifiedName: expect.stringContaining(sourceFixture.entrypointSymbol),
                  filePath: sourceFixture.entrypointFile
                }
              ]
            }
          ],
          uncertainties: []
        }
      });
      expect(contextThroughPlugin.structuredContent).toMatchObject({
        contextPack: {
          candidateRepositories: [{ repositoryId: indexed.repositoryId }],
          entrypoints: [
            {
              repositoryId: indexed.repositoryId,
              graphProjectName: indexed.graphProjectName,
              file: sourceFixture.entrypointFile,
              symbol: sourceFixture.entrypointSymbol
            }
          ],
          truncated: false,
          uncertainties: [],
          evidence: [
            {
              snippet: expect.stringMatching(
                /export function sendNotification[\s\S]*delivered: true/u
              )
            }
          ]
        }
      });
      expect(JSON.stringify(contextThroughPlugin.structuredContent).length).toBeLessThanOrEqual(
        4_096 * 4
      );
    } finally {
      try {
        runtime?.registry.close();
      } catch {
        // The registry is closed before the bundled MCP opens the same catalog.
      }
      restoreEnvironmentVariable("HOME", previousBackendEnvironment.HOME);
      restoreEnvironmentVariable("PATH", previousBackendEnvironment.PATH);
      restoreEnvironmentVariable(
        "XDG_CACHE_HOME",
        previousBackendEnvironment.XDG_CACHE_HOME
      );
    }
  }, 600_000);
});

interface SourceFixture {
  entrypointFile: string;
  entrypointSymbol: string;
  requirement: string;
  capabilityName: string;
}

function capabilityDraft(
  repositoryId: string,
  commit: string,
  input: SourceFixture
): CapabilityDraft {
  return {
    name: input.capabilityName,
    description: `${input.capabilityName}, backed by a configured source symbol.`,
    confidence: 0.98,
    entrypoints: [
      {
        kind: "function",
        name: input.entrypointSymbol,
        file: input.entrypointFile,
        symbol: input.entrypointSymbol
      }
    ],
    supportingEvidence: [
      {
        repositoryId,
        commit,
        file: input.entrypointFile,
        symbol: input.entrypointSymbol,
        relation: "DEFINED_IN",
        confidence: 0.99
      }
    ]
  };
}

async function createTrackedTemporaryDirectory(
  directories: string[],
  prefix: string
): Promise<string> {
  const directory = await createTemporaryDirectory(prefix);
  directories.push(directory);
  return directory;
}

async function selectPinnedGraphBackend(): Promise<void> {
  const path = process.env.PATH;
  if (!path) {
    throw new Error(
      "Graph E2E requires codebase-memory-mcp@0.9.0 on PATH; install the pinned backend before running it."
    );
  }
  const directories = path.split(delimiter).filter(Boolean);
  for (const directory of directories) {
    const executable = join(directory, "codebase-memory-mcp");
    try {
      const { stdout, stderr } = await execFile(executable, ["--version"], {
        timeout: 2_000
      });
      const version = `${stdout}\n${stderr}`.match(
        /\b(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/u
      )?.[1];
      if (version !== "0.9.0") {
        continue;
      }
      process.env.PATH = [dirname(executable), ...directories.filter(item => item !== directory)].join(
        delimiter
      );
      return;
    } catch {
      // Try the next executable already available on PATH.
    }
  }
  throw new Error(
    "Graph E2E requires codebase-memory-mcp@0.9.0 on PATH; install the pinned backend before running it."
  );
}

async function initializeSourceRepository(rootPath: string): Promise<void> {
  await mkdir(join(rootPath, "src"));
  await writeFile(
    join(rootPath, sourceFixture.entrypointFile),
    "export function sendNotification(recipient, message) {\n  return { recipient, message, delivered: true };\n}\n",
    "utf8"
  );
  await initializeRepository(rootPath, sourceFixture.entrypointFile);
}

async function initializeConsumerRepository(rootPath: string): Promise<void> {
  await writeFile(join(rootPath, "README.md"), "# Consumer service\n", "utf8");
  await initializeRepository(rootPath, "README.md");
}

async function initializeRepository(rootPath: string, file: string): Promise<void> {
  await execFile("git", ["init", "--quiet", "--initial-branch=main", rootPath]);
  await execFile("git", ["-C", rootPath, "config", "user.name", "Archctx Test"]);
  await execFile("git", [
    "-C",
    rootPath,
    "config",
    "user.email",
    "archctx@example.test"
  ]);
  await execFile("git", ["-C", rootPath, "add", file]);
  await execFile("git", ["-C", rootPath, "commit", "--quiet", "-m", "init"]);
}

function stringEnvironment(): Record<string, string> {
  const path = process.env.PATH;
  return path === undefined ? {} : { PATH: path };
}

function restoreEnvironmentVariable(
  name: "HOME" | "PATH" | "XDG_CACHE_HOME",
  value: string | undefined
): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}
