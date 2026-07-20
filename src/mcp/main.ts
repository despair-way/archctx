#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { reportTopLevelFailure } from "../core/process/top-level-failure.js";
import { createRuntime } from "../core/runtime.js";
import { createArchctxMcpServer } from "./server.js";

export async function main(): Promise<void> {
  const runtime = createRuntime();
  const server = createArchctxMcpServer({
    indexService: runtime.indexService,
    registry: runtime.registry,
    assets: runtime.assets,
    capabilityService: runtime.capabilityService,
    requirementResolver: runtime.requirementResolver,
    contextPackService: runtime.contextPackService,
    assertRepositoryAllowed: path => runtime.allowedRoots.assertAllowed(path)
  });
  await server.connect(new StdioServerTransport());
  console.error("Archctx MCP server running on stdio");
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(entrypoint).href) {
  try {
    await main();
  } catch {
    reportTopLevelFailure();
  }
}
