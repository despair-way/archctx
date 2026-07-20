import type {
  CommandResult,
  CommandRunner,
  RunOptions
} from "../../src/core/process/command-runner.js";

export interface FakeCommandResponse {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  error?: Error;
}

export class FakeCommandRunner implements CommandRunner {
  readonly calls: Array<{
    command: string;
    args: string[];
    options?: RunOptions;
  }> = [];

  constructor(private readonly responses: FakeCommandResponse[]) {}

  async run(
    command: string,
    args: readonly string[],
    options?: RunOptions
  ): Promise<CommandResult> {
    this.calls.push({
      command,
      args: [...args],
      ...(options ? { options: { ...options } } : {})
    });

    const response = this.responses.shift();
    if (!response) {
      throw new Error(`No fake response configured for ${command}`);
    }
    if (response.error) {
      throw response.error;
    }

    return {
      stdout: response.stdout ?? "",
      stderr: response.stderr ?? "",
      exitCode: response.exitCode ?? 0
    };
  }
}
