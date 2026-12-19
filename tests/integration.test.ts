import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import cjsFs from "node:fs";
import { accessSync, chmodSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire, registerHooks, syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { BRANCH_STATE_ENTRY_TYPE, BRANCH_STATE_SCHEMA_VERSION, createDefaultCompatConfig } from "../src/types.ts";

// @ts-expect-error Node types are provided by the runtime.
const PROJECT_DIR = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SINGLE_FILE = join(PROJECT_DIR, "extension", "pi-oppi-compat.ts");
const MODULAR_ENTRY = join(PROJECT_DIR, "src", "index.ts");
const COHOSTED_HARNESS = join(PROJECT_DIR, "tests", "helpers", "cohosted-harness.mjs");
const FAUX_PROVIDER_EXTENSION = join(PROJECT_DIR, "tests", "helpers", "faux-provider-extension.mjs");
const COMPANION_EXTENSION = join(PROJECT_DIR, "tests", "helpers", "companion-extension.mjs");
const GUIDELINES_SECTION_KEY = "pi_oppi_compat_guidelines";
const TOOLS_SECTION_KEY = "pi_oppi_compat_tools";

function findExecutableOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
    }
  }
  return null;
}

function resolvePiBin(): string | null {
  const explicit = process.env.PI_BIN;
  if (explicit !== undefined && explicit !== "") {
    try {
      const candidate = resolve(explicit);
      if (!statSync(candidate).isFile()) return null;
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      return null;
    }
  }
  return findExecutableOnPath("pi");
}

function isPiPackageDir(dir: string): boolean {
  return existsSync(join(dir, "dist", "index.js"));
}

function findPackageRoot(startDir: string, packageName: string): string | null {
  let current = resolve(startDir);
  for (;;) {
    const packageJson = join(current, "package.json");
    if (existsSync(packageJson)) {
      try {
        const parsed = JSON.parse(readFileSync(packageJson, "utf8"));
        if (parsed?.name === packageName) return current;
      } catch {
      }
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function resolvePiPackageDir(piBin: string | null): string | null {
  const explicit = process.env.PI_CODING_AGENT_PKG;
  if (explicit !== undefined && explicit !== "") {
    const candidate = resolve(explicit);
    return isPiPackageDir(candidate) ? candidate : null;
  }
  const candidates: string[] = [];
  const addStart = (start: string) => {
    const root = findPackageRoot(start, "@earendil-works/pi-coding-agent");
    if (root && isPiPackageDir(root)) candidates.push(root);
  };
  if (piBin) {
    try {
      addStart(dirname(realpathSync(piBin)));
    } catch {
    }
    addStart(dirname(resolve(piBin)));
    try {
      const req = createRequire(realpathSync(piBin));
      addStart(dirname(req.resolve("@earendil-works/pi-coding-agent")));
    } catch {
    }
    try {
      const req = createRequire(resolve(piBin));
      addStart(dirname(req.resolve("@earendil-works/pi-coding-agent")));
    } catch {
    }
  }
  try {
    const req = createRequire(import.meta.url);
    addStart(dirname(req.resolve("@earendil-works/pi-coding-agent")));
  } catch {
  }
  if (candidates.length > 0) return candidates[0]!;
  if (piBin) {
    try {
      let current = dirname(realpathSync(piBin));
      for (;;) {
        const candidate = join(current, "node_modules", "@earendil-works", "pi-coding-agent");
        if (isPiPackageDir(candidate)) return candidate;
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
      }
    } catch {
    }
  }
  return null;
}

function resolvePiLensEntry(): string | null {
  const explicit = process.env.PI_LENS_ENTRY;
  if (explicit !== undefined && explicit !== "") {
    const candidate = resolve(explicit);
    return existsSync(candidate) ? candidate : null;
  }
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  const candidate = join(agentDir, "npm", "node_modules", "pi-lens", "dist", "index.js");
  return existsSync(candidate) ? candidate : null;
}

const PI_BIN = resolvePiBin();
const PI_PACKAGE_DIR = resolvePiPackageDir(PI_BIN);
const PI_INDEX = PI_PACKAGE_DIR ? join(PI_PACKAGE_DIR, "dist", "index.js") : null;
const PI_AI_INDEX = PI_PACKAGE_DIR ? join(PI_PACKAGE_DIR, "node_modules", "@earendil-works", "pi-ai", "dist", "index.js") : null;
const TYPEBOX_INDEX = PI_PACKAGE_DIR ? join(PI_PACKAGE_DIR, "node_modules", "typebox", "build", "index.mjs") : null;
const PI_PACKAGE_AVAILABLE = PI_INDEX !== null && existsSync(PI_INDEX);
const PI_AI_AVAILABLE = PI_AI_INDEX !== null && existsSync(PI_AI_INDEX);
const SYSTEM_PROMPT_PATH = PI_PACKAGE_DIR ? join(PI_PACKAGE_DIR, "dist", "core", "system-prompt.js") : null;
const SYSTEM_PROMPT_MODULE = SYSTEM_PROMPT_PATH !== null && existsSync(SYSTEM_PROMPT_PATH)
  ? pathToFileURL(SYSTEM_PROMPT_PATH).href
  : null;
const PI_LENS_ENTRY = resolvePiLensEntry();
const PI_LENS_PACKAGE = PI_LENS_ENTRY ? dirname(dirname(PI_LENS_ENTRY)) : null;
const PI_NODE_MODULES_DIR = PI_LENS_PACKAGE ? dirname(PI_LENS_PACKAGE) : null;
const THIRD_PARTY_PACKAGES = PI_NODE_MODULES_DIR && PI_LENS_PACKAGE
  ? [
      PI_LENS_PACKAGE,
      join(PI_NODE_MODULES_DIR, "pi-context-view"),
      join(PI_NODE_MODULES_DIR, "pi-diff-review"),
      join(PI_NODE_MODULES_DIR, "modern-web-guidance"),
    ]
  : [];
const SCRIPT_BIN = findExecutableOnPath("script");
const DEFAULT_PATH = process.env.PATH || dirname(process.execPath);

const TYPEBOX_STUB_SOURCE = [
  "export const Type = {",
  "  Object: (properties) => ({ type: \"object\", properties }),",
  "  String: (options) => ({ type: \"string\", ...(options ?? {}) }),",
  "  Optional: (schema) => schema,",
  "  Number: (options) => ({ type: \"number\", ...(options ?? {}) }),",
  "};",
].join("\n");

const PI_CODING_AGENT_STUB_SOURCE = [
  'import { mkdirSync, readFileSync, writeFileSync } from "node:fs";',
  'import { dirname, resolve } from "node:path";',
  'import { spawnSync } from "node:child_process";',
  'const workdirOf = (base, ctx) => (ctx && typeof ctx.cwd === "string" && ctx.cwd) || base;',
  'const textResult = (text, extra) => ({ content: [{ type: "text", text }], ...(extra ?? {}) });',
  'export function createBashToolDefinition(baseCwd) {',
  '  return {',
  '    name: "bash",',
  '    label: "Bash",',
  '    description: "Execute shell commands",',
  '    promptSnippet: "Execute shell commands",',
  '    promptGuidelines: [],',
  '    parameters: { type: "object", required: ["command"], properties: { command: { type: "string" }, timeout: { type: "number" } } },',
  '    prepareArguments: (args) => args,',
  '    async execute(_id, params, _signal, _onUpdate, ctx) {',
  '      const timeoutMs = typeof params.timeout === "number" && Number.isFinite(params.timeout) ? Math.max(1, Math.floor(params.timeout * 1000)) : undefined;',
  '      const result = spawnSync("bash", ["-lc", String(params.command ?? "")], {',
  '        cwd: workdirOf(baseCwd, ctx), encoding: "utf8", timeout: timeoutMs, env: process.env,',
  '      });',
  '      const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;',
  '      const exitCode = typeof result.status === "number" ? result.status : 1;',
  '      return { content: [{ type: "text", text: output }], structuredContent: { exit_code: exitCode, output }, ...(exitCode === 0 ? {} : { isError: true }) };',
  '    },',
  '  };',
  '}',
  'export function createReadToolDefinition(baseCwd) {',
  '  return {',
  '    name: "read", label: "Read", description: "Read files",',
  '    parameters: { type: "object", required: ["path"], properties: { path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } } },',
  '    prepareArguments: (args) => args,',
  '    async execute(_id, params, _signal, _onUpdate, ctx) {',
  '      const text = readFileSync(resolve(workdirOf(baseCwd, ctx), String(params.path ?? "")), "utf8");',
  '      return textResult(text);',
  '    },',
  '  };',
  '}',
  'export function createEditToolDefinition(baseCwd) {',
  '  return {',
  '    name: "edit", label: "Edit", description: "Edit files",',
  '    parameters: { type: "object", required: ["path", "edits"], properties: { path: { type: "string" }, edits: { type: "array" } } },',
  '    prepareArguments: (args) => args,',
  '    async execute(_id, params, _signal, _onUpdate, ctx) {',
  '      const path = String(params.path ?? "");',
  '      const target = resolve(workdirOf(baseCwd, ctx), path);',
  '      const original = readFileSync(target, "utf8");',
  '      const edits = Array.isArray(params.edits) ? params.edits : [{ oldText: params.oldText, newText: params.newText }];',
  '      let updated = original;',
  '      const diff = [];',
  '      let applied = 0;',
  '      for (const edit of edits) {',
  '        const oldText = typeof edit?.oldText === "string" ? edit.oldText : "";',
  '        const newText = typeof edit?.newText === "string" ? edit.newText : "";',
  '        if (!oldText) continue;',
  '        const index = updated.indexOf(oldText);',
  '        if (index < 0) throw new Error(`Could not find the exact text in ${path}.`);',
  '        updated = updated.slice(0, index) + newText + updated.slice(index + oldText.length);',
  '        diff.push(`- ${oldText}`, `+ ${newText}`);',
  '        applied += 1;',
  '      }',
  '      writeFileSync(target, updated);',
  '      return textResult(`Successfully replaced ${applied} block(s) in ${path}.`, { details: { diff: diff.join("\\n") } });',
  '    },',
  '  };',
  '}',
  'export function createWriteToolDefinition(baseCwd) {',
  '  return {',
  '    name: "write", label: "Write", description: "Write files",',
  '    parameters: { type: "object", required: ["path", "content"], properties: { path: { type: "string" }, content: { type: "string" } } },',
  '    prepareArguments: (args) => args,',
  '    async execute(_id, params, _signal, _onUpdate, ctx) {',
  '      const path = String(params.path ?? "");',
  '      const target = resolve(workdirOf(baseCwd, ctx), path);',
  '      mkdirSync(dirname(target), { recursive: true });',
  '      writeFileSync(target, String(params.content ?? ""));',
  '      return textResult(`Successfully wrote to ${path}`);',
  '    },',
  '  };',
  '}',
].join("\n");

const TYPEBOX_MODULE_URL = TYPEBOX_INDEX && existsSync(TYPEBOX_INDEX)
  ? pathToFileURL(TYPEBOX_INDEX).href
  : `data:text/javascript,${encodeURIComponent(TYPEBOX_STUB_SOURCE)}`;
const PI_CODING_AGENT_MODULE_URL = PI_INDEX && existsSync(PI_INDEX)
  ? pathToFileURL(PI_INDEX).href
  : `data:text/javascript,${encodeURIComponent(PI_CODING_AGENT_STUB_SOURCE)}`;

// @ts-ignore Node 22+ synchronous module hooks make the host-provided bare modules resolvable in tests.
registerHooks({
  resolve(specifier: string, context: any, nextResolve: any): any {
    if (specifier === "typebox") return { url: TYPEBOX_MODULE_URL, shortCircuit: true };
    if (specifier === "@earendil-works/pi-coding-agent") return { url: PI_CODING_AGENT_MODULE_URL, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

let systemPromptModule: any = null;
if (SYSTEM_PROMPT_MODULE) {
  try {
    systemPromptModule = await import(SYSTEM_PROMPT_MODULE);
  } catch {
    systemPromptModule = null;
  }
}
const singleFileModule: any = await import(pathToFileURL(SINGLE_FILE).href);
const modularModule: any = await import(pathToFileURL(MODULAR_ENTRY).href);
// @ts-ignore Node type stripping requires the explicit .ts specifier.
const srcStatePromptModule: any = await import(pathToFileURL(join(PROJECT_DIR, "src", "state-prompt.ts")).href);
// @ts-ignore Node type stripping requires the explicit .ts specifier.
const srcBashEngineModule: any = await import(pathToFileURL(join(PROJECT_DIR, "src", "bash-engine.ts")).href);
// @ts-ignore Node type stripping requires the explicit .ts specifier.
const srcFileToolsModule: any = await import(pathToFileURL(join(PROJECT_DIR, "src", "file-tools.ts")).href);
// @ts-ignore Node type stripping requires the explicit .ts specifier.
const srcOutputLeaseModule: any = await import(pathToFileURL(join(PROJECT_DIR, "src", "output-lease.ts")).href);

const tempRoots = new Set<string>();
const activeChildren = new Set<ChildProcess>();

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.add(dir);
  return dir;
}

function removeTempDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    throw new Error(
      `Failed to remove temp directory ${dir}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    tempRoots.delete(dir);
  }
}

function killChildTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  }
}

after(() => {
  for (const child of activeChildren) killChildTree(child);
  activeChildren.clear();
  for (const dir of [...tempRoots]) removeTempDir(dir);
});

function createIsolatedEnv(home: string, overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || DEFAULT_PATH,
    HOME: home,
    USER: process.env.USER ?? "user",
    TERM: "dumb",
    LANG: process.env.LANG ?? "C.UTF-8",
    PI_OFFLINE: "1",
    PI_CODING_AGENT_DIR: join(home, "agent"),
    PI_LENS_HOME: join(home, ".pi-lens"),
    PI_LENS_DISABLE_TOOL_INSTALL: "1",
    PI_OPPI_OUTPUT_DIR: join(home, ".local", "state", "pi-oppi-compat", "output"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  };
  return { ...base, ...overrides };
}

interface RpcSession {
  proc: ChildProcess;
  records: any[];
  stderr: () => string;
  send: (command: Record<string, unknown>, timeoutMs?: number) => Promise<any>;
  notifyMessages: () => string[];
  waitForRecord: (predicate: (record: any) => boolean, timeoutMs?: number) => Promise<any>;
  close: () => Promise<number | null>;
}

function spawnRpc(options: {
  home: string;
  agentDir: string;
  sessionDir: string;
  workDir: string;
  entries?: string[];
  sessionFile?: string;
  noSession?: boolean;
  extraArgs?: string[];
  envOverrides?: Record<string, string>;
}): RpcSession {
  const args = ["--mode", "rpc", "--offline", "--agent-dir", options.agentDir, "--session-dir", options.sessionDir];
  if (options.noSession) args.push("--no-session");
  if (options.sessionFile) args.push("--session", options.sessionFile);
  args.push(...(options.extraArgs ?? []));
  for (const entry of options.entries ?? []) args.push("-e", entry);
  if (!PI_BIN) throw new Error("pi CLI not available in this environment");
  const proc = spawn(PI_BIN, args, {
    cwd: options.workDir,
    env: createIsolatedEnv(options.home, options.envOverrides),
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  activeChildren.add(proc);
  const records: any[] = [];
  const waiters = new Map<string, { resolve: (record: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  let buffer = "";
  let stderrText = "";
  let exited = false;
  let exitCode: number | null = null;
  let seq = 0;

  const failPending = (error: Error) => {
    for (const waiter of waiters.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    waiters.clear();
  };

  proc.stdout?.setEncoding("utf8");
  proc.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let record: any;
      try {
        record = JSON.parse(line);
      } catch {
        records.push({ type: "__unparsed__", line });
        continue;
      }
      records.push(record);
      if (record.type === "response" && typeof record.id === "string") {
        const waiter = waiters.get(record.id);
        if (waiter) {
          waiters.delete(record.id);
          clearTimeout(waiter.timer);
          waiter.resolve(record);
        }
      }
    }
  });
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on("data", (chunk: string) => {
    stderrText += chunk;
  });
  proc.once("exit", (code: number | null) => {
    exited = true;
    exitCode = code;
    failPending(new Error(`Pi RPC exited early (code=${code}): ${stderrText.slice(0, 1000)}`));
  });

  const send = (command: Record<string, unknown>, timeoutMs = 20000): Promise<any> => {
    const id = typeof command.id === "string" ? command.id : `req-${++seq}`;
    return new Promise((resolvePromise, rejectPromise) => {
      if (exited) {
        rejectPromise(new Error(`Pi RPC already exited; stderr=${stderrText.slice(0, 1000)}`));
        return;
      }
      const timer = setTimeout(() => {
        waiters.delete(id);
        rejectPromise(new Error(`Timed out waiting for ${String(command.type)} (${id}); stderr=${stderrText.slice(0, 1000)}`));
      }, timeoutMs);
      waiters.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      proc.stdin?.write(`${JSON.stringify({ ...command, id })}\n`);
    });
  };

  const waitForRecord = async (predicate: (record: any) => boolean, timeoutMs = 15000): Promise<any> => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const found = records.find(predicate);
      if (found) return found;
      if (exited) throw new Error(`Pi RPC exited before record arrived (code=${exitCode}): ${stderrText.slice(0, 1000)}`);
      await delay(25);
    }
    throw new Error(`Timed out waiting for RPC record; stderr=${stderrText.slice(0, 1000)} records=${JSON.stringify(records.slice(-10))}`);
  };

  return {
    proc,
    records,
    stderr: () => stderrText,
    send,
    notifyMessages: () =>
      records
        .filter((record) => record.type === "extension_ui_request" && record.method === "notify")
        .map((record) => String(record.message ?? "")),
    waitForRecord,
    close: async () => {
      if (!exited) {
        proc.stdin?.end();
        await Promise.race([
          new Promise<void>((resolvePromise) => proc.once("exit", () => resolvePromise())),
          new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5000)),
        ]);
      }
      if (!exited) {
        try {
          proc.kill("SIGTERM");
        } catch {
        }
        await Promise.race([
          new Promise<void>((resolvePromise) => proc.once("exit", () => resolvePromise())),
          new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 2000)),
        ]);
      }
      killChildTree(proc);
      activeChildren.delete(proc);
      return exitCode;
    },
  };
}

function createMockPi() {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const hooks = new Map<string, Array<(...args: any[]) => any>>();
  const appends: Array<{ customType: string; data: any }> = [];
  const pi = {
    registerTool(tool: any) {
      tools.set(tool.name, tool);
    },
    registerCommand(name: string, command: any) {
      commands.set(name, command);
    },
    on(event: string, handler: (...args: any[]) => any) {
      const list = hooks.get(event) ?? [];
      list.push(handler);
      hooks.set(event, list);
      return () => {};
    },
    appendEntry(customType: string, data: unknown) {
      appends.push({ customType, data });
    },
  };
  return { pi, tools, commands, hooks, appends };
}

function makeMockCtx(options: { cwd?: string; idle?: boolean; branch?: readonly unknown[] } = {}) {
  const notices: Array<{ message: string; level: string | undefined }> = [];
  const ctx = {
    cwd: options.cwd,
    isIdle: () => options.idle ?? true,
    ui: {
      notify(message: string, level?: string) {
        notices.push({ message, level });
      },
    },
    sessionManager: {
      getBranch: () => options.branch ?? [],
      getSessionId: () => "integration-session",
      getSessionFile: () => join(options.cwd ?? tmpdir(), "integration-session.jsonl"),
    },
  };
  return { ctx, notices };
}

function loadEntry(module: any, envOverrides: Record<string, string | undefined> = {}) {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(envOverrides)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const mock = createMockPi();
  try {
    module.default(mock.pi);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return mock;
}

function firstHook(mock: ReturnType<typeof createMockPi>, name: string): (...args: any[]) => any {
  const handler = mock.hooks.get(name)?.[0];
  assert.ok(handler, `expected hook ${name}`);
  return handler as (...args: any[]) => any;
}

function readAllText(result: any): string {
  return (result.content ?? []).map((block: any) => block?.text ?? "").join("");
}

const delay = (ms: number) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const stripAnsi = (text: string): string =>
  text
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await delay(25);
  }
  return predicate();
}

async function waitForNotify(
  rpc: RpcSession,
  predicate: (text: string) => boolean,
  label: string,
  timeoutMs = 5000,
): Promise<string> {
  const started = Date.now();
  for (;;) {
    const found = rpc.notifyMessages().find(predicate);
    if (found !== undefined) return found;
    if (Date.now() - started >= timeoutMs) {
      throw new Error(
        `Timed out waiting for ${label} after ${timeoutMs}ms; stderr=${rpc.stderr().slice(0, 1000)} `
        + `notifies=${JSON.stringify(rpc.notifyMessages().slice(-10))}`,
      );
    }
    await delay(25);
  }
}

async function waitForFreshNotify(
  rpc: RpcSession,
  startIndex: number,
  expectedSubstring: string,
  label: string,
  timeoutMs = 5000,
): Promise<string> {
  const started = Date.now();
  for (;;) {
    const fresh = rpc.notifyMessages().slice(startIndex);
    const found = fresh.find((text) => text.includes(expectedSubstring));
    if (found !== undefined) return found;
    if (Date.now() - started >= timeoutMs) {
      throw new Error(
        `Timed out waiting for ${label} fresh notify containing ${expectedSubstring} after ${timeoutMs}ms; `
        + `stderr=${rpc.stderr().slice(0, 1000)} fresh=${JSON.stringify(fresh)}`,
      );
    }
    await delay(25);
  }
}

const hasLoneSurrogate = (text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
};
const codePointCount = (text: string): number => Array.from(text).length;

interface PruneWorker {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  waitReady: () => Promise<boolean>;
  stop: () => Promise<{ iterations: number; removed: number; errors: number; exitCode: number | null }>;
}

function spawnPruneLoopWorker(
  scriptPath: string,
  modulePath: string,
  outputDir: string,
  limits: Record<string, number>,
  progressFile: string,
): PruneWorker {
  const child = spawn(
    process.execPath,
    [scriptPath, modulePath, outputDir, JSON.stringify(limits), progressFile],
    {
      cwd: outputDir,
      env: {
        PATH: process.env.PATH || DEFAULT_PATH,
        HOME: outputDir,
        TMPDIR: tmpdir(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  activeChildren.add(child);
  let outText = "";
  let errText = "";
  let exitCode: number | null = null;
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    outText += chunk;
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    errText += chunk;
  });
  child.once("error", (error: Error) => {
    errText += `\nspawn error: ${error.message}`;
  });
  child.once("exit", (code: number | null) => {
    exitCode = code;
    activeChildren.delete(child);
  });
  const stop = async (): Promise<{ iterations: number; removed: number; errors: number; exitCode: number | null }> => {
    if (exitCode === null) {
      child.kill("SIGTERM");
      const exited = await waitFor(() => exitCode !== null, 3000);
      if (!exited) {
        killChildTree(child);
        await waitFor(() => exitCode !== null, 1000);
      }
    }
    activeChildren.delete(child);
    const match = /stats (\d+) (\d+) (\d+)/.exec(outText);
    return {
      iterations: match ? Number(match[1]) : 0,
      removed: match ? Number(match[2]) : 0,
      errors: match ? Number(match[3]) : -1,
      exitCode,
    };
  };
  return {
    child,
    stdout: () => outText,
    stderr: () => errText,
    waitReady: async () => {
      const ready = await waitFor(() => outText.includes("ready") || exitCode !== null, 5000);
      return ready && outText.includes("ready") && exitCode === null;
    },
    stop,
  };
}

interface PtySession {
  proc: ChildProcess;
  output: () => string;
  write: (text: string) => void;
  close: () => Promise<number | null>;
}

function spawnScriptedPty(commandArgs: string[], options: { cwd: string; env: NodeJS.ProcessEnv }): PtySession {
  assert.ok(SCRIPT_BIN, "interactive --resume verification requires util-linux script");
  const command = commandArgs.map(shellQuote).join(" ");
  const proc = spawn(SCRIPT_BIN, ["-qfec", command, "/dev/null"], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  activeChildren.add(proc);
  let output = "";
  let exited = false;
  let exitCode: number | null = null;
  proc.stdout?.setEncoding("utf8");
  proc.stdout?.on("data", (chunk: string) => {
    output += chunk;
  });
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on("data", (chunk: string) => {
    output += chunk;
  });
  proc.once("exit", (code: number | null) => {
    exited = true;
    exitCode = code;
  });
  return {
    proc,
    output: () => output,
    write: (text: string) => {
      if (!exited) proc.stdin?.write(text);
    },
    close: async () => {
      if (!exited) {
        try {
          proc.stdin?.end();
        } catch {
        }
        await Promise.race([new Promise<void>((resolvePromise) => proc.once("exit", () => resolvePromise())), delay(1500)]);
      }
      killChildTree(proc);
      activeChildren.delete(proc);
      return exitCode;
    },
  };
}

async function waitForOutput(
  output: () => string,
  predicate: (plain: string) => boolean,
  timeoutMs = 15000,
): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const plain = stripAnsi(output());
    if (predicate(plain)) return plain;
    await delay(50);
  }
  throw new Error(`Timed out waiting for interactive output: ${stripAnsi(output()).slice(-1500)}`);
}

function runChild(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    activeChildren.add(proc);
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      killChildTree(proc);
      rejectPromise(new Error(`Child timed out after ${options.timeoutMs ?? 30000}ms: ${command} ${args.join(" ")}\n${stderr.slice(0, 1000)}`));
    }, options.timeoutMs ?? 30000);
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    proc.once("error", (error: Error) => {
      clearTimeout(timer);
      activeChildren.delete(proc);
      rejectPromise(error);
    });
    proc.once("exit", (code: number | null) => {
      clearTimeout(timer);
      activeChildren.delete(proc);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

function makePromptInput(cwd: string): any {
  return {
    customPrompt: "",
    appendSystemPrompt: "ORCA ADDENDUM\nKeep repository history intact.",
    selectedTools: ["read", "bash", "edit", "write", "pi_lens_search", "mcp__docs__lookup"],
    toolSnippets: {
      read: "Read file contents",
      bash: "Execute bash commands",
      edit: "Make precise file edits",
      write: "Create or overwrite files",
      pi_lens_search: "Search identifiers across the workspace",
      mcp__docs__lookup: "Look up external documentation",
      unlisted_tool: "Not selected for this session",
    },
    toolGuidelines: { read: ["Use read to examine files instead of cat or sed."] },
    promptGuidelines: ["Extra Orca guideline"],
    cwd,
    contextFiles: [{ path: join(cwd, "AGENTS.md"), content: "Project rule: preserve git history." }],
    skills: [
      {
        name: "orca-skill",
        description: "Orca skill instructions",
        filePath: "/tmp/skills/orca/SKILL.md",
        baseDir: "/tmp/skills/orca",
        sourceInfo: { path: "/tmp/skills/orca/SKILL.md", source: "local", scope: "user", origin: "top-level" },
        disableModelInvocation: false,
      },
    ],
  };
}

test("drift guard: generated extension matches scripts/build-single-file.mjs --check", () => {
  const result = spawnSync(process.execPath, [join(PROJECT_DIR, "scripts", "build-single-file.mjs"), "--check"], {
    cwd: PROJECT_DIR,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(result.status, 0, `build --check failed: ${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /\bOK\b/);
});

test("integration: src/index.ts and single-file extension register consistent commands, hooks, and tools", async () => {
  const dir = makeTempDir("pi-oppi-entry-");
  try {
    const outputDir = join(dir, "output");
    const entries = [
      ["src/index.ts", modularModule],
      ["extension/pi-oppi-compat.ts", singleFileModule],
    ] as const;
    const snapshots: any[] = [];
    for (const [label, module] of entries) {
      const mock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: outputDir });
      assert.deepEqual([...mock.tools.keys()].sort(), ["bash", "edit", "read", "write"], label);
      assert.ok(mock.commands.has("oppi"), label);
      for (const event of ["session_start", "session_tree", "session_shutdown", "before_agent_start"]) {
        assert.ok((mock.hooks.get(event)?.length ?? 0) >= 1, `${label} missing hook ${event}`);
      }
      const toolSnapshot: Record<string, unknown> = {};
      for (const name of ["bash", "read", "edit", "write"]) {
        const tool = mock.tools.get(name);
        toolSnapshot[name] = {
          description: tool.description,
          promptSnippet: tool.promptSnippet,
          promptGuidelines: tool.promptGuidelines,
          outputSchema: tool.outputSchema,
          parameters: tool.parameters,
        };
      }
      snapshots.push({
        label,
        commandDescription: mock.commands.get("oppi")?.description,
        toolSnapshot,
        bashAlias: mock.tools.get("bash")?.prepareArguments({ cmd: "echo hi", timeout_seconds: 3 }),
        readAlias: mock.tools.get("read")?.prepareArguments({ file_path: "a.txt", start_line: 2, max_lines: 4 }),
        writeAlias: mock.tools.get("write")?.prepareArguments({ file_path: "w.txt", text: "hi" }),
        editAlias: mock.tools.get("edit")?.prepareArguments({
          file_path: "e.txt",
          edits: [{ old_string: "a", new_string: "b" }],
        }),
      });
    }
    assert.equal(snapshots[0].commandDescription, snapshots[1].commandDescription);
    assert.deepEqual(snapshots[0].toolSnapshot, snapshots[1].toolSnapshot);
    for (const key of ["bashAlias", "readAlias", "writeAlias", "editAlias"]) {
      assert.deepEqual(snapshots[0][key], snapshots[1][key], key);
    }
    assert.throws(() => loadEntry(singleFileModule, { PI_OPPI_OUTPUT_DIR: outputDir }).tools.get("bash").prepareArguments({ bogus: 1 }), /Expected parameters/);
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: Wave 5 fixes behave identically across src/index.ts and extension/pi-oppi-compat.ts", { timeout: 60000 }, async () => {
  const dir = makeTempDir("pi-oppi-equiv-");
  const snapshots: Array<Record<string, unknown>> = [];
  const pidsToKill: number[] = [];
  try {
    const entries = [
      ["src/index.ts", modularModule],
      ["extension/pi-oppi-compat.ts", singleFileModule],
    ] as const;
    for (const [label, module] of entries) {
      const slug = label.startsWith("src/") ? "modular" : "single";
      const entryDir = join(dir, slug);
      mkdirSync(entryDir, { recursive: true });
      writeFileSync(
        join(entryDir, "literal.ts"),
        'const label = "Read image file [image/png]";\nexport const note = label;\n',
      );
      const outputDir = join(entryDir, "enabled-out");
      const mock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: outputDir,
        PI_OPPI_MAX_OUTPUT_CHARS: "200",
        PI_OPPI_MAX_LOG_BYTES: "1024",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_DEFAULT_ENABLED: "on",
      });
      const { ctx } = makeMockCtx({ cwd: entryDir });

      const read = mock.tools.get("read");
      const literalRead = await read.execute("eq-read", read.prepareArguments({ path: "literal.ts" }), undefined, undefined, ctx);
      const literalText = readAllText(literalRead);
      assert.ok(literalText.includes('const label = "Read image file [image/png]";'), `${label} literal source changed`);
      assert.equal(literalText.includes("Image "), false, `${label} literal source must not be rewritten as image`);
      assert.equal(readAllText(literalRead).includes("Read image file [image/png]"), true);

      const bash = mock.tools.get("bash");
      const overflowCommand = "i=0; while [ $i -lt 150 ]; do i=$((i+1)); echo \"overflow-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
      const overflow = await bash.execute(
        "eq-overflow",
        bash.prepareArguments({ command: overflowCommand }),
        undefined,
        undefined,
        ctx,
      );
      assert.equal(overflow.structuredContent.truncated, true, `${label} overflow should truncate`);
      assert.equal(overflow.structuredContent.full_output_path, undefined, `${label} overflow must not return stale path`);
      assert.equal(typeof overflow.structuredContent.full_output_error, "string");
      assert.match(overflow.structuredContent.full_output_error, /maxLogBytes/);
      assert.equal(overflow.details.fullOutputError, overflow.structuredContent.full_output_error);
      assert.equal(overflow.structuredContent.output, overflow.details.truncation.content);
      assert.equal(
        existsSync(outputDir) ? readdirSync(outputDir).filter((name: string) => name.endsWith(".full.log") || name.endsWith(".run.log")).length : 0,
        0,
        `${label} overflow must not leave run/full logs`,
      );

      const bgOut = join(entryDir, "bg-out");
      mkdirSync(bgOut, { recursive: true, mode: 0o700 });
      chmodSync(bgOut, 0o700);
      const oldOwn = join(bgOut, "pi-oppi-compat-0-0-0.full.log");
      writeFileSync(oldOwn, "old");
      const oldSeconds = Date.now() / 1000 - 3600;
      utimesSync(oldOwn, oldSeconds, oldSeconds);
      const bgMock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: bgOut,
        PI_OPPI_MAX_OUTPUT_CHARS: "200",
        PI_OPPI_MAX_LOG_FILES: "1",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: bgCtx } = makeMockCtx({ cwd: entryDir });
      const bgBash = bgMock.tools.get("bash");
      const pidFile = join(entryDir, "bg.pid");
      const shutdown = firstHook(bgMock, "session_shutdown");
      let bgPid = 0;
      let survivorLogExisted = false;
      let oldOwnPruned = false;
      let trackedAfterShutdown = false;
      let aliveAfterShutdown = false;
      let leaseAfterShutdown = false;
      try {
        const bgCommand = `nohup sleep 15 >/dev/null 2>&1 & echo $! > '${pidFile}'; echo started-bg`;
        const bgResult = await bgBash.execute("eq-bg", bgBash.prepareArguments({ command: bgCommand }), undefined, undefined, bgCtx);
        assert.equal(bgResult.isError, true, `${label} unverified background survivor must fail closed`);
        assert.equal(bgResult.structuredContent.process_group_status, "unknown", label);
        assert.match(String(bgResult.structuredContent.process_group_detail), /unverified_group_members/, label);
        bgPid = Number(readFileSync(pidFile, "utf8").trim());
        pidsToKill.push(bgPid);
        assert.ok(bgPid > 0);
        const survivorLogs = readdirSync(bgOut).filter((name: string) => /^pi-oppi-compat-.*\.full\.log$/.test(name) && name !== "pi-oppi-compat-0-0-0.full.log");
        assert.equal(survivorLogs.length, 1, `${label} background survivor log missing`);
        const survivorPath = join(bgOut, survivorLogs[0]!);
        const secondCommand = "i=0; while [ $i -lt 200 ]; do i=$((i+1)); echo \"second-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
        const second = await bgBash.execute("eq-bg-second", bgBash.prepareArguments({ command: secondCommand }), undefined, undefined, bgCtx);
        assert.equal(second.structuredContent.truncated, true);
        survivorLogExisted = existsSync(survivorPath);
        oldOwnPruned = !existsSync(oldOwn);
        assert.equal(survivorLogExisted, true, `${label} active background log was pruned`);
        assert.equal(oldOwnPruned, true, `${label} old unprotected log should be pruned`);
        assert.equal(existsSync(second.structuredContent.full_output_path), true);
        await shutdown({}, bgCtx);
        const { ctx: statusCtx, notices: bgNotices } = makeMockCtx({ cwd: entryDir });
        await bgMock.commands.get("oppi").handler("status", statusCtx);
        trackedAfterShutdown = /trackedProcesses=1/.test(bgNotices.at(-1)?.message ?? "");
        aliveAfterShutdown = isAlive(bgPid);
        leaseAfterShutdown = existsSync(`${survivorPath}.lease`);
        assert.equal(trackedAfterShutdown, true, `${label} unknown background group must stay tracked`);
        assert.equal(aliveAfterShutdown, true, `${label} fail-closed unknown group must not be signaled`);
        assert.equal(leaseAfterShutdown, true, `${label} unknown background lease must stay intact`);
        assert.equal(readdirSync(bgOut).filter((name: string) => name.endsWith(".run.log")).length, 0);
      } finally {
        await shutdown({}, bgCtx).catch(() => {});
        if (bgPid > 0 && isAlive(bgPid)) {
          try {
            process.kill(-bgPid, "SIGKILL");
          } catch {
            try {
              process.kill(bgPid, "SIGKILL");
            } catch {
            }
          }
        }
      }

      let timeoutError: Error | undefined;
      try {
        await bash.execute(
          "eq-timeout-trap",
          bash.prepareArguments({ command: "trap 'echo trapped; exit 0' INT; echo started; sleep 5", timeout: 0.5 }),
          undefined,
          undefined,
          ctx,
        );
      } catch (error) {
        timeoutError = error as Error;
      }
      assert.ok(timeoutError, `${label} timeout with SIGINT trap exit 0 must reject`);
      assert.match(timeoutError!.message, /timed out after 0\.5 seconds/);
      assert.match(timeoutError!.message, /started/);

      const promptMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: join(entryDir, "prompt-out") });
      const { ctx: promptCtx } = makeMockCtx({ cwd: entryDir });
      const oppi = promptMock.commands.get("oppi");
      assert.ok(oppi);
      await oppi.handler("prompt minimal", promptCtx);
      const before = firstHook(promptMock, "before_agent_start");
      const emptyOptions: any = {
        customPrompt: "",
        selectedTools: [],
        hiddenTools: ["bash"],
        toolSnippets: { read: "Read files", bash: "Run commands", hidden_tool: "Hidden" },
        sections: { existing: "keep" },
      };
      await before({ systemPromptOptions: emptyOptions }, promptCtx);
      assert.match(String(emptyOptions.sections[TOOLS_SECTION_KEY]), /none reported/);
      assert.equal(emptyOptions.sections[GUIDELINES_SECTION_KEY], undefined);
      assert.equal(emptyOptions.sections.existing, "keep");
      const filteredOptions: any = {
        customPrompt: "",
        selectedTools: ["read", "bash"],
        hiddenTools: ["bash"],
        toolSnippets: { read: "Read files", bash: "Run commands" },
        sections: { existing: "keep" },
      };
      await before({ systemPromptOptions: filteredOptions }, promptCtx);
      assert.match(String(filteredOptions.sections[TOOLS_SECTION_KEY]), /read: Read files/);
      assert.equal(String(filteredOptions.sections[TOOLS_SECTION_KEY]).includes("bash"), false);

      const offOutputDir = join(entryDir, "off-out");
      const offMock = loadEntry(module, {
        PI_OPPI_DEFAULT_ENABLED: "off",
        PI_OPPI_OUTPUT_DIR: offOutputDir,
      });
      const { ctx: offCtx } = makeMockCtx({ cwd: entryDir });
      writeFileSync(join(entryDir, "disabled-edit.txt"), "hello world\n");
      const offBash = offMock.tools.get("bash");
      const offBashArgs = { command: "printf 'native-off-ok\\n'", timeout: 90000 };
      const offBashPrepared = offBash.prepareArguments(offBashArgs);
      assert.deepEqual(offBashPrepared, offBashArgs, `${label} disabled bash must pass native timeout 90000 through`);
      const offBashResult = await offBash.execute("eq-off-bash", offBashPrepared, undefined, undefined, offCtx);
      assert.equal(readAllText(offBashResult), "native-off-ok\n", `${label} disabled bash must delegate natively`);
      assert.equal(offBashResult.structuredContent.exit_code, 0);
      assert.equal(existsSync(offOutputDir), false, `${label} disabled bash must not touch output dir`);

      const offRead = offMock.tools.get("read");
      const offReadArgs = { path: "literal.ts" };
      assert.deepEqual(offRead.prepareArguments(offReadArgs), offReadArgs);
      const offReadResult = await offRead.execute("eq-off-read", offReadArgs, undefined, undefined, offCtx);
      assert.ok(readAllText(offReadResult).includes('const label = "Read image file [image/png]";'));
      assert.equal(readAllText(offReadResult).includes("Image literal.ts ["), false);

      const offEdit = offMock.tools.get("edit");
      const offEditArgs = { path: "disabled-edit.txt", edits: [{ oldText: "world", newText: "there" }] };
      assert.deepEqual(offEdit.prepareArguments(offEditArgs), offEditArgs);
      const offEditResult = await offEdit.execute("eq-off-edit", offEditArgs, undefined, undefined, offCtx);
      assert.match(readAllText(offEditResult), /^Successfully replaced 1 block\(s\) in disabled-edit\.txt\./);
      assert.ok(offEditResult.details && typeof offEditResult.details.diff === "string");

      const offWrite = offMock.tools.get("write");
      const offWriteArgs = { path: "disabled-write.txt", content: "abc\ndef\n" };
      assert.deepEqual(offWrite.prepareArguments(offWriteArgs), offWriteArgs);
      const offWriteResult = await offWrite.execute("eq-off-write", offWriteArgs, undefined, undefined, offCtx);
      assert.match(readAllText(offWriteResult), /^Successfully wrote to disabled-write\.txt/);
      assert.equal(offWriteResult.details, undefined);

      snapshots.push({
        literalText,
        literalRewritten: literalText.includes("Image "),
        overflow: {
          truncated: overflow.structuredContent.truncated,
          hasPath: overflow.structuredContent.full_output_path !== undefined,
          errorIsMaxLogBytes: /maxLogBytes/.test(String(overflow.structuredContent.full_output_error)),
          errorMatchesDetails: overflow.details.fullOutputError === overflow.structuredContent.full_output_error,
          outputMatchesContent: overflow.structuredContent.output === overflow.details.truncation.content,
        },
        background: { survivorLogExisted, oldOwnPruned, trackedAfterShutdown, aliveAfterShutdown, leaseAfterShutdown },
        timeout: {
          rejected: Boolean(timeoutError),
          timedOutMessage: /timed out after 0\.5 seconds/.test(timeoutError?.message ?? ""),
          includedOutput: /started/.test(timeoutError?.message ?? ""),
        },
        minimal: {
          emptyToolsSection: String(emptyOptions.sections[TOOLS_SECTION_KEY]),
          emptyGuidelines: emptyOptions.sections[GUIDELINES_SECTION_KEY] ?? null,
          filteredToolsSection: String(filteredOptions.sections[TOOLS_SECTION_KEY]),
          customPrompt: String(emptyOptions.customPrompt),
        },
        disabled: {
          bashText: readAllText(offBashResult),
          bashExitCode: offBashResult.structuredContent.exit_code,
          readText: readAllText(offReadResult),
          editText: readAllText(offEditResult),
          editHasDiff: typeof offEditResult.details?.diff === "string",
          writeText: readAllText(offWriteResult),
          writeDetailsUndefined: offWriteResult.details === undefined,
        },
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src/index.ts and single-file extension must match behavior");
  } finally {
    for (const pid of pidsToKill) {
      if (!pid || !isAlive(pid)) continue;
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
        }
      }
    }
    removeTempDir(dir);
  }
});

test("PoC 1: real Pi 1.10 RPC loads both entries and handles /oppi commands without LLM runs", { skip: PI_BIN ? false : "pi CLI not available in this environment" }, async () => {
  for (const entry of [SINGLE_FILE, MODULAR_ENTRY]) {
    const dir = makeTempDir("pi-oppi-poc1-");
    const home = join(dir, "home");
    const agentDir = join(dir, "agent");
    const sessionDir = join(dir, "sessions");
    const workDir = join(dir, "work");
    for (const path of [home, agentDir, sessionDir, workDir]) mkdirSync(path, { recursive: true });
    let rpc: RpcSession | undefined;
    try {
      rpc = spawnRpc({
        home,
        agentDir,
        sessionDir,
        workDir,
        entries: [entry],
        noSession: true,
        extraArgs: ["--no-extensions"],
      });
      const commandsResponse = await rpc.send({ type: "get_commands" });
      assert.equal(commandsResponse.success, true);
      const commandNames = commandsResponse.data.commands.map((command: any) => command.name);
      assert.ok(commandNames.includes("oppi"), `${entry} get_commands missing oppi: ${commandNames.join(",")}`);
      const steps: Array<[string, string]> = [
        ["/oppi status", "enabled=on"],
        ["/oppi off", "enabled=off"],
        ["/oppi status", "enabled=off"],
        ["/oppi prompt minimal", "promptMode=minimal"],
        ["/oppi on", "enabled=on"],
        ["/oppi cleanup", "terminated 0 tracked process group(s)"],
      ];
      for (const [message, expected] of steps) {
        const before = rpc.notifyMessages().length;
        const response = await rpc.send({ type: "prompt", message });
        assert.equal(response.success, true, `${entry} ${message}: ${JSON.stringify(response)}`);
        assert.equal(response.data?.disposition, "handled", `${entry} ${message}`);
        await waitForFreshNotify(rpc, before, expected, `${entry} ${message}`, 5000);
      }
      assert.equal(
        rpc.records.filter((record) => record.type === "extension_error").length,
        0,
        `${entry} emitted extension_error: ${JSON.stringify(rpc.records.filter((record) => record.type === "extension_error"))}`,
      );
      assert.equal(
        rpc.records.filter((record) => ["agent_start", "turn_start", "message_start"].includes(record.type)).length,
        0,
        `${entry} must not start an LLM run`,
      );
      assert.equal(await rpc.close(), 0, `${entry} exit code; stderr=${rpc.stderr().slice(0, 500)}`);
      rpc = undefined;
    } finally {
      if (rpc) await rpc.close();
      removeTempDir(dir);
    }
  }
});

test("PoC 2: Pi 1.10 system prompt synthesis preserves all sections in compat and minimal modes", { skip: systemPromptModule ? false : "pi CLI not available in this environment" }, async () => {
  assert.ok(systemPromptModule, "pi system prompt module not available in this environment");
  const dir = makeTempDir("pi-oppi-poc2-");
  try {
    const outputDir = join(dir, "output");
    for (const [label, module] of [
      ["src/index.ts", modularModule],
      ["extension/pi-oppi-compat.ts", singleFileModule],
    ] as const) {
      const mock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: outputDir });
      const before = firstHook(mock, "before_agent_start");
      const { ctx, notices } = makeMockCtx({ cwd: dir });

      const baselineSections = systemPromptModule.buildSystemPromptSections(makePromptInput(dir));
      const baselinePrompt = systemPromptModule.buildSystemPrompt(makePromptInput(dir));
      const compatOptions = systemPromptModule.normalizeBuildSystemPromptOptions(makePromptInput(dir));
      const compatSnapshot = structuredClone(compatOptions);
      const compatResult = await before({ systemPromptOptions: compatOptions }, ctx);
      assert.equal(compatResult, undefined, label);
      assert.equal(compatOptions.forceSystemPrompt, undefined);
      assert.deepEqual(compatOptions.customPrompt, compatSnapshot.customPrompt);
      assert.deepEqual(compatOptions.appendSystemPrompt, compatSnapshot.appendSystemPrompt);
      assert.deepEqual(compatOptions.selectedTools, compatSnapshot.selectedTools);
      assert.deepEqual(compatOptions.skills, compatSnapshot.skills);
      assert.deepEqual(compatOptions.contextFiles, compatSnapshot.contextFiles);
      const compatSections = systemPromptModule.buildSystemPromptSections(compatOptions);
      for (const [name, content] of Object.entries(baselineSections)) {
        assert.equal(compatSections[name], content, `${label} changed section ${name}`);
      }
      assert.equal(Object.keys(compatSections).length, Object.keys(baselineSections).length + 1);
      assert.match(compatSections[GUIDELINES_SECTION_KEY] ?? "", new RegExp(`^<${GUIDELINES_SECTION_KEY}>\\n`));
      assert.ok(compatSections[GUIDELINES_SECTION_KEY].includes("Verify changes against real commands"));
      assert.ok(compatSections[GUIDELINES_SECTION_KEY].includes("ask the user"));
      const compatPrompt = systemPromptModule.buildSystemPrompt(compatOptions);
      assert.ok(compatPrompt.startsWith(baselinePrompt), `${label} compat prompt must be additive`);
      assert.ok(compatPrompt.includes(`<${GUIDELINES_SECTION_KEY}>`));
      assert.ok(compatPrompt.includes("<addendum>"));
      assert.ok(compatPrompt.includes("<project_context>"));
      assert.ok(compatPrompt.includes("<skills>"));

      for (const forced of ["", "EXTERNAL FORCED PROMPT"]) {
        const forcedOptions = systemPromptModule.normalizeBuildSystemPromptOptions({
          ...makePromptInput(dir),
          forceSystemPrompt: forced,
        });
        const forcedSnapshot = structuredClone(forcedOptions);
        const forcedResult = await before({ systemPromptOptions: forcedOptions }, ctx);
        assert.equal(forcedResult, undefined, label);
        assert.deepEqual(forcedOptions, forcedSnapshot, `${label} must not mutate forceSystemPrompt options`);
        assert.equal(systemPromptModule.buildSystemPrompt(forcedOptions), forced, label);
      }
      const command = mock.commands.get("oppi");
      assert.ok(command);
      await command.handler("status", ctx);
      const detectedStatus = notices.at(-1)?.message ?? "";
      assert.match(detectedStatus, /forceSystemPrompt=detected/);
      assert.match(detectedStatus, /外部强制 systemPrompt/);

      const cleanOptions = systemPromptModule.normalizeBuildSystemPromptOptions(makePromptInput(dir));
      await before({ systemPromptOptions: cleanOptions }, ctx);
      await command.handler("status", ctx);
      assert.match(notices.at(-1)?.message ?? "", /forceSystemPrompt=none/);

      await command.handler("prompt minimal", ctx);
      const minimalOptions = systemPromptModule.normalizeBuildSystemPromptOptions(makePromptInput(dir));
      const minimalSnapshot = structuredClone(minimalOptions);
      const minimalResult = await before({ systemPromptOptions: minimalOptions }, ctx);
      assert.equal(minimalResult, undefined, label);
      assert.deepEqual(minimalOptions.appendSystemPrompt, minimalSnapshot.appendSystemPrompt);
      assert.deepEqual(minimalOptions.contextFiles, minimalSnapshot.contextFiles);
      assert.deepEqual(minimalOptions.skills, minimalSnapshot.skills);
      const minimalSections = systemPromptModule.buildSystemPromptSections(minimalOptions);
      assert.equal(minimalSections.addendum, baselineSections.addendum);
      assert.equal(minimalSections.project_context, baselineSections.project_context);
      assert.equal(minimalSections.skills, baselineSections.skills);
      assert.equal(minimalSections.cwd, baselineSections.cwd);
      assert.ok(!minimalSections[GUIDELINES_SECTION_KEY]);
      assert.match(minimalSections[TOOLS_SECTION_KEY] ?? "", new RegExp(`^<${TOOLS_SECTION_KEY}>\\n`));
      for (const name of ["read", "bash", "edit", "write", "pi_lens_search", "mcp__docs__lookup"]) {
        assert.ok(minimalSections[TOOLS_SECTION_KEY].includes(name), `${label} minimal missing tool ${name}`);
      }
      assert.equal(minimalSections[TOOLS_SECTION_KEY].includes("unlisted_tool"), false);
      const minimalPrompt = systemPromptModule.buildSystemPrompt(minimalOptions);
      assert.ok(minimalPrompt.includes("<addendum>"));
      assert.ok(minimalPrompt.includes("<project_context>"));
      assert.ok(minimalPrompt.includes("<skills>"));
      assert.ok(minimalPrompt.includes(`<${TOOLS_SECTION_KEY}>`));

      const customOptions = systemPromptModule.normalizeBuildSystemPromptOptions({
        ...makePromptInput(dir),
        customPrompt: "CUSTOM SYSTEM PREFIX",
      });
      await before({ systemPromptOptions: customOptions }, ctx);
      assert.ok(String(customOptions.customPrompt).startsWith("CUSTOM SYSTEM PREFIX"));
      assert.ok(String(customOptions.customPrompt).includes("Verify changes against real commands"));
      assert.ok(systemPromptModule.buildSystemPrompt(customOptions).includes("CUSTOM SYSTEM PREFIX"));
    }
  } finally {
    removeTempDir(dir);
  }
});

test("PoC 3: real session JSONL persists branch state, restores on restart, and off mode delegates to native tools", { skip: PI_BIN ? false : "pi CLI not available in this environment" }, async () => {
  const dir = makeTempDir("pi-oppi-poc3-");
  const home = join(dir, "home");
  const agentDir = join(dir, "agent");
  const sessionDir = join(dir, "sessions");
  const workDir = join(dir, "work");
  for (const path of [home, agentDir, sessionDir, workDir]) mkdirSync(path, { recursive: true });
  const sessionFile = join(sessionDir, "session.jsonl");
  writeFileSync(sessionFile, "");
  try {
    let rpc = spawnRpc({ home, agentDir, sessionDir, workDir, entries: [SINGLE_FILE], sessionFile, extraArgs: ["--no-extensions"] });
    try {
      for (const message of ["/oppi off", "/oppi prompt minimal"]) {
        const response = await rpc.send({ type: "prompt", message });
        assert.equal(response.success, true);
        assert.equal(response.data?.disposition, "handled");
      }
      assert.equal(rpc.records.filter((record) => record.type === "extension_error").length, 0);
      assert.equal(await rpc.close(), 0);
      rpc = undefined as any;
    } finally {
      if (rpc) await rpc.close();
    }

    const lines = readFileSync(sessionFile, "utf8").trim().split("\n").map((line: string) => JSON.parse(line));
    assert.equal(lines[0].type, "session");
    const stateEntries = lines.filter((entry: any) => entry.type === "custom" && entry.customType === BRANCH_STATE_ENTRY_TYPE);
    assert.equal(stateEntries.length, 2);
    assert.equal(stateEntries[0].data.schemaVersion, BRANCH_STATE_SCHEMA_VERSION);
    assert.equal(stateEntries[0].data.enabled, false);
    assert.equal(stateEntries[0].data.promptMode, "compat");
    assert.equal(stateEntries[1].data.enabled, false);
    assert.equal(stateEntries[1].data.promptMode, "minimal");
    assert.equal(typeof stateEntries[1].data.updatedAt, "string");

    rpc = spawnRpc({ home, agentDir, sessionDir, workDir, entries: [SINGLE_FILE], sessionFile, extraArgs: ["--no-extensions"] });
    try {
      const status = await rpc.send({ type: "prompt", message: "/oppi status" });
      assert.equal(status.success, true);
      assert.equal(status.data?.disposition, "handled");
      await waitForNotify(
        rpc,
        (text) => text.includes("enabled=off, promptMode=minimal"),
        "restart branch state status",
        5000,
      );
      assert.equal(rpc.records.filter((record) => record.type === "extension_error").length, 0);
      assert.equal(await rpc.close(), 0);
      rpc = undefined as any;
    } finally {
      if (rpc) await rpc.close();
    }

    const outputDir = join(dir, "output");
    const mock = loadEntry(singleFileModule, {
      PI_OPPI_OUTPUT_DIR: outputDir,
      PI_OPPI_MAX_OUTPUT_CHARS: "200",
    });
    const { ctx, notices } = makeMockCtx({ cwd: dir });
    const command = mock.commands.get("oppi");
    assert.ok(command);
    await command.handler("off", ctx);
    assert.match(notices.at(-1)?.message ?? "", /enabled=off/);
    assert.equal(mock.appends.at(-1)?.customType, BRANCH_STATE_ENTRY_TYPE);
    assert.equal(mock.appends.at(-1)?.data.enabled, false);

    const rows = Array.from({ length: 400 }, (_, index) => `row-${String(index + 1).padStart(3, "0")}-payload-text`);
    writeFileSync(join(dir, "rows.txt"), rows.join("\n") + "\n");
    const bash = mock.tools.get("bash");
    const bashParams = bash.prepareArguments({ command: "cat rows.txt" });
    const bashOff = await bash.execute("off-bash", bashParams, undefined, undefined, ctx);
    const bashOffText = readAllText(bashOff);
    assert.ok(bashOffText.includes("row-400-payload-text"));
    assert.equal(bashOffText.includes("Output truncated"), false);
    assert.equal(bashOff.details, undefined);

    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const pngPath = join(dir, "pixel.png");
    writeFileSync(pngPath, png);
    const read = mock.tools.get("read");
    const readOff = await read.execute("off-read", read.prepareArguments({ path: pngPath }), undefined, undefined, ctx);
    assert.ok(readAllText(readOff).startsWith("Read image file ["), readAllText(readOff));

    writeFileSync(join(dir, "edit-off.txt"), "hello world\n");
    const edit = mock.tools.get("edit");
    const editOff = await edit.execute(
      "off-edit",
      edit.prepareArguments({ path: "edit-off.txt", edits: [{ oldText: "world", newText: "there" }] }),
      undefined,
      undefined,
      ctx,
    );
    assert.match(readAllText(editOff), /^Successfully replaced 1 block\(s\) in edit-off\.txt\./);
    assert.ok(editOff.details && typeof editOff.details.diff === "string");

    const write = mock.tools.get("write");
    const writeOff = await write.execute(
      "off-write",
      write.prepareArguments({ path: "write-off.txt", content: "abc\ndef\n" }),
      undefined,
      undefined,
      ctx,
    );
    assert.match(readAllText(writeOff), /^Successfully wrote to write-off\.txt/);

    await command.handler("on", ctx);
    const bashOn = await bash.execute("on-bash", bashParams, undefined, undefined, ctx);
    assert.ok(readAllText(bashOn).includes("Output truncated"));
    assert.equal(bashOn.structuredContent.truncated, true);
    const readOn = await read.execute("on-read", read.prepareArguments({ path: pngPath }), undefined, undefined, ctx);
    assert.ok(readAllText(readOn).startsWith(`Image ${pngPath} [`), readAllText(readOn));
    writeFileSync(join(dir, "edit-on.txt"), "hello world\n");
    const editOn = await edit.execute(
      "on-edit",
      edit.prepareArguments({ path: "edit-on.txt", edits: [{ oldText: "world", newText: "there" }] }),
      undefined,
      undefined,
      ctx,
    );
    assert.match(readAllText(editOn), /^Edited edit-on\.txt \(1 replacement\)/);
    const writeOn = await write.execute(
      "on-write",
      write.prepareArguments({ path: "write-on.txt", content: "abc\ndef\n" }),
      undefined,
      undefined,
      ctx,
    );
    assert.match(readAllText(writeOn), /^Wrote write-on\.txt \(3 lines, 8 bytes\)/);

    const sessionTree = firstHook(mock, "session_tree");
    const branchEntries = [
      {
        type: "custom",
        customType: BRANCH_STATE_ENTRY_TYPE,
        data: { schemaVersion: 1, enabled: false, promptMode: "minimal", updatedAt: "2026-01-01T00:00:00.000Z" },
      },
      {
        type: "custom",
        customType: BRANCH_STATE_ENTRY_TYPE,
        data: { schemaVersion: 1, enabled: true, promptMode: "compat", updatedAt: "2026-01-02T00:00:00.000Z" },
      },
    ];
    await sessionTree({}, { sessionManager: { getBranch: () => branchEntries } });
    await command.handler("status", ctx);
    assert.match(notices.at(-1)?.message ?? "", /enabled=on, promptMode=compat/);
  } finally {
    removeTempDir(dir);
  }
});

test("real --session, --resume, and --fork restore /oppi branch state across Pi 1.10 processes", { timeout: 60000, skip: PI_BIN ? false : "pi CLI not available in this environment" }, async () => {
  const dir = makeTempDir("pi-oppi-session-modes-");
  const home = join(dir, "home");
  const agentDir = join(dir, "agent");
  const sessionDir = join(dir, "sessions");
  const workDir = join(dir, "work");
  const forkWorkDir = join(dir, "fork-work");
  for (const path of [home, agentDir, sessionDir, workDir, forkWorkDir]) mkdirSync(path, { recursive: true });
  const sessionFile = join(sessionDir, "orca-state.jsonl");
  writeFileSync(sessionFile, "");
  try {
    let rpc = spawnRpc({
      home,
      agentDir,
      sessionDir,
      workDir,
      entries: [SINGLE_FILE],
      sessionFile,
      extraArgs: ["--no-extensions", "--no-context-files"],
    });
    try {
      for (const message of ["/oppi off", "/oppi prompt minimal"]) {
        const response = await rpc.send({ type: "prompt", message });
        assert.equal(response.success, true);
        assert.equal(response.data?.disposition, "handled");
      }
      assert.equal(rpc.records.filter((record) => record.type === "extension_error").length, 0);
      assert.equal(await rpc.close(), 0);
      rpc = undefined as any;
    } finally {
      if (rpc) await rpc.close();
    }
    const persisted = readFileSync(sessionFile, "utf8").trim().split("\n").map((line: string) => JSON.parse(line));
    assert.equal(persisted[0].type, "session");
    const stateEntries = persisted.filter((entry: any) => entry.type === "custom" && entry.customType === BRANCH_STATE_ENTRY_TYPE);
    assert.equal(stateEntries.length, 2);
    assert.equal(stateEntries[1].data.enabled, false);
    assert.equal(stateEntries[1].data.promptMode, "minimal");

    rpc = spawnRpc({
      home,
      agentDir,
      sessionDir,
      workDir,
      entries: [SINGLE_FILE],
      sessionFile,
      extraArgs: ["--no-extensions", "--no-context-files"],
    });
    try {
      const response = await rpc.send({ type: "prompt", message: "/oppi status" });
      assert.equal(response.success, true);
      assert.equal(response.data?.disposition, "handled");
      await waitFor(() => rpc!.notifyMessages().some((text) => text.includes("enabled=off, promptMode=minimal")), 4000);
      assert.ok(rpc.notifyMessages().some((text) => text.includes("enabled=off, promptMode=minimal")));
      assert.equal(rpc.records.filter((record) => record.type === "extension_error").length, 0);
      assert.equal(await rpc.close(), 0);
      rpc = undefined as any;
    } finally {
      if (rpc) await rpc.close();
    }

    const ptyEnv = createIsolatedEnv(home, { TERM: "xterm-256color", COLUMNS: "120", LINES: "30" });
    const pty = spawnScriptedPty(
      [
        PI_BIN,
        "--agent-dir",
        agentDir,
        "--session-dir",
        sessionDir,
        "--resume",
        "--no-extensions",
        "--no-context-files",
        "-e",
        SINGLE_FILE,
      ],
      { cwd: workDir, env: ptyEnv },
    );
    try {
      await waitForOutput(
        () => pty.output(),
        (plain) => /Resume Session/.test(plain) && /\(no messages\)/.test(plain) && /ctrl\+p path/.test(plain),
        20000,
      );
      pty.write("\r");
      await waitForOutput(
        () => pty.output(),
        (plain) => /\[Extensions\][\s\S]*pi-oppi-compat\.ts/.test(plain) && /escape interrupt/.test(plain),
        15000,
      );
      pty.write("/oppi status");
      await waitForOutput(
        () => pty.output(),
        (plain) => plain.includes("/oppi status"),
        5000,
      );
      pty.write("\r");
      const plain = await waitForOutput(
        () => pty.output(),
        (text) => /pi-oppi-compat: enabled=off, promptMode=minimal/.test(text),
        15000,
      );
      assert.match(plain, /pi-oppi-compat: enabled=off, promptMode=minimal/);
    } finally {
      await pty.close();
    }

    const sourceBeforeFork = readFileSync(sessionFile, "utf8");
    rpc = spawnRpc({
      home,
      agentDir,
      sessionDir,
      workDir: forkWorkDir,
      entries: [SINGLE_FILE],
      extraArgs: ["--fork", sessionFile, "--no-extensions", "--no-context-files"],
    });
    try {
      const response = await rpc.send({ type: "prompt", message: "/oppi status" });
      assert.equal(response.success, true);
      assert.equal(response.data?.disposition, "handled");
      await waitFor(() => rpc!.notifyMessages().some((text) => text.includes("enabled=off, promptMode=minimal")), 4000);
      assert.ok(rpc.notifyMessages().some((text) => text.includes("enabled=off, promptMode=minimal")));
      assert.equal(rpc.records.filter((record) => record.type === "extension_error").length, 0);
      assert.equal(await rpc.close(), 0);
      rpc = undefined as any;
    } finally {
      if (rpc) await rpc.close();
    }
    assert.equal(readFileSync(sessionFile, "utf8"), sourceBeforeFork, "--fork must not modify the source session");
    const forkFiles = readdirSync(sessionDir).filter((name: string) => name.endsWith(".jsonl") && name !== "orca-state.jsonl");
    assert.equal(forkFiles.length, 1, `expected one forked session file, got ${forkFiles.join(",")}`);
    const forkLines = readFileSync(join(sessionDir, forkFiles[0]!), "utf8").trim().split("\n").map((line: string) => JSON.parse(line));
    assert.equal(forkLines[0].type, "session");
    assert.equal(forkLines[0].parentSession, resolve(sessionFile));
    assert.equal(forkLines[0].cwd, resolve(forkWorkDir));
    const forkStates = forkLines.filter((entry: any) => entry.type === "custom" && entry.customType === BRANCH_STATE_ENTRY_TYPE);
    assert.equal(forkStates.length, 2);
    assert.equal(forkStates[1].data.enabled, false);
    assert.equal(forkStates[1].data.promptMode, "minimal");
  } finally {
    removeTempDir(dir);
  }
});

test("PoC 4: single-file enhanced bash streams updates, preserves timeout background, aborts groups, and bounds logs", async () => {
  const dir = makeTempDir("pi-oppi-poc4-");
  const outputDir = join(dir, "output");
  const mock = loadEntry(singleFileModule, {
    PI_OPPI_OUTPUT_DIR: outputDir,
    PI_OPPI_MAX_OUTPUT_CHARS: "500",
    PI_OPPI_MAX_LOG_FILES: "1",
    PI_OPPI_MAX_LOG_BYTES: String(5 * 1024 * 1024),
  });
  const { ctx, notices } = makeMockCtx({ cwd: dir });
  const bash = mock.tools.get("bash");
  const command = mock.commands.get("oppi");
  const shutdown = firstHook(mock, "session_shutdown");
  const pidsToKill: number[] = [];
  try {
    const ok = await bash.execute(
      "bash-ok",
      bash.prepareArguments({ command: "printf 'alpha\\n'; printf 'omega\\n' >&2" }),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(ok.isError, undefined);
    assert.equal(readAllText(ok), "alpha\nomega\n");
    assert.equal(ok.details, undefined);
    assert.equal(ok.structuredContent.exit_code, 0);
    assert.equal(ok.structuredContent.truncated, false);
    assert.equal(typeof ok.structuredContent.wall_time_seconds, "number");

    const fail = await bash.execute(
      "bash-fail",
      bash.prepareArguments({ command: "echo boom; exit 3" }),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(fail.isError, true);
    assert.equal(fail.structuredContent.exit_code, 3);
    assert.match(readAllText(fail), /boom/);
    assert.match(readAllText(fail), /exited with code 3/);

    const updates: any[] = [];
    const streamed = await bash.execute(
      "bash-stream",
      bash.prepareArguments({ command: "for i in 1 2 3 4 5 6; do echo tick-$i; sleep 0.15; done" }),
      undefined,
      (update: any) => updates.push(update),
      ctx,
    );
    assert.match(readAllText(streamed), /tick-6/);
    assert.ok(updates.length >= 3, `expected >=3 updates, got ${updates.length}`);
    assert.deepEqual(updates[0], { content: [], details: undefined });
    assert.ok(updates.some((update) => update.content?.[0]?.text?.includes("tick-")));
    assert.equal(readdirSync(outputDir).some((name: string) => name.endsWith(".run.log")), false);

    const bgPidFile = join(dir, "bg.pid");
    const shellPidFile = join(dir, "shell.pid");
    let timeoutError: Error | undefined;
    try {
      await bash.execute(
        "bash-timeout",
        bash.prepareArguments({
          command: `nohup sleep 30 >/dev/null 2>&1 & echo $! > '${bgPidFile}'; echo $$ > '${shellPidFile}'; sleep 30`,
          timeout: 1,
        }),
        undefined,
        undefined,
        ctx,
      );
    } catch (error) {
      timeoutError = error as Error;
    }
    assert.ok(timeoutError, "timeout must throw instead of returning an isError result");
    assert.match(timeoutError!.message, /Command timed out after 1 seconds/);
    assert.match(timeoutError!.message, /Background processes preserved/);
    assert.match(timeoutError!.message, /output log: .*pi-oppi-compat-.*\.full\.log/);
    const bgPid = Number(readFileSync(bgPidFile, "utf8").trim());
    const shellPid = Number(readFileSync(shellPidFile, "utf8").trim());
    pidsToKill.push(bgPid, shellPid);
    assert.ok(bgPid > 0 && shellPid > 0);
    assert.equal(await waitFor(() => !isAlive(shellPid), 2000), true, "foreground shell should be terminated");
    assert.equal(isAlive(bgPid), true, "SIGINT-ignoring background process should survive timeout");
    await command.handler("status", ctx);
    assert.match(notices.at(-1)?.message ?? "", /trackedProcesses=1/);
    await shutdown({}, ctx);
    assert.equal(await waitFor(() => !isAlive(bgPid), 3000), true, "session_shutdown must clean tracked background process");
    await command.handler("status", ctx);
    assert.match(notices.at(-1)?.message ?? "", /trackedProcesses=0/);

    const abortShellPidFile = join(dir, "abort-shell.pid");
    const abortBgPidFile = join(dir, "abort-bg.pid");
    const controller = new AbortController();
    const abortedPromise = bash.execute(
      "bash-abort",
      bash.prepareArguments({
        command: `echo $$ > '${abortShellPidFile}'; sleep 30 & echo $! > '${abortBgPidFile}'; wait`,
      }),
      controller.signal,
      undefined,
      ctx,
    );
    assert.equal(await waitFor(() => existsSync(abortShellPidFile) && existsSync(abortBgPidFile), 3000), true);
    const abortShellPid = Number(readFileSync(abortShellPidFile, "utf8").trim());
    const abortBgPid = Number(readFileSync(abortBgPidFile, "utf8").trim());
    pidsToKill.push(abortShellPid, abortBgPid);
    controller.abort();
    await assert.rejects(abortedPromise, /Command aborted/);
    assert.equal(await waitFor(() => !isAlive(abortShellPid) && !isAlive(abortBgPid), 2000), true, "abort must kill the whole process group");
    await command.handler("status", ctx);
    assert.match(notices.at(-1)?.message ?? "", /trackedProcesses=0/);

    const large1 = await bash.execute(
      "bash-large-1",
      bash.prepareArguments({ command: "head -c 2200000 /dev/zero | tr '\\0' 'x'" }),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(large1.structuredContent.truncated, true);
    assert.equal(large1.details.truncation.truncated, true);
    assert.ok(large1.details.truncation.content.length <= 500);
    assert.ok(large1.details.truncation.totalBytes >= 2200000);
    assert.ok(readAllText(large1).length < 2000);
    assert.match(readAllText(large1), /Output truncated/);
    assert.equal(large1.structuredContent.output, large1.details.truncation.content);
    assert.doesNotMatch(large1.structuredContent.output, /Output truncated/);
    const fullPath1 = large1.structuredContent.full_output_path;
    assert.ok(typeof fullPath1 === "string" && fullPath1.endsWith(".full.log"));
    assert.equal(statSync(fullPath1).size, 2200000);
    assert.equal(statSync(outputDir).mode & 0o777, 0o700);
    assert.equal(statSync(fullPath1).mode & 0o777, 0o600);

    const large2 = await bash.execute(
      "bash-large-2",
      bash.prepareArguments({ command: "head -c 2100000 /dev/zero | tr '\\0' 'y'" }),
      undefined,
      undefined,
      ctx,
    );
    const fullPath2 = large2.structuredContent.full_output_path;
    assert.ok(typeof fullPath2 === "string" && fullPath2.endsWith(".full.log"));
    assert.equal(existsSync(fullPath1), false, "maxLogFiles=1 should prune the older full log");
    assert.equal(existsSync(fullPath2), true);
    assert.equal(statSync(fullPath2).size, 2100000);
    assert.equal(readdirSync(outputDir).filter((name: string) => name.endsWith(".full.log")).length, 1);
    assert.equal(readdirSync(outputDir).filter((name: string) => name.endsWith(".run.log")).length, 0);
  } finally {
    await shutdown({}, ctx).catch(() => {});
    for (const pid of pidsToKill) {
      if (!pid || !isAlive(pid)) continue;
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
        }
      }
    }
    removeTempDir(dir);
  }
});

test("PoC 5: single-file extension coexists with real pi-lens 4.6.2 and local packages without --no-lens", { skip: !PI_LENS_ENTRY ? "pi-lens not installed in this environment" : !PI_BIN ? "pi CLI not available in this environment" : false }, async () => {
  assert.ok(PI_LENS_ENTRY, "missing pi-lens entry");
  for (const packagePath of THIRD_PARTY_PACKAGES) assert.equal(existsSync(packagePath), true, `missing ${packagePath}`);
  const dir = makeTempDir("pi-oppi-poc5-");
  const home = join(dir, "home");
  const agentDir = join(dir, "agent");
  const sessionDir = join(dir, "sessions");
  const workDir = join(dir, "work");
  for (const path of [home, agentDir, sessionDir, workDir]) mkdirSync(path, { recursive: true });
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: THIRD_PARTY_PACKAGES }, null, 2));
  try {
    const rpc = spawnRpc({
      home,
      agentDir,
      sessionDir,
      workDir,
      entries: [SINGLE_FILE],
      noSession: true,
      extraArgs: [
        "--no-mcp",
        "--no-lsp",
        "--no-opengrep",
        "--no-ast-grep",
        "--no-knip",
        "--no-jscpd",
        "--no-madge",
        "--no-gitleaks",
        "--no-govulncheck",
        "--no-dead-code",
        "--no-complexity",
        "--no-tests",
        "--no-autoformat",
        "--no-autofix",
        "--no-zizmor",
        "--no-typos",
      ],
    });
    try {
      const commandsResponse = await rpc.send({ type: "get_commands" });
      assert.equal(commandsResponse.success, true);
      const commands = commandsResponse.data.commands as Array<{ name: string; source: string }>;
      const names = commands.map((command) => command.name);
      for (const name of ["oppi", "lens-toggle", "context", "diff", "view"]) {
        assert.ok(names.includes(name), `get_commands missing ${name}: ${names.join(",")}`);
      }
      assert.ok(
        commands.some((command) => command.source === "skill" && command.name.includes("modern-web-guidance")),
        `missing modern-web-guidance skill command: ${names.join(",")}`,
      );
      const status = await rpc.send({ type: "prompt", message: "/oppi status" });
      assert.equal(status.success, true);
      assert.equal(status.data?.disposition, "handled");
      await waitForNotify(
        rpc,
        (text) => text.includes("pi-oppi-compat: enabled=on"),
        "cohosted /oppi status",
        5000,
      );
      const extensionErrors = rpc.records.filter((record) => record.type === "extension_error");
      assert.equal(extensionErrors.length, 0, JSON.stringify(extensionErrors));
      assert.equal(/Failed to load extension|Cannot find module|SyntaxError|Unknown option/.test(rpc.stderr()), false, rpc.stderr().slice(0, 1500));
      assert.equal(rpc.records.some((record) => record.type === "extension_ui_request" && record.method === "notify" && /pi-lens disabled/.test(String(record.message ?? ""))), false);
      assert.equal(await rpc.close(), 0);
    } finally {
      await rpc.close();
    }

    const outputDir = join(dir, "output");
    const mock = loadEntry(singleFileModule, {
      PI_OPPI_OUTPUT_DIR: outputDir,
      PI_OPPI_MAX_OUTPUT_CHARS: "260",
    });
    const { ctx } = makeMockCtx({ cwd: workDir });
    const lines = Array.from({ length: 100 }, (_, index) => {
      const number = String(index + 1).padStart(3, "0");
      return `const value${number} = ${index + 1};`;
    });
    const linesPath = join(workDir, "lines.txt");
    writeFileSync(linesPath, lines.join("\n") + "\n");

    const bash = mock.tools.get("bash");
    const bashResult = await bash.execute(
      "poc5-bash",
      bash.prepareArguments({ command: "cat lines.txt" }),
      undefined,
      undefined,
      ctx,
    );
    assert.equal(bashResult.structuredContent.truncated, true);
    const truncation = bashResult.details?.truncation;
    assert.ok(truncation, "bash details.truncation missing");
    assert.equal(truncation.truncated, true);
    assert.equal(truncation.truncatedBy, "bytes");
    assert.equal(truncation.totalLines, 100);
    const truncatedText = String(truncation.content ?? "");
    assert.equal(truncatedText.includes("omitted"), false, "file viewing must stay contiguous tail-only");
    assert.ok(truncatedText.trimEnd().endsWith("const value100 = 100;"));
    assert.equal(truncatedText.includes("value001"), false);
    const actualLines = truncatedText.replace(/\n$/, "").split("\n").length;
    assert.equal(truncation.outputLines, actualLines);
    assert.ok(truncation.outputLines < 100 && truncation.outputLines > 0);
    const fullLogPath = bashResult.structuredContent.full_output_path;
    assert.ok(typeof fullLogPath === "string" && fullLogPath.endsWith(".full.log"));
    assert.equal(readFileSync(fullLogPath, "utf8").split("\n").filter((line: string) => line.length > 0).length, 100);

    const edit = mock.tools.get("edit");
    const editResult = await edit.execute(
      "poc5-edit",
      edit.prepareArguments({
        path: "lines.txt",
        edits: [{ oldText: lines[49], newText: "const value050 = 9999;" }],
      }),
      undefined,
      undefined,
      ctx,
    );
    const editText = readAllText(editResult);
    assert.match(editText, /^Edited lines\.txt \(1 replacement\)\n/);
    assert.ok(editResult.details && typeof editResult.details.diff === "string");
    assert.equal(typeof editResult.details.patch, "string");
    assert.equal(typeof editResult.details.firstChangedLine, "number");
    const diffLines = editResult.details.diff.split("\n");
    assert.ok(diffLines.some((line: string) => /^[+-]\s*(\d+)\s/.test(line)), editResult.details.diff);
    assert.ok(diffLines.some((line: string) => /^[+-]\s*50\s/.test(line)), editResult.details.diff);
    assert.ok(editText.includes("value050 = 9999"));
    assert.match(readFileSync(linesPath, "utf8"), /const value050 = 9999;/);

    const failedOld = "const value070 = zzz;";
    await assert.rejects(
      edit.execute(
        "poc5-edit-fail",
        edit.prepareArguments({ path: "lines.txt", edits: [{ oldText: failedOld, newText: "x" }] }),
        undefined,
        undefined,
        ctx,
      ),
      (error: any) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Closest match near line 70: const value070 = 70;/);
        assert.match(error.message, /closestMatch/);
        assert.equal((error as Error & { closestMatch?: { lineNumber?: number } }).closestMatch?.lineNumber, 70);
        return true;
      },
    );
  } finally {
    removeTempDir(dir);
  }
});

test("Orca startup semantics: real Pi 1.10 loads --append-system-prompt, --skill, AGENTS.md, and multiple -e extensions", { timeout: 45000, skip: PI_BIN ? false : "pi CLI not available in this environment" }, async () => {
  const dir = makeTempDir("pi-oppi-orca-startup-");
  const home = join(dir, "home");
  const agentDir = join(dir, "agent");
  const sessionDir = join(dir, "sessions");
  const workDir = join(dir, "work");
  const skillDir = join(dir, "skills", "orca-temp-skill");
  for (const path of [home, agentDir, sessionDir, workDir, skillDir]) mkdirSync(path, { recursive: true });
  writeFileSync(join(workDir, "AGENTS.md"), "Project rule: preserve git history.\nORCA_AGENTS_MARKER\n");
  writeFileSync(
    join(skillDir, "SKILL.md"),
    "---\nname: orca-temp-skill\ndescription: Temporary Orca skill for startup verification\n---\n# Orca Temp Skill\nUse this skill when verifying CLI skill loading.\n",
  );
  let rpc: RpcSession | undefined;
  try {
    rpc = spawnRpc({
      home,
      agentDir,
      sessionDir,
      workDir,
      entries: [SINGLE_FILE, FAUX_PROVIDER_EXTENSION, COMPANION_EXTENSION],
      noSession: true,
      extraArgs: [
        "--no-extensions",
        "--append-system-prompt",
        "ORCA ACP ADDENDUM: keep repository history intact.",
        "--skill",
        skillDir,
        "--provider",
        "faux",
        "--model",
        "faux-1",
      ],
    });
    const commandsResponse = await rpc.send({ type: "get_commands" });
    assert.equal(commandsResponse.success, true);
    const commands = commandsResponse.data.commands as Array<{ name: string; source: string }>;
    const names = commands.map((command) => command.name);
    for (const name of ["oppi", "mock-provider", "companion", "skill:orca-temp-skill"]) {
      assert.ok(names.includes(name), `missing startup command ${name}: ${names.join(",")}`);
    }
    assert.equal(commands.find((command) => command.name === "oppi")?.source, "extension");
    assert.equal(commands.find((command) => command.name === "companion")?.source, "extension");
    assert.equal(commands.find((command) => command.name === "skill:orca-temp-skill")?.source, "skill");
    const prompt = await rpc.send({ type: "prompt", message: "hello from Orca ACP startup probe" });
    assert.equal(prompt.success, true, JSON.stringify(prompt));
    assert.equal(prompt.data?.disposition, "started");
    await rpc.waitForRecord((record) => record.type === "agent_end", 15000);
    const messagesResponse = await rpc.send({ type: "get_messages" });
    const messages = messagesResponse.data.messages as any[];
    const system = messages.find((message) => message.role === "system" && message.sections);
    assert.ok(system, `missing structured system message: ${JSON.stringify(messages.map((message) => message.role))}`);
    assert.match(system.sections.addendum, /ORCA ACP ADDENDUM: keep repository history intact\./);
    assert.match(system.sections.project_context, /ORCA_AGENTS_MARKER/);
    assert.match(system.sections.project_context, /AGENTS\.md/);
    assert.match(system.sections.skills, /orca-temp-skill/);
    assert.match(system.sections[GUIDELINES_SECTION_KEY], /Verify changes against real commands/);
    assert.match(system.sections[GUIDELINES_SECTION_KEY], /ask the user/);
    assert.ok(JSON.stringify(system.toolsAdded ?? []).includes("companion_probe"));
    const assistantText = messages
      .filter((message) => message.role === "assistant")
      .flatMap((message) => message.content ?? [])
      .map((block: any) => block.text ?? "")
      .join("");
    assert.match(assistantText, /ORCA_STARTUP_OK/);
    assert.equal(rpc.records.filter((record) => record.type === "extension_error").length, 0);
    assert.equal(/Failed to load extension|Cannot find module|SyntaxError|Unknown option/.test(rpc.stderr()), false, rpc.stderr().slice(0, 1000));
    assert.equal(await rpc.close(), 0);
    rpc = undefined;
  } finally {
    if (rpc) await rpc.close();
    removeTempDir(dir);
  }
});

test("real Pi 1.10 extension runtime co-hosts pi-lens 4.6.2 with compat and enforces read-guard coverage exactly", { timeout: 120000, skip: !PI_LENS_ENTRY ? "pi-lens not installed in this environment" : !PI_PACKAGE_AVAILABLE || !PI_AI_AVAILABLE ? "pi CLI not available in this environment" : false }, async () => {
  assert.ok(PI_LENS_ENTRY, "missing pi-lens entry");
  assert.ok(PI_INDEX, "missing @earendil-works/pi-coding-agent entry");
  assert.ok(PI_AI_INDEX, "missing @earendil-works/pi-ai entry");
  for (const path of [PI_LENS_ENTRY, PI_AI_INDEX, COHOSTED_HARNESS]) assert.equal(existsSync(path), true, `missing ${path}`);
  const dir = makeTempDir("pi-oppi-cohosted-");
  const resultPath = join(dir, "result.json");
  try {
    const env = createIsolatedEnv(join(dir, "home"), {
      PI_OPPI_MAX_OUTPUT_CHARS: "260",
      HARNESS_PI_INDEX: PI_INDEX,
      HARNESS_PI_AI_INDEX: PI_AI_INDEX,
    });
    const run = await runChild(process.execPath, [COHOSTED_HARNESS, dir, SINGLE_FILE, PI_LENS_ENTRY, resultPath], {
      cwd: dir,
      env,
      timeoutMs: 90000,
    });
    assert.equal(run.code, 0, `cohosted harness failed: ${run.stderr}\n${run.stdout}`);
    assert.equal(existsSync(resultPath), true);
    const result = JSON.parse(readFileSync(resultPath, "utf8"));
    assert.equal(result.fatal, null, JSON.stringify(result.fatal));
    assert.deepEqual(result.extensionLoadErrors, []);
    assert.deepEqual(result.bindErrors, []);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.modelAvailable, true);
    assert.ok(result.extensionPaths.some((path: string) => path.includes("pi-oppi-compat.ts")), JSON.stringify(result.extensionPaths));
    assert.ok(result.extensionPaths.some((path: string) => path.includes("pi-lens")), JSON.stringify(result.extensionPaths));

    const trunc = result.bash.truncation;
    assert.ok(trunc, "bash result missing truncation details");
    assert.equal(result.bash.isError, false);
    assert.equal(trunc.truncated, true);
    assert.equal(trunc.truncatedBy, "bytes");
    assert.equal(trunc.totalLines, 100);
    assert.equal(trunc.outputLines, 9);
    assert.equal(trunc.content.includes("omitted"), false);
    const shown = trunc.content.replace(/\n$/, "").split("\n");
    assert.equal(shown.length, trunc.outputLines);
    assert.equal(shown[0], "export const value092 = 92;");
    assert.equal(shown.at(-1), "export const value100 = 100;");
    assert.equal(result.bash.fullOutputExists, true);
    assert.equal(result.bash.fullOutputLines, 100);

    assert.equal(result.boundaryEdit.isError, true, "edit just outside displayed tail must be blocked");
    assert.match(result.boundaryEdit.text, /Edit outside read range/);
    assert.match(result.boundaryEdit.text, /lines 92-100/);
    assert.match(result.boundaryEdit.text, /touches lines 88-88/);
    assert.equal(result.files.blockedBoundaryApplied, false);

    assert.equal(result.unreadEdit.isError, true, "edit to an unread file must be blocked");
    assert.match(result.unreadEdit.text, /Edit without read/);
    assert.match(result.unreadEdit.text, /have not read/);
    assert.equal(result.files.unreadApplied, false);

    assert.equal(result.firstShownEdit.isError, false, result.firstShownEdit.text);
    assert.match(result.firstShownEdit.text, /^Edited lines\.ts \(1 replacement\)/);
    assert.equal(result.firstShownEdit.hasDiff, true);
    assert.equal(result.firstShownEdit.hasPatch, true);
    assert.equal(result.firstShownEdit.firstChangedLine, 92);
    assert.equal(result.files.firstShownApplied, true);

    assert.equal(result.tailEdit.isError, false, result.tailEdit.text);
    assert.match(result.tailEdit.text, /^Edited lines\.ts \(1 replacement\)/);
    assert.equal(result.tailEdit.hasDiff, true);
    assert.equal(result.files.tailApplied, true);

    assert.ok(Array.isArray(result.readGuardLog));
    const blockedLog = result.readGuardLog.find((entry: any) => entry.event === "edit_blocked" && entry.filePath?.endsWith("lines.ts"));
    assert.ok(blockedLog, "missing pi-lens edit_blocked log entry");
    assert.equal(blockedLog.reasonKind, "out_of_range");
    assert.deepEqual(blockedLog.touchedLines, [88, 88]);
    assert.equal(blockedLog.reads?.[0]?.effectiveOffset, 92);
    assert.equal(blockedLog.reads?.[0]?.effectiveLimit, 9);
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: Wave 8 process identity states and lease cleanup match across src and single-file extension", async () => {
  const dir = makeTempDir("pi-oppi-w8-tracker-");
  const snapshots: Array<Record<string, unknown>> = [];
  const esrch = (): NodeJS.ErrnoException => {
    const error = new Error("ESRCH") as NodeJS.ErrnoException;
    error.code = "ESRCH";
    return error;
  };
  try {
    const entries = [
      ["src", srcStatePromptModule],
      ["extension", singleFileModule],
    ] as const;
    for (const [label, mod] of entries) {
      const entryDir = join(dir, label);
      mkdirSync(entryDir, { recursive: true });
      const tailFields = [
        "S", "1", "4242", "4242", "0", "-1", "4194560", "100", "0", "0", "0",
        "1", "2", "0", "0", "20", "0", "1", "0", "987654", "123456", "789",
      ];
      const parsed = mod.parseProcStatText(`777 (odd (name) still here) ${tailFields.join(" ")}\n`);
      const parsedKernel = mod.parseProcStatText(
        `2 (init-systemd(Ub) ${tailFields.map((value, index) => (index === 2 ? "0" : value)).join(" ")}\n`,
      );
      const parsedMissing = mod.parseProcStatText("777 (missing closing paren");
      const parsedShort = mod.parseProcStatText("777 (too short) S 1 2");
      assert.deepEqual(parsed, { state: "S", pgrp: 4242, startTime: "987654" }, label);
      assert.deepEqual(parsedKernel, { state: "S", pgrp: 0, startTime: "987654" }, label);
      assert.equal(parsedMissing, null, label);
      assert.equal(parsedShort, null, label);

      const makeLease = (name: string): { logPath: string; leasePath: string } => {
        const logPath = join(entryDir, `pi-oppi-compat-${name}`);
        const leasePath = `${logPath}.lease`;
        writeFileSync(leasePath, "{}", { mode: 0o600 });
        return { logPath, leasePath };
      };

      const exitedSignals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
      const exitedLease = makeLease("exited.full.log");
      const exitedTracker = mod.createProcessTracker({
        killGroup(pgid: number, signal: NodeJS.Signals | 0) {
          exitedSignals.push({ pgid, signal });
        },
        verifyIdentity() {
          return "exited";
        },
        waitMs() {},
      });
      const exitedEntry = {
        pid: 991005,
        pgid: 991005,
        command: "sleep 991005",
        startedAt: "2026-01-01T00:00:00.000Z",
        logPath: exitedLease.logPath,
      };
      exitedTracker.register(exitedEntry);
      const exitedResult = await exitedTracker.terminate(exitedEntry.pid, "SIGTERM");
      assert.equal(exitedResult, true, label);
      assert.equal(exitedTracker.isTracked(exitedEntry.pid), false, label);
      assert.deepEqual(exitedSignals, [], label);
      assert.equal(existsSync(exitedLease.leasePath), false, `${label} exited lease must be cleaned`);

      const matchedSignals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
      const matchedLease = makeLease("matched.full.log");
      const childPid = 991021;
      const aliveMembers = new Set<number>([childPid]);
      const matchedTracker = mod.createProcessTracker({
        killGroup(pgid: number, signal: NodeJS.Signals | 0) {
          matchedSignals.push({ pgid, signal });
          if (aliveMembers.size === 0) throw esrch();
          if (signal === "SIGKILL") aliveMembers.clear();
        },
        verifyIdentity() {
          return aliveMembers.size === 0 ? "exited" : "matched";
        },
        waitMs() {},
      });
      matchedTracker.register({
        pid: 991020,
        pgid: 991020,
        command: "sleep 991020",
        startedAt: "2026-01-01T00:00:00.000Z",
        startTime: "100",
        startTimes: { [String(childPid)]: "101" },
        logPath: matchedLease.logPath,
      });
      const matchedResult = await matchedTracker.terminate(991020, "SIGTERM");
      const termIndex = matchedSignals.findIndex((call) => call.signal === "SIGTERM");
      const killIndex = matchedSignals.findIndex((call) => call.signal === "SIGKILL");
      assert.equal(matchedResult, true, label);
      assert.equal(matchedTracker.isTracked(991020), false, label);
      assert.ok(termIndex >= 0 && killIndex > termIndex, `${label} expected SIGTERM then SIGKILL: ${JSON.stringify(matchedSignals)}`);
      assert.equal(existsSync(matchedLease.leasePath), false, `${label} matched lease must be cleaned`);

      const reusedSignals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
      const reusedLease = makeLease("reused.full.log");
      const reusedLeaseSecond = makeLease("reused-two.full.log");
      const reusedTracker = mod.createProcessTracker({
        killGroup(pgid: number, signal: NodeJS.Signals | 0) {
          reusedSignals.push({ pgid, signal });
        },
        verifyIdentity() {
          return "reused";
        },
        waitMs() {},
      });
      const reusedEntry = {
        pid: 991012,
        pgid: 991012,
        command: "sleep 991012",
        startedAt: "2026-01-01T00:00:00.000Z",
        logPath: reusedLease.logPath,
      };
      const reusedSecond = {
        pid: 991013,
        pgid: 991013,
        command: "sleep 991013",
        startedAt: "2026-01-01T00:00:00.000Z",
        logPath: reusedLeaseSecond.logPath,
      };
      reusedTracker.register(reusedEntry);
      reusedTracker.register(reusedSecond);
      const reusedResult = await reusedTracker.terminate(reusedEntry.pid, "SIGTERM");
      const reusedAll = await reusedTracker.terminateAll("SIGTERM");
      assert.equal(reusedResult, false, label);
      assert.equal(reusedTracker.isTracked(reusedEntry.pid), false, label);
      assert.equal(reusedTracker.isTracked(reusedSecond.pid), false, label);
      assert.deepEqual(reusedAll, [], label);
      assert.deepEqual(reusedSignals, [], label);
      assert.equal(existsSync(reusedLease.leasePath), false, `${label} reused lease must be cleaned`);
      assert.equal(existsSync(reusedLeaseSecond.leasePath), false, `${label} reused lease must be cleaned`);

      const unknownSignals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
      const unknownLease = makeLease("unknown.full.log");
      const throwingLease = makeLease("throwing.full.log");
      const unknownEntry = {
        pid: 991031,
        pgid: 991031,
        command: "sleep 991031",
        startedAt: "2026-01-01T00:00:00.000Z",
        logPath: unknownLease.logPath,
      };
      const throwingEntry = {
        pid: 991030,
        pgid: 991030,
        command: "sleep 991030",
        startedAt: "2026-01-01T00:00:00.000Z",
        logPath: throwingLease.logPath,
      };
      const unknownTracker = mod.createProcessTracker({
        killGroup(pgid: number, signal: NodeJS.Signals | 0) {
          unknownSignals.push({ pgid, signal });
        },
        verifyIdentity(entry: any) {
          if (entry.pid === throwingEntry.pid) throw new Error("proc scan failed");
          return "unknown";
        },
        waitMs() {},
      });
      unknownTracker.register(unknownEntry);
      unknownTracker.register(throwingEntry);
      const unknownResult = await unknownTracker.terminate(unknownEntry.pid, "SIGTERM");
      const throwingResult = await unknownTracker.terminate(throwingEntry.pid, "SIGTERM");
      const unknownAll = await unknownTracker.terminateAll("SIGTERM");
      assert.equal(unknownResult, false, label);
      assert.equal(throwingResult, false, label);
      assert.deepEqual(unknownAll, [], label);
      assert.equal(unknownTracker.isTracked(unknownEntry.pid), true, label);
      assert.equal(unknownTracker.isTracked(throwingEntry.pid), true, label);
      assert.deepEqual(unknownSignals, [], label);
      assert.equal(existsSync(unknownLease.leasePath), true, `${label} unknown lease must be kept`);
      assert.equal(existsSync(throwingLease.leasePath), true, `${label} unknown lease must be kept`);
      assert.deepEqual(
        unknownTracker.list().map((entry: any) => entry.pid),
        [unknownEntry.pid, throwingEntry.pid],
        label,
      );

      snapshots.push({
        parsed,
        parsedKernel,
        parsedMissing,
        parsedShort,
        exited: {
          result: exitedResult,
          tracked: exitedTracker.isTracked(exitedEntry.pid),
          signals: exitedSignals,
          leaseExists: existsSync(exitedLease.leasePath),
        },
        matched: {
          result: matchedResult,
          tracked: matchedTracker.isTracked(991020),
          orderedEscalation: termIndex >= 0 && killIndex > termIndex,
          leaseExists: existsSync(matchedLease.leasePath),
        },
        reused: {
          result: reusedResult,
          tracked: reusedTracker.isTracked(reusedEntry.pid) || reusedTracker.isTracked(reusedSecond.pid),
          all: reusedAll,
          signals: reusedSignals,
          leaseExists: existsSync(reusedLease.leasePath) || existsSync(reusedLeaseSecond.leasePath),
        },
        unknown: {
          result: unknownResult,
          throwingResult,
          all: unknownAll,
          tracked: unknownTracker.list().map((entry: any) => entry.pid),
          signals: unknownSignals,
          leaseExists: existsSync(unknownLease.leasePath) && existsSync(throwingLease.leasePath),
        },
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src and single-file extension must match Wave 8 tracker behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: Wave 8 edit heuristics match across src file-tools and single-file extension", async () => {
  const dir = makeTempDir("pi-oppi-w8-edit-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src", srcFileToolsModule],
    ["extension", singleFileModule],
  ] as const;
  try {
    for (const [label, mod] of entries) {
      const entryDir = join(dir, label);
      mkdirSync(entryDir, { recursive: true });
      writeFileSync(
        join(entryDir, "multi.ts"),
        [
          'const first = "alpha exact line";',
          'const second = "beta target original";',
          'const third = "gamma unrelated line";',
        ].join("\n") + "\n",
      );
      writeFileSync(join(entryDir, "sample.ts"), 'const greeting = "hello world";\n');
      const makeState = (enabled: boolean) => {
        const config = {
          ...createDefaultCompatConfig("/home/example"),
          outputDir: join(entryDir, "out"),
        };
        const branchState = {
          schemaVersion: 1 as const,
          enabled,
          promptMode: "compat" as const,
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
        return {
          config,
          processes: {
            register() {},
            unregister() {
              return false;
            },
            isTracked() {
              return false;
            },
            list() {
              return [];
            },
            async terminate() {
              return false;
            },
            async terminateAll() {
              return [];
            },
          },
          getBranchState: () => branchState,
          getMode: () => (enabled ? "on" : "off"),
          isEnabled: () => enabled,
          getPromptMode: () => "compat" as const,
          getOutputDir: () => config.outputDir,
        };
      };
      const makeEditTool = (state: any, error?: Error, seen?: unknown[]) =>
        mod.createCompatEditTool({
          state,
          baseCwd: "/base",
          createEditToolDefinition: () => ({
            name: "edit",
            label: "edit",
            description: "Edit files",
            parameters: {},
            ...(seen
              ? {
                  prepareArguments: (args: unknown) => {
                    seen.push(args);
                    return { ...(args as Record<string, unknown>) };
                  },
                }
              : {}),
            execute: async () => {
              if (error) throw error;
              return { content: [{ type: "text", text: "ok" }] };
            },
          }),
        });

      const multiParams = {
        path: "multi.ts",
        edits: [
          { oldText: 'const first = "alpha exact line";', newText: "x" },
          { oldText: 'const second = "beta target changed";', newText: "y" },
        ],
      };
      let multiMatch: any = null;
      await assert.rejects(
        makeEditTool(makeState(true), new Error("Could not find the exact text in multi.ts.")).execute(
          "w8-multi",
          multiParams,
          undefined,
          undefined,
          { cwd: entryDir },
        ),
        (error: any) => {
          multiMatch = {
            lineNumber: error.closestMatch?.lineNumber,
            lineText: error.closestMatch?.lineText,
            messageMatches: /Closest match near line 2: const second = "beta target original";/.test(error.message),
          };
          return true;
        },
      );
      assert.deepEqual(multiMatch, {
        lineNumber: 2,
        lineText: 'const second = "beta target original";',
        messageMatches: true,
      }, label);

      const indexedParams = {
        path: "multi.ts",
        edits: [
          { oldText: 'const missing = "zzzz qqqq vvvv";', newText: "x" },
          { oldText: 'const second = "beta target changed";', newText: "y" },
        ],
      };
      const indexedError = new Error("Failed to apply edit #2: Could not find the exact text.");
      let indexedMatch: any = null;
      await assert.rejects(
        makeEditTool(makeState(true), indexedError).execute(
          "w8-indexed",
          indexedParams,
          undefined,
          undefined,
          { cwd: entryDir },
        ),
        (error: any) => {
          indexedMatch = {
            lineNumber: error.closestMatch?.lineNumber,
            lineText: error.closestMatch?.lineText,
          };
          return true;
        },
      );
      assert.deepEqual(indexedMatch, {
        lineNumber: 2,
        lineText: 'const second = "beta target original";',
      }, label);

      const nativeError = new Error("Could not find the exact text in sample.ts.");
      const abortTool = makeEditTool(makeState(true), nativeError);
      const controller = new AbortController();
      let abortedReads = 0;
      const signal = new Proxy(controller.signal, {
        get(target, prop) {
          if (prop === "aborted") {
            abortedReads += 1;
            if (abortedReads === 3) controller.abort();
          }
          return Reflect.get(target, prop, target);
        },
      });
      let sameError = false;
      let noMatch = false;
      try {
        await abortTool.execute(
          "w8-abort-sample",
          { path: "sample.ts", edits: [{ oldText: "const greeting = 'hello there';", newText: "x" }] },
          signal,
          undefined,
          { cwd: entryDir },
        );
      } catch (error) {
        sameError = error === nativeError;
        noMatch =
          (error as { closestMatch?: unknown }).closestMatch === undefined &&
          error instanceof Error &&
          !error.message.includes("Closest match");
      }
      assert.equal(sameError, true, label);
      assert.equal(noMatch, true, label);
      assert.equal(controller.signal.aborted, true, label);
      assert.ok(abortedReads >= 3, `${label} expected abort recheck, got ${abortedReads}`);

      const disabledSeen: unknown[] = [];
      const disabledInput = { path: "a.ts", edits: [{ oldText: "a", newText: "b", replaceWith: "c" }] };
      const disabledTool = makeEditTool(makeState(false), undefined, disabledSeen);
      let disabledThrew = false;
      let disabledPrepared: any;
      try {
        disabledPrepared = disabledTool.prepareArguments?.(disabledInput);
      } catch {
        disabledThrew = true;
      }
      assert.equal(disabledThrew, false, label);
      assert.strictEqual(disabledSeen[0], disabledInput, label);
      assert.deepEqual(disabledPrepared, disabledInput, label);

      const range = { start: { line: 2, character: 1 }, end: { line: 2, character: 4 } };
      const enabledRange: any = makeEditTool(makeState(true)).prepareArguments?.({
        path: "a.ts",
        edits: [{ oldText: "a", newText: "b", range }],
      });
      assert.equal(enabledRange.edits[0].range, range, label);
      let enabledUnknownRejected = false;
      try {
        makeEditTool(makeState(true)).prepareArguments?.({
          path: "a.ts",
          edits: [{ oldText: "a", newText: "b", replaceWith: "c" }],
        });
      } catch (error) {
        enabledUnknownRejected =
          error instanceof Error &&
          /unknown parameter\(s\) in edits\[0\]: replaceWith/.test(error.message) &&
          /Expected keys: oldText, newText, range/.test(error.message);
      }
      assert.equal(enabledUnknownRejected, true, label);

      snapshots.push({
        multiMatch,
        indexedMatch,
        abort: { sameError, noMatch, aborted: controller.signal.aborted, abortedReadsAtLeast3: abortedReads >= 3 },
        disabled: { threw: disabledThrew, sameReference: disabledSeen[0] === disabledInput, preserved: Boolean(disabledPrepared?.edits?.[0]?.replaceWith) },
        enabledRangeKept: enabledRange.edits[0].range === range,
        enabledUnknownRejected,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src and single-file extension must match Wave 8 edit behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: Wave 8 bash, lease, and prompt fixes behave identically across src/index.ts and extension/pi-oppi-compat.ts", { timeout: 120000 }, async () => {
  const dir = makeTempDir("pi-oppi-w8-tools-");
  const snapshots: Array<Record<string, unknown>> = [];
  const fullLineCount = (text: string): number => (text ? text.replace(/\n$/, "").split("\n").length : 0);
  try {
    const entries = [
      ["src/index.ts", modularModule],
      ["extension/pi-oppi-compat.ts", singleFileModule],
    ] as const;
    for (const [label, module] of entries) {
      const slug = label.startsWith("src/") ? "modular" : "single";
      const entryDir = join(dir, slug);
      mkdirSync(entryDir, { recursive: true });
      const snapshot: Record<string, any> = {};

      writeFileSync(
        join(entryDir, "rows.mjs"),
        "for (let i = 1; i <= 250; i++) console.log(`row-${i}-abcdefghijklmnopqrstuvwxyz`);\n",
      );
      writeFileSync(
        join(entryDir, "package.json"),
        JSON.stringify({ name: "rows", private: true, scripts: { rows: "node rows.mjs" } }),
      );
      const headTailOut = join(entryDir, "head-tail-out");
      const headTailMock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: headTailOut,
        PI_OPPI_MAX_OUTPUT_CHARS: "1200",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_MAX_LOG_BYTES: String(2 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: headTailCtx } = makeMockCtx({ cwd: entryDir });
      const headTailBash = headTailMock.tools.get("bash");
      const headTailResult = await headTailBash.execute(
        "w8-head-tail",
        headTailBash.prepareArguments({ command: "npm run --silent rows" }),
        undefined,
        undefined,
        headTailCtx,
      );
      const headTailText = readAllText(headTailResult);
      assert.equal(headTailResult.isError, undefined, label);
      assert.equal(headTailResult.structuredContent.truncated, true, label);
      assert.doesNotMatch(headTailResult.structuredContent.output, /omitted/);
      assert.doesNotMatch(headTailResult.structuredContent.output, /Output truncated|Full output/);
      assert.match(headTailResult.structuredContent.output, /row-1-abcdefghijklmnopqrstuvwxyz/);
      assert.match(headTailResult.structuredContent.output, /row-250-abcdefghijklmnopqrstuvwxyz/);
      assert.equal(headTailResult.structuredContent.output, headTailResult.details.truncation.content, label);
      assert.ok(headTailResult.structuredContent.output.length <= 1200, label);
      assert.match(headTailText, /\.\.\. \[omitted \d+ lines \/ \d+ chars\] \.\.\./);
      assert.match(headTailText, /\[Output truncated: showing/);
      assert.match(headTailText, /Full output: .*\.full\.log/);
      assert.match(String(headTailResult.content[0]?.text ?? ""), /\[Output truncated: showing/);
      snapshot.headTail = {
        isError: headTailResult.isError ?? null,
        truncated: headTailResult.structuredContent.truncated,
        outputHasBanner: /omitted|Output truncated|Full output/.test(headTailResult.structuredContent.output),
        startsFirst: /row-1-abcdefghijklmnopqrstuvwxyz/.test(headTailResult.structuredContent.output),
        endsLast: /row-250-abcdefghijklmnopqrstuvwxyz/.test(headTailResult.structuredContent.output),
        outputMatchesContent: headTailResult.structuredContent.output === headTailResult.details.truncation.content,
        textHasOmissionBanner: /\.\.\. \[omitted \d+ lines \/ \d+ chars\] \.\.\./.test(headTailText),
        textHasTruncationNotice: /\[Output truncated: showing/.test(headTailText),
        firstBlockHasNotice: /\[Output truncated: showing/.test(String(headTailResult.content[0]?.text ?? "")),
      };

      const chinese = "汉".repeat(100);
      writeFileSync(join(entryDir, "exact-zh.txt"), chinese);
      const exactOut = join(entryDir, "utf8-exact-out");
      const exactMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: exactOut, PI_OPPI_MAX_OUTPUT_CHARS: "100" });
      const { ctx: exactCtx } = makeMockCtx({ cwd: entryDir });
      const exactBash = exactMock.tools.get("bash");
      const exactResult = await exactBash.execute(
        "w8-exact-zh",
        exactBash.prepareArguments({ command: "cat exact-zh.txt" }),
        undefined,
        undefined,
        exactCtx,
      );
      assert.equal(exactResult.isError, undefined, label);
      assert.equal(exactResult.structuredContent.truncated, false, `${label} exact multibyte text must not be marked truncated`);
      assert.equal(exactResult.structuredContent.output, chinese, label);
      assert.equal(readAllText(exactResult).includes("\uFFFD"), false, label);
      assert.equal(exactResult.structuredContent.output.includes("\uFFFD"), false, label);

      const largeLines: string[] = [];
      for (let i = 1; i <= 6000; i++) {
        largeLines.push(`row-${String(i).padStart(4, "0")}-${"汉字测试".repeat(10)}`);
      }
      writeFileSync(join(entryDir, "large-zh.txt"), largeLines.join("\n") + "\n");
      assert.ok(statSync(join(entryDir, "large-zh.txt")).size > 256 * 1024, label);
      const largeOut = join(entryDir, "utf8-large-out");
      const largeMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: largeOut, PI_OPPI_MAX_OUTPUT_CHARS: "120" });
      const { ctx: largeCtx } = makeMockCtx({ cwd: entryDir });
      const largeBash = largeMock.tools.get("bash");
      const largeResult = await largeBash.execute(
        "w8-large-zh",
        largeBash.prepareArguments({ command: "cat large-zh.txt" }),
        undefined,
        undefined,
        largeCtx,
      );
      const largeText = readAllText(largeResult);
      const largeOutput = String(largeResult.structuredContent.output ?? "");
      const largeContent = String(largeResult.details.truncation.content ?? "");
      assert.equal(largeResult.structuredContent.truncated, true, label);
      assert.equal(largeOutput.includes("\uFFFD"), false, label);
      assert.equal(largeContent.includes("\uFFFD"), false, label);
      assert.equal(largeText.includes("\uFFFD"), false, label);
      assert.equal(largeResult.details.truncation.outputLines, fullLineCount(largeOutput), label);
      const largeShownLines = largeOutput.replace(/\n$/, "").split("\n");
      assert.equal(largeShownLines.length, largeResult.details.truncation.outputLines, label);
      for (const line of largeShownLines) assert.match(line, /^row-\d{4}-(?:汉字测试){10}$/, label);
      assert.equal(largeShownLines.at(-1), largeLines.at(-1), label);
      snapshot.utf8 = {
        exactTruncated: exactResult.structuredContent.truncated,
        exactEquals: exactResult.structuredContent.output === chinese,
        exactReplacement: exactResult.structuredContent.output.includes("\uFFFD") || readAllText(exactResult).includes("\uFFFD"),
        largeTruncated: largeResult.structuredContent.truncated,
        largeReplacement: largeOutput.includes("\uFFFD") || largeContent.includes("\uFFFD") || largeText.includes("\uFFFD"),
        largeLineCountMatches: largeResult.details.truncation.outputLines === fullLineCount(largeOutput) && largeShownLines.length === largeResult.details.truncation.outputLines,
        largeLastLineMatches: largeShownLines.at(-1) === largeLines.at(-1),
        largeAllFullLines: largeShownLines.every((line) => /^row-\d{4}-(?:汉字测试){10}$/.test(line)),
      };

      const missingOut = join(entryDir, "missing-log-out");
      const missingMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: missingOut });
      const { ctx: missingCtx, notices: missingNotices } = makeMockCtx({ cwd: entryDir });
      const missingBash = missingMock.tools.get("bash");
      const missingResult = await missingBash.execute(
        "w8-missing-log",
        missingBash.prepareArguments({ command: `logPath="$(readlink /proc/$$/fd/1)"; rm -f "$logPath"; printf 'lost-output\\n'` }),
        undefined,
        undefined,
        missingCtx,
      );
      assert.equal(missingResult.isError, true, label);
      assert.match(missingResult.structuredContent.full_output_error, /missing/i, label);
      assert.match(missingResult.details.fullOutputError, /missing/i, label);
      assert.match(readAllText(missingResult), /Run output log unavailable/, label);
      await missingMock.commands.get("oppi").handler("status", missingCtx);
      assert.match(missingNotices.at(-1)?.message ?? "", /trackedProcesses=0/, label);
      const missingLeftovers = readdirSync(missingOut).filter((name: string) => name.endsWith(".log") || name.endsWith(".lease")).length;
      assert.equal(missingLeftovers, 0, label);
      snapshot.missingLog = {
        isError: missingResult.isError,
        errorMentionsMissing: /missing/i.test(String(missingResult.structuredContent.full_output_error)) && /missing/i.test(String(missingResult.details.fullOutputError)),
        textMentionsUnavailable: /Run output log unavailable/.test(readAllText(missingResult)),
        statusTrackedZero: /trackedProcesses=0/.test(missingNotices.at(-1)?.message ?? ""),
        leftovers: missingLeftovers,
      };

      const asyncOut = join(entryDir, "async-update-out");
      const asyncMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: asyncOut });
      const { ctx: asyncCtx, notices: asyncNotices } = makeMockCtx({ cwd: entryDir });
      const asyncBash = asyncMock.tools.get("bash");
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);
      let asyncResult: any;
      let asyncCalls = 0;
      try {
        const rejectingUpdate = () => {
          asyncCalls += 1;
          return Promise.reject(new Error("async onUpdate failure"));
        };
        asyncResult = await asyncBash.execute(
          "w8-async-update",
          asyncBash.prepareArguments({ command: "for i in 1 2 3; do echo tick-$i; sleep 0.12; done" }),
          undefined,
          rejectingUpdate,
          asyncCtx,
        );
        await delay(100);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
      assert.equal(asyncResult.isError, undefined, label);
      assert.match(readAllText(asyncResult), /tick-3/, label);
      assert.ok(asyncCalls >= 2, `${label} expected preview and initial updates, got ${asyncCalls}`);
      assert.equal(unhandled.length, 0, label);
      await asyncMock.commands.get("oppi").handler("status", asyncCtx);
      assert.match(asyncNotices.at(-1)?.message ?? "", /trackedProcesses=0/, label);
      const asyncLeftovers = readdirSync(asyncOut).filter((name: string) => name.endsWith(".log") || name.endsWith(".lease")).length;
      assert.equal(asyncLeftovers, 0, label);
      snapshot.asyncUpdate = {
        isError: asyncResult.isError ?? null,
        hasLastTick: /tick-3/.test(readAllText(asyncResult)),
        callsAtLeastTwo: asyncCalls >= 2,
        unhandled: unhandled.length,
        statusTrackedZero: /trackedProcesses=0/.test(asyncNotices.at(-1)?.message ?? ""),
        leftovers: asyncLeftovers,
      };

      const abortOut = join(entryDir, "abort-out");
      const abortMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: abortOut });
      const { ctx: abortCtx, notices: abortNotices } = makeMockCtx({ cwd: entryDir });
      const abortBash = abortMock.tools.get("bash");
      const abortCommand = abortMock.commands.get("oppi");
      const abortShutdown = firstHook(abortMock, "session_shutdown");
      const abortPidFile = join(entryDir, "abort-shell.pid");
      const abortController = new AbortController();
      const originalKill = process.kill;
      let abortShellPid = 0;
      let swallowPgid = 0;
      let abortError: Error | undefined;
      let abortTrackedAfterAbort = false;
      let abortLeaseAfterAbort = false;
      let abortAliveAfterAbort = false;
      let abortLeaseAfterCleanup = true;
      let abortAliveAfterCleanup = true;
      let abortTrackedAfterCleanup = true;
      try {
        const pendingAbort = abortBash.execute(
          "w8-abort-survivors",
          abortBash.prepareArguments({ command: `echo $$ > '${abortPidFile}'; sleep 15`, timeout: 20 }),
          abortController.signal,
          undefined,
          abortCtx,
        );
        const wrotePid = await waitFor(
          () => existsSync(abortPidFile) && readFileSync(abortPidFile, "utf8").trim().length > 0,
          3000,
        );
        assert.equal(wrotePid, true, label);
        abortShellPid = Number(readFileSync(abortPidFile, "utf8").trim());
        assert.ok(abortShellPid > 0, label);
        swallowPgid = abortShellPid;
        (process as any).kill = function (pid: any, signal?: any) {
          if (swallowPgid !== 0 && pid === -swallowPgid) return true;
          return (originalKill as any).call(process, pid, signal);
        };
        abortController.abort();
        try {
          await pendingAbort;
        } catch (error) {
          abortError = error as Error;
        }
        assert.ok(abortError, `${label} abort with surviving group must reject`);
        assert.match(abortError!.message, /Command aborted/);
        assert.match(abortError!.message, /Residual process group/);
        assert.match(abortError!.message, new RegExp(`PGID ${abortShellPid}`));
        assert.match(abortError!.message, /surviving process/);
        abortAliveAfterAbort = isAlive(abortShellPid);
        assert.equal(abortAliveAfterAbort, true, label);
        await abortCommand.handler("status", abortCtx);
        abortTrackedAfterAbort = /trackedProcesses=1/.test(abortNotices.at(-1)?.message ?? "");
        assert.equal(abortTrackedAfterAbort, true, label);
        const abortFullLogs = readdirSync(abortOut).filter((name: string) => name.endsWith(".full.log"));
        assert.equal(abortFullLogs.length, 1, label);
        const abortLeasePath = `${join(abortOut, abortFullLogs[0]!)}.lease`;
        abortLeaseAfterAbort = existsSync(abortLeasePath);
        assert.equal(abortLeaseAfterAbort, true, label);
        (process as any).kill = originalKill;
        swallowPgid = 0;
        await abortShutdown({}, abortCtx);
        assert.equal(await waitFor(() => !isAlive(abortShellPid), 3000), true, label);
        abortLeaseAfterCleanup = existsSync(abortLeasePath);
        abortAliveAfterCleanup = isAlive(abortShellPid);
        await abortCommand.handler("status", abortCtx);
        abortTrackedAfterCleanup = !/trackedProcesses=0/.test(abortNotices.at(-1)?.message ?? "");
        assert.equal(abortLeaseAfterCleanup, false, `${label} cleanup must release full log lease`);
        assert.equal(abortAliveAfterCleanup, false, label);
        assert.equal(abortTrackedAfterCleanup, false, label);
      } finally {
        (process as any).kill = originalKill;
        swallowPgid = 0;
        await abortShutdown({}, abortCtx).catch(() => {});
        if (abortShellPid > 0 && isAlive(abortShellPid)) {
          try {
            process.kill(-abortShellPid, "SIGKILL");
          } catch {
            try {
              process.kill(abortShellPid, "SIGKILL");
            } catch {
            }
          }
        }
      }
      snapshot.abort = {
        rejected: Boolean(abortError),
        mentionsResidual: /Residual process group/.test(abortError?.message ?? ""),
        mentionsPgid: new RegExp(`PGID ${abortShellPid}`).test(abortError?.message ?? ""),
        mentionsSurvivors: /surviving process/.test(abortError?.message ?? ""),
        aliveAfterAbort: abortAliveAfterAbort,
        trackedAfterAbort: abortTrackedAfterAbort,
        leaseAfterAbort: abortLeaseAfterAbort,
        leaseAfterCleanup: abortLeaseAfterCleanup,
        aliveAfterCleanup: abortAliveAfterCleanup,
        trackedAfterCleanup: abortTrackedAfterCleanup,
      };

      const readFailOut = join(entryDir, "read-fail-out");
      const readFailMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: readFailOut });
      const { ctx: readFailCtx, notices: readFailNotices } = makeMockCtx({ cwd: entryDir });
      const readFailBash = readFailMock.tools.get("bash");
      let readFailListeners = 0;
      const fakeSignal: any = {
        aborted: false,
        addEventListener() {
          readFailListeners += 1;
        },
        removeEventListener() {
          readFailListeners -= 1;
        },
      };
      const pendingReadFail = readFailBash.execute(
        "w8-read-fail",
        readFailBash.prepareArguments({ command: "sleep 0.6" }),
        fakeSignal,
        undefined,
        readFailCtx,
      );
      const sawRunLog = await waitFor(() => {
        try {
          return readdirSync(readFailOut).some((name: string) => name.endsWith(".run.log"));
        } catch {
          return false;
        }
      }, 3000);
      assert.equal(sawRunLog, true, label);
      const runLogName = readdirSync(readFailOut).find((name: string) => name.endsWith(".run.log"))!;
      const runLogPath = join(readFailOut, runLogName);
      chmodSync(runLogPath, 0o000);
      const readFailResult = await pendingReadFail;
      assert.equal(readFailResult.isError, true, label);
      assert.match(readFailResult.structuredContent.full_output_error, /Failed to read run output log/, label);
      assert.match(readFailResult.details.fullOutputError, /Failed to read run output log/, label);
      assert.match(readAllText(readFailResult), /Run output log unavailable/, label);
      await readFailMock.commands.get("oppi").handler("status", readFailCtx);
      const readFailLeftovers = readdirSync(readFailOut).filter((name: string) => name.endsWith(".log") || name.endsWith(".lease")).length;
      assert.equal(readFailListeners, 0, label);
      assert.match(readFailNotices.at(-1)?.message ?? "", /trackedProcesses=0/, label);
      assert.equal(readFailLeftovers, 0, label);
      snapshot.readFailCleanup = {
        listeners: readFailListeners,
        trackedZero: /trackedProcesses=0/.test(readFailNotices.at(-1)?.message ?? ""),
        leftovers: readFailLeftovers,
        isError: readFailResult.isError,
        reportedReadFailure: /Failed to read run output log/.test(String(readFailResult.structuredContent.full_output_error ?? "")),
      };

      const sharedOut = join(entryDir, "shared-lease-out");
      mkdirSync(sharedOut, { recursive: true, mode: 0o700 });
      chmodSync(sharedOut, 0o700);
      const sessionB = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: sharedOut,
        PI_OPPI_MAX_OUTPUT_CHARS: "200",
        PI_OPPI_MAX_LOG_FILES: "1",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: bCtx } = makeMockCtx({ cwd: entryDir });
      const sessionAB = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: sharedOut,
        PI_OPPI_MAX_OUTPUT_CHARS: "200",
        PI_OPPI_MAX_LOG_FILES: "1",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: aCtx } = makeMockCtx({ cwd: entryDir });
      const leaseBgPidFile = join(entryDir, "lease-bg.pid");
      const abortShutdownB = firstHook(sessionB, "session_shutdown");
      const sessionACommand = "i=0; while [ $i -lt 200 ]; do i=$((i+1)); echo \"session-a-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
      let bgPid = 0;
      let bLogPath = "";
      let leasePath = "";
      let leaseModePrivate = false;
      let leaseRecordsGroup = false;
      let leaseProtected = false;
      let oldOwnPruned = false;
      let groupActiveOverrideProtected = false;
      let staleLeaseRemoved = false;
      let staleLogRemoved = false;
      try {
        const bgResult = await sessionB.tools.get("bash").execute(
          "w8-lease-bg",
          sessionB.tools.get("bash").prepareArguments({
            command: `nohup sleep 20 >/dev/null 2>&1 & echo $! > '${leaseBgPidFile}'; echo started-bg`,
          }),
          undefined,
          undefined,
          bCtx,
        );
        assert.equal(bgResult.isError, true, label);
        assert.equal(bgResult.structuredContent.process_group_status, "unknown", label);
        assert.match(String(bgResult.structuredContent.process_group_detail), /unverified_group_members/, label);
        assert.equal(existsSync(leaseBgPidFile), true, label);
        bgPid = Number(readFileSync(leaseBgPidFile, "utf8").trim());
        assert.ok(bgPid > 0, label);
        assert.equal(isAlive(bgPid), true, label);
        const bgFullLogs = readdirSync(sharedOut).filter((name: string) => /^pi-oppi-compat-.*\.full\.log$/.test(name));
        assert.equal(bgFullLogs.length, 1, label);
        bLogPath = join(sharedOut, bgFullLogs[0]!);
        leasePath = `${bLogPath}.lease`;
        assert.equal(existsSync(bLogPath), true, label);
        assert.equal(existsSync(leasePath), true, label);
        leaseModePrivate = (statSync(leasePath).mode & 0o077) === 0;
        assert.equal(leaseModePrivate, true, label);
        const leaseData = JSON.parse(readFileSync(leasePath, "utf8"));
        leaseRecordsGroup =
          Number.isInteger(leaseData.pgid) && leaseData.pgid > 0
          && Object.prototype.hasOwnProperty.call(leaseData, "ownerPid") === false
          && typeof leaseData.leaderStartTime === "string" && /^\d+$/.test(leaseData.leaderStartTime)
          && typeof leaseData.memberStartTimes?.[String(bgPid)] !== "string";
        assert.equal(leaseRecordsGroup, true, label);
        assert.equal(srcOutputLeaseModule.evaluateLeaseFile(leasePath).status, "unknown", label);
        const bgStatText = readFileSync(`/proc/${bgPid}/stat`, "utf8");
        const bgStatFields = bgStatText.slice(bgStatText.lastIndexOf(")") + 1).trim().split(/\s+/);
        const bgStartTime = bgStatFields[19];
        assert.match(String(bgStartTime), /^\d+$/, label);
        const activeLease = {
          ...leaseData,
          memberStartTimes: { ...(leaseData.memberStartTimes ?? {}), [String(bgPid)]: bgStartTime },
        };
        writeFileSync(leasePath, JSON.stringify(activeLease), { mode: 0o600 });
        assert.equal(srcOutputLeaseModule.evaluateLeaseFile(leasePath).status, "active", label);
        const oldOwn = join(sharedOut, "pi-oppi-compat-0-0-0.full.log");
        writeFileSync(oldOwn, "old");
        const oldSeconds = Date.now() / 1000 - 3600;
        utimesSync(oldOwn, oldSeconds, oldSeconds);
        utimesSync(bLogPath, oldSeconds, oldSeconds);
        const sessionA = sessionAB;
        const resA = await sessionA.tools.get("bash").execute(
          "w8-lease-A1",
          sessionA.tools.get("bash").prepareArguments({ command: sessionACommand }),
          undefined,
          undefined,
          aCtx,
        );
        assert.equal(resA.structuredContent.truncated, true, label);
        leaseProtected = existsSync(bLogPath) && existsSync(leasePath);
        oldOwnPruned = !existsSync(oldOwn);
        assert.equal(leaseProtected, true, `${label} active lease-protected background log was pruned`);
        assert.equal(oldOwnPruned, true, label);
        const deadOwnerLease = { ...activeLease, ownerPid: 2_000_000_000, ownerStartTime: "1" };
        writeFileSync(leasePath, JSON.stringify(deadOwnerLease), { mode: 0o600 });
        chmodSync(leasePath, 0o600);
        assert.equal(srcOutputLeaseModule.evaluateLeaseFile(leasePath).status, "active", label);
        const oldSeconds2 = Date.now() / 1000 - 3600;
        utimesSync(bLogPath, oldSeconds2, oldSeconds2);
        const resA2 = await sessionA.tools.get("bash").execute(
          "w8-lease-A2",
          sessionA.tools.get("bash").prepareArguments({ command: sessionACommand }),
          undefined,
          undefined,
          aCtx,
        );
        assert.equal(resA2.structuredContent.truncated, true, label);
        groupActiveOverrideProtected = existsSync(bLogPath) && existsSync(leasePath);
        assert.equal(groupActiveOverrideProtected, true, `${label} live group member must keep lease active`);
        try {
          process.kill(bgPid, "SIGKILL");
        } catch {
        }
        assert.equal(await waitFor(() => !isAlive(bgPid), 2000), true, label);
        const probe = await sessionA.tools.get("bash").execute(
          "w8-lease-A3",
          sessionA.tools.get("bash").prepareArguments({ command: "printf 'lease-cleanup-probe\\n'" }),
          undefined,
          undefined,
          aCtx,
        );
        assert.equal(probe.isError, undefined, label);
        staleLeaseRemoved = !existsSync(leasePath);
        staleLogRemoved = !existsSync(bLogPath);
        assert.equal(staleLeaseRemoved, true, `${label} stale lease must be removed after owner and group exit`);
        assert.equal(staleLogRemoved, true, `${label} expired background log must be pruned once lease is stale`);
      } finally {
        if (bgPid > 0 && isAlive(bgPid)) {
          try {
            process.kill(bgPid, "SIGKILL");
          } catch {
          }
        }
        await abortShutdownB({}, bCtx).catch(() => {});
      }
      snapshot.lease = {
        bgAliveAtStart: true,
        leaseModePrivate,
        leaseRecordsGroup,
        leaseProtected,
        oldOwnPruned,
        groupActiveOverrideProtected,
        staleLeaseRemoved,
        staleLogRemoved,
      };

      const multiFile = join(entryDir, "multi.ts");
      writeFileSync(
        multiFile,
        [
          'const first = "alpha exact line";',
          'const second = "beta target original";',
          'const third = "gamma unrelated line";',
        ].join("\n") + "\n",
      );
      const editOut = join(entryDir, "edit-range-out");
      const editMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: editOut });
      const { ctx: editCtx } = makeMockCtx({ cwd: entryDir });
      const editTool = editMock.tools.get("edit");
      const range = { start: { line: 2, character: 1 }, end: { line: 2, character: 4 } };
      const preparedRange: any = editTool.prepareArguments({
        path: "a.ts",
        edits: [{ oldText: "a", newText: "b", range }],
      });
      assert.deepEqual(preparedRange, { path: "a.ts", edits: [{ oldText: "a", newText: "b", range }] }, label);
      assert.equal(preparedRange.edits?.[0]?.range, range, label);
      const preparedAliasRange: any = editTool.prepareArguments({
        file_path: "a.ts",
        edits: [{ old_string: "a", new_string: "b", range }],
      });
      assert.deepEqual(preparedAliasRange, { path: "a.ts", edits: [{ oldText: "a", newText: "b", range }] }, label);
      let nestedUnknownRejected = false;
      try {
        editTool.prepareArguments({ path: "a.ts", edits: [{ oldText: "a", newText: "b", replaceWith: "c" }] });
      } catch (error) {
        nestedUnknownRejected =
          error instanceof Error &&
          /unknown parameter\(s\) in edits\[0\]: replaceWith/.test(error.message) &&
          /Expected keys: oldText, newText, range/.test(error.message);
      }
      assert.equal(nestedUnknownRejected, true, label);
      let nestedSecondUnknownRejected = false;
      try {
        editTool.prepareArguments({
          path: "a.ts",
          edits: [
            { oldText: "a", newText: "b" },
            { oldTex: "c", newText: "d" },
          ],
        });
      } catch (error) {
        nestedSecondUnknownRejected = error instanceof Error && /unknown parameter\(s\) in edits\[1\]: oldTex/.test(error.message);
      }
      assert.equal(nestedSecondUnknownRejected, true, label);
      let jsonUnknownRejected = false;
      try {
        editTool.prepareArguments({
          path: "a.ts",
          edits: JSON.stringify([{ oldText: "a", newText: "b", range, extra: true }]),
        });
      } catch (error) {
        jsonUnknownRejected = error instanceof Error && /unknown parameter\(s\) in edits\[0\]: extra/.test(error.message);
      }
      assert.equal(jsonUnknownRejected, true, label);
      let multiActualMatch: any = null;
      await assert.rejects(
        editTool.execute(
          "w8-real-multi",
          editTool.prepareArguments({
            path: "multi.ts",
            edits: [
              { oldText: 'const first = "alpha exact line";', newText: "x" },
              { oldText: 'const second = "beta target changed";', newText: "y" },
            ],
          }),
          undefined,
          undefined,
          editCtx,
        ),
        (error: any) => {
          multiActualMatch = {
            lineNumber: error.closestMatch?.lineNumber,
            lineText: error.closestMatch?.lineText,
            messageMatches: /Closest match near line 2: const second = "beta target original";/.test(error.message),
          };
          return true;
        },
      );
      assert.deepEqual(multiActualMatch, {
        lineNumber: 2,
        lineText: 'const second = "beta target original";',
        messageMatches: true,
      }, label);
      const offEditMock = loadEntry(module, { PI_OPPI_DEFAULT_ENABLED: "off", PI_OPPI_OUTPUT_DIR: join(entryDir, "off-edit-out") });
      const offEditTool = offEditMock.tools.get("edit");
      const offRangeArgs = { path: "a.ts", edits: [{ oldText: "a", newText: "b", range }] };
      const offPrepared: any = offEditTool.prepareArguments(offRangeArgs);
      assert.equal(offPrepared.edits?.[0]?.range, range, label);
      snapshot.edit = {
        rangeKept: preparedRange.edits?.[0]?.range === range,
        aliasRangeKept: preparedAliasRange.edits?.[0]?.range === range,
        nestedUnknownRejected,
        nestedSecondUnknownRejected,
        jsonUnknownRejected,
        multiActualMatch,
        disabledRangeKept: offPrepared.edits?.[0]?.range === range,
      };

      const compatMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: join(entryDir, "prompt-compat-out") });
      const minimalMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: join(entryDir, "prompt-minimal-out") });
      const { ctx: promptCtx } = makeMockCtx({ cwd: entryDir });
      const compatBefore = firstHook(compatMock, "before_agent_start");
      await minimalMock.commands.get("oppi").handler("prompt minimal", promptCtx);
      const minimalBefore = firstHook(minimalMock, "before_agent_start");
      const promptScenarios = [
        { name: "empty selectedTools", selectedTools: [], hiddenTools: [], expectedVisible: [], expectedHidden: ["read", "bash", "edit", "write"] },
        { name: "bash hidden", selectedTools: undefined, hiddenTools: ["bash"], expectedVisible: ["read", "edit", "write"], expectedHidden: ["bash"] },
        { name: "read hidden", selectedTools: undefined, hiddenTools: ["read"], expectedVisible: ["bash", "edit", "write"], expectedHidden: ["read"] },
        { name: "edit hidden", selectedTools: undefined, hiddenTools: ["edit"], expectedVisible: ["read", "bash", "write"], expectedHidden: ["edit"] },
        { name: "write hidden", selectedTools: undefined, hiddenTools: ["write"], expectedVisible: ["read", "bash", "edit"], expectedHidden: ["write"] },
        { name: "all builtins hidden", selectedTools: undefined, hiddenTools: ["read", "bash", "edit", "write"], expectedVisible: [], expectedHidden: ["read", "bash", "edit", "write"] },
        { name: "bash only selected", selectedTools: ["bash"], hiddenTools: [], expectedVisible: ["bash"], expectedHidden: ["read", "edit", "write"] },
        { name: "hidden beats selected", selectedTools: ["read", "bash", "edit", "write"], hiddenTools: ["bash", "write"], expectedVisible: ["read", "edit"], expectedHidden: ["bash", "write"] },
      ];
      const promptSnapshot: Record<string, any> = {};
      for (const mode of ["compat", "minimal"] as const) {
        promptSnapshot[mode] = {};
        for (const scenario of promptScenarios) {
          const options: any = {
            customPrompt: "",
            sections: { existing: "keep" },
            selectedTools: scenario.selectedTools,
            hiddenTools: scenario.hiddenTools,
          };
          if (mode === "compat") await compatBefore({ systemPromptOptions: options }, promptCtx);
          else await minimalBefore({ systemPromptOptions: options }, promptCtx);
          const guidelines = String(mode === "compat" ? options.sections[GUIDELINES_SECTION_KEY] ?? "" : options.customPrompt ?? "");
          const toolSection = String(options.sections[TOOLS_SECTION_KEY] ?? "");
          assert.ok(guidelines.includes("Verify changes against real commands or files before concluding"), `${label} ${mode}/${scenario.name}`);
          assert.ok(guidelines.includes("ask the user"), `${label} ${mode}/${scenario.name}`);
          for (const name of scenario.expectedHidden) {
            assert.equal(new RegExp(`\\b${name}\\b`).test(guidelines), false, `${label} ${mode}/${scenario.name} must not recommend ${name}: ${guidelines}`);
          }
          for (const name of scenario.expectedVisible) {
            if (name === "bash") continue;
            assert.equal(new RegExp(`\\b${name}\\b`).test(guidelines), true, `${label} ${mode}/${scenario.name} should recommend ${name}: ${guidelines}`);
          }
          if (scenario.expectedVisible.includes("bash")) {
            assert.ok(guidelines.includes("bash for commands, builds, tests, and background jobs"), `${label} ${mode}/${scenario.name}`);
          }
          if (mode === "compat") {
            assert.equal(options.sections[TOOLS_SECTION_KEY], undefined, label);
            assert.equal(options.sections.existing, "keep", label);
          } else {
            assert.equal(options.sections[GUIDELINES_SECTION_KEY], undefined, label);
            assert.equal(options.sections.existing, "keep", label);
            for (const name of scenario.expectedHidden) {
              assert.equal(new RegExp(`- ${name}\\b`).test(toolSection), false, `${label} minimal/${scenario.name} tool list leaked ${name}`);
            }
            for (const name of scenario.expectedVisible) {
              assert.equal(new RegExp(`- ${name}\\b`).test(toolSection), true, `${label} minimal/${scenario.name} tool list missing ${name}: ${toolSection}`);
            }
            if (scenario.expectedVisible.length === 0) assert.match(toolSection, /none reported/, label);
          }
          promptSnapshot[mode][scenario.name] = { guidelines, toolSection: mode === "minimal" ? toolSection : null };
        }
      }
      snapshot.prompt = promptSnapshot;
      snapshots.push(snapshot);
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src/index.ts and single-file extension must match Wave 8 behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: Wave 8 private output directory setup never chmods existing directories across src bash-engine and single-file extension", async () => {
  const dir = makeTempDir("pi-oppi-w8-outdir-");
  const snapshots: Array<Record<string, unknown>> = [];
  const limits = { maxLogFiles: 5, maxLogBytes: 1000, maxLogAgeDays: 7 };
  try {
    const entries = [
      ["src", srcBashEngineModule],
      ["extension", singleFileModule],
    ] as const;
    for (const [label, mod] of entries) {
      const entryDir = join(dir, label);
      mkdirSync(entryDir, { recursive: true });
      const existingPrivate = join(entryDir, "existing-private");
      mkdirSync(existingPrivate, { recursive: true, mode: 0o700 });
      chmodSync(existingPrivate, 0o700);
      const beforePrivate = statSync(existingPrivate, { bigint: true }).ctimeNs;
      await delay(20);
      const effectivePrivate = mod.ensurePrivateOutputDir(existingPrivate, limits);
      const afterPrivate = statSync(existingPrivate, { bigint: true }).ctimeNs;
      assert.equal(effectivePrivate, existingPrivate, label);
      assert.equal(afterPrivate, beforePrivate, `${label} existing private directory must not be chmod-ed on EEXIST`);
      assert.equal(statSync(existingPrivate).mode & 0o777, 0o700, label);

      const existingUser = join(entryDir, "existing-user");
      mkdirSync(existingUser, { recursive: true, mode: 0o755 });
      chmodSync(existingUser, 0o755);
      const foreign = join(existingUser, "someone-else.full.log");
      writeFileSync(foreign, "keep me");
      await delay(20);
      const effectiveUser = mod.ensurePrivateOutputDir(existingUser, limits);
      assert.notEqual(effectiveUser, existingUser, label);
      assert.equal(statSync(existingUser).mode & 0o777, 0o755, `${label} existing user directory must not be chmod-ed`);
      assert.equal(statSync(effectiveUser).mode & 0o777, 0o700, label);
      assert.ok(effectiveUser.endsWith(".pi-oppi-compat-output"), label);
      assert.equal(existsSync(foreign), true, label);

      const fresh = join(entryDir, "nested", "fresh-output");
      const effectiveFresh = mod.ensurePrivateOutputDir(fresh, limits);
      assert.equal(effectiveFresh, fresh, label);
      assert.equal(statSync(fresh).mode & 0o777, 0o700, label);

      let sharedTmpRejected = false;
      try {
        mod.ensurePrivateOutputDir("/tmp", limits);
      } catch (error) {
        sharedTmpRejected = error instanceof Error && /shared temporary/.test(error.message);
      }
      assert.equal(sharedTmpRejected, true, label);

      snapshots.push({
        existingPrivateUnchanged: afterPrivate === beforePrivate,
        existingPrivateEffective: effectivePrivate === existingPrivate,
        existingUserModePreserved: (statSync(existingUser).mode & 0o777) === 0o755,
        existingUserEffective: effectiveUser !== existingUser && effectiveUser.endsWith(".pi-oppi-compat-output"),
        foreignPreserved: existsSync(foreign),
        freshCreatedPrivate: effectiveFresh === fresh && (statSync(fresh).mode & 0o777) === 0o700,
        sharedTmpRejected,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src and single-file extension must match private output directory behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: concurrent cross-process lease pruning keeps active background logs and evicts dead background leases", { timeout: 120000 }, async () => {
  const dir = makeTempDir("pi-oppi-concurrent-lease-");
  const snapshots: Array<Record<string, unknown>> = [];
  const workerScript = join(dir, "prune-worker.mjs");
  writeFileSync(
    workerScript,
    [
      'import { registerHooks } from "node:module";',
      'import { writeFileSync } from "node:fs";',
      'import { pathToFileURL } from "node:url";',
      "const [modulePath, outputDir, limitsText, progressFile] = process.argv.slice(2);",
      "const limits = JSON.parse(limitsText);",
      `registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "typebox") return { url: ${JSON.stringify(TYPEBOX_MODULE_URL)}, shortCircuit: true };
    if (specifier === "@earendil-works/pi-coding-agent") return { url: ${JSON.stringify(PI_CODING_AGENT_MODULE_URL)}, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});`,
      "const mod = await import(pathToFileURL(modulePath).href);",
      "let iterations = 0;",
      "let removed = 0;",
      "const errors = [];",
      `const prune = () => {
  try {
    const result = mod.pruneOutputLogs(outputDir, limits);
    iterations += 1;
    removed += Array.isArray(result?.removedFiles) ? result.removedFiles.length : 0;
  } catch (error) {
    errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
  writeFileSync(progressFile, String(iterations));
};`,
      "const timer = setInterval(prune, 2);",
      'console.log("ready");',
      'process.on("SIGTERM", () => { clearInterval(timer); console.log(`stats ${iterations} ${removed} ${errors.length}`); if (errors.length > 0) console.error(errors.join("\\n")); process.exit(errors.length > 0 ? 1 : 0); });',
      'process.on("uncaughtException", (error) => { console.error(error instanceof Error ? (error.stack ?? error.message) : String(error)); process.exit(1); });',
      'process.on("unhandledRejection", (reason) => { console.error(String(reason)); process.exit(1); });',
    ].join("\n") + "\n",
  );
  const limits = { maxLogFiles: 1, maxLogBytes: 10 * 1024 * 1024, maxLogAgeDays: 7 };
  const entries = [
    {
      label: "src/index.ts",
      module: modularModule,
      leaseModule: srcOutputLeaseModule,
      childModulePath: join(PROJECT_DIR, "src", "output-lease.ts"),
    },
    {
      label: "extension/pi-oppi-compat.ts",
      module: singleFileModule,
      leaseModule: singleFileModule,
      childModulePath: SINGLE_FILE,
    },
  ] as const;
  try {
    for (const entry of entries) {
      const { label, module, leaseModule, childModulePath } = entry;
      const slug = label.startsWith("src/") ? "modular" : "single";
      const entryDir = join(dir, slug);
      const outputDir = join(entryDir, "output");
      mkdirSync(outputDir, { recursive: true, mode: 0o700 });
      chmodSync(outputDir, 0o700);
      const mock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: outputDir,
        PI_OPPI_MAX_OUTPUT_CHARS: "200",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx, notices } = makeMockCtx({ cwd: entryDir });
      const bash = mock.tools.get("bash");
      const command = mock.commands.get("oppi");
      const shutdown = firstHook(mock, "session_shutdown");
      let worker: PruneWorker | undefined;
      let bgPid = 0;
      let fullLogPath = "";
      let leasePath = "";
      const progressFile = join(entryDir, "prune-progress.txt");
      try {
        worker = spawnPruneLoopWorker(workerScript, childModulePath, outputDir, limits, progressFile);
        assert.equal(await worker.waitReady(), true, `${label} prune worker did not become ready: ${worker.stderr()}`);
        const bgPidFile = join(entryDir, "background.pid");
        const bgResult = await bash.execute(
          "concurrent-lease-bg",
          bash.prepareArguments({ command: `nohup sleep 20 >/dev/null 2>&1 & echo $! > '${bgPidFile}'; echo started` }),
          undefined,
          undefined,
          ctx,
        );
        assert.equal(bgResult.isError, true, `${label} unverified background survivor must fail closed`);
        assert.equal(bgResult.structuredContent.process_group_status, "unknown", label);
        bgPid = Number(readFileSync(bgPidFile, "utf8").trim());
        assert.ok(bgPid > 0, label);
        fullLogPath = String(bgResult.structuredContent.full_output_path ?? "");
        leasePath = `${fullLogPath}.lease`;
        assert.ok(fullLogPath.endsWith(".full.log"), label);
        assert.equal(existsSync(fullLogPath), true, label);
        assert.equal(existsSync(leasePath), true, label);
        const backgroundLease = JSON.parse(readFileSync(leasePath, "utf8"));
        assert.equal(backgroundLease.kind, "background", label);
        assert.equal(Object.prototype.hasOwnProperty.call(backgroundLease, "ownerPid"), false, label);
        assert.match(String(backgroundLease.leaderStartTime), /^\d+$/, label);
        assert.equal(isAlive(bgPid), true, label);
        assert.equal(isAlive(process.pid), true, label);

        const probeLog = join(outputDir, "pi-oppi-compat-probe-0-0-0.full.log");
        writeFileSync(probeLog, "probe\n", { mode: 0o600 });
        const oldSeconds = Date.now() / 1000 - 3600;
        utimesSync(probeLog, oldSeconds, oldSeconds);
        assert.equal(await waitFor(() => !existsSync(probeLog), 4000), true, `${label} prune worker never removed the stale probe log`);
        assert.equal(existsSync(fullLogPath), true, `${label} active background log was wrongly pruned by the concurrent worker`);
        assert.equal(existsSync(leasePath), true, `${label} active background lease was wrongly pruned by the concurrent worker`);

        const foregroundCommand = "for i in 1 2 3 4 5 6 7 8 9 10; do echo \"fg-row-$i-abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz\"; done";
        let activeLogSurvivedAll = true;
        for (let round = 0; round < 6; round += 1) {
          const iterationsBefore = existsSync(progressFile) ? Number(readFileSync(progressFile, "utf8").trim() || "0") : 0;
          const foreground = await bash.execute(
            `concurrent-lease-fg-${round}`,
            bash.prepareArguments({ command: foregroundCommand }),
            undefined,
            undefined,
            ctx,
          );
          assert.equal(foreground.structuredContent.truncated, true, `${label} foreground ${round}`);
          const advanced = await waitFor(
            () => existsSync(progressFile) && Number(readFileSync(progressFile, "utf8").trim() || "0") > iterationsBefore,
            3000,
          );
          assert.equal(advanced, true, `${label} prune worker did not advance during round ${round}`);
          if (!existsSync(fullLogPath) || !existsSync(leasePath) || !isAlive(bgPid)) {
            activeLogSurvivedAll = false;
            break;
          }
        }
        assert.equal(activeLogSurvivedAll, true, `${label} active background log must survive concurrent pruning churn`);
        assert.equal(existsSync(fullLogPath), true, label);
        assert.equal(existsSync(leasePath), true, label);

        const leaseSnapshotPath = join(entryDir, "background-lease-snapshot.json");
        writeFileSync(leaseSnapshotPath, readFileSync(leasePath, "utf8"), { mode: 0o600 });
        try {
          process.kill(bgPid, "SIGKILL");
        } catch {
        }
        assert.equal(await waitFor(() => !isAlive(bgPid), 3000), true, label);
        assert.equal(isAlive(process.pid), true, `${label} host process must still be alive`);
        const evaluated = leaseModule.evaluateLeaseFile(leaseSnapshotPath);
        assert.equal(evaluated.status, "dead", `${label} background lease must be dead immediately even while host is alive`);

        const newerResult = await bash.execute(
          "concurrent-lease-newer",
          bash.prepareArguments({ command: foregroundCommand }),
          undefined,
          undefined,
          ctx,
        );
        assert.equal(newerResult.structuredContent.truncated, true, label);
        assert.equal(
          await waitFor(() => !existsSync(fullLogPath) && !existsSync(leasePath), 4000),
          true,
          `${label} dead background log and lease must become prunable`,
        );
        const workerStderr = worker.stderr();
        const stats = await worker.stop();
        worker = undefined;
        assert.equal(stats.errors, 0, `${label} prune worker reported errors: ${workerStderr}`);
        assert.equal(stats.exitCode, 0, `${label} prune worker exited abnormally: ${stats.exitCode}`);
        assert.ok(stats.iterations >= 5, `${label} prune worker ran too few iterations: ${stats.iterations}`);
        assert.ok(stats.removed >= 1, `${label} prune worker never removed files: ${stats.removed}`);
        await shutdown({}, ctx);
        await command.handler("status", ctx);
        const trackedZero = /trackedProcesses=0/.test(notices.at(-1)?.message ?? "");
        assert.equal(trackedZero, true, label);
        snapshots.push({
          backgroundLeaseKind: backgroundLease.kind,
          hasOwnerPid: Object.prototype.hasOwnProperty.call(backgroundLease, "ownerPid"),
          probeRemovedWhileActive: true,
          activeLogSurvivedAll,
          deadWhileHostAlive: evaluated.status === "dead",
          staleLeaseRemoved: !existsSync(leasePath),
          backgroundLogEvicted: !existsSync(fullLogPath),
          workerRemovedFiles: stats.removed >= 1,
          workerErrorsZero: stats.errors === 0,
          trackedZero,
        });
      } finally {
        if (worker) await worker.stop();
        if (bgPid > 0) {
          for (const target of [bgPid, -bgPid]) {
            try {
              process.kill(target, "SIGKILL");
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
                throw new Error(
                  `Failed to kill background process target ${target}: ${error instanceof Error ? error.message : String(error)}`,
                  { cause: error },
                );
              }
            }
          }
        }
        try {
          await shutdown({}, ctx);
        } catch (error) {
          throw new Error(
            `Failed to shut down /oppi cleanup context: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        }
        await waitFor(() => bgPid === 0 || !isAlive(bgPid), 2000);
      }
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src and single-file extension must match concurrent lease pruning behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: corrupt and unreadable leases plus /proc failures stay fail-closed", async () => {
  const dir = makeTempDir("pi-oppi-lease-failclosed-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src", srcOutputLeaseModule],
    ["extension", singleFileModule],
  ] as const;
  const limits = { maxLogFiles: 0, maxLogBytes: 0, maxLogAgeDays: 0 };
  try {
    for (const [label, mod] of entries) {
      const entryDir = join(dir, label);
      mkdirSync(entryDir, { recursive: true, mode: 0o700 });
      chmodSync(entryDir, 0o700);

      const corruptLog = join(entryDir, "pi-oppi-compat-corrupt.full.log");
      const corruptLease = `${corruptLog}.lease`;
      writeFileSync(corruptLog, "corrupt-log", { mode: 0o600 });
      writeFileSync(corruptLease, "{not valid json", { mode: 0o600 });
      const corruptEval = mod.evaluateLeaseFile(corruptLease);
      assert.equal(corruptEval.status, "unknown", label);

      const unreadableLog = join(entryDir, "pi-oppi-compat-unreadable.full.log");
      const unreadableLease = `${unreadableLog}.lease`;
      writeFileSync(unreadableLog, "unreadable-log", { mode: 0o600 });
      mkdirSync(unreadableLease, { mode: 0o700 });
      const unreadableEval = mod.evaluateLeaseFile(unreadableLease);
      assert.equal(unreadableEval.status, "unknown", label);

      const procLog = join(entryDir, "pi-oppi-compat-proc.full.log");
      const procLease = `${procLog}.lease`;
      writeFileSync(procLog, "proc-log", { mode: 0o600 });
      writeFileSync(
        procLease,
        JSON.stringify({
          schemaVersion: 2,
          kind: "background",
          token: "proc-failure",
          pgid: 424242,
          createdAt: "2026-01-01T00:00:00.000Z",
        }),
        { mode: 0o600 },
      );
      const procErrorOps = {
        scanGroup: () => ({ status: "error", reason: "proc_root_read_failed:EACCES" }),
      };
      const procEval = mod.evaluateLeaseFile(procLease, procErrorOps);
      assert.equal(procEval.status, "unknown", label);
      const procThrowEval = mod.evaluateLeaseFile(procLease, {
        scanGroup: () => {
          throw new Error("proc scan exploded");
        },
      });
      assert.equal(procThrowEval.status, "unknown", label);

      const runningLog = join(entryDir, "pi-oppi-compat-running.full.log");
      const runningLease = `${runningLog}.lease`;
      writeFileSync(runningLog, "running-log", { mode: 0o600 });
      writeFileSync(
        runningLease,
        JSON.stringify({
          schemaVersion: 2,
          kind: "running",
          token: "proc-failure-running",
          ownerPid: process.pid,
          createdAt: "2026-01-01T00:00:00.000Z",
        }),
        { mode: 0o600 },
      );
      const runningEval = mod.evaluateLeaseFile(runningLease, {
        readSingleProcess: () => ({ status: "error", reason: "proc_unreadable" }),
      });
      assert.equal(runningEval.status, "unknown", label);

      const pruneResult = mod.pruneOutputLogs(entryDir, limits, {
        procOps: {
          scanGroup: () => ({ status: "error", reason: "proc_root_read_failed:EACCES" }),
          readSingleProcess: () => ({ status: "error", reason: "proc_unreadable" }),
        },
      });
      const allLogs = [corruptLog, unreadableLog, procLog, runningLog];
      const allLeases = [corruptLease, unreadableLease, procLease, runningLease];
      for (const logPath of allLogs) assert.equal(existsSync(logPath), true, `${label} log wrongly deleted: ${logPath}`);
      for (const lease of allLeases) assert.equal(existsSync(lease), true, `${label} lease wrongly deleted: ${lease}`);
      assert.equal(pruneResult.removedFiles.includes(corruptLog), false, label);
      assert.equal(pruneResult.removedFiles.includes(unreadableLog), false, label);
      assert.equal(pruneResult.removedFiles.includes(procLog), false, label);
      assert.equal(pruneResult.removedFiles.includes(runningLog), false, label);
      assert.equal(pruneResult.removedStaleLeases.length, 0, label);
      assert.ok(pruneResult.retainedUnknown >= 4, `${label} retainedUnknown=${pruneResult.retainedUnknown}`);

      snapshots.push({
        corruptUnknown: corruptEval.status === "unknown",
        unreadableUnknown: unreadableEval.status === "unknown",
        procErrorUnknown: procEval.status === "unknown",
        procThrowUnknown: procThrowEval.status === "unknown",
        runningUnknown: runningEval.status === "unknown",
        logsPreserved: allLogs.every((logPath) => existsSync(logPath)),
        leasesPreserved: allLeases.every((lease) => existsSync(lease)),
        removedFiles: pruneResult.removedFiles.length,
        removedStaleLeases: pruneResult.removedStaleLeases.length,
        retainedUnknownAtLeastFour: pruneResult.retainedUnknown >= 4,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src and single-file extension must match fail-closed lease behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: abort and timeout remain primary over run log read failures", { timeout: 120000 }, async () => {
  const dir = makeTempDir("pi-oppi-combined-errors-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const slug = label.startsWith("src/") ? "modular" : "single";
      const entryDir = join(dir, slug);
      mkdirSync(entryDir, { recursive: true });

      const abortOut = join(entryDir, "abort-read-out");
      const abortMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: abortOut });
      const { ctx: abortCtx, notices: abortNotices } = makeMockCtx({ cwd: entryDir });
      const abortBash = abortMock.tools.get("bash");
      const abortCommand = abortMock.commands.get("oppi");
      const abortShutdown = firstHook(abortMock, "session_shutdown");
      const pidFile = join(entryDir, "abort-read.pid");
      const controller = new AbortController();
      const originalKill = process.kill;
      let swallowPgid = 0;
      let shellPid = 0;
      let abortError: Error | undefined;
      let abortTrackedAfter = false;
      try {
        const pending = abortBash.execute(
          "combined-abort-read",
          abortBash.prepareArguments({
            command: `logPath="$(readlink /proc/$$/fd/1)"; chmod 000 "$logPath"; echo $$ > '${pidFile}'; sleep 15`,
            timeout: 20,
          }),
          controller.signal,
          undefined,
          abortCtx,
        );
        const wrote = await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0, 3000);
        assert.equal(wrote, true, label);
        shellPid = Number(readFileSync(pidFile, "utf8").trim());
        assert.ok(shellPid > 0, label);
        swallowPgid = shellPid;
        (process as any).kill = function (pid: any, signal?: any) {
          if (swallowPgid !== 0 && pid === -swallowPgid) return true;
          return (originalKill as any).call(process, pid, signal);
        };
        controller.abort();
        try {
          await pending;
        } catch (error) {
          abortError = error as Error;
        }
        assert.ok(abortError, `${label} abort with read failure must reject`);
        const message = abortError!.message;
        assert.match(message, /Command aborted/, label);
        assert.match(message, /Residual process group/, label);
        assert.match(message, new RegExp(`PGID ${shellPid}`), label);
        assert.match(message, /surviving process/, label);
        assert.match(message, /Failed to read run output log/, label);
        assert.match(message, /Run output log unavailable/, label);
        assert.ok(abortError!.cause instanceof Error, label);
        assert.equal(isAlive(shellPid), true, label);
        (process as any).kill = originalKill;
        swallowPgid = 0;
        await abortCommand.handler("status", abortCtx);
        abortTrackedAfter = /trackedProcesses=1/.test(abortNotices.at(-1)?.message ?? "");
        assert.equal(abortTrackedAfter, true, label);
      } finally {
        (process as any).kill = originalKill;
        swallowPgid = 0;
        await abortShutdown({}, abortCtx).catch(() => {});
        if (shellPid > 0 && isAlive(shellPid)) {
          try {
            process.kill(-shellPid, "SIGKILL");
          } catch {
          }
          try {
            process.kill(shellPid, "SIGKILL");
          } catch {
          }
        }
        await waitFor(() => shellPid === 0 || !isAlive(shellPid), 3000);
      }

      const timeoutOut = join(entryDir, "timeout-read-out");
      const timeoutMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: timeoutOut });
      const { ctx: timeoutCtx, notices: timeoutNotices } = makeMockCtx({ cwd: entryDir });
      const timeoutBash = timeoutMock.tools.get("bash");
      const timeoutCommand = timeoutMock.commands.get("oppi");
      let timeoutError: Error | undefined;
      try {
        await timeoutBash.execute(
          "combined-timeout-read",
          timeoutBash.prepareArguments({
            command: `logPath="$(readlink /proc/$$/fd/1)"; chmod 000 "$logPath"; echo started; sleep 15`,
            timeout: 0.5,
          }),
          undefined,
          undefined,
          timeoutCtx,
        );
      } catch (error) {
        timeoutError = error as Error;
      }
      assert.ok(timeoutError, `${label} timeout with read failure must reject`);
      const timeoutMessage = timeoutError!.message;
      assert.match(timeoutMessage, /timed out after 0\.5 seconds/, label);
      assert.match(timeoutMessage, /Process group terminated/, label);
      assert.match(timeoutMessage, /Failed to read run output log/, label);
      assert.match(timeoutMessage, /Run output log unavailable/, label);
      assert.ok(timeoutError!.cause instanceof Error, label);
      await timeoutCommand.handler("status", timeoutCtx);
      const timeoutTrackedZero = /trackedProcesses=0/.test(timeoutNotices.at(-1)?.message ?? "");
      assert.equal(timeoutTrackedZero, true, label);
      const timeoutLeftovers = readdirSync(timeoutOut).filter((name: string) => name.endsWith(".log") || name.endsWith(".lease")).length;
      assert.equal(timeoutLeftovers, 0, label);

      snapshots.push({
        abortRejected: Boolean(abortError),
        abortPrimary: /Command aborted/.test(abortError?.message ?? ""),
        abortResidual: /Residual process group/.test(abortError?.message ?? "") && /surviving process/.test(abortError?.message ?? ""),
        abortReadFailureReported: /Failed to read run output log/.test(abortError?.message ?? "") && /Run output log unavailable/.test(abortError?.message ?? ""),
        abortCauseIsError: abortError?.cause instanceof Error,
        abortTrackedAfter,
        timeoutRejected: Boolean(timeoutError),
        timeoutPrimary: /timed out after 0\.5 seconds/.test(timeoutError?.message ?? ""),
        timeoutTerminated: /Process group terminated/.test(timeoutError?.message ?? ""),
        timeoutReadFailureReported: /Failed to read run output log/.test(timeoutError?.message ?? "") && /Run output log unavailable/.test(timeoutError?.message ?? ""),
        timeoutCauseIsError: timeoutError?.cause instanceof Error,
        timeoutTrackedZero,
        timeoutLeftovers,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src/index.ts and single-file extension must match combined failure priority");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: late asynchronous previews never call onUpdate after execute returns", async () => {
  const dir = makeTempDir("pi-oppi-late-preview-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src", srcBashEngineModule],
    ["extension", singleFileModule],
  ] as const;
  const FakeType = {
    Object: (properties: Record<string, unknown>) => ({ type: "object", properties }),
    String: (options: unknown) => ({ type: "string", ...(options as object) }),
    Optional: (schema: unknown) => schema,
    Number: (options: unknown) => ({ type: "number", ...(options as object) }),
  };
  try {
    for (const [label, mod] of entries) {
      const entryDir = join(dir, label);
      const outputDir = join(entryDir, "output");
      mkdirSync(outputDir, { recursive: true, mode: 0o700 });
      chmodSync(outputDir, 0o700);
      const tracked: any[] = [];
      const tracker = {
        register(entry: any) {
          tracked.push(entry);
        },
        unregister(pid: number) {
          const index = tracked.findIndex((entry) => entry.pid === pid);
          if (index === -1) return false;
          tracked.splice(index, 1);
          return true;
        },
        isTracked(pid: number) {
          return tracked.some((entry) => entry.pid === pid || entry.pgid === pid);
        },
        list() {
          return [...tracked];
        },
        async terminate(pid: number) {
          return tracker.unregister(pid);
        },
        async terminateAll() {
          const pids = tracked.map((entry) => entry.pid);
          tracked.length = 0;
          return pids;
        },
      };
      const config = { ...createDefaultCompatConfig(join(entryDir, "home")), outputDir, maxLogFiles: 5, maxLogAgeDays: 7 };
      const branch = {
        schemaVersion: 1 as const,
        enabled: true,
        promptMode: "compat" as const,
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const state = {
        config,
        processes: tracker,
        getBranchState: () => branch,
        getMode: () => "on" as const,
        isEnabled: () => true,
        getPromptMode: () => "compat" as const,
        getOutputDir: () => config.outputDir,
      };
      let releasePreview: ((text: string) => void) | undefined;
      const previewReader = (_filePath: string, _maxChars: number): Promise<string> =>
        new Promise<string>((resolvePromise) => {
          releasePreview = resolvePromise;
        });
      const nativeFactory = (cwd: string) => ({
        name: "bash",
        label: "Bash",
        description: "native bash",
        parameters: { type: "object" },
        async execute() {
          return { content: [{ type: "text", text: `native:${cwd}` }] };
        },
      });
      const tool = mod.createCompatBashTool({
        state,
        baseCwd: entryDir,
        nativeFactory,
        Type: FakeType,
        previewReader,
      });
      const updates: any[] = [];
      const pending = tool.execute(
        "late-preview",
        tool.prepareArguments({ command: "echo ready; sleep 0.35" }),
        undefined,
        (update: any) => updates.push(update),
        { cwd: entryDir },
      );
      const started = await waitFor(() => releasePreview !== undefined, 2500);
      assert.equal(started, true, `${label} preview should start before command exit`);
      const result = await pending;
      assert.equal(result.isError, undefined, label);
      assert.match(readAllText(result), /ready/, label);
      const countAfterReturn = updates.length;
      releasePreview!("late preview text");
      await delay(150);
      assert.equal(updates.length, countAfterReturn, `${label} late preview must not call onUpdate after execute returned`);
      for (const update of updates) {
        assert.notEqual(update?.content?.[0]?.text, "late preview text", label);
      }
      assert.equal(tracked.length, 0, label);
      snapshots.push({
        callsAfterReturn: updates.length - countAfterReturn,
        hasLateText: updates.some((update) => update?.content?.[0]?.text === "late preview text"),
        trackedRemaining: tracked.length,
        outputHasReady: /ready/.test(readAllText(result)),
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src and single-file extension must match late preview guard behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: code-point truncation and async preview UTF-8 boundaries stay intact", { timeout: 120000 }, async () => {
  const dir = makeTempDir("pi-oppi-unicode-preview-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const slug = label.startsWith("src/") ? "modular" : "single";
      const entryDir = join(dir, slug);
      mkdirSync(entryDir, { recursive: true });

      const emojiOut = join(entryDir, "emoji-out");
      const emojiMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: emojiOut, PI_OPPI_MAX_OUTPUT_CHARS: "1" });
      const { ctx: emojiCtx, notices: emojiNotices } = makeMockCtx({ cwd: entryDir });
      const emojiBash = emojiMock.tools.get("bash");
      const emojiResult = await emojiBash.execute(
        "unicode-emoji",
        emojiBash.prepareArguments({ command: "printf '😀'" }),
        undefined,
        undefined,
        emojiCtx,
      );
      assert.equal(emojiResult.isError, undefined, label);
      assert.equal(emojiResult.structuredContent.output, "😀", label);
      assert.equal(emojiResult.structuredContent.truncated, false, label);
      assert.equal(readAllText(emojiResult).includes("😀"), true, label);
      assert.equal(readAllText(emojiResult).includes("\uFFFD"), false, label);
      assert.equal(hasLoneSurrogate(readAllText(emojiResult)), false, label);
      await emojiMock.commands.get("oppi").handler("status", emojiCtx);
      const emojiTrackedZero = /trackedProcesses=0/.test(emojiNotices.at(-1)?.message ?? "");

      const boundaryScript = join(entryDir, "preview-boundary.cjs");
      writeFileSync(
        boundaryScript,
        [
          'const fs = require("node:fs");',
          'const prefix = "H".repeat(47) + "\\n";',
          "const lines = [];",
          "for (let i = 0; i < 512; i++) {",
          '  const label = "L" + String(i).padStart(3, "0");',
          '  lines.push("p".repeat(58) + "\\r" + label + "\\n");',
          "}",
          'fs.writeSync(1, prefix + lines.join(""));',
          "setTimeout(() => {}, 450);",
        ].join("\n") + "\n",
      );
      const boundaryOut = join(entryDir, "boundary-out");
      const boundaryMock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: boundaryOut,
        PI_OPPI_MAX_OUTPUT_CHARS: "20000",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: boundaryCtx } = makeMockCtx({ cwd: entryDir });
      const boundaryBash = boundaryMock.tools.get("bash");
      const boundaryUpdates: any[] = [];
      const boundaryResult = await boundaryBash.execute(
        "unicode-preview-boundary",
        boundaryBash.prepareArguments({ command: `node '${boundaryScript}'` }),
        undefined,
        (update: any) => boundaryUpdates.push(update),
        boundaryCtx,
      );
      assert.equal(boundaryResult.isError, undefined, label);
      const boundaryPreviews = boundaryUpdates
        .filter((update) => Array.isArray(update?.content) && update.content.length === 1)
        .map((update) => String(update.content[0]?.text ?? ""));
      assert.ok(boundaryPreviews.length >= 1, `${label} expected boundary preview update`);
      const boundaryStartsComplete = boundaryPreviews.some((text) => text.startsWith("L000\n"));
      const boundaryEndsLast = boundaryPreviews.some((text) => text.endsWith("L511\n"));
      assert.equal(boundaryStartsComplete, true, `${label} offset > 0 line boundary preview dropped its first line`);
      assert.equal(boundaryEndsLast, true, label);

      const utf8Script = join(entryDir, "preview-utf8.cjs");
      writeFileSync(
        utf8Script,
        [
          'const fs = require("node:fs");',
          'fs.writeSync(1, "A".repeat(2000) + "\\n" + "你好".repeat(100) + "\\n");',
          "fs.writeSync(1, Buffer.from([0xe6]));",
          "setTimeout(() => {}, 400);",
        ].join("\n") + "\n",
      );
      const utf8Out = join(entryDir, "preview-utf8-out");
      const utf8Mock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: utf8Out,
        PI_OPPI_MAX_OUTPUT_CHARS: "500",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: utf8Ctx } = makeMockCtx({ cwd: entryDir });
      const utf8Bash = utf8Mock.tools.get("bash");
      const utf8Updates: any[] = [];
      const utf8Result = await utf8Bash.execute(
        "unicode-preview-utf8",
        utf8Bash.prepareArguments({ command: `node '${utf8Script}'` }),
        undefined,
        (update: any) => utf8Updates.push(update),
        utf8Ctx,
      );
      assert.equal(utf8Result.isError, undefined, label);
      const utf8Previews = utf8Updates
        .filter((update) => Array.isArray(update?.content) && update.content.length === 1)
        .map((update) => String(update.content[0]?.text ?? ""));
      assert.ok(utf8Previews.length >= 1, `${label} expected UTF-8 preview update`);
      const previewsNoReplacement = utf8Previews.every((text) => !text.includes("\uFFFD") && !hasLoneSurrogate(text));
      const previewsContainChinese = utf8Previews.some((text) => text.includes("你好"));
      assert.equal(previewsNoReplacement, true, `${label} preview contained replacement or lone surrogate characters`);
      assert.equal(previewsContainChinese, true, label);

      snapshots.push({
        emojiExact: emojiResult.structuredContent.output === "😀",
        emojiNotTruncated: emojiResult.structuredContent.truncated === false,
        emojiReplacementFree: !readAllText(emojiResult).includes("\uFFFD") && !hasLoneSurrogate(readAllText(emojiResult)),
        emojiTrackedZero,
        boundaryStartsComplete,
        boundaryEndsLast,
        previewsNoReplacement,
        previewsContainChinese,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src/index.ts and single-file extension must match Unicode preview behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: edit closest-match echo and compact diff never split surrogate pairs", { timeout: 120000 }, async () => {
  const dir = makeTempDir("pi-oppi-edit-unicode-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const slug = label.startsWith("src/") ? "modular" : "single";
      const entryDir = join(dir, slug);
      mkdirSync(entryDir, { recursive: true });
      const mock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: join(entryDir, "out"),
        PI_OPPI_EDIT_SNIPPET_CHARS: "20",
      });
      const { ctx } = makeMockCtx({ cwd: entryDir });
      const edit = mock.tools.get("edit");

      const longLine = `${"a".repeat(196)}😀${"b".repeat(20)}`;
      writeFileSync(join(entryDir, "match-emoji.txt"), `${longLine}\n`);
      let mismatch: any;
      await assert.rejects(
        edit.execute(
          "edit-unicode-match",
          edit.prepareArguments({
            path: "match-emoji.txt",
            edits: [{ oldText: `${"a".repeat(196)}😀${"c".repeat(5)}`, newText: "x" }],
          }),
          undefined,
          undefined,
          ctx,
        ),
        (error: any) => {
          mismatch = error;
          return true;
        },
      );
      assert.ok(mismatch instanceof Error, label);
      const closest = mismatch.closestMatch;
      assert.ok(closest, `${label} missing closestMatch`);
      assert.equal(closest.lineNumber, 1, label);
      assert.equal(closest.lineText, `${"a".repeat(196)}😀...`, label);
      assert.equal(codePointCount(closest.lineText), 200, label);
      assert.equal(hasLoneSurrogate(closest.lineText), false, label);
      assert.equal(mismatch.message.includes(closest.lineText), true, label);

      writeFileSync(join(entryDir, "emoji-diff.txt"), `${"😀".repeat(30)}\n`);
      const editResult = await edit.execute(
        "edit-unicode-diff",
        edit.prepareArguments({
          path: "emoji-diff.txt",
          edits: [{ oldText: "😀".repeat(30), newText: "🚀".repeat(30) }],
        }),
        undefined,
        undefined,
        ctx,
      );
      const text = readAllText(editResult);
      const [header, ...diffLines] = text.split("\n");
      const diffText = diffLines.join("\n");
      assert.equal(header, "Edited emoji-diff.txt (1 replacement)", label);
      assert.equal(hasLoneSurrogate(text), false, label);
      assert.ok(codePointCount(diffText) <= 20, `${label} compact diff exceeded limit: ${JSON.stringify(diffText)}`);
      assert.match(diffText, /truncated/, label);
      assert.equal(typeof editResult.details?.diff, "string", label);
      assert.equal(hasLoneSurrogate(String(editResult.details?.diff ?? "")), false, label);

      snapshots.push({
        closestLine: closest.lineText,
        closestLineNumber: closest.lineNumber,
        closestCodePoints: codePointCount(closest.lineText),
        closestNoLoneSurrogate: !hasLoneSurrogate(closest.lineText),
        header,
        compactDiffWithinLimit: codePointCount(diffText) <= 20,
        compactDiffNoLoneSurrogate: !hasLoneSurrogate(diffText),
        compactDiffNoticed: /truncated/.test(diffText),
        detailsDiffString: typeof editResult.details?.diff === "string",
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src/index.ts and single-file extension must match edit Unicode behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: edit prepareArguments aggregates all nested and top-level issues and keeps range", async () => {
  const dir = makeTempDir("pi-oppi-multi-edit-errors-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  const range = { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } };
  try {
    for (const [label, module] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true });
      const mock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: join(entryDir, "out") });
      const edit = mock.tools.get("edit");
      let message = "";
      try {
        edit.prepareArguments({
          edits: [
            { oldText: "a", newText: "b", foo: 1 },
            { oldText: "c", newText: "d", bar: 2 },
            "not-an-object",
          ],
          extraTop: true,
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      assert.match(message, /missing required parameter\(s\): path/, label);
      assert.match(message, /unknown parameter\(s\): extraTop/, label);
      assert.match(message, /unknown parameter\(s\) in edits\[0\]: foo/, label);
      assert.match(message, /unknown parameter\(s\) in edits\[1\]: bar/, label);
      assert.match(message, /edits\[2\] must be an object, received string/, label);
      assert.match(message, /Expected keys: oldText, newText, range/, label);
      assert.match(message, /path \(required\)/, label);
      assert.match(message, /edits \(optional\)/, label);

      const valid: any = edit.prepareArguments({
        file_path: "a.ts",
        edits: [{ old_string: "a", new_string: "b", range }],
      });
      assert.deepEqual(valid, { path: "a.ts", edits: [{ oldText: "a", newText: "b", range }] }, label);
      assert.strictEqual(valid.edits[0].range, range, label);
      snapshots.push({
        missingPath: /missing required parameter\(s\): path/.test(message),
        unknownTop: /unknown parameter\(s\): extraTop/.test(message),
        unknownFirst: /unknown parameter\(s\) in edits\[0\]: foo/.test(message),
        unknownSecond: /unknown parameter\(s\) in edits\[1\]: bar/.test(message),
        nonObjectItem: /edits\[2\] must be an object, received string/.test(message),
        expectedKeys: /Expected keys: oldText, newText, range/.test(message),
        validShape: JSON.stringify(valid),
        rangePreserved: valid.edits[0].range === range,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src/index.ts and single-file extension must match multi-edit error aggregation");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: regular-file guards never recursively delete directories or symlinks", async () => {
  const dir = makeTempDir("pi-oppi-safe-unlink-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src", srcOutputLeaseModule],
    ["extension", singleFileModule],
  ] as const;
  const limits = { maxLogFiles: 0, maxLogBytes: 0, maxLogAgeDays: 0 };
  try {
    for (const [label, mod] of entries) {
      const entryDir = join(dir, label);
      mkdirSync(entryDir, { recursive: true, mode: 0o700 });
      chmodSync(entryDir, 0o700);

      const directoryLog = join(entryDir, "pi-oppi-compat-dir.full.log");
      mkdirSync(directoryLog, { mode: 0o700 });
      const keepFile = join(directoryLog, "keep.txt");
      writeFileSync(keepFile, "keep");
      const directorySafe = mod.safeUnlinkOwnFile(directoryLog, entryDir);
      assert.equal(directorySafe, false, label);

      const target = join(entryDir, "target.txt");
      writeFileSync(target, "precious");
      const symlinkLog = join(entryDir, "pi-oppi-compat-link.full.log");
      symlinkSync(target, symlinkLog);
      const symlinkSafe = mod.safeUnlinkOwnFile(symlinkLog, entryDir);
      assert.equal(symlinkSafe, false, label);

      const result = mod.pruneOutputLogs(entryDir, limits);
      assert.equal(existsSync(directoryLog), true, label);
      assert.equal(statSync(directoryLog).isDirectory(), true, label);
      assert.equal(readFileSync(keepFile, "utf8"), "keep", label);
      assert.equal(lstatSync(symlinkLog).isSymbolicLink(), true, label);
      assert.equal(readFileSync(target, "utf8"), "precious", label);
      assert.equal(result.removedFiles.includes(directoryLog), false, label);
      assert.equal(result.removedFiles.includes(symlinkLog), false, label);

      snapshots.push({
        directorySafeUnlink: directorySafe,
        symlinkSafeUnlink: symlinkSafe,
        directoryRetained: existsSync(directoryLog) && statSync(directoryLog).isDirectory(),
        directoryChildRetained: readFileSync(keepFile, "utf8") === "keep",
        symlinkRetained: lstatSync(symlinkLog).isSymbolicLink(),
        symlinkTargetRetained: readFileSync(target, "utf8") === "precious",
        removedFileCount: result.removedFiles.length,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src and single-file extension must match regular-file deletion guards");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: throwing and rejecting onUpdate callbacks are isolated and log creation failures are contextual", { timeout: 120000 }, async () => {
  const dir = makeTempDir("pi-oppi-callback-failures-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const slug = label.startsWith("src/") ? "modular" : "single";
      const entryDir = join(dir, slug);
      mkdirSync(entryDir, { recursive: true });
      const command = "for i in 1 2 3; do echo tick-$i; sleep 0.12; done";

      const syncOut = join(entryDir, "sync-update-out");
      const syncMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: syncOut, PI_OPPI_MAX_OUTPUT_CHARS: "200" });
      const { ctx: syncCtx, notices: syncNotices } = makeMockCtx({ cwd: entryDir });
      const syncBash = syncMock.tools.get("bash");
      const syncResult = await syncBash.execute(
        "throwing-onupdate",
        syncBash.prepareArguments({ command }),
        undefined,
        () => {
          throw new Error("sync onUpdate boom");
        },
        syncCtx,
      );
      assert.equal(syncResult.isError, undefined, label);
      assert.match(readAllText(syncResult), /tick-3/, label);
      await syncMock.commands.get("oppi").handler("status", syncCtx);
      const syncTrackedZero = /trackedProcesses=0/.test(syncNotices.at(-1)?.message ?? "");
      const syncLeftovers = readdirSync(syncOut).filter((name: string) => name.endsWith(".log") || name.endsWith(".lease")).length;
      assert.equal(syncTrackedZero, true, label);
      assert.equal(syncLeftovers, 0, label);

      const asyncOut = join(entryDir, "async-update-out");
      const asyncMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: asyncOut, PI_OPPI_MAX_OUTPUT_CHARS: "200" });
      const { ctx: asyncCtx, notices: asyncNotices } = makeMockCtx({ cwd: entryDir });
      const asyncBash = asyncMock.tools.get("bash");
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);
      let asyncResult: any;
      try {
        asyncResult = await asyncBash.execute(
          "rejecting-onupdate",
          asyncBash.prepareArguments({ command }),
          undefined,
          () => Promise.reject(new Error("async onUpdate rejection")),
          asyncCtx,
        );
        await delay(100);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
      assert.equal(asyncResult.isError, undefined, label);
      assert.match(readAllText(asyncResult), /tick-3/, label);
      assert.equal(unhandled.length, 0, label);
      await asyncMock.commands.get("oppi").handler("status", asyncCtx);
      const asyncTrackedZero = /trackedProcesses=0/.test(asyncNotices.at(-1)?.message ?? "");
      const asyncLeftovers = readdirSync(asyncOut).filter((name: string) => name.endsWith(".log") || name.endsWith(".lease")).length;
      assert.equal(asyncTrackedZero, true, label);
      assert.equal(asyncLeftovers, 0, label);

      const readonlyDir = join(entryDir, "readonly-output");
      mkdirSync(readonlyDir, { recursive: true, mode: 0o500 });
      chmodSync(readonlyDir, 0o500);
      let createError: Error | undefined;
      let createTrackedZero = false;
      let createEntries = -1;
      try {
        const readonlyMock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: readonlyDir });
        const { ctx: readonlyCtx, notices: readonlyNotices } = makeMockCtx({ cwd: entryDir });
        const readonlyBash = readonlyMock.tools.get("bash");
        try {
          await readonlyBash.execute(
            "log-create-failure",
            readonlyBash.prepareArguments({ command: "echo nope" }),
            undefined,
            undefined,
            readonlyCtx,
          );
        } catch (error) {
          createError = error as Error;
        }
        assert.ok(createError, `${label} expected log creation failure`);
        assert.match(createError!.message, /Failed to create bash output log/, label);
        assert.ok(createError!.message.includes(readonlyDir), label);
        await readonlyMock.commands.get("oppi").handler("status", readonlyCtx);
        createTrackedZero = /trackedProcesses=0/.test(readonlyNotices.at(-1)?.message ?? "");
        createEntries = readdirSync(readonlyDir).length;
        assert.equal(createTrackedZero, true, label);
        assert.equal(createEntries, 0, label);
      } finally {
        chmodSync(readonlyDir, 0o700);
      }

      snapshots.push({
        syncResultOk: syncResult.isError === undefined,
        syncHasTick3: /tick-3/.test(readAllText(syncResult)),
        syncTrackedZero,
        syncLeftovers,
        asyncResultOk: asyncResult.isError === undefined,
        asyncHasTick3: /tick-3/.test(readAllText(asyncResult)),
        asyncUnhandled: unhandled.length,
        asyncTrackedZero,
        asyncLeftovers,
        logCreateContextual: Boolean(createError && /Failed to create bash output log/.test(createError.message) && createError.message.includes(readonlyDir)),
        logCreateTrackedZero: createTrackedZero,
        logCreateEntries: createEntries,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src/index.ts and single-file extension must match callback and log creation failures");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: tracker stops before SIGKILL and keeps the lease when identity turns unknown after SIGTERM", async () => {
  const dir = makeTempDir("pi-oppi-sigterm-unknown-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src", srcStatePromptModule],
    ["extension", singleFileModule],
  ] as const;
  try {
    for (const [label, mod] of entries) {
      const entryDir = join(dir, label);
      mkdirSync(entryDir, { recursive: true });
      const logPath = join(entryDir, "pi-oppi-compat-unknown.full.log");
      const leasePath = `${logPath}.lease`;
      writeFileSync(leasePath, "{}", { mode: 0o600 });
      const signals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
      let verifyCalls = 0;
      const tracker = mod.createProcessTracker({
        killGroup(pgid: number, signal: NodeJS.Signals | 0) {
          signals.push({ pgid, signal });
        },
        verifyIdentity() {
          verifyCalls += 1;
          return verifyCalls === 1 ? "matched" : "unknown";
        },
        waitMs() {},
      });
      const entry = {
        pid: 992001,
        pgid: 992001,
        command: "sleep 992001",
        startedAt: "2026-01-01T00:00:00.000Z",
        startTime: "100",
        logPath,
      };
      tracker.register(entry);
      const result = await tracker.terminate(entry.pid, "SIGTERM");
      const nonZeroSignals = signals.filter((call) => call.signal !== 0);
      assert.equal(result, false, label);
      assert.deepEqual(nonZeroSignals.map((call) => call.signal), ["SIGTERM"], label);
      assert.equal(tracker.isTracked(entry.pid), true, label);
      assert.equal(existsSync(leasePath), true, label);
      snapshots.push({
        result,
        nonZeroSignals: nonZeroSignals.map((call) => call.signal),
        tracked: tracker.isTracked(entry.pid),
        leaseExists: existsSync(leasePath),
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "src and single-file extension must match unknown-after-SIGTERM behavior");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: src/index.ts and extension expose the identical public export surface with whitelisted imports", () => {
  const expectedRuntimeExports = [
    "BRANCH_STATE_ENTRY_TYPE",
    "BRANCH_STATE_SCHEMA_VERSION",
    "COMPAT_DEFAULTS",
    "COMPAT_ENV_KEYS",
    "COMPAT_INSTRUCTIONS",
    "DEFAULT_COMPAT_OUTPUT_SUBPATH",
    "DEFAULT_TRUNCATION_STRATEGY",
    "FULL_LOG_SUFFIX",
    "GUIDELINES_SECTION_KEY",
    "HARNESS_GUIDELINES_SECTION",
    "HARNESS_TOOLS_SECTION",
    "LEASE_SCHEMA_VERSION",
    "LEASE_SUFFIX",
    "OWN_LOG_PREFIX",
    "PROMPT_SECTION_ID",
    "RUN_LOG_SUFFIX",
    "SUBDIR_NAME",
    "TOOLS_SECTION_KEY",
    "applyCompatSystemPrompt",
    "checkRecordedProcessAlive",
    "codePointBigrams",
    "codePointLength",
    "collapseCarriageReturns",
    "countLines",
    "createCompatBashTool",
    "createCompatEditTool",
    "createCompatReadTool",
    "createCompatRuntimeState",
    "createCompatWriteTool",
    "createDefaultCompatConfig",
    "createProcessTracker",
    "default",
    "defaultCompatOutputDir",
    "detectTruncationStrategy",
    "ensurePrivateOutputDir",
    "errorCode",
    "errorMessage",
    "evaluateLeaseFile",
    "findClosestLineMatch",
    "formatCompactEditDiff",
    "isLiveProcState",
    "isOwnFullLogFileName",
    "isOwnLeaseFileName",
    "isOwnLogFileName",
    "isPositiveInteger",
    "isRecord",
    "leasePathFor",
    "loadCompatConfig",
    "normalizeArgsWithAliases",
    "parseProcStatText",
    "parseSigintIgnoredMask",
    "prepareBashArguments",
    "pruneOutputLogs",
    "publishFullLogWithLease",
    "readBoundedFileText",
    "readProcStatStrict",
    "readSigintIgnored",
    "registerStateAndPromptHooks",
    "safeUnlinkOwnFile",
    "scanProcessGroup",
    "signalGroupVerified",
    "sliceCodePoints",
    "snapshotGroupIdentity",
    "terminateForegroundKeepBackground",
    "terminateGroupVerified",
    "trimIncompleteUtf8End",
    "trimIncompleteUtf8Start",
    "truncateCodePointsEnd",
    "truncateOutputHeadTail",
    "truncateOutputTailOnly",
    "unlinkOwnFileChecked",
    "verifyGroupIdentity",
    "writeLeaseAtomic",
  ];
  const modularExports = Object.keys(modularModule).sort();
  const singleExports = Object.keys(singleFileModule).sort();
  const expectedNamedExports = expectedRuntimeExports.filter((name) => name !== "default");
  assert.equal(expectedRuntimeExports.length, 73, "expected runtime export surface must be locked to 73 keys");
  assert.equal(expectedNamedExports.length, 72, "expected named runtime exports must be locked to 72 keys");
  assert.equal(modularExports.length, 73, "src/index.ts must expose exactly 72 named exports plus default");
  assert.equal(singleExports.length, 73, "extension/pi-oppi-compat.ts must expose exactly 72 named exports plus default");
  assert.equal(modularExports.filter((name) => name !== "default").length, 72);
  assert.equal(singleExports.filter((name) => name !== "default").length, 72);
  assert.deepEqual(modularExports, expectedRuntimeExports, "src/index.ts runtime export key set changed");
  assert.deepEqual(singleExports, expectedRuntimeExports, "extension/pi-oppi-compat.ts runtime export key set changed");
  assert.deepEqual(singleExports, modularExports, "src/index.ts and extension/pi-oppi-compat.ts must expose identical exports");
  assert.ok(modularExports.includes("default"));
  for (const required of [
    "createCompatBashTool",
    "createCompatReadTool",
    "createCompatEditTool",
    "createCompatWriteTool",
    "registerStateAndPromptHooks",
    "createProcessTracker",
    "verifyGroupIdentity",
    "pruneOutputLogs",
    "publishFullLogWithLease",
    "evaluateLeaseFile",
    "ensurePrivateOutputDir",
    "readBoundedFileText",
    "truncateOutputHeadTail",
    "HARNESS_GUIDELINES_SECTION",
    "HARNESS_TOOLS_SECTION",
  ]) {
    assert.ok(modularExports.includes(required), `missing export ${required}`);
  }
  assert.equal(typeof modularModule.default, "function");
  assert.equal(typeof singleFileModule.default, "function");

  const generated = readFileSync(SINGLE_FILE, "utf8");
  const specifiers = new Set<string>();
  for (const match of generated.matchAll(/^(?:import|export)[^;]*?from\s+["']([^"']+)["'];?/gm)) {
    specifiers.add(match[1]!);
  }
  for (const specifier of specifiers) {
    assert.equal(specifier.startsWith("."), false, `generated extension has relative import: ${specifier}`);
    assert.ok(
      specifier.startsWith("node:") || specifier === "@earendil-works/pi-coding-agent" || specifier === "typebox",
      `generated extension imports non-whitelisted module: ${specifier}`,
    );
  }
  assert.doesNotMatch(generated, /\brequire\s*\(/);
});

test("dual-entry equivalence: large CR-heavy log with a long first line truncates once with exact omitted counts", async () => {
  const dir = makeTempDir("pi-oppi-large-long-first-line-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    const longFirstLine = `FIRST-MARKER-${"a".repeat(5000)}`;
    const lastLine = "LAST-LINE-MARKER-abcdefghijklmnopqrstuvwxyz";
    const chunks: string[] = [`${longFirstLine}\n`];
    for (let index = 1; index <= 8000; index += 1) {
      chunks.push(`${"junk".repeat(20)}\rprogress-${String(index).padStart(5, "0")}\n`);
    }
    chunks.push(`${lastLine}\n`);
    const raw = chunks.join("");
    const expectedCollapsed = modularModule.collapseCarriageReturns(raw);
    const expectedLines = modularModule.countLines(expectedCollapsed);
    for (const [label, mod] of entries) {
      const filePath = join(dir, label.startsWith("src/") ? "modular-large.txt" : "single-large.txt");
      writeFileSync(filePath, raw);
      assert.ok(statSync(filePath).size > 512 * 1024, label);
      const streamed = mod.readBoundedFileText(filePath, 600, "head-tail");
      const expected = mod.truncateOutputHeadTail(expectedCollapsed, 600, expectedLines);
      assert.equal(streamed.totalLines, expectedLines, label);
      assert.equal(streamed.outputLines, expected.outputLines, label);
      assert.equal(streamed.outputBytes, expected.outputBytes, label);
      assert.equal(streamed.content, expected.text, `${label} streaming content drifted from single-pass truncation`);
      assert.equal(streamed.text, expected.displayText, `${label} streaming display text drifted from single-pass truncation`);
      assert.equal(streamed.firstLineExceedsLimit, expected.firstLineExceedsLimit, label);
      assert.equal(streamed.content.includes("\r"), false, label);
      assert.ok(streamed.text.includes(lastLine), label);
      const banner = /\[omitted (\d+) lines \/ (\d+) chars\]/.exec(streamed.text);
      if (banner === null) throw new Error(`${label} missing omission banner`);
      assert.equal(Number(banner[1]), expectedLines - streamed.outputLines, `${label} omitted line count mismatch`);
      assert.equal(
        Number(banner[2]),
        modularModule.codePointLength(expectedCollapsed) - modularModule.codePointLength(streamed.content),
        `${label} omitted char count mismatch`,
      );
      snapshots.push({
        totalLines: streamed.totalLines,
        outputLines: streamed.outputLines,
        firstLineExceedsLimit: streamed.firstLineExceedsLimit,
        contentMatchesSinglePass: streamed.content === expected.text,
        displayMatchesSinglePass: streamed.text === expected.displayText,
        bannerLines: banner[1],
        bannerChars: banner[2],
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "large CR log truncation must match across both entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: busy /oppi cleanup preserves running foreground commands and only reclaims tracked background groups", { timeout: 90000 }, async () => {
  const dir = makeTempDir("pi-oppi-busy-cleanup-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true });
      const outputDir = join(entryDir, "output");
      mkdirSync(outputDir, { recursive: true, mode: 0o700 });
      chmodSync(outputDir, 0o700);
      const mock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: outputDir,
        PI_OPPI_MAX_OUTPUT_CHARS: "200",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx, notices } = makeMockCtx({ cwd: entryDir, idle: false });
      const bash = mock.tools.get("bash");
      const oppi = mock.commands.get("oppi");
      const shutdown = firstHook(mock, "session_shutdown");
      const bgPidFile = join(entryDir, "tracked-bg.pid");
      const bgShellPidFile = join(entryDir, "tracked-bg-shell.pid");
      const fgPidFile = join(entryDir, "foreground.pid");
      let bgPid = 0;
      let bgShellPid = 0;
      let fgPid = 0;
      try {
        await assert.rejects(
          bash.execute(
            "busy-bg-preserve",
            bash.prepareArguments({
              command: `nohup sleep 15 >/dev/null 2>&1 & echo $! > '${bgPidFile}'; echo $$ > '${bgShellPidFile}'; sleep 15`,
              timeout: 0.5,
            }),
            undefined,
            undefined,
            ctx,
          ),
          /Background processes preserved/,
          label,
        );
        bgPid = Number(readFileSync(bgPidFile, "utf8").trim());
        bgShellPid = Number(readFileSync(bgShellPidFile, "utf8").trim());
        assert.ok(bgPid > 0 && bgShellPid > 0, label);
        assert.equal(await waitFor(() => !isAlive(bgShellPid), 3000), true, `${label} timed-out shell must exit`);
        assert.equal(isAlive(bgPid), true, `${label} background survivor must be alive before cleanup`);
        await oppi.handler("status", ctx);
        const statusBefore = notices.at(-1)?.message ?? "";
        assert.match(statusBefore, /trackedProcesses=1/, label);

        const pendingForeground = bash.execute(
          "busy-fg",
          bash.prepareArguments({ command: `echo $$ > '${fgPidFile}'; echo fg-start; sleep 1.5; echo fg-done` }),
          undefined,
          undefined,
          ctx,
        );
        const foregroundStarted = await waitFor(
          () =>
            existsSync(fgPidFile)
            && readFileSync(fgPidFile, "utf8").trim().length > 0
            && readdirSync(outputDir).some((name: string) => name.endsWith(".run.log")),
          4000,
        );
        assert.equal(foregroundStarted, true, `${label} foreground command never started`);
        fgPid = Number(readFileSync(fgPidFile, "utf8").trim());
        assert.ok(fgPid > 0 && isAlive(fgPid), label);

        await oppi.handler("cleanup", ctx);
        const cleanupMessage = notices.at(-1)?.message ?? "";
        assert.match(cleanupMessage, /terminated 1 tracked process group\(s\)/, label);
        assert.match(cleanupMessage, /running foreground commands are unaffected/, label);
        assert.equal(isAlive(fgPid), true, `${label} cleanup must not kill the running foreground command`);
        assert.equal(
          await waitFor(() => !isAlive(bgPid), 3000),
          true,
          `${label} cleanup must terminate the tracked background group`,
        );
        const foregroundResult = await pendingForeground;
        assert.equal(foregroundResult.isError, undefined, label);
        assert.match(readAllText(foregroundResult), /fg-start/, label);
        assert.match(readAllText(foregroundResult), /fg-done/, label);
        await oppi.handler("status", ctx);
        const statusAfter = notices.at(-1)?.message ?? "";
        assert.match(statusAfter, /trackedProcesses=0/, label);
        snapshots.push({
          cleanupTerminatedOne: /terminated 1 tracked process group\(s\)/.test(cleanupMessage),
          foregroundUnaffectedMentioned: cleanupMessage.includes("running foreground commands are unaffected"),
          backgroundStopped: !isAlive(bgPid),
          foregroundCompleted: /fg-done/.test(readAllText(foregroundResult)),
          trackedZero: /trackedProcesses=0/.test(statusAfter),
        });
      } finally {
        await shutdown({}, ctx);
        if (bgPid > 0 && isAlive(bgPid)) {
          try {
            process.kill(-bgPid, "SIGKILL");
          } catch {
            try {
              process.kill(bgPid, "SIGKILL");
            } catch {
            }
          }
        }
        if (fgPid > 0 && isAlive(fgPid)) {
          try {
            process.kill(-fgPid, "SIGKILL");
          } catch {
            try {
              process.kill(fgPid, "SIGKILL");
            } catch {
            }
          }
        }
      }
    }
    assert.deepEqual(snapshots[0], snapshots[1], "busy cleanup behavior must match across entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: same-session exited background logs lose protection and are pruned without an external cleaner", async () => {
  const dir = makeTempDir("pi-oppi-same-session-dead-log-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true });
      const outputDir = join(entryDir, "output");
      mkdirSync(outputDir, { recursive: true, mode: 0o700 });
      chmodSync(outputDir, 0o700);
      const mock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: outputDir,
        PI_OPPI_MAX_OUTPUT_CHARS: "200",
        PI_OPPI_MAX_LOG_FILES: "1",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx, notices } = makeMockCtx({ cwd: entryDir });
      const bash = mock.tools.get("bash");
      const shutdown = firstHook(mock, "session_shutdown");
      const bgPidFile = join(entryDir, "dead-bg.pid");
      let bgPid = 0;
      try {
        const bgResult = await bash.execute(
          "same-session-dead-bg",
          bash.prepareArguments({ command: `nohup sleep 20 >/dev/null 2>&1 & echo $! > '${bgPidFile}'; echo started-bg` }),
          undefined,
          undefined,
          ctx,
        );
        assert.equal(bgResult.isError, true, label);
        assert.equal(bgResult.structuredContent.process_group_status, "unknown", label);
        bgPid = Number(readFileSync(bgPidFile, "utf8").trim());
        assert.ok(bgPid > 0, label);
        const deadLog = String(bgResult.structuredContent.full_output_path ?? "");
        const deadLease = `${deadLog}.lease`;
        assert.ok(deadLog.endsWith(".full.log"), label);
        assert.equal(existsSync(deadLog), true, label);
        assert.equal(existsSync(deadLease), true, label);
        await mock.commands.get("oppi").handler("status", ctx);
        assert.match(notices.at(-1)?.message ?? "", /trackedProcesses=1/, label);

        process.kill(bgPid, "SIGKILL");
        assert.equal(await waitFor(() => !isAlive(bgPid), 3000), true, `${label} background process did not exit`);
        const oldSeconds = Date.now() / 1000 - 3600;
        utimesSync(deadLog, oldSeconds, oldSeconds);

        const truncatingCommand = "i=0; while [ $i -lt 200 ]; do i=$((i+1)); echo \"fresh-row-$i-abcdefghijklmnopqrstuvwxyz\"; done";
        const fresh = await bash.execute(
          "same-session-fresh-log",
          bash.prepareArguments({ command: truncatingCommand }),
          undefined,
          undefined,
          ctx,
        );
        assert.equal(fresh.structuredContent.truncated, true, label);
        const freshPath = String(fresh.structuredContent.full_output_path ?? "");
        assert.ok(freshPath.endsWith(".full.log"), label);
        assert.equal(existsSync(freshPath), true, label);
        assert.equal(existsSync(deadLog), false, `${label} dead background log must lose protection and be pruned`);
        assert.equal(existsSync(deadLease), false, `${label} stale background lease must be removed`);
        await mock.commands.get("oppi").handler("status", ctx);
        const trackedZero = /trackedProcesses=0/.test(notices.at(-1)?.message ?? "");
        assert.equal(trackedZero, true, label);
        snapshots.push({
          deadLogRemoved: !existsSync(deadLog),
          deadLeaseRemoved: !existsSync(deadLease),
          freshLogExists: existsSync(freshPath),
          trackedZero,
        });
      } finally {
        await shutdown({}, ctx);
        if (bgPid > 0 && isAlive(bgPid)) {
          try {
            process.kill(bgPid, "SIGKILL");
          } catch {
          }
        }
      }
    }
    assert.deepEqual(snapshots[0], snapshots[1], "same-session dead background log pruning must match across entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: edit pre-validation rejects mixed malformed JSON edits and aggregates nested field errors", async () => {
  const dir = makeTempDir("pi-oppi-edit-prevalidation-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true });
      const mock = loadEntry(module, { PI_OPPI_OUTPUT_DIR: join(entryDir, "out") });
      const edit = mock.tools.get("edit");
      const targetFile = join(entryDir, "untouched.txt");
      writeFileSync(targetFile, "original line\n");

      let mixedMessage = "";
      try {
        edit.prepareArguments({
          path: "untouched.txt",
          edits: "{not valid json",
          oldText: "original",
          newText: "changed",
        });
      } catch (error) {
        mixedMessage = error instanceof Error ? error.message : String(error);
      }
      assert.match(mixedMessage, /edits must be valid JSON array or edit object/, label);
      assert.match(mixedMessage, /cannot combine edits with top-level oldText\/newText/, label);
      assert.equal(readFileSync(targetFile, "utf8"), "original line\n", `${label} invalid call must not edit the file`);

      let combinedValidEditMessage = "";
      try {
        edit.prepareArguments({
          path: "untouched.txt",
          edits: [{ oldText: "original", newText: "changed" }],
          oldText: "other",
          newText: "value",
        });
      } catch (error) {
        combinedValidEditMessage = error instanceof Error ? error.message : String(error);
      }
      assert.match(combinedValidEditMessage, /cannot combine edits with top-level oldText\/newText/, label);

      let aggregateMessage = "";
      try {
        edit.prepareArguments({
          path: "untouched.txt",
          edits: [
            { newText: "b" },
            { oldText: 5, newText: 42 },
            "not-an-object",
          ],
        });
      } catch (error) {
        aggregateMessage = error instanceof Error ? error.message : String(error);
      }
      assert.match(aggregateMessage, /edits\[0\] missing required parameter\(s\): oldText/, label);
      assert.match(aggregateMessage, /edits\[1\]\.oldText must be a string, received number/, label);
      assert.match(aggregateMessage, /edits\[1\]\.newText must be a string, received number/, label);
      assert.match(aggregateMessage, /edits\[2\] must be an object, received string/, label);
      assert.equal(readFileSync(targetFile, "utf8"), "original line\n", label);

      snapshots.push({
        mixedJsonRejected: /edits must be valid JSON array or edit object/.test(mixedMessage)
          && /cannot combine edits with top-level oldText\/newText/.test(mixedMessage),
        combinedRejected: /cannot combine edits with top-level oldText\/newText/.test(combinedValidEditMessage),
        aggregateMissingField: /edits\[0\] missing required parameter\(s\): oldText/.test(aggregateMessage),
        aggregateWrongTypes: /edits\[1\]\.oldText must be a string, received number/.test(aggregateMessage)
          && /edits\[1\]\.newText must be a string, received number/.test(aggregateMessage),
        aggregateNonObject: /edits\[2\] must be an object, received string/.test(aggregateMessage),
        fileUntouched: readFileSync(targetFile, "utf8") === "original line\n",
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "edit pre-validation behavior must match across entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: publish failure and unknown over-limit retention keep the run log lease and surface errors", { timeout: 90000 }, async () => {
  const dir = makeTempDir("pi-oppi-run-log-retention-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true });

      const overOut = join(entryDir, "over-limit-out");
      const overMock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: overOut,
        PI_OPPI_MAX_OUTPUT_CHARS: "50",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_MAX_LOG_BYTES: "100",
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: overCtx } = makeMockCtx({ cwd: entryDir });
      const overBash = overMock.tools.get("bash");
      const overShutdown = firstHook(overMock, "session_shutdown");
      const overPidFile = join(entryDir, "over-bg.pid");
      let overPid = 0;
      let overResult: any;
      let overSnapshot: Record<string, unknown> = {};
      try {
        overResult = await overBash.execute(
          "unknown-over-limit",
          overBash.prepareArguments({
            command: `nohup sleep 20 >/dev/null 2>&1 & echo $! > '${overPidFile}'; head -c 400 /dev/zero | tr '\\0' 'x'`,
          }),
          undefined,
          undefined,
          overCtx,
        );
        assert.equal(overResult.isError, true, label);
        assert.equal(overResult.structuredContent.process_group_status, "unknown", label);
        const overError = String(overResult.structuredContent.full_output_error ?? "");
        assert.match(overError, /maxLogBytes/, label);
        assert.match(overError, /Run output retained at .*\.run\.log/, label);
        assert.match(readAllText(overResult), /maxLogBytes/, label);
        assert.match(readAllText(overResult), /Run output retained at .*\.run\.log/, label);
        const overFiles = readdirSync(overOut);
        const runLogName = overFiles.find((name: string) => name.endsWith(".run.log"));
        assert.equal(typeof runLogName, "string", `${label} over-limit run log must be retained`);
        const overRunLogPath = join(overOut, String(runLogName));
        const runLeasePath = `${overRunLogPath}.lease`;
        assert.equal(existsSync(overRunLogPath), true, `${label} over-limit run log must exist`);
        assert.equal(existsSync(runLeasePath), true, `${label} over-limit run lease must be retained`);
        const runLease = JSON.parse(readFileSync(runLeasePath, "utf8"));
        assert.equal(runLease.kind, "running", label);
        assert.equal(overFiles.some((name: string) => name.endsWith(".full.log")), false, label);
        overPid = Number(readFileSync(overPidFile, "utf8").trim());
        assert.ok(overPid > 0, label);
        overSnapshot = {
          overLimitRejected: /maxLogBytes/.test(overError),
          overLimitRunLogRetained: existsSync(overRunLogPath),
          overLimitRunLeaseRunning: runLease.kind === "running",
        };
      } finally {
        await overShutdown({}, overCtx);
        if (overPid > 0 && isAlive(overPid)) {
          try {
            process.kill(overPid, "SIGKILL");
          } catch {
          }
        }
        assert.equal(await waitFor(() => overPid === 0 || !isAlive(overPid), 3000), true, `${label} over-limit background process did not exit`);
      }

      const publishOut = join(entryDir, "publish-fail-out");
      const publishMock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: publishOut,
        PI_OPPI_MAX_OUTPUT_CHARS: "50",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_MAX_LOG_BYTES: String(10 * 1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: publishCtx } = makeMockCtx({ cwd: entryDir });
      const publishBash = publishMock.tools.get("bash");
      const publishShutdown = firstHook(publishMock, "session_shutdown");
      const publishPidFile = join(entryDir, "publish-bg.pid");
      const originalRename = cjsFs.renameSync;
      const originalUnlink = cjsFs.unlinkSync;
      let publishPid = 0;
      try {
        cjsFs.renameSync = ((oldPath: any, newPath: any) => {
          if (typeof newPath === "string" && newPath.endsWith(".full.log")) {
            const error = new Error("simulated publish rename failure") as NodeJS.ErrnoException;
            error.code = "EIO";
            throw error;
          }
          return (originalRename as any)(oldPath, newPath);
        }) as any;
        cjsFs.unlinkSync = ((targetPath: any) => {
          if (typeof targetPath === "string" && targetPath.endsWith(".full.log.lease")) {
            const error = new Error("simulated rollback unlink failure") as NodeJS.ErrnoException;
            error.code = "EACCES";
            throw error;
          }
          return (originalUnlink as any)(targetPath);
        }) as any;
        syncBuiltinESMExports();
        const publishResult = await publishBash.execute(
          "publish-failure",
          publishBash.prepareArguments({
            command: `nohup sleep 20 >/dev/null 2>&1 & echo $! > '${publishPidFile}'; echo started-publish`,
          }),
          undefined,
          undefined,
          publishCtx,
        );
        assert.equal(publishResult.isError, true, label);
        assert.equal(publishResult.structuredContent.process_group_status, "unknown", label);
        const publishError = String(publishResult.structuredContent.full_output_error ?? "");
        assert.match(publishError, /simulated publish rename failure/, label);
        assert.match(publishError, /Failed to roll back published lease/, label);
        assert.match(publishError, /Run output retained at .*\.run\.log/, label);
        assert.match(readAllText(publishResult), /simulated publish rename failure/, label);
        assert.match(readAllText(publishResult), /Failed to roll back published lease/, label);
        const publishFiles = readdirSync(publishOut);
        const publishRunLogName = publishFiles.find((name: string) => name.endsWith(".run.log"));
        assert.equal(typeof publishRunLogName, "string", `${label} publish failure must retain the run log`);
        const publishRunLeasePath = join(publishOut, `${publishRunLogName}.lease`);
        assert.equal(existsSync(publishRunLeasePath), true, `${label} publish failure must preserve the run log lease`);
        const publishRunLease = JSON.parse(readFileSync(publishRunLeasePath, "utf8"));
        assert.equal(publishRunLease.kind, "running", label);
        assert.equal(publishFiles.some((name: string) => name.endsWith(".full.log")), false, label);
        publishPid = Number(readFileSync(publishPidFile, "utf8").trim());
        assert.ok(publishPid > 0, label);
        snapshots.push({
          ...overSnapshot,
          publishFailureSurfaced: /simulated publish rename failure/.test(publishError),
          rollbackFailureSurfaced: /Failed to roll back published lease/.test(publishError),
          publishRunLogRetained: existsSync(join(publishOut, String(publishRunLogName))),
          publishRunLeaseRunning: publishRunLease.kind === "running",
          noFullLogAfterFailure: publishFiles.some((name: string) => name.endsWith(".full.log")) === false,
        });
      } finally {
        cjsFs.renameSync = originalRename;
        cjsFs.unlinkSync = originalUnlink;
        syncBuiltinESMExports();
        await publishShutdown({}, publishCtx);
        if (publishPid > 0 && isAlive(publishPid)) {
          try {
            process.kill(publishPid, "SIGKILL");
          } catch {
          }
        }
        assert.equal(
          await waitFor(() => publishPid === 0 || !isAlive(publishPid), 3000),
          true,
          `${label} publish-failure background process did not exit`,
        );
      }
    }
    assert.deepEqual(snapshots[0], snapshots[1], "run log retention behavior must match across entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: reused leader startTime never signals or self-matches in verification and tracking", async () => {
  const dir = makeTempDir("pi-oppi-reused-leader-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, mod] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true });
      const killCalls: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
      const ops = {
        scanGroup: () => ({
          status: "ok" as const,
          members: [{ pid: 6001, pgrp: 6001, state: "S", startTime: "200" }],
        }),
        readSingleProcess: () => ({
          status: "ok" as const,
          info: { pid: 6001, pgrp: 6001, state: "S", startTime: "200" },
        }),
        killTarget: (target: number, signal: NodeJS.Signals | 0) => {
          killCalls.push({ target, signal });
        },
        isSigintIgnored: () => "default" as const,
        waitMs: () => {},
      };
      const identity = {
        pgid: 6001,
        leaderPid: 6001,
        leaderStartTime: "100",
        memberStartTimes: { 6001: "100" },
      };
      const verify = mod.verifyGroupIdentity(identity, ops);
      assert.equal(verify.state, "reused", label);
      assert.equal(verify.detail, "leader_starttime_mismatch", label);
      const signalResult = mod.signalGroupVerified(identity, "SIGTERM", ops);
      assert.equal(signalResult.status, "reused", label);
      const terminateResult = await mod.terminateGroupVerified(identity, {
        primarySignal: "SIGTERM",
        graceMs: 0,
        killWaitMs: 0,
        pollMs: 1,
        ops,
      });
      assert.equal(terminateResult.status, "reused", label);
      assert.equal(killCalls.length, 0, `${label} reused identity must never send signals`);

      const trackerKillCalls: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = [];
      const tracker = mod.createProcessTracker({
        killGroup: (pgid: number, signal: NodeJS.Signals | 0) => {
          trackerKillCalls.push({ pgid, signal });
        },
        processControlOps: { scanGroup: ops.scanGroup },
      });
      const entry = {
        pid: 6001,
        pgid: 6001,
        command: "sleep 6001",
        startedAt: "2026-01-01T00:00:00.000Z",
        startTime: "100",
      };
      tracker.register(entry);
      const reclaimed = await tracker.terminate(entry.pid, "SIGTERM");
      assert.equal(reclaimed, false, label);
      assert.equal(trackerKillCalls.length, 0, `${label} tracker must not signal a reused identity`);
      assert.equal(tracker.isTracked(entry.pid), false, label);

      const selfMatch = mod.verifyGroupIdentity(
        { pgid: 7001, leaderPid: 7001, leaderStartTime: "500", memberStartTimes: { 7002: "600" } },
        {
          ...ops,
          scanGroup: () => ({
            status: "ok" as const,
            members: [
              { pid: 7001, pgrp: 7001, state: "S", startTime: "501" },
              { pid: 7002, pgrp: 7001, state: "S", startTime: "600" },
            ],
          }),
        },
      );
      assert.equal(selfMatch.state, "reused", label);
      assert.equal(killCalls.length, 0, label);
      snapshots.push({
        verifyState: verify.state,
        verifyDetail: verify.detail,
        signalStatus: signalResult.status,
        terminateStatus: terminateResult.status,
        trackerReclaimed: reclaimed,
        trackerKillCalls: trackerKillCalls.length,
        selfMatchState: selfMatch.state,
        killCalls: killCalls.length,
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "reused leader identity handling must match across entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: publish window concurrency stress never prunes publishing or active-lease logs", { timeout: 120000 }, async () => {
  const dir = makeTempDir("pi-oppi-publish-stress-");
  const snapshots: Array<Record<string, unknown>> = [];
  const stressScript = join(dir, "publish-stress-worker.mjs");
  writeFileSync(
    stressScript,
    [
      'import { registerHooks } from "node:module";',
      'import { pathToFileURL } from "node:url";',
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      "const [modulePath, outputDir, leaseText, workerId, iterationsText, typeboxUrl, piUrl] = process.argv.slice(2);",
      "const lease = JSON.parse(leaseText);",
      "const iterations = Number(iterationsText);",
      `registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "typebox") return { url: typeboxUrl, shortCircuit: true };
    if (specifier === "@earendil-works/pi-coding-agent") return { url: piUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});`,
      "const mod = await import(pathToFileURL(modulePath).href);",
      "const stats = { published: 0, failures: [], errors: [], paths: [] };",
      "const limits = { maxLogFiles: 0, maxLogBytes: 0, maxLogAgeDays: 0 };",
      "for (let i = 0; i < iterations; i += 1) {",
      "  const token = `stress-${workerId}-${i}`;",
      "  const runLogPath = join(outputDir, `pi-oppi-compat-${token}.run.log`);",
      "  const fullLogPath = join(outputDir, `pi-oppi-compat-${token}.full.log`);",
      "  writeFileSync(runLogPath, `payload ${token}\\n`, { mode: 0o600 });",
      "  try {",
      "    const published = mod.publishFullLogWithLease({ runLogPath, fullLogPath, outputDir, backgroundLease: { ...lease, token } });",
      "    if (published.ok) stats.published += 1; else stats.failures.push(published.error);",
      "    stats.paths.push(fullLogPath);",
      "  } catch (error) { stats.errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error)); }",
      "  try { mod.pruneOutputLogs(outputDir, limits); } catch (error) { stats.errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error)); }",
      "}",
      'process.on("uncaughtException", (error) => { console.error(error instanceof Error ? (error.stack ?? error.message) : String(error)); process.exit(1); });',
      'process.on("unhandledRejection", (reason) => { console.error(String(reason)); process.exit(1); });',
      "console.log(JSON.stringify(stats));",
    ].join("\n") + "\n",
  );
  const entries = [
    ["src/index.ts", modularModule, MODULAR_ENTRY],
    ["extension/pi-oppi-compat.ts", singleFileModule, SINGLE_FILE],
  ] as const;
  try {
    for (const [label, mod, childModulePath] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      const outputDir = join(entryDir, "output");
      mkdirSync(outputDir, { recursive: true, mode: 0o700 });
      chmodSync(outputDir, 0o700);
      const sleeper = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      activeChildren.add(sleeper);
      const sleepPid = sleeper.pid ?? 0;
      assert.ok(sleepPid > 0, label);
      let sleeperExited = false;
      sleeper.once("exit", () => {
        sleeperExited = true;
      });
      try {
        const procStat = `/proc/${sleepPid}/stat`;
        assert.equal(await waitFor(() => existsSync(procStat), 2000), true, `${label} sleeper stat missing`);
        const statText = readFileSync(procStat, "utf8");
        const statFields = statText.slice(statText.lastIndexOf(")") + 1).trim().split(/\s+/);
        const startTime = statFields[19]!;
        assert.match(startTime, /^\d+$/, label);
        const lease = {
          schemaVersion: 2,
          kind: "background",
          token: "base",
          pgid: sleepPid,
          leaderPid: sleepPid,
          leaderStartTime: startTime,
          memberStartTimes: { [String(sleepPid)]: startTime },
          createdAt: new Date().toISOString(),
        };
        const iterations = 8;
        const workerPids: number[] = [];
        const runWorker = (workerId: number) =>
          new Promise<{ published: number; failures: string[]; errors: string[]; paths: string[] }>((resolvePromise, rejectPromise) => {
            const proc = spawn(
              process.execPath,
              [
                stressScript,
                childModulePath,
                outputDir,
                JSON.stringify(lease),
                String(workerId),
                String(iterations),
                TYPEBOX_MODULE_URL,
                PI_CODING_AGENT_MODULE_URL,
              ],
              {
                cwd: outputDir,
                env: {
                  PATH: process.env.PATH || DEFAULT_PATH,
                  HOME: outputDir,
                  TMPDIR: tmpdir(),
                },
                stdio: ["ignore", "pipe", "pipe"],
              },
            );
            activeChildren.add(proc);
            if (typeof proc.pid === "number") workerPids.push(proc.pid);
            let outText = "";
            let errText = "";
            proc.stdout?.setEncoding("utf8");
            proc.stdout?.on("data", (chunk: string) => {
              outText += chunk;
            });
            proc.stderr?.setEncoding("utf8");
            proc.stderr?.on("data", (chunk: string) => {
              errText += chunk;
            });
            let settled = false;
            const settleReject = (error: Error) => {
              if (settled) return;
              settled = true;
              activeChildren.delete(proc);
              rejectPromise(error);
            };
            const settleResolve = (value: { published: number; failures: string[]; errors: string[]; paths: string[] }) => {
              if (settled) return;
              settled = true;
              activeChildren.delete(proc);
              resolvePromise(value);
            };
            proc.once("error", (error: Error) => {
              settleReject(error);
            });
            proc.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
              if (code !== 0) {
                settleReject(
                  new Error(`publish stress worker ${workerId} exited code=${code} signal=${signal}: ${errText}`),
                );
                return;
              }
              const lines = outText.trim().split("\n").filter(Boolean);
              try {
                settleResolve(JSON.parse(lines.at(-1) ?? ""));
              } catch (error) {
                settleReject(new Error(`publish stress worker ${workerId} emitted invalid output: ${outText} err=${errText}: ${String(error)}`));
              }
            });
          });
        const results = await Promise.all([runWorker(0), runWorker(1)]);
        const expectedPaths = results.flatMap((result) => result.paths);
        assert.equal(expectedPaths.length, iterations * 2, label);
        for (const result of results) {
          assert.equal(result.published, iterations, label);
          assert.deepEqual(result.failures, [], `${label} publish failures: ${result.failures.join("; ")}`);
          assert.deepEqual(result.errors, [], `${label} worker errors: ${result.errors.join("; ")}`);
        }
        const survivedAll = expectedPaths.every((path) => existsSync(path) && existsSync(`${path}.lease`));
        assert.equal(survivedAll, true, `${label} published log or lease was pruned during the publish window`);
        const activeLeases = expectedPaths.every((path) => mod.evaluateLeaseFile(`${path}.lease`).status === "active");
        assert.equal(activeLeases, true, label);
        const leftovers = readdirSync(outputDir).filter(
          (name: string) => name.includes(".tmp-") || name.endsWith(".run.log") || name.endsWith(".run.log.lease"),
        );
        assert.deepEqual(leftovers, [], `${label} publish stress left residue: ${leftovers.join(", ")}`);
        const orphanWorkers = workerPids.filter((pid: number) => isAlive(pid));
        assert.deepEqual(orphanWorkers, [], `${label} publish stress left orphan worker processes`);
        snapshots.push({
          published: expectedPaths.length,
          survivedAll,
          activeLeases,
          leftovers: leftovers.length,
          orphanWorkers: orphanWorkers.length,
        });
      } finally {
        try {
          process.kill(-sleepPid, "SIGKILL");
        } catch {
          try {
            process.kill(sleepPid, "SIGKILL");
          } catch {
          }
        }
        const exited = await waitFor(() => sleeperExited || !isAlive(sleepPid), 3000);
        activeChildren.delete(sleeper);
        assert.equal(exited, true, `${label} stress sleeper did not exit`);
      }
    }
    assert.deepEqual(snapshots[0], snapshots[1], "publish-window concurrency behavior must match across entries");
  } finally {
    removeTempDir(dir);
    assert.equal(existsSync(dir), false, "publish stress temp directory must be fully removed");
  }
});

test("dual-entry equivalence: timeout over-limit background run.log entries are reclaimed by /oppi cleanup regardless of idle state while foreground entries survive", { timeout: 90000 }, async () => {
  const dir = makeTempDir("pi-oppi-timeout-cleanup-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  const FakeType = {
    Object: (properties: Record<string, unknown>) => ({ type: "object", properties }),
    String: (options: unknown) => ({ type: "string", ...(options as object) }),
    Optional: (schema: unknown) => schema,
    Number: (options: unknown) => ({ type: "number", ...(options as object) }),
  };
  const nativeFactory = (cwd: string) => ({
    name: "bash",
    label: "Bash",
    description: "native bash",
    parameters: { type: "object" },
    async execute() {
      return { content: [{ type: "text", text: `native:${cwd}` }] };
    },
  });
  try {
    for (const [label, module] of entries) {
      const slug = label.startsWith("src/") ? "modular" : "single";
      const perIdle: Array<Record<string, unknown>> = [];
      for (const idle of [true, false]) {
        const entryDir = join(dir, `${slug}-${idle ? "idle" : "busy"}`);
        mkdirSync(entryDir, { recursive: true });
        const outputDir = join(entryDir, "output");
        mkdirSync(outputDir, { recursive: true, mode: 0o700 });
        chmodSync(outputDir, 0o700);
        const mock = createMockPi();
        const config = {
          ...createDefaultCompatConfig(join(entryDir, "home")),
          outputDir,
          maxOutputChars: 256,
          maxLogFiles: 5,
          maxLogBytes: 100,
          maxLogAgeDays: 7,
        };
        const state = module.registerStateAndPromptHooks(mock.pi, config);
        const bash = module.createCompatBashTool({ state, baseCwd: entryDir, nativeFactory, Type: FakeType });
        const oppi = mock.commands.get("oppi");
        const shutdown = firstHook(mock, "session_shutdown");
        const { ctx, notices } = makeMockCtx({ cwd: entryDir, idle });
        const bgPidFile = join(entryDir, "background.pid");
        let bgPid = 0;
        let fgPid = 0;
        let fgProc: ChildProcess | undefined;
        let fgLeasePath = "";
        let timeoutError: Error | undefined;
        try {
          try {
            await bash.execute(
              `${slug}-${String(idle)}-timeout`,
              bash.prepareArguments({
                command: `nohup sleep 30 >/dev/null 2>&1 & echo $! > '${bgPidFile}'; i=0; while [ $i -lt 256 ]; do printf x; i=$((i+1)); done; sleep 30`,
                timeout: 0.5,
              }),
              undefined,
              undefined,
              ctx,
            );
          } catch (error) {
            timeoutError = error as Error;
          }
          assert.ok(timeoutError, label);
          assert.match(timeoutError!.message, /timed out after 0\.5/, label);
          const trackedAfterTimeout = state.processes.list();
          assert.equal(trackedAfterTimeout.length, 1, label);
          const backgroundEntry = trackedAfterTimeout[0]!;
          assert.equal(backgroundEntry.lifecycle, "background", label);
          assert.equal(typeof backgroundEntry.logPath, "string", label);
          assert.ok(backgroundEntry.logPath!.endsWith(".run.log"), label);
          const runLogPath = backgroundEntry.logPath!;
          const runLeasePath = `${runLogPath}.lease`;
          assert.equal(existsSync(runLogPath), true, `${label} retained run log must exist`);
          assert.equal(existsSync(runLeasePath), true, `${label} retained run lease must exist before cleanup`);
          assert.ok(statSync(runLogPath).size > 100, `${label} retained run log must exceed maxLogBytes`);
          bgPid = Number(readFileSync(bgPidFile, "utf8").trim());
          assert.ok(bgPid > 0 && isAlive(bgPid), `${label} timeout background survivor must be alive`);

          fgProc = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
          assert.ok(fgProc.pid && fgProc.pid > 0, label);
          fgPid = fgProc.pid!;
          activeChildren.add(fgProc);
          assert.equal(await waitFor(() => existsSync(`/proc/${fgPid}/stat`), 2000), true, `${label} foreground process stat must appear`);
          const parsedFg = module.parseProcStatText(readFileSync(`/proc/${fgPid}/stat`, "utf8"));
          assert.ok(parsedFg, label);
          const fgLogPath = join(outputDir, "pi-oppi-compat-foreground.run.log");
          fgLeasePath = `${fgLogPath}.lease`;
          writeFileSync(fgLogPath, "foreground\n", { mode: 0o600 });
          writeFileSync(fgLeasePath, "{}", { mode: 0o600 });
          state.processes.register({
            pid: fgPid,
            pgid: fgPid,
            command: "sleep 30",
            startedAt: new Date().toISOString(),
            startTime: parsedFg!.startTime,
            logPath: fgLogPath,
            lifecycle: "foreground",
          });
          await oppi.handler("status", ctx);
          assert.match(notices.at(-1)?.message ?? "", /trackedProcesses=2/, label);

          await oppi.handler("cleanup", ctx);
          const cleanupMessage = notices.at(-1)?.message ?? "";
          assert.match(cleanupMessage, /terminated 1 tracked process group\(s\)/, label);
          assert.equal(await waitFor(() => !isAlive(bgPid), 3000), true, `${label} background process group must be reclaimed`);
          assert.equal(existsSync(runLeasePath), false, `${label} background run.log.lease must be removed`);
          assert.equal(existsSync(runLogPath), true, `${label} run log remains on disk after lease cleanup`);
          assert.equal(isAlive(fgPid), true, `${label} explicit foreground entry must not be killed`);
          assert.equal(existsSync(fgLeasePath), true, `${label} foreground lease must be untouched`);
          const remaining = state.processes.list();
          assert.deepEqual(remaining.map((entry: any) => entry.pid), [fgPid], label);
          assert.equal(remaining[0]!.lifecycle, "foreground", label);
          await oppi.handler("status", ctx);
          assert.match(notices.at(-1)?.message ?? "", /trackedProcesses=1/, label);
          perIdle.push({
            idle,
            timeoutRejected: /timed out after 0\.5/.test(timeoutError!.message),
            retainedRunLog: existsSync(runLogPath),
            runLeaseRemoved: !existsSync(runLeasePath),
            backgroundReclaimed: !isAlive(bgPid),
            foregroundSurvived: isAlive(fgPid),
            foregroundLeaseUntouched: existsSync(fgLeasePath),
            foregroundNotice: idle
              ? /skipped 1 running foreground command/.test(cleanupMessage)
              : /running foreground commands are unaffected/.test(cleanupMessage),
          });
        } finally {
          await shutdown({}, ctx);
          if (bgPid > 0 && isAlive(bgPid)) {
            for (const target of [-bgPid, bgPid]) {
              try {
                process.kill(target, "SIGKILL");
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
                  throw new Error(
                    `Failed to clean up background target ${target}: ${error instanceof Error ? error.message : String(error)}`,
                    { cause: error },
                  );
                }
              }
            }
          }
          if (fgProc !== undefined) {
            if (isAlive(fgPid)) {
              for (const target of [-fgPid, fgPid]) {
                try {
                  process.kill(target, "SIGKILL");
                } catch (error) {
                  if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
                    throw new Error(
                      `Failed to clean up foreground target ${target}: ${error instanceof Error ? error.message : String(error)}`,
                      { cause: error },
                    );
                  }
                }
              }
            }
            await waitFor(() => !isAlive(fgPid), 2000);
            activeChildren.delete(fgProc);
          }
        }
      }
      snapshots.push(perIdle);
    }
    assert.deepEqual(snapshots[0], snapshots[1], "timeout over-limit cleanup behavior must match across entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: verified tracker identity survives transient EACCES/EIO scans and retries cleanly", async () => {
  const dir = makeTempDir("pi-oppi-transient-scan-identity-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true, mode: 0o700 });
      chmodSync(entryDir, 0o700);
      const perCode: Array<Record<string, unknown>> = [];
      for (const code of ["EACCES", "EIO"] as const) {
        const caseDir = join(entryDir, code);
        mkdirSync(caseDir, { recursive: true, mode: 0o700 });
        chmodSync(caseDir, 0o700);
        const logPath = join(caseDir, "pi-oppi-compat-transient.full.log");
        const leasePath = `${logPath}.lease`;
        writeFileSync(logPath, "log\n", { mode: 0o600 });
        writeFileSync(leasePath, "{}", { mode: 0o600 });
        const leader = { pid: 993001, pgrp: 993001, state: "S", startTime: "100" };
        const child = { pid: 993002, pgrp: 993001, state: "S", startTime: "205" };
        let phase: "initial" | "failing" | "recovered" | "gone" = "initial";
        let termSignals = 0;
        const signals: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
        const tracker = module.createProcessTracker({
          processControlOps: {
            platform: "linux",
            scanGroup: () => {
              if (phase === "initial") return { status: "ok" as const, members: [{ ...leader }, { ...child }] };
              if (phase === "failing") return { status: "error" as const, reason: `proc_scan_incomplete:1:${code}` };
              if (phase === "recovered") return { status: "ok" as const, members: [{ ...child }] };
              return { status: "gone" as const };
            },
            killTarget: (target: number, signal: NodeJS.Signals | 0) => {
              signals.push({ target, signal });
              if (signal !== "SIGTERM") return;
              termSignals += 1;
              phase = termSignals === 1 ? "failing" : "gone";
            },
          },
          waitMs: () => {},
        });
        const entry = {
          pid: 993001,
          pgid: 993001,
          command: "sleep 993001",
          startedAt: "2026-01-01T00:00:00.000Z",
          startTime: "100",
          logPath,
        };
        tracker.register(entry);
        const firstResult = await tracker.terminate(entry.pid, "SIGTERM");
        assert.equal(firstResult, false, label);
        assert.equal(tracker.isTracked(entry.pid), true, label);
        assert.equal(existsSync(leasePath), true, `${label} unknown scan must keep the lease`);
        const preserved = tracker.list();
        assert.equal(preserved.length, 1, label);
        assert.equal(preserved[0]!.startTime, "100", label);
        assert.equal(
          preserved[0]!.startTimes?.["993002"],
          "205",
          `${label} verified child starttime must survive transient ${code}: ${JSON.stringify(preserved[0]!.startTimes)}`,
        );
        assert.equal(signals.length, 1, `${label} first attempt must stop before SIGKILL`);
        assert.deepEqual(signals[0], { target: -993001, signal: "SIGTERM" }, label);
        phase = "recovered";
        const retryResult = await tracker.terminate(entry.pid, "SIGTERM");
        assert.equal(retryResult, true, label);
        assert.equal(tracker.isTracked(entry.pid), false, label);
        assert.equal(existsSync(leasePath), false, `${label} recovered retry must clean the lease`);
        assert.deepEqual(signals.map((call) => call.signal), ["SIGTERM", "SIGTERM"], label);
        assert.deepEqual(signals.map((call) => call.target), [-993001, -993001], label);
        perCode.push({
          code,
          firstResult,
          preservedLeaderStart: preserved[0]!.startTime,
          preservedChildStart: preserved[0]!.startTimes?.["993002"] ?? null,
          firstAttemptSignals: signals.slice(0, 1).map((call) => call.signal),
          retryResult,
          retryCleanedLease: !existsSync(leasePath),
          finalSignals: signals.map((call) => call.signal),
        });
      }
      snapshots.push(perCode);
    }
    assert.deepEqual(snapshots[0], snapshots[1], "transient scan identity preservation must match across entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: large ambiguous multi-edit mismatch without index preserves the original error", async () => {
  const dir = makeTempDir("pi-oppi-large-edit-ambiguous-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  try {
    for (const [label, module] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true });
      const paddingLine = "// padding line ------------------------------------------------------------\n";
      const repeats = Math.ceil((270 * 1024) / Buffer.byteLength(paddingLine));
      const content = `header=10\nalpha=42\n${paddingLine.repeat(repeats)}header=1\n`;
      assert.ok(Buffer.byteLength(content, "utf8") > 256 * 1024, label);
      const filePath = join(entryDir, "settings.conf");
      writeFileSync(filePath, content);
      assert.equal(content.slice(0, 256 * 1024).includes("\nheader=1\n"), false, label);
      const originalError = new Error("Could not find the exact text in settings.conf.");
      const editTool = module.createCompatEditTool({
        state: {
          config: { ...createDefaultCompatConfig(join(entryDir, "home")), editSnippetChars: 1200 },
          isEnabled: () => true,
          getOutputDir: () => join(entryDir, "out"),
        },
        baseCwd: entryDir,
        createEditToolDefinition: () => ({
          name: "edit",
          label: "edit",
          description: "Edit files",
          parameters: {},
          async execute() {
            throw originalError;
          },
        }),
      });
      let caught: any;
      await assert.rejects(
        editTool.execute(
          "large-ambiguous-unindexed",
          editTool.prepareArguments({
            path: "settings.conf",
            edits: [
              { oldText: "header=1", newText: "header=2" },
              { oldText: "alpha=43", newText: "alpha=44" },
            ],
          }),
          undefined,
          undefined,
          { cwd: entryDir },
        ),
        (error: unknown) => {
          caught = error;
          return true;
        },
      );
      assert.strictEqual(caught, originalError, label);
      assert.equal(caught.closestMatch, undefined, label);
      assert.equal(caught.message.includes("header=10"), false, label);
      assert.equal(caught.message.includes("line 1"), false, label);
      assert.equal(caught.message.includes("Closest match"), false, label);
      snapshots.push({
        preservedOriginalError: caught === originalError,
        closestMatchAbsent: caught.closestMatch === undefined,
        messageMentionsHeader10: caught.message.includes("header=10"),
        messageMentionsLine1: caught.message.includes("line 1"),
        messageHasClosestMatch: caught.message.includes("Closest match"),
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "large ambiguous edit error preservation must match across entries");
  } finally {
    removeTempDir(dir);
  }
});

test("dual-entry equivalence: /tmp outputDir falls back to the private default directory and UTF-8 tail-byte slices stay replacement-free", { timeout: 60000 }, async () => {
  const dir = makeTempDir("pi-oppi-p2-fallback-utf8-");
  const snapshots: Array<Record<string, unknown>> = [];
  const entries = [
    ["src/index.ts", modularModule],
    ["extension/pi-oppi-compat.ts", singleFileModule],
  ] as const;
  const FakeType = {
    Object: (properties: Record<string, unknown>) => ({ type: "object", properties }),
    String: (options: unknown) => ({ type: "string", ...(options as object) }),
    Optional: (schema: unknown) => schema,
    Number: (options: unknown) => ({ type: "number", ...(options as object) }),
  };
  const nativeFactory = (cwd: string) => ({
    name: "bash",
    label: "Bash",
    description: "native bash",
    parameters: { type: "object" },
    async execute() {
      return { content: [{ type: "text", text: `native:${cwd}` }] };
    },
  });
  try {
    for (const [label, module] of entries) {
      const entryDir = join(dir, label.startsWith("src/") ? "modular" : "single");
      mkdirSync(entryDir, { recursive: true });
      const defaultOutputDir = join(entryDir, "default-private-output");
      const config = {
        ...createDefaultCompatConfig(join(entryDir, "home")),
        outputDir: "/tmp",
        maxOutputChars: 100,
        maxLogFiles: 5,
        maxLogBytes: 1024 * 1024,
        maxLogAgeDays: 7,
      };
      const state = module.createCompatRuntimeState(config);
      const resolution = module.ensurePrivateOutputDir("/tmp", defaultOutputDir);
      assert.equal(resolution.dir, defaultOutputDir, label);
      assert.equal(resolution.created, true, label);
      assert.equal(resolution.usedSubdir, false, label);
      assert.equal(statSync(defaultOutputDir).mode & 0o777, 0o700, label);
      const bash = module.createCompatBashTool({
        state,
        baseCwd: entryDir,
        nativeFactory,
        Type: FakeType,
        defaultOutputDir,
      });
      const fallbackResult = await bash.execute(
        "tmp-fallback",
        bash.prepareArguments({
          command: "i=0; while [ $i -lt 100 ]; do i=$((i+1)); echo \"tmp-fallback-$i-abcdefghijklmnopqrstuvwxyz\"; done",
        }),
        undefined,
        undefined,
        { cwd: entryDir },
      );
      assert.equal(fallbackResult.isError, undefined, label);
      assert.equal(fallbackResult.structuredContent.truncated, true, label);
      const fullPath = String(fallbackResult.structuredContent.full_output_path ?? "");
      assert.ok(fullPath.startsWith(`${defaultOutputDir}/`), `${label} unexpected full output path: ${fullPath}`);
      assert.equal(existsSync(fullPath), true, label);
      assert.match(readFileSync(fullPath, "utf8"), /tmp-fallback-100-/, label);

      const tailPath = join(entryDir, "utf8-tail.log");
      writeFileSync(
        tailPath,
        Buffer.concat([
          Buffer.from("中文😀🚀🎉\n".repeat(15000), "utf8"),
          Buffer.from("😀", "utf8"),
          Buffer.from([0xf0, 0x9f]),
        ]),
      );
      assert.ok(statSync(tailPath).size > 256 * 1024, label);
      const tail = module.readBoundedFileText(tailPath, 120, "tail-only");
      assert.equal(tail.truncated, true, label);
      assert.equal(tail.text.includes("\uFFFD"), false, label);
      assert.equal(tail.content.includes("\uFFFD"), false, label);
      assert.ok(tail.content.endsWith("😀"), label);

      const emitScript = join(entryDir, "emit-utf8-tail.cjs");
      writeFileSync(
        emitScript,
        'process.stdout.write("中文🚀".repeat(20)); process.stdout.write(Buffer.from([0xf0, 0x9f]));\n',
      );
      const utf8Out = join(entryDir, "utf8-out");
      const utf8Mock = loadEntry(module, {
        PI_OPPI_OUTPUT_DIR: utf8Out,
        PI_OPPI_MAX_OUTPUT_CHARS: "200",
        PI_OPPI_MAX_LOG_FILES: "5",
        PI_OPPI_MAX_LOG_BYTES: String(1024 * 1024),
        PI_OPPI_MAX_LOG_AGE_DAYS: "7",
      });
      const { ctx: utf8Ctx, notices: utf8Notices } = makeMockCtx({ cwd: entryDir });
      const utf8Bash = utf8Mock.tools.get("bash");
      const utf8Result = await utf8Bash.execute(
        "utf8-tail",
        utf8Bash.prepareArguments({ command: `node '${emitScript}'` }),
        undefined,
        undefined,
        utf8Ctx,
      );
      assert.equal(utf8Result.isError, undefined, label);
      const utf8Output = String(utf8Result.structuredContent.output ?? "");
      assert.equal(utf8Output.includes("\uFFFD"), false, label);
      assert.equal(readAllText(utf8Result).includes("\uFFFD"), false, label);
      assert.ok(utf8Output.includes("中文🚀"), label);
      await utf8Mock.commands.get("oppi").handler("status", utf8Ctx);
      snapshots.push({
        fallbackDirDefault: resolution.dir === defaultOutputDir && resolution.usedSubdir === false,
        fallbackDirPrivate: (statSync(defaultOutputDir).mode & 0o777) === 0o700,
        fallbackLogInDefault: fullPath.startsWith(`${defaultOutputDir}/`) && existsSync(fullPath),
        fallbackCompleted: fallbackResult.isError === undefined
          && /tmp-fallback-100-/.test(readFileSync(fullPath, "utf8")),
        tailTruncatedNoReplacement: tail.truncated
          && !tail.text.includes("\uFFFD")
          && !tail.content.includes("\uFFFD"),
        tailEndsWithEmoji: tail.content.endsWith("😀"),
        bashNoReplacement: !utf8Output.includes("\uFFFD") && !readAllText(utf8Result).includes("\uFFFD"),
        bashHasMultibyte: utf8Output.includes("中文🚀"),
        utf8TrackedZero: /trackedProcesses=0/.test(utf8Notices.at(-1)?.message ?? ""),
      });
    }
    assert.deepEqual(snapshots[0], snapshots[1], "/tmp fallback and UTF-8 tail-byte slice behavior must match across entries");
  } finally {
    removeTempDir(dir);
  }
});
