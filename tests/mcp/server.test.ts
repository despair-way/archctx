import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CapabilityDraft,
  CapabilityProfile,
  ProjectSnapshot,
  RepositoryRecord
} from "../../src/core/assets/models.js";
import { computeCapabilityId } from "../../src/core/assets/models.js";
import type {
  BuildContextPackInput,
  ContextPack,
  TraceEvidenceInput
} from "../../src/core/context/context-pack-service.js";
import { ArchctxError } from "../../src/core/errors.js";
import type { GraphTraceResult } from "../../src/core/graph/graph-backend.js";
import type { IndexOutcome } from "../../src/core/index/index-service.js";
import type {
  RequirementResolution,
  ResolveRequirementInput
} from "../../src/core/resolve/requirement-resolver.js";
import { createArchctxMcpServer } from "../../src/mcp/server.js";

describe("Archctx MCP server", () => {
  const clients: Client[] = [];
  const servers: ReturnType<typeof createArchctxMcpServer>[] = [];

  afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.close()));
    await Promise.all(servers.splice(0).map(server => server.close()));
  });

  it("exposes the complete agent-first tool contract in stable order", async () => {
    const { client } = await createConnectedClient();

    const tools = await client.listTools();

    expect(tools.tools.map(tool => tool.name)).toEqual([
      "index_repository",
      "get_project_snapshot",
      "save_capability_profile",
      "resolve_requirement",
      "get_context_pack",
      "trace_evidence",
      "list_projects"
    ]);
    const saveTool = tools.tools.find(
      tool => tool.name === "save_capability_profile"
    );
    expect(saveTool?.description).toContain(
      "required indexed-commit evidence references"
    );
    expect(saveTool?.description).not.toMatch(
      /evidence-backed|backed by evidence/iu
    );
    const contextTool = tools.tools.find(tool => tool.name === "get_context_pack");
    expect(contextTool?.description).toContain("approximate sizing policy");
    expect(contextTool?.description).toContain("exact serialized character cap");
  });

  it("indexes a repository and returns text plus structured content", async () => {
    const indexService = new FakeIndexService();
    const { client } = await createConnectedClient({ indexService });

    const result = await client.callTool({
      name: "index_repository",
      arguments: { path: "/work/notification-service" }
    });

    expect(indexService.indexedPaths).toEqual(["/work/notification-service"]);
    expect(result.isError).not.toBe(true);
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("notification-service")
    });
    expect(result.structuredContent).toEqual({ repository: indexOutcome() });
  });

  it("reads snapshots and lists capability counts", async () => {
    const assets = new FakeAssetReader();
    const { client } = await createConnectedClient({ assets });

    const snapshotResult = await client.callTool({
      name: "get_project_snapshot",
      arguments: { repositoryId: repositoryRecord().repositoryId }
    });
    const listResult = await client.callTool({ name: "list_projects", arguments: {} });

    expect(assets.paths).toEqual(["/work/notification-service"]);
    expect(snapshotResult.structuredContent).toEqual({ snapshot: projectSnapshot() });
    expect(listResult.structuredContent).toEqual({
      projects: [{ ...repositoryRecord(), capabilityCount: 1 }]
    });
  });

  it("blocks snapshot reads and omits projects outside configured roots", async () => {
    const blocked = {
      ...repositoryRecord(),
      repositoryId: "bbbbbbbbbbbbbbbbbbbbbbbb",
      rootPath: "/private/blocked"
    };
    const assets = new FakeAssetReader();
    const registry = new FakeRepositoryCatalog([repositoryRecord(), blocked]);
    const { client } = await createConnectedClient({
      assets,
      registry,
      assertRepositoryAllowed: async rootPath => {
        if (rootPath === blocked.rootPath) {
          throw new ArchctxError(
            "PATH_NOT_ALLOWED",
            "Repository path is outside configured Archctx roots"
          );
        }
      }
    });

    const snapshotResult = await client.callTool({
      name: "get_project_snapshot",
      arguments: { repositoryId: blocked.repositoryId }
    });
    const listResult = await client.callTool({ name: "list_projects", arguments: {} });

    expect(snapshotResult).toMatchObject({ isError: true });
    expect(JSON.stringify(snapshotResult.content)).toContain("PATH_NOT_ALLOWED");
    expect(JSON.stringify(snapshotResult.content)).not.toContain(blocked.rootPath);
    expect(assets.paths).toEqual([]);
    expect(listResult.structuredContent).toEqual({
      projects: [{ ...repositoryRecord(), capabilityCount: 1 }]
    });
    expect(JSON.stringify(listResult.structuredContent)).not.toContain(blocked.repositoryId);
    expect(JSON.stringify(listResult.structuredContent)).not.toContain(blocked.rootPath);
  });

  it("saves only capability drafts while returning server-owned trust fields", async () => {
    const capabilityService = new FakeCapabilityService();
    const { client } = await createConnectedClient({ capabilityService });

    const result = await client.callTool({
      name: "save_capability_profile",
      arguments: {
        repositoryId: repositoryRecord().repositoryId,
        capabilities: [capabilityDraft()]
      }
    });

    expect(capabilityService.inputs).toEqual([
      {
        repositoryId: repositoryRecord().repositoryId,
        capabilities: [capabilityDraft()]
      }
    ]);
    expect(result.structuredContent).toEqual({ profile: capabilityProfile() });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        "capabilities with required indexed-commit evidence references"
      )
    });
    expect(JSON.stringify(result.content)).not.toMatch(/evidence-backed/iu);
  });

  it("resolves requirements, builds context packs, and traces graph evidence", async () => {
    const requirementResolver = new FakeRequirementResolver();
    const contextPackService = new FakeContextPackService();
    const { client } = await createConnectedClient({
      requirementResolver,
      contextPackService
    });

    const resolutionResult = await client.callTool({
      name: "resolve_requirement",
      arguments: {
        requirement: "增加作文批改完成通知",
        currentPath: "/work/consumer",
        limit: 3
      }
    });
    const contextResult = await client.callTool({
      name: "get_context_pack",
      arguments: {
        requirement: "增加作文批改完成通知",
        candidateIds: [capabilityProfile().capabilities[0]!.id],
        currentPath: "/work/consumer",
        tokenBudget: 2_000
      }
    });
    const traceResult = await client.callTool({
      name: "trace_evidence",
      arguments: {
        repositoryId: repositoryRecord().repositoryId,
        symbol: "EssayController.submitEssay",
        direction: "callers",
        depth: 2
      }
    });

    expect(requirementResolver.inputs).toEqual([
      {
        requirement: "增加作文批改完成通知",
        currentPath: "/work/consumer",
        limit: 3
      }
    ]);
    expect(contextPackService.buildInputs).toEqual([
      {
        requirement: "增加作文批改完成通知",
        candidateIds: [capabilityProfile().capabilities[0]!.id],
        currentPath: "/work/consumer",
        tokenBudget: 2_000
      }
    ]);
    expect(resolutionResult.structuredContent).toEqual({ resolution: resolution() });
    expect(contextResult.structuredContent).toEqual({ contextPack: contextPack() });
    expect(traceResult.structuredContent).toEqual({ trace: trace() });
  });

  it("returns stable sanitized Archctx errors", async () => {
    const indexService = new FakeIndexService();
    indexService.indexError = new ArchctxError(
      "PATH_NOT_ALLOWED",
      "MCP_MESSAGE_SENTINEL /private/MCP_PATH_SENTINEL",
      {
        credential: "MCP_CREDENTIAL_SENTINEL",
        arbitrary: { nested: "MCP_DETAIL_SENTINEL" }
      },
      { cause: new Error("MCP_CAUSE_SENTINEL") }
    );
    const { client } = await createConnectedClient({ indexService });

    const invalidPath = await client.callTool({
      name: "index_repository",
      arguments: { path: "/forbidden" }
    });
    const unknownRepository = await client.callTool({
      name: "get_project_snapshot",
      arguments: { repositoryId: "missing" }
    });

    expect(invalidPath).toMatchObject({ isError: true });
    expect(invalidPath.content).toEqual([
      {
        type: "text",
        text: JSON.stringify({
          error: {
            code: "PATH_NOT_ALLOWED",
            message: "Repository path is not allowed"
          }
        })
      }
    ]);
    const invalidSerialized = JSON.stringify(invalidPath.content);
    expect(invalidSerialized).not.toContain("MCP_MESSAGE_SENTINEL");
    expect(invalidSerialized).not.toContain("MCP_PATH_SENTINEL");
    expect(invalidSerialized).not.toContain("MCP_CREDENTIAL_SENTINEL");
    expect(invalidSerialized).not.toContain("MCP_DETAIL_SENTINEL");
    expect(invalidSerialized).not.toContain("MCP_CAUSE_SENTINEL");
    expect(invalidSerialized).not.toContain("stack");
    expect(invalidSerialized).not.toContain("details");
    expect(unknownRepository).toMatchObject({ isError: true });
    expect(unknownRepository.content).toEqual([
      {
        type: "text",
        text: JSON.stringify({
          error: {
            code: "REPOSITORY_NOT_FOUND",
            message: "Repository was not found"
          }
        })
      }
    ]);
    expect(JSON.stringify(unknownRepository.content)).not.toContain("missing");
  });

  it("returns a stable Graph error without exposing diagnostics", async () => {
    const indexService = new FakeIndexService();
    indexService.indexError = new ArchctxError(
      "GRAPH_BACKEND_FAILED",
      "GRAPH_MESSAGE_SENTINEL",
      {
        tool: "index_repository",
        executable: "/private/GRAPH_PATH_SENTINEL",
        exitCode: 1,
        stderr: "GRAPH_STDERR_SENTINEL",
        credential: "GRAPH_CREDENTIAL_SENTINEL",
        arbitrary: { nested: "GRAPH_DETAIL_SENTINEL" },
        stack: "GRAPH_STACK_SENTINEL"
      },
      { cause: new Error("GRAPH_CAUSE_SENTINEL") }
    );
    const { client } = await createConnectedClient({ indexService });

    const result = await client.callTool({
      name: "index_repository",
      arguments: { path: "/work/service" }
    });
    const serialized = JSON.stringify(result.content);

    expect(result).toMatchObject({ isError: true });
    expect(result.content).toEqual([
      {
        type: "text",
        text: JSON.stringify({
          error: {
            code: "GRAPH_BACKEND_FAILED",
            message: "Graph backend operation failed"
          }
        })
      }
    ]);
    expect(serialized).not.toContain("GRAPH_MESSAGE_SENTINEL");
    expect(serialized).not.toContain("GRAPH_PATH_SENTINEL");
    expect(serialized).not.toContain("GRAPH_STDERR_SENTINEL");
    expect(serialized).not.toContain("GRAPH_CREDENTIAL_SENTINEL");
    expect(serialized).not.toContain("GRAPH_DETAIL_SENTINEL");
    expect(serialized).not.toContain("GRAPH_STACK_SENTINEL");
    expect(serialized).not.toContain("GRAPH_CAUSE_SENTINEL");
    expect(serialized).not.toContain("stack");
    expect(serialized).not.toContain("details");
  });

  async function createConnectedClient(overrides: Partial<TestDependencies> = {}) {
    const dependencies: TestDependencies = {
      indexService: overrides.indexService ?? new FakeIndexService(),
      registry: overrides.registry ?? new FakeRepositoryCatalog(),
      assets: overrides.assets ?? new FakeAssetReader(),
      capabilityService:
        overrides.capabilityService ?? new FakeCapabilityService(),
      requirementResolver:
        overrides.requirementResolver ?? new FakeRequirementResolver(),
      contextPackService:
        overrides.contextPackService ?? new FakeContextPackService(),
      ...(overrides.assertRepositoryAllowed === undefined
        ? {}
        : { assertRepositoryAllowed: overrides.assertRepositoryAllowed })
    };
    const server = createArchctxMcpServer(dependencies);
    const client = new Client({ name: "archctx-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    servers.push(server);
    clients.push(client);
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return { client, server };
  }
});

interface TestDependencies {
  indexService: FakeIndexService;
  registry: FakeRepositoryCatalog;
  assets: FakeAssetReader;
  capabilityService: FakeCapabilityService;
  requirementResolver: FakeRequirementResolver;
  contextPackService: FakeContextPackService;
  assertRepositoryAllowed?: (rootPath: string) => Promise<void>;
}

class FakeIndexService {
  readonly indexedPaths: string[] = [];
  indexError: ArchctxError | null = null;

  async index(path: string): Promise<IndexOutcome> {
    this.indexedPaths.push(path);
    if (this.indexError !== null) {
      throw this.indexError;
    }
    return indexOutcome();
  }
}

class FakeRepositoryCatalog {
  constructor(private readonly records: RepositoryRecord[] = [repositoryRecord()]) {}

  list(): RepositoryRecord[] {
    return this.records;
  }

  get(repositoryId: string): RepositoryRecord | null {
    return this.records.find(record => record.repositoryId === repositoryId) ?? null;
  }

  countCapabilitiesByRepository(): Map<string, number> {
    return new Map(this.records.map((record, index) => [record.repositoryId, index + 1]));
  }
}

class FakeAssetReader {
  readonly paths: string[] = [];

  async readSnapshot(rootPath: string): Promise<ProjectSnapshot> {
    this.paths.push(rootPath);
    return projectSnapshot();
  }
}

class FakeCapabilityService {
  readonly inputs: Array<{
    repositoryId: string;
    capabilities: CapabilityDraft[];
  }> = [];

  async save(input: {
    repositoryId: string;
    capabilities: CapabilityDraft[];
  }): Promise<CapabilityProfile> {
    this.inputs.push(input);
    return capabilityProfile();
  }
}

class FakeRequirementResolver {
  readonly inputs: ResolveRequirementInput[] = [];

  async resolve(input: ResolveRequirementInput): Promise<RequirementResolution> {
    this.inputs.push(input);
    return resolution();
  }
}

class FakeContextPackService {
  readonly buildInputs: BuildContextPackInput[] = [];
  readonly traceInputs: TraceEvidenceInput[] = [];

  async build(input: BuildContextPackInput): Promise<ContextPack> {
    this.buildInputs.push(input);
    return contextPack();
  }

  async traceEvidence(input: TraceEvidenceInput): Promise<GraphTraceResult> {
    this.traceInputs.push(input);
    return trace();
  }
}

function repositoryRecord(): RepositoryRecord {
  return {
    repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    rootPath: "/work/notification-service",
    remote: "https://example.com/acme/notification-service.git",
    branch: "main",
    indexedCommit: "abc123",
    graphProjectName: "notification-service",
    graphAssetPath: "/work/notification-service/.codebase-memory/graph.db.zst",
    graphBackend: "codebase-memory-mcp",
    graphBackendVersion: "0.9.0",
    indexedAt: "2026-07-16T12:00:00.000Z",
    updatedAt: "2026-07-16T12:00:00.000Z"
  };
}

function projectSnapshot(): ProjectSnapshot {
  return {
    schemaVersion: 1,
    repositoryId: repositoryRecord().repositoryId,
    commit: "abc123",
    graphProjectName: "notification-service",
    generatedAt: "2026-07-16T12:00:00.000Z",
    architecture: { modules: ["grading"] }
  };
}

function indexOutcome(): IndexOutcome {
  return {
    ...repositoryRecord(),
    stale: false,
    snapshot: projectSnapshot()
  };
}

function capabilityDraft(): CapabilityDraft {
  return {
    name: "作文智能批改",
    description: "提交作文并异步执行 AI 批改",
    confidence: 0.94,
    entrypoints: [
      {
        kind: "method",
        name: "submitEssay",
        file: "src/EssayController.java",
        symbol: "EssayController.submitEssay"
      }
    ],
    supportingEvidence: [
      {
        repositoryId: repositoryRecord().repositoryId,
        commit: "abc123",
        file: "src/EssayController.java",
        symbol: "EssayController.submitEssay",
        relation: "CALLS",
        confidence: 0.96
      }
    ]
  };
}

function capabilityProfile(): CapabilityProfile {
  const draft = capabilityDraft();
  return {
    schemaVersion: 1,
    repositoryId: repositoryRecord().repositoryId,
    commit: "abc123",
    generatedAt: "2026-07-16T13:00:00.000Z",
    capabilities: [
      {
        ...draft,
        id: computeCapabilityId(repositoryRecord().repositoryId, draft.name),
        repositoryId: repositoryRecord().repositoryId,
        commit: "abc123",
        provenance: "agent-derived"
      }
    ]
  };
}

function resolution(): RequirementResolution {
  const capability = capabilityProfile().capabilities[0]!;
  return {
    query: "增加作文批改完成通知",
    currentRepository: { rootPath: "/work/consumer", registered: false },
    candidates: [
      {
        candidateId: capability.id,
        repository: repositoryRecord(),
        capability,
        graphCandidates: [],
        score: 12,
        status: "confirmed",
        reasons: ["capability and Graph matched"],
        stale: false,
        currentCommit: "abc123"
      }
    ],
    uncertainties: []
  };
}

function contextPack(): ContextPack {
  const capability = capabilityProfile().capabilities[0]!;
  return {
    query: "增加作文批改完成通知",
    currentRepository: { rootPath: "/work/consumer", registered: false },
    candidateRepositories: [repositoryRecord()],
    capabilities: [capability],
    entrypoints: capability.entrypoints.map(entrypoint => ({
      ...entrypoint,
      repositoryId: repositoryRecord().repositoryId,
      graphProjectName: repositoryRecord().graphProjectName
    })),
    interfaces: [],
    models: [],
    callPaths: [trace()],
    evidence: capability.supportingEvidence,
    uncertainties: [],
    staleness: [
      {
        repositoryId: repositoryRecord().repositoryId,
        indexedCommit: "abc123",
        currentCommit: "abc123",
        stale: false
      }
    ],
    truncated: false
  };
}

function trace(): GraphTraceResult {
  return {
    projectName: "notification-service",
    functionName: "EssayController.submitEssay",
    direction: "callers",
    depth: 2,
    paths: [{ relationship: "CALLS" }]
  };
}
