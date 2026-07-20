import { describe, expect, it } from "vitest";
import type { IndexOutcome, RepositoryStatus } from "../../src/core/index/index-service.js";
import { createCli } from "../../src/cli/program.js";

describe("Archctx CLI", () => {
  it.each([
    {
      args: ["index", "/work/notification-service", "--json"],
      expected: indexOutcome()
    },
    {
      args: ["update", "/work/notification-service", "--json"],
      expected: indexOutcome()
    },
    {
      args: ["status", "/work/notification-service", "--json"],
      expected: repositoryStatus()
    },
    {
      args: ["list", "--json"],
      expected: [repositoryRecord()]
    }
  ])("writes one JSON value for $args", async ({ args, expected }) => {
    const output = new MemoryOutput();
    const program = createCli({
      indexService: new FakeIndexService(),
      registry: { list: () => [repositoryRecord()] },
      stdout: output,
      stderr: new MemoryOutput()
    });

    await program.parseAsync(args, { from: "user" });

    expect(output.writes).toHaveLength(1);
    expect(JSON.parse(output.writes[0] ?? "")).toEqual(expected);
  });

  it("prints concise human indexing output without a Git remote", async () => {
    const output = new MemoryOutput();
    const program = createCli({
      indexService: new FakeIndexService(),
      registry: { list: () => [repositoryRecord()] },
      stdout: output,
      stderr: new MemoryOutput()
    });

    await program.parseAsync(["index", "/work/notification-service"], { from: "user" });

    expect(output.text).toContain("/work/notification-service");
    expect(output.text).toContain("abc123");
    expect(output.text).toContain("notification-service");
    expect(output.text).toContain("stale: false");
    expect(output.text).not.toContain("example.com");
    expect(output.text).not.toContain("secret-token");
  });
});

class MemoryOutput {
  readonly writes: string[] = [];

  write(value: string): void {
    this.writes.push(value);
  }

  get text(): string {
    return this.writes.join("");
  }
}

class FakeIndexService {
  async index(_path: string): Promise<IndexOutcome> {
    return indexOutcome();
  }

  async status(_path: string): Promise<RepositoryStatus> {
    return repositoryStatus();
  }
}

function repositoryRecord() {
  return {
    repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    rootPath: "/work/notification-service",
    remote: "https://secret-token@example.com/acme/notification-service.git",
    branch: "main",
    indexedCommit: "abc123",
    graphProjectName: "notification-service",
    graphAssetPath: "/work/notification-service/.codebase-memory/graph.db.zst",
    graphBackend: "codebase-memory-mcp",
    graphBackendVersion: "0.6.1",
    indexedAt: "2026-07-16T12:00:00.000Z",
    updatedAt: "2026-07-16T12:00:00.000Z"
  };
}

function indexOutcome(): IndexOutcome {
  return {
    ...repositoryRecord(),
    stale: false,
    snapshot: {
      schemaVersion: 1,
      repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      commit: "abc123",
      graphProjectName: "notification-service",
      generatedAt: "2026-07-16T12:00:00.000Z",
      architecture: { modules: ["grading"] }
    }
  };
}

function repositoryStatus(): RepositoryStatus {
  return {
    repositoryId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    rootPath: "/work/notification-service",
    currentCommit: "abc123",
    indexedCommit: "abc123",
    graphProjectName: "notification-service",
    indexed: true,
    stale: false
  };
}
