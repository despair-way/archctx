# Changelog

All notable changes to Archctx are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-07-20

### Added

- Local Codex and Claude Code plugin manifests with indexing and resolution Skills.
- A bundled stdio MCP server for exact-directory indexing, project snapshots, agent-derived capability profiles with required evidence references, requirement resolution, approximately sized ContextPacks, evidence tracing, and registered-project listing.
- A deterministic CLI for indexing, updating, status checks, registry listing, and starting the MCP server.
- Host-local SQLite registry and per-repository `.codebase-memory` and `.archctx` assets.
- Optional `ARCHCTX_ALLOWED_ROOTS` defense-in-depth path restriction.
- Node.js 24 CI, focused security tests, deterministic bundle/notices verification, and a pinned `codebase-memory-mcp@0.9.0` Graph E2E job.
- English and Simplified Chinese public documentation and community contribution templates.

### Fixed

- Requirement resolution now marks a capability saved for an older indexed commit as stale and prevents it from remaining confirmed until the capability is re-saved.

### Changed

- Documentation now distinguishes required evidence references from verification of file, symbol, and relation existence; Agent workflows and users remain responsible for source verification.
- ContextPack sizing is documented as an approximate four-serialized-JSON-characters-per-requested-token policy with an exact pack character cap; MCP wrapper text is outside that cap.
- Backend compatibility now identifies `codebase-memory-mcp@0.9.0` as the only pinned and tested version; other `0.9.x` releases are not yet verified or guaranteed compatible.

[Unreleased]: https://github.com/despair-way/archctx/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/despair-way/archctx/releases/tag/v0.1.0
