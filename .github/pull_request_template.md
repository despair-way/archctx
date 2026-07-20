## Summary

Describe the problem, the focused change, and any public behavior or interface affected.

## Verification

List the exact commands run and their results. Include a sanitized reproduction for a behavior fix.

## Checklist

- [ ] I added or updated behavior tests, or explained why no test applies.
- [ ] `npm run verify` passes from a clean `npm ci` install.
- [ ] I ran `npm run test:e2e` when Graph integration or end-to-end behavior changed, with `codebase-memory-mcp@0.9.0` on `PATH`.
- [ ] I updated English and Chinese documentation, commands, compatibility, warnings, and limitations when public behavior changed.
- [ ] I reviewed security and privacy impact, including filesystem scope, `ARCHCTX_ALLOWED_ROOTS`, logs, errors, and stored data.
- [ ] The diff contains no secrets, private source, personal paths, internal identifiers, or unsanitized logs.
- [ ] I did not hand-edit the generated plugin bundle; source changes were rebuilt with `npm run build:plugin`.
- [ ] I reviewed generated bundle and third-party notice changes and included only those required by this PR.
- [ ] I added a concise entry under `CHANGELOG.md` → `Unreleased` for a user-visible change.
