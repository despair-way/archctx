import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AssetStore } from "./assets/asset-store.js";
import { CapabilityService } from "./capabilities/capability-service.js";
import { ContextPackService } from "./context/context-pack-service.js";
import { CodebaseMemoryBackend } from "./graph/codebase-memory.js";
import { IndexService } from "./index/index-service.js";
import { NodeCommandRunner } from "./process/command-runner.js";
import { RepositoryRegistry } from "./registry/registry.js";
import { RequirementResolver } from "./resolve/requirement-resolver.js";
import { AllowedRoots } from "./security/allowed-roots.js";
import { resolveGitRepository } from "./repository/git-repository.js";

export interface RuntimeOptions {
  environment?: Readonly<Record<string, string | undefined>>;
  homeDirectory?: string;
}

export function createRuntime(options: RuntimeOptions = {}) {
  const environment = options.environment ?? process.env;
  const stateDirectory =
    environment.ARCHCTX_HOME ?? join(options.homeDirectory ?? homedir(), ".archctx");
  mkdirSync(stateDirectory, { recursive: true });

  const runner = new NodeCommandRunner();
  const graph = new CodebaseMemoryBackend(runner);
  const assets = new AssetStore();
  const registry = new RepositoryRegistry(join(stateDirectory, "registry.sqlite"));
  const allowedRoots = new AllowedRoots(environment.ARCHCTX_ALLOWED_ROOTS);
  const indexService = new IndexService({
    resolveRepository: path => resolveGitRepository(path, runner),
    assertPathAllowed: path => allowedRoots.assertPathAllowed(path),
    assertRepositoryAllowed: path => allowedRoots.assertAllowed(path),
    graph,
    assets,
    registry
  });
  const capabilityService = new CapabilityService({
    assets,
    registry,
    assertRepositoryAllowed: path => allowedRoots.assertAllowed(path)
  });
  const requirementResolver = new RequirementResolver({
    registry,
    graph,
    assertPathAllowed: path => allowedRoots.assertPathAllowed(path),
    assertRepositoryAllowed: path => allowedRoots.assertAllowed(path),
    resolveWorkingTree: async path => {
      const repository = await resolveGitRepository(path, runner);
      return { rootPath: repository.rootPath, commit: repository.commit };
    }
  });
  const contextPackService = new ContextPackService({
    resolver: requirementResolver,
    graph,
    registry,
    assertRepositoryAllowed: path => allowedRoots.assertAllowed(path)
  });

  return {
    stateDirectory,
    allowedRoots,
    runner,
    graph,
    assets,
    registry,
    indexService,
    capabilityService,
    requirementResolver,
    contextPackService
  };
}
