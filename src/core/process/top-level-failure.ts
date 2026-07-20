const PUBLIC_TOP_LEVEL_FAILURE = "INTERNAL_ERROR: Archctx process failed\n";

export function reportTopLevelFailure(): void {
  process.stderr.write(PUBLIC_TOP_LEVEL_FAILURE);
  process.exitCode = 1;
}
