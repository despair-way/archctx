---
name: archctx-index-project
description: Index and enrich the current repository as graph-backed Archctx knowledge assets and an agent-derived business capability profile with required indexed-commit evidence references. Use for requests to index or reindex a service, build project knowledge assets or 项目知识资产, 索引当前项目, 梳理服务能力, or create reusable capability context for other repositories.
---

# Archctx Index Project

Build deterministic graph assets first, then use the active coding agent to add business meaning. Treat the graph and source as evidence; treat capability names and descriptions as agent-derived interpretation.

## Workflow

1. Determine the exact project directory represented by the current workspace. Also read the owning Git root for version context, but do not replace the project directory with a broader Git root.
2. Call `index_repository` with the exact project directory. When it differs from the Git root, report both paths as a scoped project.
3. Record the returned repository ID, indexed commit, graph project, graph asset path, and stale state.
4. Call `get_project_snapshot` with the returned repository ID. Inspect its modules, routes, entry points, symbols, clusters, and external boundaries.
5. Read the relevant source definitions through the host coding agent when the snapshot alone does not establish business meaning.
6. Derive a small set of coherent business capabilities. Use names that describe externally useful behavior rather than framework layers or arbitrary classes.
7. For every proposed capability:
   - include at least one concrete entry point with file and qualified symbol;
   - call `trace_evidence` for important entry-point symbols when a call relationship is needed;
   - include supporting evidence from the indexed commit with repository ID, commit, file, symbol, relation, and confidence;
   - omit the capability if its supporting evidence cannot be established.
8. Call `save_capability_profile` with capability drafts only. Let Archctx assign trusted IDs, repository identity, indexed commit, provenance, and timestamp. The service stores required indexed-commit evidence references but does not verify that referenced files, symbols, or relations exist; this workflow must establish them from Graph/source before saving.
9. Report the saved asset paths, indexed commit, graph project, capability count, and unresolved areas.

## Evidence Rules

- Keep graph/source facts, agent-derived interpretations, uncertainties, and proposed changes separate.
- Use the exact repository ID and indexed commit returned by `index_repository` in every supporting evidence item.
- Use a graph relation returned by `trace_evidence` when available. Use a precise source relation such as `DEFINED_IN`, `DECLARES`, or `IMPLEMENTS` only after reading the corresponding definition.
- Do not invent routes, interfaces, methods, DTOs, call paths, or business labels.
- Do not save unsupported capabilities merely to make the profile look complete.
- Treat a capability as replaceable derived data. Contradictory current source or Graph evidence wins.

## Stale and Failure Handling

- Re-run `index_repository` before enrichment when the indexed commit is stale.
- On `GRAPH_BACKEND_UNAVAILABLE`, report that `codebase-memory-mcp` is required and stop capability saving.
- On `GRAPH_BACKEND_FAILED`, report only the stable public code and message, then stop capability saving. Do not expect raw backend diagnostics.
- On `PATH_NOT_ALLOWED`, report the configured repository-root boundary without trying a broader path.
- Do not retry a failed index automatically. Report only the stable public code and message; do not expect raw backend diagnostics. Retry only when the user explicitly requests it.
- When the snapshot is incomplete, inspect only the source needed to verify candidate entry points; list the remaining uncertainty.

## Credential Boundary

Do not request an API key for Archctx. Do not request, read, copy, or expose OpenAI or Anthropic credentials. The MCP and CLI are deterministic and local; capability interpretation uses the active host agent's existing session.

## Completion Report

Return:

- exact project directory, owning Git root, and repository ID;
- indexed commit and stale state;
- graph and `.archctx` asset locations;
- saved capability names with their entry-point symbols;
- evidence gaps or areas intentionally omitted.
