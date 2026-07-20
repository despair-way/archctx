import type {
  Capability,
  CapabilityEntrypoint,
  EvidenceRef,
  RepositoryRecord
} from "../assets/models.js";
import { ArchctxError } from "../errors.js";
import type {
  GraphNodeCandidate,
  GraphSnippetResult,
  GraphTraceDirection,
  GraphTraceOptions,
  GraphTraceResult
} from "../graph/graph-backend.js";
import type {
  CurrentRepositoryContext,
  RequirementCandidate,
  RequirementResolution,
  ResolveRequirementInput
} from "../resolve/requirement-resolver.js";
import { publicRepositoryId } from "../security/public-identifiers.js";

export interface ContextEntrypoint extends CapabilityEntrypoint {
  repositoryId: string;
  graphProjectName: string;
}

export interface ContextGraphArtifact extends GraphNodeCandidate {
  repositoryId: string;
  graphProjectName: string;
}

export interface ContextPack {
  query: string;
  currentRepository: CurrentRepositoryContext | null;
  candidateRepositories: RepositoryRecord[];
  capabilities: Capability[];
  entrypoints: ContextEntrypoint[];
  interfaces: ContextGraphArtifact[];
  models: ContextGraphArtifact[];
  callPaths: GraphTraceResult[];
  evidence: EvidenceRef[];
  uncertainties: string[];
  staleness: Array<{
    repositoryId: string;
    indexedCommit: string;
    currentCommit: string | null;
    stale: boolean;
  }>;
  truncated: boolean;
}

export interface BuildContextPackInput {
  requirement: string;
  candidateIds: string[];
  currentPath?: string;
  tokenBudget: number;
}

export interface TraceEvidenceInput {
  repositoryId: string;
  symbol: string;
  direction?: GraphTraceDirection;
  depth?: number;
}

export interface ContextResolver {
  resolve(input: ResolveRequirementInput): Promise<RequirementResolution>;
}

export interface ContextGraph {
  tracePath(
    projectName: string,
    functionName: string,
    options: GraphTraceOptions
  ): Promise<GraphTraceResult>;
  getCodeSnippet(
    projectName: string,
    qualifiedName: string,
    includeNeighbors: boolean
  ): Promise<GraphSnippetResult>;
}

export interface ContextRegistry {
  get(repositoryId: string): RepositoryRecord | null;
}

export interface ContextPackServiceDependencies {
  resolver: ContextResolver;
  graph: ContextGraph;
  registry: ContextRegistry;
  assertRepositoryAllowed?(rootPath: string): Promise<void>;
}

export class ContextPackService {
  constructor(private readonly dependencies: ContextPackServiceDependencies) {}

  async build(input: BuildContextPackInput): Promise<ContextPack> {
    const resolution = await this.dependencies.resolver.resolve({
      requirement: input.requirement,
      ...(input.currentPath === undefined ? {} : { currentPath: input.currentPath }),
      limit: 20
    });
    const selected = selectCandidates(resolution.candidates, input.candidateIds);
    const candidateRepositories = uniqueRepositories(selected);
    await Promise.all(
      candidateRepositories.map(repository =>
        this.dependencies.assertRepositoryAllowed?.(repository.rootPath)
      )
    );
    const capabilities = selected.flatMap(candidate =>
      candidate.capability === null ? [] : [candidate.capability]
    );
    const entrypoints = uniqueEntrypoints(selected).map(item => ({
      ...item.entrypoint,
      repositoryId: item.repository.repositoryId,
      graphProjectName: item.repository.graphProjectName
    }));
    const graphArtifacts = selected.flatMap(candidate =>
      candidate.graphCandidates.map(graphCandidate => ({
        ...graphCandidate,
        repositoryId: candidate.repository.repositoryId,
        graphProjectName: candidate.repository.graphProjectName
      }))
    );
    const uncertainties = [...resolution.uncertainties];
    const seenUncertainties = new Set(uncertainties);
    const addUncertainty = (uncertainty: string): void => {
      if (!seenUncertainties.has(uncertainty)) {
        seenUncertainties.add(uncertainty);
        uncertainties.push(uncertainty);
      }
    };
    const callPaths: GraphTraceResult[] = [];
    for (const item of uniqueEntrypoints(selected)) {
      try {
        callPaths.push(
          await this.dependencies.graph.tracePath(
            item.repository.graphProjectName,
            item.entrypoint.symbol,
            { direction: "both", depth: 4 }
          )
        );
      } catch {
        addUncertainty(
          `Repository ${publicRepositoryId(item.repository.repositoryId)}: graph path unavailable`
        );
      }
    }
    const evidence = await this.expandEvidence(
      selected,
      addUncertainty
    );
    const pack: ContextPack = {
      query: resolution.query,
      currentRepository: resolution.currentRepository,
      candidateRepositories,
      capabilities,
      entrypoints,
      interfaces: uniqueGraphArtifacts(
        graphArtifacts.filter(candidate => isInterface(candidate))
      ),
      models: uniqueGraphArtifacts(
        graphArtifacts.filter(candidate => isModel(candidate))
      ),
      callPaths,
      evidence,
      uncertainties,
      staleness: selected.map(candidate => ({
        repositoryId: candidate.repository.repositoryId,
        indexedCommit: candidate.repository.indexedCommit,
        currentCommit: candidate.currentCommit,
        stale: candidate.stale
      })),
      truncated: false
    };
    return truncateContextPack(pack, input.tokenBudget);
  }

  async traceEvidence(input: TraceEvidenceInput): Promise<GraphTraceResult> {
    const repository = this.dependencies.registry.get(input.repositoryId);
    if (repository === null) {
      throw new ArchctxError(
        "REPOSITORY_NOT_FOUND",
        `Repository ${input.repositoryId} is not registered`
      );
    }
    await this.dependencies.assertRepositoryAllowed?.(repository.rootPath);
    return this.dependencies.graph.tracePath(
      repository.graphProjectName,
      input.symbol,
      {
        direction: input.direction ?? "both",
        depth: Math.max(1, Math.min(input.depth ?? 4, 10))
      }
    );
  }

  private async expandEvidence(
    selected: readonly RequirementCandidate[],
    addUncertainty: (uncertainty: string) => void
  ): Promise<EvidenceRef[]> {
    const expanded: EvidenceRef[] = [];
    for (const candidate of selected) {
      for (const evidence of candidate.capability?.supportingEvidence ?? []) {
        try {
          const snippet = await this.dependencies.graph.getCodeSnippet(
            candidate.repository.graphProjectName,
            evidence.symbol,
            true
          );
          const text = extractSnippetText(snippet);
          expanded.push(
            text === null
              ? { ...evidence }
              : { ...evidence, snippet: text.slice(0, 1_200) }
          );
        } catch {
          const { snippet: _snippet, ...withoutSnippet } = evidence;
          expanded.push(withoutSnippet);
          addUncertainty(
            `Repository ${publicRepositoryId(candidate.repository.repositoryId)}: source snippet unavailable`
          );
        }
      }
    }
    return expanded;
  }
}

function selectCandidates(
  candidates: readonly RequirementCandidate[],
  candidateIds: readonly string[]
): RequirementCandidate[] {
  const byId = new Map(candidates.map(candidate => [candidate.candidateId, candidate]));
  return candidateIds.map(candidateId => {
    const candidate = byId.get(candidateId);
    if (candidate === undefined) {
      throw new ArchctxError(
        "CONTEXT_CANDIDATE_NOT_FOUND",
        `Requirement candidate ${candidateId} was not found`
      );
    }
    return candidate;
  });
}

function uniqueRepositories(
  selected: readonly RequirementCandidate[]
): RepositoryRecord[] {
  return uniqueBy(
    selected.map(candidate => candidate.repository),
    repository => repository.repositoryId
  );
}

function uniqueEntrypoints(selected: readonly RequirementCandidate[]): Array<{
  repository: RepositoryRecord;
  entrypoint: CapabilityEntrypoint;
}> {
  return uniqueBy(
    selected.flatMap(candidate =>
      (candidate.capability?.entrypoints ?? []).map(entrypoint => ({
        repository: candidate.repository,
        entrypoint
      }))
    ),
    item => `${item.repository.repositoryId}:${item.entrypoint.symbol}`
  );
}

function uniqueGraphArtifacts(
  candidates: readonly ContextGraphArtifact[]
): ContextGraphArtifact[] {
  return uniqueBy(
    candidates,
    candidate => `${candidate.repositoryId}\0${candidate.qualifiedName}`
  );
}

function uniqueBy<T>(values: readonly T[], key: (value: T) => string): T[] {
  const seen = new Set<string>();
  return values.filter(value => {
    const identity = key(value);
    if (seen.has(identity)) {
      return false;
    }
    seen.add(identity);
    return true;
  });
}

function isInterface(candidate: GraphNodeCandidate): boolean {
  return candidate.label.toLocaleLowerCase("en-US").includes("interface");
}

function isModel(candidate: GraphNodeCandidate): boolean {
  const label = candidate.label.toLocaleLowerCase("en-US");
  const name = candidate.name.toLocaleLowerCase("en-US");
  return (
    label.includes("record") ||
    (label.includes("class") &&
      /(request|response|dto|model|entity|command|query|vo)$/u.test(name))
  );
}

function extractSnippetText(result: GraphSnippetResult): string | null {
  if (typeof result.snippet === "string") {
    return result.snippet;
  }
  if (isRecord(result.snippet)) {
    for (const field of ["code", "snippet", "content"] as const) {
      const value = result.snippet[field];
      if (typeof value === "string") {
        return value;
      }
    }
  }
  return result.snippet === null || result.snippet === undefined
    ? null
    : JSON.stringify(result.snippet);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncateContextPack(pack: ContextPack, tokenBudget: number): ContextPack {
  // Context budgets use an approximate four characters per token policy.
  const budget = contextCharacterBudget(tokenBudget);
  const truncated = structuredClone(pack);
  if (serializedLength(truncated) <= budget) {
    return truncated;
  }
  truncated.truncated = true;
  truncated.evidence = truncated.evidence.map(withoutSnippet);
  truncated.capabilities = truncated.capabilities.map(capability => ({
    ...capability,
    supportingEvidence: capability.supportingEvidence.map(withoutSnippet)
  }));

  while (serializedLength(truncated) > budget && removeLastEvidence(truncated)) {
    // Remove lower-priority evidence in deterministic reverse order.
  }
  while (serializedLength(truncated) > budget && truncated.callPaths.length > 0) {
    truncated.callPaths.pop();
  }
  while (serializedLength(truncated) > budget && truncated.interfaces.length > 0) {
    truncated.interfaces.pop();
  }
  while (serializedLength(truncated) > budget && truncated.models.length > 0) {
    truncated.models.pop();
  }
  while (serializedLength(truncated) > budget && truncated.entrypoints.length > 0) {
    truncated.entrypoints.pop();
  }
  while (serializedLength(truncated) > budget && truncated.capabilities.length > 0) {
    truncated.capabilities.pop();
  }
  while (
    serializedLength(truncated) > budget &&
    truncated.candidateRepositories.length > 0
  ) {
    truncated.candidateRepositories.pop();
  }
  while (serializedLength(truncated) > budget && truncated.staleness.length > 0) {
    truncated.staleness.pop();
  }
  shortenOrRemoveUncertainties(truncated, budget);

  if (serializedLength(truncated) > budget) {
    throw new ArchctxError(
      "CONTEXT_BUDGET_TOO_SMALL",
      "Context budget is too small for the minimum response",
      { budget }
    );
  }
  return truncated;
}

function serializedLength(value: ContextPack): number {
  return JSON.stringify(value).length;
}

function contextCharacterBudget(tokenBudget: number): number {
  const normalizedTokenBudget = Number.isFinite(tokenBudget) ? tokenBudget : 128;
  return Math.max(128, normalizedTokenBudget) * 4;
}

function withoutSnippet(evidence: EvidenceRef): EvidenceRef {
  const { snippet: _snippet, ...withoutSnippet } = evidence;
  return withoutSnippet;
}

function removeLastEvidence(pack: ContextPack): boolean {
  if (pack.evidence.length > 0) {
    pack.evidence.pop();
    return true;
  }
  for (let index = pack.capabilities.length - 1; index >= 0; index -= 1) {
    const evidence = pack.capabilities[index]!.supportingEvidence;
    if (evidence.length > 0) {
      evidence.pop();
      return true;
    }
  }
  return false;
}

function shortenOrRemoveUncertainties(pack: ContextPack, budget: number): void {
  while (serializedLength(pack) > budget && pack.uncertainties.length > 0) {
    const index = pack.uncertainties.length - 1;
    const uncertainty = pack.uncertainties[index]!;
    const shortened = findLongestFittingCodePointPrefix(uncertainty, prefix => {
      pack.uncertainties[index] = prefix;
      return serializedLength(pack) <= budget;
    });
    if (shortened === null) {
      pack.uncertainties.pop();
    } else {
      pack.uncertainties[index] = shortened;
    }
  }
}

export function findLongestFittingCodePointPrefix(
  value: string,
  fits: (prefix: string) => boolean
): string | null {
  const codePoints = Array.from(value);
  if (!fits("")) {
    return null;
  }
  let low = 0;
  let high = codePoints.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(codePoints.slice(0, middle).join(""))) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return codePoints.slice(0, low).join("");
}
