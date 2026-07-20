import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Capability, RepositoryRecord } from "../assets/models.js";
import { mapConcurrent } from "../async/map-concurrent.js";
import type {
  GraphNodeCandidate,
  GraphSearchResult
} from "../graph/graph-backend.js";
import { publicRepositoryId } from "../security/public-identifiers.js";

export type MatchStatus = "confirmed" | "inferred" | "uncertain";

export interface RequirementCandidate {
  candidateId: string;
  repository: RepositoryRecord;
  capability: Capability | null;
  graphCandidates: GraphNodeCandidate[];
  score: number;
  status: MatchStatus;
  reasons: string[];
  stale: boolean;
  currentCommit: string | null;
}

export interface CurrentRepositoryContext {
  rootPath: string;
  registered: boolean;
  repositoryId?: string;
}

export interface RequirementResolution {
  query: string;
  currentRepository: CurrentRepositoryContext | null;
  candidates: RequirementCandidate[];
  uncertainties: string[];
}

export interface ResolveRequirementInput {
  requirement: string;
  currentPath?: string;
  limit?: number;
}

export interface RequirementRegistry {
  list(): RepositoryRecord[];
  listCapabilities(): Capability[];
}

export interface RequirementGraph {
  searchGraph(
    projectName: string,
    query: string,
    semanticQueries: readonly string[],
    limit: number
  ): Promise<GraphSearchResult>;
}

export interface WorkingTreeIdentity {
  rootPath: string;
  commit: string;
}

export interface RequirementResolverDependencies {
  registry: RequirementRegistry;
  graph: RequirementGraph;
  resolveWorkingTree(path: string): Promise<WorkingTreeIdentity>;
  assertPathAllowed?(path: string): Promise<string | void>;
  assertRepositoryAllowed?(rootPath: string): Promise<void>;
}

interface RepositorySearch {
  repository: RepositoryRecord;
  graph: GraphSearchResult;
  currentCommit: string | null;
}

type RepositorySearchOutcome =
  | { ok: true; search: RepositorySearch }
  | { ok: false; uncertainty: string };

export class RequirementResolver {
  constructor(private readonly dependencies: RequirementResolverDependencies) {}

  async resolve(input: ResolveRequirementInput): Promise<RequirementResolution> {
    const requirement = input.requirement.trim();
    const registeredRepositories = this.dependencies.registry.list();
    const capabilities = this.dependencies.registry.listCapabilities();
    const terms = tokenizeRequirement(requirement);
    const semanticQueries = terms.slice(0, 24);
    const limit = Math.max(1, Math.min(input.limit ?? 5, 20));
    const currentPath = await this.authorizeCurrentPath(input.currentPath);
    const currentRepository = await this.resolveCurrentRepository(
      currentPath,
      registeredRepositories
    );
    const repositories = await this.filterBlockedContainingRepositories(
      registeredRepositories,
      currentPath
    );
    const outcomes = await mapConcurrent<RepositoryRecord, RepositorySearchOutcome>(
      repositories,
      4,
      async repository => {
        try {
          await this.dependencies.assertRepositoryAllowed?.(repository.rootPath);
          const [graph, currentCommit] = await Promise.all([
            this.dependencies.graph.searchGraph(
              repository.graphProjectName,
              requirement,
              semanticQueries,
              12
            ),
            this.readCurrentCommit(repository.rootPath)
          ]);
          return { ok: true, search: { repository, graph, currentCommit } };
        } catch {
          return {
            ok: false,
            uncertainty: `Repository ${publicRepositoryId(repository.repositoryId)}: search failed`
          };
        }
      }
    );
    const searches = outcomes.flatMap(outcome =>
      outcome.ok ? [outcome.search] : []
    );

    const candidates = searches.flatMap(search => {
      const repositoryCapabilities = capabilities.filter(
        capability => capability.repositoryId === search.repository.repositoryId
      );
      if (repositoryCapabilities.length === 0) {
        return [this.graphOnlyCandidate(search, terms)];
      }
      return repositoryCapabilities.map(capability =>
        this.capabilityCandidate(search, capability, terms)
      );
    });
    candidates.sort(compareCandidates);
    const selected = candidates.slice(0, limit);
    const uncertainties = outcomes.flatMap(outcome =>
      outcome.ok ? [] : [outcome.uncertainty]
    );
    if (selected.every(candidate => candidate.status === "uncertain")) {
      uncertainties.push(
        "No confirmed or inferred cross-repository capability match was found"
      );
    }
    const staleWarnings = new Set<string>();
    for (const candidate of selected) {
      if (candidate.currentCommit !== candidate.repository.indexedCommit) {
        staleWarnings.add(
          `Repository ${publicRepositoryId(candidate.repository.repositoryId)}: indexed state is stale`
        );
      }
      if (
        candidate.capability !== null &&
        candidate.capability.commit !== candidate.repository.indexedCommit
      ) {
        staleWarnings.add(
          `Saved capability evidence references are stale for repository ${publicRepositoryId(candidate.repository.repositoryId)}`
        );
      }
    }
    uncertainties.push(...staleWarnings);

    return {
      query: requirement,
      currentRepository,
      candidates: selected,
      uncertainties
    };
  }

  private capabilityCandidate(
    search: RepositorySearch,
    capability: Capability,
    terms: readonly string[]
  ): RequirementCandidate {
    const lexical = capabilityScore(capability, terms);
    const rankedGraph = rankGraphCandidates(search.graph.candidates, terms);
    const graphScore = rankedGraph[0]?.score ?? 0;
    const repositoryStale =
      search.currentCommit !== search.repository.indexedCommit;
    const capabilityStale =
      capability.commit !== search.repository.indexedCommit;
    const stale = repositoryStale || capabilityStale;
    const score = roundScore(lexical + graphScore + capability.confidence);
    let status: MatchStatus =
      lexical >= 4 && score >= 6 && capability.supportingEvidence.length > 0
        ? "confirmed"
        : score >= 2
          ? "inferred"
          : "uncertain";
    const reasons = [
      `capability lexical score ${roundScore(lexical)}`,
      `graph score ${roundScore(graphScore)}`,
      `agent confidence ${capability.confidence}`
    ];
    if (repositoryStale && status === "confirmed") {
      status = "inferred";
      reasons.push("downgraded because the indexed commit is stale");
    }
    if (capabilityStale) {
      if (status === "confirmed") {
        status = "inferred";
      }
      reasons.push(
        "downgraded because the capability commit does not match the indexed commit"
      );
    }
    return {
      candidateId: capability.id,
      repository: search.repository,
      capability,
      graphCandidates: rankedGraph.slice(0, 5).map(item => item.node),
      score,
      status,
      reasons,
      stale,
      currentCommit: search.currentCommit
    };
  }

  private graphOnlyCandidate(
    search: RepositorySearch,
    terms: readonly string[]
  ): RequirementCandidate {
    const rankedGraph = rankGraphCandidates(search.graph.candidates, terms);
    const score = roundScore(rankedGraph[0]?.score ?? 0);
    const stale = search.currentCommit !== search.repository.indexedCommit;
    return {
      candidateId: graphCandidateId(
        search.repository.repositoryId,
        rankedGraph[0]?.node.qualifiedName ?? search.repository.graphProjectName
      ),
      repository: search.repository,
      capability: null,
      graphCandidates: rankedGraph.slice(0, 5).map(item => item.node),
      score,
      status: score >= 2 ? "inferred" : "uncertain",
      reasons: [
        `graph-only score ${score}`,
        "no saved agent-derived capability matched this repository"
      ],
      stale,
      currentCommit: search.currentCommit
    };
  }

  private async readCurrentCommit(rootPath: string): Promise<string> {
    return (await this.dependencies.resolveWorkingTree(rootPath)).commit;
  }

  private async authorizeCurrentPath(
    currentPath: string | undefined
  ): Promise<string | undefined> {
    if (currentPath === undefined) {
      return undefined;
    }
    return (await this.dependencies.assertPathAllowed?.(currentPath)) ?? currentPath;
  }

  private async resolveCurrentRepository(
    currentPath: string | undefined,
    repositories: readonly RepositoryRecord[]
  ): Promise<CurrentRepositoryContext | null> {
    if (currentPath === undefined) {
      return null;
    }
    await this.dependencies.assertRepositoryAllowed?.(currentPath);
    const containingRepositories = repositories
      .filter(repository => containsPath(repository.rootPath, currentPath))
      .sort((left, right) => right.rootPath.length - left.rootPath.length);
    for (const repository of containingRepositories) {
      try {
        await this.dependencies.assertRepositoryAllowed?.(repository.rootPath);
        return {
          rootPath: repository.rootPath,
          registered: true,
          repositoryId: repository.repositoryId
        };
      } catch (error) {
        if (!isPathNotAllowed(error)) {
          throw error;
        }
      }
    }
    let rootPath = currentPath;
    try {
      rootPath = (await this.dependencies.resolveWorkingTree(currentPath)).rootPath;
      await this.dependencies.assertRepositoryAllowed?.(rootPath);
    } catch (error) {
      if (isPathNotAllowed(error)) {
        throw error;
      }
      // Preserve the caller path so an unregistered consumer can still be represented.
    }
    const registered = repositories.find(repository => repository.rootPath === rootPath);
    if (registered === undefined) {
      return { rootPath, registered: false };
    }
    try {
      await this.dependencies.assertRepositoryAllowed?.(registered.rootPath);
      return {
        rootPath,
        registered: true,
        repositoryId: registered.repositoryId
      };
    } catch (error) {
      if (isPathNotAllowed(error)) {
        return { rootPath, registered: false };
      }
      throw error;
    }
  }

  private async filterBlockedContainingRepositories(
    repositories: readonly RepositoryRecord[],
    currentPath: string | undefined
  ): Promise<RepositoryRecord[]> {
    if (currentPath === undefined) {
      return [...repositories];
    }
    const filtered = await Promise.all(
      repositories.map(async repository => {
        if (!containsPath(repository.rootPath, currentPath)) {
          return repository;
        }
        try {
          await this.dependencies.assertRepositoryAllowed?.(repository.rootPath);
          return repository;
        } catch (error) {
          if (isPathNotAllowed(error)) {
            return null;
          }
          throw error;
        }
      })
    );
    return filtered.flatMap(repository => repository === null ? [] : [repository]);
  }
}

function isPathNotAllowed(error: unknown): error is { code: string } {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code: unknown }).code === "PATH_NOT_ALLOWED";
}

function containsPath(rootPath: string, candidatePath: string): boolean {
  const scoped = relative(resolve(rootPath), resolve(candidatePath));
  return (
    scoped === "" ||
    (scoped !== ".." && !scoped.startsWith(`..${sep}`) && !isAbsolute(scoped))
  );
}

interface RankedGraphCandidate {
  node: GraphNodeCandidate;
  score: number;
}

function rankGraphCandidates(
  candidates: readonly GraphNodeCandidate[],
  terms: readonly string[]
): RankedGraphCandidate[] {
  return candidates
    .map(node => ({ node, score: graphNodeScore(node, terms) }))
    .sort((left, right) =>
      right.score - left.score ||
      left.node.qualifiedName.localeCompare(right.node.qualifiedName)
    );
}

function capabilityScore(capability: Capability, terms: readonly string[]): number {
  const name = normalizeSearchText(capability.name);
  const description = normalizeSearchText(capability.description);
  const entrypoints = normalizeSearchText(
    capability.entrypoints
      .flatMap(entrypoint => [entrypoint.name, entrypoint.symbol, entrypoint.path ?? ""])
      .join(" ")
  );
  const evidence = normalizeSearchText(
    capability.supportingEvidence
      .flatMap(item => [item.file, item.symbol, item.relation])
      .join(" ")
  );
  return terms.reduce(
    (score, term) =>
      score +
      (name.includes(term) ? 4 : 0) +
      (description.includes(term) ? 2 : 0) +
      (entrypoints.includes(term) ? 2.5 : 0) +
      (evidence.includes(term) ? 1.5 : 0),
    0
  );
}

function graphNodeScore(node: GraphNodeCandidate, terms: readonly string[]): number {
  const searchable = normalizeSearchText(
    `${node.name} ${node.qualifiedName} ${node.filePath} ${node.label}`
  );
  const lexical = terms.reduce(
    (score, term) => score + (searchable.includes(term) ? 1.5 : 0),
    0
  );
  const semantic = node.score === null ? 0 : Math.max(0, node.score) * 2;
  return lexical + semantic + (node.entryPoint ? 0.5 : 0);
}

export function tokenizeRequirement(value: string): string[] {
  const terms = new Set<string>();
  for (const match of value.matchAll(/[\p{Script=Latin}\p{N}_-]+/gu)) {
    const term = match[0].toLocaleLowerCase("en-US");
    if (term.length > 1) {
      terms.add(term);
    }
  }
  for (const match of value.matchAll(/[\p{Script=Han}]+/gu)) {
    const run = match[0];
    terms.add(run);
    for (let index = 0; index < run.length - 1; index += 1) {
      terms.add(run.slice(index, index + 2));
    }
  }
  return [...terms];
}

function normalizeSearchText(value: string): string {
  return value.toLocaleLowerCase("en-US").replace(/\s+/gu, " ");
}

function graphCandidateId(repositoryId: string, qualifiedName: string): string {
  return `graph-${createHash("sha256")
    .update(`${repositoryId}:${qualifiedName}`)
    .digest("hex")
    .slice(0, 24)}`;
}

function compareCandidates(
  left: RequirementCandidate,
  right: RequirementCandidate
): number {
  return (
    right.score - left.score ||
    left.repository.rootPath.localeCompare(right.repository.rootPath) ||
    left.candidateId.localeCompare(right.candidateId)
  );
}

function roundScore(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}
