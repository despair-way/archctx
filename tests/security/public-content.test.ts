import { execFile as execFileCallback } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

const execFile = promisify(execFileCallback);
const repositoryRoot = resolve(import.meta.dirname, "../..");
const generatedBundle = "plugins/archctx/mcp/archctx.mjs";
const blobModes = new Set(["100644", "100755", "120000"]);
const publicContentRules = [
  {
    name: "internal project identifier",
    pattern: new RegExp(["ai", "edu"].join("-"), "iu")
  },
  {
    name: "personal filesystem path",
    pattern: /(?:\/[Uu]sers\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Za-z]:\\[Uu]sers\\[A-Za-z0-9._-]+)/u
  },
  {
    name: "token-like credential",
    pattern:
      /\b(?:github_pat_[A-Za-z0-9_=-]{20,}|gh[pousr]_[A-Za-z0-9_=-]{20,}|glpat-[A-Za-z0-9_=-]{20,}|xox[bpa]-[A-Za-z0-9_=-]{20,}|sk-[A-Za-z0-9_=-]{20,}|AKIA[A-Z0-9]{16})\b/u
  },
  {
    name: "private key header",
    pattern: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/u
  }
];

describe("public repository content", () => {
  it("does not contain internal identifiers or credential material", async () => {
    await expect(scanTrackedText(repositoryRoot)).resolves.toEqual([]);
  });

  it("scans index blobs without reading the worktree or following symlinks", async () => {
    const temporaryDirectory = await createTemporaryDirectory(
      join(tmpdir(), "archctx-public-content-")
    );
    const repository = join(temporaryDirectory, "repository");
    const linkedTarget = join(temporaryDirectory, "linked-target.txt");
    const token = ["gh", "p_", "ABCDEFGHIJKLMNOPQRST"].join("");
    const awsKey = ["AK", "IA", "ABCDEFGHIJKLMNOP"].join("");

    try {
      await mkdir(repository);
      await runGit(repository, ["init", "--quiet"]);
      await writeFile(join(repository, "staged-token.txt"), token, "utf8");
      await writeFile(join(repository, "aws.txt"), awsKey, "utf8");
      await writeFile(
        join(repository, "paths.txt"),
        ["/", "home", "/", "person"].join("") +
          "\n" +
          ["C:", "\\", "Users", "\\", "person"].join(""),
        "utf8"
      );
      await writeFile(linkedTarget, token, "utf8");
      await symlink(linkedTarget, join(repository, "linked.txt"));
      await runGit(repository, ["add", "."]);
      const tree = (await runGitOutput(repository, ["write-tree"])).trim();
      const gitlink = (
        await runGitOutput(repository, [
          "-c",
          "user.name=Archctx Test",
          "-c",
          "user.email=archctx@example.test",
          "commit-tree",
          tree,
          "-m",
          "gitlink"
        ])
      ).trim();
      await runGit(repository, [
        "update-index",
        "--add",
        "--cacheinfo",
        "160000",
        gitlink,
        "submodule"
      ]);
      await writeFile(join(repository, "staged-token.txt"), "benign worktree text", "utf8");

      await expect(scanTrackedText(repository)).resolves.toEqual([
        "personal filesystem path: paths.txt",
        "token-like credential: aws.txt",
        "token-like credential: staged-token.txt"
      ]);
    } finally {
      await removeTemporaryDirectory(temporaryDirectory);
    }
  });
});

async function scanTrackedText(rootPath: string): Promise<string[]> {
  const { stdout } = await execFile("git", ["ls-files", "-s", "-z"], {
    cwd: rootPath,
    encoding: "buffer"
  });
  const entries = stdout
    .toString("utf8")
    .split("\0")
    .flatMap(entry => {
      const match = entry.match(/^(\d+) ([a-f\d]+) \d+\t([\s\S]+)$/u);
      return match === null
        ? []
        : [{ mode: match[1]!, objectId: match[2]!, path: match[3]! }];
    });
  const violations: string[] = [];

  for (const entry of entries) {
    if (entry.path === generatedBundle || !blobModes.has(entry.mode)) {
      continue;
    }
    const { stdout: content } = await execFile(
      "git",
      ["cat-file", "blob", entry.objectId],
      { cwd: rootPath, encoding: "buffer" }
    );
    if (content.includes(0)) {
      continue;
    }
    const text = content.toString("utf8");
    for (const rule of publicContentRules) {
      if (rule.pattern.test(text)) {
        violations.push(`${rule.name}: ${entry.path}`);
      }
    }
  }

  return violations.sort();
}

async function runGit(rootPath: string, args: readonly string[]): Promise<void> {
  await execFile("git", args, { cwd: rootPath });
}

async function runGitOutput(rootPath: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFile("git", args, { cwd: rootPath });
  return stdout.toString();
}
