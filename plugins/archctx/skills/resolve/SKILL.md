---
name: resolve
description: Use only when the user explicitly mentions Archctx or directly invokes this skill to query indexed repositories for existing services, interfaces, methods, models, or cross-repository implementation evidence. Do not use for ordinary local-code questions that do not mention Archctx.
---

# Resolve with Archctx

Treat Graph-backed context acquisition as an atomic prerequisite to the user's original task.

## Requirement

When `$ARGUMENTS` is non-empty, use it as the requirement. Otherwise preserve the user's current request verbatim. Do not broaden or replace the original task.

## Acquisition Gate

1. The first repository-discovery tool must be `resolve_requirement`. Pass the requirement, current repository path, and a modest result limit.
2. Do not use Bash, Glob, Grep, Task, directory traversal, repository-name guessing, or filesystem search to discover parent or sibling repositories before Graph retrieval completes.
3. Review the ranked candidates:
   - `confirmed` means the resolver score threshold was met using a saved capability with required indexed-commit evidence references. Graph candidates may be empty. The service does not dereference saved file, symbol, or relation fields or verify Graph/source facts, so verify relevant source before presenting them as facts;
   - `inferred` may be selected only when it materially helps and is labelled as inference;
   - `uncertain` must not be presented as an existing capability.
4. If at least one confirmed or useful inferred candidate exists, call `get_context_pack` in the same acquisition phase with the selected candidate IDs, unchanged requirement, current path, and a `tokenBudget`. This is an approximate sizing policy of four serialized JSON characters per requested token, with an exact character cap for ContextPack JSON; MCP wrapper text is outside that cap.
5. Call `trace_evidence` only when a key relation remains missing after the context pack.
6. Only after the context pack returns, continue the original task: answer, explain, design, document, or edit the current project as requested.

Do not claim Archctx was used merely because this Skill loaded. Successful acquisition requires the Graph query and, when candidates exist, the context pack.

## Failure and Empty Results

- If the MCP server or Graph backend is unavailable, report the Archctx failure and do not fall back to scanning parent or sibling repositories.
- If no relevant repository is registered, explain that the target service must be indexed first. Do not discover or index sibling projects without user authorization.
- If no confirmed or inferred candidate exists, report that no reusable capability was found. A new local design may be proposed only when it serves the original task and is clearly separated from existing-code facts.
- If the repository working tree is stale, state the indexed and current commits. If saved capability references are stale while the repository index is current, report that distinction and gather/verify evidence before saving a current capability. Reindex only when authorized.

## Long Tasks and Context Compression

After acquisition, normal work may continue without repeatedly mentioning Archctx. If later reasoning needs cross-repository facts that are no longer present after context compression, call `get_context_pack` again when candidate IDs remain known; otherwise call `resolve_requirement` again. Do not reconstruct interfaces, parameters, or call relations from vague memory.

## Output

Lead with the result useful to the original task. Cite repository, indexed commit, file, symbol, and evidence status for cross-repository facts. A technical document is optional and is generated only when requested or required by the active task.
