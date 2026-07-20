import { spawn } from "node:child_process";

import { ArchctxError } from "../errors.js";

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface CommandRunner {
  run(
    command: string,
    args: readonly string[],
    options?: RunOptions
  ): Promise<CommandResult>;
}

export class NodeCommandRunner implements CommandRunner {
  async run(
    command: string,
    args: readonly string[],
    options?: RunOptions
  ): Promise<CommandResult> {
    const controller = new AbortController();
    return new Promise<CommandResult>((resolve, reject) => {
      let settled = false;
      let timeout: NodeJS.Timeout | undefined;
      let stdout = "";
      let stderr = "";
      let stdoutBytes = 0;
      let stderrBytes = 0;

      const settle = (action: () => void): boolean => {
        if (settled) {
          return false;
        }
        settled = true;
        if (timeout) {
          clearTimeout(timeout);
        }
        action();
        return true;
      };
      const rejectAndAbort = (error: ArchctxError): void => {
        if (settle(() => reject(error))) {
          controller.abort();
        }
      };
      const child = spawn(command, [...args], {
        ...(options?.cwd ? { cwd: options.cwd } : {}),
        signal: controller.signal,
        stdio: ["ignore", "pipe", "pipe"]
      });

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (settled) {
          return;
        }
        stdoutBytes += Buffer.byteLength(chunk);
        if (
          options?.maxOutputBytes !== undefined &&
          stdoutBytes > options.maxOutputBytes
        ) {
          rejectAndAbort(
            boundedCommandError(
              "COMMAND_OUTPUT_LIMIT",
              `Command output exceeded ${options.maxOutputBytes} bytes`,
              { command, maxOutputBytes: options.maxOutputBytes, stream: "stdout" }
            )
          );
          return;
        }
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        if (settled) {
          return;
        }
        stderrBytes += Buffer.byteLength(chunk);
        if (
          options?.maxOutputBytes !== undefined &&
          stderrBytes > options.maxOutputBytes
        ) {
          rejectAndAbort(
            boundedCommandError(
              "COMMAND_OUTPUT_LIMIT",
              `Command output exceeded ${options.maxOutputBytes} bytes`,
              { command, maxOutputBytes: options.maxOutputBytes, stream: "stderr" }
            )
          );
          return;
        }
        stderr += chunk;
      });
      child.once("error", (cause: Error) => {
        settle(() => {
          reject(
            new ArchctxError(
              "COMMAND_FAILED",
              `Unable to execute ${command}`,
              { command },
              { cause }
            )
          );
        });
      });
      child.once("close", (exitCode) => {
        settle(() => {
          resolve({
            stdout,
            stderr,
            exitCode: exitCode ?? 1
          });
        });
      });
      if (options?.timeoutMs !== undefined) {
        timeout = setTimeout(() => {
          rejectAndAbort(
            boundedCommandError(
              "COMMAND_TIMED_OUT",
              `Command timed out after ${options.timeoutMs}ms`,
              { command, timeoutMs: options.timeoutMs }
            )
          );
        }, options.timeoutMs);
      }
    });
  }
}

function boundedCommandError(
  code: "COMMAND_TIMED_OUT" | "COMMAND_OUTPUT_LIMIT",
  message: string,
  details: Readonly<Record<string, unknown>>
): ArchctxError {
  return new ArchctxError(
    code,
    message,
    details
  );
}
