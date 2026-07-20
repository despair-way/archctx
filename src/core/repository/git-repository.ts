import { ArchctxError } from "../errors.js";
import type { CommandResult, CommandRunner } from "../process/command-runner.js";
import { realpath } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute, relative, resolve, sep } from "node:path";

export interface GitRepositoryIdentity {
  rootPath: string;
  gitRootPath: string;
  projectRelativePath: string;
  branch: string;
  commit: string;
  remote: string | null;
  remoteKind: GitRemoteKind | null;
}

const unsafeRemoteCharacter = /[\s\u0000-\u001f\u007f-\u009f]/u;
const urlWithAuthority = /^[a-z][a-z\d+.-]*:\/\//iu;
const scpRemote = /^[^@:/]+@(\[[^\]\s]+\]|[^@:\s]+):(.+)$/u;
const sanitizedScpRemote = /^(?:\[[^\]\s]+\]|[^/:\\\s]+):.+$/u;
const explicitLocalPath = /^(?:\.{1,2}[\\/]|[\\/]|~[\\/])/u;
const windowsDrivePrefix = /^[a-z]:/iu;

export type GitRemoteKind = "local" | "network";

export function classifyGitRemote(
  remote: string,
  platform: NodeJS.Platform = process.platform
): GitRemoteKind {
  if (platform === "win32" && windowsDrivePrefix.test(remote)) {
    return "local";
  }
  if (urlWithAuthority.test(remote)) {
    try {
      return new URL(remote).protocol === "file:" ? "local" : "network";
    } catch {
      return "local";
    }
  }
  if (scpRemote.test(remote)) {
    return "network";
  }
  if (explicitLocalPath.test(remote)) {
    return "local";
  }
  return sanitizedScpRemote.test(remote) ? "network" : "local";
}

export function sanitizeGitRemote(remote: string): string | null {
  if (!remote || unsafeRemoteCharacter.test(remote)) {
    return null;
  }

  if (urlWithAuthority.test(remote)) {
    try {
      const url = new URL(remote);
      url.username = "";
      url.password = "";
      url.search = "";
      url.hash = "";
      return url.toString();
    } catch {
      return null;
    }
  }

  const scpMatch = remote.match(scpRemote);
  if (scpMatch) {
    const host = scpMatch[1]!;
    if (
      host.startsWith("[") &&
      (host.at(-1) !== "]" || isIP(host.slice(1, -1)) !== 6)
    ) {
      return null;
    }
    return `${host}:${scpMatch[2]}`;
  }

  if (remote.includes("@") && !explicitLocalPath.test(remote)) {
    return null;
  }

  return remote;
}

function requireGitResult(result: CommandResult, operation: string): string {
  if (result.exitCode !== 0) {
    throw new ArchctxError(
      "NOT_GIT_REPOSITORY",
      `Unable to read Git ${operation}`,
      { operation, exitCode: result.exitCode }
    );
  }
  return result.stdout.trim();
}

async function canonicalizePath(path: string): Promise<string> {
  const resolvedPath = resolve(path);
  try {
    return await realpath(resolvedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return resolvedPath;
    }
    throw error;
  }
}

export async function resolveGitRepository(
  inputPath: string,
  runner: CommandRunner
): Promise<GitRepositoryIdentity> {
  const requestedRootPath = resolve(inputPath);
  const rootResult = await runner.run("git", [
    "-C",
    requestedRootPath,
    "rev-parse",
    "--show-toplevel"
  ]);
  const reportedGitRootPath = requireGitResult(rootResult, "repository root");
  const [rootPath, gitRootPath] = await Promise.all([
    canonicalizePath(requestedRootPath),
    canonicalizePath(reportedGitRootPath)
  ]);
  const relativePath = relative(gitRootPath, rootPath);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new ArchctxError(
      "NOT_GIT_REPOSITORY",
      "Project path is outside its resolved Git working tree",
      { rootPath, gitRootPath }
    );
  }
  const projectRelativePath =
    relativePath === "" ? "." : relativePath.split(sep).join("/");

  const branchResult = await runner.run("git", [
    "-C",
    gitRootPath,
    "branch",
    "--show-current"
  ]);
  const branch = requireGitResult(branchResult, "branch");

  const commitResult = await runner.run("git", [
    "-C",
    gitRootPath,
    "rev-parse",
    "HEAD"
  ]);
  const commit = requireGitResult(commitResult, "commit");

  const remoteResult = await runner.run("git", [
    "-C",
    gitRootPath,
    "remote",
    "get-url",
    "origin"
  ]);
  const rawRemote =
    remoteResult.exitCode === 0
      ? remoteResult.stdout.replace(/\r?\n$/u, "")
      : null;
  const remote = rawRemote === null ? null : sanitizeGitRemote(rawRemote);
  const remoteKind =
    remote === null || rawRemote === null ? null : classifyGitRemote(rawRemote);

  return {
    rootPath,
    gitRootPath,
    projectRelativePath,
    branch,
    commit,
    remote,
    remoteKind
  };
}
