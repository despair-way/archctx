import type {
  ArchctxManifest,
  ProjectSnapshot,
  RepositoryRecord
} from "../assets/models.js";
import { computeRepositoryId } from "../assets/models.js";
import type { GraphBackend } from "../graph/graph-backend.js";
import type { GitRepositoryIdentity } from "../repository/git-repository.js";
import { sanitizeGitRemote } from "../repository/git-repository.js";

export interface AssetWriter {
  writeManifest(rootPath: string, manifest: ArchctxManifest): Promise<void>;
  writeSnapshot(rootPath: string, snapshot: ProjectSnapshot): Promise<void>;
}

export interface RepositoryCatalog {
  upsert(record: RepositoryRecord): void;
  list(): RepositoryRecord[];
  get(repositoryId: string): RepositoryRecord | null;
}

export interface IndexServiceDependencies {
  resolveRepository(path: string): Promise<GitRepositoryIdentity>;
  assertPathAllowed?(path: string): Promise<string | void>;
  assertRepositoryAllowed?(rootPath: string): Promise<void>;
  graph: GraphBackend;
  assets: AssetWriter;
  registry: RepositoryCatalog;
  clock?: () => Date;
}

export interface IndexOutcome extends RepositoryRecord {
  stale: false;
  snapshot: ProjectSnapshot;
}

export interface RepositoryStatus {
  repositoryId: string;
  rootPath: string;
  currentCommit: string;
  indexedCommit: string | null;
  graphProjectName: string | null;
  indexed: boolean;
  stale: boolean;
}

export class IndexService {
  private readonly clock: () => Date;

  constructor(private readonly dependencies: IndexServiceDependencies) {
    this.clock = dependencies.clock ?? (() => new Date());
  }

  async index(path: string): Promise<IndexOutcome> {
    const authorizedPath =
      (await this.dependencies.assertPathAllowed?.(path)) ?? path;
    const resolved = await this.dependencies.resolveRepository(authorizedPath);
    await this.dependencies.assertRepositoryAllowed?.(resolved.rootPath);
    const remote = resolved.remote === null ? null : sanitizeGitRemote(resolved.remote);
    const repositoryId = computeRepositoryId(
      remote,
      resolved.rootPath,
      resolved.projectRelativePath,
      resolved.remoteKind ?? undefined
    );
    const graphIndex = await this.dependencies.graph.indexRepository(resolved.rootPath);
    const [graphSnapshot, backendVersion] = await Promise.all([
      this.dependencies.graph.getProjectSnapshot(graphIndex.projectName),
      this.dependencies.graph.getVersion()
    ]);
    const indexedAt = this.clock().toISOString();
    const manifest: ArchctxManifest = {
      schemaVersion: 1,
      repository: {
        repositoryId,
        rootPath: resolved.rootPath,
        remote,
        branch: resolved.branch,
        commit: resolved.commit
      },
      graph: {
        backend: this.dependencies.graph.name,
        backendVersion,
        projectName: graphIndex.projectName,
        assetPath: graphIndex.graphAssetPath
      },
      indexedAt
    };
    const snapshot: ProjectSnapshot = {
      schemaVersion: 1,
      repositoryId,
      commit: resolved.commit,
      graphProjectName: graphIndex.projectName,
      generatedAt: indexedAt,
      architecture: graphSnapshot.architecture
    };

    await this.dependencies.assets.writeManifest(resolved.rootPath, manifest);
    await this.dependencies.assets.writeSnapshot(resolved.rootPath, snapshot);

    const record: RepositoryRecord = {
      repositoryId,
      rootPath: resolved.rootPath,
      remote,
      branch: resolved.branch,
      indexedCommit: resolved.commit,
      graphProjectName: graphIndex.projectName,
      graphAssetPath: graphIndex.graphAssetPath,
      graphBackend: this.dependencies.graph.name,
      graphBackendVersion: backendVersion,
      indexedAt,
      updatedAt: indexedAt
    };
    this.dependencies.registry.upsert(record);

    return { ...record, stale: false, snapshot };
  }

  async status(path: string): Promise<RepositoryStatus> {
    const authorizedPath =
      (await this.dependencies.assertPathAllowed?.(path)) ?? path;
    const resolved = await this.dependencies.resolveRepository(authorizedPath);
    await this.dependencies.assertRepositoryAllowed?.(resolved.rootPath);
    const remote = resolved.remote === null ? null : sanitizeGitRemote(resolved.remote);
    const repositoryId = computeRepositoryId(
      remote,
      resolved.rootPath,
      resolved.projectRelativePath,
      resolved.remoteKind ?? undefined
    );
    const record = this.dependencies.registry.get(repositoryId);

    return {
      repositoryId,
      rootPath: resolved.rootPath,
      currentCommit: resolved.commit,
      indexedCommit: record?.indexedCommit ?? null,
      graphProjectName: record?.graphProjectName ?? null,
      indexed: record !== null,
      stale: record === null ? false : record.indexedCommit !== resolved.commit
    };
  }
}
