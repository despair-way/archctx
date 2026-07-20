import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
  type FileHandle
} from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { ArchctxError } from "../errors.js";
import type {
  ArchctxManifest,
  CapabilityProfile,
  ProjectSnapshot
} from "./models.js";

export class AssetStore {
  async writeManifest(rootPath: string, manifest: ArchctxManifest): Promise<void> {
    await this.writeJsonAsset(rootPath, "manifest.json", manifest);
  }

  async writeSnapshot(rootPath: string, snapshot: ProjectSnapshot): Promise<void> {
    await this.writeJsonAsset(rootPath, "project-snapshot.json", snapshot);
  }

  async readSnapshot(rootPath: string): Promise<ProjectSnapshot> {
    return this.readJsonAsset<ProjectSnapshot>(rootPath, "project-snapshot.json");
  }

  async writeCapabilityProfile(
    rootPath: string,
    profile: CapabilityProfile
  ): Promise<void> {
    await this.writeJsonAsset(rootPath, "capability-profile.json", profile);
  }

  async readCapabilityProfile(rootPath: string): Promise<CapabilityProfile> {
    return this.readJsonAsset<CapabilityProfile>(rootPath, "capability-profile.json");
  }

  async readCapabilityProfileOrNull(
    rootPath: string
  ): Promise<CapabilityProfile | null> {
    try {
      return await this.readCapabilityProfile(rootPath);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  private async writeJsonAsset(
    rootPath: string,
    fileName: string,
    value: unknown
  ): Promise<void> {
    let directory: AssetDirectory | null = null;
    let temporaryFile: TemporaryAsset | null = null;
    try {
      directory = await this.assetDirectory(rootPath, true);
      const destination = join(directory.path, fileName);
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = join(
          directory.path,
          `.${fileName}.${randomUUID()}.tmp`
        );
        try {
          const handle = await open(
            candidate,
            constants.O_WRONLY |
              constants.O_CREAT |
              constants.O_EXCL |
              constants.O_NOFOLLOW,
            0o600
          );
          temporaryFile = {
            path: candidate,
            handle,
            identity: null,
            closed: false
          };
          break;
        } catch (error) {
          if (!isNodeError(error) || error.code !== "EEXIST") {
            throw error;
          }
        }
      }
      if (temporaryFile === null) {
        throw unsafeAssetPath();
      }
      await assertTemporaryAssetIdentity(directory, temporaryFile);
      try {
        await temporaryFile.handle.writeFile(
          `${JSON.stringify(value, null, 2)}\n`,
          { encoding: "utf8" }
        );
      } finally {
        await closeTemporaryAsset(temporaryFile);
      }
      await assertTemporaryAssetIdentity(directory, temporaryFile);
      await rename(temporaryFile.path, destination);
      temporaryFile = null;
    } catch (error) {
      if (temporaryFile !== null && directory !== null) {
        await cleanupTemporaryAsset(directory, temporaryFile);
      }
      if (error instanceof ArchctxError) {
        throw error;
      }
      throw unsafeAssetPath();
    }
  }

  private async readJsonAsset<T>(rootPath: string, fileName: string): Promise<T> {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    let value: string;
    try {
      const directory = await this.assetDirectory(rootPath, false);
      const assetPath = join(directory.path, fileName);
      const inspected = await lstat(assetPath);
      if (inspected.isSymbolicLink() || !inspected.isFile()) {
        throw unsafeAssetPath();
      }
      handle = await open(assetPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const opened = await handle.stat();
      await assertDirectoryIdentity(directory);
      if (!opened.isFile() || !sameFile(inspected, opened)) {
        throw unsafeAssetPath();
      }
      value = await handle.readFile({ encoding: "utf8" });
    } catch (error) {
      if (error instanceof ArchctxError) {
        throw error;
      }
      if (isNodeError(error) && error.code === "ENOENT") {
        throw error;
      }
      throw unsafeAssetPath();
    } finally {
      await handle?.close().catch(() => undefined);
    }
    return JSON.parse(value) as T;
  }

  private async assetDirectory(
    rootPath: string,
    create: boolean
  ): Promise<AssetDirectory> {
    let canonicalRoot: string;
    try {
      canonicalRoot = await realpath(rootPath);
      const root = await lstat(canonicalRoot);
      if (!root.isDirectory()) {
        throw unsafeAssetPath();
      }
    } catch (error) {
      if (error instanceof ArchctxError) {
        throw error;
      }
      if (!create && isNodeError(error) && error.code === "ENOENT") {
        throw error;
      }
      throw unsafeAssetPath();
    }

    const directoryPath = join(canonicalRoot, ".archctx");
    if (create) {
      try {
        await mkdir(directoryPath, { mode: 0o700 });
      } catch (error) {
        if (!isNodeError(error) || error.code !== "EEXIST") {
          throw unsafeAssetPath();
        }
      }
    }

    try {
      const inspected = await lstat(directoryPath);
      if (inspected.isSymbolicLink() || !inspected.isDirectory()) {
        throw unsafeAssetPath();
      }
      const canonicalDirectory = await realpath(directoryPath);
      if (!contains(canonicalRoot, canonicalDirectory)) {
        throw unsafeAssetPath();
      }
      return { path: canonicalDirectory, inspected };
    } catch (error) {
      if (error instanceof ArchctxError) {
        throw error;
      }
      if (!create && isNodeError(error) && error.code === "ENOENT") {
        throw error;
      }
      throw unsafeAssetPath();
    }
  }
}

interface AssetDirectory {
  path: string;
  inspected: Stats;
}

interface TemporaryAsset {
  path: string;
  handle: FileHandle;
  identity: Stats | null;
  closed: boolean;
}

async function assertDirectoryIdentity(directory: AssetDirectory): Promise<void> {
  const current = await lstat(directory.path);
  if (
    current.isSymbolicLink() ||
    !current.isDirectory() ||
    !sameFile(directory.inspected, current)
  ) {
    throw unsafeAssetPath();
  }
}

async function assertTemporaryAssetIdentity(
  directory: AssetDirectory,
  temporaryFile: TemporaryAsset
): Promise<void> {
  const opened =
    temporaryFile.identity ?? (await temporaryFile.handle.stat());
  temporaryFile.identity = opened;
  if (!opened.isFile()) {
    throw unsafeAssetPath();
  }
  await assertDirectoryIdentity(directory);
  const inspected = await lstat(temporaryFile.path);
  if (
    inspected.isSymbolicLink() ||
    !inspected.isFile() ||
    !sameFile(opened, inspected)
  ) {
    throw unsafeAssetPath();
  }
  const canonicalTemporaryFile = await realpath(temporaryFile.path);
  if (
    canonicalTemporaryFile !== temporaryFile.path ||
    !contains(directory.path, canonicalTemporaryFile)
  ) {
    throw unsafeAssetPath();
  }
  const confirmed = await lstat(temporaryFile.path);
  if (
    confirmed.isSymbolicLink() ||
    !confirmed.isFile() ||
    !sameFile(opened, confirmed)
  ) {
    throw unsafeAssetPath();
  }
  await assertDirectoryIdentity(directory);
}

async function closeTemporaryAsset(temporaryFile: TemporaryAsset): Promise<void> {
  if (temporaryFile.closed) {
    return;
  }
  try {
    await temporaryFile.handle.close();
  } finally {
    temporaryFile.closed = true;
  }
}

async function cleanupTemporaryAsset(
  directory: AssetDirectory,
  temporaryFile: TemporaryAsset
): Promise<void> {
  if (temporaryFile.identity === null && !temporaryFile.closed) {
    try {
      temporaryFile.identity = await temporaryFile.handle.stat();
    } catch {
      // Without the opened file's identity, removing a mutable path is unsafe.
    }
  }
  await closeTemporaryAsset(temporaryFile).catch(() => undefined);
  if (temporaryFile.identity === null) {
    return;
  }
  try {
    await assertTemporaryAssetIdentity(directory, temporaryFile);
    await unlink(temporaryFile.path);
  } catch {
    // Leave an unverified path untouched rather than following a replacement.
  }
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function contains(root: string, candidate: string): boolean {
  const scoped = relative(root, candidate);
  return (
    scoped === "" ||
    (scoped !== ".." && !scoped.startsWith(`..${sep}`) && !isAbsolute(scoped))
  );
}

function unsafeAssetPath(): ArchctxError {
  return new ArchctxError("PATH_NOT_ALLOWED", "Asset path is not safe");
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
