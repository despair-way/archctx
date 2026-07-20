import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const DEFAULT_SKILL = "archctx:resolve";
const FORBIDDEN_DISCOVERY_TOOLS = new Set(["Bash", "Glob", "Grep", "Task"]);

export function verifyClaudeRecords(
  records,
  { skill = DEFAULT_SKILL, expectAbsent = false } = {}
) {
  const skillIndex = records.findIndex(record => usesSkill(record, skill));
  const archctxMcpIndex = records.findIndex(record =>
    ["resolve_requirement", "get_context_pack", "trace_evidence"].some(tool =>
      usesMcpTool(record, tool)
    )
  );

  if (expectAbsent) {
    if (skillIndex >= 0 || archctxMcpIndex >= 0) {
      throw new Error("Archctx activity was found in a session expected to stay local");
    }
    return { mode: "absent", skill };
  }

  if (skillIndex < 0) {
    throw new Error(`Skill ${skill} was not invoked`);
  }

  const resolveRequirementIndex = records.findIndex(
    (record, index) => index > skillIndex && usesMcpTool(record, "resolve_requirement")
  );
  if (resolveRequirementIndex < 0) {
    throw new Error("resolve_requirement was not called after Skill activation");
  }

  const getContextPackIndex = records.findIndex(
    (record, index) =>
      index > resolveRequirementIndex && usesMcpTool(record, "get_context_pack")
  );
  if (getContextPackIndex < 0) {
    throw new Error("get_context_pack was not called after resolve_requirement");
  }

  for (let index = skillIndex + 1; index < getContextPackIndex; index += 1) {
    for (const tool of toolUses(records[index])) {
      if (FORBIDDEN_DISCOVERY_TOOLS.has(tool.name)) {
        throw new Error(`${tool.name} was used before get_context_pack`);
      }
    }
  }

  return {
    mode: "required",
    skill,
    skillIndex,
    resolveRequirementIndex,
    getContextPackIndex
  };
}

export async function verifyClaudeTranscript(path, options = {}) {
  const text = await readFile(path, "utf8");
  const records = text
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`Invalid JSONL at line ${index + 1}`, { cause: error });
      }
    });
  return verifyClaudeRecords(records, options);
}

function usesSkill(record, skill) {
  return toolUses(record).some(
    tool => tool.name === "Skill" && tool.input?.skill === skill
  );
}

function usesMcpTool(record, toolName) {
  if (record?.attributionMcpTool === toolName) {
    return true;
  }
  return toolUses(record).some(
    tool =>
      tool.name === toolName ||
      tool.name.endsWith(`__${toolName}`) ||
      tool.name.endsWith(`/${toolName}`)
  );
}

function toolUses(record) {
  const content = Array.isArray(record?.message?.content)
    ? record.message.content
    : [];
  return content.filter(block => block?.type === "tool_use");
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const args = process.argv.slice(2);
  const expectAbsent = args.includes("--expect-absent");
  const path = args.find(argument => !argument.startsWith("--"));

  if (!path) {
    console.error(
      "Usage: node scripts/verify-claude-transcript.mjs [--expect-absent] <session.jsonl>"
    );
    process.exitCode = 2;
  } else {
    try {
      const result = await verifyClaudeTranscript(path, { expectAbsent });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
