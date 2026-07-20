# Security Policy

## Supported Versions

Only the latest release in the `0.1.x` series receives security updates.

## Local Access Model

Archctx runs locally and inherits the filesystem permissions of the host process.
It does not upload source code and does not require a model API key. Archctx adds
no sandbox beyond the protections already provided by the host environment.

`ARCHCTX_ALLOWED_ROOTS` is an optional defense-in-depth control that restricts
repository access to configured roots. Supplying an explicit repository path
does not widen those configured roots.

## Reporting a Vulnerability

Please report vulnerabilities privately through this repository's GitHub
vulnerability reporting flow rather than opening a public issue.
