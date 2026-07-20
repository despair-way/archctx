# Archctx

[English](README.md) | [简体中文](README.zh-CN.md)

> **早期版本：Archctx 0.1.0。** 核心本地工作流已经实现，但宿主集成方式和公开接口在稳定版本发布前仍可能变化。

Archctx 为编码 Agent 提供来自其他本地仓库、由源码证据支持并按近似大小策略与精确字符上限展开的 Graph 上下文。

[![CI](https://github.com/despair-way/archctx/actions/workflows/ci.yml/badge.svg)](https://github.com/despair-way/archctx/actions/workflows/ci.yml)

## 服务 A/B/C 示例

假设服务 A 负责用户身份，服务 B 负责发送通知，而你正在服务 C 中增加订单创建功能。先在同一个编码 Agent 宿主中分别索引 A 和 B。之后在 C 中询问 Archctx 可以复用哪个通知入口、请求模型和调用路径。Archctx 会对已登记仓库排序，按近似 ContextPack 大小策略处理选中的证据，再把上下文返回当前 Agent，让它继续完成原始任务。

本地源码仓库始终是事实依据。保存的能力是 Agent 根据特定索引提交归纳的解释，并关联用户提供的源码或 Graph 证据引用；保存操作本身不能证明引用的文件、符号或关系真实存在。

## Archctx 是什么、不是什么

Archctx 是：

- 面向 Codex 和 Claude Code 的本地插件；
- 由 `codebase-memory-mcp` 支撑的 MCP Server 和确定性 CLI；
- 保存已索引仓库及带证据引用的 Agent 派生能力的本地注册表；
- 在当前 Agent 回答、设计或修改代码前获取跨仓库上下文的方式。

Archctx 不是：

- 托管服务、源码上传服务或模型提供商；
- Git、代码审查或直接核对源码的替代品；
- 能够保证自然语言路由到特定 Skill 的路由器；
- 额外的进程或文件系统沙箱；
- 已发布的 npm 包或自动跨宿主同步服务。

## 架构

```mermaid
flowchart LR
    subgraph Sources["本地源码仓库"]
        A["服务 A：用户身份"]
        B["服务 B：通知"]
        C["服务 C：当前任务"]
    end

    subgraph Host["Codex 或 Claude Code 宿主"]
        Index["archctx-index-project Skill"]
        Resolve["resolve Skill"]
        Agent["当前编码 Agent"]
        MCP["Archctx MCP Server"]
    end

    Graph["codebase-memory-mcp 0.9.0\n固定/已测试的 Graph 可执行文件"]
    Assets["每仓库资产\n.codebase-memory/ 与 .archctx/"]
    Registry["宿主本地 registry.sqlite"]

    A --> Index
    B --> Index
    Index --> MCP
    MCP <--> Graph
    MCP --> Assets
    MCP <--> Registry
    C --> Resolve
    Resolve --> MCP
    MCP -->|"按近似大小策略生成的 ContextPack 与证据"| Agent
    Agent -->|"继续原始任务"| C
```

插件包包含 Archctx Skills 和一个已构建、自包含的 Archctx MCP JavaScript 文件，但**不包含** Graph 后端可执行文件。必须单独安装 `codebase-memory-mcp`，并确保宿主进程可以从 `PATH` 找到它。

## 前置要求

- Node.js 24 或更高版本；
- Git；
- 文档所指的依赖版本线是 `codebase-memory-mcp 0.9.x`，但只有 `0.9.0` 是固定且经过测试的后端，并且必须位于 `PATH`。其他 0.9.x 版本尚未验证，不保证兼容；
- 支持本地插件的当前版本 Codex 或 Claude Code。

安装经过测试的 Graph 后端版本，并确认宿主实际会执行的版本：

```bash
npm install --global codebase-memory-mcp@0.9.0
codebase-memory-mcp --version
```

## 从本地 checkout 安装

Archctx 目前从本仓库安装；`package.json` 标记为 private，项目尚未发布到 npm。

```bash
git clone https://github.com/despair-way/archctx.git
cd archctx
```

### Codex

在 Archctx 仓库根目录执行：

```bash
codex plugin marketplace add ./
codex plugin add archctx@archctx-local
```

安装后新建 Codex 任务，使 Skills 和 MCP Server 完成加载。

### Claude Code

在 Archctx 仓库根目录执行：

```bash
claude plugin marketplace add ./
claude plugin install archctx@archctx-local
```

开发时，Claude Code 也可以绕过 marketplace 安装，直接加载 checkout 中的插件：

```bash
claude --plugin-dir ./plugins/archctx
```

安装后新建 Claude Code 会话。

## 五分钟工作流

三个仓库必须使用同一个宿主；Codex 与 Claude Code 目前维护相互独立的注册表。

1. 在服务 A 中显式选择或调用 `archctx-index-project`，然后粘贴：

   ```text
   Index this exact project and save only business capabilities supported by source or Graph evidence.
   ```

2. 在服务 B 中显式调用同一个 Skill 并使用同一段提示。源码发生重要变化后重新执行。

3. 在服务 C 中显式调用查询 Skill。Claude Code 提供带命名空间的命令：

   ```text
   /archctx:resolve Find the reusable notification capability for sending a notification after an order is created. Return the relevant interface, model, call path, commit, and source evidence, then continue with an implementation plan for this repository.
   ```

   在其他受支持宿主中，显式选择 `resolve`，并传入相同需求。

索引 Skill 会调用 `index_repository`、检查 `get_project_snapshot`、按需追踪重要符号，并应当在调用 `save_capability_profile` 前收集真实的源码或 Graph 证据。保存服务会校验非空字段、置信度范围，以及证据引用是否使用选中的仓库和索引提交，但不会验证这些文件、符号或关系是否真实存在。用户必须根据引用的源码核对重要结论。查询 Skill 会先调用 `resolve_requirement`，再为选中候选调用 `get_context_pack`。自然语言的 Skill 选择属于宿主模型行为，不作保证。显式调用命令、Skill 或 MCP 工具更加可预测。

如果没有登记相关仓库、Graph 后端不可用或证据已经过期，Archctx 会报告真实状态。当已保存能力的 commit 与仓库索引 commit 不同时，该能力会被标记为过期且不能保持已确认状态；在重新保存前会降级为推断状态。重新索引不会重新校验或重新保存旧能力。Archctx 不会静默扫描父目录或兄弟仓库、索引其他项目，也不会自动重试失败的重型操作。

## MCP 参考

| 工具 | 必填输入 | 用途 |
| --- | --- | --- |
| `index_repository` | `path` | 索引精确的本地项目目录并持久化 Graph 资产。 |
| `get_project_snapshot` | `repositoryId` | 读取已登记仓库的确定性 Graph 项目快照。 |
| `save_capability_profile` | `repositoryId`, `capabilities` | 校验必填文本/置信度字段及证据的仓库/commit 引用，然后替换 Agent 派生能力；不会检查引用的文件、符号或关系是否存在。 |
| `resolve_requirement` | `requirement` | 对已登记仓库和能力排序。可选：`currentPath`、`limit`（1–20）。 |
| `get_context_pack` | `requirement`, `candidateIds`, `tokenBudget` | 使用近似大小策略展开选中候选。可选：`currentPath`；`tokenBudget` 范围为 128–64,000。 |
| `trace_evidence` | `repositoryId`, `symbol` | 追踪调用方、被调用方或两者。可选深度为 1–10。 |
| `list_projects` | 无 | 列出允许访问的已登记仓库、索引提交、Graph 资产和能力数量。 |

对 `get_context_pack` 而言，`tokenBudget` 是近似大小策略：Archctx 按每个请求 Token 对应四个序列化 JSON 字符计算，并将结果作为 ContextPack 的精确字符上限。这不是基于 tokenizer 的 Token 保证。MCP 包装文本不计入该 ContextPack 预算。

顶层 `entrypoints`、`interfaces` 和 `models` 数组中的每一项都包含所选已登记仓库的 `repositoryId` 与 `graphProjectName`。来自不同仓库的同名产物会分别保留，并可明确归属。

工具同时返回文本和结构化内容。Graph 与领域错误使用稳定的 Archctx 错误码；调用方应处理空结果、过期、推断、不确定和截断状态，不能把所有候选都当成已确认事实。

## CLI 参考

使用 CLI 前先构建 private 源码 checkout：

```bash
npm ci
npm run build
node dist/cli/main.js --version
node dist/cli/main.js index /path/to/service-a
node dist/cli/main.js index /path/to/service-a --json
node dist/cli/main.js update /path/to/service-a
node dist/cli/main.js update /path/to/service-a --json
node dist/cli/main.js status /path/to/service-a
node dist/cli/main.js status /path/to/service-a --json
node dist/cli/main.js list
node dist/cli/main.js list --json
node dist/cli/main.js mcp
```

`index`、`update` 和 `status` 的路径参数可选，默认是当前目录；三者都接受 `--json`。`index` 与 `update` 执行相同的刷新操作；`status` 比较当前 Git commit 与索引 commit；`list` 读取宿主本地注册表并接受 `--json`；`mcp` 启动 stdio Server。CLI 不会请求模型推断业务能力，也不会生成文档。

## 本地数据与安全

Archctx 在本地运行，并继承宿主进程的文件系统权限。Archctx CLI 和 MCP Server 不上传源码，也不要求 OpenAI、Anthropic 或其他模型 API Key。业务语义解释使用编码 Agent 宿主已经提供的模型会话。宿主和 Graph 后端的行为仍由各自配置决定。

Archctx 默认不提供额外沙箱。它不是安全边界：索引敏感代码前，请检查宿主进程可以读取哪些仓库、可以写入哪些位置。

`ARCHCTX_ALLOWED_ROOTS` 是可选的纵深防御限制。使用操作系统的路径分隔符配置一个或多个允许根目录，例如在 macOS 或 Linux 上：

```bash
export ARCHCTX_ALLOWED_ROOTS=/workspace/service-a:/workspace/service-b
```

变量未设置时，Archctx 不增加根目录限制；配置为空值时拒绝所有仓库访问。访问仓库时会规范化配置的根目录，显式传入的仓库路径不会扩大该范围。

ARCHCTX_ALLOWED_ROOTS 会拒绝静态符号链接逃逸，但 Archctx 无法防御以同一操作系统用户身份运行、并发重命名已授权目录的其他进程。

本地文件包括：

```text
<repository>/.codebase-memory/graph.db.zst
<repository>/.archctx/manifest.json
<repository>/.archctx/project-snapshot.json
<repository>/.archctx/capability-profile.json
~/.archctx/registry.sqlite                 # Codex 与 CLI 默认位置
${CLAUDE_PLUGIN_DATA}/registry.sqlite      # Claude Code 插件
```

两个宿主注册表不会自动合并。有关安全更新支持范围和私密漏洞报告入口，请参阅 [SECURITY.md](SECURITY.md)。不要在公开 issue 中粘贴 secret 或私有源码。

## 能力状态

| 能力 | 状态 | 边界 |
| --- | --- | --- |
| 精确目录 Graph 索引与确定性快照 | 已实现 | 只索引当前项目范围；所属 Git 根目录仅用于身份和版本信息。 |
| 每仓库 manifest、snapshot 与 capability profile | 已实现 | 本地派生文件与特定索引 commit 绑定。 |
| 宿主本地多仓库注册表 | 已实现 | 同一宿主内的一个 Archctx MCP Server 可以查询多个仓库。 |
| 能力 profile 字段/引用校验 | 已实现 | 保存时要求非空入口/证据字段、有效置信度及指向选中仓库/索引 commit 的证据引用；不会验证文件、符号或关系是否存在。 |
| 需求排序、近似 ContextPack 大小策略与证据追踪 | 已实现 | ContextPack JSON 具有从“每个请求 Token 四个字符”近似策略计算出的精确字符上限；MCP 工具会暴露已确认、推断、不确定、过期和截断状态。 |
| Codex 与 Claude Code 本地插件包 | 已实现 | 已包含 manifest、两个 Skills、一个 MCP bundle 及本地 marketplace 元数据。 |
| 自然语言 Skill 选择 | 部分实现 | 选择属于宿主模型行为；“使用 Archctx”等措辞有帮助，但不保证一定调用。 |
| 完整业务能力提取 | 部分实现 | 覆盖范围和标签取决于当前 Agent 对源码的遍历及证据质量。 |
| 跨宿主或跨机器注册表同步 | 未实现 | Codex、Claude Code 和其他机器各自保留独立本地状态。 |
| 托管服务与 npm 包分发 | 未实现 | 目前从本地 checkout 安装，不提供托管控制平面。 |

## 限制

| 限制 | 实际影响 |
| --- | --- |
| 兼容的 Graph 可执行文件是外部依赖 | 安装固定且经过测试的 `codebase-memory-mcp@0.9.0`；其他 `0.9.x` 版本尚未验证，也不保证兼容。 |
| 自然语言路由不具有确定性 | 需要可预测性时，优先显式调用命令、Skill 或 MCP 工具。 |
| 仓库 commit 与能力 commit 可以分别过期 | 工作区/索引 commit 不匹配时会过期；能力绑定旧索引 commit 时同样过期且不能保持已确认状态。请重新收集证据并保存能力；只重新索引不会重新校验能力。 |
| 能力描述与证据引用由 Agent 提供 | Agent 工作流应收集真实的源码/Graph 证据，但保存时不会解引用校验。请使用返回的 commit、文件、符号和关系核对重要结论。 |
| 注册表位于宿主本地 | 在其他宿主或机器上重新索引；当前没有自动同步。 |
| 不提供自动仓库发现或索引降级方案 | 主动登记目标仓库；失败不代表可以扫描相邻目录。 |
| 不提供额外沙箱 | 文件系统暴露范围由宿主进程决定，可用 `ARCHCTX_ALLOWED_ROOTS` 进一步缩小。 |

## 开发与验证

使用干净的依赖安装：

```bash
npm ci
npm run verify
```

`npm run verify` 会执行类型检查、单元测试、TypeScript 构建、插件 bundle 重建以及第三方 notices 再生成。不要手工编辑 `plugins/archctx/mcp/archctx.mjs`。

真实 Graph 端到端测试要求 `PATH` 中存在 `codebase-memory-mcp@0.9.0`：

```bash
npm run test:e2e
```

常用的聚焦命令：

```bash
npm run build:plugin
claude plugin validate --strict ./
npm run verify:claude-transcript -- /absolute/path/to/session.jsonl
```

## 贡献、安全、第三方声明与许可证

- 提交聚焦变更前，请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- 按 [SECURITY.md](SECURITY.md) 的说明私密报告漏洞，绝不要提交公开 issue。
- 发布变更记录在 [CHANGELOG.md](CHANGELOG.md)。
- bundle 中的依赖及许可证文本列在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- Archctx 采用 MIT License 发布；完整条款见 [LICENSE](LICENSE)。
