import { Command } from "commander";
import { ArchctxError } from "../core/errors.js";
import { ARCHCTX_VERSION } from "../version.js";
import type {
  IndexOutcome,
  RepositoryStatus
} from "../core/index/index-service.js";
import type { RepositoryRecord } from "../core/assets/models.js";

export interface CliOutput {
  write(value: string): void;
}

export interface CliIndexService {
  index(path: string): Promise<IndexOutcome>;
  status(path: string): Promise<RepositoryStatus>;
}

export interface CliDependencies {
  indexService: CliIndexService;
  registry: { list(): RepositoryRecord[] };
  stdout: CliOutput;
  stderr: CliOutput;
  startMcp?: () => Promise<void>;
  setExitCode?: (code: number) => void;
}

interface JsonOption {
  json?: boolean;
}

export function createCli(dependencies: CliDependencies): Command {
  const program = new Command()
    .name("archctx")
    .description("Maintain local graph-backed repository knowledge assets")
    .version(ARCHCTX_VERSION)
    .exitOverride();

  const indexAction = async (path: string, options: JsonOption) => {
    await runAction(dependencies, Boolean(options.json), async () => {
      const outcome = await dependencies.indexService.index(path);
      writeResult(dependencies.stdout, options.json, outcome, formatIndexOutcome);
    });
  };

  program
    .command("index [path]")
    .description("Index a Git repository and persist Archctx assets")
    .option("--json", "write machine-readable JSON")
    .action((path: string | undefined, options: JsonOption) =>
      indexAction(path ?? process.cwd(), options)
    );

  program
    .command("update [path]")
    .description("Refresh repository graph and Archctx assets")
    .option("--json", "write machine-readable JSON")
    .action((path: string | undefined, options: JsonOption) =>
      indexAction(path ?? process.cwd(), options)
    );

  program
    .command("status [path]")
    .description("Report whether local knowledge assets are current")
    .option("--json", "write machine-readable JSON")
    .action(async (path: string | undefined, options: JsonOption) => {
      await runAction(dependencies, Boolean(options.json), async () => {
        const status = await dependencies.indexService.status(path ?? process.cwd());
        writeResult(dependencies.stdout, options.json, status, formatStatus);
      });
    });

  program
    .command("list")
    .description("List registered repositories")
    .option("--json", "write machine-readable JSON")
    .action((options: JsonOption) => {
      const records = dependencies.registry.list();
      writeResult(dependencies.stdout, options.json, records, formatRepositoryList);
    });

  program
    .command("mcp")
    .description("Run the Archctx MCP server over stdio")
    .action(async () => {
      if (dependencies.startMcp === undefined) {
        throw new Error("MCP server is not configured");
      }
      await dependencies.startMcp();
    });

  return program;
}

async function runAction(
  dependencies: CliDependencies,
  json: boolean,
  action: () => Promise<void>
): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (!(error instanceof ArchctxError)) {
      throw error;
    }
    const value = json
      ? JSON.stringify({ error: { code: error.code, message: error.message } })
      : `${error.code}: ${error.message}`;
    dependencies.stderr.write(`${value}\n`);
    (dependencies.setExitCode ?? (code => (process.exitCode = code)))(1);
  }
}

function writeResult<T>(
  output: CliOutput,
  json: boolean | undefined,
  value: T,
  formatHuman: (value: T) => string
): void {
  output.write(json ? `${JSON.stringify(value)}\n` : `${formatHuman(value)}\n`);
}

function formatIndexOutcome(outcome: IndexOutcome): string {
  return [
    `repository: ${outcome.rootPath}`,
    `indexed commit: ${outcome.indexedCommit}`,
    `graph project: ${outcome.graphProjectName}`,
    `stale: ${String(outcome.stale)}`
  ].join("\n");
}

function formatStatus(status: RepositoryStatus): string {
  return [
    `repository: ${status.rootPath}`,
    `current commit: ${status.currentCommit}`,
    `indexed commit: ${status.indexedCommit ?? "not indexed"}`,
    `graph project: ${status.graphProjectName ?? "not indexed"}`,
    `stale: ${String(status.stale)}`
  ].join("\n");
}

function formatRepositoryList(records: RepositoryRecord[]): string {
  if (records.length === 0) {
    return "No indexed repositories";
  }
  return records
    .map(
      record =>
        `${record.rootPath}\t${record.indexedCommit}\t${record.graphProjectName}`
    )
    .join("\n");
}
