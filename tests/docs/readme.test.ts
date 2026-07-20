import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../..");

async function readRepositoryFile(path: string): Promise<string> {
  return readFile(resolve(repositoryRoot, path), "utf8");
}

function expectSectionsInOrder(document: string, sections: readonly string[]): void {
  let previous = -1;
  for (const section of sections) {
    const index = document.indexOf(section);
    expect(index, `missing or out-of-order section: ${section}`).toBeGreaterThan(
      previous
    );
    previous = index;
  }
}

function shellBlocks(document: string): string[] {
  return [...document.matchAll(/```bash\n([\s\S]*?)```/gu)].map(match =>
    match[1]!.trim()
  );
}

async function expectLocalMarkdownLinksToResolve(
  documentPath: string,
  document: string
): Promise<void> {
  const targets = [...document.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)]
    .map(match => match[1]!)
    .filter(target => !/^(?:https?:|mailto:|#)/u.test(target))
    .map(target => target.split("#", 1)[0]!)
    .filter(Boolean);

  for (const target of targets) {
    const localPath = resolve(repositoryRoot, dirname(documentPath), target);
    await expect(access(localPath), `${documentPath} -> ${target}`).resolves.toBeUndefined();
  }
}

describe("public documentation", () => {
  it("keeps English and Chinese onboarding mutually linked and operationally equivalent", async () => {
    const [english, chinese] = await Promise.all([
      readRepositoryFile("README.md"),
      readRepositoryFile("README.zh-CN.md")
    ]);

    for (const readme of [english, chinese]) {
      for (const text of [
        "[English](README.md)",
        "[简体中文](README.zh-CN.md)",
        "Node.js 24",
        "codebase-memory-mcp 0.9.x",
        "codebase-memory-mcp@0.9.0",
        "codex plugin marketplace add ./",
        "codex plugin add archctx@archctx-local",
        "claude plugin marketplace add ./",
        "claude plugin install archctx@archctx-local",
        "claude --plugin-dir ./plugins/archctx",
        "archctx-index-project",
        "/archctx:resolve",
        "resolve_requirement",
        "get_context_pack",
        "npm ci",
        "npm run verify",
        "npm run test:e2e",
        "ARCHCTX_ALLOWED_ROOTS",
        "[SECURITY.md](SECURITY.md)",
        "[CONTRIBUTING.md](CONTRIBUTING.md)",
        "[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)",
        "[LICENSE](LICENSE)"
      ]) {
        expect(readme).toContain(text);
      }

      expect(readme).not.toMatch(new RegExp(["/", "Users", "/"].join("")));
      expect(readme).not.toContain("ARCHCTX_E2E_");
    }

    expectSectionsInOrder(english, [
      "[English](README.md)",
      "Early release: Archctx 0.1.0",
      "Archctx gives coding agents",
      "## A service A/B/C example",
      "## What Archctx is—and is not",
      "## Architecture",
      "## Prerequisites",
      "## Install from a local checkout",
      "## Five-minute workflow",
      "## MCP reference",
      "## CLI reference",
      "## Local data and security",
      "## Capability status",
      "## Limitations",
      "## Development and verification",
      "## Contributing, security, notices, and license"
    ]);
    expectSectionsInOrder(chinese, [
      "[English](README.md)",
      "早期版本：Archctx 0.1.0",
      "Archctx 为编码 Agent 提供",
      "## 服务 A/B/C 示例",
      "## Archctx 是什么、不是什么",
      "## 架构",
      "## 前置要求",
      "## 从本地 checkout 安装",
      "## 五分钟工作流",
      "## MCP 参考",
      "## CLI 参考",
      "## 本地数据与安全",
      "## 能力状态",
      "## 限制",
      "## 开发与验证",
      "## 贡献、安全、第三方声明与许可证"
    ]);
    await expectLocalMarkdownLinksToResolve("README.md", english);
    await expectLocalMarkdownLinksToResolve("README.zh-CN.md", chinese);
    expect(shellBlocks(english)).toEqual(shellBlocks(chinese));
    for (const commandBlock of shellBlocks(english)) {
      expect(commandBlock).not.toMatch(
        /node dist\/cli\/main\.js .*(?:\[path\]|\[--json\])/u
      );
    }

    expect(english).toContain("Early release: Archctx 0.1.0");
    expect(english).toContain(
      "Archctx gives coding agents graph-backed context from other local repositories, with source evidence and bounded context expansion."
    );
    expect(english).toContain(
      "Natural-language Skill selection is host-model behavior, not a guarantee."
    );
    expect(english).toContain("no additional sandbox by default");
    expect(english).toContain("explicit repository paths do not widen it");
    expect(english).toContain(
      "ARCHCTX_ALLOWED_ROOTS rejects static symlink escapes, but Archctx does not defend against another process running as the same OS user that concurrently renames authorized directories."
    );
    for (const text of [
      "Other 0.9.x releases",
      "not yet verified",
      "not guaranteed compatible"
    ]) {
      expect(english).toContain(text);
    }
    expect(english).toContain("an approximate sizing policy");
    expect(english).toContain(
      "four serialized JSON characters per requested token"
    );
    expect(english).toContain("an exact character cap for the ContextPack");
    expect(english).toContain(
      "MCP wrapper text is outside that ContextPack budget."
    );
    expect(english).toContain(
      "Every item in the top-level `entrypoints`, `interfaces`, and `models` arrays includes the selected registered repository's `repositoryId` and `graphProjectName`."
    );
    expect(english).toContain(
      "Same-named artifacts from different repositories remain separate and attributable."
    );
    expect(english).toContain(
      "does not verify that those files, symbols, or relations exist"
    );
    for (const text of [
      "Reindexing does not",
      "revalidate",
      "re-save an older capability",
      "marked stale",
      "cannot remain confirmed",
      "downgraded to inferred until re-saved"
    ]) {
      expect(english).toContain(text);
    }
    expect(english).toContain("| Implemented |");
    expect(english).toContain("| Partial |");
    expect(english).toContain("| Not implemented |");
    expect(english).toContain("## Limitations");

    expect(chinese).toContain("早期版本：Archctx 0.1.0");
    expect(chinese).toContain("自然语言的 Skill 选择属于宿主模型行为，不作保证。");
    expect(chinese).toContain("默认不提供额外沙箱");
    expect(chinese).toContain("显式传入的仓库路径不会扩大该范围");
    expect(chinese).toContain(
      "ARCHCTX_ALLOWED_ROOTS 会拒绝静态符号链接逃逸，但 Archctx 无法防御以同一操作系统用户身份运行、并发重命名已授权目录的其他进程。"
    );
    for (const text of ["其他 0.9.x 版本", "尚未验证", "不保证兼容"]) {
      expect(chinese).toContain(text);
    }
    expect(chinese).toContain("近似大小策略");
    expect(chinese).toContain("每个请求 Token 对应四个序列化 JSON 字符");
    expect(chinese).toContain("ContextPack 的精确字符上限");
    expect(chinese).toContain("MCP 包装文本不计入该 ContextPack 预算");
    expect(chinese).toContain(
      "顶层 `entrypoints`、`interfaces` 和 `models` 数组中的每一项都包含所选已登记仓库的 `repositoryId` 与 `graphProjectName`。"
    );
    expect(chinese).toContain("来自不同仓库的同名产物会分别保留，并可明确归属。");
    expect(chinese).toContain("不会验证这些文件、符号或关系是否真实存在");
    for (const text of [
      "重新索引不会",
      "重新校验",
      "重新保存旧能力",
      "标记为过期",
      "不能保持已确认状态",
      "降级为推断状态"
    ]) {
      expect(chinese).toContain(text);
    }
    expect(chinese).toContain("| 已实现 |");
    expect(chinese).toContain("| 部分实现 |");
    expect(chinese).toContain("| 未实现 |");
    expect(chinese).toContain("## 限制");
  });

  it("publishes focused contribution, conduct, release, and GitHub templates", async () => {
    const [contributing, conduct, changelog, bug, feature, config, pullRequest] =
      await Promise.all([
        readRepositoryFile("CONTRIBUTING.md"),
        readRepositoryFile("CODE_OF_CONDUCT.md"),
        readRepositoryFile("CHANGELOG.md"),
        readRepositoryFile(".github/ISSUE_TEMPLATE/bug_report.yml"),
        readRepositoryFile(".github/ISSUE_TEMPLATE/feature_request.yml"),
        readRepositoryFile(".github/ISSUE_TEMPLATE/config.yml"),
        readRepositoryFile(".github/pull_request_template.md")
      ]);

    for (const text of [
      "Node.js 24",
      "npm ci",
      "npm run verify",
      "npm run test:e2e",
      "behavior",
      "plugins/archctx/mcp/archctx.mjs"
    ]) {
      expect(contributing).toContain(text);
    }

    expect(conduct).toContain("Contributor Covenant Code of Conduct");
    expect(conduct).toContain("version 2.1");
    expect(conduct).toContain("security/advisories/new");
    expect(changelog).toContain("## [Unreleased]");
    expect(changelog).toContain("## [0.1.0] - 2026-07-20");
    expect(
      changelog.slice(
        changelog.indexOf("## [Unreleased]"),
        changelog.indexOf("## [0.1.0]")
      ).trim()
    ).toBe("## [Unreleased]");
    expect(changelog.indexOf("### Fixed")).toBeGreaterThan(
      changelog.indexOf("## [0.1.0]")
    );
    expect(changelog.indexOf("### Changed")).toBeGreaterThan(
      changelog.indexOf("## [0.1.0]")
    );

    for (const issueForm of [bug, feature]) {
      expect(issueForm).toContain("sanitized");
      expect(issueForm).toContain("private source");
      expect(issueForm).toContain("environment");
      expect(issueForm).toContain("required: true");
    }
    expect(bug).toContain("minimal reproduction");
    expect(bug).toContain("This is not a security vulnerability");
    expect(config).toContain("security/advisories/new");
    expect(config).toContain("Never paste secrets, private source");
    await Promise.all([
      expectLocalMarkdownLinksToResolve("CONTRIBUTING.md", contributing),
      expectLocalMarkdownLinksToResolve("CODE_OF_CONDUCT.md", conduct),
      expectLocalMarkdownLinksToResolve("CHANGELOG.md", changelog),
      expectLocalMarkdownLinksToResolve(
        ".github/pull_request_template.md",
        pullRequest
      )
    ]);

    for (const text of [
      "tests",
      "documentation",
      "security",
      "bundle",
      "private source",
      "unsanitized logs"
    ]) {
      expect(pullRequest.toLocaleLowerCase("en-US")).toContain(text);
    }
  });
});
