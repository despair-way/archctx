export interface GraphIndexResult {
  projectName: string;
  graphAssetPath: string;
  raw: unknown;
}

export interface GraphProjectSnapshot {
  projectName: string;
  architecture: unknown;
}

export interface GraphNodeCandidate {
  name: string;
  qualifiedName: string;
  label: string;
  filePath: string;
  score: number | null;
  entryPoint: boolean;
  source: "structural" | "semantic";
}

export interface GraphSearchResult {
  projectName: string;
  candidates: GraphNodeCandidate[];
  total: number;
}

export type GraphTraceDirection = "callers" | "callees" | "both";

export interface GraphTraceOptions {
  direction: GraphTraceDirection;
  depth: number;
}

export interface GraphTraceResult {
  projectName: string;
  functionName: string;
  direction: GraphTraceDirection;
  depth: number;
  paths: unknown[];
}

export interface GraphSnippetResult {
  projectName: string;
  qualifiedName: string;
  snippet: unknown;
}

export interface GraphBackend {
  readonly name: string;
  indexRepository(rootPath: string): Promise<GraphIndexResult>;
  getProjectSnapshot(projectName: string): Promise<GraphProjectSnapshot>;
  searchGraph(
    projectName: string,
    query: string,
    semanticQueries: readonly string[],
    limit: number
  ): Promise<GraphSearchResult>;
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
  getVersion(): Promise<string>;
}
