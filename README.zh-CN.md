<div align="center">

# pi-oppi-compat

**面向 Pi 1.10+ 的 harness 增强扩展：智能 `bash` 截断、进程组安全、紧凑文件工具与无损提示词控制。**

[![CI](https://img.shields.io/github/actions/workflow/status/SeverusZh/pi-oppi-compat/ci.yml?style=flat-square&label=CI)](https://github.com/SeverusZh/pi-oppi-compat/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/pi-oppi-compat?style=flat-square&label=npm)](https://www.npmjs.com/package/pi-oppi-compat)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.19.0-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Pi](https://img.shields.io/badge/Pi-1.10%2B-6E56CF?style=flat-square)](https://pi.dev/packages)
[![Zero runtime dependencies](https://img.shields.io/badge/runtime_deps-0-brightgreen?style=flat-square)](package.json)

[English](./README.md) | 简体中文

</div>

---

## 目录

- [为什么选择 pi-oppi-compat？](#为什么选择-pi-oppi-compat)
- [核心特性](#核心特性)
- [快速开始](#快速开始)
- [斜杠命令](#斜杠命令)
- [环境变量](#环境变量)
- [架构](#架构)
- [开发与验证](#开发与验证)
- [已知边界](#已知边界)
- [贡献与许可证](#贡献与许可证)

---

## 为什么选择 pi-oppi-compat？

`pi-oppi-compat` 把一套原型 harness 扩展中的生产级防护整理成独立、MIT 协议开源的 Pi 1.10 扩展包。它的灵感来自 **Hugging Face 的 [`oppi`](https://github.com/huggingface/oppi)**（参见博客 [Introducing oppi](https://huggingface.co/blog/harness-hub/introducing-oppi-a-pi-plugin-optimized-for-the-har)）：本项目把其中经过验证的核心工具增强思路带到 Pi 1.10+，并重点补齐与 Orca（无损 System Prompt、保留 ACP、`--skill`、`AGENTS.md`）以及 `pi-lens` 等第三方包的完整兼容，让这些增强可以安心运行在真实的 Pi 宿主中，同时避免扩展与宿主既有特性、社区包相互冲突。

| 关注点 | 常见原型做法 | pi-oppi-compat |
| --- | --- | --- |
| 灵感来源与许可 | 依附于内部或未公开的 harness 分支 | 受 Hugging Face 的 [`oppi`](https://github.com/huggingface/oppi) 启发，将核心工具增强思路带入 Pi 1.10+，补齐 Orca 与 `pi-lens` 兼容，以 MIT 协议从单一源码树开源发布 |
| System Prompt | 替换整个提示词，或直接返回全新的 `systemPrompt`，导致 `--append-system-prompt`、ACP、`--skill` 与 `AGENTS.md` 上下文丢失 | `compat` 模式只追加自己的段落 `pi_oppi_compat_guidelines`，从不返回替换提示词，并尊重 `forceSystemPrompt` |
| 生态共存 | 假定自己独占 `read`/`edit`/`bash` 的行为 | 保留 `pi-lens` 的 `range` 透传与对 `event.input` 的原地修改；已验证可与 `pi-lens 4.6.2`、`pi-context-view`、`pi-diff-review` 和 `modern-web-guidance` 共存 |
| 运行时体积 | 引入第三方包，或依赖相对路径导入 | 零第三方运行时依赖：仅使用 `node:*` 与宿主提供的 `@earendil-works/pi-coding-agent`、`typebox` |
| 进程清理 | 不做身份校验就直接结束 PID 或进程组 | 发信号前先核对 Linux `/proc/<pid>/stat` 中的启动时间；被复用的 PID 或身份不明的 PID 一律不发信号 |
| 输出与日志 | 截断会切坏字符，日志无限堆积 | 按码点安全的 `head-tail` / `tail-only` 截断、环形缓冲流式日志、私有 `0700` 输出目录与 `0600` 日志及 `.lease` 文件、原子租约发布与跨会话清理 |
| 打包方式 | 手工维护、容易漂移的单体文件 | 由 `src/*` 确定性构建为单个自包含文件，并由 `npm run check:extension` 逐字节校验 |

---

## 核心特性

| # | 能力 | 带来什么 |
| --- | --- | --- |
| 1 | 智能 `bash` 截断与流式日志持久化 | 行感知的 `head-tail` / `tail-only` 输出、码点安全、O(1) 环形缓冲、原子 `.lease` 清理 |
| 2 | 进程组生命周期与安全升级 | 基于 `/proc` 校验的组长身份、明确区分前台与后台、超时保活、`/oppi cleanup` |
| 3 | 紧凑文件工具与 `closestMatch` | `read` 中的真实图像识别、紧凑的 `edit` 差异与 `range` 透传、前置的完整参数校验 |
| 4 | 无损 System Prompt 与 `/oppi` 实时控制 | 默认 `compat` 模式仅追加自有段落；按分支独立开关与提示词模式切换 |
| 5 | 零依赖的确定性单文件构建 | 以 `src/*` 为唯一源码树生成 `extension/pi-oppi-compat.ts`，并用逐字节 `--check` 守护 |
| 6 | 严格的宿主与生态兼容 | 保留 `pi-lens` 读取覆盖与 `range`，可与多个扩展共存，关闭时完整交还原生实现 |

### 1. 智能 `bash` 截断与流式日志持久化

- **截断策略。** 策略按命令类别选择：文件查看类命令（如 `cat`、`head`、`tail`、`grep`、`awk`、`sed`、`find`）使用 `tail-only`，可识别的构建、测试与日志类命令（如 `npm`、`pytest`、`node --test`、`git log` / `git diff`）使用 `head-tail`；其他命令回退为 `tail-only`，且 `maxOutputChars < 128` 时同样强制使用 `tail-only`。`head-tail` 保留完整的头部行、一条省略提示与完整的尾部行；`tail-only` 保留末尾行。两种策略下都优先保留完整行，但若某单行本身就超出字符预算，仍会将其截为部分行，以确保硬性输出预算得到执行。文本按 Unicode 码点度量与切片，因此代理对和多字节 UTF-8 序列绝不会被拆开；`maxChars = 1` 时仍能返回一个完整的 emoji。
- **进度安全的输出。** 回车进度条会在截断前被折叠。干净的截断文本保存在 `structuredContent.output` 中；省略提示与摘要说明只出现在面向模型的 `content` 或 `details` 里。
- **流式日志。** 大输出会写入私有输出目录（新建目录权限为 `0700`），日志文件为 `0600`，`.lease` 租约文件也为 `0600`。实时 `onUpdate` 预览以异步方式读取日志，带有重入保护，并在 `execute` 结束后停止。
- **原子租约与清理。** 租约发布先写入目标 `.lease`，再暴露 `.full.log`，失败时回滚。清理只处理 `pi-oppi-compat-*.full.log` 文件与已确认为 `dead` 的租约；`active`、`unknown`、`.run.log` 及非本扩展拥有的文件都会被保留。删除前会再次核对目录、文件名前缀与文件类型，并拒绝符号链接或被替换的目录。

### 2. 进程组生命周期与安全升级

- **独立进程组。** 每条 `bash` 命令都在自己的进程组中运行（默认超时 `300s`，最大 `86400s`）。
- **Linux `/proc` 身份校验。** 进程身份通过 `/proc/<pid>/stat` 的 `starttime` 核对，结果为 `exited`、`matched`、`reused` 或 `unknown`。对被复用的组长 PID（包括 `starttime` 冲突）绝不发送信号，也不会匹配过期的成员记录。
- **前台与后台。** 跟踪条目区分 `lifecycle: "foreground"` 与保留的后台进程组。超时时终止前台进程组，同时保留仍在运行的后台子进程。
- **失败即关闭的升级策略。** 超时升级是分级的：先 `SIGTERM`，在 Linux 上且信号未被忽略时再发 `SIGKILL`。如果 `/proc` 读取失败、租约损坏或身份变为 `unknown`，扩展会停止发信号、继续跟踪，并如实报告该状态。
- **`/oppi cleanup`。** 仅终止当前会话已跟踪的后台进程组。它绝不会杀死仍在运行的前台命令，不会重复报告未确认的进程组，并且在回合进行中也能工作。

### 3. 紧凑文件工具与 `closestMatch`

- **参数归一化。** 标准键优先于别名；别名（`cmd`、`script`、`timeout_seconds`、`timeoutSeconds`、`timeout_sec` 以及文件工具的对应别名）只在标准键缺失或为空时生效。所有校验错误会在任何原生工具运行之前一次性汇总报告，包括嵌套的 `edits[]` 条目与 JSON 字符串形式的编辑数组。
- **`read`。** 仅对真实的图像结果改写图像路径：真实的图像内容块、`structuredContent.type === "image"` 或 `details.imageUnsupportedByModel`。普通源码文件即便恰好包含 `"Read image file ["` 也不会被改动。
- **`edit`。** 成功的编辑会保留原生 `details` 与 `details.diff`，同时面向模型的内容会得到一段紧凑的、按码点截断的差异（`PI_OPPI_EDIT_SNIPPET_CHARS`，默认 `1200`）以及替换计数。匹配失败时，`closestMatch` 最多采样 256 KB，跳过含 NUL 字节的二进制文件，在采样前后检查中止信号，并将回显行限制在 200 个码点内。来自 `pi-lens` 的嵌套 `range` 值在启用与禁用状态下都会透传。
- **`write`。** 返回行数与 UTF-8 字节数，同时保留原生 `details`。行数语义：空内容为 `0` 行；否则按 `\n` 切分，末尾换行会额外算作一个空行。
- **`pi-lens` 共存。** 无论启用还是禁用，执行都会委派给在当前调用 `ctx.cwd` 下解析出的原生工具工厂，从而保留 `pi-lens` 的读取覆盖及其对 `event.input` 的原地修改。

### 4. 无损 System Prompt 与 `/oppi` 实时控制

- **默认 `compat` 模式。** 仅添加一个唯一命名的段落 `pi_oppi_compat_guidelines`，其内容根据会话实际可见的工具生成。它从不设置或返回替换用的 `systemPrompt`；如果存在 `forceSystemPrompt`，则保持提示词原样，并在 `/oppi status` 中报告这一状态。
- **段落礼仪。** 同名段落只在缺失、为空或逐字节相同时才写入；已有的外部内容与 `customPrompt` 都会被保留。
- **`minimal` 模式。** 向 `customPrompt` 追加简明的工具指引，并发布只列出可见工具的 `pi_oppi_compat_tools` 段落。显式传入的空 `selectedTools` 会被尊重；`hiddenTools` 会被过滤；只有 `selectedTools === undefined` 时才使用默认工具集。
- **按分支持久化的状态。** `/oppi on|off|prompt <compat|minimal>` 需要会话处于空闲状态，并通过 `pi.appendEntry` 记录一条 `pi-oppi-compat:branch-state` 条目（`schemaVersion: 1`）。`session_start` 与 `session_tree` 会依据当前分支重建状态。禁用时，四个工具全部完整委派给 Pi 的原生实现。

### 5. 零依赖的确定性单文件构建

- `src/*` 是唯一事实源；`scripts/build-single-file.mjs` 按固定顺序内联模块，并剥离相对导入与再导出。
- 构建会拒绝重复的顶层声明、残留的相对导入，以及 `node:*`、`@earendil-works/pi-coding-agent`、`typebox` 之外的外部导入。
- `extension/pi-oppi-compat.ts` 以逐字节确定的方式生成。仅当已提交文件与源码完全一致时，`npm run check:extension` 才会打印 `OK`。
- 模块化入口（`src/index.ts`）与生成的扩展暴露相同的运行时接口：72 个具名导出加 `default`（共 73 个运行时导出键），由双入口回归测试锁定。

### 6. 严格的宿主与生态兼容

- 宿主包在 `peerDependencies` 中以 `"*"` 声明，既不会被打包，也不会被列为运行时依赖，符合 Pi 1.10 的包规则。
- 发布压缩包只包含生成的扩展、`README.md`、`README.zh-CN.md`、`LICENSE` 与 `package.json`；测试与本地工具链不会进入用户的 `node_modules`。
- 扩展与 `pi-lens 4.6.2` 的读取守卫覆盖以及 `range`/`out_of_range` 语义配合良好，并可与 `pi-context-view`、`pi-diff-review`、`modern-web-guidance` 等扩展一同加载。

---

## 快速开始

**环境要求：** Pi 1.10 或更高版本，Node.js `>=22.19.0`。

### 方式一：作为 Pi 包安装，推荐使用

```bash
pi install npm:pi-oppi-compat
```

Pi 会把该包记录在 `~/.pi/agent/settings.json` 中，将其安装到 Pi 的 npm 目录下，并加载清单里 `pi.extensions` 声明的扩展。需要可复现安装时，请固定版本：

```bash
pi install npm:pi-oppi-compat@0.1.0
```

### 方式二：在 `settings.json` 中注册扩展文件

将单文件扩展复制或软链接到 Pi 的扩展目录：

```bash
mkdir -p ~/.pi/agent/extensions
cp extension/pi-oppi-compat.ts ~/.pi/agent/extensions/pi-oppi-compat.ts
```

然后在 `~/.pi/agent/settings.json` 中列出它（路径以代理目录为基准解析，同时支持绝对路径与 `~`）：

```json
{
  "extensions": [
    "~/.pi/agent/extensions/pi-oppi-compat.ts"
  ]
}
```

修改设置后重启 Pi 或执行 `/reload`。如果不想复制文件，也可以直接注册你本地检出的绝对路径。

### 方式三：使用 `-e` 临时试用

在不修改设置的前提下，用已发布的包或本地检出为单次调用加载扩展：

```bash
# 直接从 npm 加载
pi -e npm:pi-oppi-compat

# 或直接从本地检出加载
pi -e ./extension/pi-oppi-compat.ts
```

普通的 `-e` 运行仍会共用你默认的 `~/.pi/agent` 配置、会话与 `pi-lens` 状态。若需要完全不触碰既有状态的隔离试用，请把 `HOME`、代理目录、会话目录、`pi-lens` 主目录、输出目录与 XDG 目录都指向一个临时目录树：

```bash
REPO_DIR="$(pwd)"   # 请在 pi-oppi-compat 检出根目录执行
TRIAL_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pi-oppi-trial-XXXXXX")"
mkdir -p "$TRIAL_DIR/home" "$TRIAL_DIR/agent" "$TRIAL_DIR/sessions" "$TRIAL_DIR/lens"

HOME="$TRIAL_DIR/home" \
PI_CODING_AGENT_DIR="$TRIAL_DIR/agent" \
PI_LENS_HOME="$TRIAL_DIR/lens" \
PI_LENS_DISABLE_TOOL_INSTALL=1 \
PI_OPPI_OUTPUT_DIR="$TRIAL_DIR/output" \
XDG_CONFIG_HOME="$TRIAL_DIR/home/.config" \
XDG_CACHE_HOME="$TRIAL_DIR/home/.cache" \
XDG_STATE_HOME="$TRIAL_DIR/home/.local/state" \
  pi --offline --no-extensions \
  --agent-dir "$TRIAL_DIR/agent" \
  --session-dir "$TRIAL_DIR/sessions" \
  -e "$REPO_DIR/extension/pi-oppi-compat.ts"

# 试用结束后清理全部临时内容
rm -rf "$TRIAL_DIR"
```

### 卸载与回滚

- 若作为包安装：`pi remove npm:pi-oppi-compat`。
- 若在 settings 中注册：删除 `~/.pi/agent/extensions/pi-oppi-compat.ts` 并移除对应的 `extensions` 条目。
- 状态只保存在会话分支中类型为 `pi-oppi-compat:branch-state` 的条目里；移除扩展后即恢复 Pi 的原生行为。
- 可选的日志清理：从输出目录（默认 `~/.local/state/pi-oppi-compat/output`）中删除 `pi-oppi-compat-*` 日志与 `.lease` 文件。如果你把 `PI_OPPI_OUTPUT_DIR` 指向了一个已存在的非私有目录，扩展文件会存放在其下的 `.pi-oppi-compat-output` 子目录中。

---

## 斜杠命令

| 命令 | 需要空闲会话 | 说明 |
| --- | --- | --- |
| `/oppi` 或 `/oppi status` | 否 | 显示 `enabled`、`promptMode`、已跟踪进程数，以及是否检测到外部的 `forceSystemPrompt` |
| `/oppi on` | 是 | 启用兼容模式并持久化分支状态 |
| `/oppi off` | 是 | 禁用兼容模式；四个工具全部完整委派给 Pi 的原生实现 |
| `/oppi prompt compat` | 是 | 切换到无损的 `compat` 提示词模式（以独立段落追加 `pi_oppi_compat_guidelines`） |
| `/oppi prompt minimal` | 是 | 切换到精简提示词模式，并生成 `pi_oppi_compat_tools` 段落 |
| `/oppi cleanup` | 否 | 终止当前会话所有已跟踪的后台进程组，不动仍在运行的前台命令，并报告终止结果仍未确认的进程组 |

---

## 环境变量

所有变量都在扩展加载时解析。无效值会回退到默认值。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PI_OPPI_BASH_TIMEOUT_SEC` | `300` | `bash` 的默认超时秒数 |
| `PI_OPPI_MAX_OUTPUT_CHARS` | `12000` | 仅从命令输出本身保留的最大码点数；追加的截断提示与日志路径提示不计入此预算。`head-tail` 至少需要 `128`，更小的值会回退为 `tail-only` |
| `PI_OPPI_OUTPUT_DIR` | `$HOME/.local/state/pi-oppi-compat/output` | 私有输出目录。必须为绝对路径；空值或相对路径会回退到默认值。解析结果若落在共享临时根目录（`/`、`/tmp`、`/private/tmp`、`/var/tmp`、`/dev/shm` 或平台临时目录），同样会回退到默认私有目录；如果该最终回退目标本身仍是共享根目录或无法创建、准备，目录准备阶段仍会抛出错误，而不会写入不安全位置。新建目录以 `0700` 创建；已存在的私有目录（组与其他用户权限位均为零）会被直接复用而不执行 `chmod`，若这类已有目录不可写，错误可能延迟到实际创建日志或 `.lease` 文件时才触发；已存在的非私有用户目录会在其下创建私有的 `.pi-oppi-compat-output` 子目录 |
| `PI_OPPI_EDIT_SNIPPET_CHARS` | `1200` | `edit` 成功后返回的紧凑差异的最大码点数 |
| `PI_OPPI_DEFAULT_ENABLED` | `on` | 尚无分支状态时的初始状态；接受 `on`/`off`/`1`/`0`/`true`/`false` |
| `PI_OPPI_PROMPT_MODE` | `compat` | 初始提示词模式：`compat` 或 `minimal` |
| `PI_OPPI_MAX_LOG_FILES` | `20` | 保留的 `pi-oppi-compat-*.full.log` 文件数量上限 |
| `PI_OPPI_MAX_LOG_BYTES` | `5242880` | 单个日志的上限，同时也是本扩展保留日志的总字节预算 |
| `PI_OPPI_MAX_LOG_AGE_DAYS` | `14` | 保留的 `.full.log` 文件的最大天数 |

---

## 架构

```mermaid
flowchart TD
    subgraph SRC["唯一事实源：src/"]
        T["types.ts · text-utils.ts"]
        PC["process-control.ts"]
        OL["output-lease.ts"]
        SP["state-prompt.ts"]
        BE["bash-engine.ts"]
        FT["file-tools.ts"]
        IDX["index.ts<br/>默认导出 + 72 个具名导出"]
        T --> IDX
        PC --> IDX
        OL --> IDX
        SP --> IDX
        BE --> IDX
        FT --> IDX
    end

    IDX --> BUILD["scripts/build-single-file.mjs<br/>固定模块顺序 · 剥离相对导入 · 强制导入白名单"]
    BUILD --> DIST["extension/pi-oppi-compat.ts<br/>生成产物，零相对导入"]
    DIST --> HOST["Pi 1.10+ 宿主<br/>@earendil-works/pi-coding-agent + typebox"]
    HOST --> RUNTIME["bash/read/edit/write 钩子 · 提示词段落 · /oppi 命令"]
```

```text
pi-oppi-compat/
├── extension/
│   └── pi-oppi-compat.ts      生成的单文件扩展；切勿手工编辑
├── scripts/
│   └── build-single-file.mjs  确定性构建器与 --check 漂移守护
├── src/
│   ├── types.ts               共享契约、默认值、环境变量键、分支状态
│   ├── text-utils.ts          码点、UTF-8 边界、截断辅助
│   ├── process-control.ts     /proc 解析、进程组身份、分级信号
│   ├── output-lease.ts        私有输出目录、.lease 文件、归档与清理
│   ├── state-prompt.ts        配置、分支状态、跟踪器、提示词段落、/oppi
│   ├── bash-engine.ts         增强的 bash 执行、预览、日志、错误优先级
│   ├── file-tools.ts          read/edit/write 包装与 closestMatch 诊断
│   └── index.ts               注册扩展的模块化入口
├── tests/                     单元测试、双入口一致性、真实 Pi 1.10 RPC、pi-lens 共存
├── package.json
├── tsconfig.json
├── CONTRIBUTING.md
├── LICENSE
└── README.md
```

生成文件只导入 `node:*`、`@earendil-works/pi-coding-agent` 与 `typebox`。它的运行时导出接口与 `src/index.ts` 完全一致：72 个具名导出加 `default`，共 73 个运行时导出键。

---

## 开发与验证

```bash
# 重新生成单文件扩展
npm run build:extension

# 校验生成文件是否逐字节最新（成功时打印 OK）
npm run check:extension

# 使用 Node 原生 TypeScript 执行运行测试套件
npm test

# 在不发布的前提下检查发布压缩包内容
npm pack --dry-run
```

`npm pack --dry-run` 预期只包含 `package.json`、`README.md`、`README.zh-CN.md`、`LICENSE` 与 `extension/pi-oppi-compat.ts`。`prepack` 脚本会自动执行 `npm run check:extension`，因此一旦生成文件漂移，打包会在产出压缩包之前失败。

生成的扩展是刻意保留的 **4,847 行** 生产级防护实现（可用 `wc -l extension/pi-oppi-compat.ts` 核验）。这些体积换来了更小原型所不具备的行为：带成员记录续期的 Linux `/proc` 启动时间校验，使 PID 复用绝不会触发误杀；带发布窗口与 `dead` 清理的跨会话原子 `.lease` 文件；针对超长首行与回车进度条的码点安全流式读取；对 `range` 与原地输入修改的 `pi-lens 4.6.2` 共存兼容；对嵌套 `edits[]` 的前置聚合校验，避免原生工具执行部分编辑；以及确定、可逐字节核验、零相对导入的构建。代价是文件更大、逐行评审成本更高，这通过把所有开发集中在 `src/*` 并用测试锁定模块化入口与单文件入口之间的一致性来缓解。

测试套件要求 Node `>=22.19.0`。在安装了 Pi 1.10 与 `pi-lens 4.6.2` 的宿主上，只有完整的宿主前提全部解析成功时，`npm test` 才会跑满全部 251 项测试且 0 跳过：可执行的 Pi CLI、可解析的 Pi 包目录（包含 `dist/index.js`、`dist/core/system-prompt.js` 与 `node_modules/@earendil-works/pi-ai/dist/index.js`），以及可解析的 `pi-lens` 入口及其同目录 `node_modules` 中必需的三个同目录扩展包 `pi-context-view`、`pi-diff-review`、`modern-web-guidance`。在未安装 Pi 或 `pi-lens` 的标准 GitHub Actions 运行器上，244 项纯 Node 与离线替身双入口测试会完整运行，而 7 项依赖真实 Pi CLI 或 `pi-lens` 的宿主集成测试会自动跳过。缺少 Pi CLI 或缺少 `pi-lens` 主入口时，受影响的宿主测试会被跳过；但如果 `pi-lens` 主入口存在而三个必需的同目录扩展包中任意一个缺失，共存集成测试会实际运行并判定契约断言失败，而不是跳过。集成测试会把 `HOME`、`--agent-dir`、`--session-dir`、`PI_CODING_AGENT_DIR`、`PI_LENS_HOME`、`PI_OPPI_OUTPUT_DIR` 与 XDG 目录隔离在临时目录树中，绝不触碰你的个人代理配置，也绝不调用真实 LLM。

仓库规则、依赖策略、宿主路径配置与发布流程请参阅 [CONTRIBUTING.zh-CN.md](./CONTRIBUTING.zh-CN.md)。

---

## 已知边界

这些范围有限且已经过验证的边界如实记录在此，而不是藏在乐观假设之后：

- **Linux 专属的进程安全。** `/proc/<pid>/stat` 身份校验与 `SigIgn` 检查属于 Linux 特性。在其他平台上，进程身份会以失败即关闭的方式降级为 `unknown`，信号升级保证也不再适用。`0700`/`0600` 这类权限加固同样面向 POSIX。
- **极端进程组竞态。** 调用方在等待期间原地修改 `identity.pgid` 可能使升级发往错误目标；成员 PID 复用叠加组长退出与瞬时的 `EACCES`/`EIO` 读取失败，可能让进程组停留在 `unknown`；组长冲突又恰逢 `EPERM` 时会报告 `failed` 而非 `reused`。
- **前台条目的直接终止。** `/oppi cleanup` 会保护被显式标记为前台的条目，但直接调用 `tracker.terminate()` 或触发 `session_shutdown` 仍可能终止它们。已退出的前台命令之后的租约清理属于低频边缘情况。
- **大文件编辑诊断。** 对于超过 256 KB、且文件名本身包含类似 `edits[0].conf` 文本的文件，未经索引的多编辑错误正则可能把失败归因到错误的编辑序号。被截断的采样结尾会按 ASCII 词边界评估。
- **构建器词法与租约边缘路径。** 在 `for await (...)` 内或模板插值内，紧跟控制流右括号之后的 regex 字面量，是重复声明检测的词法盲区。在输出租约路径中，失败的 `fstat` 可能遗留临时文件。
- **离线类型检查。** 运行时执行依赖 Node 原生 TypeScript 类型剥离，不安装 `node_modules`。仅类型检查需要 `@types/node`；在缺少这些类型之前，离线编辑器可能报告找不到 Node 声明。

当前回归套件未覆盖的内容：Orca 桌面 Electron 界面渲染、非 Linux 宿主上的 `/proc` 与信号行为、真实远端 LLM 提供方的鉴权与网络调用，以及个人代理目录上的生产安装/卸载（仅由上文记录的安装命令覆盖）。

---

## 贡献与许可证

欢迎贡献。请先阅读 [CONTRIBUTING.zh-CN.md](./CONTRIBUTING.zh-CN.md)：其中说明了 `src/` 唯一事实源规则、为何 `extension/pi-oppi-compat.ts` 只能由构建生成、依赖与导入白名单、如何运行一致性测试与真实宿主测试，以及基于标签的发布流程。

`pi-oppi-compat` 以 [MIT License](./LICENSE) 发布。Copyright © 2026 SeverusZh.
