# Archctx

[English](README.md) | [简体中文](README.zh-CN.md)

> **Early release: Archctx 0.1.0.** The core local workflow is implemented, but host integration and public interfaces may change before a stable release.

Archctx gives coding agents graph-backed context from other local repositories, with source evidence and bounded context expansion.

[![CI](https://github.com/despair-way/archctx/actions/workflows/ci.yml/badge.svg)](https://github.com/despair-way/archctx/actions/workflows/ci.yml)

## A service A/B/C example

Suppose service A owns user identity, service B sends notifications, and you are adding order creation to service C. Index A and B once in the same coding-agent host. Later, from C, ask Archctx which existing notification entry point, request model, and call path can be reused. Archctx ranks registered repositories, applies its approximate ContextPack sizing policy to the selected evidence, and returns that context to the current agent so it can continue the original task.

The source repositories stay local and remain the authority. A saved capability is an agent-derived interpretation tied to an indexed commit and user-supplied source or Graph evidence references; the save operation does not prove that a referenced file, symbol, or relation exists.

## What Archctx is—and is not

Archctx is:

- a local plugin for Codex and Claude Code;
- an MCP server and deterministic CLI backed by `codebase-memory-mcp`;
- a local registry of indexed repositories and agent-derived capabilities with evidence references;
- a way to acquire cross-repository context before the current agent answers, designs, or edits code.

Archctx is not:

- a hosted service, source-code upload service, or model provider;
- a replacement for Git, code review, or direct source verification;
- a guaranteed natural-language router between Skills;
- an additional process or filesystem sandbox;
- a published npm package or an automatic cross-host synchronization service.

## Architecture

```mermaid
flowchart LR
    subgraph Sources["Local source repositories"]
        A["Service A: identity"]
        B["Service B: notifications"]
        C["Service C: current task"]
    end

    subgraph Host["Codex or Claude Code host"]
        Index["archctx-index-project Skill"]
        Resolve["resolve Skill"]
        Agent["Current coding agent"]
        MCP["Archctx MCP server"]
    end

    Graph["codebase-memory-mcp 0.9.0\npinned/tested Graph executable"]
    Assets["Per-repository assets\n.codebase-memory/ and .archctx/"]
    Registry["Host-local registry.sqlite"]

    A --> Index
    B --> Index
    Index --> MCP
    MCP <--> Graph
    MCP --> Assets
    MCP <--> Registry
    C --> Resolve
    Resolve --> MCP
    MCP -->|"approximately sized ContextPack + evidence"| Agent
    Agent -->|"continues the original task"| C
```

The plugin bundle contains the Archctx Skills and a built, self-contained Archctx MCP JavaScript file. It does **not** contain the Graph backend executable. `codebase-memory-mcp` must be installed separately and visible on the host process's `PATH`.

## Prerequisites

- Node.js 24 or later;
- Git;
- The documented dependency line is `codebase-memory-mcp 0.9.x`, but `0.9.0` is the only pinned and tested backend and must be on `PATH`. Other 0.9.x releases are not yet verified and are not guaranteed compatible.
- a current Codex or Claude Code installation that supports local plugins.

Install the tested Graph backend version and confirm what the host will execute:

```bash
npm install --global codebase-memory-mcp@0.9.0
codebase-memory-mcp --version
```

## Install from a local checkout

Archctx is currently installed from this repository; `package.json` is private and the package is not published to npm.

```bash
git clone https://github.com/despair-way/archctx.git
cd archctx
```

### Codex

From the Archctx repository root:

```bash
codex plugin marketplace add ./
codex plugin add archctx@archctx-local
```

Start a new Codex task after installation so the Skills and MCP server are loaded.

### Claude Code

From the Archctx repository root:

```bash
claude plugin marketplace add ./
claude plugin install archctx@archctx-local
```

For development, Claude Code can load the checked-out plugin without marketplace installation:

```bash
claude --plugin-dir ./plugins/archctx
```

Start a new Claude Code session after installation.

## Five-minute workflow

Use one host for all three repositories; Codex and Claude Code currently keep separate registries.

1. In service A, explicitly select or invoke `archctx-index-project`, then paste:

   ```text
   Index this exact project and save only business capabilities supported by source or Graph evidence.
   ```

2. Repeat the same explicit Skill invocation and prompt in service B. Re-run it after important source changes.

3. In service C, explicitly invoke the query Skill. Claude Code provides the namespaced command:

   ```text
   /archctx:resolve Find the reusable notification capability for sending a notification after an order is created. Return the relevant interface, model, call path, commit, and source evidence, then continue with an implementation plan for this repository.
   ```

   In another supported host, explicitly select `resolve` and pass the same requirement.

The indexing Skill calls `index_repository`, inspects `get_project_snapshot`, optionally traces important symbols, and is expected to gather real source or Graph evidence before calling `save_capability_profile`. The save service validates non-empty fields, confidence ranges, and that evidence references use the selected repository and indexed commit. It does not verify that those files, symbols, or relations exist. Users must verify important claims against the referenced source. The query Skill calls `resolve_requirement`, then `get_context_pack` for selected candidates. Natural-language Skill selection is host-model behavior, not a guarantee. Explicit command, Skill, or MCP tool invocation is more predictable.

If no relevant repository is registered, the Graph backend is unavailable, or evidence is stale, Archctx reports that state. When a saved capability's commit differs from the repository's indexed commit, it is marked stale and cannot remain confirmed; it is downgraded to inferred until re-saved. Reindexing does not revalidate or re-save an older capability. Archctx does not silently scan parent or sibling repositories, index another project, or retry a failed heavy operation.

## MCP reference

| Tool | Required input | Purpose |
| --- | --- | --- |
| `index_repository` | `path` | Index the exact local project directory and persist Graph-backed assets. |
| `get_project_snapshot` | `repositoryId` | Read the deterministic Graph-derived snapshot for a registered repository. |
| `save_capability_profile` | `repositoryId`, `capabilities` | Validate required text/confidence fields and evidence repository/commit references, then replace agent-derived capabilities. It does not check whether referenced files, symbols, or relations exist. |
| `resolve_requirement` | `requirement` | Rank registered repositories and capabilities. Optional: `currentPath`, `limit` (1–20). |
| `get_context_pack` | `requirement`, `candidateIds`, `tokenBudget` | Expand selected candidates using an approximate sizing policy. Optional: `currentPath`; `tokenBudget` range: 128–64,000. |
| `trace_evidence` | `repositoryId`, `symbol` | Trace callers, callees, or both. Optional depth: 1–10. |
| `list_projects` | none | List allowed registered repositories, indexed commits, Graph assets, and capability counts. |

For `get_context_pack`, `tokenBudget` is an approximate sizing policy: Archctx allows four serialized JSON characters per requested token and enforces that as an exact character cap for the ContextPack. This is not a tokenizer-based token guarantee. MCP wrapper text is outside that ContextPack budget.

Every item in the top-level `entrypoints`, `interfaces`, and `models` arrays includes the selected registered repository's `repositoryId` and `graphProjectName`. Same-named artifacts from different repositories remain separate and attributable.

Tools return text plus structured content. Graph and domain errors use stable Archctx error codes; callers should handle empty, stale, inferred, and uncertain results rather than treating every candidate as confirmed.

## CLI reference

Build the private source checkout before using the CLI:

```bash
npm ci
npm run build
node dist/cli/main.js --version
node dist/cli/main.js index /path/to/service-a
node dist/cli/main.js index /path/to/service-a --json
node dist/cli/main.js update /path/to/service-a
node dist/cli/main.js update /path/to/service-a --json
node dist/cli/main.js status /path/to/service-a
node dist/cli/main.js status /path/to/service-a --json
node dist/cli/main.js list
node dist/cli/main.js list --json
node dist/cli/main.js mcp
```

The path argument for `index`, `update`, and `status` is optional and defaults to the current directory; each also accepts `--json`. `index` and `update` perform the same refresh operation; `status` compares the current Git commit with the indexed commit; `list` reads the host-local registry and accepts `--json`; `mcp` starts the stdio server. The CLI does not ask a model to infer business capabilities or generate documentation.

## Local data and security

Archctx runs locally with the filesystem permissions of its host process. The Archctx CLI and MCP server do not upload source code and do not require an OpenAI, Anthropic, or other model API key. Business interpretation uses the model session already provided by the coding-agent host. Host and Graph-backend behavior remain governed by their own configuration.

Archctx provides no additional sandbox by default. It is not a security boundary: review what repositories the host process can read and where it can write before indexing sensitive code.

`ARCHCTX_ALLOWED_ROOTS` is an optional defense-in-depth restriction. Use the operating system's path delimiter to allow one or more roots, for example on macOS or Linux:

```bash
export ARCHCTX_ALLOWED_ROOTS=/workspace/service-a:/workspace/service-b
```

When the variable is unset, Archctx does not add a root restriction; an empty configured value denies all repository access. Configured roots are canonicalized for repository access, and explicit repository paths do not widen it.

ARCHCTX_ALLOWED_ROOTS rejects static symlink escapes, but Archctx does not defend against another process running as the same OS user that concurrently renames authorized directories.

Local files include:

```text
<repository>/.codebase-memory/graph.db.zst
<repository>/.archctx/manifest.json
<repository>/.archctx/project-snapshot.json
<repository>/.archctx/capability-profile.json
~/.archctx/registry.sqlite                 # Codex and CLI default
${CLAUDE_PLUGIN_DATA}/registry.sqlite      # Claude Code plugin
```

The two host registries are not automatically merged. See [SECURITY.md](SECURITY.md) for the supported security-update line and private vulnerability-reporting route. Do not paste secrets or private source into public issues.

## Capability status

| Capability | Status | Boundary |
| --- | --- | --- |
| Exact-directory Graph indexing and deterministic snapshots | Implemented | The current project scope is indexed; an owning Git root is used only for identity and version context. |
| Per-repository manifests, snapshots, and capability profiles | Implemented | Files are local derived assets tied to an indexed commit. |
| Host-local multi-repository registry | Implemented | Multiple repositories can be queried by one Archctx MCP server in the same host. |
| Capability profile field/reference validation | Implemented | Save requires non-empty entry-point/evidence fields, valid confidence values, and evidence references to the selected repository/indexed commit. It does not verify file, symbol, or relation existence. |
| Requirement ranking, approximate ContextPack sizing, and evidence tracing | Implemented | ContextPack JSON has an exact character cap derived from the approximate four-characters-per-requested-token policy; MCP tools expose confirmed, inferred, uncertain, stale, and truncated states. |
| Codex and Claude Code local plugin bundles | Implemented | Manifests, two Skills, one MCP bundle, and local marketplace metadata are checked in. |
| Natural-language Skill selection | Partial | Selection is host-model behavior; wording such as “use Archctx” can help but does not guarantee invocation. |
| Exhaustive business-capability extraction | Partial | Coverage and labels depend on the active agent's source traversal and evidence quality. |
| Cross-host or cross-machine registry synchronization | Not implemented | Codex, Claude Code, and other machines keep independent local state. |
| Hosted service and npm package distribution | Not implemented | Installation is from a local checkout; no hosted control plane is provided. |

## Limitations

| Limitation | Practical effect |
| --- | --- |
| A compatible Graph executable is external | Install the pinned/tested `codebase-memory-mcp@0.9.0`; other `0.9.x` releases are not yet verified or guaranteed compatible. |
| Natural-language routing is not deterministic | Prefer explicit command, Skill, or MCP tool invocation when predictability matters. |
| Repository and capability commits can become stale independently | A working-tree/index mismatch is stale. A capability tied to an older indexed commit is also stale and cannot stay confirmed; re-run evidence gathering and save it again. Reindexing alone does not revalidate it. |
| Capability descriptions and evidence references are agent-supplied | Agent workflows are expected to gather real source/Graph evidence, but save-time validation does not dereference it. Verify important claims against the returned commit, files, symbols, and relations. |
| Registries are host-local | Re-index in another host or machine; there is no automatic synchronization. |
| No automatic repository discovery or indexing fallback | Register target repositories deliberately; failures do not authorize scanning neighboring directories. |
| No additional sandbox | Filesystem exposure is determined by the host process, optionally narrowed with `ARCHCTX_ALLOWED_ROOTS`. |

## Development and verification

Use a clean dependency install:

```bash
npm ci
npm run verify
```

`npm run verify` type-checks, runs the unit suite, builds TypeScript, rebuilds the plugin bundle, and regenerates third-party notices. Do not hand-edit `plugins/archctx/mcp/archctx.mjs`.

The real Graph end-to-end test requires `codebase-memory-mcp@0.9.0` on `PATH`:

```bash
npm run test:e2e
```

Useful focused commands:

```bash
npm run build:plugin
claude plugin validate --strict ./
npm run verify:claude-transcript -- /absolute/path/to/session.jsonl
```

## Contributing, security, notices, and license

- Read [CONTRIBUTING.md](CONTRIBUTING.md) before sending a focused change.
- Follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), never in a public issue.
- Release changes are recorded in [CHANGELOG.md](CHANGELOG.md).
- Bundled dependencies and license texts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Archctx is released under the MIT License; see [LICENSE](LICENSE).
