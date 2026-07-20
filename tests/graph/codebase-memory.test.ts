import { describe, expect, it } from "vitest";

import { ArchctxError } from "../../src/core/errors.js";
import { CodebaseMemoryBackend } from "../../src/core/graph/codebase-memory.js";
import { FakeCommandRunner } from "../helpers/fake-command-runner.js";

describe("CodebaseMemoryBackend", () => {
  it("indexes a repository through the CLI protocol", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout:
          'level=info msg=indexed\n{"project":"service","graph_asset_path":"/work/service/.codebase-memory/graph.db.zst"}\n'
      }
    ]);
    const backend = new CodebaseMemoryBackend(runner, "codebase-memory-mcp");

    await expect(backend.indexRepository("/work/service")).resolves.toEqual({
      projectName: "service",
      graphAssetPath: "/work/service/.codebase-memory/graph.db.zst",
      raw: {
        project: "service",
        graph_asset_path: "/work/service/.codebase-memory/graph.db.zst"
      }
    });

    expect(runner.calls[0]).toEqual({
      command: "codebase-memory-mcp",
      args: [
        "cli",
        "index_repository",
        "--repo-path",
        "/work/service",
        "--persistence",
        "true"
      ],
      options: {
        timeoutMs: 900_000,
        maxOutputBytes: 32 * 1024 * 1024
      }
    });
  });

  it("derives the graph asset path when the engine omits it", async () => {
    const runner = new FakeCommandRunner([
      { stdout: '{"project_name":"service"}\n' }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    const result = await backend.indexRepository("/work/service");

    expect(result.graphAssetPath).toBe(
      "/work/service/.codebase-memory/graph.db.zst"
    );
  });

  it("returns a graph-derived project snapshot", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout:
          '{"project":"service","languages":["Java"],"entry_points":["Application"]}\n'
      }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(backend.getProjectSnapshot("service")).resolves.toEqual({
      projectName: "service",
      architecture: {
        project: "service",
        languages: ["Java"],
        entry_points: ["Application"]
      }
    });

    expect(runner.calls[0]?.args).toEqual([
      "cli",
      "get_architecture",
      "--project",
      "service"
    ]);
  });

  it("maps malformed output to a stable graph error", async () => {
    const runner = new FakeCommandRunner([{ stdout: "not-json\n" }]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(backend.indexRepository("/work/service")).rejects.toMatchObject({
      code: "GRAPH_RESPONSE_INVALID"
    });
  });

  it("rejects an index response when the requested graph artifact was not persisted", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout:
          '{"project":"service","artifact_present":false,"status":"indexed"}\n'
      }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(backend.indexRepository("/work/service")).rejects.toMatchObject({
      code: "GRAPH_RESPONSE_INVALID",
      message: "Graph backend did not persist the requested repository artifact"
    });
  });

  it("maps an unavailable executable to a stable graph error", async () => {
    const runner = new FakeCommandRunner([
      { error: new ArchctxError("COMMAND_FAILED", "spawn failed") }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(backend.indexRepository("/work/service")).rejects.toMatchObject({
      code: "GRAPH_BACKEND_UNAVAILABLE"
    });
  });

  it("distinguishes a failed Graph tool from an unavailable executable", async () => {
    const runner = new FakeCommandRunner([
      {
        exitCode: 1,
        stderr: "level=error msg=index_failed reason=worker_exited\n"
      }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(backend.indexRepository("/work/service")).rejects.toMatchObject({
      code: "GRAPH_BACKEND_FAILED",
      details: {
        tool: "index_repository",
        exitCode: 1,
        stderr: "level=error msg=index_failed reason=worker_exited"
      }
    });
  });

  it("bounds Graph stderr details while preserving the final failure", async () => {
    const runner = new FakeCommandRunner([
      {
        exitCode: 1,
        stderr: `${"x".repeat(2_500)}final-error\n`
      }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    const error = await backend
      .indexRepository("/work/service")
      .catch((cause: unknown) => cause as ArchctxError);

    expect(error).toMatchObject({ code: "GRAPH_BACKEND_FAILED" });
    expect(error.details.stderr).toHaveLength(2_000);
    expect(error.details.stderr).toMatch(/final-error$/u);
  });

  it("reads the backend version", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "codebase-memory-mcp 0.6.1\n" }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(backend.getVersion()).resolves.toBe("0.6.1");
    expect(runner.calls[0]?.args).toEqual(["--version"]);
  });

  it("bounds version, query, and indexing subprocesses", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "codebase-memory-mcp 0.6.1\n" },
      { stdout: '{"project":"service","languages":["Java"]}\n' },
      { stdout: '{"project":"service"}\n' }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await backend.getVersion();
    await backend.getProjectSnapshot("service");
    await backend.indexRepository("/work/service");

    expect(runner.calls.map(call => call.options)).toEqual([
      { timeoutMs: 10_000, maxOutputBytes: 32 * 1024 * 1024 },
      { timeoutMs: 120_000, maxOutputBytes: 32 * 1024 * 1024 },
      { timeoutMs: 900_000, maxOutputBytes: 32 * 1024 * 1024 }
    ]);
  });

  it("normalizes structural and semantic graph candidates", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: [
          "level=info msg=vector_search.done candidates=2",
          JSON.stringify({
            total: 40,
            results: [
              {
                name: "submit",
                qualified_name: "EssayController.submit",
                label: "Method",
                file_path: "src/EssayController.java",
                is_entry_point: true
              },
              {
                name: "EssayRequest",
                qualified_name: "EssayRequest",
                label: "Class",
                file_path: "src/EssayRequest.java",
                is_entry_point: false
              }
            ],
            semantic_results: [
              {
                name: "submit",
                qualified_name: "EssayController.submit",
                label: "Method",
                file_path: "src/EssayController.java",
                score: 0.91
              },
              {
                name: "notify",
                qualified_name: "GradingNotifier.notify",
                label: "Method",
                file_path: "src/GradingNotifier.java",
                score: 0.76
              }
            ]
          })
        ].join("\n")
      }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(
      backend.searchGraph("service", "作文 批改", ["作文", "批改"], 3)
    ).resolves.toEqual({
      projectName: "service",
      total: 40,
      candidates: [
        {
          name: "submit",
          qualifiedName: "EssayController.submit",
          label: "Method",
          filePath: "src/EssayController.java",
          score: 0.91,
          entryPoint: true,
          source: "semantic"
        },
        {
          name: "EssayRequest",
          qualifiedName: "EssayRequest",
          label: "Class",
          filePath: "src/EssayRequest.java",
          score: null,
          entryPoint: false,
          source: "structural"
        },
        {
          name: "notify",
          qualifiedName: "GradingNotifier.notify",
          label: "Method",
          filePath: "src/GradingNotifier.java",
          score: 0.76,
          entryPoint: false,
          source: "semantic"
        }
      ]
    });
    expect(runner.calls[0]?.args).toEqual([
      "cli",
      "search_graph",
      "--project",
      "service",
      "--query",
      "作文 批改",
      "--semantic-query",
      "作文",
      "--semantic-query",
      "批改",
      "--limit",
      "3"
    ]);
  });

  it("traces call paths and reads bounded code snippets", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: JSON.stringify({
          paths: [{ nodes: ["EssayController.submit", "EssayService.grade"] }]
        })
      },
      {
        stdout: JSON.stringify({
          qualified_name: "EssayController.submit",
          code: "public void submit() {}"
        })
      }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(
      backend.tracePath("service", "EssayController.submit", {
        direction: "callees",
        depth: 4
      })
    ).resolves.toEqual({
      projectName: "service",
      functionName: "EssayController.submit",
      direction: "callees",
      depth: 4,
      paths: [{ nodes: ["EssayController.submit", "EssayService.grade"] }]
    });
    await expect(
      backend.getCodeSnippet("service", "EssayController.submit", true)
    ).resolves.toEqual({
      projectName: "service",
      qualifiedName: "EssayController.submit",
      snippet: {
        qualified_name: "EssayController.submit",
        code: "public void submit() {}"
      }
    });
    expect(runner.calls.map(call => call.args)).toEqual([
      [
        "cli",
        "trace_path",
        "--function-name",
        "EssayController.submit",
        "--project",
        "service",
        "--direction",
        "callees",
        "--depth",
        "4"
      ],
      [
        "cli",
        "get_code_snippet",
        "--qualified-name",
        "EssayController.submit",
        "--project",
        "service",
        "--include-neighbors",
        "true"
      ]
    ]);
  });

  it("treats an existing function with no returned relationships as an empty trace", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: JSON.stringify({
          function: "EssayController.submitEssay",
          direction: "callees"
        })
      }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(
      backend.tracePath("service", "EssayController.submitEssay", {
        direction: "callees",
        depth: 3
      })
    ).resolves.toEqual({
      projectName: "service",
      functionName: "EssayController.submitEssay",
      direction: "callees",
      depth: 3,
      paths: []
    });
  });

  it("rejects malformed graph search shapes", async () => {
    const runner = new FakeCommandRunner([
      { stdout: '{"total":1,"results":"not-an-array"}' }
    ]);
    const backend = new CodebaseMemoryBackend(runner);

    await expect(
      backend.searchGraph("service", "grading", ["grading"], 5)
    ).rejects.toMatchObject({ code: "GRAPH_RESPONSE_INVALID" });
  });
});
