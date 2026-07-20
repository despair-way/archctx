export function publicRepositoryId(repositoryId: unknown): string {
  return typeof repositoryId === "string" && /^[a-f0-9]{24}$/u.test(repositoryId)
    ? repositoryId
    : "unknown";
}
