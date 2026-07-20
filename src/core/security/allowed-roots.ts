import { realpath } from "node:fs/promises";
import { delimiter, isAbsolute, relative, resolve, sep } from "node:path";
import { ArchctxError } from "../errors.js";

export class AllowedRoots {
  private readonly configuredRoots: string[] | null;

  constructor(configuration: string | undefined) {
    this.configuredRoots =
      configuration === undefined
        ? null
        : configuration
            .split(delimiter)
            .map(value => value.trim())
            .filter(Boolean);
  }

  async assertPathAllowed(path: string): Promise<string> {
    const requestedPath = resolve(path);
    if (this.configuredRoots === null) {
      try {
        return await realpath(requestedPath);
      } catch {
        this.reject();
      }
    }
    if (this.configuredRoots.length === 0) {
      this.reject();
    }
    const configuredPaths = this.configuredRoots.map(root => resolve(root));
    if (!configuredPaths.some(root => contains(root, requestedPath))) {
      this.reject();
    }
    return this.assertCanonicalPathAllowed(requestedPath, this.configuredRoots);
  }

  async assertAllowed(repositoryRoot: string): Promise<void> {
    if (this.configuredRoots === null) {
      return;
    }
    if (this.configuredRoots.length === 0) {
      this.reject();
    }
    await this.assertCanonicalPathAllowed(repositoryRoot, this.configuredRoots);
  }

  private async assertCanonicalPathAllowed(
    path: string,
    configuredRoots: readonly string[]
  ): Promise<string> {
    let canonicalPath: string;
    let canonicalRoots: string[];
    try {
      [canonicalPath, canonicalRoots] = await Promise.all([
        realpath(path),
        Promise.all(configuredRoots.map(root => realpath(root)))
      ]);
    } catch {
      this.reject();
    }
    if (!canonicalRoots.some(root => contains(root, canonicalPath))) {
      this.reject();
    }
    return canonicalPath;
  }

  private reject(): never {
    throw new ArchctxError(
      "PATH_NOT_ALLOWED",
      "Repository path is outside configured Archctx roots"
    );
  }
}

function contains(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path === "" ||
    (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  );
}
