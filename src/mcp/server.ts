import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";
import type {
  CapabilityDraft,
  CapabilityProfile,
  ProjectSnapshot,
  RepositoryRecord
} from "../core/assets/models.js";
import type {
  BuildContextPackInput,
  ContextPack,
  TraceEvidenceInput
} from "../core/context/context-pack-service.js";
import { ArchctxError } from "../core/errors.js";
import type { GraphTraceResult } from "../core/graph/graph-backend.js";
import type { IndexOutcome } from "../core/index/index-service.js";
import type {
  RequirementResolution,
  ResolveRequirementInput
} from "../core/resolve/requirement-resolver.js";
import { ARCHCTX_VERSION } from "../version.js";

export interface McpServerDependencies {
  indexService: { index(path: string): Promise<IndexOutcome> };
  registry: {
    list(): RepositoryRecord[];
    get(repositoryId: string): RepositoryRecord | null;
    countCapabilitiesByRepository(): Map<string, number>;
  };
  assets: { readSnapshot(rootPath: string): Promise<ProjectSnapshot> };
  capabilityService: {
    save(input: {
      repositoryId: string;
      capabilities: CapabilityDraft[];
    }): Promise<CapabilityProfile>;
  };
  requirementResolver: {
    resolve(input: ResolveRequirementInput): Promise<RequirementResolution>;
  };
  contextPackService: {
    build(input: BuildContextPackInput): Promise<ContextPack>;
    traceEvidence(input: TraceEvidenceInput): Promise<GraphTraceResult>;
  };
  assertRepositoryAllowed?(rootPath: string): Promise<void>;
}

const entrypointSchema = z.object({
  kind: z.enum(["route", "method", "function", "class", "interface", "channel"]),
  name: z.string(),
  file: z.string(),
  symbol: z.string(),
  httpMethod: z.string().optional(),
  path: z.string().optional()
});

const evidenceSchema = z.object({
  repositoryId: z.string(),
  commit: z.string(),
  file: z.string(),
  symbol: z.string(),
  relation: z.string(),
  confidence: z.number().min(0).max(1),
  snippet: z.string().optional()
});

const capabilityDraftSchema = z.object({
  name: z.string(),
  description: z.string(),
  entrypoints: z.array(entrypointSchema),
  supportingEvidence: z.array(evidenceSchema),
  confidence: z.number().min(0).max(1)
});

export function createArchctxMcpServer(dependencies: McpServerDependencies): McpServer {
  const server = new McpServer({ name: "archctx", version: ARCHCTX_VERSION });

  server.registerTool(
    "index_repository",
    {
      description:
        "Index an exact local project directory and persist graph-backed Archctx assets without widening to its Git root",
      inputSchema: { path: z.string() },
      annotations: { destructiveHint: false, idempotentHint: true, readOnlyHint: false }
    },
    async ({ path }) =>
      runTool(async () => {
        const outcome = await dependencies.indexService.index(path);
        return toolResult(
          `Indexed ${outcome.rootPath} at ${outcome.indexedCommit} as ${outcome.graphProjectName}`,
          { repository: outcome }
        );
      })
  );

  server.registerTool(
    "get_project_snapshot",
    {
      description: "Read the deterministic graph-derived snapshot for a registered repository",
      inputSchema: { repositoryId: z.string() },
      annotations: { destructiveHint: false, idempotentHint: true, readOnlyHint: true }
    },
    async ({ repositoryId }) =>
      runTool(async () => {
        const record = requireRepository(dependencies, repositoryId);
        await dependencies.assertRepositoryAllowed?.(record.rootPath);
        const snapshot = await dependencies.assets.readSnapshot(record.rootPath);
        return toolResult(
          `Snapshot for ${record.graphProjectName} at ${snapshot.commit}`,
          { snapshot }
        );
      })
  );

  server.registerTool(
    "save_capability_profile",
    {
      description:
        "Validate and persist agent-derived capabilities with required indexed-commit evidence references; referenced files, symbols, and relations are not dereferenced",
      inputSchema: {
        repositoryId: z.string(),
        capabilities: z.array(capabilityDraftSchema)
      },
      annotations: { destructiveHint: false, idempotentHint: true, readOnlyHint: false }
    },
    async ({ repositoryId, capabilities }) =>
      runTool(async () => {
        const profile = await dependencies.capabilityService.save({
          repositoryId,
          capabilities: normalizeCapabilityDrafts(capabilities)
        });
        return toolResult(
          `Saved ${profile.capabilities.length} capabilities with required indexed-commit evidence references for ${repositoryId}`,
          { profile }
        );
      })
  );

  server.registerTool(
    "resolve_requirement",
    {
      description: "Rank registered repositories and capabilities for a product requirement using Graph",
      inputSchema: {
        requirement: z.string().min(1),
        currentPath: z.string().optional(),
        limit: z.number().int().min(1).max(20).optional()
      },
      annotations: { destructiveHint: false, idempotentHint: true, readOnlyHint: true }
    },
    async ({ requirement, currentPath, limit }) =>
      runTool(async () => {
        const resolution = await dependencies.requirementResolver.resolve({
          requirement,
          ...(currentPath === undefined ? {} : { currentPath }),
          ...(limit === undefined ? {} : { limit })
        });
        return toolResult(
          `Resolved ${resolution.candidates.length} cross-repository candidates`,
          { resolution }
        );
      })
  );

  server.registerTool(
    "get_context_pack",
    {
      description:
        "Expand selected requirement candidates with an approximate sizing policy and an exact serialized character cap",
      inputSchema: {
        requirement: z.string().min(1),
        candidateIds: z.array(z.string()).min(1),
        currentPath: z.string().optional(),
        tokenBudget: z.number().int().min(128).max(64_000)
      },
      annotations: { destructiveHint: false, idempotentHint: true, readOnlyHint: true }
    },
    async ({ requirement, candidateIds, currentPath, tokenBudget }) =>
      runTool(async () => {
        const contextPack = await dependencies.contextPackService.build({
          requirement,
          candidateIds,
          ...(currentPath === undefined ? {} : { currentPath }),
          tokenBudget
        });
        return toolResult(
          `Built context from ${contextPack.candidateRepositories.length} repositories${contextPack.truncated ? " (truncated)" : ""}`,
          { contextPack }
        );
      })
  );

  server.registerTool(
    "trace_evidence",
    {
      description: "Trace graph relationships for a symbol in a registered repository",
      inputSchema: {
        repositoryId: z.string(),
        symbol: z.string().min(1),
        direction: z.enum(["callers", "callees", "both"]).optional(),
        depth: z.number().int().min(1).max(10).optional()
      },
      annotations: { destructiveHint: false, idempotentHint: true, readOnlyHint: true }
    },
    async ({ repositoryId, symbol, direction, depth }) =>
      runTool(async () => {
        const trace = await dependencies.contextPackService.traceEvidence({
          repositoryId,
          symbol,
          ...(direction === undefined ? {} : { direction }),
          ...(depth === undefined ? {} : { depth })
        });
        return toolResult(
          `Traced ${trace.paths.length} graph paths for ${symbol}`,
          { trace }
        );
      })
  );

  server.registerTool(
    "list_projects",
    {
      description: "List registered repositories, indexed commits, graph assets, and capability counts",
      inputSchema: {},
      annotations: { destructiveHint: false, idempotentHint: true, readOnlyHint: true }
    },
    async () =>
      runTool(async () => {
        const records = await Promise.all(
          dependencies.registry.list().map(async project => {
            try {
              await dependencies.assertRepositoryAllowed?.(project.rootPath);
              return project;
            } catch {
              return null;
            }
          })
        );
        const counts = dependencies.registry.countCapabilitiesByRepository();
        const projects = records.flatMap(project => project === null ? [] : [{
          ...project,
          capabilityCount: counts.get(project.repositoryId) ?? 0
        }]);
        return toolResult(
          `${projects.length} Archctx project${projects.length === 1 ? "" : "s"} registered`,
          { projects }
        );
      })
  );

  return server;
}

function normalizeCapabilityDrafts(
  values: Array<z.infer<typeof capabilityDraftSchema>>
): CapabilityDraft[] {
  return values.map(value => ({
    name: value.name,
    description: value.description,
    confidence: value.confidence,
    entrypoints: value.entrypoints.map(entrypoint => ({
      kind: entrypoint.kind,
      name: entrypoint.name,
      file: entrypoint.file,
      symbol: entrypoint.symbol,
      ...(entrypoint.httpMethod === undefined
        ? {}
        : { httpMethod: entrypoint.httpMethod }),
      ...(entrypoint.path === undefined ? {} : { path: entrypoint.path })
    })),
    supportingEvidence: value.supportingEvidence.map(evidence => ({
      repositoryId: evidence.repositoryId,
      commit: evidence.commit,
      file: evidence.file,
      symbol: evidence.symbol,
      relation: evidence.relation,
      confidence: evidence.confidence,
      ...(evidence.snippet === undefined ? {} : { snippet: evidence.snippet })
    }))
  }));
}

function requireRepository(
  dependencies: McpServerDependencies,
  repositoryId: string
): RepositoryRecord {
  const record = dependencies.registry.get(repositoryId);
  if (record === null) {
    throw new ArchctxError(
      "REPOSITORY_NOT_FOUND",
      `Repository ${repositoryId} is not registered`
    );
  }
  return record;
}

function toolResult(
  text: string,
  structuredContent: Record<string, unknown>
): CallToolResult {
  return {
    content: [{ type: "text", text }],
    structuredContent
  };
}

async function runTool(action: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await action();
  } catch (error) {
    const safeError =
      error instanceof ArchctxError
        ? publicArchctxError(error)
        : { code: "INTERNAL_ERROR", message: "Archctx tool failed" };
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: safeError }) }]
    };
  }
}

function publicArchctxError(error: ArchctxError): {
  code: string;
  message: string;
} {
  switch (error.code) {
    case "COMMAND_FAILED":
      return { code: "COMMAND_FAILED", message: "Command execution failed" };
    case "COMMAND_TIMED_OUT":
      return { code: "COMMAND_TIMED_OUT", message: "Command execution timed out" };
    case "COMMAND_OUTPUT_LIMIT":
      return {
        code: "COMMAND_OUTPUT_LIMIT",
        message: "Command output exceeded the allowed limit"
      };
    case "NOT_GIT_REPOSITORY":
      return {
        code: "NOT_GIT_REPOSITORY",
        message: "Repository is not a Git repository"
      };
    case "GRAPH_BACKEND_UNAVAILABLE":
      return {
        code: "GRAPH_BACKEND_UNAVAILABLE",
        message: "Graph backend is unavailable"
      };
    case "GRAPH_BACKEND_FAILED":
      return {
        code: "GRAPH_BACKEND_FAILED",
        message: "Graph backend operation failed"
      };
    case "GRAPH_RESPONSE_INVALID":
      return {
        code: "GRAPH_RESPONSE_INVALID",
        message: "Graph backend returned an invalid response"
      };
    case "CAPABILITY_PROFILE_INVALID":
      return {
        code: "CAPABILITY_PROFILE_INVALID",
        message: "Capability profile is invalid"
      };
    case "CONTEXT_CANDIDATE_NOT_FOUND":
      return {
        code: "CONTEXT_CANDIDATE_NOT_FOUND",
        message: "Context candidate was not found"
      };
    case "CONTEXT_BUDGET_TOO_SMALL":
      return {
        code: "CONTEXT_BUDGET_TOO_SMALL",
        message: "Context budget is too small"
      };
    case "PATH_NOT_ALLOWED":
      return {
        code: "PATH_NOT_ALLOWED",
        message: "Repository path is not allowed"
      };
    case "INDEX_REQUIRED":
      return { code: "INDEX_REQUIRED", message: "Repository index is required" };
    case "REPOSITORY_NOT_FOUND":
      return {
        code: "REPOSITORY_NOT_FOUND",
        message: "Repository was not found"
      };
    default:
      return { code: "INTERNAL_ERROR", message: "Archctx tool failed" };
  }
}
