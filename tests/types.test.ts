import { test } from "node:test";
import assert from "node:assert/strict";

import {
  BRANCH_STATE_ENTRY_TYPE,
  BRANCH_STATE_SCHEMA_VERSION,
  COMPAT_DEFAULTS,
  COMPAT_ENV_KEYS,
  DEFAULT_COMPAT_OUTPUT_SUBPATH,
  DEFAULT_TRUNCATION_STRATEGY,
  PROMPT_SECTION_ID,
  createDefaultCompatConfig,
  defaultCompatOutputDir,
  type BranchState,
  type CompatConfig,
  type CompatMode,
  type CompatRuntimeState,
  type ManagedProcessEntry,
  type ManagedProcessTracker,
  type PromptMode,
  type TruncationOptions,
  type TruncationResult,
  type TruncationStrategy,
} from "../src/types.ts";

test("defaults match the shared contract", () => {
  const config: CompatConfig = createDefaultCompatConfig("/home/example");

  assert.equal(config.bashTimeoutSec, 300);
  assert.equal(config.maxOutputChars, 12000);
  assert.equal(config.editSnippetChars, 1200);
  assert.equal(config.defaultEnabled, true);
  assert.equal(config.promptMode, "compat");
  assert.equal(config.maxLogFiles, 20);
  assert.equal(config.maxLogBytes, 5 * 1024 * 1024);
  assert.equal(config.maxLogAgeDays, 14);
  assert.equal(config.outputDir, "/home/example/.local/state/pi-oppi-compat/output");
  assert.equal(defaultCompatOutputDir("/home/example///"), config.outputDir);
  assert.equal(DEFAULT_COMPAT_OUTPUT_SUBPATH, ".local/state/pi-oppi-compat/output");
  assert.deepEqual(COMPAT_DEFAULTS, {
    bashTimeoutSec: 300,
    maxOutputChars: 12000,
    editSnippetChars: 1200,
    defaultEnabled: true,
    promptMode: "compat",
    maxLogFiles: 20,
    maxLogBytes: 5 * 1024 * 1024,
    maxLogAgeDays: 14,
  });
});

test("branch state and mode contracts stay aligned", () => {
  const state: BranchState = {
    schemaVersion: BRANCH_STATE_SCHEMA_VERSION,
    enabled: true,
    promptMode: "compat",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const mode: CompatMode = state.enabled ? "on" : "off";
  const promptMode: PromptMode = state.promptMode;

  assert.equal(state.schemaVersion, 1);
  assert.equal(mode, "on");
  assert.equal(promptMode, "compat");
  assert.equal(BRANCH_STATE_ENTRY_TYPE, "pi-oppi-compat:branch-state");
  assert.equal(PROMPT_SECTION_ID, "pi-oppi-compat");
});

test("runtime state, process tracker, and truncation shapes are usable", () => {
  const registered: ManagedProcessEntry[] = [];
  const tracker: ManagedProcessTracker = {
    register(entry) {
      registered.push(entry);
    },
    unregister(pid) {
      const index = registered.findIndex((entry) => entry.pid === pid);
      if (index === -1) return false;
      registered.splice(index, 1);
      return true;
    },
    isTracked(pid) {
      return registered.some((entry) => entry.pid === pid);
    },
    list() {
      return registered;
    },
    async terminate(pid) {
      return this.unregister(pid);
    },
    async terminateAll() {
      const pids = registered.map((entry) => entry.pid);
      registered.length = 0;
      return pids;
    },
  };
  const config = createDefaultCompatConfig("/home/example");
  const state: BranchState = {
    schemaVersion: 1,
    enabled: true,
    promptMode: "compat",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const runtime: CompatRuntimeState = {
    config,
    processes: tracker,
    getBranchState: () => state,
    getMode: () => (state.enabled ? "on" : "off"),
    isEnabled: () => state.enabled,
    getPromptMode: () => state.promptMode,
    getOutputDir: () => config.outputDir,
  };

  tracker.register({
    pid: 4242,
    pgid: 4242,
    command: "sleep 10",
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(runtime.isEnabled(), true);
  assert.equal(runtime.getMode(), "on");
  assert.equal(tracker.isTracked(4242), true);
  assert.equal(tracker.list().length, 1);

  const strategy: TruncationStrategy = DEFAULT_TRUNCATION_STRATEGY;
  const options: TruncationOptions = { maxChars: 12000, strategy };
  const result: TruncationResult = {
    text: "output",
    truncated: false,
    strategy: options.strategy,
    originalChars: 6,
    returnedChars: 6,
    omittedChars: 0,
  };
  assert.equal(result.strategy, "head-tail");
  assert.equal(COMPAT_ENV_KEYS.bashTimeoutSec, "PI_OPPI_BASH_TIMEOUT_SEC");
  assert.equal(COMPAT_ENV_KEYS.promptMode, "PI_OPPI_PROMPT_MODE");
});
