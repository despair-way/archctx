import { describe, expect, it } from "vitest";
import type {
  Capability,
  CapabilityDraft,
  CapabilityProfile,
  RepositoryRecord
} from "../../src/core/assets/models.js";
import { computeCapabilityId } from "../../src/core/assets/models.js";
import { CapabilityService } from "../../src/core/capabilities/capability-service.js";

describe("CapabilityService", () => {
  it("adds trusted identity fields and saves an evidence-backed profile", async () => {
    const registry = new FakeCapabilityRegistry();
    const assets = new FakeCapabilityAssets();
    const service = createService(registry, assets);

    const profile = await service.save({
      repositoryId: repository().repositoryId,
      capabilities: [draft()]
    });

    expect(profile).toEqual({
      schemaVersion: 1,
      repositoryId: repository().repositoryId,
      commit: repository().indexedCommit,
      generatedAt: "2026-07-16T14:00:00.000Z",
      capabilities: [
        {
          ...draft(),
          id: computeCapabilityId(repository().repositoryId, draft().name),
          repositoryId: repository().repositoryId,
          commit: repository().indexedCommit,
          provenance: "agent-derived"
        }
      ]
    });
    expect(assets.writes).toEqual([{ rootPath: repository().rootPath, profile }]);
    expect(registry.replacements).toEqual([
      {
        repositoryId: repository().repositoryId,
        capabilities: profile.capabilities,
        updatedAt: profile.generatedAt
      }
    ]);
  });

  it("rejects unsupported, mismatched, duplicate, and invalid capability drafts before writing", async () => {
    const invalidDrafts: CapabilityDraft[][] = [
      [{ ...draft(), name: " " }],
      [{ ...draft(), description: "" }],
      [{ ...draft(), entrypoints: [] }],
      [{ ...draft(), supportingEvidence: [] }],
      [{ ...draft(), confidence: Number.NaN }],
      [{ ...draft(), confidence: 1.1 }],
      [
        {
          ...draft(),
          supportingEvidence: [
            { ...draft().supportingEvidence[0]!, repositoryId: "wrong-repository" }
          ]
        }
      ],
      [
        {
          ...draft(),
          supportingEvidence: [
            { ...draft().supportingEvidence[0]!, commit: "wrong-commit" }
          ]
        }
      ],
      [
        {
          ...draft(),
          entrypoints: [{ ...draft().entrypoints[0]!, symbol: "" }]
        }
      ],
      [
        {
          ...draft(),
          supportingEvidence: [
            { ...draft().supportingEvidence[0]!, relation: "" }
          ]
        }
      ],
      [draft(), { ...draft(), name: "  作文智能批改  " }]
    ];

    for (const capabilities of invalidDrafts) {
      const registry = new FakeCapabilityRegistry();
      const assets = new FakeCapabilityAssets();
      const service = createService(registry, assets);

      await expect(
        service.save({ repositoryId: repository().repositoryId, capabilities })
      ).rejects.toMatchObject({ code: "CAPABILITY_PROFILE_INVALID" });
      expect(assets.writes).toEqual([]);
      expect(registry.replacements).toEqual([]);
    }
  });

  it("rejects an unknown repository", async () => {
    const registry = new FakeCapabilityRegistry();
    registry.record = null;
    const service = createService(registry, new FakeCapabilityAssets());

    await expect(
      service.save({ repositoryId: "missing", capabilities: [draft()] })
    ).rejects.toMatchObject({ code: "REPOSITORY_NOT_FOUND" });
  });

  it("bounds evidence snippets before persistence", async () => {
    const service = createService(
      new FakeCapabilityRegistry(),
      new FakeCapabilityAssets()
    );
    const longSnippet = "x".repeat(1_500);
    const value = draft();
    value.supportingEvidence[0] = {
      ...value.supportingEvidence[0]!,
      snippet: longSnippet
    };

    const profile = await service.save({
      repositoryId: repository().repositoryId,
      capabilities: [value]
    });

    expect(profile.capabilities[0]?.supportingEvidence[0]?.snippet).toHaveLength(1_200);
  });

  it("reads an existing profile and returns null before enrichment", async () => {
    const assets = new FakeCapabilityAssets();
    const service = createService(new FakeCapabilityRegistry(), assets);

    await expect(service.get(repository().repositoryId)).resolves.toBeNull();
    assets.profile = profile();
    await expect(service.get(repository().repositoryId)).resolves.toEqual(profile());
    expect(assets.reads).toEqual([repository().rootPath, repository().rootPath]);
  });

  it("rejects blocked repositories before asset access or registry mutation", async () => {
    const registry = new FakeCapabilityRegistry();
    const assets = new FakeCapabilityAssets();
    const service = new CapabilityService({
      registry,
      assets,
      assertRepositoryAllowed: async () => {
        throw pathNotAllowed();
      }
    });

    await expect(
      service.save({ repositoryId: repository().repositoryId, capabilities: [draft()] })
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED", details: {} });
    await expect(service.get(repository().repositoryId)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      details: {}
    });
    expect(assets.writes).toEqual([]);
    expect(assets.reads).toEqual([]);
    expect(registry.replacements).toEqual([]);
  });
});

function createService(
  registry: FakeCapabilityRegistry,
  assets: FakeCapabilityAssets
): CapabilityService {
  return new CapabilityService({
    registry,
    assets,
    clock: () => new Date("2026-07-16T14:00:00.000Z")
  });
}

class FakeCapabilityRegistry {
  record: RepositoryRecord | null = repository();
  readonly replacements: Array<{
    repositoryId: string;
    capabilities: readonly Capability[];
    updatedAt: string;
  }> = [];

  get(repositoryId: string): RepositoryRecord | null {
    return this.record?.repositoryId === repositoryId ? this.record : null;
  }

  replaceCapabilities(
    repositoryId: string,
    capabilities: readonly Capability[],
    updatedAt: string
  ): void {
    this.replacements.push({ repositoryId, capabilities, updatedAt });
  }
}

class FakeCapabilityAssets {
  profile: CapabilityProfile | null = null;
  readonly writes: Array<{ rootPath: string; profile: CapabilityProfile }> = [];
  readonly reads: string[] = [];

  async writeCapabilityProfile(
    rootPath: string,
    profile: CapabilityProfile
  ): Promise<void> {
    this.writes.push({ rootPath, profile });
    this.profile = profile;
  }

  async readCapabilityProfileOrNull(rootPath: string): Promise<CapabilityProfile | null> {
    this.reads.push(rootPath);
    return this.profile;
  }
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

function draft(): CapabilityDraft {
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
        repositoryId: repository().repositoryId,
        commit: repository().indexedCommit,
        file: "src/EssayController.java",
        symbol: "EssayController.submitEssay",
        relation: "DECLARES",
        confidence: 0.96
      }
    ]
  };
}

function profile(): CapabilityProfile {
  return {
    schemaVersion: 1,
    repositoryId: repository().repositoryId,
    commit: repository().indexedCommit,
    generatedAt: "2026-07-16T14:00:00.000Z",
    capabilities: [
      {
        ...draft(),
        id: computeCapabilityId(repository().repositoryId, draft().name),
        repositoryId: repository().repositoryId,
        commit: repository().indexedCommit,
        provenance: "agent-derived"
      }
    ]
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
