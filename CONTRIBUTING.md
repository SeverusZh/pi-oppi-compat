# Contributing to pi-oppi-compat

English | [简体中文](./CONTRIBUTING.zh-CN.md)

Thanks for helping improve `pi-oppi-compat`. This document explains the repository rules, development workflow, verification commands, and release process so changes stay deterministic, dependency-free, and safe to run inside real Pi hosts.

## Repository layout

```text
pi-oppi-compat/
├── src/                       Single source of truth for all runtime behavior
│   ├── types.ts               Shared contracts, config defaults, env keys, branch state
│   ├── text-utils.ts          Unicode code points, UTF-8 boundaries, truncation helpers
│   ├── process-control.ts     /proc parsing, identity verification, graded signals
│   ├── output-lease.ts        Private output directory, .lease files, pruning
│   ├── state-prompt.ts        Config, branch state, tracker, prompt sections, /oppi
│   ├── bash-engine.ts         Enhanced bash execution, streaming preview, logs
│   ├── file-tools.ts          read/edit/write wrappers and failure diagnostics
│   └── index.ts               Modular entry that registers the extension
├── extension/
│   └── pi-oppi-compat.ts      Generated single-file extension; never edit by hand
├── scripts/
│   └── build-single-file.mjs  Deterministic builder and byte-exact --check guard
├── tests/                     Unit, dual-entry parity, real Pi RPC, pi-lens co-host
├── package.json               npm and Pi 1.10 package manifest
├── tsconfig.json              Type-checking configuration
├── CONTRIBUTING.md
├── LICENSE
└── README.md
```

## Ground rules

1. **Edit `src/*`, never `extension/pi-oppi-compat.ts`.** The extension is a generated artifact. Every change must be made in `src/*` and rebuilt with `npm run build:extension`. `npm run check:extension` must print `OK` before you commit.
2. **Keep the import whitelist.** Generated code may import only `node:*`, `@earendil-works/pi-coding-agent`, and `typebox`. These two packages are host-provided peers and must remain in `peerDependencies` with `"*"`, never in `dependencies` and never bundled.
3. **Zero third-party runtime dependencies.** Do not add runtime packages to `dependencies`. The builder itself uses only Node built-ins. If a change appears to need an external package, propose it in an issue first.
4. **Preserve the export contract.** `src/index.ts` and the generated extension must expose the same runtime surface: 72 named exports plus `default` (73 runtime export keys). Dual-entry tests lock the exact count, names, and allowed imports. Update those tests intentionally if the public API changes.
5. **Keep tests isolated and offline.** Tests must not touch a personal Pi profile, must not call real LLM providers, and must clean up temporary directories and child processes. Use temporary `HOME`, `--agent-dir`, and `--session-dir` trees.
6. **No secrets or personal paths.** Never commit credentials, tokens, machine-specific absolute paths, usernames, or internal hostnames in source, tests, docs, or commit messages.
7. **Preserve Git history.** Do not force-push shared branches, rewrite published history, or delete repository history.

## Development environment

- **Node.js `>=22.19.0`** with npm. The source uses erasable TypeScript syntax and is executed directly by Node's native type stripping; no compilation step is needed for `src/` or `tests/`.
- **Pi 1.10+** with a resolvable Pi CLI (`PI_BIN` or `pi` on `PATH`) and a resolvable `@earendil-works/pi-coding-agent` package directory containing `dist/index.js`, `dist/core/system-prompt.js`, and `node_modules/@earendil-works/pi-ai/dist/index.js` for full host verification.
- **`pi-lens 4.6.2`** with a resolvable entry (`PI_LENS_ENTRY` or the agent directory's npm tree), plus the three sibling extension packages that the integration test asserts and requires on disk under the same `node_modules` directory: `pi-context-view`, `pi-diff-review`, and `modern-web-guidance`.
- No install step is required for the extension and unit suites because the project has no runtime dependencies and no local `node_modules` requirement. The host supplies `@earendil-works/pi-coding-agent` and `typebox` at runtime.

## Build, check, and test

Run these from the repository root:

```bash
npm run build:extension   # regenerate extension/pi-oppi-compat.ts from src/*
npm run check:extension   # byte-exact drift check; prints OK on success
npm test                  # node --test tests/*.test.ts
npm pack --dry-run        # verify the published tarball contents
```

`npm run check:extension` must report `OK` and exit `0`. `tests/integration.test.ts` also runs the drift check, so an un-rebuilt extension fails the test suite. `prepack` runs `npm run check:extension` automatically, which prevents a stale build from being packed or published.

`npm test` exercises 251 tests in total. All 251 run with 0 skipped only when the complete host prerequisites resolve: an executable Pi CLI (`PI_BIN` or `pi` on `PATH`), a Pi package directory containing `dist/index.js`, `dist/core/system-prompt.js`, and `node_modules/@earendil-works/pi-ai/dist/index.js`, and a `pi-lens 4.6.2` entry whose sibling `node_modules` directory also contains `pi-context-view`, `pi-diff-review`, and `modern-web-guidance`. A standard CI host without Pi or `pi-lens` runs the 244 pure Node and offline-stub dual-entry tests and auto-skips only the 7 integration tests that depend on the real external Pi CLI or `pi-lens`. Missing Pi CLI or a missing `pi-lens` main entry causes the affected host tests to skip automatically; however, if the `pi-lens` main entry exists but any of the three sibling packages is missing, the co-hosted integration test runs and fails its contract assertion instead of skipping.

`npm pack --dry-run` should list only:

- `package.json`
- `README.md`
- `README.zh-CN.md`
- `LICENSE`
- `extension/pi-oppi-compat.ts`

Tests, build scripts, and contributor docs are intentionally excluded from the npm tarball via the `files` field.

### Single-file generation contract

`scripts/build-single-file.mjs` inlines modules in the fixed order declared in `DEFAULT_MODULE_ORDER` (`types`, `text-utils`, `process-control`, `output-lease`, `state-prompt`, `bash-engine`, `file-tools`, `index`), strips relative imports and re-exports, consolidates external imports, and rejects:

- duplicate top-level declarations,
- residual relative imports or re-exports,
- external specifiers outside the whitelist.

The output is deterministic and byte-compared by `--check`. Use `--out <path>` and `--root <dir>` only for isolated builder experiments; normal changes target the default `extension/pi-oppi-compat.ts`.

## Host paths and environment overrides for tests

The integration suite isolates runtime state through environment variables and temporary directories:

| Name | Purpose |
| --- | --- |
| `PI_CODING_AGENT_DIR` | Isolated Pi agent directory for spawned sessions |
| `PI_LENS_HOME` | Isolated `pi-lens` state directory |
| `PI_LENS_DISABLE_TOOL_INSTALL` | Keeps test sessions from installing `pi-lens` tooling (`1`) |
| `PI_OPPI_OUTPUT_DIR` | Private output directory inside the test temp tree |
| `PI_OPPI_DEFAULT_ENABLED`, `PI_OPPI_PROMPT_MODE`, `PI_OPPI_MAX_OUTPUT_CHARS`, `PI_OPPI_MAX_LOG_*` | Per-test extension behavior overrides |
| `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_STATE_HOME` | Isolated XDG locations |
| `PI_BIN` | Path to the Pi CLI executable used by real-host integration tests; when unset, `pi` is resolved from `PATH` |
| `PI_CODING_AGENT_PKG` | Path to the `@earendil-works/pi-coding-agent` package directory (must contain `dist/index.js`); when unset, resolved from `PI_BIN` and `node_modules` |
| `PI_LENS_ENTRY` | Path to the `pi-lens` entry file (`dist/index.js`); when unset, resolved from `PI_CODING_AGENT_DIR/npm/node_modules/pi-lens` (or the default `$HOME/.pi/agent` tree) |
| `HARNESS_PI_INDEX`, `HARNESS_PI_AI_INDEX` | Entry points passed to the co-hosted regression harness |

`tests/integration.test.ts` resolves the host program and package roots at load time through `PI_BIN`, `PI_CODING_AGENT_PKG`, and `PI_LENS_ENTRY`, falling back to `PATH` and the Pi agent directory when those variables are unset. The remaining constants (`PI_PACKAGE_DIR`, `PI_INDEX`, `PI_AI_INDEX`, `PI_LENS_PACKAGE`, `THIRD_PARTY_PACKAGES`) are derived from those resolved values. If your Pi CLI, Pi package directory, or `pi-lens` installation lives elsewhere, set the matching override before running `npm test`; when the Pi CLI or the `pi-lens` main entry cannot be resolved, the affected host integration tests are skipped instead of relying on hard-coded paths. If the `pi-lens` main entry resolves but its sibling `node_modules` directory lacks `pi-context-view`, `pi-diff-review`, or `modern-web-guidance`, the co-hosted integration test is not skipped and fails its contract assertion.

## Dependency and compatibility policy

- `package.json` declares `@earendil-works/pi-coding-agent` and `typebox` only under `peerDependencies: "*"`. Pi suppresses automatic peer installation for managed packages, so these resolve from the host.
- Do not add `dependencies`. If a future feature truly requires one, it must be discussed first and shipped inside the tarball, which conflicts with the current zero-dependency design.
- Preserve `pi-lens` behavior: `edit` must pass through `range` in enabled and disabled modes, and execution must keep honoring in-place `event.input` changes and per-call `ctx.cwd` delegation.
- Preserve lossless prompt behavior: `compat` mode must not return a replacement `systemPrompt`, must not modify `customPrompt`, and must respect `forceSystemPrompt` and pre-existing section content.
- Process handling must remain fail-closed when identity is `reused` or `unknown`; never signal an unverified PID.

## Release process

Releases are handled by `.github/workflows/release.yml` with three jobs, ordered `verify` → `publish` → `release`:

- **`verify`**: runs for both `workflow_dispatch` and tag pushes. It performs read-only checks: when the triggering ref is a `v*` tag (including a manual `workflow_dispatch` run against a tag ref), it verifies the tag matches `package.json`; it then runs `npm run check:extension`, `npm test`, exact 5-file `npm pack --dry-run` validation, and `npm publish --dry-run --access public` with an isolated empty npmrc. Real npm publishing and GitHub Release creation run only on `push` events for `refs/tags/v*`; a `workflow_dispatch` run on `main` stops after `verify` and never touches OIDC or the `NPM_TOKEN` secret.
- **`publish`**: runs only for pushed `v*.*.*` tags (`needs: verify`). It re-verifies the tag-to-`package.json` version match, the drift check, and the tarball whitelist, then publishes to `https://registry.npmjs.org/` using npm Trusted Publishing (OIDC via `id-token: write`, `npm publish --provenance --access public`) or an `NPM_TOKEN` repository secret when configured.
- **`release`**: runs only for pushed `v*.*.*` tags (`needs: publish`). It is a separate job with `contents: write` that creates the GitHub Release via `gh release create "$TAG_NAME" --verify-tag --generate-notes`, so it can be retried independently after a successful publish without republishing the package.

To cut a release:

1. Update the version in `package.json` using semantic versioning (and note user-facing changes in the release description or changelog).
2. Run `npm run build:extension`, `npm run check:extension`, `npm test`, and `npm pack --dry-run`; confirm the tarball contains only the expected five files.
3. Commit the version bump and rebuilt extension to the default branch.
4. Create and push an annotated tag matching `vX.Y.Z` (for example `v0.1.0`), with the tag version equal to `package.json`.
5. The push triggers `verify`, then `publish`, then the independent `release` job; do not run `npm publish` manually from a workstation.

## Pull request checklist

- [ ] Runtime changes live in `src/*`; `extension/pi-oppi-compat.ts` was regenerated with `npm run build:extension`.
- [ ] `npm run check:extension` prints `OK`.
- [ ] `npm test` passes, including dual-entry parity and the drift check.
- [ ] Tests were added or updated for behavior changes, including disabled-mode delegation and `pi-lens` `range` passthrough where relevant.
- [ ] No new runtime dependencies; imports stay within the whitelist.
- [ ] Public exports remain 72 named exports plus `default`, or parity tests were updated deliberately.
- [ ] Documentation (`README.md`, `CONTRIBUTING.md`, env var tables, slash command descriptions) reflects behavior changes.
- [ ] `npm pack --dry-run` lists only `package.json`, `README.md`, `README.zh-CN.md`, `LICENSE`, and `extension/pi-oppi-compat.ts`.
- [ ] No secrets, personal paths, usernames, or machine-specific host details appear in tracked files.
- [ ] The PR description explains the motivation, behavior change, verification performed, and any known boundary.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
