import { describe, expect, it } from "vitest";
import { verifyClaudeRecords } from "../../scripts/verify-claude-transcript.mjs";

function toolUse(name: string, input: Record<string, unknown> = {}) {
  return {
    type: "assistant",
    message: {
      content: [{ type: "tool_use", name, input }]
    }
  };
}

describe("Claude transcript verifier", () => {
  it("accepts an Archctx Skill followed by ordered Graph acquisition", () => {
    const result = verifyClaudeRecords([
      toolUse("Skill", { skill: "archctx:resolve" }),
      {
        type: "assistant",
        attributionMcpTool: "resolve_requirement",
        message: { content: [] }
      },
      toolUse("mcp__plugin_archctx_archctx__get_context_pack")
    ]);

    expect(result).toMatchObject({
      mode: "required",
      skill: "archctx:resolve",
      resolveRequirementIndex: 1,
      getContextPackIndex: 2
    });
  });

  it("rejects filesystem discovery before the context pack", () => {
    expect(() =>
      verifyClaudeRecords([
        toolUse("Skill", { skill: "archctx:resolve" }),
        toolUse("Bash", { command: "grep -r interface .." }),
        { type: "assistant", attributionMcpTool: "resolve_requirement" },
        { type: "assistant", attributionMcpTool: "get_context_pack" }
      ])
    ).toThrow(/Bash.*before get_context_pack/u);
  });

  it("rejects a missing context pack after a successful resolution", () => {
    expect(() =>
      verifyClaudeRecords([
        toolUse("Skill", { skill: "archctx:resolve" }),
        { type: "assistant", attributionMcpTool: "resolve_requirement" }
      ])
    ).toThrow(/get_context_pack was not called/u);
  });

  it("accepts a clean session when Archctx must remain absent", () => {
    expect(
      verifyClaudeRecords([toolUse("Read", { file_path: "README.md" })], {
        expectAbsent: true
      })
    ).toMatchObject({ mode: "absent", skill: "archctx:resolve" });
  });

  it("rejects Archctx activity in absence mode", () => {
    expect(() =>
      verifyClaudeRecords(
        [toolUse("Skill", { skill: "archctx:resolve" })],
        { expectAbsent: true }
      )
    ).toThrow(/Archctx activity was found/u);
  });
});
