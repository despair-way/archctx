import { describe, expect, it } from "vitest";
import type {
  Capability,
  RepositoryRecord
} from "../../src/core/assets/models.js";
import * as contextPackModule from "../../src/core/context/context-pack-service.js";
import { ContextPackService } from "../../src/core/context/context-pack-service.js";
import type {
  GraphSnippetResult,
  GraphTraceOptions,
  GraphTraceResult
} from "../../src/core/graph/graph-backend.js";
import type {
  RequirementResolution,
  ResolveRequirementInput
} from "../../src/core/resolve/requirement-resolver.js";

describe("ContextPackService", () => {
  it("expands selected capabilities into graph-backed source context", async () => {
    const graph = new FakeContextGraph();
    const service = createService(graph);

    const pack = await service.build({
      requirement: "增加作文批改完成通知",
      candidateIds: [capability().id],
      currentPath: "/work/consumer",
      tokenBudget: 4_096
    });

    expect(pack).toMatchObject({
      query: "增加作文批改完成通知",
      currentRepository: { rootPath: "/work/consumer", registered: false },
      candidateRepositories: [{ repositoryId: repository().repositoryId }],
      capabilities: [{ id: capability().id }],
      entrypoints: [{ symbol: "EssayController.submitEssay" }],
      interfaces: [{ qualifiedName: "GradingPort" }],
      models: [{ qualifiedName: "EssayRequest" }],
      staleness: [
        {
          repositoryId: repository().repositoryId,
          indexedCommit: "abc123",
          currentCommit: "abc123",
          stale: false
        }
      ],
      truncated: false
    });
    expect(pack.callPaths[0]).toMatchObject({
      functionName: "EssayController.submitEssay",
      paths: [{ relationship: "CALLS", target: "GradingService.grade" }]
    });
    expect(pack.evidence[0]).toMatchObject({
      relation: "CALLS",
      snippet: "public void submitEssay() {}"
    });
    expect(graph.traceCalls).toEqual([
      {
        projectName: "notification-service",
        functionName: "EssayController.submitEssay",
        options: { direction: "both", depth: 4 }
      }
    ]);
    expect(graph.snippetCalls).toEqual([
      {
        projectName: "notification-service",
        qualifiedName: "EssayController.submitEssay",
        includeNeighbors: true
      },
      {
        projectName: "notification-service",
        qualifiedName: "EssayService.grade",
        includeNeighbors: true
      }
    ]);
  });

  it("retains attributable same-named artifacts from two repositories", async () => {
    const resolution = resolved();
    const first = resolution.candidates[0]!;
    const firstEntrypoint = first.capability!.entrypoints[0]!;
    first.capability = {
      ...first.capability!,
      entrypoints: [firstEntrypoint, { ...firstEntrypoint }]
    };
    first.graphCandidates = [
      ...first.graphCandidates,
      ...first.graphCandidates.map(candidate => ({ ...candidate }))
    ];
    const secondRepository: RepositoryRecord = {
      ...repository(),
      repositoryId: "bbbbbbbbbbbbbbbbbbbbbbbb",
      rootPath: "/work/grading-service",
      graphProjectName: "grading-service"
    };
    const secondCapability: Capability = {
      ...capability(),
      id: "222222222222222222222222",
      repositoryId: secondRepository.repositoryId,
      entrypoints: [firstEntrypoint, { ...firstEntrypoint }],
      supportingEvidence: capability().supportingEvidence.map(evidence => ({
        ...evidence,
        repositoryId: secondRepository.repositoryId
      }))
    };
    resolution.candidates.push({
      ...first,
      candidateId: secondCapability.id,
      repository: secondRepository,
      capability: secondCapability,
      graphCandidates: first.graphCandidates.map(candidate => ({ ...candidate }))
    });
    const graph = new FakeContextGraph();

    const pack = await createService(graph, resolution).build({
      requirement: resolution.query,
      candidateIds: [first.candidateId, secondCapability.id],
      tokenBudget: 8_192
    });

    expect(pack.entrypoints).toEqual([
      {
        repositoryId: repository().repositoryId,
        graphProjectName: repository().graphProjectName,
        ...firstEntrypoint
      },
      {
        repositoryId: secondRepository.repositoryId,
        graphProjectName: secondRepository.graphProjectName,
        ...firstEntrypoint
      }
    ]);
    expect(pack.interfaces).toEqual([
      expect.objectContaining({
        repositoryId: repository().repositoryId,
        graphProjectName: repository().graphProjectName,
        qualifiedName: "GradingPort"
      }),
      expect.objectContaining({
        repositoryId: secondRepository.repositoryId,
        graphProjectName: secondRepository.graphProjectName,
        qualifiedName: "GradingPort"
      })
    ]);
    expect(pack.models).toEqual([
      expect.objectContaining({
        repositoryId: repository().repositoryId,
        graphProjectName: repository().graphProjectName,
        qualifiedName: "EssayRequest"
      }),
      expect.objectContaining({
        repositoryId: secondRepository.repositoryId,
        graphProjectName: secondRepository.graphProjectName,
        qualifiedName: "EssayRequest"
      })
    ]);
    expect(graph.traceCalls).toEqual([
      expect.objectContaining({ projectName: repository().graphProjectName }),
      expect.objectContaining({ projectName: secondRepository.graphProjectName })
    ]);
  });

  it("truncates optional detail deterministically under small budgets", async () => {
    const service = createService(new FakeContextGraph());

    const small = await service.build({
      requirement: "增加作文批改完成通知",
      candidateIds: [capability().id],
      tokenBudget: 128
    });
    const medium = await service.build({
      requirement: "增加作文批改完成通知",
      candidateIds: [capability().id],
      tokenBudget: 512
    });
    const large = await service.build({
      requirement: "增加作文批改完成通知",
      candidateIds: [capability().id],
      tokenBudget: 4_096
    });

    expect(small.truncated).toBe(true);
    expect(small.evidence.every(item => item.snippet === undefined)).toBe(true);
    expect(medium.truncated).toBe(true);
    expect(large.truncated).toBe(false);
    expect(JSON.stringify(small).length).toBeLessThanOrEqual(128 * 4);
    expect(JSON.stringify(medium).length).toBeLessThanOrEqual(512 * 4);
    expect(JSON.stringify(small).length).toBeLessThan(JSON.stringify(medium).length);
    expect(JSON.stringify(medium).length).toBeLessThan(JSON.stringify(large).length);
  });

  it("normalizes non-finite budgets to the 128-token hard minimum", async () => {
    for (const tokenBudget of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const pack = await createService(new FakeContextGraph()).build({
        requirement: "增加作文批改完成通知",
        candidateIds: [capability().id],
        tokenBudget
      });
      expect(JSON.stringify(pack).length).toBeLessThanOrEqual(128 * 4);
    }

    const oversized = resolved();
    oversized.query = "x".repeat(1_000);
    for (const tokenBudget of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      await expect(
        createService(new FakeContextGraph(), oversized).build({
          requirement: oversized.query,
          candidateIds: [capability().id],
          tokenBudget
        })
      ).rejects.toMatchObject({
        code: "CONTEXT_BUDGET_TOO_SMALL",
        details: { budget: 512 }
      });
    }
  });

  it("finds the longest Unicode-safe uncertainty prefix with bounded checks", () => {
    const findLongestFittingCodePointPrefix = (
      contextPackModule as typeof contextPackModule & {
        findLongestFittingCodePointPrefix?: (
          value: string,
          fits: (prefix: string) => boolean
        ) => string | null;
      }
    ).findLongestFittingCodePointPrefix;
    expect(findLongestFittingCodePointPrefix).toBeTypeOf("function");

    const uncertainty = "\\\"😀\n".repeat(4_096);
    let checks = 0;
    const prefix = findLongestFittingCodePointPrefix!(uncertainty, value => {
      checks += 1;
      return JSON.stringify(value).length <= 2_000;
    });

    expect(JSON.stringify(prefix).length).toBeLessThanOrEqual(2_000);
    expect(prefix).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
    expect(checks).toBeLessThanOrEqual(
      Math.ceil(Math.log2(Array.from(uncertainty).length)) + 2
    );
  });

  it("does not mutate resolver-owned context while exhausting optional arrays", async () => {
    const resolution = resolved();
    resolution.uncertainties = ["\\\"😀\n".repeat(4_096)];
    const before = structuredClone(resolution);

    const pack = await createService(
      new FakeContextGraph(),
      resolution,
      false
    ).build({
      requirement: resolution.query,
      candidateIds: [capability().id],
      tokenBudget: 128
    });

    expect(JSON.stringify(pack).length).toBeLessThanOrEqual(128 * 4);
    expect(pack.uncertainties[0]).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
    expect(resolution).toEqual(before);
    expect(pack).toMatchObject({
      evidence: [],
      callPaths: [],
      interfaces: [],
      models: [],
      entrypoints: [],
      capabilities: [],
      candidateRepositories: [],
      staleness: []
    });
  });

  it("rejects a budget that cannot hold the minimum response", async () => {
    const resolution = resolved();
    resolution.query = "x".repeat(1_000);
    const service = createService(new FakeContextGraph(), resolution);

    await expect(
      service.build({
        requirement: resolution.query,
        candidateIds: [capability().id],
        tokenBudget: 128
      })
    ).rejects.toMatchObject({
      code: "CONTEXT_BUDGET_TOO_SMALL",
      details: { budget: 512 }
    });
  });

  it("preserves stale and unknown working-tree state as uncertainty", async () => {
    const resolution = resolved();
    resolution.candidates[0] = {
      ...resolution.candidates[0]!,
      stale: true,
      currentCommit: null
    };
    resolution.uncertainties.push("Repository working tree is unavailable");
    const service = createService(new FakeContextGraph(), resolution);

    const pack = await service.build({
      requirement: resolution.query,
      candidateIds: [capability().id],
      tokenBudget: 4_096
    });

    expect(pack.staleness[0]).toEqual({
      repositoryId: repository().repositoryId,
      indexedCommit: "abc123",
      currentCommit: null,
      stale: true
    });
    expect(pack.uncertainties).toContain("Repository working tree is unavailable");
  });

  it("redacts paths, symbols, diagnostics, and corrupt IDs from Graph uncertainties", async () => {
    const resolution = resolved();
    const candidate = resolution.candidates[0]!;
    candidate.repository = {
      ...candidate.repository,
      repositoryId:
        "https://CONTEXT_CREDENTIAL_SENTINEL@example.invalid/CONTEXT_ID_SENTINEL",
      rootPath: "/private/CONTEXT_PATH_SENTINEL"
    };
    candidate.capability = {
      ...candidate.capability!,
      entrypoints: [
        ...candidate.capability!.entrypoints.map(entrypoint => ({
          ...entrypoint,
          symbol: "CONTEXT_ENTRYPOINT_SYMBOL_SENTINEL"
        })),
        {
          ...candidate.capability!.entrypoints[0]!,
          name: "secondary",
          symbol: "CONTEXT_SECOND_ENTRYPOINT_SYMBOL_SENTINEL"
        }
      ],
      supportingEvidence: candidate.capability!.supportingEvidence.map(evidence => ({
        ...evidence,
        symbol: "CONTEXT_EVIDENCE_SYMBOL_SENTINEL"
      }))
    };
    const graph = new FakeContextGraph();
    graph.traceError = new Error(
      "CONTEXT_TRACE_DIAGNOSTIC_SENTINEL /private/trace"
    );
    graph.snippetError = new Error(
      "CONTEXT_SNIPPET_DIAGNOSTIC_SENTINEL /private/snippet"
    );

    const pack = await createService(graph, resolution).build({
      requirement: resolution.query,
      candidateIds: [candidate.candidateId],
      tokenBudget: 4_096
    });
    const uncertaintyText = pack.uncertainties.join(" ");

    expect(pack.uncertainties).toContain(
      "Repository unknown: graph path unavailable"
    );
    expect(pack.uncertainties).toContain(
      "Repository unknown: source snippet unavailable"
    );
    expect(
      pack.uncertainties.filter(
        uncertainty => uncertainty === "Repository unknown: graph path unavailable"
      )
    ).toHaveLength(1);
    expect(
      pack.uncertainties.filter(
        uncertainty =>
          uncertainty === "Repository unknown: source snippet unavailable"
      )
    ).toHaveLength(1);
    expect(uncertaintyText).not.toContain("CONTEXT_PATH_SENTINEL");
    expect(uncertaintyText).not.toContain("CONTEXT_ENTRYPOINT_SYMBOL_SENTINEL");
    expect(uncertaintyText).not.toContain(
      "CONTEXT_SECOND_ENTRYPOINT_SYMBOL_SENTINEL"
    );
    expect(uncertaintyText).not.toContain("CONTEXT_EVIDENCE_SYMBOL_SENTINEL");
    expect(uncertaintyText).not.toContain("CONTEXT_CREDENTIAL_SENTINEL");
    expect(uncertaintyText).not.toContain("CONTEXT_ID_SENTINEL");
    expect(uncertaintyText).not.toContain("CONTEXT_TRACE_DIAGNOSTIC_SENTINEL");
    expect(uncertaintyText).not.toContain("CONTEXT_SNIPPET_DIAGNOSTIC_SENTINEL");
  });

  it("rejects unknown candidate IDs and traces evidence by repository", async () => {
    const graph = new FakeContextGraph();
    const service = createService(graph);

    await expect(
      service.build({
        requirement: "grading",
        candidateIds: ["missing"],
        tokenBudget: 1_000
      })
    ).rejects.toMatchObject({ code: "CONTEXT_CANDIDATE_NOT_FOUND" });
    await expect(
      service.traceEvidence({
        repositoryId: repository().repositoryId,
        symbol: "EssayController.submitEssay",
        direction: "callers",
        depth: 2
      })
    ).resolves.toMatchObject({
      projectName: "notification-service",
      direction: "callers",
      depth: 2
    });
  });

  it("rejects blocked repositories before graph expansion or tracing", async () => {
    const graph = new FakeContextGraph();
    const service = new ContextPackService({
      resolver: {
        async resolve(): Promise<RequirementResolution> {
          return resolved();
        }
      },
      graph,
      registry: {
        get(repositoryId: string): RepositoryRecord | null {
          return repositoryId === repository().repositoryId ? repository() : null;
        }
      },
      assertRepositoryAllowed: async () => {
        throw pathNotAllowed();
      }
    });

    await expect(
      service.build({
        requirement: "grading",
        candidateIds: [capability().id],
        tokenBudget: 1_000
      })
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED", details: {} });
    await expect(
      service.traceEvidence({
        repositoryId: repository().repositoryId,
        symbol: "EssayController.submitEssay"
      })
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED", details: {} });
    expect(graph.traceCalls).toEqual([]);
    expect(graph.snippetCalls).toEqual([]);
  });
});

function createService(
  graph: FakeContextGraph,
  resolution: RequirementResolution = resolved(),
  cloneResolution = true
): ContextPackService {
  return new ContextPackService({
    resolver: {
      async resolve(_input: ResolveRequirementInput): Promise<RequirementResolution> {
        return cloneResolution ? structuredClone(resolution) : resolution;
      }
    },
    graph,
    registry: {
      get(repositoryId: string): RepositoryRecord | null {
        return repositoryId === repository().repositoryId ? repository() : null;
      }
    }
  });
}

class FakeContextGraph {
  traceError: Error | null = null;
  snippetError: Error | null = null;
  readonly traceCalls: Array<{
    projectName: string;
    functionName: string;
    options: GraphTraceOptions;
  }> = [];
  readonly snippetCalls: Array<{
    projectName: string;
    qualifiedName: string;
    includeNeighbors: boolean;
  }> = [];

  async tracePath(
    projectName: string,
    functionName: string,
    options: GraphTraceOptions
  ): Promise<GraphTraceResult> {
    this.traceCalls.push({ projectName, functionName, options });
    if (this.traceError !== null) {
      throw this.traceError;
    }
    return {
      projectName,
      functionName,
      direction: options.direction,
      depth: options.depth,
      paths: [{ relationship: "CALLS", target: "GradingService.grade" }]
    };
  }

  async getCodeSnippet(
    projectName: string,
    qualifiedName: string,
    includeNeighbors: boolean
  ): Promise<GraphSnippetResult> {
    this.snippetCalls.push({ projectName, qualifiedName, includeNeighbors });
    if (this.snippetError !== null) {
      throw this.snippetError;
    }
    return {
      projectName,
      qualifiedName,
      snippet: { code: "public void submitEssay() {}" }
    };
  }
}

function resolved(): RequirementResolution {
  return {
    query: "增加作文批改完成通知",
    currentRepository: { rootPath: "/work/consumer", registered: false },
    candidates: [
      {
        candidateId: capability().id,
        repository: repository(),
        capability: capability(),
        graphCandidates: [
          {
            name: "GradingPort",
            qualifiedName: "GradingPort",
            label: "Interface",
            filePath: "src/GradingPort.java",
            score: 0.88,
            entryPoint: false,
            source: "semantic"
          },
          {
            name: "EssayRequest",
            qualifiedName: "EssayRequest",
            label: "Class",
            filePath: "src/EssayRequest.java",
            score: 0.8,
            entryPoint: false,
            source: "semantic"
          }
        ],
        score: 12,
        status: "confirmed",
        reasons: ["capability and graph evidence matched"],
        stale: false,
        currentCommit: "abc123"
      }
    ],
    uncertainties: []
  };
}

function capability(): Capability {
  return {
    id: "111111111111111111111111",
    repositoryId: repository().repositoryId,
    commit: "abc123",
    name: "作文智能批改",
    description: "提交作文并异步执行 AI 批改",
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
        repositoryId: repository().repositoryId,
        commit: "abc123",
        file: "src/EssayController.java",
        symbol: "EssayController.submitEssay",
        relation: "CALLS",
        confidence: 0.96,
        snippet: "old snippet"
      },
      {
        repositoryId: repository().repositoryId,
        commit: "abc123",
        file: "src/EssayService.java",
        symbol: "EssayService.grade",
        relation: "IMPLEMENTS",
        confidence: 0.9,
        snippet: "secondary snippet"
      }
    ]
  };
}

function repository(): RepositoryRecord {
  return {
    repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    rootPath: "/work/notification-service",
    remote: null,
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

function pathNotAllowed(): Error & { code: string; details: Record<string, unknown> } {
  const error = new Error("Repository path is outside configured Archctx roots") as Error & {
    code: string;
    details: Record<string, unknown>;
  };
  error.code = "PATH_NOT_ALLOWED";
  error.details = {};
  return error;
}
