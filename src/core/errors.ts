export type ArchctxErrorCode =
  | "COMMAND_FAILED"
  | "COMMAND_TIMED_OUT"
  | "COMMAND_OUTPUT_LIMIT"
  | "NOT_GIT_REPOSITORY"
  | "GRAPH_BACKEND_UNAVAILABLE"
  | "GRAPH_BACKEND_FAILED"
  | "GRAPH_RESPONSE_INVALID"
  | "CAPABILITY_PROFILE_INVALID"
  | "CONTEXT_CANDIDATE_NOT_FOUND"
  | "CONTEXT_BUDGET_TOO_SMALL"
  | "PATH_NOT_ALLOWED"
  | "INDEX_REQUIRED"
  | "REPOSITORY_NOT_FOUND";

export class ArchctxError extends Error {
  readonly code: ArchctxErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: ArchctxErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "ArchctxError";
    this.code = code;
    this.details = details;
  }
}
