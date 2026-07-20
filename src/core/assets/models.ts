import { createHash } from "node:crypto";
import {
  classifyGitRemote,
  sanitizeGitRemote
} from "../repository/git-repository.js";
import type { GitRemoteKind } from "../repository/git-repository.js";

export interface RepositoryAssetIdentity {
  repositoryId: string;
  rootPath: string;
  remote: string | null;
  branch: string;
  commit: string;
}

export interface GraphAssetIdentity {
  backend: string;
  backendVersion: string;
  projectName: string;
  assetPath: string;
}

export interface ArchctxManifest {
  schemaVersion: 1;
  repository: RepositoryAssetIdentity;
  graph: GraphAssetIdentity;
  indexedAt: string;
}

export interface ProjectSnapshot {
  schemaVersion: 1;
  repositoryId: string;
  commit: string;
  graphProjectName: string;
  generatedAt: string;
  architecture: unknown;
}

export interface EvidenceRef {
  repositoryId: string;
  commit: string;
  file: string;
  symbol: string;
  relation: string;
  confidence: number;
  snippet?: string;
}

export type CapabilityEntrypointKind =
  | "route"
  | "method"
  | "function"
  | "class"
  | "interface"
  | "channel";

export interface CapabilityEntrypoint {
  kind: CapabilityEntrypointKind;
  name: string;
  file: string;
  symbol: string;
  httpMethod?: string;
  path?: string;
}

export interface CapabilityDraft {
  name: string;
  description: string;
  entrypoints: CapabilityEntrypoint[];
  supportingEvidence: EvidenceRef[];
  confidence: number;
}

export interface Capability extends CapabilityDraft {
  id: string;
  repositoryId: string;
  commit: string;
  provenance: "agent-derived";
}

export interface CapabilityProfile {
  schemaVersion: 1;
  repositoryId: string;
  commit: string;
  generatedAt: string;
  capabilities: Capability[];
}

export interface RepositoryRecord {
  repositoryId: string;
  rootPath: string;
  remote: string | null;
  branch: string;
  indexedCommit: string;
  graphProjectName: string;
  graphAssetPath: string;
  graphBackend: string;
  graphBackendVersion: string;
  indexedAt: string;
  updatedAt: string;
}

export function computeRepositoryId(
  remote: string | null,
  rootPath: string,
  projectRelativePath = ".",
  remoteKind?: GitRemoteKind
): string {
  const sanitizedRemote = remote === null ? null : sanitizeGitRemote(remote);
  const classifiedRemote =
    remote === null || sanitizedRemote === null
      ? null
      : (remoteKind ?? classifyGitRemote(remote));
  const identity = JSON.stringify(
    sanitizedRemote === null
      ? ["none", rootPath, projectRelativePath]
      : classifiedRemote === "local"
        ? ["local", [rootPath, sanitizedRemote], projectRelativePath]
        : ["network", sanitizedRemote, projectRelativePath]
  );
  return createHash("sha256").update(identity).digest("hex").slice(0, 24);
}

export function computeCapabilityId(repositoryId: string, name: string): string {
  const normalizedName = name.trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
  return createHash("sha256")
    .update(`${repositoryId}:${normalizedName}`)
    .digest("hex")
    .slice(0, 24);
}
