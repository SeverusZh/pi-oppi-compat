<div align="center">

# pi-oppi-compat

**Harness enhancements for Pi 1.10+, inspired by Hugging Face's [`oppi`](https://github.com/huggingface/oppi): smart `bash` truncation, process-group safety, compact file tools, and lossless prompt controls.**

[![CI](https://img.shields.io/github/actions/workflow/status/SeverusZh/pi-oppi-compat/ci.yml?style=flat-square&label=CI)](https://github.com/SeverusZh/pi-oppi-compat/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/pi-oppi-compat?style=flat-square&label=npm)](https://www.npmjs.com/package/pi-oppi-compat)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.19.0-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Pi](https://img.shields.io/badge/Pi-1.10%2B-6E56CF?style=flat-square)](https://pi.dev/packages)
[![Zero runtime dependencies](https://img.shields.io/badge/runtime_deps-0-brightgreen?style=flat-square)](package.json)

English | [简体中文](https://github.com/SeverusZh/pi-oppi-compat/blob/main/README.zh-CN.md)

</div>

---

## Table of Contents

- [Why pi-oppi-compat?](#why-pi-oppi-compat)
- [Features](#features)
- [Quick Start](#quick-start)
- [Slash Commands](#slash-commands)
- [Environment Variables](#environment-variables)
- [Architecture](#architecture)
- [Development & Verification](#development--verification)
- [Known Boundaries](#known-boundaries)
- [Contributing & License](#contributing--license)

---

## Why pi-oppi-compat?

`pi-oppi-compat` is inspired by Hugging Face's [`oppi`](https://github.com/huggingface/oppi) (announced in [`Introducing oppi`](https://huggingface.co/blog/harness-hub/introducing-oppi-a-pi-plugin-optimized-for-the-har)). It brings oppi's core Pi toolchain enhancements — smart `bash` truncation, compact `edit`/`write`, process-group cleanup, and efficient prompting — to Pi 1.10+ as a standalone, MIT-licensed package, with a particular focus on staying fully compatible with Orca (lossless system prompt, ACP, `--skill`, `AGENTS.md`) and third-party Pi packages such as `pi-lens`. It keeps the behavior teams rely on while removing the sharp edges that break when an extension shares a host with real Pi features and other community packages.

| Concern | Typical prototype shortcut | pi-oppi-compat |
| --- | --- | --- |
| Provenance & license | Coupled to an internal or unpublished harness fork | Inspired by Hugging Face's `oppi`; independent implementation published under the MIT license from a single source tree |
| System prompt | Replaces the prompt or returns a fresh `systemPrompt`, dropping `--append-system-prompt`, ACP, `--skill`, and `AGENTS.md` context | `compat` mode only appends its own section, `pi_oppi_compat_guidelines`; it never returns a replacement prompt and respects `forceSystemPrompt` |
| Ecosystem coexistence | Assumes it owns `read`/`edit`/`bash` behavior | Preserves `pi-lens` `range` passthrough and in-place `event.input` edits; verified co-hosted with `pi-lens 4.6.2`, `pi-context-view`, `pi-diff-review`, and `modern-web-guidance` |
| Runtime footprint | Pulls third-party packages or relies on relative imports | Zero third-party runtime dependencies: only `node:*` plus host-provided `@earendil-works/pi-coding-agent` and `typebox` |
| Process cleanup | Kills a PID or process group without identity checks | Verifies Linux `/proc/<pid>/stat` start times before signaling; reused or unknown PIDs are never signaled |
| Output & logs | Truncation splits characters and logs accumulate | Code-point-safe `head-tail` / `tail-only` truncation, ring-buffer streaming, private `0700` output directory with `0600` log and `.lease` files, atomic lease publication with cross-session pruning |
| Packaging | Hand-edited, drifting monolith | Deterministic build from `src/*` to one self-contained file, enforced byte-for-byte by `npm run check:extension` |

---

## Features

| # | Capability | What you get |
| --- | --- | --- |
| 1 | Smart `bash` truncation & streaming log persistence | Line-aware `head-tail` / `tail-only` output, code-point safety, O(1) ring buffer, atomic `.lease` pruning |
| 2 | Process-group lifecycle & safe escalation | `/proc`-verified leader identity, explicit foreground/background separation, timeout keep-alive, `/oppi cleanup` |
| 3 | Compact file tools & `closestMatch` | Real image detection in `read`, compact `edit` diff with `range` passthrough, full upfront argument validation |
| 4 | Lossless system prompt & `/oppi` live controls | Default `compat` mode only appends its own section; per-branch on/off and prompt mode switching |
| 5 | Deterministic zero-dependency single-file build | One source tree in `src/*` generates `extension/pi-oppi-compat.ts` with a byte-exact `--check` guard |
| 6 | Strict host & ecosystem compatibility | Preserves `pi-lens` read coverage and `range`, coexists with multiple extensions, full native delegation when off |

### 1. Smart `bash` Truncation & Streaming Log Persistence

- **Truncation strategies.** The strategy is chosen from the command category: file-viewing commands (such as `cat`, `head`, `tail`, `grep`, `awk`, `sed`, and `find`) use `tail-only`, while recognized build, test, and log commands (such as `npm`, `pytest`, `node --test`, and `git log` / `git diff`) use `head-tail`; other commands fall back to `tail-only`, and `maxOutputChars < 128` also forces `tail-only`. `head-tail` keeps complete-head lines, an omission banner, and complete-tail lines; `tail-only` keeps trailing lines. Under both strategies, complete lines are preferred, but a single line that alone exceeds the character budget is still truncated to a partial line so the hard output budget is enforced. Text is measured and sliced by Unicode code points, so surrogate pairs and multi-byte UTF-8 sequences are never split; `maxChars = 1` still returns one full emoji.
- **Progress-safe output.** Carriage-return progress bars are collapsed before truncation. Clean truncated text lives in `structuredContent.output`; omission banners and summary notes appear only in model-facing `content` or `details`.
- **Streaming logs.** Large output is written to a private output directory (`0700` for new directories) with `0600` log files and `0600` `.lease` lease files. Real-time `onUpdate` previews read the log asynchronously with a re-entrancy guard and stop after `execute` settles.
- **Atomic leases and pruning.** Lease publication writes the target `.lease` before exposing `.full.log`, rolling back on failure. Pruning only touches `pi-oppi-compat-*.full.log` files and confirmed `dead` leases; `active`, `unknown`, `.run.log`, and non-owned files are retained. Deletion re-checks directory, name prefix, file type, and rejects symlinks or replaced directories.

### 2. Process-Group Lifecycle & Safe Escalation

- **Isolated process groups.** Every `bash` command runs in its own process group (default timeout `300s`, maximum `86400s`).
- **Linux `/proc` identity verification.** Process identity is checked through `/proc/<pid>/stat` `starttime`, producing `exited`, `matched`, `reused`, or `unknown`. Killing a reused leader PID (including `starttime` conflicts) never sends a signal and never matches stale member records.
- **Foreground vs. background.** Tracked entries distinguish `lifecycle: "foreground"` from retained background groups. A timeout terminates the foreground group while preserving background children that are still running.
- **Fail-closed escalation.** Timeout escalation is graded (`SIGTERM`, then `SIGKILL` on Linux when not ignored). If `/proc` reads fail, a lease is corrupt, or identity becomes `unknown`, the extension stops signaling, keeps tracking, and reports the condition.
- **`/oppi cleanup`.** Terminates only the current session's tracked background groups. It never kills a live foreground command, re-reports unconfirmed groups, and works while a turn is still running.

### 3. Compact File Tools & `closestMatch`

- **Argument normalization.** Standard keys win over aliases; aliases (`cmd`, `script`, `timeout_seconds`, `timeoutSeconds`, `timeout_sec`, and file-tool equivalents) apply only when the standard key is missing or empty. All validation errors are reported together, including nested `edits[]` entries and JSON-string encoded edit arrays, before any native tool runs.
- **`read`.** Rewrites image paths only for genuine image results: a real image content block, `structuredContent.type === "image"`, or `details.imageUnsupportedByModel`. Ordinary source files that happen to contain `"Read image file ["` stay untouched.
- **`edit`.** Successful edits keep native `details` and `details.diff`, while model-facing content gets a compact, code-point-truncated diff (`PI_OPPI_EDIT_SNIPPET_CHARS`, default `1200`) with the replacement count. On mismatch, `closestMatch` samples at most 256 KB, skips binary files containing NUL bytes, re-checks abort signals around sampling, and caps echoed lines at 200 code points. Nested `range` values from `pi-lens` pass through in both enabled and disabled states.
- **`write`.** Returns line count and UTF-8 byte size while preserving native `details`. Line semantics: empty content is `0` lines; otherwise split on `\n`, where a trailing newline adds an empty final line.
- **`pi-lens` co-hosting.** In enabled and disabled states, execution delegates to the native tool factory resolved under the current call's `ctx.cwd`, preserving `pi-lens` read coverage and its in-place edits of `event.input`.

### 4. Lossless System Prompt & `/oppi` Live Controls

- **Default `compat` mode.** Adds only the uniquely named section `pi_oppi_compat_guidelines`, generated from the tools actually visible to the session. It never sets or returns a replacement `systemPrompt`, and if `forceSystemPrompt` is present it leaves the prompt untouched and reports that state in `/oppi status`.
- **Section etiquette.** A section with the same key is written only when absent, empty, or byte-identical; existing external content and `customPrompt` are left alone.
- **`minimal` mode.** Appends concise tool guidance to `customPrompt` and publishes `pi_oppi_compat_tools` listing only visible tools. An explicit empty `selectedTools` is respected; `hiddenTools` are filtered; default tools are used only when `selectedTools === undefined`.
- **Persistent per-branch state.** `/oppi on|off|prompt <compat|minimal>` requires an idle session and records a `pi-oppi-compat:branch-state` entry (`schemaVersion: 1`) through `pi.appendEntry`. `session_start` and `session_tree` rebuild state from the current branch. When disabled, all four tools delegate completely to Pi's native implementations.

### 5. Deterministic Zero-Dependency Single-File Build

- `src/*` is the single source of truth; `scripts/build-single-file.mjs` inlines modules in a fixed order and strips relative imports and re-exports.
- The build rejects duplicate top-level declarations, residual relative imports, and any external import outside `node:*`, `@earendil-works/pi-coding-agent`, and `typebox`.
- `extension/pi-oppi-compat.ts` is generated byte-for-byte deterministically. `npm run check:extension` prints `OK` only when the committed file matches the source exactly.
- The modular entry (`src/index.ts`) and the generated extension expose the same runtime surface: 72 named exports plus `default` (73 runtime export keys), locked by dual-entry regression tests.

### 6. Strict Host & Ecosystem Compatibility

- Host packages are declared under `peerDependencies` with `"*"` and are never bundled or listed as runtime dependencies, matching Pi 1.10 package rules.
- The tarball ships only the generated extension, `README.md`, `README.zh-CN.md`, `LICENSE`, and `package.json`; tests and local tooling stay out of users' `node_modules`.
- The extension plays well with `pi-lens 4.6.2` read-guard coverage and `range`/`out_of_range` semantics, and loads alongside extensions such as `pi-context-view`, `pi-diff-review`, and `modern-web-guidance`.

---

## Quick Start

**Requirements:** Pi 1.10 or newer, Node.js `>=22.19.0`.

### Option 1: Install as a Pi package (recommended)

```bash
pi install npm:pi-oppi-compat
```

Pi records the package in `~/.pi/agent/settings.json`, installs it under the Pi npm directory, and loads the extension declared in the manifest's `pi.extensions`. Pin a version when you need reproducible installs:

```bash
pi install npm:pi-oppi-compat@0.1.0
```

### Option 2: Register an extension file in `settings.json`

Copy or symlink the single-file extension into Pi's extension directory:

```bash
mkdir -p ~/.pi/agent/extensions
cp extension/pi-oppi-compat.ts ~/.pi/agent/extensions/pi-oppi-compat.ts
```

Then list it in `~/.pi/agent/settings.json` (paths resolve from the agent directory, and absolute paths and `~` are supported):

```json
{
  "extensions": [
    "~/.pi/agent/extensions/pi-oppi-compat.ts"
  ]
}
```

Restart Pi or run `/reload` after changing settings. If you prefer not to copy files, register the absolute path to your checkout instead.

### Option 3: Temporary `-e` trial

Load the published package or a local checkout for one invocation without changing settings:

```bash
# Straight from npm
pi -e npm:pi-oppi-compat

# Or directly from a local checkout
pi -e ./extension/pi-oppi-compat.ts
```

A plain `-e` run still shares your default `~/.pi/agent` profile, sessions, and `pi-lens` state. For a fully isolated trial that touches no existing state, point `HOME`, the agent directory, session directory, `pi-lens` home, output directory, and XDG directories at a temporary tree:

```bash
REPO_DIR="$(pwd)"   # run from your pi-oppi-compat checkout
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

# Clean up everything afterwards
rm -rf "$TRIAL_DIR"
```

### Uninstall or roll back

- If installed as a package: `pi remove npm:pi-oppi-compat`.
- If registered in settings: delete `~/.pi/agent/extensions/pi-oppi-compat.ts` and remove its `extensions` entry.
- State is stored only in the session's branch entries under the `pi-oppi-compat:branch-state` type; removing the extension restores native Pi behavior.
- Optional log cleanup: remove `pi-oppi-compat-*` logs and `.lease` files from your output directory (default `~/.local/state/pi-oppi-compat/output`). If you pointed `PI_OPPI_OUTPUT_DIR` at an existing non-private directory, the extension's files live in its `.pi-oppi-compat-output` subdirectory.

---

## Slash Commands

| Command | Requires idle session | Description |
| --- | --- | --- |
| `/oppi` or `/oppi status` | No | Show `enabled`, `promptMode`, number of tracked processes, and whether an external `forceSystemPrompt` was detected |
| `/oppi on` | Yes | Enable compatibility mode and persist the branch state |
| `/oppi off` | Yes | Disable compatibility mode; all four tools delegate entirely to Pi's native implementations |
| `/oppi prompt compat` | Yes | Switch to the lossless `compat` prompt mode (`pi_oppi_compat_guidelines` appended as its own section) |
| `/oppi prompt minimal` | Yes | Switch to minimal prompting with a generated `pi_oppi_compat_tools` section |
| `/oppi cleanup` | No | Terminate all tracked background process groups for this session, leave running foreground commands alone, and report any group whose termination is still unconfirmed |

---

## Environment Variables

All variables are resolved when the extension loads. Invalid values fall back to defaults.

| Variable | Default | Description |
| --- | --- | --- |
| `PI_OPPI_BASH_TIMEOUT_SEC` | `300` | Default `bash` timeout in seconds |
| `PI_OPPI_MAX_OUTPUT_CHARS` | `12000` | Maximum output code points retained from the command output itself; appended truncation notices and log-path hints are outside this budget. `head-tail` requires at least `128`; smaller values fall back to `tail-only` |
| `PI_OPPI_OUTPUT_DIR` | `$HOME/.local/state/pi-oppi-compat/output` | Private output directory. Must be an absolute path; empty or relative values fall back to the default. Resolving to a shared temporary root (`/`, `/tmp`, `/private/tmp`, `/var/tmp`, `/dev/shm`, or the platform temp dir) also falls back to the default private directory; if that final fallback target is itself shared or cannot be created/prepared, directory preparation still throws an error instead of writing to an unsafe location. New directories are created `0700`; existing private directories (group and other permission bits are zero) are reused without `chmod`, and if such an existing directory is unwritable the error may only surface later when a log or `.lease` file is actually created; existing non-private user directories get a private `.pi-oppi-compat-output` subdirectory |
| `PI_OPPI_EDIT_SNIPPET_CHARS` | `1200` | Maximum code points of the compact diff returned after a successful `edit` |
| `PI_OPPI_DEFAULT_ENABLED` | `on` | Initial state when no branch state exists; accepts `on`/`off`/`1`/`0`/`true`/`false` |
| `PI_OPPI_PROMPT_MODE` | `compat` | Initial prompt mode: `compat` or `minimal` |
| `PI_OPPI_MAX_LOG_FILES` | `20` | Maximum retained `pi-oppi-compat-*.full.log` files |
| `PI_OPPI_MAX_LOG_BYTES` | `5242880` | Per-log limit and total byte budget for this extension's retained logs |
| `PI_OPPI_MAX_LOG_AGE_DAYS` | `14` | Maximum age in days for retained `.full.log` files |

---

## Architecture

```mermaid
flowchart TD
    subgraph SRC["Single source of truth: src/"]
        T["types.ts · text-utils.ts"]
        PC["process-control.ts"]
        OL["output-lease.ts"]
        SP["state-prompt.ts"]
        BE["bash-engine.ts"]
        FT["file-tools.ts"]
        IDX["index.ts<br/>default export + 72 named exports"]
        T --> IDX
        PC --> IDX
        OL --> IDX
        SP --> IDX
        BE --> IDX
        FT --> IDX
    end

    IDX --> BUILD["scripts/build-single-file.mjs<br/>fixed module order · strip relative imports · enforce import whitelist"]
    BUILD --> DIST["extension/pi-oppi-compat.ts<br/>generated, zero relative imports"]
    DIST --> HOST["Pi 1.10+ host<br/>@earendil-works/pi-coding-agent + typebox"]
    HOST --> RUNTIME["bash/read/edit/write hooks · prompt sections · /oppi command"]
```

```text
pi-oppi-compat/
├── extension/
│   └── pi-oppi-compat.ts      Generated single-file extension; never edit by hand
├── scripts/
│   └── build-single-file.mjs  Deterministic builder and --check drift guard
├── src/
│   ├── types.ts               Shared contracts, defaults, env keys, branch state
│   ├── text-utils.ts          Code points, UTF-8 boundaries, truncation helpers
│   ├── process-control.ts     /proc parsing, process-group identity, graded signals
│   ├── output-lease.ts        Private output dir, .lease files, archive and pruning
│   ├── state-prompt.ts        Config, branch state, tracker, prompt sections, /oppi
│   ├── bash-engine.ts         Enhanced bash execution, previews, logs, error priority
│   ├── file-tools.ts          read/edit/write wrappers and closestMatch diagnostics
│   └── index.ts               Modular entry that registers the extension
├── tests/                     Unit, dual-entry parity, real Pi 1.10 RPC, pi-lens co-host
├── package.json
├── tsconfig.json
├── CONTRIBUTING.md
├── LICENSE
└── README.md
```

The generated file imports only `node:*`, `@earendil-works/pi-coding-agent`, and `typebox`. Its runtime export surface matches `src/index.ts` exactly: 72 named exports plus `default`, for 73 runtime export keys.

---

## Development & Verification

```bash
# Rebuild the generated single-file extension
npm run build:extension

# Verify the generated file is byte-for-byte current (prints OK)
npm run check:extension

# Run the test suite with Node's native TypeScript execution
npm test

# Inspect the published tarball without publishing
npm pack --dry-run
```

`npm pack --dry-run` is expected to contain exactly `package.json`, `README.md`, `README.zh-CN.md`, `LICENSE`, and `extension/pi-oppi-compat.ts`. The `prepack` script runs `npm run check:extension` so drift fails the pack before a tarball is produced.

The generated extension is deliberately **4,847 lines** of production hardening (verified with `wc -l extension/pi-oppi-compat.ts`). The size buys behavior that smaller prototypes lack: Linux `/proc` start-time verification with renewed member tracking so PID reuse never triggers a stray kill; cross-session atomic `.lease` files with publish windows and `dead` pruning; code-point-safe streaming reads for long first lines and carriage-return bars; `pi-lens 4.6.2` co-host compatibility for `range` and in-place input edits; aggregated upfront validation of nested `edits[]` so native partial edits never run; and a deterministic, byte-verifiable, zero-relative-import build. The tradeoff is a larger file and higher line-by-line review cost, mitigated by keeping all development in `src/*` and locking parity between the modular and single-file entries through tests.

The test suite requires Node `>=22.19.0`. On a host with Pi 1.10 and `pi-lens 4.6.2` installed, `npm test` runs all 251 tests with 0 skipped only when the full host prerequisites resolve: an executable Pi CLI, a resolvable Pi package containing `dist/index.js`, `dist/core/system-prompt.js`, and `node_modules/@earendil-works/pi-ai/dist/index.js`, and a resolvable `pi-lens` entry plus its three required sibling packages `pi-context-view`, `pi-diff-review`, and `modern-web-guidance` in the same `node_modules` directory. On a standard GitHub Actions runner without Pi or `pi-lens`, the 244 pure Node and offline-stub dual-entry tests run in full, while the 7 host-dependent integration tests that require the real Pi CLI or `pi-lens` skip automatically. Missing Pi CLI or a missing `pi-lens` main entry skips the affected host tests; if the `pi-lens` main entry exists but any of its three required sibling packages is missing, the co-hosted integration test runs and fails its contract assertion instead of skipping. Integration tests isolate `HOME`, `--agent-dir`, `--session-dir`, `PI_CODING_AGENT_DIR`, `PI_LENS_HOME`, `PI_OPPI_OUTPUT_DIR`, and XDG directories in temporary trees, never touch your personal agent profile, and never call a real LLM.

See [CONTRIBUTING.md](CONTRIBUTING.md) for repository rules, dependency policy, host-path configuration, and the release process.

---

## Known Boundaries

These narrow, verified boundaries are documented for transparency rather than hidden behind best-case claims:

- **Linux-specific process safety.** `/proc/<pid>/stat` identity checks and `SigIgn` inspection are Linux features. On other platforms, process identity degrades fail-closed to `unknown`, and signal-escalation guarantees do not apply. Permission hardening such as `0700`/`0600` is likewise POSIX-oriented.
- **Extreme process-group races.** A caller mutating `identity.pgid` in place while waiting can misdirect escalation; member PID reuse combined with leader exit and transient `EACCES`/`EIO` reads can leave a group in `unknown`; a leader conflict colliding with `EPERM` reports `failed` rather than `reused`.
- **Direct termination of foreground entries.** `/oppi cleanup` protects explicitly foreground entries, but a direct `tracker.terminate()` call or `session_shutdown` can still terminate them. Lease cleanup after an already-exited foreground command is a low-frequency edge.
- **Large-file edit diagnostics.** For files over 256 KB whose filename itself contains text like `edits[0].conf`, an unindexed multi-edit error regex can attribute the failure to the wrong edit index. Truncated sample ends are evaluated at ASCII word boundaries.
- **Builder lexer and lease edge paths.** A regex literal immediately after a control-flow closing parenthesis inside `for await (...)` or inside a template interpolation is a narrow lexer blind spot for duplicate-declaration detection. In the output lease path, a failed `fstat` may leave a temporary file behind.
- **Offline type checking.** Runtime execution relies on Node's native TypeScript stripping with no installed `node_modules`. Type-only checks require `@types/node`; offline editors may report missing Node declarations until those types are available.

Not exercised in the current regression suite: Orca desktop Electron UI rendering, non-Linux hosts for `/proc` and signal behavior, real remote LLM provider auth/network calls, and personal agent-directory production install/uninstall (covered only by the documented commands above).

---

## Contributing & License

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it explains the `src/` single-source rule, why `extension/pi-oppi-compat.ts` is generated only, the dependency and import whitelist, how to run parity and real-host tests, and the tag-based release flow.

`pi-oppi-compat` is released under the [MIT License](LICENSE). Copyright © 2026 SeverusZh.
