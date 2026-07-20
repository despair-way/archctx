import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssetStore } from "../../src/core/assets/asset-store.js";
import {
  computeRepositoryId,
  type ArchctxManifest,
  type ProjectSnapshot
} from "../../src/core/assets/models.js";
import { classifyGitRemote } from "../../src/core/repository/git-repository.js";
import { createTemporaryDirectory, removeTemporaryDirectory } from "../helpers/temporary-directory.js";

const assetWriteFailure = vi.hoisted(() => ({ enabled: false }));

vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async open(...args: unknown[]) {
      const handle = await Reflect.apply(actual.open, actual, args);
      if (assetWriteFailure.enabled && isManifestTemporaryPath(args[0])) {
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async (...writeArgs: unknown[]) => {
          await Reflect.apply(write, handle, writeArgs);
          throw new Error("ASSET_WRITE_FAILURE_SENTINEL");
        };
      }
      return handle;
    },
    async writeFile(...args: unknown[]) {
      const result = await Reflect.apply(actual.writeFile, actual, args);
      if (assetWriteFailure.enabled && isManifestTemporaryPath(args[0])) {
        throw new Error("ASSET_WRITE_FAILURE_SENTINEL");
      }
      return result;
    }
  };
});

describe("AssetStore", () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    assetWriteFailure.enabled = false;
    await Promise.all(temporaryDirectories.splice(0).map(removeTemporaryDirectory));
  });

  it("writes pretty-printed manifest and graph-derived snapshot assets atomically", async () => {
    const rootPath = await createTemporaryDirectory(join(tmpdir(), "archctx-assets-"));
    temporaryDirectories.push(rootPath);
    const store = new AssetStore();
    const repositoryId = computeRepositoryId(
      "https://example.com/acme/notification-service.git",
      rootPath
    );
    const manifest: ArchctxManifest = {
      schemaVersion: 1,
      repository: {
        repositoryId,
        rootPath,
        remote: "https://example.com/acme/notification-service.git",
        branch: "main",
        commit: "abc123"
      },
      graph: {
        backend: "codebase-memory-mcp",
        backendVersion: "0.6.1",
        projectName: "notification-service",
        assetPath: join(rootPath, ".codebase-memory", "graph.db.zst")
      },
      indexedAt: "2026-07-16T12:00:00.000Z"
    };
    const snapshot: ProjectSnapshot = {
      schemaVersion: 1,
      repositoryId,
      commit: "abc123",
      graphProjectName: "notification-service",
      generatedAt: "2026-07-16T12:00:00.000Z",
      architecture: {
        modules: ["grading", "student"]
      }
    };

    await store.writeManifest(rootPath, manifest);
    await store.writeSnapshot(rootPath, snapshot);

    const assetDirectory = join(rootPath, ".archctx");
    const manifestText = await readFile(join(assetDirectory, "manifest.json"), "utf8");
    const snapshotText = await readFile(
      join(assetDirectory, "project-snapshot.json"),
      "utf8"
    );

    expect(manifestText).toBe(`${JSON.stringify(manifest, null, 2)}\n`);
    expect(snapshotText).toBe(`${JSON.stringify(snapshot, null, 2)}\n`);
    expect(JSON.parse(manifestText)).toEqual(manifest);
    expect(JSON.parse(snapshotText)).toEqual(snapshot);
    expect(await readdir(assetDirectory)).toEqual([
      "manifest.json",
      "project-snapshot.json"
    ]);
  });

  it("rejects a symlinked asset directory without reading an outside snapshot", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-assets-"));
    temporaryDirectories.push(base);
    const rootPath = join(base, "repository");
    const outside = join(base, "outside");
    const outsideSnapshot = join(outside, "project-snapshot.json");
    const sentinel = '{"outside":"ASSET_READ_SENTINEL"}\n';
    await Promise.all([mkdir(rootPath), mkdir(outside)]);
    await writeFile(outsideSnapshot, sentinel, "utf8");
    await symlink(outside, join(rootPath, ".archctx"), "dir");

    const store = new AssetStore();

    await expect(store.readSnapshot(rootPath)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      message: "Asset path is not safe",
      details: {}
    });
    await expect(readFile(outsideSnapshot, "utf8")).resolves.toBe(sentinel);
  });

  it("rejects a symlinked asset file without reading an outside snapshot", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-assets-"));
    temporaryDirectories.push(base);
    const rootPath = join(base, "repository");
    const assetDirectory = join(rootPath, ".archctx");
    const outsideSnapshot = join(base, "outside-snapshot.json");
    const sentinel = '{"outside":"ASSET_FILE_SENTINEL"}\n';
    await mkdir(assetDirectory, { recursive: true });
    await writeFile(outsideSnapshot, sentinel, "utf8");
    await symlink(
      outsideSnapshot,
      join(assetDirectory, "project-snapshot.json"),
      "file"
    );

    const store = new AssetStore();

    await expect(store.readSnapshot(rootPath)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      message: "Asset path is not safe",
      details: {}
    });
    await expect(readFile(outsideSnapshot, "utf8")).resolves.toBe(sentinel);
  });

  it("rejects non-directory asset storage with a sanitized error", async () => {
    const rootPath = await createTemporaryDirectory(join(tmpdir(), "archctx-assets-"));
    temporaryDirectories.push(rootPath);
    const assetPath = join(rootPath, ".archctx");
    await writeFile(assetPath, "ASSET_DIRECTORY_SENTINEL", "utf8");

    await expect(
      new AssetStore().writeManifest(rootPath, manifest(rootPath))
    ).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      message: "Asset path is not safe",
      details: {}
    });
  });

  it("rejects non-regular asset files", async () => {
    const rootPath = await createTemporaryDirectory(join(tmpdir(), "archctx-assets-"));
    temporaryDirectories.push(rootPath);
    await mkdir(join(rootPath, ".archctx", "project-snapshot.json"), {
      recursive: true
    });

    await expect(new AssetStore().readSnapshot(rootPath)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      message: "Asset path is not safe",
      details: {}
    });
  });

  it("rejects a symlinked asset directory without overwriting outside files", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-assets-"));
    temporaryDirectories.push(base);
    const rootPath = join(base, "repository");
    const outside = join(base, "outside");
    const outsideManifest = join(outside, "manifest.json");
    const sentinel = "ASSET_WRITE_SENTINEL\n";
    await Promise.all([mkdir(rootPath), mkdir(outside)]);
    await writeFile(outsideManifest, sentinel, "utf8");
    await symlink(outside, join(rootPath, ".archctx"), "dir");

    await expect(
      new AssetStore().writeManifest(rootPath, manifest(rootPath))
    ).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      message: "Asset path is not safe",
      details: {}
    });
    await expect(readFile(outsideManifest, "utf8")).resolves.toBe(sentinel);
  });

  it("does not follow a pre-existing predictable temporary-file symlink", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-assets-"));
    temporaryDirectories.push(base);
    const rootPath = join(base, "repository");
    const assetDirectory = join(rootPath, ".archctx");
    const outsideFile = join(base, "outside-sentinel.txt");
    const sentinel = "ASSET_TEMP_SENTINEL\n";
    await mkdir(assetDirectory, { recursive: true });
    await writeFile(outsideFile, sentinel, "utf8");
    await symlink(outsideFile, join(assetDirectory, "manifest.json.tmp"), "file");
    const value = manifest(rootPath);

    await new AssetStore().writeManifest(rootPath, value);

    await expect(readFile(outsideFile, "utf8")).resolves.toBe(sentinel);
    await expect(
      readFile(join(assetDirectory, "manifest.json"), "utf8")
    ).resolves.toBe(`${JSON.stringify(value, null, 2)}\n`);
  });

  it("removes an exclusively created temporary file when writing fails", async () => {
    const rootPath = await createTemporaryDirectory(join(tmpdir(), "archctx-assets-"));
    temporaryDirectories.push(rootPath);
    assetWriteFailure.enabled = true;

    await expect(
      new AssetStore().writeManifest(rootPath, manifest(rootPath))
    ).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      message: "Asset path is not safe",
      details: {}
    });
    assetWriteFailure.enabled = false;

    await expect(readdir(join(rootPath, ".archctx"))).resolves.toEqual([]);
  });

  it("computes stable repository IDs from a sanitized remote or canonical root", () => {
    expect(
      computeRepositoryId("https://example.com/acme/service.git", "/work/one")
    ).toMatch(/^[a-f0-9]{24}$/u);
    expect(
      computeRepositoryId("https://example.com/acme/service.git", "/work/two")
    ).toBe(computeRepositoryId("https://example.com/acme/service.git", "/work/one"));
    expect(computeRepositoryId(null, "/work/service")).toBe(
      computeRepositoryId(null, "/work/service")
    );
    expect(computeRepositoryId(null, "/work/other")).not.toBe(
      computeRepositoryId(null, "/work/service")
    );
    expect(
      computeRepositoryId(
        "https://example.com/acme/platform.git",
        "/work/monorepo/services/a",
        "services/a"
      )
    ).not.toBe(
      computeRepositoryId(
        "https://example.com/acme/platform.git",
        "/work/monorepo/services/b",
        "services/b"
      )
    );
    expect(
      computeRepositoryId(
        "https://example.com/acme/service.git",
        "/work/service",
        "."
      )
    ).toBe(computeRepositoryId("https://example.com/acme/service.git", "/work/service"));
  });

  it.each([
    "../shared/origin.git",
    "file:///srv/git/shared-origin.git"
  ])("scopes the same local remote %s to each canonical repository root", remote => {
    expect(computeRepositoryId(remote, "/work/one/service")).not.toBe(
      computeRepositoryId(remote, "/work/two/service")
    );
  });

  it.each([
    ["C:repo.git", "win32"],
    ["C:/repo.git", "win32"],
    ["C:\\repo.git", "win32"],
    ["C://repo.git", "win32"],
    ["C:///repo.git", "win32"],
    ["\\\\server\\share\\repo.git", "linux"],
    ["file:///C:/repo.git", "linux"]
  ] as const)(
    "scopes platform-local remote %s on %s to each canonical root",
    (remote, platform) => {
      const remoteKind = classifyGitRemote(remote, platform);
      expect(computeRepositoryId(remote, "/work/one/service", ".", remoteKind)).not.toBe(
        computeRepositoryId(remote, "/work/two/service", ".", remoteKind)
      );
    }
  );

  it("frames remote identity separately from exact project scope", () => {
    const remoteWithDelimiter = computeRepositoryId(
      "example.com:repo.git#services/api",
      "/work/one/service",
      ".",
      "network"
    );
    const scopedProject = computeRepositoryId(
      "example.com:repo.git",
      "/work/two/service",
      "services/api",
      "network"
    );

    expect(remoteWithDelimiter).toMatch(/^[a-f0-9]{24}$/u);
    expect(scopedProject).toMatch(/^[a-f0-9]{24}$/u);
    expect(remoteWithDelimiter).not.toBe(scopedProject);
  });

  it.each([
    "C:repo.git",
    "C:/repo.git",
    "C:\\repo.git",
    "C://repo.git",
    "C:///repo.git"
  ])(
    "keeps POSIX SCP-like network identity %s stable across roots",
    remote => {
      const remoteKind = classifyGitRemote(remote, "linux");

      expect(remoteKind).toBe("network");
      expect(computeRepositoryId(remote, "/work/one/service", ".", remoteKind)).toBe(
        computeRepositoryId(remote, "/work/two/service", ".", remoteKind)
      );
    }
  );

  it.each([
    [
      "https://token:secret@example.com/acme/service.git?access_token=value",
      "https://example.com/acme/service.git"
    ],
    ["git@example.com:acme/service.git", "example.com:acme/service.git"]
  ])(
    "keeps sanitized network clone identity %s stable across repository roots",
    (remote, sanitizedRemote) => {
      expect(computeRepositoryId(remote, "/work/one/service")).toBe(
        computeRepositoryId(sanitizedRemote, "/work/two/service")
      );
    }
  );
});

function isManifestTemporaryPath(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.includes(".manifest.json.") &&
    value.endsWith(".tmp")
  );
}

function manifest(rootPath: string): ArchctxManifest {
  return {
    schemaVersion: 1,
    repository: {
      repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      rootPath,
      remote: null,
      branch: "main",
      commit: "abc123"
    },
    graph: {
      backend: "codebase-memory-mcp",
      backendVersion: "0.9.0",
      projectName: "service",
      assetPath: join(rootPath, ".codebase-memory", "graph.db.zst")
    },
    indexedAt: "2026-07-20T12:00:00.000Z"
  };
}
