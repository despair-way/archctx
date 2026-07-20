# Contributing to Archctx

Thanks for helping improve Archctx. Keep changes focused, evidence-based, and easy to review.

## Before you start

- Use Node.js 24 or later and Git.
- Install dependencies from the lockfile with `npm ci`.
- Install `codebase-memory-mcp@0.9.0` on `PATH` before running the Graph end-to-end test.
- Read [SECURITY.md](SECURITY.md). Report vulnerabilities privately; do not open a public issue containing secrets or private source.
- Follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

For a substantial behavior or interface change, open an issue first so scope and compatibility can be discussed. Small fixes and documentation corrections can go directly to a focused pull request.

## Development workflow

1. Create a short-lived branch for one coherent change.
2. Add or update behavior tests before changing implementation behavior. Confirm that the new test fails for the intended reason.
3. Make the smallest implementation and documentation changes needed.
4. Run the complete local verification:

   ```bash
   npm ci
   npm run verify
   ```

5. When the change affects Graph integration, indexing, resolution, context packs, security boundaries, or the plugin runtime, run the real backend test:

   ```bash
   npm install --global codebase-memory-mcp@0.9.0
   npm run test:e2e
   ```

6. Review `git diff --check` and the complete diff before submitting.

`npm run verify` performs type checking, unit tests, the TypeScript build, and a deterministic plugin rebuild. The E2E suite is separate because it requires the external Graph backend executable.

## Generated bundle and notices

Do not hand-edit `plugins/archctx/mcp/archctx.mjs`. Change `src/`, then run:

```bash
npm run build:plugin
```

The build also regenerates root and plugin third-party notices from the exact bundled dependencies. Commit generated bundle or notice changes only when the source or dependency change requires them.

## Tests and documentation

- Test observable behavior, error boundaries, and compatibility surfaces rather than private implementation details.
- Add regression tests for fixes and focused tests for new behavior.
- Keep the English and Chinese READMEs fact-equivalent when commands, compatibility, security guidance, capabilities, or limitations change.
- Update [CHANGELOG.md](CHANGELOG.md) under `Unreleased` for user-visible changes.
- Never add real credentials, private source, personal filesystem paths, internal project identifiers, or unsanitized logs to tests, fixtures, issues, or documentation.

## Pull requests

A pull request should explain the problem, the chosen change, and verification evidence. Keep unrelated refactors out of the diff. Complete the pull-request template, including its tests, documentation, security, and generated-bundle checks.

By contributing, you agree that your contribution is licensed under the repository's [MIT License](LICENSE).
