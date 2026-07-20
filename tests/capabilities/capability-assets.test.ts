import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AssetStore } from "../../src/core/assets/asset-store.js";
import {
  computeCapabilityId,
  type CapabilityProfile
} from "../../src/core/assets/models.js";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

describe("capability profile assets", () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(removeTemporaryDirectory));
  });

  it("writes, replaces, and reads an atomic capability profile", async () => {
    const rootPath = await createTemporaryDirectory(join(tmpdir(), "archctx-capabilities-"));
    temporaryDirectories.push(rootPath);
    const store = new AssetStore();
    const original = profile("作文智能批改", "2026-07-16T12:00:00.000Z");
    const updated = profile("异步批改通知", "2026-07-16T13:00:00.000Z");

    await store.writeCapabilityProfile(rootPath, original);
    await store.writeCapabilityProfile(rootPath, updated);

    const text = await readFile(
      join(rootPath, ".archctx", "capability-profile.json"),
      "utf8"
    );
    expect(text).toBe(`${JSON.stringify(updated, null, 2)}\n`);
    await expect(store.readCapabilityProfile(rootPath)).resolves.toEqual(updated);
    await expect(store.readCapabilityProfileOrNull(rootPath)).resolves.toEqual(updated);
    expect(await readdir(join(rootPath, ".archctx"))).toEqual([
      "capability-profile.json"
    ]);
  });

  it("returns null when a repository has not been enriched yet", async () => {
    const rootPath = await createTemporaryDirectory(join(tmpdir(), "archctx-capabilities-"));
    temporaryDirectories.push(rootPath);

    await expect(new AssetStore().readCapabilityProfileOrNull(rootPath)).resolves.toBeNull();
  });

  it("computes stable IDs from repository identity and normalized capability names", () => {
    const repositoryId = "aaaaaaaaaaaaaaaaaaaaaaaa";

    expect(computeCapabilityId(repositoryId, " 作文智能批改 ")).toBe(
      computeCapabilityId(repositoryId, "作文智能批改")
    );
    expect(computeCapabilityId(repositoryId, "Essay   Grading")).toBe(
      computeCapabilityId(repositoryId, "essay grading")
    );
    expect(computeCapabilityId(repositoryId, "作文智能批改")).toMatch(/^[a-f0-9]{24}$/u);
    expect(computeCapabilityId(repositoryId, "作文智能批改")).not.toBe(
      computeCapabilityId("bbbbbbbbbbbbbbbbbbbbbbbb", "作文智能批改")
    );
  });
});

function profile(name: string, generatedAt: string): CapabilityProfile {
  const repositoryId = "aaaaaaaaaaaaaaaaaaaaaaaa";
  return {
    schemaVersion: 1,
    repositoryId,
    commit: "abc123",
    generatedAt,
    capabilities: [
      {
        id: computeCapabilityId(repositoryId, name),
        name,
        description: "提交作文并异步执行 AI 批改",
        repositoryId,
        commit: "abc123",
        provenance: "agent-derived",
        entrypoints: [
          {
            kind: "method",
            name: "submitEssay",
            file: "src/EssayController.java",
            symbol: "EssayController.submitEssay"
          }
        ],
        supportingEvidence: [
          {
            repositoryId,
            commit: "abc123",
            file: "src/EssayController.java",
            symbol: "EssayController.submitEssay",
            relation: "DECLARES",
            confidence: 0.96
          }
        ],
        confidence: 0.94
      }
    ]
  };
}
