import { realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  classifyGitRemote,
  resolveGitRepository,
  sanitizeGitRemote
} from "../../src/core/repository/git-repository.js";
import { NodeCommandRunner } from "../../src/core/process/command-runner.js";
import { FakeCommandRunner } from "../helpers/fake-command-runner.js";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

describe("sanitizeGitRemote", () => {
  it("removes credentials from HTTPS remotes", () => {
    expect(
      sanitizeGitRemote("https://token:secret@example.com/acme/service.git")
    ).toBe("https://example.com/acme/service.git");
  });

  it("removes URL credentials, queries, and fragments", () => {
    expect(
      sanitizeGitRemote(
        "https://token:secret@example.com/acme/service.git?access_token=value#private"
      )
    ).toBe("https://example.com/acme/service.git");
  });

  it("removes users from SCP-style SSH remotes", () => {
    expect(sanitizeGitRemote("git@example.com:acme/service.git")).toBe(
      "example.com:acme/service.git"
    );
  });

  it("removes a user from an SCP-style SSH remote", () => {
    expect(sanitizeGitRemote("token@example.com:acme/service.git")).toBe(
      "example.com:acme/service.git"
    );
  });

  it("accepts a bracketed IPv6 literal in an SCP-style SSH remote", () => {
    expect(sanitizeGitRemote("git@[2001:db8::1]:acme/service.git")).toBe(
      "[2001:db8::1]:acme/service.git"
    );
  });

  it("rejects arbitrary bracketed SCP hosts", () => {
    expect(sanitizeGitRemote("git@[not-an-ip]:acme/service.git")).toBeNull();
  });

  it("rejects password-like fallback syntax", () => {
    expect(sanitizeGitRemote("token:secret@example.com/repo.git")).toBeNull();
  });

  it("rejects fallback values containing whitespace or control characters", () => {
    expect(sanitizeGitRemote("example.com:acme/service.git ")).toBeNull();
    expect(sanitizeGitRemote("example.com:acme\u0000service.git")).toBeNull();
    expect(sanitizeGitRemote("example.com:acme\u0085service.git")).toBeNull();
  });

  it("preserves credential-free local paths", () => {
    expect(sanitizeGitRemote("../repositories/service")).toBe(
      "../repositories/service"
    );
  });

  it("returns null for empty remotes", () => {
    expect(sanitizeGitRemote("   ")).toBeNull();
  });
});

describe("classifyGitRemote", () => {
  it.each([
    ["C:repo.git", "win32"],
    ["C:/repo.git", "win32"],
    ["C:\\repo.git", "win32"],
    ["C://repo.git", "win32"],
    ["C:///repo.git", "win32"],
    ["\\\\server\\share\\repo.git", "linux"],
    ["file:///C:/repo.git", "linux"]
  ] as const)("classifies local remote %s on %s", (remote, platform) => {
    expect(classifyGitRemote(remote, platform)).toBe("local");
  });

  it.each([
    ["git@x:repo.git", "win32"],
    ["C:repo.git", "linux"],
    ["C:/repo.git", "linux"],
    ["C:\\repo.git", "linux"],
    ["C://repo.git", "linux"],
    ["C:///repo.git", "linux"],
    ["x:repo.git", "linux"],
    ["git@example.com:acme/repo.git", "win32"],
    ["ssh://x/repo.git", "win32"]
  ] as const)("classifies network remote %s on %s", (remote, platform) => {
    expect(classifyGitRemote(remote, platform)).toBe("network");
  });
});

describe("resolveGitRepository", () => {
  it("canonicalizes a symlinked repository path", async () => {
    const temporaryDirectory = await createTemporaryDirectory(
      join(tmpdir(), "archctx-git-repository-")
    );
    const repository = join(temporaryDirectory, "repository");
    const alias = join(temporaryDirectory, "alias");
    const runner = new NodeCommandRunner();

    try {
      await runGit(runner, ["init", repository]);
      await runGit(runner, [
        "-C",
        repository,
        "-c",
        "user.name=Archctx Test",
        "-c",
        "user.email=test@archctx.dev",
        "commit",
        "--allow-empty",
        "-m",
        "initial"
      ]);
      await symlink(repository, alias, "dir");

      const identity = await resolveGitRepository(alias, runner);

      expect(identity.rootPath).toBe(await realpath(repository));
      expect(identity.gitRootPath).toBe(await realpath(repository));
      expect(identity.projectRelativePath).toBe(".");
    } finally {
      await removeTemporaryDirectory(temporaryDirectory);
    }
  });

  it("returns an exact standalone repository identity", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "/work/service\n" },
      { stdout: "main\n" },
      { stdout: "abc123\n" },
      { stdout: "https://token@example.com/acme/service.git\n" }
    ]);

    await expect(
      resolveGitRepository("/work/service", runner)
    ).resolves.toEqual({
      rootPath: "/work/service",
      gitRootPath: "/work/service",
      projectRelativePath: ".",
      branch: "main",
      commit: "abc123",
      remote: "https://example.com/acme/service.git",
      remoteKind: "network"
    });

    expect(runner.calls.map(({ args }) => args)).toEqual([
      ["-C", "/work/service", "rev-parse", "--show-toplevel"],
      ["-C", "/work/service", "branch", "--show-current"],
      ["-C", "/work/service", "rev-parse", "HEAD"],
      ["-C", "/work/service", "remote", "get-url", "origin"]
    ]);
  });

  it("keeps an exact project scope inside its owning Git working tree", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "/work/monorepo\n" },
      { stdout: "main\n" },
      { stdout: "abc123\n" },
      { stdout: "https://example.com/acme/platform.git\n" }
    ]);

    await expect(
      resolveGitRepository("/work/monorepo/services/notification", runner)
    ).resolves.toEqual({
      rootPath: "/work/monorepo/services/notification",
      gitRootPath: "/work/monorepo",
      projectRelativePath: "services/notification",
      branch: "main",
      commit: "abc123",
      remote: "https://example.com/acme/platform.git",
      remoteKind: "network"
    });

    expect(runner.calls.map(({ args }) => args)).toEqual([
      [
        "-C",
        "/work/monorepo/services/notification",
        "rev-parse",
        "--show-toplevel"
      ],
      ["-C", "/work/monorepo", "branch", "--show-current"],
      ["-C", "/work/monorepo", "rev-parse", "HEAD"],
      ["-C", "/work/monorepo", "remote", "get-url", "origin"]
    ]);
  });

  it("preserves SCP network kind after sanitizing a one-character host", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "/work/service\n" },
      { stdout: "main\n" },
      { stdout: "abc123\n" },
      { stdout: "git@x:acme/service.git\n" }
    ]);

    await expect(resolveGitRepository("/work/service", runner)).resolves.toMatchObject({
      remote: "x:acme/service.git",
      remoteKind: "network"
    });
  });

  it("allows repositories without an origin remote", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "/work/service\n" },
      { stdout: "main\n" },
      { stdout: "abc123\n" },
      { exitCode: 2, stderr: "No such remote 'origin'" }
    ]);

    await expect(resolveGitRepository("/work/service", runner)).resolves.toEqual({
      rootPath: "/work/service",
      gitRootPath: "/work/service",
      projectRelativePath: ".",
      branch: "main",
      commit: "abc123",
      remote: null,
      remoteKind: null
    });
  });
});

async function runGit(
  runner: NodeCommandRunner,
  args: readonly string[]
): Promise<void> {
  const result = await runner.run("git", args);
  expect(result.exitCode).toBe(0);
}
