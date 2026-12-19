[English](./CONTRIBUTING.md) | 简体中文

# 为 pi-oppi-compat 贡献

感谢你帮助改进 `pi-oppi-compat`。本文档说明仓库规则、开发流程、验证命令与发布流程，确保改动始终保持确定性、零依赖，并且可以安全地运行在真实的 Pi 宿主中。

## 仓库目录

```text
pi-oppi-compat/
├── src/                       所有运行时行为的唯一事实源
│   ├── types.ts               共享契约、配置默认值、环境变量键、分支状态
│   ├── text-utils.ts          Unicode 码点、UTF-8 边界、截断辅助
│   ├── process-control.ts     /proc 解析、身份校验、分级信号
│   ├── output-lease.ts        私有输出目录、.lease 文件、清理
│   ├── state-prompt.ts        配置、分支状态、跟踪器、提示词段落、/oppi
│   ├── bash-engine.ts         增强的 bash 执行、流式预览、日志
│   ├── file-tools.ts          read/edit/write 包装与失败诊断
│   └── index.ts               注册扩展的模块化入口
├── extension/
│   └── pi-oppi-compat.ts      生成的单文件扩展；切勿手工编辑
├── scripts/
│   └── build-single-file.mjs  确定性构建器与逐字节 --check 守护
├── tests/                     单元测试、双入口一致性、真实 Pi RPC、pi-lens 共存
├── package.json               npm 与 Pi 1.10 包清单
├── tsconfig.json              类型检查配置
├── CONTRIBUTING.md
├── LICENSE
└── README.md
```

## 基本规则

1. **修改 `src/*`，绝不修改 `extension/pi-oppi-compat.ts`。** 该扩展是生成产物。所有改动都必须在 `src/*` 中进行，再用 `npm run build:extension` 重新构建。提交之前 `npm run check:extension` 必须打印 `OK`。
2. **遵守导入白名单。** 生成代码只允许导入 `node:*`、`@earendil-works/pi-coding-agent` 与 `typebox`。后两个包由宿主提供，必须留在 `peerDependencies` 中并使用 `"*"`，绝不能放进 `dependencies`，也不能打包进产物。
3. **零第三方运行时依赖。** 不要把运行时包加入 `dependencies`。构建器本身也只使用 Node 内置模块。如果某项改动看起来需要外部包，请先开 issue 讨论。
4. **保持导出契约。** `src/index.ts` 与生成的扩展必须暴露相同的运行时接口：72 个具名导出加 `default`（共 73 个运行时导出键）。双入口测试会锁定确切的数量、名称与允许的导入。如果公共 API 发生变化，请有意识地同步更新这些测试。
5. **保持测试隔离与离线。** 测试不得触碰个人 Pi 配置，不得调用真实 LLM 提供方，并且必须清理临时目录与子进程。请使用临时的 `HOME`、`--agent-dir` 与 `--session-dir` 目录树。
6. **不提交密钥与个人路径。** 绝不在源码、测试、文档或提交信息中提交凭据、令牌、机器相关的绝对路径、用户名或内部主机名。
7. **维护 Git 历史。** 不要对共享分支强制推送、不要改写已发布的历史、不要删除仓库历史。

## 开发环境

- **Node.js `>=22.19.0`** 与 npm。源码使用可擦除的 TypeScript 语法，由 Node 原生类型剥离直接执行；`src/` 与 `tests/` 都不需要编译步骤。
- **Pi 1.10+**，需要可解析的 Pi CLI（`PI_BIN` 或 `PATH` 上的 `pi`），以及可解析的 `@earendil-works/pi-coding-agent` 包目录（包含 `dist/index.js`、`dist/core/system-prompt.js` 与 `node_modules/@earendil-works/pi-ai/dist/index.js`），才能进行完整的宿主验证。
- **`pi-lens 4.6.2`**，需要可解析的入口（`PI_LENS_ENTRY` 或代理目录下的 npm 树），以及集成测试会在同一 `node_modules` 目录下断言并要求存在的三个同目录扩展包：`pi-context-view`、`pi-diff-review` 与 `modern-web-guidance`。
- 扩展与单元测试套件无需安装步骤，因为本项目没有运行时依赖，也不要求本地 `node_modules`。`@earendil-works/pi-coding-agent` 与 `typebox` 由宿主在运行时提供。

## 构建、校验与测试

请在仓库根目录执行：

```bash
npm run build:extension   # 从 src/* 重新生成 extension/pi-oppi-compat.ts
npm run check:extension   # 逐字节漂移校验；成功时打印 OK
npm test                  # node --test tests/*.test.ts
npm pack --dry-run        # 核对发布压缩包内容
```

`npm run check:extension` 必须报告 `OK` 并以 `0` 退出。`tests/integration.test.ts` 也会执行漂移校验，因此未重新构建的扩展会让测试套件失败。`prepack` 会自动执行 `npm run check:extension`，防止过期构建被打包或发布。

`npm test` 共执行 251 项测试。只有完整的宿主前提全部解析成功时，全部 251 项才会运行且 0 跳过：可执行的 Pi CLI（`PI_BIN` 或 `PATH` 上的 `pi`）、包含 `dist/index.js`、`dist/core/system-prompt.js` 与 `node_modules/@earendil-works/pi-ai/dist/index.js` 的 Pi 包目录，以及 `pi-lens 4.6.2` 入口，且其同级 `node_modules` 目录中也包含 `pi-context-view`、`pi-diff-review` 与 `modern-web-guidance`。在没有 Pi 或 `pi-lens` 的标准 CI 宿主上，244 项纯 Node 与离线替身双入口测试会完整运行，只会自动跳过 7 项依赖真实外部 Pi CLI 或 `pi-lens` 的集成测试。缺少 Pi CLI 或缺少 `pi-lens` 主入口时，受影响的宿主测试会自动跳过；但如果 `pi-lens` 主入口存在而三个同目录扩展包中任意一个缺失，共存集成测试会实际运行并判定契约断言失败，而不是跳过。

`npm pack --dry-run` 只应列出：

- `package.json`
- `README.md`
- `README.zh-CN.md`
- `LICENSE`
- `extension/pi-oppi-compat.ts`

测试、构建脚本与贡献者文档通过 `files` 字段被有意排除在 npm 压缩包之外。

### 单文件生成契约

`scripts/build-single-file.mjs` 按 `DEFAULT_MODULE_ORDER` 中声明的固定顺序（`types`、`text-utils`、`process-control`、`output-lease`、`state-prompt`、`bash-engine`、`file-tools`、`index`）内联各模块，剥离相对导入与再导出，合并外部导入，并拒绝：

- 重复的顶层声明，
- 残留的相对导入或再导出，
- 白名单之外的外部模块标识符。

输出是确定性的，并由 `--check` 逐字节比对。`--out <path>` 与 `--root <dir>` 仅用于隔离的构建器实验；常规改动一律以默认的 `extension/pi-oppi-compat.ts` 为目标。

## 测试用的宿主路径与环境变量覆盖

集成测试套件通过环境变量与临时目录隔离运行时状态：

| 名称 | 用途 |
| --- | --- |
| `PI_CODING_AGENT_DIR` | 为所启动的会话提供隔离的 Pi 代理目录 |
| `PI_LENS_HOME` | 隔离的 `pi-lens` 状态目录 |
| `PI_LENS_DISABLE_TOOL_INSTALL` | 防止测试会话安装 `pi-lens` 工具链（`1`） |
| `PI_OPPI_OUTPUT_DIR` | 测试临时目录树内的私有输出目录 |
| `PI_OPPI_DEFAULT_ENABLED`、`PI_OPPI_PROMPT_MODE`、`PI_OPPI_MAX_OUTPUT_CHARS`、`PI_OPPI_MAX_LOG_*` | 按测试覆盖扩展行为 |
| `XDG_CONFIG_HOME`、`XDG_CACHE_HOME`、`XDG_STATE_HOME` | 隔离的 XDG 位置 |
| `PI_BIN` | 真实宿主集成测试使用的 Pi CLI 可执行文件路径；未设置时从 `PATH` 解析 `pi` |
| `PI_CODING_AGENT_PKG` | `@earendil-works/pi-coding-agent` 包目录路径（必须包含 `dist/index.js`）；未设置时由 `PI_BIN` 与 `node_modules` 推导 |
| `PI_LENS_ENTRY` | `pi-lens` 入口文件（`dist/index.js`）路径；未设置时从 `PI_CODING_AGENT_DIR/npm/node_modules/pi-lens`（或默认的 `$HOME/.pi/agent` 目录树）解析 |
| `HARNESS_PI_INDEX`、`HARNESS_PI_AI_INDEX` | 传给共存回归测试框架的入口点 |

`tests/integration.test.ts` 在加载时通过 `PI_BIN`、`PI_CODING_AGENT_PKG` 与 `PI_LENS_ENTRY` 解析宿主程序与包根目录，这些变量未设置时回退到 `PATH` 与 Pi 代理目录。其余常量（`PI_PACKAGE_DIR`、`PI_INDEX`、`PI_AI_INDEX`、`PI_LENS_PACKAGE`、`THIRD_PARTY_PACKAGES`）均由上述解析结果派生。如果你的 Pi CLI、Pi 包目录或 `pi-lens` 安装位于其他位置，请在运行 `npm test` 前设置对应的覆盖变量；当 Pi CLI 或 `pi-lens` 主入口无法解析时，受影响的宿主集成测试会被跳过，而不是依赖硬编码路径。如果 `pi-lens` 主入口可以解析，但其同级 `node_modules` 目录缺少 `pi-context-view`、`pi-diff-review` 或 `modern-web-guidance`，共存集成测试不会被跳过，而是判定契约断言失败。

## 依赖与兼容策略

- `package.json` 只在 `peerDependencies: "*"` 中声明 `@earendil-works/pi-coding-agent` 与 `typebox`。Pi 对受管包会抑制自动对等安装，因此这两个包由宿主解析。
- 不要新增 `dependencies`。如果未来某项功能确实需要依赖，必须先经过讨论，并且该依赖需要随压缩包一起发布，这与当前零依赖的设计相冲突。
- 保持 `pi-lens` 行为：`edit` 在启用与禁用模式下都必须透传 `range`，执行也必须继续尊重对 `event.input` 的原地修改以及按调用解析的 `ctx.cwd` 委派。
- 保持无损提示词行为：`compat` 模式不得返回替换用的 `systemPrompt`，不得修改 `customPrompt`，并且必须尊重 `forceSystemPrompt` 与已存在的段落内容。
- 当身份为 `reused` 或 `unknown` 时，进程处理必须保持失败即关闭；绝不向未经验证的 PID 发送信号。

## 发布流程

发布由 `.github/workflows/release.yml` 负责，包含三个按 `verify` → `publish` → `release` 顺序排列的任务：

- **`verify`**：对 `workflow_dispatch` 与 tag 推送都会运行。它执行只读校验：当触发引用是 `v*` tag（包括针对 tag 引用手动发起的 `workflow_dispatch`）时，校验 tag 与 `package.json` 一致；随后运行 `npm run check:extension`、`npm test`、精确 5 文件的 `npm pack --dry-run` 校验，以及使用隔离的空 npmrc 执行 `npm publish --dry-run --access public`。真实的 npm 发布与 GitHub Release 创建只在针对 `refs/tags/v*` 的 `push` 事件上运行；在 `main` 上执行 `workflow_dispatch` 时只走完 `verify`，绝不会触碰 OIDC 或 `NPM_TOKEN` 密钥。
- **`publish`**：只对推送的 `v*.*.*` tag 运行（`needs: verify`）。它会再次校验 tag 与 `package.json` 版本一致、漂移检查与压缩包白名单，然后发布到 `https://registry.npmjs.org/`：使用 npm Trusted Publishing（通过 `id-token: write` 走 OIDC，`npm publish --provenance --access public`），或在配置了仓库密钥时使用 `NPM_TOKEN`。
- **`release`**：只对推送的 `v*.*.*` tag 运行（`needs: publish`）。它是一个独立的、拥有 `contents: write` 权限的任务，通过 `gh release create "$TAG_NAME" --verify-tag --generate-notes` 创建 GitHub Release，因此可以在发布成功后独立重试，而无需重新发布 npm 包。

发布新版本的步骤：

1. 按语义化版本更新 `package.json` 中的版本号（并在发布说明或更新日志中记录面向用户的变化）。
2. 运行 `npm run build:extension`、`npm run check:extension`、`npm test` 与 `npm pack --dry-run`；确认压缩包只包含预期的五个文件。
3. 将版本号变更与重新构建的扩展提交到默认分支。
4. 创建并推送一个与 `vX.Y.Z` 匹配的附注 tag（例如 `v0.1.0`），tag 版本需与 `package.json` 一致。
5. 推送会依次触发 `verify`、`publish`，然后独立的 `release` 任务；不要在工作站上手动执行 `npm publish`。

## 拉取请求清单

- [ ] 运行时改动位于 `src/*`；`extension/pi-oppi-compat.ts` 已用 `npm run build:extension` 重新生成。
- [ ] `npm run check:extension` 打印 `OK`。
- [ ] `npm test` 通过，包含双入口一致性与漂移检查。
- [ ] 行为变化已补充或更新测试，相关处覆盖禁用状态下的委派与 `pi-lens` 的 `range` 透传。
- [ ] 没有新增运行时依赖；导入保持在白名单内。
- [ ] 公共导出保持 72 个具名导出加 `default`，或已同步、有意识地更新一致性测试。
- [ ] 文档（`README.md`、`CONTRIBUTING.md`、环境变量表、斜杠命令说明）反映了行为变化。
- [ ] `npm pack --dry-run` 只列出 `package.json`、`README.md`、`README.zh-CN.md`、`LICENSE` 与 `extension/pi-oppi-compat.ts`。
- [ ] 被跟踪的文件中不含密钥、个人路径、用户名或机器相关的宿主细节。
- [ ] PR 描述说明了动机、行为变化、所执行的验证以及任何已知边界。

参与贡献即表示你同意你的贡献以 [MIT License](./LICENSE) 授权。
