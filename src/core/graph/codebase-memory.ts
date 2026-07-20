import { join } from "node:path";

import { ArchctxError } from "../errors.js";
import type { CommandRunner } from "../process/command-runner.js";
import type {
  GraphBackend,
  GraphIndexResult,
  GraphNodeCandidate,
  GraphProjectSnapshot,
  GraphSearchResult,
  GraphSnippetResult,
  GraphTraceOptions,
  GraphTraceResult
} from "./graph-backend.js";

type JsonRecord = Record<string, unknown>;
const MAX_GRAPH_ERROR_OUTPUT = 2_000;
const VERSION_TIMEOUT_MS = 10_000;
const QUERY_TIMEOUT_MS = 120_000;
const INDEX_TIMEOUT_MS = 900_000;
const MAX_GRAPH_OUTPUT_BYTES = 32 * 1024 * 1024;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  const candidates = [trimmed];

  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if ((char === "{" || char === "[") && (index === 0 || trimmed[index - 1] === "\n")) {
      candidates.push(trimmed.slice(index));
    }
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // Try the next line-aligned JSON candidate.
    }
  }

  throw new ArchctxError(
    "GRAPH_RESPONSE_INVALID",
    "Graph backend returned invalid JSON"
  );
}

function summarizeGraphError(stderr: string): string | undefined {
  const trimmed = stderr.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed.length <= MAX_GRAPH_ERROR_OUTPUT
    ? trimmed
    : trimmed.slice(-MAX_GRAPH_ERROR_OUTPUT);
}

function readString(record: JsonRecord, fields: readonly string[]): string | null {
  for (const field of fields) {
    const value = record[field];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

export class CodebaseMemoryBackend implements GraphBackend {
  readonly name = "codebase-memory-mcp";

  constructor(
    private readonly runner: CommandRunner,
    private readonly executable = "codebase-memory-mcp"
  ) {}

  async indexRepository(rootPath: string): Promise<GraphIndexResult> {
    const raw = await this.invoke("index_repository", [
      "--repo-path",
      rootPath,
      "--persistence",
      "true"
    ], INDEX_TIMEOUT_MS);
    if (!isRecord(raw)) {
      throw new ArchctxError(
        "GRAPH_RESPONSE_INVALID",
        "Graph index response must be a JSON object"
      );
    }
    if (raw.artifact_present === false) {
      throw new ArchctxError(
        "GRAPH_RESPONSE_INVALID",
        "Graph backend did not persist the requested repository artifact"
      );
    }

    const projectName = readString(raw, ["project", "project_name", "name"]);
    if (!projectName) {
      throw new ArchctxError(
        "GRAPH_RESPONSE_INVALID",
        "Graph index response did not include a project name"
      );
    }

    const graphAssetPath =
      readString(raw, ["graph_asset", "graph_asset_path", "artifact_path"]) ??
      join(rootPath, ".codebase-memory", "graph.db.zst");

    return { projectName, graphAssetPath, raw };
  }

  async getProjectSnapshot(projectName: string): Promise<GraphProjectSnapshot> {
    const architecture = await this.invoke("get_architecture", [
      "--project",
      projectName
    ]);
    return { projectName, architecture };
  }

  async searchGraph(
    projectName: string,
    query: string,
    semanticQueries: readonly string[],
    limit: number
  ): Promise<GraphSearchResult> {
    const args = ["--project", projectName, "--query", query];
    for (const semanticQuery of semanticQueries) {
      if (semanticQuery.trim()) {
        args.push("--semantic-query", semanticQuery.trim());
      }
    }
    args.push("--limit", String(limit));
    const raw = await this.invoke("search_graph", args);
    if (!isRecord(raw) || !Array.isArray(raw.results)) {
      throw new ArchctxError(
        "GRAPH_RESPONSE_INVALID",
        "Graph search response must include a results array"
      );
    }
    if (raw.semantic_results !== undefined && !Array.isArray(raw.semantic_results)) {
      throw new ArchctxError(
        "GRAPH_RESPONSE_INVALID",
        "Graph search semantic results must be an array"
      );
    }

    const candidates = new Map<string, GraphNodeCandidate>();
    for (const value of raw.results) {
      const candidate = parseCandidate(value, "structural");
      candidates.set(candidate.qualifiedName, candidate);
    }
    for (const value of raw.semantic_results ?? []) {
      const semantic = parseCandidate(value, "semantic");
      const structural = candidates.get(semantic.qualifiedName);
      candidates.set(
        semantic.qualifiedName,
        structural === undefined
          ? semantic
          : {
              ...semantic,
              entryPoint: structural.entryPoint || semantic.entryPoint,
              score: strongerScore(structural.score, semantic.score)
            }
      );
    }

    return {
      projectName,
      candidates: [...candidates.values()],
      total: typeof raw.total === "number" ? raw.total : candidates.size
    };
  }

  async tracePath(
    projectName: string,
    functionName: string,
    options: GraphTraceOptions
  ): Promise<GraphTraceResult> {
    const raw = await this.invoke("trace_path", [
      "--function-name",
      functionName,
      "--project",
      projectName,
      "--direction",
      options.direction,
      "--depth",
      String(options.depth)
    ]);
    const paths = Array.isArray(raw)
      ? raw
      : isRecord(raw) && Array.isArray(raw.paths)
        ? raw.paths
        : isRecord(raw) && Array.isArray(raw.results)
          ? raw.results
          : isRecord(raw) && readString(raw, ["function", "function_name"])
            ? []
          : null;
    if (paths === null) {
      throw new ArchctxError(
        "GRAPH_RESPONSE_INVALID",
        "Graph trace response must include a paths array"
      );
    }
    return {
      projectName,
      functionName,
      direction: options.direction,
      depth: options.depth,
      paths
    };
  }

  async getCodeSnippet(
    projectName: string,
    qualifiedName: string,
    includeNeighbors: boolean
  ): Promise<GraphSnippetResult> {
    const snippet = await this.invoke("get_code_snippet", [
      "--qualified-name",
      qualifiedName,
      "--project",
      projectName,
      "--include-neighbors",
      String(includeNeighbors)
    ]);
    return { projectName, qualifiedName, snippet };
  }

  async getVersion(): Promise<string> {
    let result;
    try {
      result = await this.runner.run(this.executable, ["--version"], {
        timeoutMs: VERSION_TIMEOUT_MS,
        maxOutputBytes: MAX_GRAPH_OUTPUT_BYTES
      });
    } catch (cause) {
      throw this.unavailable(cause);
    }
    if (result.exitCode !== 0) {
      throw this.unavailable();
    }

    const match = result.stdout.match(/\b(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/);
    if (!match?.[1]) {
      throw new ArchctxError(
        "GRAPH_RESPONSE_INVALID",
        "Graph backend version output was not recognized"
      );
    }
    return match[1];
  }

  private async invoke(
    tool: string,
    args: readonly string[],
    timeoutMs = QUERY_TIMEOUT_MS
  ): Promise<unknown> {
    let result;
    try {
      result = await this.runner.run(this.executable, ["cli", tool, ...args], {
        timeoutMs,
        maxOutputBytes: MAX_GRAPH_OUTPUT_BYTES
      });
    } catch (cause) {
      throw this.unavailable(cause);
    }

    if (result.exitCode !== 0) {
      const stderr = summarizeGraphError(result.stderr);
      throw new ArchctxError(
        "GRAPH_BACKEND_FAILED",
        `Graph backend failed while running ${tool}`,
        {
          tool,
          exitCode: result.exitCode,
          ...(stderr === undefined ? {} : { stderr })
        }
      );
    }
    return parseJsonOutput(result.stdout);
  }

  private unavailable(cause?: unknown): ArchctxError {
    return new ArchctxError(
      "GRAPH_BACKEND_UNAVAILABLE",
      "codebase-memory-mcp is not available",
      { executable: this.executable },
      cause instanceof Error ? { cause } : undefined
    );
  }
}

function parseCandidate(
  value: unknown,
  source: GraphNodeCandidate["source"]
): GraphNodeCandidate {
  if (!isRecord(value)) {
    throw new ArchctxError(
      "GRAPH_RESPONSE_INVALID",
      "Graph candidate must be a JSON object"
    );
  }
  const name = readString(value, ["name"]);
  const qualifiedName = readString(value, ["qualified_name", "qualifiedName"]);
  const label = readString(value, ["label", "type"]);
  const filePath = readString(value, ["file_path", "filePath"]);
  if (!name || !qualifiedName || !label || !filePath) {
    throw new ArchctxError(
      "GRAPH_RESPONSE_INVALID",
      "Graph candidate is missing required identity fields"
    );
  }
  return {
    name,
    qualifiedName,
    label,
    filePath,
    score: typeof value.score === "number" && Number.isFinite(value.score)
      ? value.score
      : null,
    entryPoint: value.is_entry_point === true || value.entryPoint === true,
    source
  };
}

function strongerScore(first: number | null, second: number | null): number | null {
  if (first === null) {
    return second;
  }
  if (second === null) {
    return first;
  }
  return Math.max(first, second);
}
