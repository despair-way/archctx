import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { build } from "esbuild";
import { createThirdPartyNotices } from "../../scripts/generate-third-party-notices.mjs";
import { afterEach, describe, expect, it } from "vitest";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const pluginRoot = join(repositoryRoot, "plugins", "archctx");
const execFile = promisify(execFileCallback);

describe("Archctx plugin distribution", () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(removeTemporaryDirectory));
  });

  it("uses portable Codex, Claude, and MCP manifests", async () => {
    const codex = await readJson(join(pluginRoot, ".codex-plugin", "plugin.json"));
    const claude = await readJson(join(pluginRoot, ".claude-plugin", "plugin.json"));
    const mcp = await readJson(join(pluginRoot, ".mcp.json"));
    const codexMarketplace = await readJson(
      join(repositoryRoot, ".agents", "plugins", "marketplace.json")
    );
    const claudeMarketplace = await readJson(
      join(repositoryRoot, ".claude-plugin", "marketplace.json")
    );
    const serialized = JSON.stringify({
      codex,
      claude,
      mcp,
      codexMarketplace,
      claudeMarketplace
    });

    expect(codex).toMatchObject({
      name: "archctx",
      version: "0.1.0",
      mcpServers: "./.mcp.json",
      interface: {
        shortDescription:
          "Find capabilities with required indexed-commit evidence references.",
        longDescription:
          "Index local services, save agent-derived capabilities with required evidence references, and resolve product requirements from another repository."
      }
    });
    expect(mcp).toEqual({
      mcpServers: {
        archctx: {
          command: "node",
          args: ["./mcp/archctx.mjs"],
          cwd: "."
        }
      }
    });
    expect(claude).toMatchObject({
      name: "archctx",
      version: "0.1.0",
      mcpServers: {
        archctx: {
          command: "node",
          args: ["${CLAUDE_PLUGIN_ROOT}/mcp/archctx.mjs"],
          cwd: "${CLAUDE_PLUGIN_ROOT}",
          env: {
            ARCHCTX_HOME: "${CLAUDE_PLUGIN_DATA}"
          }
        }
      }
    });
    expect(codexMarketplace).toEqual({
      name: "archctx-local",
      interface: { displayName: "Archctx Local" },
      plugins: [
        {
          name: "archctx",
          source: { source: "local", path: "./plugins/archctx" },
          policy: {
            installation: "AVAILABLE",
            authentication: "ON_INSTALL"
          },
          category: "Productivity"
        }
      ]
    });
    expect(claudeMarketplace).toEqual({
      name: "archctx-local",
      owner: { name: "Archctx" },
      description: "Local marketplace for the Archctx plugin",
      plugins: [
        {
          name: "archctx",
          source: "./plugins/archctx",
          description: "Graph-backed cross-repository context for coding agents"
        }
      ]
    });
    expect(serialized).not.toContain(repositoryRoot);
    expect(serialized).not.toContain("OPENAI_API_KEY");
    expect(serialized).not.toContain("ANTHROPIC_API_KEY");
    expect(serialized).not.toMatch(/evidence-backed|backed by Graph evidence/iu);
    await expect(
      readFile(join(pluginRoot, "mcp", "archctx.mjs"), "utf8")
    ).resolves.toMatch(/new McpServer\(\{ name: "archctx", version: (?:ARCHCTX_VERSION|"0.1.0") \}\)/u);
  });

  it("ships complete, deterministic notices for the exact bundled dependencies", async () => {
    const rootNoticesPath = join(repositoryRoot, "THIRD_PARTY_NOTICES.md");
    const pluginNoticesPath = join(pluginRoot, "THIRD_PARTY_NOTICES.md");
    const bundlePath = join(pluginRoot, "mcp", "archctx.mjs");
    const expectedRows = await expectedBundledPackageRows();
    const checkedInArtifacts = await readBuildArtifacts(
      bundlePath,
      rootNoticesPath,
      pluginNoticesPath
    );
    const checkedInNotices = checkedInArtifacts[rootNoticesPath]!.toString("utf8");

    expect(checkedInArtifacts[pluginNoticesPath]).toEqual(checkedInArtifacts[rootNoticesPath]);
    expect(noticeRows(checkedInNotices).map(({ licenseHash: _, ...row }) => row)).toEqual(
      expectedRows
    );
    expect(expectedRows).toHaveLength(8);
    expect(expectedRows.map(row => row.name)).toEqual([
      "@modelcontextprotocol/sdk",
      "ajv",
      "ajv-formats",
      "fast-deep-equal",
      "fast-uri",
      "json-schema-traverse",
      "zod",
      "zod-to-json-schema"
    ]);
    expect(expectedRows.map(row => row.name)).toContain("@modelcontextprotocol/sdk");
    expect(expectedRows.map(row => row.name)).toContain("zod");
    expect(expectedRows.map(row => row.name)).not.toContain("commander");
    for (const row of noticeRows(checkedInNotices)) {
      expect(checkedInNotices).toContain(`### License \`${row.licenseHash}\``);
    }

    const checkedInHashes = hashesForArtifacts(checkedInArtifacts);
    await runPluginBuild(repositoryRoot);
    expect(await readBuildArtifacts(bundlePath, rootNoticesPath, pluginNoticesPath)).toEqual(
      checkedInArtifacts
    );

    const externalWorkingDirectory = await createTemporaryDirectory(
      join(tmpdir(), "archctx-plugin-build-")
    );
    temporaryDirectories.push(externalWorkingDirectory);
    await runPluginBuild(externalWorkingDirectory);
    const rebuiltArtifacts = await readBuildArtifacts(
      bundlePath,
      rootNoticesPath,
      pluginNoticesPath
    );
    expect(hashesForArtifacts(rebuiltArtifacts)).toEqual(checkedInHashes);
  }, 30_000);

  it("keeps package and license discovery failures free of filesystem details", async () => {
    const fixtureRoot = await createTemporaryDirectory(
      join(repositoryRoot, "archctx-notices-")
    );
    temporaryDirectories.push(fixtureRoot);
    const missingMetadataRoot = join(fixtureRoot, "node_modules", "missing-metadata");
    const invalidMetadataRoot = join(fixtureRoot, "node_modules", "invalid-metadata");
    const unreadableLicenseRoot = join(fixtureRoot, "node_modules", "license-directory");
    await mkdir(missingMetadataRoot, { recursive: true });
    await mkdir(invalidMetadataRoot, { recursive: true });
    await mkdir(join(unreadableLicenseRoot, "LICENSE"), { recursive: true });
    await writeFile(join(invalidMetadataRoot, "package.json"), "{", "utf8");
    await writeFile(
      join(unreadableLicenseRoot, "package.json"),
      JSON.stringify({ name: "license-directory", version: "1.0.0", license: "MIT" }),
      "utf8"
    );

    const missingMetadataError = await rejectedMessage(() =>
      createThirdPartyNotices({
        metafile: { inputs: { [join(missingMetadataRoot, "index.js")]: {} } },
        repositoryRoot
      })
    );
    expect(missingMetadataError).toContain("Cannot read metadata for bundled package");
    expect(missingMetadataError).toContain("ENOENT");
    expectSafeNoticeError(missingMetadataError);

    const invalidMetadataError = await rejectedMessage(() =>
      createThirdPartyNotices({
        metafile: { inputs: { [join(invalidMetadataRoot, "index.js")]: {} } },
        repositoryRoot
      })
    );
    expect(invalidMetadataError).toContain("Cannot read metadata for bundled package");
    expect(invalidMetadataError).toContain("UNKNOWN");
    expectSafeNoticeError(invalidMetadataError);

    const licenseError = await rejectedMessage(() =>
      createThirdPartyNotices({
        metafile: { inputs: { [join(unreadableLicenseRoot, "index.js")]: {} } },
        repositoryRoot
      })
    );
    expect(licenseError).toContain("Cannot read LICENSE for bundled package license-directory@1.0.0");
    expect(licenseError).toContain("EISDIR");
    expectSafeNoticeError(licenseError);

    const malformedInputError = await rejectedMessage(() =>
      createThirdPartyNotices({
        metafile: {
          inputs: { [["", "Users", "unsafe", "node_modules"].join("/")]: {} }
        },
        repositoryRoot
      })
    );
    expect(malformedInputError).toContain("Cannot identify bundled package from esbuild input: UNKNOWN");
    expectSafeNoticeError(malformedInputError);
  });

  it("starts the self-contained bundle and completes an MCP tools handshake", async () => {
    const stateDirectory = await createTemporaryDirectory(
      join(tmpdir(), "archctx-plugin-state-")
    );
    temporaryDirectories.push(stateDirectory);
    const client = new Client({ name: "archctx-plugin-test", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: "node",
      args: [join(pluginRoot, "mcp", "archctx.mjs")],
      cwd: pluginRoot,
      env: {
        ...stringEnvironment(),
        ARCHCTX_HOME: stateDirectory
      },
      stderr: "pipe"
    });

    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.map(tool => tool.name)).toEqual([
        "index_repository",
        "get_project_snapshot",
        "save_capability_profile",
        "resolve_requirement",
        "get_context_pack",
        "trace_evidence",
        "list_projects"
      ]);
    } finally {
      await client.close();
    }
  }, 15_000);

  it("reports one sanitized line when the bundled MCP fails to start", async () => {
    const temporaryDirectory = await createTemporaryDirectory(
      join(tmpdir(), "archctx-plugin-failure-")
    );
    temporaryDirectories.push(temporaryDirectory);
    const invalidHome = join(temporaryDirectory, "MCP_SENSITIVE_SENTINEL");
    await writeFile(invalidHome, "not a directory", "utf8");

    const result = await runChildProcess(
      process.execPath,
      [join(pluginRoot, "mcp", "archctx.mjs")],
      {
        cwd: pluginRoot,
        env: {
          ...stringEnvironment(),
          ARCHCTX_HOME: invalidHome
        }
      }
    );

    expect(result).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "INTERNAL_ERROR: Archctx process failed\n"
    });
    expect(result.stderr.trim().split(/\r?\n/u)).toHaveLength(1);
    expect(result.stderr).not.toContain(invalidHome);
    expect(result.stderr).not.toContain(temporaryDirectory);
    expect(result.stderr).not.toContain("MCP_SENSITIVE_SENTINEL");
    expect(result.stderr).not.toMatch(
      /EEXIST|ENOTDIR|Error:|\n\s+at\s|archctx\.mjs/u
    );
  });

  it("packages validated indexing and cross-repository agent workflows", async () => {
    const cases = [
      {
        skill: "archctx-index-project",
        fixture: "index-project.json"
      },
      {
        skill: "resolve",
        fixture: "resolve-context.json"
      }
    ];

    for (const testCase of cases) {
      const skillText = await readFile(
        join(pluginRoot, "skills", testCase.skill, "SKILL.md"),
        "utf8"
      );
      const fixture = JSON.parse(
        await readFile(
          join(repositoryRoot, "tests", "fixtures", "skills", testCase.fixture),
          "utf8"
        )
      ) as SkillFixture;
      const description = readFrontmatterDescription(skillText);

      expect(skillText).not.toMatch(/TODO|TBD|\[TODO/iu);
      expect(skillText).not.toMatch(/evidence-backed/iu);
      expect(fixture.positivePrompts.length).toBeGreaterThanOrEqual(3);
      expect(fixture.negativePrompts.length).toBeGreaterThanOrEqual(2);
      for (const term of fixture.descriptionTerms) {
        expect(description.toLocaleLowerCase("en-US")).toContain(
          term.toLocaleLowerCase("en-US")
        );
      }
      for (const tool of fixture.requiredTools) {
        expect(skillText).toContain(tool);
      }
      for (const rule of fixture.requiredRules) {
        expect(skillText.toLocaleLowerCase("en-US")).toContain(
          rule.toLocaleLowerCase("en-US")
        );
      }

      if (fixture.activationKeyword) {
        const activationPattern = new RegExp(fixture.activationKeyword, "iu");
        for (const prompt of fixture.positivePrompts) {
          expect(prompt).toMatch(activationPattern);
        }
        for (const prompt of fixture.negativePrompts) {
          expect(prompt).not.toMatch(activationPattern);
        }
      }

      for (const literal of fixture.requiredLiterals ?? []) {
        expect(skillText).toContain(literal);
      }

      let previousToolOffset = -1;
      for (const tool of fixture.orderedTools ?? []) {
        const nextToolOffset = skillText.indexOf(tool, previousToolOffset + 1);
        expect(nextToolOffset).toBeGreaterThan(previousToolOffset);
        previousToolOffset = nextToolOffset;
      }
    }

    const indexSkill = await readFile(
      join(pluginRoot, "skills", "archctx-index-project", "SKILL.md"),
      "utf8"
    );
    expect(indexSkill).toContain("stable public code and message");
    expect(indexSkill).toContain("Do not expect raw backend diagnostics");
    expect(indexSkill).not.toMatch(/\b(?:returned Graph failure details|code and details)\b/iu);

    await expect(
      readFile(
        join(
          pluginRoot,
          "skills",
          "archctx-resolve-context",
          "SKILL.md"
        ),
        "utf8"
      )
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

interface SkillFixture {
  positivePrompts: string[];
  negativePrompts: string[];
  descriptionTerms: string[];
  requiredTools: string[];
  requiredRules: string[];
  activationKeyword?: string;
  orderedTools?: string[];
  requiredLiterals?: string[];
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

interface ExpectedPackageRow {
  name: string;
  version: string;
  license: string;
}

interface NoticeRow extends ExpectedPackageRow {
  licenseHash: string;
}

async function expectedBundledPackageRows(): Promise<ExpectedPackageRow[]> {
  const result = await build({
    absWorkingDir: repositoryRoot,
    entryPoints: ["src/mcp/main.ts"],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    format: "esm",
    target: "node24",
    sourcemap: false,
    legalComments: "eof",
    minify: false,
    treeShaking: true,
    logLevel: "silent"
  });
  const packageRoots = new Set(
    Object.keys(result.metafile.inputs)
      .map(inputPath => packageRootForInput(inputPath))
      .filter((packageRoot): packageRoot is string => packageRoot !== undefined)
  );
  const rows = await Promise.all(
    [...packageRoots].map(async packageRoot => {
      const metadata = await readJson(join(packageRoot, "package.json"));
      return {
        name: expectString(metadata.name, packageRoot),
        version: expectString(metadata.version, packageRoot),
        license: expectString(metadata.license, packageRoot)
      };
    })
  );
  return rows.sort((left, right) =>
    left.name.localeCompare(right.name, "en") || left.version.localeCompare(right.version, "en")
  );
}

function packageRootForInput(inputPath: string): string | undefined {
  const absoluteInputPath = isAbsolute(inputPath)
    ? inputPath
    : resolve(repositoryRoot, inputPath);
  const parts = absoluteInputPath.split(sep);
  const nodeModulesIndex = parts.lastIndexOf("node_modules");
  if (nodeModulesIndex === -1) {
    return undefined;
  }
  const firstPackagePart = parts[nodeModulesIndex + 1];
  if (!firstPackagePart) {
    throw new Error(`Cannot identify bundled package for input ${inputPath}`);
  }
  const packagePartCount = firstPackagePart.startsWith("@") ? 2 : 1;
  return parts.slice(0, nodeModulesIndex + packagePartCount + 1).join(sep);
}

function expectString(value: unknown, packageRoot: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Bundled package metadata is incomplete: ${packageRoot}`);
  }
  return value;
}

function noticeRows(notices: string): NoticeRow[] {
  return [...notices.matchAll(/^\| `([^`]+)` \| `([^`]+)` \| ([^|]+) \| \[SHA-256: `([a-f\d]{64})`\]/gmu)].map(
    match => ({
      name: match[1]!,
      version: match[2]!,
      license: match[3]!.trim(),
      licenseHash: match[4]!
    })
  );
}

async function runPluginBuild(workingDirectory: string): Promise<void> {
  await execFile(process.execPath, [join(repositoryRoot, "scripts", "build-plugin.mjs")], {
    cwd: workingDirectory
  });
}

async function runChildProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: Record<string, string>;
  }
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  try {
    const result = await execFile(command, args, options);
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    if (typeof failure.code !== "number") {
      throw error;
    }
    return {
      exitCode: failure.code,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? ""
    };
  }
}

async function readBuildArtifacts(...paths: string[]): Promise<Record<string, Buffer>> {
  const contents = await Promise.all(paths.map(path => readFile(path)));
  return Object.fromEntries(
    paths.map((path, index) => [
      path,
      contents[index]!
    ])
  );
}

function hashesForArtifacts(artifacts: Record<string, Buffer>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(artifacts).map(([path, contents]) => [
      path,
      createHash("sha256").update(contents).digest("hex")
    ])
  );
}

async function rejectedMessage(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    if (error instanceof Error) {
      return error.message;
    }
  }
  throw new Error("Expected notice generation to fail.");
}

function expectSafeNoticeError(message: string): void {
  expect(message).not.toContain(repositoryRoot);
  expect(message).not.toContain(["", "Users", ""].join("/"));
  expect(message).not.toContain("Unexpected token");
}

function stringEnvironment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  );
}

function readFrontmatterDescription(skillText: string): string {
  const frontmatter = skillText.match(/^---\n([\s\S]*?)\n---/u)?.[1];
  const description = frontmatter?.match(/^description:\s*(.+)$/mu)?.[1];
  if (!description) {
    throw new Error("Skill frontmatter description is missing");
  }
  return description.replace(/^['"]|['"]$/gu, "");
}
