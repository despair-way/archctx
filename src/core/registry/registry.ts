import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type {
  Capability,
  CapabilityEntrypoint,
  EvidenceRef,
  RepositoryRecord
} from "../assets/models.js";
import { ArchctxError } from "../errors.js";

interface RepositoryRow {
  repository_id: string;
  root_path: string;
  remote: string | null;
  branch: string;
  indexed_commit: string;
  graph_project_name: string;
  graph_asset_path: string;
  graph_backend: string;
  graph_backend_version: string;
  indexed_at: string;
  updated_at: string;
}

interface CapabilityRow {
  capability_id: string;
  repository_id: string;
  indexed_commit: string;
  name: string;
  description: string;
  confidence: number;
  entrypoints_json: string;
  evidence_json: string;
}

interface CapabilityCountRow {
  repository_id: string;
  capability_count: number;
}

export class RepositoryRegistry {
  private readonly database: DatabaseSync;
  private readonly upsertStatement: StatementSync;
  private readonly listStatement: StatementSync;
  private readonly getStatement: StatementSync;
  private readonly deleteCapabilitiesStatement: StatementSync;
  private readonly insertCapabilityStatement: StatementSync;
  private readonly listCapabilitiesStatement: StatementSync;
  private readonly listRepositoryCapabilitiesStatement: StatementSync;
  private readonly countCapabilitiesStatement: StatementSync;

  constructor(databasePath: string) {
    mkdirSync(dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS repositories (
        repository_id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL,
        remote TEXT,
        branch TEXT NOT NULL,
        indexed_commit TEXT NOT NULL,
        graph_project_name TEXT NOT NULL,
        graph_asset_path TEXT NOT NULL,
        graph_backend TEXT NOT NULL,
        graph_backend_version TEXT NOT NULL,
        indexed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT
    `);
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS capabilities (
        capability_id TEXT PRIMARY KEY,
        repository_id TEXT NOT NULL,
        indexed_commit TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        confidence REAL NOT NULL,
        entrypoints_json TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(repository_id) REFERENCES repositories(repository_id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX IF NOT EXISTS capabilities_repository_idx
        ON capabilities(repository_id)
    `);
    this.upsertStatement = this.database.prepare(`
      INSERT INTO repositories (
        repository_id,
        root_path,
        remote,
        branch,
        indexed_commit,
        graph_project_name,
        graph_asset_path,
        graph_backend,
        graph_backend_version,
        indexed_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(repository_id) DO UPDATE SET
        root_path = excluded.root_path,
        remote = excluded.remote,
        branch = excluded.branch,
        indexed_commit = excluded.indexed_commit,
        graph_project_name = excluded.graph_project_name,
        graph_asset_path = excluded.graph_asset_path,
        graph_backend = excluded.graph_backend,
        graph_backend_version = excluded.graph_backend_version,
        indexed_at = excluded.indexed_at,
        updated_at = excluded.updated_at
    `);
    this.listStatement = this.database.prepare(`
      SELECT * FROM repositories ORDER BY root_path ASC
    `);
    this.getStatement = this.database.prepare(`
      SELECT * FROM repositories WHERE repository_id = ?
    `);
    this.deleteCapabilitiesStatement = this.database.prepare(`
      DELETE FROM capabilities WHERE repository_id = ?
    `);
    this.insertCapabilityStatement = this.database.prepare(`
      INSERT INTO capabilities (
        capability_id,
        repository_id,
        indexed_commit,
        name,
        description,
        confidence,
        entrypoints_json,
        evidence_json,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.listCapabilitiesStatement = this.database.prepare(`
      SELECT * FROM capabilities ORDER BY repository_id ASC, capability_id ASC
    `);
    this.listRepositoryCapabilitiesStatement = this.database.prepare(`
      SELECT * FROM capabilities
      WHERE repository_id = ?
      ORDER BY capability_id ASC
    `);
    this.countCapabilitiesStatement = this.database.prepare(`
      SELECT repository_id, COUNT(*) AS capability_count
      FROM capabilities
      GROUP BY repository_id
      ORDER BY repository_id ASC
    `);
  }

  upsert(record: RepositoryRecord): void {
    this.upsertStatement.run(
      record.repositoryId,
      record.rootPath,
      record.remote,
      record.branch,
      record.indexedCommit,
      record.graphProjectName,
      record.graphAssetPath,
      record.graphBackend,
      record.graphBackendVersion,
      record.indexedAt,
      record.updatedAt
    );
  }

  list(): RepositoryRecord[] {
    return this.listStatement.all().map(row => mapRepositoryRow(row as unknown as RepositoryRow));
  }

  get(repositoryId: string): RepositoryRecord | null {
    const row = this.getStatement.get(repositoryId) as unknown as RepositoryRow | undefined;
    return row === undefined ? null : mapRepositoryRow(row);
  }

  replaceCapabilities(
    repositoryId: string,
    capabilities: readonly Capability[],
    updatedAt: string
  ): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.deleteCapabilitiesStatement.run(repositoryId);
      for (const capability of capabilities) {
        this.insertCapabilityStatement.run(
          capability.id,
          repositoryId,
          capability.commit,
          capability.name,
          capability.description,
          capability.confidence,
          JSON.stringify(capability.entrypoints),
          JSON.stringify(capability.supportingEvidence),
          updatedAt
        );
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  listCapabilities(): Capability[] {
    return this.listCapabilitiesStatement
      .all()
      .map(row => mapCapabilityRow(row as unknown as CapabilityRow));
  }

  listCapabilitiesByRepository(repositoryId: string): Capability[] {
    return this.listRepositoryCapabilitiesStatement
      .all(repositoryId)
      .map(row => mapCapabilityRow(row as unknown as CapabilityRow));
  }

  countCapabilitiesByRepository(): Map<string, number> {
    const rows = this.countCapabilitiesStatement.all() as unknown as CapabilityCountRow[];
    return new Map(rows.map(row => [row.repository_id, row.capability_count]));
  }

  close(): void {
    this.database.close();
  }
}

function mapRepositoryRow(row: RepositoryRow): RepositoryRecord {
  return {
    repositoryId: row.repository_id,
    rootPath: row.root_path,
    remote: row.remote,
    branch: row.branch,
    indexedCommit: row.indexed_commit,
    graphProjectName: row.graph_project_name,
    graphAssetPath: row.graph_asset_path,
    graphBackend: row.graph_backend,
    graphBackendVersion: row.graph_backend_version,
    indexedAt: row.indexed_at,
    updatedAt: row.updated_at
  };
}

function mapCapabilityRow(row: CapabilityRow): Capability {
  const entrypoints = parseJsonArray<CapabilityEntrypoint>(
    row.entrypoints_json,
    row.capability_id,
    "entrypoints"
  );
  const supportingEvidence = parseJsonArray<EvidenceRef>(
    row.evidence_json,
    row.capability_id,
    "evidence"
  );
  return {
    id: row.capability_id,
    repositoryId: row.repository_id,
    commit: row.indexed_commit,
    name: row.name,
    description: row.description,
    confidence: row.confidence,
    entrypoints,
    supportingEvidence,
    provenance: "agent-derived"
  };
}

function parseJsonArray<T>(text: string, capabilityId: string, field: string): T[] {
  try {
    const value = JSON.parse(text) as unknown;
    if (Array.isArray(value)) {
      return value as T[];
    }
  } catch {
    // Return the same stable domain error for invalid JSON and invalid shapes.
  }
  throw new ArchctxError(
    "CAPABILITY_PROFILE_INVALID",
    `Capability ${capabilityId} has invalid ${field} data`
  );
}
