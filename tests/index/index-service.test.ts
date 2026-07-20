import { mkdir, realpath, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ArchctxManifest,
  ProjectSnapshot,
  RepositoryRecord
} from "../../src/core/assets/models.js";
import { computeRepositoryId } from "../../src/core/assets/models.js";
import type {
  GraphBackend,
  GraphIndexResult,
  GraphProjectSnapshot
} from "../../src/core/graph/graph-backend.js";
import { IndexService } from "../../src/core/index/index-service.js";
import type { GitRepositoryIdentity } from "../../src/core/repository/git-repository.js";
import { AllowedRoots } from "../../src/core/security/allowed-roots.js";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

describe("IndexService", () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(removeTemporaryDirectory));
  });

  it("indexes the exact project scope and persists graph-backed repository assets", async () => {
    const resolvedPaths: string[] = [];
    const allowedPaths: string[] = [];
    const graph = new FakeGraphBackend();
    const assets = new FakeAssetWriter();
    const registry = new FakeRepositoryCatalog();
    const service = new IndexService({
      resolveRepository: async path => {
        resolvedPaths.push(path);
        return scopedRepositoryIdentity();
      },
      assertRepositoryAllowed: async path => {
        allowedPaths.push(path);
      },
      graph,
      assets,
      registry,
      clock: () => new Date("2026-07-16T12:00:00.000Z")
    });

    const outcome = await service.index("/work/monorepo/services/notification");

    expect(resolvedPaths).toEqual(["/work/monorepo/services/notification"]);
    expect(allowedPaths).toEqual(["/work/monorepo/services/notification"]);
    expect(graph.indexedPaths).toEqual(["/work/monorepo/services/notification"]);
    expect(graph.snapshotProjects).toEqual(["notification-service"]);
    expect(assets.manifests).toHaveLength(1);
    expect(assets.manifests[0]?.rootPath).toBe(
      "/work/monorepo/services/notification"
    );
    expect(assets.manifests[0]?.manifest).toMatchObject({
      schemaVersion: 1,
      repository: {
        repositoryId: computeRepositoryId(
          "https://example.com/acme/platform.git",
          "/work/monorepo/services/notification",
          "services/notification"
        ),
        rootPath: "/work/monorepo/services/notification",
        remote: "https://example.com/acme/platform.git",
        branch: "main",
        commit: "abc123"
      },
      graph: {
        backend: "codebase-memory-mcp",
        backendVersion: "0.6.1",
        projectName: "notification-service",
        assetPath:
          "/work/monorepo/services/notification/.codebase-memory/graph.db.zst"
      },
      indexedAt: "2026-07-16T12:00:00.000Z"
    });
    expect(assets.snapshots[0]?.snapshot).toMatchObject({
      schemaVersion: 1,
      commit: "abc123",
      graphProjectName: "notification-service",
      architecture: { modules: ["grading"] }
    });
    expect(registry.list()).toHaveLength(1);
    expect(outcome).toMatchObject({
      repositoryId: computeRepositoryId(
        "https://example.com/acme/platform.git",
        "/work/monorepo/services/notification",
        "services/notification"
      ),
      rootPath: "/work/monorepo/services/notification",
      indexedCommit: "abc123",
      graphProjectName: "notification-service",
      stale: false
    });
  });

  it("reports an unindexed repository", async () => {
    const service = createService({ commit: "abc123" });

    await expect(service.indexService.status("/work/notification-service")).resolves.toEqual({
      repositoryId: expect.stringMatching(/^[a-f0-9]{24}$/u),
      rootPath: "/work/notification-service",
      currentCommit: "abc123",
      indexedCommit: null,
      graphProjectName: null,
      indexed: false,
      stale: false
    });
  });

  it("reports stale assets when the repository commit has moved", async () => {
    const setup = createService({ commit: "abc123" });
    await setup.indexService.index("/work/notification-service");
    setup.identity.commit = "def456";

    await expect(setup.indexService.status("/work/notification-service")).resolves.toMatchObject({
      currentCommit: "def456",
      indexedCommit: "abc123",
      graphProjectName: "notification-service",
      indexed: true,
      stale: true
    });
  });

  it("rejects repositories outside configured roots before invoking Graph", async () => {
    const graph = new FakeGraphBackend();
    const service = new IndexService({
      resolveRepository: async () => repositoryIdentity(),
      assertRepositoryAllowed: async () => {
        const error = new Error("Repository path is not allowed") as Error & {
          code: string;
        };
        error.code = "PATH_NOT_ALLOWED";
        throw error;
      },
      graph,
      assets: new FakeAssetWriter(),
      registry: new FakeRepositoryCatalog()
    });

    await expect(service.index("/work/notification-service")).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED"
    });
    expect(graph.indexedPaths).toEqual([]);
  });

  it("rejects explicit index and status paths before repository resolution", async () => {
    const resolvedPaths: string[] = [];
    const graph = new FakeGraphBackend();
    const service = new IndexService({
      resolveRepository: async path => {
        resolvedPaths.push(path);
        return repositoryIdentity();
      },
      assertPathAllowed: async () => {
        const error = new Error("Repository path is not allowed") as Error & {
          code: string;
          details: Record<string, unknown>;
        };
        error.code = "PATH_NOT_ALLOWED";
        error.details = {};
        throw error;
      },
      graph,
      assets: new FakeAssetWriter(),
      registry: new FakeRepositoryCatalog()
    });

    await expect(service.index("/private/rejected")).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      details: {}
    });
    await expect(service.status("/private/rejected")).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      details: {}
    });
    expect(resolvedPaths).toEqual([]);
    expect(graph.indexedPaths).toEqual([]);
  });

  it("rejects an in-root symlink escape before repository resolution", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-index-"));
    temporaryDirectories.push(base);
    const allowed = join(base, "allowed");
    const outside = join(base, "outside");
    const escape = join(allowed, "escape");
    await Promise.all([mkdir(allowed), mkdir(outside)]);
    await symlink(outside, escape, "dir");
    const guard = new AllowedRoots(allowed);
    const resolvedPaths: string[] = [];
    const graph = new FakeGraphBackend();
    const service = new IndexService({
      resolveRepository: async path => {
        resolvedPaths.push(path);
        return { ...repositoryIdentity(), rootPath: outside, gitRootPath: outside };
      },
      assertPathAllowed: path => guard.assertPathAllowed(path),
      assertRepositoryAllowed: path => guard.assertAllowed(path),
      graph,
      assets: new FakeAssetWriter(),
      registry: new FakeRepositoryCatalog()
    });

    await expect(service.index(escape)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      details: {}
    });
    await expect(service.status(escape)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      details: {}
    });
    expect(resolvedPaths).toEqual([]);
    expect(graph.indexedPaths).toEqual([]);
  });

  it("resolves only the authorized canonical path after an explicit link is retargeted", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-index-"));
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
    const guard = new AllowedRoots(allowed);
    const resolvedPaths: string[] = [];
    const service = new IndexService({
      resolveRepository: async path => {
        resolvedPaths.push(path);
        return {
          ...repositoryIdentity(),
          rootPath: canonicalTarget,
          gitRootPath: canonicalTarget
        };
      },
      assertPathAllowed: async path => {
        const authorized = await guard.assertPathAllowed(path);
        await unlink(alias);
        await symlink(outside, alias, "dir");
        return authorized;
      },
      assertRepositoryAllowed: path => guard.assertAllowed(path),
      graph: new FakeGraphBackend(),
      assets: new FakeAssetWriter(),
      registry: new FakeRepositoryCatalog()
    });

    await service.index(alias);
    await unlink(alias);
    await symlink(target, alias, "dir");
    await service.status(alias);

    expect(resolvedPaths).toEqual([canonicalTarget, canonicalTarget]);
    expect(resolvedPaths).not.toContain(alias);
  });
});

class FakeGraphBackend implements GraphBackend {
  readonly name = "codebase-memory-mcp";
  readonly indexedPaths: string[] = [];
  readonly snapshotProjects: string[] = [];

  async indexRepository(rootPath: string): Promise<GraphIndexResult> {
    this.indexedPaths.push(rootPath);
    return {
      projectName: "notification-service",
      graphAssetPath: `${rootPath}/.codebase-memory/graph.db.zst`,
      raw: { indexed: true }
    };
  }

  async getProjectSnapshot(projectName: string): Promise<GraphProjectSnapshot> {
    this.snapshotProjects.push(projectName);
    return { projectName, architecture: { modules: ["grading"] } };
  }

  async getVersion(): Promise<string> {
    return "0.6.1";
  }
}

class FakeAssetWriter {
  readonly manifests: Array<{ rootPath: string; manifest: ArchctxManifest }> = [];
  readonly snapshots: Array<{ rootPath: string; snapshot: ProjectSnapshot }> = [];

  async writeManifest(rootPath: string, manifest: ArchctxManifest): Promise<void> {
    this.manifests.push({ rootPath, manifest });
  }

  async writeSnapshot(rootPath: string, snapshot: ProjectSnapshot): Promise<void> {
    this.snapshots.push({ rootPath, snapshot });
  }
}

class FakeRepositoryCatalog {
  private readonly records = new Map<string, RepositoryRecord>();

  upsert(record: RepositoryRecord): void {
    this.records.set(record.repositoryId, record);
  }

  list(): RepositoryRecord[] {
    return [...this.records.values()].sort((a, b) => a.rootPath.localeCompare(b.rootPath));
  }

  get(repositoryId: string): RepositoryRecord | null {
    return this.records.get(repositoryId) ?? null;
  }
}

function repositoryIdentity(): GitRepositoryIdentity {
  return {
    rootPath: "/work/notification-service",
    gitRootPath: "/work/notification-service",
    projectRelativePath: ".",
    remote: "https://example.com/acme/notification-service.git",
    remoteKind: "network",
    branch: "main",
    commit: "abc123"
  };
}

function scopedRepositoryIdentity(): GitRepositoryIdentity {
  return {
    rootPath: "/work/monorepo/services/notification",
    gitRootPath: "/work/monorepo",
    projectRelativePath: "services/notification",
    remote: "https://example.com/acme/platform.git",
    remoteKind: "network",
    branch: "main",
    commit: "abc123"
  };
}

function createService(overrides: Partial<GitRepositoryIdentity>) {
  const identity = Object.assign(repositoryIdentity(), overrides);
  const registry = new FakeRepositoryCatalog();
  const indexService = new IndexService({
    resolveRepository: async () => ({ ...identity }),
    graph: new FakeGraphBackend(),
    assets: new FakeAssetWriter(),
    registry,
    clock: () => new Date("2026-07-16T12:00:00.000Z")
  });
  return { indexService, identity, registry };
}
