import { mkdir, realpath, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  Capability,
  RepositoryRecord
} from "../../src/core/assets/models.js";
import type {
  GraphNodeCandidate,
  GraphSearchResult
} from "../../src/core/graph/graph-backend.js";
import { RequirementResolver } from "../../src/core/resolve/requirement-resolver.js";
import { AllowedRoots } from "../../src/core/security/allowed-roots.js";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

describe("RequirementResolver", () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(removeTemporaryDirectory));
  });

  it("combines saved capability meaning with Graph evidence for Chinese requirements", async () => {
    const registry = new FakeResolutionRegistry([
      repository("a", "/work/notification-service", "notification-service"),
      repository("b", "/work/account-be", "account-be")
    ]);
    registry.capabilities = [gradingCapability(registry.repositories[0]!)];
    const graph = new FakeRequirementGraph(
      new Map([
        [
          "notification-service",
          searchResult("notification-service", [
            node("submitEssay", "EssayController.submitEssay", "Method", 0.92, true)
          ])
        ],
        [
          "account-be",
          searchResult("account-be", [
            node("getUser", "UserController.getUser", "Method", 0.08, true)
          ])
        ]
      ])
    );
    const resolver = createResolver(registry, graph);

    const result = await resolver.resolve({
      requirement: "增加作文智能批改完成后的异步通知",
      currentPath: "/work/consumer",
      limit: 5
    });

    expect(graph.calls.map(call => call.projectName)).toEqual([
      "notification-service",
      "account-be"
    ]);
    expect(graph.calls[0]).toMatchObject({
      query: "增加作文智能批改完成后的异步通知"
    });
    expect(graph.calls[0]?.semanticQueries).toEqual(
      expect.arrayContaining(["作文", "批改", "通知"])
    );
    expect(result.currentRepository).toEqual({
      rootPath: "/work/consumer",
      registered: false
    });
    expect(result.candidates[0]).toMatchObject({
      capability: { name: "作文智能批改" },
      repository: { graphProjectName: "notification-service" },
      status: "confirmed",
      stale: false
    });
    expect(result.candidates[0]?.graphCandidates[0]?.qualifiedName).toBe(
      "EssayController.submitEssay"
    );
  });

  it("supports English and mixed-language capability matches", async () => {
    const service = repository("a", "/work/notification-be", "notification-be");
    const registry = new FakeResolutionRegistry([service]);
    registry.capabilities = [
      {
        ...gradingCapability(service),
        name: "Async grading notification",
        description: "Send notification when 作文批改 completes"
      }
    ];
    const graph = new FakeRequirementGraph(
      new Map([
        [
          service.graphProjectName,
          searchResult(service.graphProjectName, [
            node("notify", "GradingNotifier.notify", "Method", 0.8, true)
          ])
        ]
      ])
    );

    const result = await createResolver(registry, graph).resolve({
      requirement: "send notification after 作文批改",
      limit: 3
    });

    expect(result.candidates[0]).toMatchObject({
      capability: { name: "Async grading notification" },
      status: "confirmed"
    });
  });

  it("downgrades a capability saved for an older indexed commit", async () => {
    const service = {
      ...repository("a", "/work/notification-be", "notification-be"),
      indexedCommit: "new-commit"
    };
    const registry = new FakeResolutionRegistry([service]);
    const olderCapability = gradingCapability(service);
    registry.capabilities = [
      {
        ...olderCapability,
        commit: "older-commit",
        supportingEvidence: olderCapability.supportingEvidence.map(evidence => ({
          ...evidence,
          commit: "older-commit"
        }))
      }
    ];
    const graph = new FakeRequirementGraph(
      new Map([
        [
          service.graphProjectName,
          searchResult(service.graphProjectName, [
            node("notify", "GradingNotifier.notify", "Method", 0.8, true)
          ])
        ]
      ])
    );

    const resolver = new RequirementResolver({
      registry,
      graph,
      resolveWorkingTree: async path => ({
        rootPath: path,
        commit: service.indexedCommit
      })
    });
    const result = await resolver.resolve({
      requirement: "作文智能批改通知",
      limit: 3
    });

    expect(result.candidates[0]).toMatchObject({
      capability: { commit: "older-commit" },
      currentCommit: service.indexedCommit,
      stale: true,
      status: "inferred",
      reasons: expect.arrayContaining([
        "downgraded because the capability commit does not match the indexed commit"
      ])
    });
    expect(result.uncertainties).toEqual([
      `Saved capability evidence references are stale for repository ${service.repositoryId}`
    ]);
    expect(result.uncertainties.join(" ")).not.toContain(service.rootPath);
    expect(result.uncertainties.join(" ")).not.toContain(
      service.indexedCommit
    );
    expect(result.uncertainties.join(" ")).not.toContain("older-commit");
    expect(result.uncertainties.join(" ")).not.toContain(
      olderCapability.id
    );
  });

  it("recognizes a caller path inside a registered scoped project", async () => {
    const scoped = repository("a", "/work/monorepo/services/a", "service-a");
    const registry = new FakeResolutionRegistry([scoped]);
    const graph = new FakeRequirementGraph(
      new Map([
        [scoped.graphProjectName, searchResult(scoped.graphProjectName, [])]
      ])
    );

    const result = await createResolver(registry, graph).resolve({
      requirement: "reuse notification",
      currentPath: "/work/monorepo/services/a/src"
    });

    expect(result.currentRepository).toEqual({
      rootPath: scoped.rootPath,
      registered: true,
      repositoryId: scoped.repositoryId
    });
  });

  it("returns graph-only discovery as inferred instead of confirmed", async () => {
    const service = repository("a", "/work/report-be", "report-be");
    const registry = new FakeResolutionRegistry([service]);
    const graph = new FakeRequirementGraph(
      new Map([
        [
          service.graphProjectName,
          searchResult(service.graphProjectName, [
            node("exportReport", "ReportController.exportReport", "Method", 0.95, true)
          ])
        ]
      ])
    );

    const result = await createResolver(registry, graph).resolve({
      requirement: "export report",
      limit: 3
    });

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      capability: null,
      status: "inferred",
      repository: { graphProjectName: "report-be" }
    });
  });

  it("keeps weak matches uncertain, applies limits, stable ties, and stale markers", async () => {
    const serviceB = repository("b", "/work/service-b", "service-b");
    const serviceA = repository("a", "/work/service-a", "service-a");
    const registry = new FakeResolutionRegistry([serviceB, serviceA]);
    const graph = new FakeRequirementGraph(
      new Map([
        [serviceA.graphProjectName, searchResult(serviceA.graphProjectName, [])],
        [serviceB.graphProjectName, searchResult(serviceB.graphProjectName, [])]
      ])
    );
    const resolver = new RequirementResolver({
      registry,
      graph,
      resolveWorkingTree: async path => ({
        rootPath: path,
        commit: path === serviceA.rootPath ? "new-commit" : "abc123"
      })
    });

    const result = await resolver.resolve({
      requirement: "unrelated quantum feature",
      limit: 1
    });

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      repository: { rootPath: "/work/service-a" },
      status: "uncertain",
      stale: true
    });
    expect(result.uncertainties).toContain(
      "No confirmed or inferred cross-repository capability match was found"
    );
    expect(result.uncertainties).toContain(
      `Repository ${serviceA.repositoryId}: indexed state is stale`
    );
    expect(result.uncertainties.join(" ")).not.toContain(serviceA.rootPath);
    expect(result.uncertainties.join(" ")).not.toContain(serviceA.indexedCommit);
    expect(result.uncertainties.join(" ")).not.toContain("new-commit");
  });

  it("redacts corrupt repository IDs and state sentinels from stale uncertainties", async () => {
    const service = {
      ...repository("a", "/private/STALE_PATH_SENTINEL", "stale-service"),
      repositoryId:
        "https://STALE_CREDENTIAL_SENTINEL@example.invalid/STALE_ID_SENTINEL",
      indexedCommit: "STALE_INDEXED_COMMIT_SENTINEL"
    };
    const resolver = new RequirementResolver({
      registry: new FakeResolutionRegistry([service]),
      graph: new FakeRequirementGraph(
        new Map([[service.graphProjectName, searchResult(service.graphProjectName, [])]])
      ),
      resolveWorkingTree: async path => ({
        rootPath: path,
        commit: "STALE_CURRENT_COMMIT_SENTINEL"
      })
    });

    const result = await resolver.resolve({ requirement: "unrelated", limit: 1 });
    const uncertaintyText = result.uncertainties.join(" ");

    expect(result.uncertainties).toContain(
      "Repository unknown: indexed state is stale"
    );
    expect(uncertaintyText).not.toContain("STALE_PATH_SENTINEL");
    expect(uncertaintyText).not.toContain("STALE_CREDENTIAL_SENTINEL");
    expect(uncertaintyText).not.toContain("STALE_ID_SENTINEL");
    expect(uncertaintyText).not.toContain("STALE_INDEXED_COMMIT_SENTINEL");
    expect(uncertaintyText).not.toContain("STALE_CURRENT_COMMIT_SENTINEL");
  });

  it("keeps healthy repository candidates when another repository search fails", async () => {
    const healthy = repository("a", "/work/healthy", "healthy");
    const failed = repository("b", "/work/failed", "failed");
    const registry = new FakeResolutionRegistry([healthy, failed]);
    const graph = new FakeRequirementGraph(
      new Map([
        [healthy.graphProjectName, searchResult(healthy.graphProjectName, [
          node("notify", "Notifier.notify", "Method", 0.9, true)
        ])]
      ]),
      new Map([[failed.graphProjectName, new Error("token=secret /private/failure stderr")]])
    );

    const result = await createResolver(registry, graph).resolve({
      requirement: "notify",
      limit: 5
    });

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      repository: { repositoryId: healthy.repositoryId }
    });
    expect(result.uncertainties).toContain(
      `Repository ${failed.repositoryId}: search failed`
    );
    expect(result.uncertainties.join(" ")).not.toContain("secret");
    expect(result.uncertainties.join(" ")).not.toContain("/private/failure");
    expect(result.uncertainties.join(" ")).not.toContain("stderr");
  });

  it("returns only sanitized uncertainties when every repository search fails", async () => {
    const first = repository("a", "/work/first", "first");
    const second = repository("b", "/work/second", "second");
    const registry = new FakeResolutionRegistry([first, second]);
    const graph = new FakeRequirementGraph(
      new Map(),
      new Map([
        [first.graphProjectName, new Error("https://example.invalid/credential")],
        [second.graphProjectName, new Error("stack trace")]
      ])
    );

    const result = await createResolver(registry, graph).resolve({
      requirement: "notify",
      limit: 5
    });

    expect(result.candidates).toEqual([]);
    expect(result.uncertainties).toEqual([
      `Repository ${first.repositoryId}: search failed`,
      `Repository ${second.repositoryId}: search failed`,
      "No confirmed or inferred cross-repository capability match was found"
    ]);
  });

  it("redacts corrupt repository IDs from failure uncertainties", async () => {
    const healthy = repository("a", "/work/healthy", "healthy");
    const corrupt = {
      ...repository("b", "/work/corrupt", "corrupt"),
      repositoryId: "https://credential:secret@example.invalid/private/repository"
    };
    const registry = new FakeResolutionRegistry([healthy, corrupt]);
    const graph = new FakeRequirementGraph(
      new Map([[healthy.graphProjectName, searchResult(healthy.graphProjectName, [])]]),
      new Map([[corrupt.graphProjectName, new Error("search failed")]])
    );

    const result = await createResolver(registry, graph).resolve({
      requirement: "notify",
      limit: 5
    });
    const uncertaintyText = result.uncertainties.join(" ");

    expect(result.uncertainties).toContain("Repository unknown: search failed");
    expect(uncertaintyText).not.toContain("https://");
    expect(uncertaintyText).not.toContain("credential");
    expect(uncertaintyText).not.toContain("secret");
    expect(uncertaintyText).not.toContain("/private/repository");
  });

  it("isolates working-tree failures without exposing repository paths", async () => {
    const healthy = repository("a", "/work/healthy", "healthy");
    const broken = repository("b", "/private/broken-repository", "broken");
    const registry = new FakeResolutionRegistry([healthy, broken]);
    const graph = new FakeRequirementGraph(
      new Map([
        [healthy.graphProjectName, searchResult(healthy.graphProjectName, [])],
        [broken.graphProjectName, searchResult(broken.graphProjectName, [])]
      ])
    );
    const resolver = new RequirementResolver({
      registry,
      graph,
      resolveWorkingTree: async path => {
        if (path === broken.rootPath) {
          throw new Error("credential=secret /private/broken-repository");
        }
        return { rootPath: path, commit: "abc123" };
      }
    });

    const result = await resolver.resolve({ requirement: "notify", limit: 5 });
    const uncertaintyText = result.uncertainties.join(" ");

    expect(result.candidates.map(candidate => candidate.repository.repositoryId)).toEqual([
      healthy.repositoryId
    ]);
    expect(result.uncertainties).toContain(
      `Repository ${broken.repositoryId}: search failed`
    );
    expect(uncertaintyText).not.toContain("credential");
    expect(uncertaintyText).not.toContain("secret");
    expect(uncertaintyText).not.toContain(broken.rootPath);
  });

  it("rejects an explicit current path before Graph or Git access", async () => {
    const service = repository("a", "/work/service", "service");
    const graph = new FakeRequirementGraph(
      new Map([[service.graphProjectName, searchResult(service.graphProjectName, [])]])
    );
    const workingTreePaths: string[] = [];
    const resolver = new RequirementResolver({
      registry: new FakeResolutionRegistry([service]),
      graph,
      assertPathAllowed: async () => {
        const error = new Error("Repository path is not allowed") as Error & {
          code: string;
          details: Record<string, unknown>;
        };
        error.code = "PATH_NOT_ALLOWED";
        error.details = {};
        throw error;
      },
      resolveWorkingTree: async path => {
        workingTreePaths.push(path);
        return { rootPath: path, commit: "abc123" };
      }
    });

    await expect(
      resolver.resolve({ requirement: "notify", currentPath: "/private/rejected" })
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED", details: {} });
    expect(graph.calls).toEqual([]);
    expect(workingTreePaths).toEqual([]);
  });

  it("uses the authorized canonical current path after its link is retargeted", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-resolve-"));
    temporaryDirectories.push(base);
    const allowed = join(base, "allowed");
    const target = join(allowed, "target");
    const outside = join(base, "outside");
    const alias = join(allowed, "alias");
    await Promise.all([
      mkdir(target, { recursive: true }),
      mkdir(outside)
    ]);
    await symlink(target, alias, "dir");
    const canonicalTarget = await realpath(target);
    const service = repository("a", canonicalTarget, "service");
    const guard = new AllowedRoots(allowed);
    const workingTreePaths: string[] = [];
    const resolver = new RequirementResolver({
      registry: new FakeResolutionRegistry([service]),
      graph: new FakeRequirementGraph(
        new Map([[service.graphProjectName, searchResult(service.graphProjectName, [])]])
      ),
      assertPathAllowed: async path => {
        const authorized = await guard.assertPathAllowed(path);
        await unlink(alias);
        await symlink(outside, alias, "dir");
        return authorized;
      },
      assertRepositoryAllowed: path => guard.assertAllowed(path),
      resolveWorkingTree: async path => {
        workingTreePaths.push(path);
        return { rootPath: path, commit: "abc123" };
      }
    });

    const result = await resolver.resolve({
      requirement: "notify",
      currentPath: alias
    });

    expect(result.currentRepository).toEqual({
      rootPath: canonicalTarget,
      registered: true,
      repositoryId: service.repositoryId
    });
    expect(workingTreePaths).toEqual([canonicalTarget]);
    expect(workingTreePaths).not.toContain(alias);
  });

  it("does not expose a blocked containing registry record for an allowed nested path", async () => {
    const blocked = repository("b", "/scope", "legacy-scope");
    const graph = new FakeRequirementGraph(new Map());
    const workingTreePaths: string[] = [];
    const resolver = new RequirementResolver({
      registry: new FakeResolutionRegistry([blocked]),
      graph,
      assertPathAllowed: async () => undefined,
      assertRepositoryAllowed: async rootPath => {
        if (rootPath === blocked.rootPath) {
          const error = new Error("Repository path is not allowed") as Error & {
            code: string;
            details: Record<string, unknown>;
          };
          error.code = "PATH_NOT_ALLOWED";
          error.details = {};
          throw error;
        }
      },
      resolveWorkingTree: async path => {
        workingTreePaths.push(path);
        return { rootPath: path, commit: "abc123" };
      }
    });

    const result = await resolver.resolve({
      requirement: "notify",
      currentPath: "/scope/allowed"
    });
    const serialized = JSON.stringify(result);

    expect(result.currentRepository).toEqual({
      rootPath: "/scope/allowed",
      registered: false
    });
    expect(result.candidates).toEqual([]);
    expect(serialized).not.toContain(`"rootPath":"${blocked.rootPath}"`);
    expect(serialized).not.toContain(blocked.repositoryId);
    expect(graph.calls).toEqual([]);
    expect(workingTreePaths).toEqual(["/scope/allowed"]);
  });

  it("isolates registered repositories outside allowed roots before Graph or Git access", async () => {
    const healthy = repository("a", "/work/healthy", "healthy");
    const blocked = repository("b", "/private/blocked", "blocked");
    const graph = new FakeRequirementGraph(
      new Map([[healthy.graphProjectName, searchResult(healthy.graphProjectName, [])]])
    );
    const workingTreePaths: string[] = [];
    const resolver = new RequirementResolver({
      registry: new FakeResolutionRegistry([healthy, blocked]),
      graph,
      assertRepositoryAllowed: async rootPath => {
        if (rootPath === blocked.rootPath) {
          const error = new Error("Repository path is not allowed") as Error & {
            code: string;
            details: Record<string, unknown>;
          };
          error.code = "PATH_NOT_ALLOWED";
          error.details = {};
          throw error;
        }
      },
      resolveWorkingTree: async path => {
        workingTreePaths.push(path);
        return { rootPath: path, commit: "abc123" };
      }
    });

    const result = await resolver.resolve({ requirement: "notify" });

    expect(graph.calls.map(call => call.projectName)).toEqual([healthy.graphProjectName]);
    expect(workingTreePaths).toEqual([healthy.rootPath]);
    expect(result.uncertainties).toContain(
      `Repository ${blocked.repositoryId}: search failed`
    );
    expect(result.uncertainties.join(" ")).not.toContain(blocked.rootPath);
  });

  it("limits active repository graph searches to four", async () => {
    const repositories = Array.from({ length: 6 }, (_, index) =>
      repository(String.fromCharCode(97 + index), `/work/service-${index}`, `service-${index}`)
    );
    const registry = new FakeResolutionRegistry(repositories);
    let active = 0;
    let maximumActive = 0;
    const resolver = new RequirementResolver({
      registry,
      graph: {
        async searchGraph(projectName) {
          active += 1;
          maximumActive = Math.max(maximumActive, active);
          await new Promise(resolve => setTimeout(resolve, 5));
          active -= 1;
          return searchResult(projectName, []);
        }
      },
      resolveWorkingTree: async path => ({ rootPath: path, commit: "abc123" })
    });

    await resolver.resolve({ requirement: "notify", limit: 6 });

    expect(maximumActive).toBe(4);
  });
});

function createResolver(
  registry: FakeResolutionRegistry,
  graph: FakeRequirementGraph
): RequirementResolver {
  return new RequirementResolver({
    registry,
    graph,
    resolveWorkingTree: async path => ({ rootPath: path, commit: "abc123" })
  });
}

class FakeResolutionRegistry {
  capabilities: Capability[] = [];

  constructor(readonly repositories: RepositoryRecord[]) {}

  list(): RepositoryRecord[] {
    return this.repositories;
  }

  listCapabilities(): Capability[] {
    return this.capabilities;
  }
}

class FakeRequirementGraph {
  readonly calls: Array<{
    projectName: string;
    query: string;
    semanticQueries: readonly string[];
    limit: number;
  }> = [];

  constructor(
    private readonly results: Map<string, GraphSearchResult>,
    private readonly failures = new Map<string, Error>()
  ) {}

  async searchGraph(
    projectName: string,
    query: string,
    semanticQueries: readonly string[],
    limit: number
  ): Promise<GraphSearchResult> {
    this.calls.push({ projectName, query, semanticQueries, limit });
    const failure = this.failures.get(projectName);
    if (failure !== undefined) {
      throw failure;
    }
    return this.results.get(projectName) ?? searchResult(projectName, []);
  }
}

function repository(
  key: string,
  rootPath: string,
  graphProjectName: string
): RepositoryRecord {
  return {
    repositoryId: key.repeat(24),
    rootPath,
    remote: null,
    branch: "main",
    indexedCommit: "abc123",
    graphProjectName,
    graphAssetPath: `${rootPath}/.codebase-memory/graph.db.zst`,
    graphBackend: "codebase-memory-mcp",
    graphBackendVersion: "0.9.0",
    indexedAt: "2026-07-16T12:00:00.000Z",
    updatedAt: "2026-07-16T12:00:00.000Z"
  };
}

function gradingCapability(repositoryRecord: RepositoryRecord): Capability {
  return {
    id: "111111111111111111111111",
    repositoryId: repositoryRecord.repositoryId,
    commit: repositoryRecord.indexedCommit,
    name: "作文智能批改",
    description: "提交作文并异步执行 AI 批改，完成后通知调用方",
    provenance: "agent-derived",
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
        repositoryId: repositoryRecord.repositoryId,
        commit: repositoryRecord.indexedCommit,
        file: "src/EssayController.java",
        symbol: "EssayController.submitEssay",
        relation: "CALLS",
        confidence: 0.96
      }
    ]
  };
}

function node(
  name: string,
  qualifiedName: string,
  label: string,
  score: number,
  entryPoint: boolean
): GraphNodeCandidate {
  return {
    name,
    qualifiedName,
    label,
    filePath: `src/${name}.java`,
    score,
    entryPoint,
    source: "semantic"
  };
}

function searchResult(
  projectName: string,
  candidates: GraphNodeCandidate[]
): GraphSearchResult {
  return { projectName, candidates, total: candidates.length };
}
