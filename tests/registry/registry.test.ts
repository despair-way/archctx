import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  Capability,
  RepositoryRecord
} from "../../src/core/assets/models.js";
import { RepositoryRegistry } from "../../src/core/registry/registry.js";
import { createTemporaryDirectory, removeTemporaryDirectory } from "../helpers/temporary-directory.js";

describe("RepositoryRegistry", () => {
  const registries: RepositoryRegistry[] = [];
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    for (const registry of registries.splice(0)) {
      registry.close();
    }
    await Promise.all(temporaryDirectories.splice(0).map(removeTemporaryDirectory));
  });

  it("upserts complete repository records and lists them by canonical root", async () => {
    const stateDirectory = await createTemporaryDirectory(join(tmpdir(), "archctx-registry-"));
    temporaryDirectories.push(stateDirectory);
    const registry = new RepositoryRegistry(join(stateDirectory, "registry.sqlite"));
    registries.push(registry);
    const serviceB = createRecord({
      repositoryId: "bbbbbbbbbbbbbbbbbbbbbbbb",
      rootPath: "/work/service-b",
      remote: null,
      graphProjectName: "service-b"
    });
    const serviceA = createRecord({
      repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      rootPath: "/work/service-a",
      remote: "https://example.com/acme/service-a.git",
      graphProjectName: "service-a"
    });

    registry.upsert(serviceB);
    registry.upsert(serviceA);

    expect(registry.list()).toEqual([serviceA, serviceB]);
    expect(registry.get(serviceA.repositoryId)).toEqual(serviceA);
    expect(registry.get("missing")).toBeNull();
  });

  it("replaces the mutable indexed state without changing repository identity", async () => {
    const stateDirectory = await createTemporaryDirectory(join(tmpdir(), "archctx-registry-"));
    temporaryDirectories.push(stateDirectory);
    const registry = new RepositoryRegistry(join(stateDirectory, "registry.sqlite"));
    registries.push(registry);
    const original = createRecord({
      repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      rootPath: "/work/service-a",
      remote: "https://example.com/acme/service-a.git",
      graphProjectName: "service-a"
    });
    const updated: RepositoryRecord = {
      ...original,
      branch: "feature/graph-assets",
      indexedCommit: "def456",
      graphAssetPath: "/work/service-a/.codebase-memory/new-graph.db.zst",
      indexedAt: "2026-07-16T13:00:00.000Z",
      updatedAt: "2026-07-16T13:00:01.000Z"
    };

    registry.upsert(original);
    registry.upsert(updated);

    expect(registry.list()).toHaveLength(1);
    expect(registry.get(original.repositoryId)).toEqual(updated);
  });

  it("transactionally replaces capability projections for one repository", async () => {
    const stateDirectory = await createTemporaryDirectory(join(tmpdir(), "archctx-registry-"));
    temporaryDirectories.push(stateDirectory);
    const registry = new RepositoryRegistry(join(stateDirectory, "registry.sqlite"));
    registries.push(registry);
    const serviceA = createRecord({
      repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      rootPath: "/work/service-a",
      remote: null,
      graphProjectName: "service-a"
    });
    const serviceB = createRecord({
      repositoryId: "bbbbbbbbbbbbbbbbbbbbbbbb",
      rootPath: "/work/service-b",
      remote: null,
      graphProjectName: "service-b"
    });
    registry.upsert(serviceA);
    registry.upsert(serviceB);
    const grading = capability(serviceA, "111111111111111111111111", "作文智能批改");
    const notification = capability(
      serviceA,
      "222222222222222222222222",
      "异步批改通知"
    );
    const enrollment = capability(
      serviceB,
      "333333333333333333333333",
      "课程报名"
    );

    registry.replaceCapabilities(serviceA.repositoryId, [grading], serviceA.updatedAt);
    registry.replaceCapabilities(serviceB.repositoryId, [enrollment], serviceB.updatedAt);
    registry.replaceCapabilities(
      serviceA.repositoryId,
      [notification],
      "2026-07-16T13:00:00.000Z"
    );

    expect(registry.listCapabilitiesByRepository(serviceA.repositoryId)).toEqual([
      notification
    ]);
    expect(registry.listCapabilities()).toEqual([notification, enrollment]);
    expect(registry.countCapabilitiesByRepository()).toEqual(
      new Map([
        [serviceA.repositoryId, 1],
        [serviceB.repositoryId, 1]
      ])
    );

    registry.replaceCapabilities(serviceA.repositoryId, [], serviceA.updatedAt);

    expect(registry.listCapabilitiesByRepository(serviceA.repositoryId)).toEqual([]);
    expect(registry.listCapabilitiesByRepository(serviceB.repositoryId)).toEqual([
      enrollment
    ]);
    expect(registry.countCapabilitiesByRepository()).toEqual(
      new Map([[serviceB.repositoryId, 1]])
    );
  });
});

function createRecord(
  overrides: Pick<
    RepositoryRecord,
    "repositoryId" | "rootPath" | "remote" | "graphProjectName"
  >
): RepositoryRecord {
  return {
    ...overrides,
    branch: "main",
    indexedCommit: "abc123",
    graphAssetPath: `${overrides.rootPath}/.codebase-memory/graph.db.zst`,
    graphBackend: "codebase-memory-mcp",
    graphBackendVersion: "0.6.1",
    indexedAt: "2026-07-16T12:00:00.000Z",
    updatedAt: "2026-07-16T12:00:01.000Z"
  };
}

function capability(
  repository: RepositoryRecord,
  id: string,
  name: string
): Capability {
  return {
    id,
    name,
    description: `${name}能力`,
    repositoryId: repository.repositoryId,
    commit: repository.indexedCommit,
    provenance: "agent-derived",
    confidence: 0.9,
    entrypoints: [
      {
        kind: "method",
        name: "execute",
        file: "src/Service.java",
        symbol: "Service.execute"
      }
    ],
    supportingEvidence: [
      {
        repositoryId: repository.repositoryId,
        commit: repository.indexedCommit,
        file: "src/Service.java",
        symbol: "Service.execute",
        relation: "CALLS",
        confidence: 0.95
      }
    ]
  };
}
