import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  collapseCarriageReturns,
  createCompatBashTool,
  detectTruncationStrategy,
  ensurePrivateOutputDir,
  prepareBashArguments,
  pruneOutputLogs,
  readBoundedFileText,
} from "../src/bash-engine.ts";
import { createDefaultCompatConfig, type CompatRuntimeState, type ManagedProcessEntry, type ManagedProcessTracker } from "../src/types.ts";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "pi-oppi-bash-engine-"));
}

function makeTracker() {
  const entries: ManagedProcessEntry[] = [];
  const seen: ManagedProcessEntry[] = [];
  const killGroup = (pgid: number, signal: NodeJS.Signals) => {
    try {
      process.kill(-pgid, signal);
    } catch {
      try {
        process.kill(pgid, signal);
      } catch {}
    }
  };
  const tracker: ManagedProcessTracker = {
    register(entry) {
      entries.push(entry);
      seen.push(entry);
    },
    unregister(pid) {
      const index = entries.findIndex((entry) => entry.pid === pid);
      if (index === -1) return false;
      entries.splice(index, 1);
      return true;
    },
    isTracked(pid) {
      return entries.some((entry) => entry.pid === pid || entry.pgid === pid);
    },
    list() {
      return [...entries];
    },
    async terminate(pid, signal = "SIGKILL") {
      const index = entries.findIndex((entry) => entry.pid === pid);
      if (index === -1) return false;
      const [entry] = entries.splice(index, 1);
      if (entry) killGroup(entry.pgid, signal);
      return true;
    },
    async terminateAll(signal = "SIGKILL") {
      const pids = entries.map((entry) => entry.pid);
      for (const entry of [...entries]) killGroup(entry.pgid, signal);
      entries.length = 0;
      return pids;
    },
  };
  return { tracker, entries, seen };
}

function makeState(outputDir: string, overrides: Partial<ReturnType<typeof createDefaultCompatConfig>> = {}, enabled = true) {
  const { tracker, entries, seen } = makeTracker();
  const config = { ...createDefaultCompatConfig(join(outputDir, "home")), outputDir, ...overrides };
  const branch = {
    schemaVersion: 1 as const,
    enabled,
    promptMode: "compat" as const,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const state: CompatRuntimeState = {
    config,
    processes: tracker,
    getBranchState: () => branch,
    getMode: () => (branch.enabled ? "on" : "off"),
    isEnabled: () => branch.enabled,
    getPromptMode: () => branch.promptMode,
    getOutputDir: () => config.outputDir,
  };
  return { state, tracker, entries, seen };
}

function makeNativeFactory(options: { prepareArguments?: (args: unknown) => unknown } = {}) {
  const calls: string[] = [];
  const executed: Array<{ cwd: string; params: any }> = [];
  const factory = (cwd: string) => {
    calls.push(cwd);
    return {
      name: "bash",
      label: "Bash",
      description: "native bash description",
      promptSnippet: "native snippet",
      promptGuidelines: ["guideline-one"],
      outputSchema: { type: "object" },
      parameters: { type: "object" },
      ...(options.prepareArguments !== undefined ? { prepareArguments: options.prepareArguments } : {}),
      async execute(_id: string, params: any, _signal?: AbortSignal, _onUpdate?: any, ctx?: any) {
        executed.push({ cwd, params });
        return { content: [{ type: "text", text: `native:${cwd}` }], delegated: { cwd, params, ctx } };
      },
    };
  };
  return { factory, calls, executed };
}

const FakeType = {
  Object: (properties: Record<string, unknown>) => ({ type: "object", properties }),
  String: (options: unknown) => ({ type: "string", ...(options as object) }),
  Optional: (schema: unknown) => schema,
  Number: (options: unknown) => ({ type: "number", ...(options as object) }),
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (predicate: () => boolean, timeoutMs = 3000): Promise<boolean> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await delay(20);
  }
  return predicate();
};
const readText = (result: any): string => result.content.map((part: any) => part.text).join("");
const makePrivateOutputDir = (dir: string): string => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
};
const fullLineCount = (text: string): number => (text ? text.replace(/\n$/, "").split("\n").length : 0);
const readProcStartTime = (pid: number): string => {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const closeParen = stat.lastIndexOf(")");
  return stat.slice(closeParen + 2).split(" ")[19] ?? "";
};
const cjsFs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");

test("collapseCarriageReturns collapses progress lines and preserves CRLF", () => {
  assert.equal(collapseCarriageReturns("plain text\nsecond"), "plain text\nsecond");
  assert.equal(collapseCarriageReturns("10%\r50%\r100%\n"), "100%\n");
  assert.equal(collapseCarriageReturns("a\r\nb\r\n"), "a\nb\n");
  assert.equal(collapseCarriageReturns("progress 50%\rcomplete\nnext line"), "complete\nnext line");
  assert.equal(collapseCarriageReturns("line1\rpart\nline2\rdone"), "part\ndone");
  assert.equal(collapseCarriageReturns("one\r\ntwo\rthree\n"), "one\nthree\n");
});

test("detectTruncationStrategy keeps file viewers contiguous tail-only and builds head-tail", () => {
  const tailOnlyCommands = [
    "cat file.txt",
    "sed -n '1,20p' file",
    "head -n 5 file",
    "tail -n 5 file",
    "grep foo file",
    "cat a | grep b",
    "ls -la",
    "echo hi",
  ];
  for (const command of tailOnlyCommands) {
    assert.equal(detectTruncationStrategy(command), "tail-only", command);
  }
  for (const command of [
    "npm test",
    "pnpm run build",
    "cargo test",
    "pytest -q",
    "go test ./...",
    "make -j2",
    "cmake --build build",
    "tsc --noEmit",
    "node --test tests/foo.test.ts",
    "git log -5",
    "git diff --stat",
  ]) {
    assert.equal(detectTruncationStrategy(command), "head-tail", command);
  }
  assert.equal(detectTruncationStrategy("npm test && cat output.log"), "tail-only");
  assert.equal(detectTruncationStrategy("git log --oneline | head -5"), "tail-only");
});

test("readBoundedFileText truncates small files for head-tail and tail-only", () => {
  const dir = makeTempDir();
  try {
    const file = join(dir, "small.txt");
    const lines = Array.from({ length: 120 }, (_, index) => `line-${String(index + 1).padStart(3, "0")}-${"x".repeat(20)}`);
    writeFileSync(file, lines.join("\n") + "\n");

    const tail = readBoundedFileText(file, 160, "tail-only");
    assert.equal(tail.truncated, true);
    assert.equal(tail.truncatedBy, "bytes");
    assert.equal(tail.totalLines, 120);
    assert.equal(tail.outputLines, fullLineCount(tail.text));
    assert.ok(tail.text.endsWith(lines[lines.length - 1] + "\n"));
    assert.ok(tail.outputBytes <= 160 * 4);
    assert.ok(tail.text.length <= 160);

    const headTail = readBoundedFileText(file, 320, "head-tail");
    assert.equal(headTail.truncated, true);
    assert.equal(headTail.totalLines, 120);
    assert.ok(headTail.text.includes("line-001"));
    assert.ok(headTail.text.includes("line-120"));
    assert.ok(headTail.text.includes("omitted"));
    assert.ok(headTail.outputLines > 0 && headTail.outputLines < 120);
    assert.ok(headTail.text.length <= 320);

    const full = readBoundedFileText(file, 100000, "tail-only");
    assert.equal(full.truncated, false);
    assert.equal(full.truncatedBy, null);
    assert.equal(full.outputLines, 120);
    assert.equal(full.totalBytes, Buffer.byteLength(readFileSync(file, "utf8")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readBoundedFileText reads multi-megabyte files with bounded windows and exact metadata", () => {
  const dir = makeTempDir();
  try {
    const file = join(dir, "large.txt");
    const totalLines = 40000;
    const chunks: string[] = [];
    for (let start = 1; start <= totalLines; start += 1000) {
      const block: string[] = [];
      for (let n = start; n < start + 1000; n++) block.push(`line-${String(n).padStart(6, "0")}-${"y".repeat(40)}`);
      chunks.push(block.join("\n") + "\n");
    }
    writeFileSync(file, chunks.join(""));
    const size = statSync(file).size;
    assert.ok(size > 1.5 * 1024 * 1024);

    const tail = readBoundedFileText(file, 200, "tail-only");
    assert.equal(tail.truncated, true);
    assert.equal(tail.totalBytes, size);
    assert.equal(tail.totalLines, totalLines);
    assert.ok(tail.outputLines > 0 && tail.outputLines <= 10);
    assert.ok(tail.text.length <= 200);
    assert.ok(tail.text.includes("line-040000"));
    assert.equal(tail.outputLines, fullLineCount(tail.text));
    assert.match(tail.text.split("\n")[0]!, /^line-\d{6}-y+$/);

    const headTail = readBoundedFileText(file, 600, "head-tail");
    assert.equal(headTail.truncated, true);
    assert.equal(headTail.totalBytes, size);
    assert.equal(headTail.totalLines, totalLines);
    assert.ok(headTail.text.includes("line-000001"));
    assert.ok(headTail.text.includes("line-040000"));
    assert.ok(headTail.text.includes("omitted"));
    assert.ok(headTail.text.length < 1200);
    assert.ok(headTail.outputLines > 0 && headTail.outputLines < totalLines);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readBoundedFileText tail-only drops partial leading lines and counts only returned complete lines", () => {
  const dir = makeTempDir();
  try {
    const small = join(dir, "lines.txt");
    const lineCount = 300;
    const lines = Array.from({ length: lineCount }, (_, i) => `row-${String(i + 1).padStart(4, "0")}-${"x".repeat(24)}`);
    writeFileSync(small, lines.join("\n") + "\n");
    const smallSize = statSync(small).size;

    const cut = readBoundedFileText(small, 95, "tail-only");
    assert.equal(cut.truncated, true);
    assert.equal(cut.totalBytes, smallSize);
    assert.equal(cut.totalLines, lineCount);
    assert.ok(cut.outputLines > 0);
    assert.equal(cut.outputLines, fullLineCount(cut.text));
    const cutLines = cut.text.replace(/\n$/, "").split("\n");
    assert.equal(cutLines.length, cut.outputLines);
    for (const line of cutLines) assert.match(line, /^row-\d{4}-x{24}$/);
    assert.equal(cut.text, lines.slice(lineCount - cut.outputLines).join("\n") + "\n");

    const crFile = join(dir, "cr.txt");
    const crRaw = `${"progress".repeat(80)}\rfinal-1\nfinal-2\nfinal-3\n`;
    writeFileSync(crFile, crRaw);
    const crSize = statSync(crFile).size;
    const cr = readBoundedFileText(crFile, 64, "tail-only");
    assert.equal(cr.totalBytes, crSize);
    assert.ok(crSize > 64);
    assert.equal(cr.truncated, true, "CR collapse must not hide real file truncation");
    assert.equal(cr.text, "final-1\nfinal-2\nfinal-3\n");
    assert.equal(cr.outputLines, 3);

    const large = join(dir, "large-cr.txt");
    const largeLines: string[] = [];
    for (let i = 1; i <= 12000; i++) largeLines.push(`${"junk".repeat(12)}\rprogress-${String(i).padStart(5, "0")}\n`);
    writeFileSync(large, largeLines.join(""));
    const largeSize = statSync(large).size;
    assert.ok(largeSize > 256 * 1024);
    const largeCr = readBoundedFileText(large, 150, "tail-only");
    assert.equal(largeCr.truncated, true);
    assert.equal(largeCr.totalBytes, largeSize);
    assert.ok(largeCr.text.length <= 150);
    assert.equal(largeCr.outputLines, fullLineCount(largeCr.text));
    const largeOutLines = largeCr.text.replace(/\n$/, "").split("\n");
    assert.equal(largeOutLines.length, largeCr.outputLines);
    for (const line of largeOutLines) assert.match(line, /^progress-\d{5}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ensurePrivateOutputDir creates private dirs, rejects shared tmp, and never chmods existing user dirs", () => {
  const dir = makeTempDir();
  try {
    assert.throws(() => ensurePrivateOutputDir("/tmp", { maxLogFiles: 5, maxLogBytes: 1000, maxLogAgeDays: 7 }), /shared temporary/);

    const fresh = join(dir, "nested", "output");
    const effectiveFresh = ensurePrivateOutputDir(fresh, { maxLogFiles: 10, maxLogBytes: 1000, maxLogAgeDays: 7 });
    assert.equal(effectiveFresh, fresh);
    assert.equal(statSync(fresh).mode & 0o777, 0o700);

    const userDir = join(dir, "user-output");
    mkdirSync(userDir, { recursive: true, mode: 0o755 });
    chmodSync(userDir, 0o755);
    const otherLog = join(userDir, "someone-else.full.log");
    writeFileSync(otherLog, "keep me");
    const effectiveUser = ensurePrivateOutputDir(userDir, { maxLogFiles: 1, maxLogBytes: 10, maxLogAgeDays: 7 });
    assert.notEqual(effectiveUser, userDir);
    assert.equal(statSync(userDir).mode & 0o777, 0o755, "existing user directory mode must not be changed");
    assert.equal(statSync(effectiveUser).mode & 0o777, 0o700);
    assert.equal(existsSync(otherLog), true, "unrelated logs in user directory must be untouched");

    writeFileSync(otherLog, "still keep me");
    pruneOutputLogs(userDir, { maxLogFiles: 0, maxLogBytes: 0, maxLogAgeDays: 0 });
    assert.equal(existsSync(otherLog), true, "prune must ignore bare .full.log files not owned by this extension");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pruneOutputLogs only scans own prefix and skips protected active logs", () => {
  const dir = makeTempDir();
  try {
    const out = makePrivateOutputDir(join(dir, "own-logs"));
    const oldOwn = join(out, "pi-oppi-compat-1-1-1.full.log");
    const activeOwn = join(out, "pi-oppi-compat-2-2-2.full.log");
    const newestOwn = join(out, "pi-oppi-compat-3-3-3.full.log");
    const foreign = join(out, "foreign.full.log");
    for (const file of [oldOwn, activeOwn, newestOwn]) writeFileSync(file, "z".repeat(100));
    writeFileSync(foreign, "keep");
    const now = Date.now() / 1000;
    utimesSync(oldOwn, now - 400, now - 400);
    utimesSync(activeOwn, now - 300, now - 300);
    utimesSync(newestOwn, now - 100, now - 100);

    pruneOutputLogs(out, { maxLogFiles: 1, maxLogBytes: 150, maxLogAgeDays: 7 }, new Set([activeOwn, newestOwn]));
    assert.equal(existsSync(oldOwn), false);
    assert.equal(existsSync(activeOwn), true, "protected active log must survive pruning");
    assert.equal(existsSync(newestOwn), true, "just-produced log must survive pruning");
    assert.equal(existsSync(foreign), true);

    pruneOutputLogs(out, { maxLogFiles: 10, maxLogBytes: 1000, maxLogAgeDays: 7 }, new Set([activeOwn, newestOwn]));
    assert.equal(existsSync(activeOwn), true);
    assert.equal(existsSync(newestOwn), true);
    assert.equal(existsSync(foreign), true);
    assert.equal(readdirSync(out).filter((name) => name.startsWith("pi-oppi-compat-") && name.endsWith(".full.log")).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prepareBashArguments normalizes aliases and reports all parameter problems at once", () => {
  assert.deepEqual(prepareBashArguments({ cmd: "echo hi" }), { command: "echo hi" });
  assert.deepEqual(prepareBashArguments({ script: "pwd", timeout_seconds: 12 }), { command: "pwd", timeout: 12 });
  assert.deepEqual(prepareBashArguments({ command: "ls", timeoutSeconds: 3 }), { command: "ls", timeout: 3 });
  assert.deepEqual(prepareBashArguments({ cmd: "ls", timeout_sec: 2 }), { command: "ls", timeout: 2 });

  assert.throws(
    () => prepareBashArguments({ timeout_seconds: 10, bogus: 1, another: "x" }),
    (error: any) => {
      const message = String(error.message);
      assert.match(message, /missing required parameter command/);
      assert.match(message, /command \(required, string\)/);
      assert.match(message, /timeout \(optional, seconds/);
      assert.match(message, /unknown parameters: bogus, another/);
      assert.doesNotMatch(message, /Unknown parameters received/);
      assert.equal((message.match(/bogus/g) ?? []).length, 1, "unknown parameter names must be reported once");
      assert.equal((message.match(/another/g) ?? []).length, 1, "unknown parameter names must be reported once");
      return true;
    },
  );
  assert.throws(
    () => prepareBashArguments({ command: 42, timeout: "soon", extra: true }),
    (error: any) => {
      const message = String(error.message);
      assert.match(message, /command must be a non-empty string/);
      assert.match(message, /timeout must be a positive number of seconds/);
      assert.match(message, /unknown parameters: extra/);
      assert.match(message, /command \(required, string\)/);
      return true;
    },
  );
  assert.throws(() => prepareBashArguments({ command: "echo hi", unexpected: 1 }), /unknown parameters: unexpected/);
  assert.throws(() => prepareBashArguments({ command: "echo hi", timeout: 0 }), /timeout must be a positive number/);
  assert.throws(() => prepareBashArguments({ command: "echo hi", timeout: 90000 }), /max 86400/);
  assert.throws(() => prepareBashArguments(null), /expected an object/);
  assert.throws(() => prepareBashArguments([1, 2]), /expected an object/);
});

test("createCompatBashTool delegates to nativeFactory when disabled and preserves metadata", async () => {
  const dir = makeTempDir();
  try {
    const { state } = makeState(join(dir, "output"), {}, false);
    const { factory, calls, executed } = makeNativeFactory();
    const tool = createCompatBashTool({ state, baseCwd: "/base/cwd", nativeFactory: factory, Type: FakeType });
    assert.equal(tool.name, "bash");
    assert.equal(tool.label, "Bash");
    assert.equal(tool.description, "native bash description");
    assert.equal(tool.promptSnippet, "native snippet");
    assert.deepEqual(tool.promptGuidelines, ["guideline-one"]);
    assert.deepEqual(tool.outputSchema, { type: "object" });
    assert.ok(calls.includes("/base/cwd"));
    assert.ok(tool.parameters?.properties.command);

    const rawNativeArgs = { command: "pwd", timeout: 90000 };
    const preparedDisabled = tool.prepareArguments!(rawNativeArgs);
    assert.strictEqual(preparedDisabled, rawNativeArgs, "disabled mode must pass arguments through unchanged");
    assert.deepEqual(preparedDisabled, { command: "pwd", timeout: 90000 });

    const result = await tool.execute!("call-1", preparedDisabled, undefined, undefined, { cwd: "/custom/cwd" });
    assert.equal(result.content[0].text, "native:/custom/cwd");
    assert.equal(result.delegated.cwd, "/custom/cwd");
    assert.equal(result.delegated.params.command, "pwd");
    assert.equal(result.delegated.params.timeout, 90000);
    assert.ok(calls.includes("/custom/cwd"));
    assert.equal(executed.at(-1)?.params.timeout, 90000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("disabled prepareArguments delegates to the native prepareArguments when present", () => {
  const dir = makeTempDir();
  try {
    const { state } = makeState(join(dir, "output"), {}, false);
    const received: unknown[] = [];
    const nativePrepare = (args: unknown) => {
      received.push(args);
      return { ...(args as Record<string, unknown>), nativePrepared: true };
    };
    const { factory } = makeNativeFactory({ prepareArguments: nativePrepare });
    const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
    const args = { command: "echo hi", timeout: 90000 };
    const prepared = tool.prepareArguments!(args) as any;
    assert.deepEqual(prepared, { command: "echo hi", timeout: 90000, nativePrepared: true });
    assert.equal(received.length, 1);
    assert.strictEqual(received[0], args);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createCompatBashTool runs real bash with normal, nonzero, and session env behavior", async () => {
  const dir = makeTempDir();
  const prevSessionId = process.env.PI_SESSION_ID;
  const prevModel = process.env.PI_MODEL;
  try {
    const { state } = makeState(join(dir, "output"));
    const { factory } = makeNativeFactory();
    const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });

    const okLiteral = tool.prepareArguments!({ command: "printf 'hello\\nworld\\n'" }) as any;
    const ok = await tool.execute!("id-ok", okLiteral, undefined, undefined, { cwd: dir });
    assert.equal(ok.isError, undefined);
    assert.match(readText(ok), /hello\nworld/);
    assert.equal(ok.structuredContent.exit_code, 0);
    assert.equal(ok.structuredContent.truncated, false);
    assert.equal(ok.structuredContent.output, readText(ok));
    assert.equal(typeof ok.structuredContent.wall_time_seconds, "number");
    assert.equal(ok.details, undefined);

    const failLiteral = tool.prepareArguments!({ command: "echo boom; exit 3" }) as any;
    const fail = await tool.execute!("id-fail", failLiteral, undefined, undefined, { cwd: dir });
    assert.equal(fail.isError, true);
    assert.equal(fail.structuredContent.exit_code, 3);
    assert.equal(fail.structuredContent.output, "boom\n");
    assert.doesNotMatch(fail.structuredContent.output, /exited with code/);
    assert.match(readText(fail), /boom/);
    assert.match(readText(fail), /exited with code 3/);

    process.env.PI_SESSION_ID = "stale-session";
    process.env.PI_MODEL = "stale-model";
    const envCommand =
      "printf '%s|%s|%s|%s|%s' \"$PI_SESSION_ID\" \"$PI_SESSION_FILE\" \"$PI_PROVIDER\" \"$PI_MODEL\" \"$PI_REASONING_LEVEL\"";
    const envLiteral = tool.prepareArguments!({ command: envCommand }) as any;
    const envResult = await tool.execute!("id-env", envLiteral, undefined, undefined, {
      cwd: dir,
      sessionManager: {
        getSessionId: () => "sess-123",
        getSessionFile: () => "/sessions/sess-123.jsonl",
      },
      model: { provider: "example-provider", id: "group/test-model" },
      thinkingLevel: "high",
    });
    assert.equal(readText(envResult), "sess-123|/sessions/sess-123.jsonl|example-provider|group/test-model|high");

    const noCtxEnv = await tool.execute!("id-env-2", envLiteral, undefined, undefined, { cwd: dir });
    assert.equal(readText(noCtxEnv), "||||");
  } finally {
    if (prevSessionId === undefined) delete process.env.PI_SESSION_ID;
    else process.env.PI_SESSION_ID = prevSessionId;
    if (prevModel === undefined) delete process.env.PI_MODEL;
    else process.env.PI_MODEL = prevModel;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createCompatBashTool streams throttled onUpdate previews", async () => {
  const dir = makeTempDir();
  try {
    const { state } = makeState(join(dir, "output"));
    const { factory } = makeNativeFactory();
    const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
    const updates: any[] = [];
    const command = "for i in 1 2 3 4 5 6; do echo tick-$i; sleep 0.15; done";
    const params = tool.prepareArguments!({ command }) as any;
    const result = await tool.execute!("id-stream", params, undefined, (update: any) => updates.push(update), { cwd: dir });
    assert.equal(result.isError, undefined);
    assert.match(readText(result), /tick-6/);
    assert.ok(updates.length >= 3, `expected multiple onUpdate calls, got ${updates.length}`);
    assert.deepEqual(updates[0], { content: [], details: undefined });
    assert.ok(updates.slice(1).some((update) => update.content.length === 1 && /tick-1/.test(update.content[0].text)));
    assert.ok(updates.some((update) => update.content.length === 1 && /tick-/.test(update.content[0].text)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createCompatBashTool truncates long output into private .full.log and prunes old own logs", async () => {
  const dir = makeTempDir();
  try {
    const outputDir = makePrivateOutputDir(join(dir, "output"));
    const oldLog = join(outputDir, "pi-oppi-compat-old-1-1.full.log");
    const foreignLog = join(outputDir, "someone-else.full.log");
    writeFileSync(oldLog, "old");
    writeFileSync(foreignLog, "foreign");
    const oldSeconds = Date.now() / 1000 - 3600;
    utimesSync(oldLog, oldSeconds, oldSeconds);
    const { state } = makeState(outputDir, {
      maxOutputChars: 300,
      maxLogFiles: 1,
      maxLogBytes: 2 * 1024 * 1024,
      maxLogAgeDays: 14,
    });
    const { factory } = makeNativeFactory();
    const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
    const command = "i=0; while [ $i -lt 400 ]; do i=$((i+1)); echo \"row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
    const params = tool.prepareArguments!({ command }) as any;
    const result = await tool.execute!("id-long", params, undefined, undefined, { cwd: dir });

    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.truncated, true);
    assert.equal(typeof result.structuredContent.full_output_path, "string");
    const fullPath = result.structuredContent.full_output_path as string;
    assert.ok(fullPath.endsWith(".full.log"));
    assert.match(fullPath.split("/").pop()!, /^pi-oppi-compat-\d+-\d+-\d+\.full\.log$/);
    assert.equal(existsSync(fullPath), true);
    assert.equal(existsSync(oldLog), false);
    assert.equal(existsSync(foreignLog), true);
    assert.equal(statSync(outputDir).mode & 0o777, 0o700);
    const fullText = readFileSync(fullPath, "utf8");
    assert.match(fullText, /row-1-/);
    assert.match(fullText, /row-400-/);
    assert.equal(fullText.trimEnd().split("\n").length, 400);

    assert.ok(result.details);
    assert.equal(result.details.truncation.truncated, true);
    assert.equal(result.details.truncation.totalLines, 400);
    assert.equal(result.details.fullOutputPath, fullPath);
    assert.equal(result.details.truncation.maxBytes, 300);
    assert.ok(result.details.truncation.outputLines > 0);
    assert.ok(result.details.truncation.outputLines < 400);
    assert.equal(result.details.truncation.outputLines, result.structuredContent.output.replace(/\n$/, "").split("\n").length);
    assert.ok(result.details.truncation.outputBytes < result.details.truncation.totalBytes);
    assert.equal(result.structuredContent.output, result.details.truncation.content);
    assert.doesNotMatch(result.structuredContent.output, /Output truncated|Command exited/);
    assert.match(readText(result), /Output truncated/);
    assert.ok(readText(result).includes(fullPath));

    const logs = readdirSync(outputDir).filter((name) => name.startsWith("pi-oppi-compat-") && name.endsWith(".full.log"));
    assert.equal(logs.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createCompatBashTool reports full_output_error without a stale path when maxLogBytes cannot retain the log", async () => {
  const dir = makeTempDir();
  try {
    const outputDir = makePrivateOutputDir(join(dir, "output"));
    const { state } = makeState(outputDir, {
      maxOutputChars: 200,
      maxLogFiles: 5,
      maxLogBytes: 1024,
      maxLogAgeDays: 7,
    });
    const { factory } = makeNativeFactory();
    const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
    const command = "i=0; while [ $i -lt 150 ]; do i=$((i+1)); echo \"overflow-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
    const params = tool.prepareArguments!({ command }) as any;
    const result = await tool.execute!("id-overflow", params, undefined, undefined, { cwd: dir });

    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.truncated, true);
    assert.equal(result.structuredContent.full_output_path, undefined);
    assert.equal(typeof result.structuredContent.full_output_error, "string");
    assert.match(result.structuredContent.full_output_error, /maxLogBytes/);
    assert.equal(result.details.fullOutputPath, undefined);
    assert.equal(result.details.fullOutputError, result.structuredContent.full_output_error);
    assert.equal(result.structuredContent.output, result.details.truncation.content);
    assert.match(readText(result), /Failed to retain full log/);
    assert.doesNotMatch(readText(result), /Full output:/);
    assert.equal(
      readdirSync(outputDir).filter((name) => name.endsWith(".full.log") || name.endsWith(".run.log") || name.endsWith(".lease")).length,
      0,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("active background log paths and just-produced logs are protected from pruning", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "bg.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir, {
    maxOutputChars: 200,
    maxLogFiles: 1,
    maxLogBytes: 10 * 1024 * 1024,
    maxLogAgeDays: 7,
  });
  const { factory } = makeNativeFactory();
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
  let bgPid = 0;
  try {
    const bgCommand = `nohup sleep 20 >/dev/null 2>&1 & echo $! > '${pidFile}'; echo started-bg`;
    const bgResult = await tool.execute!(
      "id-bg",
      tool.prepareArguments!({ command: bgCommand }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(bgResult.isError, true);
    assert.equal(bgResult.structuredContent.process_group_status, "unknown");
    assert.equal(existsSync(pidFile), true);
    bgPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    assert.equal(isAlive(bgPid), true);
    assert.equal(entries.length, 1);
    const survivorLog = entries[0]!.logPath;
    assert.equal(typeof survivorLog, "string");
    assert.equal(existsSync(survivorLog!), true, "background survivor log must exist and be registered");
    assert.match(survivorLog!.split("/").pop()!, /^pi-oppi-compat-.*\.full\.log$/);

    const oldOwn = join(outputDir, "pi-oppi-compat-0-0-0.full.log");
    writeFileSync(oldOwn, "old");
    const oldSeconds = Date.now() / 1000 - 3600;
    utimesSync(oldOwn, oldSeconds, oldSeconds);

    const longCommand = "i=0; while [ $i -lt 200 ]; do i=$((i+1)); echo \"second-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
    const second = await tool.execute!(
      "id-second",
      tool.prepareArguments!({ command: longCommand }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(second.structuredContent.truncated, true);
    const newPath = second.structuredContent.full_output_path as string;
    assert.equal(typeof newPath, "string");
    assert.equal(existsSync(newPath), true);
    assert.equal(existsSync(survivorLog!), true, "active background log must not be pruned");
    assert.equal(existsSync(oldOwn), false, "unprotected old own log should still be pruned");
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.logPath, survivorLog);
  } finally {
    if (bgPid > 0 && isAlive(bgPid)) {
      try {
        process.kill(bgPid, "SIGKILL");
      } catch {}
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout preserves SIGINT-ignoring background process, records identity, and registers it for cleanup", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "bg.pid");
  const { state, entries } = makeState(makePrivateOutputDir(join(dir, "output")));
  const { factory } = makeNativeFactory();
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
  let bgPid = 0;
  try {
    const command = `nohup sleep 15 >/dev/null 2>&1 & echo $! > '${pidFile}'; sleep 15`;
    const params = tool.prepareArguments!({ command, timeout: 1 }) as any;
    let failure: Error | undefined;
    try {
      await tool.execute!("id-timeout", params, undefined, undefined, { cwd: dir });
    } catch (error) {
      failure = error as Error;
    }
    assert.ok(failure, "timeout must throw an Error instead of returning an isError result");
    assert.match(failure!.message, /timed out after 1 seconds/);
    assert.match(failure!.message, /Background processes preserved/);
    assert.match(failure!.message, /output log: .*pi-oppi-compat-.*\.full\.log/);

    assert.equal(existsSync(pidFile), true);
    bgPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    assert.equal(isAlive(bgPid), true, "background nohup sleep should survive timeout");

    const tracked = state.processes.list();
    assert.ok(tracked.length >= 1, "surviving background process group must be tracked");
    const entry = tracked[0]! as any;
    const stat = readFileSync(`/proc/${bgPid}/stat`, "utf8");
    const closeParen = stat.lastIndexOf(")");
    const pgrp = Number(stat.slice(closeParen + 2).split(" ")[2]);
    assert.equal(entry.pgid, pgrp);
    assert.equal(entry.pgid, entry.pid);
    assert.equal(typeof entry.startTime, "string", "tracked survivor entry must record starttime identity metadata");
    assert.equal(typeof entry.startTimes?.[String(bgPid)], "string");
    assert.equal(entries.length, state.processes.list().length);
    assert.equal(typeof entry.logPath, "string");
    assert.equal(existsSync(entry.logPath), true);

    await state.processes.terminateAll();
    const gone = await waitFor(() => !isAlive(bgPid), 3000);
    assert.equal(gone, true, "terminateAll must clean up surviving background process");
  } finally {
    if (bgPid > 0 && isAlive(bgPid)) {
      try {
        process.kill(bgPid, "SIGKILL");
      } catch {}
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout kills non-background foreground survivors even after the leader shell exits", async () => {
  const dir = makeTempDir();
  const childPidFile = join(dir, "child.pid");
  const { state, entries } = makeState(makePrivateOutputDir(join(dir, "output")));
  const { factory } = makeNativeFactory();
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
  let childPid = 0;
  try {
    const script =
      'const {spawn}=require("node:child_process");const fs=require("node:fs");' +
      'const child=spawn(process.execPath,["-e","process.on(\\"SIGINT\\",()=>{});setInterval(()=>{},1000)"],{stdio:"ignore"});' +
      "fs.writeFileSync(process.argv[1],String(child.pid));" +
      'process.on("SIGINT",()=>process.exit(0));setInterval(()=>{},1000);';
    const command = `node -e '${script}' '${childPidFile}'`;
    const params = tool.prepareArguments!({ command, timeout: 0.5 }) as any;
    let failure: Error | undefined;
    try {
      await tool.execute!("id-leader-exit", params, undefined, undefined, { cwd: dir });
    } catch (error) {
      failure = error as Error;
    }
    assert.ok(failure, "timeout must throw even when the leader exits with code 0");
    assert.match(failure!.message, /timed out after 0.5 seconds/);
    assert.match(failure!.message, /Process group terminated/);
    assert.equal(existsSync(childPidFile), true);
    childPid = Number(readFileSync(childPidFile, "utf8").trim());
    assert.ok(childPid > 0);
    const gone = await waitFor(() => !isAlive(childPid), 2000);
    assert.equal(gone, true, "foreground survivor that ignores timeout grace must be SIGKILLed");
    assert.equal(entries.length, 0);
  } finally {
    if (childPid > 0 && isAlive(childPid)) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {}
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout after a SIGINT trap exits 0 never reports exit_code 0 with isError", async () => {
  const dir = makeTempDir();
  const { state, entries } = makeState(makePrivateOutputDir(join(dir, "output")));
  const { factory } = makeNativeFactory();
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
  try {
    const command = "trap 'echo trapped; exit 0' INT; echo started; sleep 15";
    const params = tool.prepareArguments!({ command, timeout: 1 }) as any;
    let result: any;
    let failure: Error | undefined;
    try {
      result = await tool.execute!("id-trap-zero", params, undefined, undefined, { cwd: dir });
    } catch (error) {
      failure = error as Error;
    }
    assert.equal(result, undefined);
    assert.ok(failure, "timeout must reject instead of returning a contradictory result");
    assert.match(failure!.message, /started/);
    assert.match(failure!.message, /timed out after 1 seconds/);
    assert.equal(entries.length, 0);
  } finally {
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("abort kills the whole process group immediately and rejects", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "shell.pid");
  const { state, entries } = makeState(makePrivateOutputDir(join(dir, "output")));
  const { factory } = makeNativeFactory();
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
  const controller = new AbortController();
  let shellPid = 0;
  try {
    const command = `echo $$ > '${pidFile}'; sleep 15`;
    const params = tool.prepareArguments!({ command }) as any;
    const started = Date.now();
    const pending = tool.execute!("id-abort", params, controller.signal, undefined, { cwd: dir });
    const wrote = await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0, 2000);
    assert.equal(wrote, true, "command should start before abort");
    shellPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(shellPid > 0);
    assert.equal(entries.length, 0, "running foreground command must not be registered in process tracking");
    const abortAt = Date.now();
    controller.abort();
    let failure: Error | undefined;
    try {
      await pending;
    } catch (error) {
      failure = error as Error;
    }
    const abortElapsed = Date.now() - abortAt;
    assert.ok(failure, "abort must reject with an Error");
    assert.match(failure!.message, /Command aborted/);
    assert.ok(abortElapsed < 1500, `abort took too long: ${abortElapsed}ms`);
    assert.ok(Date.now() - started < 4000);
    assert.equal(entries.length, 0, "aborted command must be unregistered");
    const gone = await waitFor(() => !isAlive(shellPid), 2000);
    assert.equal(gone, true, "shell process must be terminated");
    let groupGone = false;
    try {
      process.kill(-shellPid, 0);
    } catch {
      groupGone = true;
    }
    assert.equal(groupGone, true, "entire process group must be gone after abort");
  } finally {
    if (shellPid > 0) {
      try {
        process.kill(-shellPid, "SIGKILL");
      } catch {}
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("throwing onUpdate callbacks never leak timers, listeners, or tracked processes", async () => {
  const dir = makeTempDir();
  const { state, entries } = makeState(makePrivateOutputDir(join(dir, "output")));
  const { factory } = makeNativeFactory();
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
  const throwingUpdate = () => {
    throw new Error("onUpdate boom");
  };
  try {
    const ok = await tool.execute!(
      "id-throw-ok",
      tool.prepareArguments!({ command: "printf 'done\\n'" }) as any,
      new AbortController().signal,
      throwingUpdate,
      { cwd: dir },
    );
    assert.equal(ok.isError, undefined);
    assert.match(readText(ok), /done/);
    assert.equal(entries.length, 0);

    const timedParams = tool.prepareArguments!({ command: "sleep 15", timeout: 0.3 }) as any;
    await assert.rejects(
      tool.execute!("id-throw-timeout", timedParams, undefined, throwingUpdate, { cwd: dir }),
      /timed out after 0.3 seconds/,
    );
    assert.equal(entries.length, 0);

    const controller = new AbortController();
    const abortPending = tool.execute!(
      "id-throw-abort",
      tool.prepareArguments!({ command: "sleep 15" }) as any,
      controller.signal,
      throwingUpdate,
      { cwd: dir },
    );
    await delay(60);
    controller.abort();
    await assert.rejects(abortPending, /Command aborted/);
    assert.equal(entries.length, 0);
  } finally {
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("abort retains survivor tracking and warns about the residual process group", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "shell.pid");
  const { state, entries } = makeState(makePrivateOutputDir(join(dir, "output")));
  const { factory } = makeNativeFactory();
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
  const controller = new AbortController();
  const originalKill = process.kill;
  let swallowPgid = 0;
  let shellPid = 0;
  try {
    const params = tool.prepareArguments!({ command: `echo $$ > '${pidFile}'; sleep 15` }) as any;
    const pending = tool.execute!("id-abort-survivors", params, controller.signal, undefined, { cwd: dir });
    const wrote = await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0, 2000);
    assert.equal(wrote, true);
    shellPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(shellPid > 0);
    swallowPgid = shellPid;
    (process as any).kill = function (pid: any, signal?: any) {
      if (swallowPgid !== 0 && pid === -swallowPgid) return true;
      return (originalKill as any).call(process, pid, signal);
    };
    controller.abort();
    let failure: Error | undefined;
    try {
      await pending;
    } catch (error) {
      failure = error as Error;
    }
    assert.ok(failure, "abort with surviving group members must still reject");
    assert.match(failure!.message, /Command aborted/);
    assert.match(failure!.message, /Residual process group/);
    assert.match(failure!.message, new RegExp(`PGID ${shellPid}`));
    assert.match(failure!.message, /surviving process/);
    assert.equal(isAlive(shellPid), true);
    assert.equal(entries.length, 1, "surviving process group must remain tracked after abort");
    const entry = entries[0]!;
    assert.equal(entry.pgid, shellPid);
    assert.equal(typeof entry.logPath, "string");
    assert.ok(entry.logPath!.endsWith(".full.log"));
    assert.equal(existsSync(entry.logPath!), true);
    assert.equal(existsSync(`${entry.logPath}.lease`), true);
  } finally {
    (process as any).kill = originalKill;
    if (shellPid > 0) {
      try { process.kill(-shellPid, "SIGKILL"); } catch {}
      try { process.kill(shellPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    await waitFor(() => shellPid === 0 || !isAlive(shellPid), 2000);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run log read failure reports an explicit error and still reconciles tracking and leases", async () => {
  const dir = makeTempDir();
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir);
  const { factory } = makeNativeFactory();
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: factory, Type: FakeType });
  let listeners = 0;
  const fakeSignal: any = {
    aborted: false,
    addEventListener() { listeners += 1; },
    removeEventListener() { listeners -= 1; },
  };
  let logPath = "";
  try {
    const pending = tool.execute!(
      "id-read-fail",
      tool.prepareArguments!({ command: "sleep 0.4" }) as any,
      fakeSignal,
      undefined,
      { cwd: dir },
    );
    const running = await waitFor(
      () => readdirSync(outputDir).some((name) => name.endsWith(".run.log")),
      2000,
    );
    assert.equal(running, true);
    assert.equal(entries.length, 0, "foreground command must not be registered while running");
    const runLogName = readdirSync(outputDir).find((name) => name.endsWith(".run.log"));
    assert.equal(typeof runLogName, "string");
    logPath = join(outputDir, runLogName!);
    assert.equal(existsSync(`${logPath}.lease`), true, "running log must hold a run lease instead of tracker registration");
    chmodSync(logPath, 0o000);
    const result = await pending;
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.full_output_error, /Failed to read run output log/);
    assert.match(result.details.fullOutputError, /Failed to read run output log/);
    assert.match(readText(result), /Run output log unavailable/);
    assert.match(readText(result), /Failed to read run output log/);
    assert.equal(entries.length, 0, "process tracking must be reconciled despite read failure");
    assert.equal(listeners, 0, "abort listener must be removed despite read failure");
    assert.equal(existsSync(logPath), false, "temporary log path must be cleaned");
    assert.equal(existsSync(`${logPath}.lease`), false, "run lease must be cleaned");
  } finally {
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cross-session lease protects another session's active background log until owner and group exit", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "bg.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const sessionA = makeState(outputDir, { maxOutputChars: 200, maxLogFiles: 1, maxLogBytes: 10 * 1024 * 1024, maxLogAgeDays: 7 });
  const sessionB = makeState(outputDir, { maxOutputChars: 200, maxLogFiles: 1, maxLogBytes: 10 * 1024 * 1024, maxLogAgeDays: 7 });
  const toolA = createCompatBashTool({ state: sessionA.state, baseCwd: dir, nativeFactory: makeNativeFactory().factory, Type: FakeType });
  const toolB = createCompatBashTool({ state: sessionB.state, baseCwd: dir, nativeFactory: makeNativeFactory().factory, Type: FakeType });
  let bgPid = 0;
  try {
    const bgCommand = `nohup sleep 20 >/dev/null 2>&1 & echo $! > '${pidFile}'; echo started-bg`;
    const bgResult = await toolB.execute!(
      "id-bg-B",
      toolB.prepareArguments!({ command: bgCommand }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(bgResult.isError, true);
    assert.equal(bgResult.structuredContent.process_group_status, "unknown");
    assert.equal(existsSync(pidFile), true);
    bgPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    assert.equal(isAlive(bgPid), true);
    assert.equal(sessionB.entries.length, 1);
    const bEntry = sessionB.entries[0]!;
    const bLog = bEntry.logPath!;
    const leasePath = `${bLog}.lease`;
    assert.equal(existsSync(bLog), true);
    assert.equal(existsSync(leasePath), true);
    const lease = JSON.parse(readFileSync(leasePath, "utf8"));
    assert.equal(lease.schemaVersion, 2);
    assert.equal(lease.kind, "background");
    assert.equal(lease.ownerPid, undefined);
    assert.equal(lease.ownerStartTime, undefined);
    assert.equal("ownerPid" in lease, false, "background lease must never record ownerPid");
    assert.equal(typeof lease.token, "string");
    assert.equal(lease.pgid, bEntry.pgid);
    assert.equal(lease.leaderPid, bEntry.pid);
    assert.equal(lease.leaderStartTime, bEntry.startTime);
    assert.equal(
      lease.memberStartTimes?.[String(bgPid)],
      undefined,
      "unverified child identity must not be absorbed into the background lease",
    );
    assert.equal(statSync(leasePath).mode & 0o077, 0, "lease file must be private");

    const oldSeconds = Date.now() / 1000 - 3600;
    utimesSync(bLog, oldSeconds, oldSeconds);
    const oldOwn = join(outputDir, "pi-oppi-compat-0-0-0.full.log");
    writeFileSync(oldOwn, "old");
    utimesSync(oldOwn, oldSeconds, oldSeconds);

    const commandA = "i=0; while [ $i -lt 200 ]; do i=$((i+1)); echo \"session-a-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
    const resultA = await toolA.execute!("id-A", toolA.prepareArguments!({ command: commandA }) as any, undefined, undefined, { cwd: dir });
    assert.equal(resultA.structuredContent.truncated, true);
    assert.equal(existsSync(bLog), true, "lease-protected background log must survive another session's prune");
    assert.equal(existsSync(leasePath), true);
    assert.equal(existsSync(oldOwn), false, "unprotected old log should still be pruned");

    try { process.kill(bgPid, "SIGKILL"); } catch {}
    const gone = await waitFor(() => !isAlive(bgPid), 2000);
    assert.equal(gone, true);
    pruneOutputLogs(outputDir, { maxLogFiles: 0, maxLogBytes: 0, maxLogAgeDays: 0 }, new Set());
    assert.equal(existsSync(leasePath), false, "stale lease must be removed once the background group is dead");
    assert.equal(existsSync(bLog), false, "expired background log becomes eligible for pruning");
  } finally {
    if (bgPid > 0 && isAlive(bgPid)) {
      try { process.kill(bgPid, "SIGKILL"); } catch {}
    }
    await sessionA.state.processes.terminateAll();
    await sessionB.state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("head-tail truncation keeps structuredContent.output free of synthetic omission banners", async () => {
  const dir = makeTempDir();
  try {
    const outputDir = makePrivateOutputDir(join(dir, "output"));
    const script = join(dir, "rows.mjs");
    writeFileSync(script, "for (let i = 1; i <= 250; i++) console.log(`row-${i}-abcdefghijklmnopqrstuvwxyz`);\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "rows", private: true, scripts: { rows: "node rows.mjs" } }));
    const { state } = makeState(outputDir, {
      maxOutputChars: 1200,
      maxLogFiles: 5,
      maxLogBytes: 2 * 1024 * 1024,
      maxLogAgeDays: 7,
    });
    const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: makeNativeFactory().factory, Type: FakeType });
    const result = await tool.execute!(
      "id-head-tail",
      tool.prepareArguments!({ command: "npm run --silent rows" }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.truncated, true);
    assert.doesNotMatch(result.structuredContent.output, /omitted/);
    assert.doesNotMatch(result.structuredContent.output, /Output truncated|Full output/);
    assert.match(result.structuredContent.output, /row-1-abcdefghijklmnopqrstuvwxyz/);
    assert.match(result.structuredContent.output, /row-250-abcdefghijklmnopqrstuvwxyz/);
    assert.equal(result.structuredContent.output, result.details.truncation.content);
    assert.ok(result.structuredContent.output.length <= 1200);
    const text = readText(result);
    assert.match(text, /\[omitted \d+ lines \/ \d+ chars\]/);
    assert.match(text, /\[Output truncated: showing/);
    assert.match(text, /Full output: .*\.full\.log/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UTF-8 boundary reads do not misreport truncation or split multibyte characters", () => {
  const dir = makeTempDir();
  try {
    const exact = join(dir, "exact-zh.txt");
    const chinese = "汉".repeat(100);
    writeFileSync(exact, chinese);
    const exactRead = readBoundedFileText(exact, 100, "tail-only");
    assert.equal(exactRead.totalBytes, 300);
    assert.equal(exactRead.truncated, false);
    assert.equal(exactRead.truncatedBy, null);
    assert.equal(exactRead.text, chinese);
    assert.equal(exactRead.content, chinese);

    const large = join(dir, "large-zh.txt");
    const lines: string[] = [];
    for (let i = 1; i <= 6000; i++) lines.push(`row-${String(i).padStart(4, "0")}-${"汉字测试".repeat(10)}`);
    writeFileSync(large, lines.join("\n") + "\n");
    assert.ok(statSync(large).size > 256 * 1024);

    const tail = readBoundedFileText(large, 120, "tail-only");
    assert.equal(tail.truncated, true);
    assert.equal(tail.text.includes("\uFFFD"), false);
    assert.equal(tail.content.includes("\uFFFD"), false);
    assert.equal(tail.outputLines, fullLineCount(tail.text));
    const tailLines = tail.text.replace(/\n$/, "").split("\n");
    assert.equal(tailLines.length, tail.outputLines);
    for (const line of tailLines) assert.match(line, /^row-\d{4}-(?:汉字测试){10}$/);
    assert.equal(tailLines.at(-1), lines.at(-1));

    const headTail = readBoundedFileText(large, 600, "head-tail");
    assert.equal(headTail.truncated, true);
    assert.equal(headTail.text.includes("\uFFFD"), false);
    assert.equal(headTail.content.includes("\uFFFD"), false);
    assert.ok(headTail.content.includes("row-0001-"));
    assert.ok(headTail.content.includes("row-6000-"));
    assert.ok(headTail.text.includes("omitted"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ensurePrivateOutputDir does not chmod a directory that already exists", async () => {
  const dir = makeTempDir();
  try {
    const existing = join(dir, "existing-private");
    mkdirSync(existing, { recursive: true, mode: 0o700 });
    chmodSync(existing, 0o700);
    const before = statSync(existing, { bigint: true }).ctimeNs;
    await delay(20);
    ensurePrivateOutputDir(existing, { maxLogFiles: 5, maxLogBytes: 1000, maxLogAgeDays: 7 });
    const after = statSync(existing, { bigint: true }).ctimeNs;
    assert.equal(after, before, "existing directory must not be chmod-ed on EEXIST");
    assert.equal(statSync(existing).mode & 0o777, 0o700);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("async onUpdate rejections are caught without unhandledRejection or skipped cleanup", async () => {
  const dir = makeTempDir();
  const { state, entries } = makeState(makePrivateOutputDir(join(dir, "output")));
  const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: makeNativeFactory().factory, Type: FakeType });
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    let calls = 0;
    const rejectingUpdate = (_update: any) => {
      calls += 1;
      return Promise.reject(new Error("async onUpdate failure"));
    };
    const command = "for i in 1 2 3; do echo tick-$i; sleep 0.12; done";
    const result = await tool.execute!(
      "id-async-update",
      tool.prepareArguments!({ command }) as any,
      undefined,
      rejectingUpdate,
      { cwd: dir },
    );
    assert.equal(result.isError, undefined);
    assert.match(readText(result), /tick-3/);
    assert.ok(calls >= 2, `expected preview and initial updates, got ${calls}`);
    await delay(100);
    assert.equal(unhandled.length, 0, "rejected onUpdate promises must not surface as unhandledRejection");
    assert.equal(entries.length, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing run log yields an explicit warning instead of silent empty success", async () => {
  const dir = makeTempDir();
  try {
    const outputDir = makePrivateOutputDir(join(dir, "output"));
    const { state, entries } = makeState(outputDir);
    const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: makeNativeFactory().factory, Type: FakeType });
    const command = `logPath="$(readlink /proc/$$/fd/1)"; rm -f "$logPath"; printf 'lost-output\\n'`;
    const result = await tool.execute!("id-missing-log", tool.prepareArguments!({ command }) as any, undefined, undefined, { cwd: dir });
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.full_output_error, /missing/i);
    assert.match(result.details.fullOutputError, /missing/i);
    assert.match(readText(result), /Run output log unavailable/);
    assert.equal(entries.length, 0);
    assert.equal(readdirSync(outputDir).filter((name) => name.endsWith(".log") || name.endsWith(".lease")).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("log creation failure reports a contextual error without leaking resources", async () => {
  const dir = makeTempDir();
  const outputDir = join(dir, "readonly-output");
  mkdirSync(outputDir, { recursive: true, mode: 0o500 });
  chmodSync(outputDir, 0o500);
  try {
    const { state, entries } = makeState(outputDir);
    const tool = createCompatBashTool({ state, baseCwd: dir, nativeFactory: makeNativeFactory().factory, Type: FakeType });
    await assert.rejects(
      tool.execute!("id-log-create-fail", tool.prepareArguments!({ command: "echo nope" }) as any, undefined, undefined, { cwd: dir }),
      (error: any) => {
        assert.match(String(error.message), /Failed to create bash output log/);
        assert.ok(String(error.message).includes(outputDir));
        return true;
      },
    );
    assert.equal(entries.length, 0);
    assert.equal(readdirSync(outputDir).length, 0);
  } finally {
    chmodSync(outputDir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readBoundedFileText keeps a complete emoji when maxChars is one and respects code point boundaries", () => {
  const dir = makeTempDir();
  try {
    const single = join(dir, "single-emoji.txt");
    writeFileSync(single, "😀");
    const singleTail = readBoundedFileText(single, 1, "tail-only");
    assert.equal(singleTail.text, "😀");
    assert.equal(singleTail.content, "😀");
    assert.equal(singleTail.truncated, false);
    assert.equal(singleTail.outputLines, 1);
    const singleHeadTail = readBoundedFileText(single, 1, "head-tail");
    assert.equal(singleHeadTail.text, "😀");
    assert.equal(singleHeadTail.content, "😀");
    assert.equal(singleHeadTail.truncated, false);

    const many = join(dir, "many-emoji.txt");
    writeFileSync(many, "😀🚀🎉");
    const tail = readBoundedFileText(many, 1, "tail-only");
    assert.equal(tail.text, "🎉");
    assert.equal(tail.content, "🎉");
    assert.equal(tail.truncated, true);
    assert.equal(tail.text.includes("\uFFFD"), false);
    const headTail = readBoundedFileText(many, 1, "head-tail");
    assert.equal(headTail.text, "🎉");
    assert.equal(headTail.content, "🎉");

    const mixed = join(dir, "mixed.txt");
    writeFileSync(mixed, "a😀");
    assert.equal(readBoundedFileText(mixed, 1, "tail-only").text, "😀");
    assert.equal(readBoundedFileText(mixed, 1, "tail-only").truncated, true);
    assert.equal(readBoundedFileText(mixed, 2, "tail-only").text, "a😀");
    assert.equal(readBoundedFileText(mixed, 2, "tail-only").truncated, false);

    const large = join(dir, "large-emoji.txt");
    writeFileSync(large, "x".repeat(300 * 1024) + "😀");
    assert.ok(statSync(large).size > 256 * 1024);
    const largeTail = readBoundedFileText(large, 1, "tail-only");
    assert.equal(largeTail.text, "😀");
    assert.equal(largeTail.content, "😀");
    assert.equal(largeTail.text.includes("\uFFFD"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tailPreview keeps the complete first line when the window starts on a line boundary", async () => {
  const dir = makeTempDir();
  try {
    const outputDir = makePrivateOutputDir(join(dir, "output"));
    const script = join(dir, "preview-boundary.cjs");
    const scriptSource = [
      'const fs = require("node:fs");',
      'const prefix = "H".repeat(47) + "\\n";',
      "const lines = [];",
      "for (let i = 0; i < 512; i++) {",
      '  const label = "L" + String(i).padStart(3, "0");',
      '  lines.push("p".repeat(58) + "\\r" + label + "\\n");',
      "}",
      "fs.writeSync(1, prefix + lines.join(\"\"));",
      "setTimeout(() => {}, 450);",
      "",
    ].join("\n");
    writeFileSync(script, scriptSource);
    const { state } = makeState(outputDir, {
      maxOutputChars: 20000,
      maxLogFiles: 5,
      maxLogBytes: 10 * 1024 * 1024,
      maxLogAgeDays: 7,
    });
    const tool = createCompatBashTool({
      state,
      baseCwd: dir,
      nativeFactory: makeNativeFactory().factory,
      Type: FakeType,
    });
    const updates: any[] = [];
    const result = await tool.execute!(
      "id-preview-boundary",
      tool.prepareArguments!({ command: `node '${script}'` }) as any,
      undefined,
      (update: any) => updates.push(update),
      { cwd: dir },
    );
    assert.equal(result.isError, undefined);
    const previews = updates
      .filter((update) => Array.isArray(update.content) && update.content.length === 1)
      .map((update) => String(update.content[0].text));
    assert.ok(previews.length >= 1, "expected at least one preview update");
    assert.ok(
      previews.some((text) => text.startsWith("L000\n")),
      `expected preview to keep the complete first line, got: ${JSON.stringify(previews[0]?.slice(0, 30))}`,
    );
    assert.ok(previews.some((text) => text.endsWith("L511\n")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tailPreview omits incomplete UTF-8 bytes at window edges", async () => {
  const dir = makeTempDir();
  try {
    const outputDir = makePrivateOutputDir(join(dir, "output"));
    const script = join(dir, "preview-utf8.cjs");
    const scriptSource = [
      'const fs = require("node:fs");',
      'fs.writeSync(1, "A".repeat(2000) + "\\n" + "你好".repeat(100) + "\\n");',
      "fs.writeSync(1, Buffer.from([0xe6]));",
      "setTimeout(() => {}, 400);",
      "",
    ].join("\n");
    writeFileSync(script, scriptSource);
    const { state } = makeState(outputDir, {
      maxOutputChars: 500,
      maxLogFiles: 5,
      maxLogBytes: 10 * 1024 * 1024,
      maxLogAgeDays: 7,
    });
    const tool = createCompatBashTool({
      state,
      baseCwd: dir,
      nativeFactory: makeNativeFactory().factory,
      Type: FakeType,
    });
    const updates: any[] = [];
    const result = await tool.execute!(
      "id-preview-utf8",
      tool.prepareArguments!({ command: `node '${script}'` }) as any,
      undefined,
      (update: any) => updates.push(update),
      { cwd: dir },
    );
    assert.equal(result.isError, undefined);
    const previews = updates
      .filter((update) => Array.isArray(update.content) && update.content.length === 1)
      .map((update) => String(update.content[0].text));
    assert.ok(previews.length >= 1, "expected at least one preview update");
    for (const text of previews) {
      assert.equal(text.includes("\uFFFD"), false, `preview must not contain U+FFFD: ${JSON.stringify(text.slice(-60))}`);
    }
    assert.ok(previews.some((text) => text.includes("你好")), "preview should contain the complete Chinese line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("late asynchronous previews never call onUpdate after execute settles", async () => {
  const dir = makeTempDir();
  try {
    const outputDir = makePrivateOutputDir(join(dir, "output"));
    const { state, entries } = makeState(outputDir);
    let releasePreview: ((text: string) => void) | undefined;
    const previewReader = (_filePath: string, _maxChars: number): Promise<string> =>
      new Promise<string>((resolve) => {
        releasePreview = resolve;
      });
    const tool = createCompatBashTool({
      state,
      baseCwd: dir,
      nativeFactory: makeNativeFactory().factory,
      Type: FakeType,
      previewReader,
    });
    const updates: any[] = [];
    const pending = tool.execute!(
      "id-late-preview",
      tool.prepareArguments!({ command: "echo ready; sleep 0.35" }) as any,
      undefined,
      (update: any) => updates.push(update),
      { cwd: dir },
    );
    const started = await waitFor(() => releasePreview !== undefined, 2000);
    assert.equal(started, true, "preview should start before the command exits");
    const result = await pending;
    assert.equal(result.isError, undefined);
    assert.match(readText(result), /ready/);
    const countAfterReturn = updates.length;
    releasePreview!("late preview text");
    await delay(120);
    assert.equal(updates.length, countAfterReturn, "late preview must not call onUpdate after execute returned");
    for (const update of updates) {
      assert.notEqual(update?.content?.[0]?.text, "late preview text");
    }
    assert.equal(entries.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("abort plus read failure keeps abort and residual group primary over the read error", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "shell.pid");
  const { state, entries } = makeState(makePrivateOutputDir(join(dir, "output")));
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  const controller = new AbortController();
  const originalKill = process.kill;
  let swallowPgid = 0;
  let shellPid = 0;
  try {
    const command = `logPath="$(readlink /proc/$$/fd/1)"; chmod 000 "$logPath"; echo $$ > '${pidFile}'; sleep 15`;
    const pending = tool.execute!(
      "id-abort-read-fail",
      tool.prepareArguments!({ command }) as any,
      controller.signal,
      undefined,
      { cwd: dir },
    );
    const wrote = await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0, 2000);
    assert.equal(wrote, true);
    shellPid = Number(readFileSync(pidFile, "utf8").trim());
    swallowPgid = shellPid;
    (process as any).kill = function (pid: any, signal?: any) {
      if (swallowPgid !== 0 && pid === -swallowPgid) return true;
      return (originalKill as any).call(process, pid, signal);
    };
    controller.abort();
    let failure: Error | undefined;
    try {
      await pending;
    } catch (error) {
      failure = error as Error;
    }
    assert.ok(failure, "abort with residual process group and read failure must reject");
    const message = failure!.message;
    assert.match(message, /Command aborted/);
    assert.match(message, /Residual process group/);
    assert.match(message, new RegExp(`PGID ${shellPid}`));
    assert.match(message, /surviving process/);
    assert.match(message, /Failed to read run output log/);
    assert.match(message, /Run output log unavailable/);
    assert.ok(failure!.cause instanceof Error, "read failure should be attached as the error cause");
    assert.equal(entries.length, 1, "failed abort must retain the process group in tracking");
    assert.equal(typeof entries[0]!.startTime, "string");
    assert.equal(typeof entries[0]!.logPath, "string");
    assert.ok(existsSync(entries[0]!.logPath!));
  } finally {
    (process as any).kill = originalKill;
    if (shellPid > 0) {
      try { process.kill(-shellPid, "SIGKILL"); } catch {}
      try { process.kill(shellPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    await waitFor(() => shellPid === 0 || !isAlive(shellPid), 2000);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout plus read failure keeps timeout primary and reports the read error", async () => {
  const dir = makeTempDir();
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir);
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  try {
    const command = `logPath="$(readlink /proc/$$/fd/1)"; chmod 000 "$logPath"; echo started; sleep 15`;
    const params = tool.prepareArguments!({ command, timeout: 0.5 }) as any;
    let failure: Error | undefined;
    try {
      await tool.execute!("id-timeout-read-fail", params, undefined, undefined, { cwd: dir });
    } catch (error) {
      failure = error as Error;
    }
    assert.ok(failure, "timeout with unreadable log must reject");
    const message = failure!.message;
    assert.match(message, /timed out after 0.5 seconds/);
    assert.match(message, /Process group terminated/);
    assert.match(message, /Failed to read run output log/);
    assert.match(message, /Run output log unavailable/);
    assert.ok(failure!.cause instanceof Error);
    assert.equal(entries.length, 0);
    const leftovers = readdirSync(outputDir).filter((name) => name.endsWith(".log") || name.endsWith(".lease"));
    assert.equal(leftovers.length, 0);
  } finally {
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tracked leader startTime stays immutable and unverified child identity is not absorbed", async () => {
  const dir = makeTempDir();
  const leaderPidFile = join(dir, "leader.pid");
  const bgPidFile = join(dir, "bg.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir);
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  let bgPid = 0;
  try {
    const command = `echo $$ > '${leaderPidFile}'; sleep 0.5; sleep 10 >/dev/null 2>&1 & echo $! > '${bgPidFile}'; exit 0`;
    const pending = tool.execute!(
      "id-immutable-leader",
      tool.prepareArguments!({ command }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    const started = await waitFor(
      () => existsSync(leaderPidFile) && readFileSync(leaderPidFile, "utf8").trim().length > 0,
      2000,
    );
    assert.equal(started, true);
    const leaderPid = Number(readFileSync(leaderPidFile, "utf8").trim());
    const leaderStart = readProcStartTime(leaderPid);
    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.process_group_status, "unknown");
    assert.match(String(result.structuredContent.process_group_detail), /unverified_group_members/);
    assert.equal(entries.length, 1);
    const entry = entries[0]!;
    assert.equal(entry.pid, leaderPid);
    assert.equal(entry.pgid, leaderPid);
    bgPid = Number(readFileSync(bgPidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    assert.equal(isAlive(bgPid), true);
    const bgStart = readProcStartTime(bgPid);
    assert.notEqual(leaderStart, bgStart, "test setup requires distinct leader and child start ticks");
    assert.equal(entry.startTime, leaderStart, "tracked startTime must remain the original leader startTime");
    assert.notEqual(entry.startTime, bgStart);
    assert.equal(
      entry.startTimes?.[String(bgPid)],
      undefined,
      "unverified child startTime must never be absorbed into the identity snapshot",
    );
    assert.equal(typeof entry.logPath, "string");
    assert.ok(entry.logPath!.endsWith(".full.log"));
    const lease = JSON.parse(readFileSync(`${entry.logPath}.lease`, "utf8"));
    assert.equal(lease.kind, "background");
    assert.equal("ownerPid" in lease, false);
    assert.equal(lease.leaderPid, leaderPid);
    assert.equal(lease.leaderStartTime, leaderStart);
    assert.equal(lease.memberStartTimes?.[String(bgPid)], undefined);
    const files = readdirSync(outputDir);
    assert.equal(files.some((name) => name.endsWith(".run.log") || name.endsWith(".run.log.lease")), false);
  } finally {
    if (bgPid > 0 && isAlive(bgPid)) {
      try { process.kill(bgPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    await waitFor(() => bgPid === 0 || !isAlive(bgPid), 2000);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("normal exit keeps tracking and log when process group scanning fails", async () => {
  const dir = makeTempDir();
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir);
  const procOps = { scanGroup: () => ({ status: "error" as const, reason: "proc_read_failed_test" }) };
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
    procOps,
  });
  try {
    const result = await tool.execute!(
      "id-proc-fail-normal",
      tool.prepareArguments!({ command: "printf 'kept-output\\n'" }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.process_group_status, "unknown");
    assert.equal(result.structuredContent.output, "kept-output\n");
    assert.equal(typeof result.structuredContent.full_output_path, "string");
    const fullPath = result.structuredContent.full_output_path as string;
    assert.equal(existsSync(fullPath), true);
    assert.equal(readFileSync(fullPath, "utf8"), "kept-output\n");
    assert.match(readText(result), /unknown/i);
    assert.equal(result.details.processGroupStatus, "unknown");
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.logPath, fullPath);
    assert.equal(entries[0]!.pid, entries[0]!.pgid);
    assert.equal(typeof entries[0]!.startTime, "string");
    const leasePath = `${fullPath}.lease`;
    assert.equal(existsSync(leasePath), true);
    const lease = JSON.parse(readFileSync(leasePath, "utf8"));
    assert.equal(lease.kind, "background");
    assert.equal("ownerPid" in lease, false);
    const files = readdirSync(outputDir);
    assert.equal(files.some((name) => name.endsWith(".run.log") || name.endsWith(".run.log.lease")), false);
  } finally {
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout keeps tracking and log with unknown status when process group scanning fails", async () => {
  const dir = makeTempDir();
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir);
  const procOps = { scanGroup: () => ({ status: "error" as const, reason: "proc_read_failed_test" }) };
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
    procOps,
  });
  let pgid = 0;
  try {
    const params = tool.prepareArguments!({ command: "printf 'before-timeout\\n'; sleep 1", timeout: 0.1 }) as any;
    let failure: Error | undefined;
    try {
      await tool.execute!("id-proc-fail-timeout", params, undefined, undefined, { cwd: dir });
    } catch (error) {
      failure = error as Error;
    }
    assert.ok(failure, "timeout with unknown group status must reject");
    const message = failure!.message;
    assert.match(message, /timed out after 0.1 seconds/);
    assert.match(message, /unknown/);
    assert.match(message, /Tracking retained for cleanup/);
    assert.doesNotMatch(message, /Process group terminated/);
    assert.equal(entries.length, 1);
    const entry = entries[0]!;
    pgid = entry.pgid;
    assert.equal(typeof entry.logPath, "string");
    assert.ok(entry.logPath!.endsWith(".full.log"));
    assert.equal(existsSync(entry.logPath!), true);
    assert.equal(readFileSync(entry.logPath!, "utf8"), "before-timeout\n");
    const leasePath = `${entry.logPath}.lease`;
    assert.equal(existsSync(leasePath), true);
    const lease = JSON.parse(readFileSync(leasePath, "utf8"));
    assert.equal(lease.kind, "background");
    assert.equal("ownerPid" in lease, false);
    assert.equal(lease.leaderStartTime, entry.startTime);
  } finally {
    if (pgid > 0) {
      try { process.kill(-pgid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    await delay(50);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publishes background lease before exposing .full.log and never includes ownerPid", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "bg.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state } = makeState(outputDir, {
    maxOutputChars: 200,
    maxLogFiles: 5,
    maxLogBytes: 10 * 1024 * 1024,
    maxLogAgeDays: 7,
  });
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  const originalRename = cjsFs.renameSync;
  const observed: Array<{ leaseBeforeRename: boolean; lease: any }> = [];
  let bgPid = 0;
  try {
    cjsFs.renameSync = ((oldPath: any, newPath: any) => {
      if (typeof newPath === "string" && newPath.endsWith(".full.log")) {
        const leasePath = `${newPath}.lease`;
        const leaseExists = existsSync(leasePath);
        observed.push({
          leaseBeforeRename: leaseExists,
          lease: leaseExists ? JSON.parse(readFileSync(leasePath, "utf8")) : null,
        });
      }
      return (originalRename as any)(oldPath, newPath);
    }) as any;
    syncBuiltinESMExports();
    const command = `nohup sleep 15 >/dev/null 2>&1 & echo $! > '${pidFile}'; echo started`;
    const result = await tool.execute!(
      "id-publish-order",
      tool.prepareArguments!({ command }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.process_group_status, "unknown");
    assert.equal(observed.length, 1);
    assert.equal(observed[0]!.leaseBeforeRename, true, "background lease must exist before .full.log is published");
    assert.equal(observed[0]!.lease.kind, "background");
    assert.equal("ownerPid" in observed[0]!.lease, false);
    bgPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    const fullPath = result.structuredContent.full_output_path as string;
    assert.equal(typeof fullPath, "string");
    assert.equal(existsSync(fullPath), true);
    assert.equal(existsSync(`${fullPath}.lease`), true);
    const files = readdirSync(outputDir);
    assert.equal(files.some((name) => name.endsWith(".run.log") || name.endsWith(".run.log.lease")), false);
  } finally {
    cjsFs.renameSync = originalRename;
    syncBuiltinESMExports();
    if (bgPid > 0 && isAlive(bgPid)) {
      try { process.kill(bgPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    await delay(50);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("running lease write failure is reported as leaseError instead of being swallowed", async () => {
  const dir = makeTempDir();
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir);
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  const originalOpenSync = cjsFs.openSync;
  try {
    cjsFs.openSync = ((path: any, flags: any, mode: any) => {
      if (typeof path === "string" && path.includes(".lease.tmp-")) {
        const error = new Error("simulated lease write failure") as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      }
      return (originalOpenSync as any)(path, flags, mode);
    }) as any;
    syncBuiltinESMExports();
    const result = await tool.execute!(
      "id-lease-write-fail",
      tool.prepareArguments!({ command: "printf 'lease-fail-ok\\n'" }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.output, "lease-fail-ok\n");
    assert.equal(result.structuredContent.exit_code, 0);
    assert.match(result.structuredContent.lease_error, /simulated lease write failure/);
    assert.match(result.details.leaseError, /simulated lease write failure/);
    assert.match(readText(result), /Output lease unavailable/);
    assert.match(readText(result), /simulated lease write failure/);
    assert.equal(entries.length, 0);
    assert.equal(
      readdirSync(outputDir).filter((name) => name.endsWith(".log") || name.endsWith(".lease")).length,
      0,
    );
  } finally {
    cjsFs.openSync = originalOpenSync;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reused leader identity is never absorbed into snapshots and never signaled on exit, abort, or timeout", async () => {
  const dir = makeTempDir();
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir);
  const killCalls: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const procOps = {
    readSingleProcess: (pid: number) => ({
      status: "ok" as const,
      info: { pid, pgrp: pid, state: "S", startTime: "100" },
    }),
    scanGroup: (pgid: number) => ({
      status: "ok" as const,
      members: [{ pid: pgid, pgrp: pgid, state: "S", startTime: "200" }],
    }),
    killTarget: (target: number, signal: NodeJS.Signals | 0) => {
      killCalls.push({ target, signal });
    },
    isSigintIgnored: () => "default" as const,
    waitMs: () => Promise.resolve(),
  };
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
    procOps,
  });
  const shellPids: number[] = [];
  try {
    const normal = await tool.execute!(
      "id-reused-exit",
      tool.prepareArguments!({ command: "printf 'done\\n'" }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(normal.structuredContent.process_group_status, "reused");
    assert.match(String(normal.structuredContent.process_group_detail), /leader_starttime_mismatch/);
    assert.equal(entries.length, 0, "reused process group must not be registered");
    assert.equal(killCalls.length, 0, "reused process group must never receive signals on exit");

    const abortPidFile = join(dir, "abort-reused.pid");
    const controller = new AbortController();
    const abortPending = tool.execute!(
      "id-reused-abort",
      tool.prepareArguments!({ command: `echo $$ > '${abortPidFile}'; sleep 5` }) as any,
      controller.signal,
      undefined,
      { cwd: dir },
    );
    const abortStarted = await waitFor(
      () => existsSync(abortPidFile) && readFileSync(abortPidFile, "utf8").trim().length > 0,
      2000,
    );
    assert.equal(abortStarted, true);
    shellPids.push(Number(readFileSync(abortPidFile, "utf8").trim()));
    controller.abort();
    await assert.rejects(abortPending, (error: any) => {
      assert.match(String(error.message), /Command aborted/);
      assert.match(String(error.message), /identity was reused/);
      assert.match(String(error.message), /no signals were sent/);
      return true;
    });
    assert.equal(entries.length, 0, "reused group must not be registered after abort");
    assert.equal(killCalls.length, 0, "reused process group must never receive signals on abort");

    const timeoutPidFile = join(dir, "timeout-reused.pid");
    const timeoutParams = tool.prepareArguments!({
      command: `echo $$ > '${timeoutPidFile}'; sleep 5`,
      timeout: 0.2,
    }) as any;
    await assert.rejects(
      tool.execute!("id-reused-timeout", timeoutParams, undefined, undefined, { cwd: dir }),
      (error: any) => {
        const message = String(error.message);
        assert.match(message, /timed out after 0.2 seconds/);
        assert.match(message, /identity was reused/);
        assert.match(message, /no signals were sent/);
        assert.doesNotMatch(message, /Background processes preserved/);
        assert.doesNotMatch(message, /Tracking retained for cleanup/);
        return true;
      },
    );
    assert.equal(existsSync(timeoutPidFile), true);
    shellPids.push(Number(readFileSync(timeoutPidFile, "utf8").trim()));
    assert.equal(entries.length, 0, "reused group must not be registered after timeout");
    assert.equal(killCalls.length, 0, "reused process group must never receive signals on timeout");
  } finally {
    for (const shellPid of shellPids) {
      if (shellPid > 0) {
        try { process.kill(-shellPid, "SIGKILL"); } catch {}
        try { process.kill(shellPid, "SIGKILL"); } catch {}
      }
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("same-session dead background logs lose protection and are pruned without an external cleaner", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "bg.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir, {
    maxOutputChars: 200,
    maxLogFiles: 1,
    maxLogBytes: 10 * 1024 * 1024,
    maxLogAgeDays: 7,
  });
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  let bgPid = 0;
  try {
    const bgCommand = `nohup sleep 20 >/dev/null 2>&1 & echo $! > '${pidFile}'; echo started-bg`;
    const bgResult = await tool.execute!(
      "id-dead-bg-first",
      tool.prepareArguments!({ command: bgCommand }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(bgResult.isError, true);
    assert.equal(bgResult.structuredContent.process_group_status, "unknown");
    bgPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    assert.equal(entries.length, 1);
    const deadLog = entries[0]!.logPath!;
    assert.ok(deadLog.endsWith(".full.log"));
    assert.equal(existsSync(deadLog), true);
    assert.equal(existsSync(`${deadLog}.lease`), true);

    try { process.kill(bgPid, "SIGKILL"); } catch {}
    const gone = await waitFor(() => !isAlive(bgPid), 2000);
    assert.equal(gone, true);
    const oldSeconds = Date.now() / 1000 - 3600;
    utimesSync(deadLog, oldSeconds, oldSeconds);

    const longCommand = "i=0; while [ $i -lt 200 ]; do i=$((i+1)); echo \"fresh-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
    const second = await tool.execute!(
      "id-dead-bg-second",
      tool.prepareArguments!({ command: longCommand }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(second.structuredContent.truncated, true);
    const newPath = second.structuredContent.full_output_path as string;
    assert.equal(typeof newPath, "string");
    assert.equal(existsSync(newPath), true);
    assert.equal(existsSync(deadLog), false, "dead same-session background log must be unprotected and pruned");
    assert.equal(existsSync(`${deadLog}.lease`), false, "stale background lease must be removed");
    assert.equal(entries.length, 0, "dead background entry must be unregistered");
  } finally {
    if (bgPid > 0 && isAlive(bgPid)) {
      try { process.kill(bgPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish failure keeps the run log lease and reports publish, rollback, and cleanup errors", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "bg.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state } = makeState(outputDir, {
    maxOutputChars: 200,
    maxLogFiles: 5,
    maxLogBytes: 10 * 1024 * 1024,
    maxLogAgeDays: 7,
  });
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  const originalRename = cjsFs.renameSync;
  const originalUnlink = cjsFs.unlinkSync;
  let bgPid = 0;
  try {
    cjsFs.renameSync = ((oldPath: any, newPath: any) => {
      if (typeof newPath === "string" && newPath.endsWith(".full.log")) {
        const error = new Error("simulated publish rename failure") as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      }
      return (originalRename as any)(oldPath, newPath);
    }) as any;
    cjsFs.unlinkSync = ((path: any) => {
      if (typeof path === "string" && path.endsWith(".full.log.lease")) {
        const error = new Error("simulated rollback unlink failure") as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      }
      return (originalUnlink as any)(path);
    }) as any;
    syncBuiltinESMExports();
    const bgCommand = `nohup sleep 15 >/dev/null 2>&1 & echo $! > '${pidFile}'; echo started`;
    const result = await tool.execute!(
      "id-publish-fail",
      tool.prepareArguments!({ command: bgCommand }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.process_group_status, "unknown");
    const errorText = String(result.structuredContent.full_output_error);
    assert.match(errorText, /simulated publish rename failure/);
    assert.match(errorText, /Failed to roll back published lease/);
    assert.match(errorText, /Run output retained at/);
    assert.match(errorText, /\.run\.log/);
    assert.equal(result.details.fullOutputError, errorText);
    assert.match(readText(result), /Failed to retain full output|Full output log unavailable/);
    assert.match(readText(result), /simulated publish rename failure/);
    assert.match(readText(result), /Failed to roll back published lease/);

    const files = readdirSync(outputDir);
    const runLogName = files.find((name) => name.endsWith(".run.log"));
    assert.equal(typeof runLogName, "string", "run log must be retained when publish fails");
    assert.equal(
      existsSync(join(outputDir, `${runLogName}.lease`)),
      true,
      "run log lease must be preserved when publish fails",
    );
    assert.equal(files.some((name) => name.endsWith(".full.log")), false);
    bgPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    assert.equal(state.processes.list().length, 1);
    assert.equal(state.processes.list()[0]!.logPath, join(outputDir, runLogName!));
  } finally {
    cjsFs.renameSync = originalRename;
    cjsFs.unlinkSync = originalUnlink;
    syncBuiltinESMExports();
    if (bgPid > 0 && isAlive(bgPid)) {
      try { process.kill(bgPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish cleanupError is surfaced and unknown over-limit retention keeps the run lease", async () => {
  const dir = makeTempDir();
  const cleanupOutputDir = makePrivateOutputDir(join(dir, "cleanup-output"));
  const { state: cleanupState, entries: cleanupEntries } = makeState(cleanupOutputDir, {
    maxOutputChars: 120,
    maxLogFiles: 5,
    maxLogBytes: 10 * 1024 * 1024,
    maxLogAgeDays: 7,
  });
  const cleanupTool = createCompatBashTool({
    state: cleanupState,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  const originalUnlink = cjsFs.unlinkSync;
  try {
    cjsFs.unlinkSync = ((path: any) => {
      if (typeof path === "string" && path.endsWith(".run.log.lease")) {
        const error = new Error("simulated run lease cleanup failure") as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      }
      return (originalUnlink as any)(path);
    }) as any;
    syncBuiltinESMExports();
    const command = "i=0; while [ $i -lt 120 ]; do i=$((i+1)); echo \"cleanup-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
    const result = await cleanupTool.execute!(
      "id-publish-cleanup",
      cleanupTool.prepareArguments!({ command }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(result.structuredContent.truncated, true);
    assert.equal(typeof result.structuredContent.full_output_path, "string");
    assert.match(String(result.structuredContent.full_output_error), /simulated run lease cleanup failure/);
    assert.match(readText(result), /Full output log warning/);
    assert.match(readText(result), /simulated run lease cleanup failure/);
    assert.equal(
      readdirSync(cleanupOutputDir).some((name) => name.endsWith(".run.log.lease")),
      true,
      "run lease must remain when publish cleanup fails",
    );
    assert.equal(cleanupEntries.length, 0);
  } finally {
    cjsFs.unlinkSync = originalUnlink;
    syncBuiltinESMExports();
  }

  const unknownOutputDir = makePrivateOutputDir(join(dir, "unknown-output"));
  const { state: unknownState, entries: unknownEntries } = makeState(unknownOutputDir, {
    maxOutputChars: 40,
    maxLogFiles: 5,
    maxLogBytes: 32,
    maxLogAgeDays: 7,
  });
  const unknownTool = createCompatBashTool({
    state: unknownState,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
    procOps: { scanGroup: () => ({ status: "error" as const, reason: "proc_read_failed_test" }) },
  });
  try {
    const overflow = await unknownTool.execute!(
      "id-unknown-overflow",
      unknownTool.prepareArguments!({ command: "printf '01234567890123456789012345678901234567890123456789\\n'" }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(overflow.isError, true);
    assert.equal(overflow.structuredContent.process_group_status, "unknown");
    const errorText = String(overflow.structuredContent.full_output_error);
    assert.match(errorText, /maxLogBytes/);
    assert.match(errorText, /Run output retained at .*\.run\.log/);
    assert.equal(overflow.details.fullOutputError, errorText);
    const files = readdirSync(unknownOutputDir);
    const runLogName = files.find((name) => name.endsWith(".run.log"));
    assert.equal(typeof runLogName, "string", "unknown over-limit run log must be retained");
    assert.equal(
      existsSync(join(unknownOutputDir, `${runLogName}.lease`)),
      true,
      "unknown over-limit retention must keep the run lease",
    );
    assert.equal(files.some((name) => name.endsWith(".full.log")), false);
    assert.equal(unknownEntries.length, 1);
    assert.equal(unknownEntries[0]!.logPath, join(unknownOutputDir, runLogName!));
  } finally {
    await unknownState.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("foreground commands stay out of process tracking while running and register only after timeout", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "bg.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries, seen } = makeState(outputDir, {
    maxOutputChars: 200,
    maxLogFiles: 5,
    maxLogBytes: 10 * 1024 * 1024,
    maxLogAgeDays: 7,
  });
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  let bgPid = 0;
  try {
    const pending = tool.execute!(
      "id-busy-foreground",
      tool.prepareArguments!({ command: "echo busy-start; sleep 0.4" }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    const started = await waitFor(
      () => readdirSync(outputDir).some((name) => name.endsWith(".run.log")),
      2000,
    );
    assert.equal(started, true);
    assert.equal(state.processes.list().length, 0, "foreground command must not be visible to cleanup while running");
    assert.equal(seen.length, 0, "foreground command must not call register while running");
    const runLogName = readdirSync(outputDir).find((name) => name.endsWith(".run.log"))!;
    const runLease = JSON.parse(readFileSync(join(outputDir, `${runLogName}.lease`), "utf8"));
    assert.equal(runLease.kind, "running");
    const result = await pending;
    assert.equal(result.isError, undefined);
    assert.equal(entries.length, 0);
    assert.equal(seen.length, 0);

    const timeoutCommand = `nohup sleep 15 >/dev/null 2>&1 & echo $! > '${pidFile}'; sleep 15`;
    const timeoutParams = tool.prepareArguments!({ command: timeoutCommand, timeout: 0.4 }) as any;
    await assert.rejects(
      tool.execute!("id-busy-timeout", timeoutParams, undefined, undefined, { cwd: dir }),
      /Background processes preserved/,
    );
    bgPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    assert.equal(state.processes.list().length, 1, "surviving background group must be registered after timeout");
    assert.equal(seen.length, 1);
  } finally {
    if (bgPid > 0 && isAlive(bgPid)) {
      try { process.kill(bgPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readBoundedFileText streams large CR-heavy files with exact omitted counts and intact first line", () => {
  const dir = makeTempDir();
  try {
    const file = join(dir, "large-cr-stream.txt");
    const firstLine = "FIRST-LINE-MARKER-abcdefghijklmnop";
    const lastLine = "LAST-LINE-MARKER-abcdefghijklmnopqrst";
    const chunks: string[] = [`${firstLine}\n`];
    for (let i = 1; i <= 7000; i += 1) {
      chunks.push(`${"junk".repeat(20)}\rprogress-${String(i).padStart(5, "0")}\n`);
    }
    chunks.push(`${lastLine}\n`);
    const raw = chunks.join("");
    writeFileSync(file, raw);
    const size = statSync(file).size;
    assert.ok(size > 512 * 1024);
    const expectedText = collapseCarriageReturns(raw);
    const expectedLines = fullLineCount(expectedText);
    const expectedChars = Array.from(expectedText).length;

    const result = readBoundedFileText(file, 600, "head-tail");
    assert.equal(result.totalBytes, size);
    assert.equal(result.totalLines, expectedLines);
    assert.equal(result.truncated, true);
    assert.equal(result.content.includes("\r"), false);
    assert.ok(result.content.startsWith(firstLine), "first line must not be clipped twice");
    assert.ok(result.text.startsWith(firstLine), "display text must keep the complete first line");
    assert.ok(result.content.includes(lastLine));
    assert.equal(result.outputLines, fullLineCount(result.content));
    const banner = /\[omitted (\d+) lines \/ (\d+) chars\]/.exec(result.text);
    assert.ok(banner, "head-tail display text must include an omission banner");
    const outputChars = Array.from(result.content).length;
    assert.equal(Number(banner![2]), expectedChars - outputChars, "omitted character count must use full-file totals");
    assert.equal(Number(banner![1]), expectedLines - result.outputLines, "omitted line count must use full-file totals");

    const tail = readBoundedFileText(file, 120, "tail-only");
    assert.equal(tail.totalBytes, size);
    assert.equal(tail.totalLines, expectedLines);
    assert.equal(tail.truncated, true);
    assert.equal(tail.outputLines, fullLineCount(tail.text));
    assert.ok(tail.text.endsWith(`${lastLine}\n`));
    assert.equal(tail.text.includes("\r"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("foreground SIGKILL EPERM reports failure with killErrors, keeps lease, and retains tracking", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "shell.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir);
  const killSignals: string[] = [];
  const procOps = {
    killTarget: (target: number, signal: NodeJS.Signals | 0) => {
      killSignals.push(`${target}:${signal}`);
      if (signal === "SIGINT") return;
      if (signal === "SIGKILL" && target > 0) {
        const error = new Error("Operation not permitted") as NodeJS.ErrnoException;
        error.code = "EPERM";
        throw error;
      }
      process.kill(target, signal);
    },
  };
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
    procOps,
  });
  let shellPid = 0;
  try {
    const command = `echo $$ > '${pidFile}'; exec sleep 15`;
    const params = tool.prepareArguments!({ command, timeout: 0.3 }) as any;
    let failure: Error | undefined;
    try {
      await tool.execute!("id-foreground-eperm", params, undefined, undefined, { cwd: dir });
    } catch (error) {
      failure = error as Error;
    }
    assert.ok(failure, "timeout with failed foreground SIGKILL must reject");
    const message = failure!.message;
    assert.match(message, /timed out after 0.3 seconds/);
    assert.match(message, /failed/);
    assert.match(message, /foreground_kill_failed|EPERM/);
    assert.match(message, /killErrors=/);
    assert.doesNotMatch(message, /Background processes preserved/);
    assert.match(message, /Tracking retained for cleanup/);
    assert.equal(existsSync(pidFile), true);
    shellPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(shellPid > 0);
    assert.equal(isAlive(shellPid), true);
    assert.ok(killSignals.some((entry) => entry.endsWith(":SIGKILL")));
    assert.equal(entries.length, 1, "failed foreground kill must retain tracking");
    const entry = entries[0]!;
    assert.equal(entry.pgid, shellPid);
    assert.equal(typeof entry.logPath, "string");
    assert.ok(entry.logPath!.endsWith(".full.log"));
    assert.equal(existsSync(entry.logPath!), true);
    assert.equal(existsSync(`${entry.logPath}.lease`), true);
    const lease = JSON.parse(readFileSync(`${entry.logPath}.lease`, "utf8"));
    assert.equal(lease.kind, "background");
  } finally {
    if (shellPid > 0) {
      try { process.kill(-shellPid, "SIGKILL"); } catch {}
      try { process.kill(shellPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    await waitFor(() => shellPid === 0 || !isAlive(shellPid), 2000);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout over maxLogBytes retains run log with explicit background lifecycle", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "bg.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state, entries } = makeState(outputDir, {
    maxOutputChars: 256,
    maxLogFiles: 5,
    maxLogBytes: 100,
    maxLogAgeDays: 7,
  });
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
  });
  let bgPid = 0;
  try {
    const command = `nohup sleep 15 >/dev/null 2>&1 & echo $! > '${pidFile}'; `
      + "i=0; while [ $i -lt 300 ]; do printf x; i=$((i+1)); done; sleep 15";
    const params = tool.prepareArguments!({ command, timeout: 0.5 }) as any;
    await assert.rejects(tool.execute!("id-lifecycle-bg", params, undefined, undefined, { cwd: dir }), /timed out after 0.5/);
    assert.equal(existsSync(pidFile), true);
    bgPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.ok(bgPid > 0);
    assert.equal(isAlive(bgPid), true);
    const tracked = state.processes.list();
    assert.equal(tracked.length, 1);
    assert.equal(tracked[0]!.lifecycle, "background");
    assert.ok(tracked[0]!.logPath!.endsWith(".run.log"));
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.lifecycle, "background");
  } finally {
    if (bgPid > 0 && isAlive(bgPid)) {
      try { process.kill(bgPid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout keeps child member startTimes from terminateForegroundKeepBackground identity", async () => {
  const dir = makeTempDir();
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state } = makeState(outputDir);
  const leaderStart = "111";
  const childPid = 987654;
  const childStart = "222";
  let scans = 0;
  const procOps = {
    readSingleProcess: (pid: number) => ({
      status: "ok" as const,
      info: { pid, pgrp: pid, state: "S", startTime: leaderStart },
    }),
    scanGroup: (pgid: number) => {
      scans += 1;
      if (scans === 1) {
        return {
          status: "ok" as const,
          members: [
            { pid: pgid, pgrp: pgid, state: "S", startTime: leaderStart },
            { pid: childPid, pgrp: pgid, state: "S", startTime: childStart },
          ],
        };
      }
      return { status: "error" as const, reason: "EIO:simulated_scan_failure" };
    },
    killTarget: () => {},
    waitMs: () => Promise.resolve(),
  };
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
    procOps,
  });
  let pgid = 0;
  try {
    const params = tool.prepareArguments!({ command: "sleep 15", timeout: 0.3 }) as any;
    await assert.rejects(
      tool.execute!("id-timeout-identity", params, undefined, undefined, { cwd: dir }),
      /timed out after 0.3/,
    );
    const tracked = state.processes.list();
    assert.equal(tracked.length, 1);
    const entry = tracked[0]!;
    pgid = entry.pgid;
    assert.equal(entry.lifecycle, "background");
    assert.equal(entry.startTimes?.[String(childPid)], childStart);
    assert.equal(typeof entry.logPath, "string");
    const lease = JSON.parse(readFileSync(`${entry.logPath}.lease`, "utf8"));
    assert.equal(lease.kind, "background");
    assert.equal(lease.memberStartTimes?.[String(childPid)], childStart);
  } finally {
    if (pgid > 0) {
      try { process.kill(-pgid, "SIGKILL"); } catch {}
      try { process.kill(pgid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    await waitFor(() => pgid === 0 || !isAlive(pgid), 2000);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("abort keeps child member startTimes from terminateGroupVerified identity under transient EIO", async () => {
  const dir = makeTempDir();
  const pidFile = join(dir, "shell.pid");
  const outputDir = makePrivateOutputDir(join(dir, "output"));
  const { state } = makeState(outputDir);
  const leaderStart = "333";
  const childPid = 987655;
  const childStart = "444";
  let scans = 0;
  const procOps = {
    readSingleProcess: (pid: number) => ({
      status: "ok" as const,
      info: { pid, pgrp: pid, state: "S", startTime: leaderStart },
    }),
    scanGroup: (pgid: number) => {
      scans += 1;
      if (scans === 1) {
        return {
          status: "ok" as const,
          members: [{ pid: pgid, pgrp: pgid, state: "S", startTime: leaderStart }],
        };
      }
      if (scans === 2) {
        return {
          status: "ok" as const,
          members: [
            { pid: pgid, pgrp: pgid, state: "S", startTime: leaderStart },
            { pid: childPid, pgrp: pgid, state: "S", startTime: childStart },
          ],
        };
      }
      return { status: "error" as const, reason: "EACCES:simulated_scan_failure" };
    },
    killTarget: () => {},
    waitMs: () => Promise.resolve(),
  };
  const tool = createCompatBashTool({
    state,
    baseCwd: dir,
    nativeFactory: makeNativeFactory().factory,
    Type: FakeType,
    procOps,
  });
  const controller = new AbortController();
  let pgid = 0;
  try {
    const pending = tool.execute!(
      "id-abort-identity",
      tool.prepareArguments!({ command: `echo $$ > '${pidFile}'; sleep 15` }) as any,
      controller.signal,
      undefined,
      { cwd: dir },
    );
    const started = await waitFor(
      () => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0,
      2000,
    );
    assert.equal(started, true);
    controller.abort();
    await assert.rejects(pending, /Command aborted/);
    assert.ok(scans >= 3);
    const tracked = state.processes.list();
    assert.equal(tracked.length, 1);
    const entry = tracked[0]!;
    pgid = entry.pgid;
    assert.equal(entry.lifecycle, "background");
    assert.equal(entry.startTimes?.[String(childPid)], childStart);
    assert.equal(typeof entry.logPath, "string");
    const lease = JSON.parse(readFileSync(`${entry.logPath}.lease`, "utf8"));
    assert.equal(lease.kind, "background");
    assert.equal(lease.memberStartTimes?.[String(childPid)], childStart);
  } finally {
    if (pgid > 0) {
      try { process.kill(-pgid, "SIGKILL"); } catch {}
      try { process.kill(pgid, "SIGKILL"); } catch {}
    }
    await state.processes.terminateAll();
    await waitFor(() => pgid === 0 || !isAlive(pgid), 2000);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shared /tmp outputDir falls back to the default private output directory", async () => {
  const dir = makeTempDir();
  try {
    const defaultOutputDir = join(dir, "default-private-output");
    const { state, entries } = makeState("/tmp", {
      maxOutputChars: 100,
      maxLogFiles: 5,
      maxLogBytes: 1024 * 1024,
      maxLogAgeDays: 7,
    });
    const tool = createCompatBashTool({
      state,
      baseCwd: dir,
      nativeFactory: makeNativeFactory().factory,
      Type: FakeType,
      defaultOutputDir,
    });
    const command = "i=0; while [ $i -lt 100 ]; do i=$((i+1)); "
      + "echo \"tmp-fallback-$i-abcdefghijklmnopqrstuvwxyz\"; done";
    const result = await tool.execute!(
      "id-tmp-fallback",
      tool.prepareArguments!({ command }) as any,
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.truncated, true);
    const fullPath = result.structuredContent.full_output_path as string;
    assert.equal(typeof fullPath, "string");
    assert.ok(fullPath.startsWith(`${defaultOutputDir}/`), fullPath);
    assert.equal(existsSync(fullPath), true);
    assert.equal(statSync(defaultOutputDir).mode & 0o777, 0o700);
    assert.match(readFileSync(fullPath, "utf8"), /tmp-fallback-100-/);
    assert.equal(entries.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UTF-8 byte boundaries in large logs and tail preview never emit replacement characters", async () => {
  const dir = makeTempDir();
  try {
    const mixed = join(dir, "mixed-utf8.log");
    const unit = "中文😀🚀🎉";
    const lineBody = unit.repeat(20);
    const lines: string[] = [];
    for (let index = 1; index <= 1200; index += 1) {
      lines.push(`${String(index).padStart(4, "0")}-${lineBody}`);
    }
    const raw = `${lines.join("\n")}\n`;
    writeFileSync(mixed, raw);
    assert.ok(statSync(mixed).size > 256 * 1024);
    const tail = readBoundedFileText(mixed, 180, "tail-only");
    assert.equal(tail.truncated, true);
    assert.equal(tail.totalLines, 1200);
    assert.equal(tail.text.includes("\uFFFD"), false);
    assert.equal(tail.content.includes("\uFFFD"), false);
    assert.equal(tail.outputLines, fullLineCount(tail.text));
    assert.equal(tail.text, `${lines.at(-1)}\n`);
    const headTail = readBoundedFileText(mixed, 600, "head-tail");
    assert.equal(headTail.truncated, true);
    assert.equal(headTail.text.includes("\uFFFD"), false);
    assert.equal(headTail.content.includes("\uFFFD"), false);
    assert.ok(headTail.text.includes("0001-"));
    assert.ok(headTail.text.includes("1200-"));
    assert.match(headTail.text, /omitted/);

    const truncatedTail = join(dir, "truncated-tail.log");
    const fullEmoji = "😀".repeat(5);
    const truncatedBytes = Buffer.concat([
      Buffer.from(raw, "utf8"),
      Buffer.from(fullEmoji, "utf8"),
      Buffer.from([0xf0, 0x9f]),
    ]);
    writeFileSync(truncatedTail, truncatedBytes);
    const streamed = readBoundedFileText(truncatedTail, 200, "tail-only");
    assert.equal(streamed.truncated, true);
    assert.equal(streamed.text.includes("\uFFFD"), false);
    assert.equal(streamed.content.includes("\uFFFD"), false);
    assert.ok(streamed.content.endsWith(fullEmoji));

    const outputDir = makePrivateOutputDir(join(dir, "output"));
    const previewContent = join(dir, "preview-boundary.log");
    const tailText = "中文🚀".repeat(20) + "\n";
    const tailBytes = Buffer.byteLength(tailText, "utf8");
    const fillerCount = 1021 - 1 - tailBytes;
    const previewBytes = Buffer.concat([
      Buffer.from("A".repeat(1000), "utf8"),
      Buffer.from("😀", "utf8"),
      Buffer.from("B".repeat(fillerCount), "utf8"),
      Buffer.from("\n", "utf8"),
      Buffer.from(tailText, "utf8"),
    ]);
    writeFileSync(previewContent, previewBytes);
    const previewSize = previewBytes.length;
    assert.equal(previewSize - 1024, 1001);
    const { state } = makeState(outputDir, {
      maxOutputChars: 512,
      maxLogFiles: 5,
      maxLogBytes: 10 * 1024 * 1024,
      maxLogAgeDays: 7,
    });
    const tool = createCompatBashTool({
      state,
      baseCwd: dir,
      nativeFactory: makeNativeFactory().factory,
      Type: FakeType,
    });
    const updates: any[] = [];
    const result = await tool.execute!(
      "id-utf8-preview",
      tool.prepareArguments!({ command: `cat '${previewContent}'; sleep 0.45` }) as any,
      undefined,
      (update: any) => updates.push(update),
      { cwd: dir },
    );
    assert.equal(result.isError, undefined);
    assert.equal(readText(result).includes("\uFFFD"), false);
    assert.equal(String(result.structuredContent.output).includes("\uFFFD"), false);
    const previews = updates
      .filter((update) => Array.isArray(update.content) && update.content.length === 1)
      .map((update) => String(update.content[0].text));
    assert.ok(previews.length >= 1, "expected at least one preview update");
    for (const text of previews) {
      assert.equal(text.includes("\uFFFD"), false, `preview must not contain U+FFFD: ${JSON.stringify(text.slice(0, 60))}`);
    }
    assert.ok(previews.some((text) => text.includes("中文🚀")), "preview should contain complete multibyte lines");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("streaming tail window handles over 100,000 lines with exact counts and linear time", () => {
  const dir = makeTempDir();
  try {
    const file = join(dir, "many-lines.log");
    const totalLines = 120000;
    const chunks: string[] = [];
    for (let start = 1; start <= totalLines; start += 5000) {
      const block: string[] = [];
      for (let n = start; n < start + 5000; n += 1) {
        block.push(`line-${String(n).padStart(6, "0")}-${"q".repeat(20)}`);
      }
      chunks.push(`${block.join("\n")}\n`);
    }
    writeFileSync(file, chunks.join(""));
    const size = statSync(file).size;
    assert.ok(size > 256 * 1024);
    const started = Date.now();
    const tail = readBoundedFileText(file, 240, "tail-only");
    const elapsed = Date.now() - started;
    assert.equal(tail.truncated, true);
    assert.equal(tail.totalBytes, size);
    assert.equal(tail.totalLines, totalLines);
    assert.ok(tail.text.includes(`line-${String(totalLines).padStart(6, "0")}-`));
    assert.equal(tail.outputLines, fullLineCount(tail.text));
    assert.ok(tail.text.length <= 240);
    const headTail = readBoundedFileText(file, 600, "head-tail");
    assert.equal(headTail.truncated, true);
    assert.equal(headTail.totalLines, totalLines);
    assert.ok(headTail.text.includes("line-000001-"));
    assert.ok(headTail.text.includes(`line-${String(totalLines).padStart(6, "0")}-`));
    const banner = /\[omitted (\d+) lines \/ (\d+) chars\]/.exec(headTail.text);
    assert.ok(banner);
    assert.equal(Number(banner[1]), totalLines - headTail.outputLines);
    assert.ok(elapsed < 1500, `streaming scan took ${elapsed}ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
