import type {
  Capability,
  CapabilityDraft,
  CapabilityProfile,
  RepositoryRecord
} from "../assets/models.js";
import { computeCapabilityId } from "../assets/models.js";
import { ArchctxError } from "../errors.js";

export interface SaveCapabilityProfileInput {
  repositoryId: string;
  capabilities: CapabilityDraft[];
}

export interface CapabilityAssetStore {
  writeCapabilityProfile(
    rootPath: string,
    profile: CapabilityProfile
  ): Promise<void>;
  readCapabilityProfileOrNull(rootPath: string): Promise<CapabilityProfile | null>;
}

export interface CapabilityRegistry {
  get(repositoryId: string): RepositoryRecord | null;
  replaceCapabilities(
    repositoryId: string,
    capabilities: readonly Capability[],
    updatedAt: string
  ): void;
}

export interface CapabilityServiceDependencies {
  registry: CapabilityRegistry;
  assets: CapabilityAssetStore;
  assertRepositoryAllowed?(rootPath: string): Promise<void>;
  clock?: () => Date;
}

const MAX_SNIPPET_CHARACTERS = 1_200;

export class CapabilityService {
  private readonly clock: () => Date;

  constructor(private readonly dependencies: CapabilityServiceDependencies) {
    this.clock = dependencies.clock ?? (() => new Date());
  }

  async save(input: SaveCapabilityProfileInput): Promise<CapabilityProfile> {
    const repository = this.requireRepository(input.repositoryId);
    await this.dependencies.assertRepositoryAllowed?.(repository.rootPath);
    const capabilities = validateAndEnrichCapabilities(
      repository,
      input.capabilities
    );
    const generatedAt = this.clock().toISOString();
    const profile: CapabilityProfile = {
      schemaVersion: 1,
      repositoryId: repository.repositoryId,
      commit: repository.indexedCommit,
      generatedAt,
      capabilities
    };

    await this.dependencies.assets.writeCapabilityProfile(
      repository.rootPath,
      profile
    );
    this.dependencies.registry.replaceCapabilities(
      repository.repositoryId,
      capabilities,
      generatedAt
    );
    return profile;
  }

  async get(repositoryId: string): Promise<CapabilityProfile | null> {
    const repository = this.requireRepository(repositoryId);
    await this.dependencies.assertRepositoryAllowed?.(repository.rootPath);
    return this.dependencies.assets.readCapabilityProfileOrNull(repository.rootPath);
  }

  private requireRepository(repositoryId: string): RepositoryRecord {
    const repository = this.dependencies.registry.get(repositoryId);
    if (repository === null) {
      throw new ArchctxError(
        "REPOSITORY_NOT_FOUND",
        `Repository ${repositoryId} is not registered`
      );
    }
    return repository;
  }
}

function validateAndEnrichCapabilities(
  repository: RepositoryRecord,
  drafts: readonly CapabilityDraft[]
): Capability[] {
  const normalizedNames = new Set<string>();
  return drafts.map((draft, index) => {
    const name = requireText(draft.name, `capabilities[${index}].name`);
    const normalizedName = normalizeName(name);
    if (normalizedNames.has(normalizedName)) {
      invalid(`Duplicate capability name: ${name}`);
    }
    normalizedNames.add(normalizedName);
    const description = requireText(
      draft.description,
      `capabilities[${index}].description`
    );
    requireConfidence(draft.confidence, `capabilities[${index}].confidence`);
    if (draft.entrypoints.length === 0) {
      invalid(`Capability ${name} must include at least one entry point`);
    }
    if (draft.supportingEvidence.length === 0) {
      invalid(`Capability ${name} must include supporting evidence`);
    }

    const entrypoints = draft.entrypoints.map((entrypoint, entrypointIndex) => ({
      ...entrypoint,
      name: requireText(
        entrypoint.name,
        `capabilities[${index}].entrypoints[${entrypointIndex}].name`
      ),
      file: requireText(
        entrypoint.file,
        `capabilities[${index}].entrypoints[${entrypointIndex}].file`
      ),
      symbol: requireText(
        entrypoint.symbol,
        `capabilities[${index}].entrypoints[${entrypointIndex}].symbol`
      )
    }));
    const supportingEvidence = draft.supportingEvidence.map(
      (evidence, evidenceIndex) => {
        if (evidence.repositoryId !== repository.repositoryId) {
          invalid(
            `Capability ${name} evidence must reference repository ${repository.repositoryId}`
          );
        }
        if (evidence.commit !== repository.indexedCommit) {
          invalid(
            `Capability ${name} evidence must reference indexed commit ${repository.indexedCommit}`
          );
        }
        requireConfidence(
          evidence.confidence,
          `capabilities[${index}].supportingEvidence[${evidenceIndex}].confidence`
        );
        const normalized = {
          repositoryId: repository.repositoryId,
          commit: repository.indexedCommit,
          file: requireText(
            evidence.file,
            `capabilities[${index}].supportingEvidence[${evidenceIndex}].file`
          ),
          symbol: requireText(
            evidence.symbol,
            `capabilities[${index}].supportingEvidence[${evidenceIndex}].symbol`
          ),
          relation: requireText(
            evidence.relation,
            `capabilities[${index}].supportingEvidence[${evidenceIndex}].relation`
          ),
          confidence: evidence.confidence
        };
        return evidence.snippet === undefined
          ? normalized
          : {
              ...normalized,
              snippet: evidence.snippet.slice(0, MAX_SNIPPET_CHARACTERS)
            };
      }
    );

    return {
      id: computeCapabilityId(repository.repositoryId, name),
      name,
      description,
      repositoryId: repository.repositoryId,
      commit: repository.indexedCommit,
      provenance: "agent-derived",
      entrypoints,
      supportingEvidence,
      confidence: draft.confidence
    };
  });
}

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

function requireText(value: string, field: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    invalid(`${field} must be a non-empty string`);
  }
  return trimmed;
}

function requireConfidence(value: number, field: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    invalid(`${field} must be between 0 and 1`);
  }
}

function invalid(message: string): never {
  throw new ArchctxError("CAPABILITY_PROFILE_INVALID", message);
}
