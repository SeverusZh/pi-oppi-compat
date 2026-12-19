import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// @ts-ignore Node type stripping requires the explicit .ts specifier.
import * as statePrompt from "../src/state-prompt.ts";
import {
  BRANCH_STATE_ENTRY_TYPE,
  BRANCH_STATE_SCHEMA_VERSION,
  createDefaultCompatConfig,
  type BranchState,
  type CompatConfig,
  type ManagedProcessEntry,
} from "../src/types.ts";

const {
  COMPAT_INSTRUCTIONS,
  GUIDELINES_SECTION_KEY,
  TOOLS_SECTION_KEY,
  applyCompatSystemPrompt,
  createCompatRuntimeState,
  createProcessTracker,
  loadCompatConfig,
  parseProcStatText,
  registerStateAndPromptHooks,
} = statePrompt;

const HOME = "/home/tester";

function makeConfig(overrides: Partial<CompatConfig> = {}): CompatConfig {
  return { ...createDefaultCompatConfig(HOME), ...overrides };
}

function customStateEntry(
  state: Partial<BranchState> = {},
  customType: string = BRANCH_STATE_ENTRY_TYPE,
  schemaVersion: unknown = BRANCH_STATE_SCHEMA_VERSION,
) {
  return {
    type: "custom",
    customType,
    data: {
      schemaVersion,
      enabled: state.enabled ?? true,
      promptMode: state.promptMode ?? "compat",
      updatedAt: state.updatedAt ?? "2026-01-01T00:00:00.000Z",
    },
  };
}

function fakeProcess(pid: number): ManagedProcessEntry {
  return {
    pid,
    pgid: pid,
    command: `sleep ${pid}`,
    startedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeMockProcessOps(options: { stubborn?: readonly number[] } = {}) {
  const alive = new Set<number>();
  const stubborn = new Set(options.stubborn ?? []);
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  return {
    alive,
    signals,
    ops: {
      killGroup(pgid: number, signal: NodeJS.Signals | 0) {
        signals.push({ pgid, signal });
        if (!alive.has(pgid)) throw esrch();
        if (!stubborn.has(pgid) && (signal === "SIGTERM" || signal === "SIGKILL")) {
          alive.delete(pgid);
        }
      },
      verifyIdentity(entry: ManagedProcessEntry) {
        return alive.has(entry.pgid);
      },
      waitMs() {},
    },
  };
}

function makePromptOptions(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customPrompt: "",
    appendSystemPrompt: "ORCA ADDENDUM",
    sections: { existing: "keep me" },
    selectedTools: ["read", "bash", "edit", "write", "pi_lens_search", "mcp__docs__lookup"],
    toolSnippets: {
      read: "Read files from disk",
      bash: "Run shell commands",
      edit: "Edit files in place",
      write: "Write files to disk",
      pi_lens_search: "Search identifiers across the workspace",
      mcp__docs__lookup: "Look up external documentation",
      hidden_tool: "Not selected for this session",
    },
    skills: [{ name: "skill-a" }],
    contextFiles: ["/home/tester/AGENTS.md"],
    model: "test/model",
    cwd: "/home/tester/project",
    ...overrides,
  };
}

function createMockPi() {
  const commands = new Map<
    string,
    { description: string; handler: (args: string, ctx: unknown) => unknown }
  >();
  const hooks = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const appends: Array<{ customType: string; data: unknown }> = [];
  const pi = {
    registerCommand(
      name: string,
      command: { description: string; handler: (args: string, ctx: unknown) => unknown },
    ) {
      commands.set(name, command);
    },
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
      const list = hooks.get(event) ?? [];
      list.push(handler);
      hooks.set(event, list);
    },
    appendEntry(customType: string, data: unknown) {
      appends.push({ customType, data });
    },
  };
  return { pi, commands, hooks, appends };
}

function makeCtx(options: { branch?: readonly unknown[]; idle?: boolean } = {}) {
  let idle = options.idle ?? true;
  const branch = options.branch ?? [];
  const notices: Array<{ message: string; level: string | undefined }> = [];
  const ctx = {
    isIdle: () => idle,
    ui: {
      notify(message: string, level?: "info" | "warning" | "error") {
        notices.push({ message, level });
      },
    },
    sessionManager: {
      getBranch: () => branch,
    },
  };
  return {
    ctx,
    notices,
    setIdle(next: boolean) {
      idle = next;
    },
  };
}

function firstHook(
  hooks: Map<string, Array<(event: unknown, ctx: unknown) => unknown>>,
  name: string,
): (event: unknown, ctx: unknown) => unknown {
  const handler = hooks.get(name)?.[0];
  assert.ok(handler, `expected hook ${name} to be registered`);
  return handler;
}

test("loadCompatConfig returns private defaults", () => {
  const config = loadCompatConfig({}, HOME);
  assert.deepEqual(config, createDefaultCompatConfig(HOME));
  assert.equal(config.outputDir, "/home/tester/.local/state/pi-oppi-compat/output");
  assert.equal(config.outputDir.startsWith("/tmp"), false);
  assert.equal(config.outputDir.includes("/tmp/"), false);
  assert.equal(loadCompatConfig({}, "/home/tester///").outputDir, config.outputDir);
  assert.equal(
    loadCompatConfig({ HOME: "/home/from-env" }).outputDir,
    "/home/from-env/.local/state/pi-oppi-compat/output",
  );
});

test("loadCompatConfig parses valid environment overrides", () => {
  const config = loadCompatConfig(
    {
      PI_OPPI_BASH_TIMEOUT_SEC: "45",
      PI_OPPI_MAX_OUTPUT_CHARS: "5000",
      PI_OPPI_OUTPUT_DIR: "/home/tester/private/out",
      PI_OPPI_EDIT_SNIPPET_CHARS: "800",
      PI_OPPI_DEFAULT_ENABLED: "off",
      PI_OPPI_PROMPT_MODE: "minimal",
      PI_OPPI_MAX_LOG_FILES: "7",
      PI_OPPI_MAX_LOG_BYTES: "12345",
      PI_OPPI_MAX_LOG_AGE_DAYS: "3",
    },
    HOME,
  );
  assert.deepEqual(config, {
    bashTimeoutSec: 45,
    maxOutputChars: 5000,
    outputDir: "/home/tester/private/out",
    editSnippetChars: 800,
    defaultEnabled: false,
    promptMode: "minimal",
    maxLogFiles: 7,
    maxLogBytes: 12345,
    maxLogAgeDays: 3,
  });

  const trueValues = ["on", "1", "true", "TRUE"];
  const falseValues = ["off", "0", "false", "OFF"];
  for (const raw of trueValues) {
    assert.equal(
      loadCompatConfig({ PI_OPPI_DEFAULT_ENABLED: raw }, HOME).defaultEnabled,
      true,
    );
  }
  for (const raw of falseValues) {
    assert.equal(
      loadCompatConfig({ PI_OPPI_DEFAULT_ENABLED: raw }, HOME).defaultEnabled,
      false,
    );
  }
  assert.equal(loadCompatConfig({ PI_OPPI_PROMPT_MODE: "COMPAT" }, HOME).promptMode, "compat");
  assert.equal(loadCompatConfig({ PI_OPPI_PROMPT_MODE: "minimal" }, HOME).promptMode, "minimal");
});

test("loadCompatConfig falls back safely on invalid values", () => {
  const defaults = createDefaultCompatConfig(HOME);
  const invalid = loadCompatConfig(
    {
      PI_OPPI_BASH_TIMEOUT_SEC: "soon",
      PI_OPPI_MAX_OUTPUT_CHARS: "-5",
      PI_OPPI_OUTPUT_DIR: "relative/out",
      PI_OPPI_EDIT_SNIPPET_CHARS: "1.5",
      PI_OPPI_DEFAULT_ENABLED: "maybe",
      PI_OPPI_PROMPT_MODE: "verbose",
      PI_OPPI_MAX_LOG_FILES: "0",
      PI_OPPI_MAX_LOG_BYTES: "10MB",
      PI_OPPI_MAX_LOG_AGE_DAYS: "0",
    },
    HOME,
  );
  assert.deepEqual(invalid, defaults);
  assert.deepEqual(
    loadCompatConfig({ PI_OPPI_OUTPUT_DIR: "   ", PI_OPPI_BASH_TIMEOUT_SEC: "0" }, HOME),
    defaults,
  );
  assert.equal(
    loadCompatConfig({ PI_OPPI_OUTPUT_DIR: "/tmp/should-not-be-required" }, HOME).outputDir,
    "/tmp/should-not-be-required",
  );
  assert.equal(
    loadCompatConfig({ PI_OPPI_OUTPUT_DIR: "" }, HOME).outputDir,
    defaults.outputDir,
  );
});

function esrch(): NodeJS.ErrnoException {
  const error = new Error("ESRCH") as NodeJS.ErrnoException;
  error.code = "ESRCH";
  return error;
}

function waitForControlledChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== undefined) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      finish(new Error(`controlled child ${String(child.pid)} did not exit within ${timeoutMs}ms`));
    }, timeoutMs);
    child.once("exit", () => finish());
    child.once("error", (error: Error) => finish(error));
  });
}

test("createProcessTracker tracks entries and safely unregisters missing groups via injected ops", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const alive = new Set<number>();
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
      if (!alive.has(pgid)) throw esrch();
      if (signal === "SIGTERM" || signal === "SIGKILL") alive.delete(pgid);
    },
    verifyIdentity(entry) {
      return alive.has(entry.pgid);
    },
    waitMs() {},
  });
  const first = fakeProcess(991001);
  const second = fakeProcess(991002);
  alive.add(first.pid);
  alive.add(second.pid);
  tracker.register(first);
  tracker.register(second);

  assert.equal(tracker.isTracked(first.pid), true);
  assert.equal(tracker.list().length, 2);
  assert.equal(tracker.unregister(first.pid), true);
  assert.equal(tracker.unregister(first.pid), false);
  assert.equal(tracker.isTracked(first.pid), false);

  tracker.register(first);
  assert.equal(await tracker.terminate(first.pid, "SIGTERM"), true);
  assert.equal(tracker.isTracked(first.pid), false);
  assert.equal(await tracker.terminate(first.pid), false);
  assert.equal(alive.has(first.pid), false);

  const terminated = await tracker.terminateAll("SIGKILL");
  assert.deepEqual(terminated, [second.pid]);
  assert.equal(tracker.list().length, 0);
  assert.deepEqual(await tracker.terminateAll(), []);
  assert.ok(signals.every((call) => call.pgid === first.pid || call.pgid === second.pid));
});

test("createProcessTracker terminates an already-dead PGID through the verified primary signal path", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
      throw esrch();
    },
    verifyIdentity() {
      return true;
    },
    waitMs() {},
  });
  const entry = fakeProcess(991003);
  tracker.register(entry);

  assert.equal(await tracker.terminate(entry.pid), true);
  assert.equal(tracker.isTracked(entry.pid), false);
  assert.deepEqual(signals, [{ pgid: entry.pgid, signal: "SIGTERM" }]);
});

test("createProcessTracker escalates to SIGKILL for a SIGTERM-ignoring group and then unregisters", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  let alive = true;
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
      if (!alive) throw esrch();
      if (signal === "SIGKILL") alive = false;
    },
    verifyIdentity() {
      return alive;
    },
    waitMs() {},
  });
  const entry = fakeProcess(991004);
  tracker.register(entry);

  assert.equal(await tracker.terminate(entry.pid, "SIGTERM"), true);
  assert.equal(tracker.isTracked(entry.pid), false);
  assert.ok(signals.some((call) => call.signal === "SIGTERM"));
  assert.ok(signals.some((call) => call.signal === "SIGKILL"));
  assert.ok(
    signals.findIndex((call) => call.signal === "SIGTERM") <
      signals.findIndex((call) => call.signal === "SIGKILL"),
  );
});

test("parseProcStatText locates the final comm paren and extracts pgrp and starttime accurately", () => {
  const tailFields = [
    "S", "1", "4242", "4242", "0", "-1", "4194560", "100", "0", "0", "0",
    "1", "2", "0", "0", "20", "0", "1", "0", "987654", "123456", "789",
  ];
  const statLine = `777 (odd (name) still here) ${tailFields.join(" ")}\n`;
  assert.deepEqual(parseProcStatText(statLine), { pgrp: 4242, state: "S", startTime: "987654" });
  const kernelStat = `2 (init-systemd(Ub) ${tailFields.map((value, index) => (index === 2 ? "0" : value)).join(" ")}\n`;
  assert.deepEqual(parseProcStatText(kernelStat), { pgrp: 0, state: "S", startTime: "987654" });
  assert.equal(parseProcStatText("777 (missing closing paren"), null);
  assert.equal(parseProcStatText("777 (too short) S 1 2"), null);
});

test("createProcessTracker unregisters an exited identity without signaling the fake group", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
    },
    verifyIdentity() {
      return "exited";
    },
    waitMs() {},
  });
  const entry = fakeProcess(991005);
  tracker.register(entry);

  assert.equal(await tracker.terminate(entry.pid, "SIGTERM"), true);
  assert.equal(tracker.isTracked(entry.pid), false);
  assert.deepEqual(signals, []);
});

test("createProcessTracker drops a reused PGID without signaling or counting it as reclaimed", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
    },
    verifyIdentity() {
      return "reused";
    },
    waitMs() {},
  });
  const first = fakeProcess(991012);
  const second = fakeProcess(991013);
  tracker.register(first);
  tracker.register(second);

  assert.equal(await tracker.terminate(first.pid, "SIGTERM"), false);
  assert.equal(tracker.isTracked(first.pid), false);
  assert.deepEqual(await tracker.terminateAll("SIGTERM"), []);
  assert.equal(tracker.isTracked(second.pid), false);
  assert.deepEqual(signals, []);
});

test("createProcessTracker maps legacy boolean verify results using group liveness", async () => {
  const aliveSignals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const aliveTracker = createProcessTracker({
    killGroup(pgid, signal) {
      aliveSignals.push({ pgid, signal });
    },
    verifyIdentity() {
      return false;
    },
    waitMs() {},
  });
  const aliveEntry = fakeProcess(991010);
  aliveTracker.register(aliveEntry);
  assert.equal(await aliveTracker.terminate(aliveEntry.pid, "SIGTERM"), false);
  assert.equal(aliveTracker.isTracked(aliveEntry.pid), false);
  assert.deepEqual(aliveSignals, [{ pgid: aliveEntry.pgid, signal: 0 }]);

  const deadSignals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const deadTracker = createProcessTracker({
    killGroup(pgid, signal) {
      deadSignals.push({ pgid, signal });
      throw esrch();
    },
    verifyIdentity() {
      return false;
    },
    waitMs() {},
  });
  const deadEntry = fakeProcess(991011);
  deadTracker.register(deadEntry);
  assert.equal(await deadTracker.terminate(deadEntry.pid, "SIGTERM"), true);
  assert.equal(deadTracker.isTracked(deadEntry.pid), false);
  assert.deepEqual(deadSignals, [{ pgid: deadEntry.pgid, signal: 0 }]);
});

test("createProcessTracker escalates to SIGKILL when the matched leader exits but group members remain", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const leader = fakeProcess(991020);
  const childPid = 991021;
  const aliveMembers = new Set<number>([childPid]);
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
      if (aliveMembers.size === 0) throw esrch();
      if (signal === "SIGKILL") aliveMembers.clear();
    },
    verifyIdentity() {
      return aliveMembers.size === 0 ? "exited" : "matched";
    },
    waitMs() {},
  });
  tracker.register({
    ...leader,
    startTime: "100",
    startTimes: { [String(childPid)]: "101" },
  });

  assert.equal(await tracker.terminate(leader.pid, "SIGTERM"), true);
  assert.equal(tracker.isTracked(leader.pid), false);
  const termIndex = signals.findIndex((call) => call.signal === "SIGTERM");
  const killIndex = signals.findIndex((call) => call.signal === "SIGKILL");
  assert.ok(termIndex >= 0, `expected SIGTERM: ${JSON.stringify(signals)}`);
  assert.ok(killIndex > termIndex, `expected SIGKILL after SIGTERM: ${JSON.stringify(signals)}`);
});

test("createProcessTracker stops without SIGKILL and keeps lease when identity turns unknown after SIGTERM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-unknown-after-term-"));
  try {
    const pgid = 995101;
    const leaderStart = "7000";
    let phase: "initial" | "after-term" = "initial";
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    const tracker = createProcessTracker({
      processControlOps: {
        scanGroup(target) {
          if (phase === "initial") {
            return {
              status: "ok",
              members: [{ pid: target, pgrp: target, state: "S", startTime: leaderStart }],
            };
          }
          return {
            status: "ok",
            members: [{ pid: target + 1, pgrp: target, state: "S", startTime: "999999" }],
          };
        },
        killTarget(target, signal) {
          signals.push({ target, signal });
          if (signal === "SIGTERM") phase = "after-term";
        },
        waitMs() {},
      },
    });
    const logPath = join(dir, "pi-oppi-compat-unknown-after-term.full.log");
    const leasePath = `${logPath}.lease`;
    writeFileSync(leasePath, "{}");
    tracker.register({
      pid: pgid,
      pgid,
      command: "sleep",
      startedAt: new Date().toISOString(),
      startTime: leaderStart,
      logPath,
    });

    assert.equal(await tracker.terminate(pgid, "SIGTERM"), false);
    assert.equal(tracker.isTracked(pgid), true);
    assert.deepEqual(signals, [{ target: -pgid, signal: "SIGTERM" }]);
    assert.equal(existsSync(leasePath), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lease cleanup only unlinks regular files with this extension's lease name", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-lease-guard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tracker = createProcessTracker({
    verifyIdentity() {
      return "exited";
    },
    waitMs() {},
  });
  const foreignLog = join(dir, "foreign.log");
  const foreignLease = `${foreignLog}.lease`;
  writeFileSync(foreignLease, "{}");

  const directoryLog = join(dir, "pi-oppi-compat-dir.full.log");
  const directoryLease = `${directoryLog}.lease`;
  mkdirSync(directoryLease);

  const symlinkLog = join(dir, "pi-oppi-compat-link.full.log");
  const symlinkLease = `${symlinkLog}.lease`;
  const linkTarget = join(dir, "link-target.txt");
  writeFileSync(linkTarget, "keep");
  symlinkSync(linkTarget, symlinkLease);

  const validLog = join(dir, "pi-oppi-compat-valid.full.log");
  const validLease = `${validLog}.lease`;
  writeFileSync(validLease, "{}");

  const entries: ManagedProcessEntry[] = [
    { pid: 995201, pgid: 995201, command: "a", startedAt: "2026-01-01T00:00:00.000Z", logPath: foreignLog },
    { pid: 995202, pgid: 995202, command: "b", startedAt: "2026-01-01T00:00:00.000Z", logPath: directoryLog },
    { pid: 995203, pgid: 995203, command: "c", startedAt: "2026-01-01T00:00:00.000Z", logPath: symlinkLog },
    { pid: 995204, pgid: 995204, command: "d", startedAt: "2026-01-01T00:00:00.000Z", logPath: validLog },
  ];
  for (const entry of entries) {
    tracker.register(entry);
    assert.equal(await tracker.terminate(entry.pid, "SIGTERM"), true);
  }
  assert.equal(existsSync(foreignLease), true);
  assert.equal(lstatSync(directoryLease).isDirectory(), true);
  assert.equal(lstatSync(symlinkLease).isSymbolicLink(), true);
  assert.equal(existsSync(linkTarget), true);
  assert.equal(existsSync(validLease), false);
});

test("createProcessTracker escalates for a matched surviving child after leader exit and cleans its lease", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-child-survivor-"));
  try {
    const pgid = 995301;
    const childPid = 995302;
    let childAlive = true;
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    const tracker = createProcessTracker({
      processControlOps: {
        scanGroup(target) {
          if (!childAlive) return { status: "gone" };
          return {
            status: "ok",
            members: [{ pid: childPid, pgrp: target, state: "S", startTime: "101" }],
          };
        },
        killTarget(target, signal) {
          signals.push({ target, signal });
          if (signal === "SIGKILL") childAlive = false;
        },
        waitMs() {},
      },
    });
    const logPath = join(dir, "pi-oppi-compat-child-survivor.full.log");
    const leasePath = `${logPath}.lease`;
    writeFileSync(leasePath, "{}");
    tracker.register({
      pid: pgid,
      pgid,
      command: "sleep",
      startedAt: new Date().toISOString(),
      startTime: "100",
      startTimes: { [String(childPid)]: "101" },
      logPath,
    });

    assert.equal(await tracker.terminate(pgid, "SIGTERM"), true);
    assert.equal(tracker.isTracked(pgid), false);
    const termIndex = signals.findIndex((call) => call.signal === "SIGTERM");
    const killIndex = signals.findIndex((call) => call.signal === "SIGKILL");
    assert.ok(termIndex >= 0, `expected SIGTERM: ${JSON.stringify(signals)}`);
    assert.ok(killIndex > termIndex, `expected SIGKILL after SIGTERM: ${JSON.stringify(signals)}`);
    assert.equal(existsSync(leasePath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("process tracker preserves recorded leader start time when member times are updated", () => {
  const tracker = createProcessTracker({ verifyIdentity: () => "exited", waitMs() {} });
  const pid = 995401;
  const childPid = 995402;
  tracker.register({
    pid,
    pgid: pid,
    command: "sleep",
    startedAt: "2026-01-01T00:00:00.000Z",
    startTime: "100",
    startTimes: { [String(childPid)]: "101" },
  });
  tracker.register({
    pid,
    pgid: pid,
    command: "sleep",
    startedAt: "2026-01-01T00:00:00.000Z",
    startTimes: { [String(pid)]: "999", [String(childPid)]: "102" },
  });
  const entry = tracker.list()[0];
  assert.ok(entry);
  assert.equal(entry.startTime, "100");
  assert.deepEqual(entry.startTimes, { [String(childPid)]: "102" });
});

test("terminate persists verified member identity after transient proc errors and reclaims the child on retry", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-identity-persist-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scenarios = [
    { reason: "proc_scan_incomplete:1:1:EACCES", pid: 998201 },
    { reason: "proc_scan_incomplete:1:1:EIO", pid: 998211 },
  ];
  for (const item of scenarios) {
    const pgid = item.pid;
    const childPid = pgid + 1;
    const leaderStart = "100";
    const childStart = "101";
    let phase: "initial" | "error" | "recovered" | "gone" = "initial";
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    const tracker = createProcessTracker({
      processControlOps: {
        scanGroup(target) {
          if (phase === "gone") return { status: "gone" };
          if (phase === "error") return { status: "error", reason: item.reason };
          if (phase === "recovered") {
            return {
              status: "ok",
              members: [{ pid: childPid, pgrp: target, state: "S", startTime: childStart }],
            };
          }
          return {
            status: "ok",
            members: [
              { pid: pgid, pgrp: target, state: "S", startTime: leaderStart },
              { pid: childPid, pgrp: target, state: "S", startTime: childStart },
            ],
          };
        },
        killTarget(target, signal) {
          signals.push({ target, signal });
          if (phase === "initial") phase = "error";
          else if (phase === "recovered") phase = "gone";
        },
        waitMs() {},
      },
    });
    const logPath = join(dir, `pi-oppi-compat-${pgid}.full.log`);
    const leasePath = `${logPath}.lease`;
    writeFileSync(leasePath, "{}");
    tracker.register({
      pid: pgid,
      pgid,
      command: "sleep",
      startedAt: "2026-01-01T00:00:00.000Z",
      startTime: leaderStart,
      logPath,
    });

    assert.equal(await tracker.terminate(pgid, "SIGTERM"), false, item.reason);
    assert.equal(tracker.isTracked(pgid), true, item.reason);
    assert.equal(existsSync(leasePath), true, item.reason);
    const retained = tracker.list()[0];
    assert.ok(retained, item.reason);
    assert.equal(retained.startTime, leaderStart, item.reason);
    assert.deepEqual(retained.startTimes, { [String(childPid)]: childStart }, item.reason);
    assert.deepEqual(signals, [{ target: -pgid, signal: "SIGTERM" }], item.reason);

    phase = "recovered";
    assert.equal(await tracker.terminate(pgid, "SIGTERM"), true, item.reason);
    assert.equal(tracker.isTracked(pgid), false, item.reason);
    assert.equal(existsSync(leasePath), false, item.reason);
    assert.deepEqual(
      signals,
      [
        { target: -pgid, signal: "SIGTERM" },
        { target: -pgid, signal: "SIGTERM" },
      ],
      item.reason,
    );
  }
});

test("createProcessTracker keeps entries tracked without signaling when identity verification is unknown or throws", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const throwingEntry = fakeProcess(991030);
  const unknownEntry = fakeProcess(991031);
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
    },
    verifyIdentity(entry) {
      if (entry.pid === throwingEntry.pid) throw new Error("proc scan failed");
      return "unknown";
    },
    waitMs() {},
  });
  tracker.register(throwingEntry);
  tracker.register(unknownEntry);

  assert.equal(await tracker.terminate(throwingEntry.pid, "SIGTERM"), false);
  assert.equal(await tracker.terminate(unknownEntry.pid, "SIGTERM"), false);
  assert.equal(tracker.isTracked(throwingEntry.pid), true);
  assert.equal(tracker.isTracked(unknownEntry.pid), true);
  assert.deepEqual(await tracker.terminateAll("SIGTERM"), []);
  assert.deepEqual(
    tracker.list().map((entry) => entry.pid),
    [throwingEntry.pid, unknownEntry.pid],
  );
  assert.deepEqual(signals, []);
});

test("createProcessTracker does not escalate when only unconfirmed descendants remain after SIGTERM", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  let phase: "matched" | "descendant-only" = "matched";
  let groupExists = true;
  const entry = fakeProcess(991040);
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
      if (!groupExists) throw esrch();
      if (signal === "SIGTERM") phase = "descendant-only";
    },
    verifyIdentity() {
      if (!groupExists) return "exited";
      return phase === "matched" ? "matched" : "unknown";
    },
    waitMs() {},
  });
  tracker.register(entry);

  assert.equal(await tracker.terminate(entry.pid, "SIGTERM"), false);
  assert.equal(tracker.isTracked(entry.pid), true);
  assert.ok(signals.some((call) => call.signal === "SIGTERM"));
  assert.equal(signals.some((call) => call.signal === "SIGKILL"), false);
});

test("waitForControlledChildExit rejects instead of resolving when the timeout elapses", async () => {
  const stalled = Object.assign(new EventEmitter(), { pid: 991050 });
  await assert.rejects(
    waitForControlledChildExit(stalled as unknown as ChildProcess, 20),
    /did not exit within 20ms/,
  );

  const exiting = Object.assign(new EventEmitter(), { pid: 991051 });
  const exited = waitForControlledChildExit(exiting as unknown as ChildProcess, 1000);
  exiting.emit("exit", 0, null);
  await exited;
});

test("createProcessTracker keeps an unkillable group tracked and reports only reclaimed pids", async () => {
  const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
  const stubborn = fakeProcess(991006);
  const normal = fakeProcess(991007);
  const alive = new Set([stubborn.pid, normal.pid]);
  const tracker = createProcessTracker({
    killGroup(pgid, signal) {
      signals.push({ pgid, signal });
      if (!alive.has(pgid)) throw esrch();
      if (pgid === normal.pid && (signal === "SIGTERM" || signal === "SIGKILL")) alive.delete(pgid);
    },
    verifyIdentity(entry) {
      return alive.has(entry.pgid);
    },
    waitMs() {},
  });
  tracker.register(stubborn);
  tracker.register(normal);

  const reclaimed = await tracker.terminateAll("SIGTERM");
  assert.deepEqual(reclaimed, [normal.pid]);
  assert.deepEqual(
    tracker.list().map((entry) => entry.pid),
    [stubborn.pid],
  );
  assert.equal(await tracker.terminate(stubborn.pid, "SIGKILL"), false);
  assert.equal(tracker.isTracked(stubborn.pid), true);
  assert.ok(signals.some((call) => call.pgid === stubborn.pid && call.signal === "SIGKILL"));
  assert.ok(signals.every((call) => call.pgid === stubborn.pid || call.pgid === normal.pid));
});

function readLinuxStartTime(pid: number): string {
  const parsed = parseProcStatText(readFileSync(`/proc/${pid}/stat`, "utf8"));
  assert.ok(parsed, `expected parseable /proc/${pid}/stat`);
  return parsed.startTime;
}

function isRealGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

test("createProcessTracker terminates a real detached process group and fully reclaims it", async (t) => {
  const tracker = createProcessTracker();
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
    detached: true,
    stdio: "ignore",
  });
  assert.ok(child.pid);
  const pid = child.pid;
  t.after(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  });
  tracker.register({
    pid,
    pgid: pid,
    command: "node -e setTimeout",
    startedAt: new Date().toISOString(),
    startTime: readLinuxStartTime(pid),
  });

  const exited = waitForControlledChildExit(child, 3000);
  assert.equal(await tracker.terminate(pid), true);
  await exited;
  assert.equal(tracker.isTracked(pid), false);
  assert.equal(await tracker.terminate(pid), false);
});

test("createProcessTracker leaves an unrecorded live group unknown even when startedAt is recent", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-unrecorded-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tracker = createProcessTracker();
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
    detached: true,
    stdio: "ignore",
  });
  assert.ok(child.pid);
  const pid = child.pid;
  const exited = waitForControlledChildExit(child, 3000);
  t.after(async () => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
    try {
      await exited;
    } catch {}
  });
  const logPath = join(dir, "pi-oppi-compat-unrecorded.full.log");
  const leasePath = `${logPath}.lease`;
  writeFileSync(leasePath, "{}");
  tracker.register({
    pid,
    pgid: pid,
    command: "node -e setTimeout",
    startedAt: new Date().toISOString(),
    logPath,
  });

  assert.equal(await tracker.terminate(pid, "SIGTERM"), false);
  assert.equal(tracker.isTracked(pid), true);
  assert.equal(isRealGroupAlive(pid), true);
  assert.equal(existsSync(leasePath), true);
});

test("createProcessTracker keeps an injected group unknown without signaling when no identity is recorded", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-fake-unrecorded-"));
  try {
    const pgid = 995001;
    const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    const tracker = createProcessTracker({
      processControlOps: {
        scanGroup(target) {
          assert.equal(target, pgid);
          return {
            status: "ok",
            members: [{ pid: pgid, pgrp: pgid, state: "S", startTime: "5000" }],
          };
        },
        killTarget(target, signal) {
          signals.push({ target, signal });
        },
        waitMs() {},
      },
    });
    const logPath = join(dir, "pi-oppi-compat-fake-unrecorded.full.log");
    const leasePath = `${logPath}.lease`;
    writeFileSync(leasePath, "{}");
    tracker.register({
      pid: pgid,
      pgid,
      command: "sleep",
      startedAt: new Date().toISOString(),
      logPath,
    });

    assert.equal(await tracker.terminate(pgid, "SIGTERM"), false);
    assert.equal(tracker.isTracked(pgid), true);
    assert.deepEqual(signals, []);
    assert.equal(existsSync(leasePath), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unregister removes only memory tracking and never deletes run or full log leases", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-unregister-lease-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runLog = join(dir, "pi-oppi-compat-unregister.run.log");
  const fullLog = join(dir, "pi-oppi-compat-unregister.full.log");
  const runLease = `${runLog}.lease`;
  const fullLease = `${fullLog}.lease`;
  writeFileSync(runLease, "{}");
  writeFileSync(fullLease, "{}");
  const tracker = createProcessTracker({
    verifyIdentity() {
      return "exited";
    },
    waitMs() {},
  });
  const runEntry: ManagedProcessEntry = { ...fakeProcess(996101), logPath: runLog };
  const fullEntry: ManagedProcessEntry = { ...fakeProcess(996102), logPath: fullLog };
  tracker.register(runEntry);
  tracker.register(fullEntry);

  assert.equal(tracker.unregister(runEntry.pid), true);
  assert.equal(tracker.unregister(fullEntry.pid), true);
  assert.equal(tracker.list().length, 0);
  assert.equal(existsSync(runLease), true);
  assert.equal(existsSync(fullLease), true);
});

test("terminate cleans background full and run log leases for terminated, exited, and reused outcomes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-terminate-leases-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cases: Array<{
    name: string;
    status: "terminated" | "exited" | "reused";
    expected: boolean;
    pid: number;
  }> = [
    { name: "terminated", status: "terminated", expected: true, pid: 996201 },
    { name: "exited", status: "exited", expected: true, pid: 996203 },
    { name: "reused", status: "reused", expected: false, pid: 996205 },
  ];
  for (const item of cases) {
    let alive = true;
    const tracker = item.status === "terminated"
      ? createProcessTracker({
          processControlOps: {
            scanGroup(pgid) {
              if (!alive) return { status: "gone" };
              return {
                status: "ok",
                members: [{ pid: pgid, pgrp: pgid, state: "S", startTime: "100" }],
              };
            },
            killTarget(_target, signal) {
              if (signal === "SIGTERM") alive = false;
            },
            waitMs() {},
          },
        })
      : createProcessTracker({
          verifyIdentity() {
            return item.status;
          },
          waitMs() {},
        });
    const fullLog = join(dir, `pi-oppi-compat-${item.name}.full.log`);
    const runLog = join(dir, `pi-oppi-compat-${item.name}.run.log`);
    const fullLease = `${fullLog}.lease`;
    const runLease = `${runLog}.lease`;
    writeFileSync(fullLease, "{}");
    writeFileSync(runLease, "{}");
    const fullEntry: ManagedProcessEntry = {
      ...fakeProcess(item.pid),
      logPath: fullLog,
      startTime: "100",
    };
    const runEntry: ManagedProcessEntry = {
      ...fakeProcess(item.pid + 1),
      logPath: runLog,
      startTime: "100",
    };
    tracker.register(fullEntry);
    tracker.register(runEntry);

    assert.equal(await tracker.terminate(fullEntry.pid, "SIGTERM"), item.expected);
    assert.equal(await tracker.terminate(runEntry.pid, "SIGTERM"), item.expected);
    assert.equal(tracker.list().length, 0);
    assert.equal(existsSync(fullLease), false);
    assert.equal(existsSync(runLease), false);
  }
});

test("terminate removes foreground tracking without deleting any lease", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-terminate-foreground-leases-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tracker = createProcessTracker({
    verifyIdentity() {
      return "exited";
    },
    waitMs() {},
  });
  const fullLog = join(dir, "pi-oppi-compat-foreground.full.log");
  const runLog = join(dir, "pi-oppi-compat-foreground.run.log");
  const fullLease = `${fullLog}.lease`;
  const runLease = `${runLog}.lease`;
  writeFileSync(fullLease, "{}");
  writeFileSync(runLease, "{}");
  const fullEntry: ManagedProcessEntry = {
    ...fakeProcess(996211),
    logPath: fullLog,
    lifecycle: "foreground",
  };
  const runEntry: ManagedProcessEntry = {
    ...fakeProcess(996212),
    logPath: runLog,
    lifecycle: "foreground",
  };
  tracker.register(fullEntry);
  tracker.register(runEntry);

  assert.equal(await tracker.terminate(fullEntry.pid, "SIGTERM"), true);
  assert.equal(await tracker.terminate(runEntry.pid, "SIGTERM"), true);
  assert.equal(tracker.list().length, 0);
  assert.equal(existsSync(fullLease), true);
  assert.equal(existsSync(runLease), true);
});

test("terminate keeps tracking and leases when identity is unknown or signaling fails", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-retain-leases-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const unknownFullLog = join(dir, "pi-oppi-compat-unknown.full.log");
  const unknownLease = `${unknownFullLog}.lease`;
  writeFileSync(unknownLease, "{}");
  const unknownTracker = createProcessTracker({
    verifyIdentity() {
      return "unknown";
    },
    waitMs() {},
  });
  const unknownEntry: ManagedProcessEntry = {
    ...fakeProcess(996301),
    logPath: unknownFullLog,
    startTime: "100",
  };
  unknownTracker.register(unknownEntry);
  assert.equal(await unknownTracker.terminate(unknownEntry.pid, "SIGTERM"), false);
  assert.equal(unknownTracker.isTracked(unknownEntry.pid), true);
  assert.equal(existsSync(unknownLease), true);

  const partialFullLog = join(dir, "pi-oppi-compat-partial.full.log");
  const partialLease = `${partialFullLog}.lease`;
  writeFileSync(partialLease, "{}");
  const partialSignals: Array<NodeJS.Signals | 0> = [];
  const partialTracker = createProcessTracker({
    processControlOps: {
      scanGroup() {
        return { status: "error", reason: "proc_scan_incomplete:1:1:EACCES" };
      },
      killTarget(_target, signal) {
        partialSignals.push(signal);
      },
      waitMs() {},
    },
  });
  const partialEntry: ManagedProcessEntry = {
    ...fakeProcess(996302),
    logPath: partialFullLog,
    startTime: "100",
  };
  partialTracker.register(partialEntry);
  assert.equal(await partialTracker.terminate(partialEntry.pid, "SIGTERM"), false);
  assert.equal(partialTracker.isTracked(partialEntry.pid), true);
  assert.equal(existsSync(partialLease), true);
  assert.deepEqual(partialSignals, []);

  const failedFullLog = join(dir, "pi-oppi-compat-failed.full.log");
  const failedLease = `${failedFullLog}.lease`;
  writeFileSync(failedLease, "{}");
  const failedSignals: Array<NodeJS.Signals | 0> = [];
  const failedTracker = createProcessTracker({
    processControlOps: {
      scanGroup(pgid) {
        return {
          status: "ok",
          members: [{ pid: pgid, pgrp: pgid, state: "S", startTime: "100" }],
        };
      },
      killTarget(_target, signal) {
        failedSignals.push(signal);
        const error = new Error("EPERM") as NodeJS.ErrnoException;
        error.code = "EPERM";
        throw error;
      },
      waitMs() {},
    },
  });
  const failedEntry: ManagedProcessEntry = {
    ...fakeProcess(996303),
    logPath: failedFullLog,
    startTime: "100",
  };
  failedTracker.register(failedEntry);
  assert.equal(await failedTracker.terminate(failedEntry.pid, "SIGTERM"), false);
  assert.equal(failedTracker.isTracked(failedEntry.pid), true);
  assert.equal(existsSync(failedLease), true);
  assert.deepEqual(failedSignals, ["SIGTERM"]);
});

test("terminate records visible lease cleanup issues when a full lease cannot be unlinked", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-lease-issue-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fullLog = join(dir, "pi-oppi-compat-issue.full.log");
  const leasePath = `${fullLog}.lease`;
  mkdirSync(leasePath);
  const tracker = createProcessTracker({
    verifyIdentity() {
      return "exited";
    },
    waitMs() {},
  });
  const entry: ManagedProcessEntry = {
    ...fakeProcess(996401),
    logPath: fullLog,
    startTime: "100",
  };
  tracker.register(entry);

  assert.equal(await tracker.terminate(entry.pid, "SIGTERM"), true);
  assert.equal(lstatSync(leasePath).isDirectory(), true);
  const issues = tracker.leaseCleanupIssues;
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.pid, entry.pid);
  assert.equal(issues[0]?.leasePath, leasePath);
  assert.equal(issues[0]?.status, "skipped");
  assert.match(issues[0]?.detail ?? "", /not a regular file/);
});

test("tracker termination delegates to process-control with reused leader priority over matching child", async () => {
  const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const leader = fakeProcess(997101);
  const childPid = 997102;
  const tracker = createProcessTracker({
    processControlOps: {
      scanGroup(pgid) {
        return {
          status: "ok",
          members: [
            { pid: pgid, pgrp: pgid, state: "S", startTime: "200" },
            { pid: childPid, pgrp: pgid, state: "S", startTime: "101" },
          ],
        };
      },
      killTarget(target, signal) {
        signals.push({ target, signal });
      },
      waitMs() {},
    },
  });
  tracker.register({
    ...leader,
    startTime: "100",
    startTimes: { [String(childPid)]: "101" },
  });

  assert.equal(await tracker.terminate(leader.pid, "SIGTERM"), false);
  assert.equal(tracker.isTracked(leader.pid), false);
  assert.deepEqual(signals, []);
});

test("tracker escalates to SIGKILL for a verified surviving child after the leader exits", async () => {
  const leader = fakeProcess(997201);
  const childPid = 997202;
  let phase: "initial" | "child-only" | "gone" = "initial";
  const signals: Array<NodeJS.Signals | 0> = [];
  const tracker = createProcessTracker({
    processControlOps: {
      scanGroup(pgid) {
        if (phase === "gone") return { status: "gone" };
        if (phase === "initial") {
          return {
            status: "ok",
            members: [
              { pid: pgid, pgrp: pgid, state: "S", startTime: "100" },
              { pid: childPid, pgrp: pgid, state: "S", startTime: "101" },
            ],
          };
        }
        return {
          status: "ok",
          members: [{ pid: childPid, pgrp: pgid, state: "S", startTime: "101" }],
        };
      },
      killTarget(_target, signal) {
        signals.push(signal);
        if (signal === "SIGTERM") phase = "child-only";
        if (signal === "SIGKILL") phase = "gone";
      },
      waitMs() {},
    },
  });
  tracker.register({
    ...leader,
    startTime: "100",
    startTimes: { [String(childPid)]: "101" },
  });

  assert.equal(await tracker.terminate(leader.pid, "SIGTERM"), true);
  assert.equal(tracker.isTracked(leader.pid), false);
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
});

test("restoreFromBranch selects the last valid custom state entry", () => {
  const state = createCompatRuntimeState(makeConfig());
  const entries = [
    { type: "message", data: {} },
    customStateEntry(
      { enabled: true, promptMode: "minimal", updatedAt: "2026-01-01T00:00:00.000Z" },
    ),
    customStateEntry(
      { enabled: false, promptMode: "minimal", updatedAt: "2026-01-02T00:00:00.000Z" },
    ),
    {
      type: "custom",
      customType: "other:state",
      data: { schemaVersion: 1, enabled: true, promptMode: "compat" },
    },
    {
      type: "custom",
      customType: BRANCH_STATE_ENTRY_TYPE,
      data: { schemaVersion: 2, enabled: true, promptMode: "compat" },
    },
  ];

  const restored = state.restoreFromBranch(entries);
  assert.equal(restored.schemaVersion, 1);
  assert.equal(restored.enabled, false);
  assert.equal(restored.promptMode, "minimal");
  assert.equal(restored.updatedAt, "2026-01-02T00:00:00.000Z");
  assert.equal(state.isEnabled(), false);
  assert.equal(state.getMode(), "off");
  assert.equal(state.getPromptMode(), "minimal");
  assert.deepEqual(state.getBranchState(), restored);
});

test("restoreFromBranch ignores mismatched types, schema versions, and malformed data", () => {
  const state = createCompatRuntimeState(makeConfig());
  state.setState({ enabled: false, promptMode: "minimal" });
  const entries = [
    customStateEntry({ enabled: true, promptMode: "minimal" }),
    {
      type: "custom",
      customType: "pi-oppi-compat:state",
      data: { schemaVersion: 1, enabled: false, promptMode: "compat" },
    },
    {
      type: "custom",
      customType: BRANCH_STATE_ENTRY_TYPE,
      data: { schemaVersion: 99, enabled: false, promptMode: "compat" },
    },
    {
      type: "custom",
      customType: BRANCH_STATE_ENTRY_TYPE,
      data: { schemaVersion: 1, enabled: "no", promptMode: "compat" },
    },
    {
      type: "custom",
      customType: BRANCH_STATE_ENTRY_TYPE,
      data: { schemaVersion: 1, enabled: false, promptMode: "verbose" },
    },
    { type: "custom", customType: BRANCH_STATE_ENTRY_TYPE, data: null },
  ];

  state.restoreFromBranch(entries);
  assert.equal(state.isEnabled(), true);
  assert.equal(state.getPromptMode(), "minimal");
});

test("restoreFromBranch falls back to config defaults on an empty branch", async () => {
  const defaults = makeConfig({ defaultEnabled: false, promptMode: "minimal" });
  const state = createCompatRuntimeState(defaults);
  state.setState({ enabled: true, promptMode: "compat" });
  state.restoreFromBranch([]);
  assert.equal(state.isEnabled(), false);
  assert.equal(state.getPromptMode(), "minimal");
  assert.equal(state.getBranchState().schemaVersion, BRANCH_STATE_SCHEMA_VERSION);
  assert.equal(state.getOutputDir(), defaults.outputDir);

  const mock = createMockPi();
  const runtime = registerStateAndPromptHooks(mock.pi, makeConfig());
  const sessionStart = firstHook(mock.hooks, "session_start");
  const branch = [customStateEntry({ enabled: false, promptMode: "minimal" })];
  await sessionStart({ reason: "startup" }, makeCtx({ branch }).ctx);
  assert.equal(runtime.isEnabled(), false);
  assert.equal(runtime.getPromptMode(), "minimal");
});

test("compat prompt mode only adds its own guidelines section and preserves everything else", () => {
  const state = createCompatRuntimeState(makeConfig({ promptMode: "compat" }));
  const options = makePromptOptions();
  const original = structuredClone(options);

  const result = applyCompatSystemPrompt(state, { systemPromptOptions: options });

  assert.equal(result, undefined);
  assert.deepEqual(options.sections, {
    existing: "keep me",
    [GUIDELINES_SECTION_KEY]: COMPAT_INSTRUCTIONS,
  });
  for (const key of [
    "customPrompt",
    "appendSystemPrompt",
    "selectedTools",
    "toolSnippets",
    "skills",
    "contextFiles",
    "model",
    "cwd",
  ]) {
    assert.deepEqual(options[key], original[key]);
  }
  assert.equal(options.forceSystemPrompt, undefined);
  assert.equal(state.hasExternalSystemPrompt(), false);
  for (const key of [GUIDELINES_SECTION_KEY, TOOLS_SECTION_KEY]) {
    assert.match(key, /^[a-z][a-z0-9_-]*$/);
    assert.notEqual(key, "preamble");
  }
  assert.notEqual(GUIDELINES_SECTION_KEY, TOOLS_SECTION_KEY);
  assert.ok(COMPAT_INSTRUCTIONS.includes("ask the user"));
  assert.ok(COMPAT_INSTRUCTIONS.includes("bash"));
  assert.ok(COMPAT_INSTRUCTIONS.length < 650);

  const freshOptions = makePromptOptions({ sections: undefined });
  applyCompatSystemPrompt(state, { systemPromptOptions: freshOptions });
  assert.equal(
    (freshOptions.sections as Record<string, string>)[GUIDELINES_SECTION_KEY],
    COMPAT_INSTRUCTIONS,
  );
});

test("external sections with colliding or legacy names are never silently overwritten", () => {
  const compatState = createCompatRuntimeState(makeConfig({ promptMode: "compat" }));
  const compatOptions = makePromptOptions({
    sections: {
      [GUIDELINES_SECTION_KEY]: "EXTERNAL GUIDELINES",
      harness_guidelines: "LEGACY EXTERNAL GUIDELINES",
    },
  });
  applyCompatSystemPrompt(compatState, { systemPromptOptions: compatOptions });
  assert.deepEqual(compatOptions.sections, {
    [GUIDELINES_SECTION_KEY]: "EXTERNAL GUIDELINES",
    harness_guidelines: "LEGACY EXTERNAL GUIDELINES",
  });

  const minimalState = createCompatRuntimeState(makeConfig({ promptMode: "minimal" }));
  const minimalOptions = makePromptOptions({
    sections: {
      [TOOLS_SECTION_KEY]: "EXTERNAL TOOLS",
      harness_tools: "LEGACY EXTERNAL TOOLS",
      [GUIDELINES_SECTION_KEY]: "EXTERNAL GUIDELINES",
    },
  });
  applyCompatSystemPrompt(minimalState, { systemPromptOptions: minimalOptions });
  assert.deepEqual(minimalOptions.sections, {
    [TOOLS_SECTION_KEY]: "EXTERNAL TOOLS",
    harness_tools: "LEGACY EXTERNAL TOOLS",
    [GUIDELINES_SECTION_KEY]: "EXTERNAL GUIDELINES",
  });
});

test("forceSystemPrompt blocks injection even when it is an empty string", () => {
  const state = createCompatRuntimeState(makeConfig({ promptMode: "compat" }));

  for (const forced of ["", "EXTERNAL FORCED PROMPT"]) {
    const options = makePromptOptions({ forceSystemPrompt: forced });
    const snapshot = structuredClone(options);
    const result = applyCompatSystemPrompt(state, { systemPromptOptions: options });
    assert.equal(result, undefined);
    assert.deepEqual(options, snapshot);
    assert.equal(state.hasExternalSystemPrompt(), true);
  }

  const cleanOptions = makePromptOptions();
  applyCompatSystemPrompt(state, { systemPromptOptions: cleanOptions });
  assert.equal(state.hasExternalSystemPrompt(), false);
  assert.equal(
    (cleanOptions.sections as Record<string, string>)[GUIDELINES_SECTION_KEY],
    COMPAT_INSTRUCTIONS,
  );
});

test("minimal prompt mode merges existing customPrompt and lists all visible tools", () => {
  const state = createCompatRuntimeState(makeConfig({ promptMode: "minimal" }));
  const options = makePromptOptions({ customPrompt: "CUSTOM SYSTEM PROMPT FROM FLAG" });

  const result = applyCompatSystemPrompt(state, { systemPromptOptions: options });

  assert.equal(result, undefined);
  assert.ok(String(options.customPrompt).startsWith("CUSTOM SYSTEM PROMPT FROM FLAG"));
  assert.ok(String(options.customPrompt).includes(COMPAT_INSTRUCTIONS));
  assert.equal(options.appendSystemPrompt, "ORCA ADDENDUM");
  assert.deepEqual(options.skills, [{ name: "skill-a" }]);
  assert.deepEqual(options.contextFiles, ["/home/tester/AGENTS.md"]);

  const tools = String((options.sections as Record<string, string>)[TOOLS_SECTION_KEY]);
  for (const name of ["read", "bash", "pi_lens_search", "mcp__docs__lookup"]) {
    assert.ok(tools.includes(name), `expected tool ${name} in section`);
  }
  assert.ok(tools.includes("Read files from disk"));
  assert.ok(tools.includes("Look up external documentation"));
  assert.equal(tools.includes("hidden_tool"), false);
  assert.equal(
    (options.sections as Record<string, string>)[GUIDELINES_SECTION_KEY],
    undefined,
  );
});

test("minimal prompt mode respects an explicit empty selectedTools list", () => {
  const state = createCompatRuntimeState(makeConfig({ promptMode: "minimal" }));
  const options = makePromptOptions({ selectedTools: [] });

  applyCompatSystemPrompt(state, { systemPromptOptions: options });

  const tools = String((options.sections as Record<string, string>)[TOOLS_SECTION_KEY]);
  assert.match(tools, /none reported/);
  for (const name of ["read", "bash", "hidden_tool", "pi_lens_search", "mcp__docs__lookup"]) {
    assert.equal(tools.includes(name), false, `unexpected tool ${name} in section`);
  }
});

test("minimal prompt mode falls back to default tools only when selectedTools is undefined and filters hiddenTools", () => {
  const state = createCompatRuntimeState(makeConfig({ promptMode: "minimal" }));
  const options = makePromptOptions({
    selectedTools: undefined,
    hiddenTools: ["bash", "edit"],
    toolSnippets: {
      read: "Read files",
      bash: "Run shell commands",
      edit: "Edit files",
      write: "Write files",
      unlisted_tool: "Not selected",
    },
  });

  applyCompatSystemPrompt(state, { systemPromptOptions: options });

  const tools = String((options.sections as Record<string, string>)[TOOLS_SECTION_KEY]);
  assert.ok(tools.includes("read: Read files"));
  assert.ok(tools.includes("write: Write files"));
  assert.equal(tools.includes("- bash"), false);
  assert.equal(tools.includes("bash"), false);
  assert.equal(tools.includes("edit"), false);
  assert.equal(tools.includes("unlisted_tool"), false);

  const filtered = makePromptOptions({
    selectedTools: ["read", "bash", "pi_lens_search", "mcp__docs__lookup"],
    hiddenTools: ["bash", "mcp__docs__lookup"],
  });
  applyCompatSystemPrompt(state, { systemPromptOptions: filtered });
  const filteredTools = String((filtered.sections as Record<string, string>)[TOOLS_SECTION_KEY]);
  assert.ok(filteredTools.includes("read"));
  assert.ok(filteredTools.includes("pi_lens_search"));
  assert.equal(filteredTools.includes("bash"), false);
  assert.equal(filteredTools.includes("mcp__docs__lookup"), false);
  assert.equal(filteredTools.includes("hidden_tool"), false);
});

test("prompt option type guards reject arrays and malformed containers", () => {
  const state = createCompatRuntimeState(makeConfig({ promptMode: "minimal" }));

  const arrayOptions: unknown = [];
  applyCompatSystemPrompt(state, { systemPromptOptions: arrayOptions as never });
  assert.deepEqual(arrayOptions, []);

  const options = makePromptOptions({
    sections: [] as never,
    hiddenTools: "bash" as never,
    selectedTools: undefined,
  });
  applyCompatSystemPrompt(state, { systemPromptOptions: options });
  assert.equal(Array.isArray(options.sections), false);
  const tools = String((options.sections as Record<string, string>)[TOOLS_SECTION_KEY]);
  assert.ok(tools.includes("bash"));
  assert.ok(tools.includes("read"));
});

test("minimal prompt mode writes a base preamble and non-builtin tool list when customPrompt is empty", () => {
  const state = createCompatRuntimeState(makeConfig({ promptMode: "minimal" }));
  const options = makePromptOptions({
    customPrompt: "",
    selectedTools: ["read", "pi_lens_diagnostics", "mcp__server__tool"],
    toolSnippets: {
      read: "Read files",
      pi_lens_diagnostics: "Probe LSP diagnostics",
      mcp__server__tool: "Call an MCP tool",
    },
  });

  const result = applyCompatSystemPrompt(state, { systemPromptOptions: options });

  assert.equal(result, undefined);
  const prompt = String(options.customPrompt);
  assert.ok(prompt.includes("coding assistant"));
  assert.ok(prompt.includes("Verify changes against real commands or files before concluding"));
  assert.ok(prompt.includes("Prefer read for inspecting files."));
  assert.ok(prompt.includes("ask the user"));
  assert.equal(prompt.includes("bash"), false);
  assert.equal(prompt.includes("edit"), false);
  assert.equal(prompt.includes("write"), false);
  const tools = String((options.sections as Record<string, string>)[TOOLS_SECTION_KEY]);
  assert.ok(tools.includes("pi_lens_diagnostics: Probe LSP diagnostics"));
  assert.ok(tools.includes("mcp__server__tool: Call an MCP tool"));
  assert.ok(tools.includes("read: Read files"));
  assert.equal(options.appendSystemPrompt, "ORCA ADDENDUM");
  assert.deepEqual(options.contextFiles, ["/home/tester/AGENTS.md"]);
});

test("prompt preambles never recommend hidden or unselected tools in compat and minimal modes", () => {
  const cases: Array<{
    name: string;
    selectedTools: readonly string[] | undefined;
    hiddenTools: readonly string[];
    expectedVisible: readonly string[];
    expectedHidden: readonly string[];
  }> = [
    {
      name: "empty selectedTools",
      selectedTools: [],
      hiddenTools: [],
      expectedVisible: [],
      expectedHidden: ["read", "bash", "edit", "write"],
    },
    {
      name: "bash hidden",
      selectedTools: undefined,
      hiddenTools: ["bash"],
      expectedVisible: ["read", "edit", "write"],
      expectedHidden: ["bash"],
    },
    {
      name: "read hidden",
      selectedTools: undefined,
      hiddenTools: ["read"],
      expectedVisible: ["bash", "edit", "write"],
      expectedHidden: ["read"],
    },
    {
      name: "edit hidden",
      selectedTools: undefined,
      hiddenTools: ["edit"],
      expectedVisible: ["read", "bash", "write"],
      expectedHidden: ["edit"],
    },
    {
      name: "write hidden",
      selectedTools: undefined,
      hiddenTools: ["write"],
      expectedVisible: ["read", "bash", "edit"],
      expectedHidden: ["write"],
    },
    {
      name: "all builtins hidden",
      selectedTools: undefined,
      hiddenTools: ["read", "bash", "edit", "write"],
      expectedVisible: [],
      expectedHidden: ["read", "bash", "edit", "write"],
    },
    {
      name: "bash only selected",
      selectedTools: ["bash"],
      hiddenTools: [],
      expectedVisible: ["bash"],
      expectedHidden: ["read", "edit", "write"],
    },
    {
      name: "hidden beats selected",
      selectedTools: ["read", "bash", "edit", "write"],
      hiddenTools: ["bash", "write"],
      expectedVisible: ["read", "edit"],
      expectedHidden: ["bash", "write"],
    },
  ];

  for (const mode of ["compat", "minimal"] as const) {
    for (const scenario of cases) {
      const state = createCompatRuntimeState(makeConfig({ promptMode: mode }));
      const options = makePromptOptions({
        customPrompt: "",
        sections: { existing: "keep me" },
        selectedTools: scenario.selectedTools,
        hiddenTools: scenario.hiddenTools,
      });
      applyCompatSystemPrompt(state, { systemPromptOptions: options });
      const guidelines =
        mode === "compat"
          ? String((options.sections as Record<string, string>)[GUIDELINES_SECTION_KEY] ?? "")
          : String(options.customPrompt ?? "");
      assert.ok(
        guidelines.includes("Verify changes against real commands or files before concluding"),
        `${mode}/${scenario.name} missing verify guideline: ${guidelines}`,
      );
      assert.ok(guidelines.includes("ask the user"), `${mode}/${scenario.name} missing ask guideline: ${guidelines}`);
      for (const name of scenario.expectedHidden) {
        assert.equal(
          new RegExp(`\\b${name}\\b`).test(guidelines),
          false,
          `${mode}/${scenario.name} must not recommend ${name}: ${guidelines}`,
        );
      }
      for (const name of scenario.expectedVisible) {
        if (name === "bash") continue;
        assert.equal(
          new RegExp(`\\b${name}\\b`).test(guidelines),
          true,
          `${mode}/${scenario.name} should recommend visible ${name}: ${guidelines}`,
        );
      }
      if (scenario.expectedVisible.includes("bash")) {
        assert.ok(
          guidelines.includes("bash for commands, builds, tests, and background jobs"),
          `${mode}/${scenario.name} should recommend bash: ${guidelines}`,
        );
      }
    }
  }
});

test("disabled state makes applyCompatSystemPrompt a complete no-op", () => {
  const state = createCompatRuntimeState(makeConfig({ defaultEnabled: false, promptMode: "minimal" }));
  const options = makePromptOptions({ customPrompt: "KEEP CUSTOM" });
  const snapshot = structuredClone(options);

  const result = applyCompatSystemPrompt(state, { systemPromptOptions: options });
  assert.equal(result, undefined);
  assert.deepEqual(options, snapshot);
  assert.equal(state.hasExternalSystemPrompt(), false);

  const forcedOptions = makePromptOptions({ forceSystemPrompt: "" });
  const forcedSnapshot = structuredClone(forcedOptions);
  applyCompatSystemPrompt(state, { systemPromptOptions: forcedOptions });
  assert.deepEqual(forcedOptions, forcedSnapshot);
  assert.equal(state.hasExternalSystemPrompt(), false);
});

test("/oppi status and idle switches persist branch state", async () => {
  const mock = createMockPi();
  const mockProcess = makeMockProcessOps();
  mockProcess.alive.add(992001);
  const state = registerStateAndPromptHooks(
    mock.pi,
    createCompatRuntimeState(makeConfig(), mockProcess.ops),
  );
  const { ctx, notices } = makeCtx();
  const command = mock.commands.get("oppi");
  assert.ok(command);
  assert.match(command.description, /pi-oppi-compat/);

  state.processes.register(fakeProcess(992001));
  await command.handler("", ctx);
  let message = notices.at(-1)?.message ?? "";
  assert.match(message, /enabled=on/);
  assert.match(message, /promptMode=compat/);
  assert.match(message, /trackedProcesses=1/);
  assert.match(message, /forceSystemPrompt=none/);
  assert.equal(notices.at(-1)?.level, "info");

  await command.handler("status", ctx);
  assert.match(notices.at(-1)?.message ?? "", /trackedProcesses=1/);
  assert.equal(mock.appends.length, 0);

  await command.handler("off", ctx);
  assert.equal(state.isEnabled(), false);
  assert.equal(state.getMode(), "off");
  assert.equal(mock.appends.length, 1);
  assert.equal(mock.appends[0]?.customType, BRANCH_STATE_ENTRY_TYPE);
  assert.equal((mock.appends[0]?.data as BranchState).schemaVersion, 1);
  assert.equal((mock.appends[0]?.data as BranchState).enabled, false);
  assert.equal((mock.appends[0]?.data as BranchState).promptMode, "compat");
  assert.match(notices.at(-1)?.message ?? "", /enabled=off/);

  await command.handler("on", ctx);
  assert.equal(state.isEnabled(), true);
  assert.equal(mock.appends.length, 2);
  assert.equal((mock.appends[1]?.data as BranchState).enabled, true);

  await command.handler("prompt minimal", ctx);
  assert.equal(state.getPromptMode(), "minimal");
  assert.equal(mock.appends.length, 3);
  assert.equal((mock.appends[2]?.data as BranchState).promptMode, "minimal");
  assert.equal((mock.appends[2]?.data as BranchState).enabled, true);
  assert.match(notices.at(-1)?.message ?? "", /promptMode=minimal/);

  await command.handler("prompt compat", ctx);
  assert.equal(state.getPromptMode(), "compat");
  assert.equal(mock.appends.length, 4);
  assert.equal((mock.appends[3]?.data as BranchState).promptMode, "compat");

  await command.handler("prompt", ctx);
  assert.match(notices.at(-1)?.message ?? "", /\/oppi \[status/);
  assert.equal(mock.appends.length, 4);

  await command.handler("bogus", ctx);
  assert.match(notices.at(-1)?.message ?? "", /\/oppi \[status/);
  assert.equal(notices.at(-1)?.level, "warning");
  assert.equal(mock.appends.length, 4);

  await command.handler("cleanup", ctx);
  assert.equal(state.processes.list().length, 0);
  assert.match(notices.at(-1)?.message ?? "", /terminated 1 tracked process group/);
  assert.equal(notices.at(-1)?.level, "info");
  assert.equal(mock.appends.length, 4);
  assert.ok(mockProcess.signals.every((call) => call.pgid === 992001));
});

test("/oppi refuses state switches while a turn is streaming", async () => {
  const mock = createMockPi();
  const state = registerStateAndPromptHooks(mock.pi, makeConfig());
  const { ctx, notices, setIdle } = makeCtx({ idle: false });
  const command = mock.commands.get("oppi");
  assert.ok(command);

  await command.handler("off", ctx);
  await command.handler("on", ctx);
  await command.handler("prompt minimal", ctx);
  await command.handler("prompt compat", ctx);

  assert.equal(mock.appends.length, 0);
  assert.equal(state.isEnabled(), true);
  assert.equal(state.getPromptMode(), "compat");
  assert.equal(notices.length, 4);
  for (const notice of notices) {
    assert.match(notice.message, /请等待当前回合空闲后再切换/);
    assert.equal(notice.level, "warning");
  }

  await command.handler("status", ctx);
  assert.equal(notices.length, 5);
  assert.equal(notices.at(-1)?.level, "info");

  setIdle(true);
  await command.handler("off", ctx);
  assert.equal(state.isEnabled(), false);
  assert.equal(mock.appends.length, 1);
});

test("session_shutdown and /oppi cleanup terminate tracked process groups", async () => {
  const mock = createMockPi();
  const mockProcess = makeMockProcessOps();
  const state = registerStateAndPromptHooks(
    mock.pi,
    createCompatRuntimeState(makeConfig(), mockProcess.ops),
  );
  const { ctx, notices } = makeCtx();
  const command = mock.commands.get("oppi");
  assert.ok(command);

  for (const pid of [993001, 993002]) {
    mockProcess.alive.add(pid);
    state.processes.register(fakeProcess(pid));
  }
  assert.equal(state.processes.list().length, 2);
  await command.handler("cleanup", ctx);
  assert.equal(state.processes.list().length, 0);
  assert.match(notices.at(-1)?.message ?? "", /terminated 2 tracked process group/);
  assert.equal(notices.at(-1)?.level, "info");
  assert.equal(mock.appends.length, 0);
  assert.ok(mockProcess.signals.every((call) => call.pgid === 993001 || call.pgid === 993002));

  mockProcess.alive.add(993003);
  state.processes.register(fakeProcess(993003));
  const shutdown = firstHook(mock.hooks, "session_shutdown");
  await shutdown({}, ctx);
  assert.equal(state.processes.list().length, 0);
  assert.ok(mockProcess.signals.some((call) => call.pgid === 993003));
});

test("/oppi cleanup reports still-active groups when termination fails", async () => {
  const mock = createMockPi();
  const mockProcess = makeMockProcessOps({ stubborn: [994001] });
  for (const pid of [994001, 994002]) mockProcess.alive.add(pid);
  const state = registerStateAndPromptHooks(
    mock.pi,
    createCompatRuntimeState(makeConfig(), mockProcess.ops),
  );
  const { ctx, notices } = makeCtx();
  const command = mock.commands.get("oppi");
  assert.ok(command);
  state.processes.register(fakeProcess(994001));
  state.processes.register(fakeProcess(994002));

  await command.handler("cleanup", ctx);
  assert.deepEqual(
    state.processes.list().map((entry) => entry.pid),
    [994001],
  );
  const message = notices.at(-1)?.message ?? "";
  assert.match(message, /terminated 1 tracked process group/);
  assert.match(message, /1 process group\(s\) still active/);
  assert.equal(notices.at(-1)?.level, "warning");
});

test("/oppi cleanup skips running foreground run.log entries while busy and reports the distinction", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-cleanup-foreground-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runLog = join(dir, "pi-oppi-compat-foreground.run.log");
  const fullLog = join(dir, "pi-oppi-compat-background.full.log");
  const runLease = `${runLog}.lease`;
  const fullLease = `${fullLog}.lease`;
  writeFileSync(runLease, "{}");
  writeFileSync(fullLease, "{}");
  const mock = createMockPi();
  const mockProcess = makeMockProcessOps();
  const state = registerStateAndPromptHooks(
    mock.pi,
    createCompatRuntimeState(makeConfig(), mockProcess.ops),
  );
  const { ctx, notices, setIdle } = makeCtx({ idle: false });
  const command = mock.commands.get("oppi");
  assert.ok(command);
  const foreground: ManagedProcessEntry = {
    ...fakeProcess(998001),
    logPath: runLog,
    lifecycle: "foreground",
  };
  const background: ManagedProcessEntry = {
    ...fakeProcess(998002),
    logPath: fullLog,
    lifecycle: "background",
  };
  mockProcess.alive.add(foreground.pid);
  mockProcess.alive.add(background.pid);
  state.processes.register(foreground);
  state.processes.register(background);

  await command.handler("cleanup", ctx);
  assert.equal(state.processes.isTracked(foreground.pid), true);
  assert.equal(state.processes.isTracked(background.pid), false);
  assert.equal(mockProcess.alive.has(foreground.pid), true);
  assert.equal(mockProcess.alive.has(background.pid), false);
  assert.ok(mockProcess.signals.every((call) => call.pgid === background.pid));
  assert.equal(existsSync(runLease), true);
  assert.equal(existsSync(fullLease), false);
  const message = notices.at(-1)?.message ?? "";
  assert.match(message, /terminated 1 tracked process group/);
  assert.match(message, /已清理 1 个已追踪后台进程组，当前运行中的前台命令不受影响/);
  assert.equal(notices.at(-1)?.level, "warning");

  setIdle(true);
  await command.handler("cleanup", ctx);
  assert.equal(state.processes.isTracked(foreground.pid), true);
  assert.equal(existsSync(runLease), true);
  assert.match(notices.at(-1)?.message ?? "", /skipped 1 running foreground command/);

  const shutdown = firstHook(mock.hooks, "session_shutdown");
  await shutdown({}, ctx);
  assert.equal(state.processes.list().length, 0);
  assert.equal(mockProcess.alive.has(foreground.pid), false);
  assert.equal(existsSync(runLease), true);
});

test("/oppi cleanup reclaims retained background run.log entries by lifecycle regardless of idle state", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-cleanup-lifecycle-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scenarios: Array<{
    name: string;
    lifecycle?: "background" | "foreground";
    idle: boolean;
    pid: number;
  }> = [
    { name: "explicit-busy", lifecycle: "background", idle: false, pid: 998101 },
    { name: "explicit-idle", lifecycle: "background", idle: true, pid: 998103 },
    { name: "omitted-busy", idle: false, pid: 998105 },
    { name: "omitted-idle", idle: true, pid: 998107 },
  ];
  for (const item of scenarios) {
    const runLog = join(dir, `pi-oppi-compat-${item.name}.run.log`);
    const leasePath = `${runLog}.lease`;
    writeFileSync(leasePath, "{}");
    const foregroundLog = join(dir, `pi-oppi-compat-${item.name}-foreground.run.log`);
    const foregroundLease = `${foregroundLog}.lease`;
    writeFileSync(foregroundLease, "{}");
    const mock = createMockPi();
    const mockProcess = makeMockProcessOps();
    const state = registerStateAndPromptHooks(
      mock.pi,
      createCompatRuntimeState(makeConfig(), mockProcess.ops),
    );
    const { ctx, notices } = makeCtx({ idle: item.idle });
    const command = mock.commands.get("oppi");
    assert.ok(command);
    const background: ManagedProcessEntry = {
      ...fakeProcess(item.pid),
      logPath: runLog,
      ...(item.lifecycle !== undefined ? { lifecycle: item.lifecycle } : {}),
    };
    const foreground: ManagedProcessEntry = {
      ...fakeProcess(item.pid + 1),
      logPath: foregroundLog,
      lifecycle: "foreground",
    };
    mockProcess.alive.add(background.pid);
    mockProcess.alive.add(foreground.pid);
    state.processes.register(background);
    state.processes.register(foreground);

    await command.handler("cleanup", ctx);
    assert.equal(state.processes.isTracked(background.pid), false, item.name);
    assert.equal(state.processes.isTracked(foreground.pid), true, item.name);
    assert.equal(mockProcess.alive.has(background.pid), false, item.name);
    assert.equal(mockProcess.alive.has(foreground.pid), true, item.name);
    assert.equal(existsSync(leasePath), false, item.name);
    assert.equal(existsSync(foregroundLease), true, item.name);
    assert.ok(mockProcess.signals.every((call) => call.pgid === background.pid), item.name);
    const message = notices.at(-1)?.message ?? "";
    assert.match(message, /terminated 1 tracked process group/, item.name);
    assert.equal(notices.at(-1)?.level, "warning", item.name);
  }
});

test("session_start and session_tree restore branch state on startup, resume, and tree moves", async () => {
  const mock = createMockPi();
  const state = registerStateAndPromptHooks(mock.pi, makeConfig());
  const sessionStart = firstHook(mock.hooks, "session_start");
  const sessionTree = firstHook(mock.hooks, "session_tree");

  const branchA = [
    customStateEntry({
      enabled: false,
      promptMode: "minimal",
      updatedAt: "2026-03-01T00:00:00.000Z",
    }),
  ];
  await sessionStart({ reason: "startup" }, makeCtx({ branch: branchA }).ctx);
  assert.equal(state.getMode(), "off");
  assert.equal(state.getPromptMode(), "minimal");
  assert.equal(state.getBranchState().updatedAt, "2026-03-01T00:00:00.000Z");

  const branchB = [
    customStateEntry({ enabled: false, promptMode: "minimal" }),
    customStateEntry({
      enabled: true,
      promptMode: "compat",
      updatedAt: "2026-03-02T00:00:00.000Z",
    }),
    { type: "custom", customType: "unrelated", data: { schemaVersion: 1 } },
  ];
  await sessionTree({}, makeCtx({ branch: branchB }).ctx);
  assert.equal(state.getMode(), "on");
  assert.equal(state.getPromptMode(), "compat");
  assert.equal(state.getBranchState().updatedAt, "2026-03-02T00:00:00.000Z");

  state.setState({ enabled: false, promptMode: "minimal" });
  await sessionStart({ reason: "resume" }, makeCtx({ branch: [] }).ctx);
  assert.equal(state.getMode(), "on");
  assert.equal(state.getPromptMode(), "compat");
  assert.equal(state.getBranchState().schemaVersion, BRANCH_STATE_SCHEMA_VERSION);
});

test("before_agent_start hook injects prompt and status reports external forceSystemPrompt", async () => {
  const mock = createMockPi();
  const state = registerStateAndPromptHooks(mock.pi, makeConfig());
  const before = firstHook(mock.hooks, "before_agent_start");

  const options = makePromptOptions();
  const result = await before({ systemPromptOptions: options }, {});
  assert.equal(result, undefined);
  assert.equal(
    (options.sections as Record<string, string>)[GUIDELINES_SECTION_KEY],
    COMPAT_INSTRUCTIONS,
  );

  const forcedOptions = makePromptOptions({ forceSystemPrompt: "" });
  await before({ systemPromptOptions: forcedOptions }, {});
  assert.equal(state.hasExternalSystemPrompt(), true);
  assert.equal(
    (forcedOptions.sections as Record<string, string>)[GUIDELINES_SECTION_KEY],
    undefined,
  );

  const command = mock.commands.get("oppi");
  assert.ok(command);
  const { ctx, notices } = makeCtx();
  await command.handler("status", ctx);
  const message = notices.at(-1)?.message ?? "";
  assert.match(message, /forceSystemPrompt=detected/);
  assert.match(message, /当前会话存在外部强制 systemPrompt，扩展提示未注入/);
});
