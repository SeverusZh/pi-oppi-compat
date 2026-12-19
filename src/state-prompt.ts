import { homedir } from "node:os";
import { dirname, isAbsolute } from "node:path";

import {
  BRANCH_STATE_ENTRY_TYPE,
  BRANCH_STATE_SCHEMA_VERSION,
  COMPAT_ENV_KEYS,
  GUIDELINES_SECTION_KEY,
  TOOLS_SECTION_KEY,
  createDefaultCompatConfig,
  type BranchState,
  type CompatConfig,
  type CompatMode,
  type CompatRuntimeState,
  type ManagedProcessEntry,
  type ManagedProcessTracker,
  type ProcessSignal,
  type PromptMode,
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
} from "./types.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { isPositiveInteger, isRecord } from "./text-utils.ts";
import {
  scanProcessGroup,
  terminateGroupVerified,
  type ProcScanOutcome,
  type ProcessControlOps,
  type ProcessIdentityState,
  type RecordedGroupIdentity,
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
} from "./process-control.ts";
import {
  leasePathFor,
  unlinkOwnFileChecked,
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
} from "./output-lease.ts";

// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { parseProcStatText, type ProcessIdentityState } from "./process-control.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { GUIDELINES_SECTION_KEY, TOOLS_SECTION_KEY } from "./types.ts";

const isStateRecord: (value: unknown) => value is Record<string, unknown> = isRecord;

export const HARNESS_GUIDELINES_SECTION = GUIDELINES_SECTION_KEY;
export const HARNESS_TOOLS_SECTION = TOOLS_SECTION_KEY;

const DEFAULT_MINIMAL_TOOLS = ["read", "bash", "edit", "write"] as const;
const FILE_TOOL_NAMES = ["read", "edit", "write"] as const;

const VERIFY_GUIDELINE =
  "Verify changes against real commands or files before concluding, and report observed evidence plus any remaining gaps.";
const ASK_GUIDELINE =
  "When genuinely blocked on a decision, ask the user instead of guessing.";
const BASH_GUIDELINE_BODY =
  "bash for commands, builds, tests, and background jobs, whose long output is truncated and saved to searchable full log files";
const MINIMAL_PREAMBLE_PREFIX =
  "You are a coding assistant working with tools in this workspace. Inspect before changing, keep changes minimal, and verify results.";

export const COMPAT_INSTRUCTIONS = [
  VERIFY_GUIDELINE,
  `Prefer read/edit/write for file inspection and edits; use ${BASH_GUIDELINE_BODY}.`,
  ASK_GUIDELINE,
].join("\n");

const USAGE = "/oppi [status | on | off | prompt <compat|minimal> | cleanup]";

type EnvMap = Record<string, string | undefined>;

function readStringNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length > 0) names.push(trimmed);
  }
  return names;
}

function readEnv(env: EnvMap, key: string): string | undefined {
  const raw = env[key];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseInteger(raw: string | undefined, fallback: number, min: number): number {
  if (raw === undefined || !/^\d+$/.test(raw)) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min ? value : fallback;
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || !/^\d+(?:\.\d+)?$/.test(raw)) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function parseEnabled(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const value = raw.toLowerCase();
  if (value === "on" || value === "1" || value === "true") return true;
  if (value === "off" || value === "0" || value === "false") return false;
  return fallback;
}

function parsePromptMode(raw: string | undefined, fallback: PromptMode): PromptMode {
  if (raw === undefined) return fallback;
  const value = raw.toLowerCase();
  return value === "compat" || value === "minimal" ? value : fallback;
}

export function loadCompatConfig(env: EnvMap = process.env, homeDir?: string): CompatConfig {
  const home = homeDir ?? readEnv(env, "HOME") ?? homedir();
  const defaults = createDefaultCompatConfig(home);
  const outputDir = readEnv(env, COMPAT_ENV_KEYS.outputDir);
  return {
    bashTimeoutSec: parsePositiveNumber(readEnv(env, COMPAT_ENV_KEYS.bashTimeoutSec), defaults.bashTimeoutSec),
    maxOutputChars: parseInteger(readEnv(env, COMPAT_ENV_KEYS.maxOutputChars), defaults.maxOutputChars, 1),
    outputDir: outputDir !== undefined && isAbsolute(outputDir) ? outputDir : defaults.outputDir,
    editSnippetChars: parseInteger(readEnv(env, COMPAT_ENV_KEYS.editSnippetChars), defaults.editSnippetChars, 0),
    defaultEnabled: parseEnabled(readEnv(env, COMPAT_ENV_KEYS.defaultEnabled), defaults.defaultEnabled),
    promptMode: parsePromptMode(readEnv(env, COMPAT_ENV_KEYS.promptMode), defaults.promptMode),
    maxLogFiles: parseInteger(readEnv(env, COMPAT_ENV_KEYS.maxLogFiles), defaults.maxLogFiles, 1),
    maxLogBytes: parseInteger(readEnv(env, COMPAT_ENV_KEYS.maxLogBytes), defaults.maxLogBytes, 1),
    maxLogAgeDays: parsePositiveNumber(readEnv(env, COMPAT_ENV_KEYS.maxLogAgeDays), defaults.maxLogAgeDays),
  };
}

export interface ProcessTrackerOps {
  killGroup?: (pgid: number, signal: NodeJS.Signals | 0) => void;
  verifyIdentity?: (entry: ManagedProcessEntry) => ProcessIdentityState | boolean;
  waitMs?: (ms: number) => void | Promise<void>;
  processControlOps?: ProcessControlOps;
}

export interface LeaseCleanupIssue {
  readonly pid: number;
  readonly leasePath: string;
  readonly status: "skipped" | "error";
  readonly detail: string;
}

export type ProcessTracker = ManagedProcessTracker & {
  readonly leaseCleanupIssues: readonly LeaseCleanupIssue[];
};

const LEGACY_MATCHED_START_TIME = "1";

function validStartTime(value: unknown): string | undefined {
  return typeof value === "string" && /^\d+$/.test(value) ? value : undefined;
}

function isProcessIdentityState(value: unknown): value is ProcessIdentityState {
  return value === "exited" || value === "matched" || value === "reused" || value === "unknown";
}

function mismatchStartTime(startTime: string): string {
  return startTime === "0" ? "1" : `${startTime}9`;
}

function isForegroundEntry(entry: ManagedProcessEntry): boolean {
  return entry.lifecycle === "foreground";
}

function normalizeEntry(existing: ManagedProcessEntry | undefined, incoming: ManagedProcessEntry): ManagedProcessEntry {
  const leaderStartTime = validStartTime(existing?.startTime) ?? validStartTime(incoming.startTime);
  const lifecycle = incoming.lifecycle ?? existing?.lifecycle;
  const memberStartTimes: Record<string, string> = {};
  for (const source of [existing?.startTimes, incoming.startTimes]) {
    if (!isStateRecord(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (!/^\d+$/.test(key)) continue;
      const startTime = validStartTime(value);
      if (startTime === undefined) continue;
      memberStartTimes[key] = startTime;
    }
  }
  if (leaderStartTime !== undefined) delete memberStartTimes[String(incoming.pid)];
  return {
    pid: incoming.pid,
    pgid: incoming.pgid,
    command: incoming.command,
    startedAt: incoming.startedAt,
    ...(incoming.logPath !== undefined ? { logPath: incoming.logPath } : {}),
    ...(leaderStartTime !== undefined ? { startTime: leaderStartTime } : {}),
    ...(Object.keys(memberStartTimes).length > 0 ? { startTimes: memberStartTimes } : {}),
    ...(lifecycle !== undefined ? { lifecycle } : {}),
  };
}

function identityFromEntry(entry: ManagedProcessEntry): RecordedGroupIdentity {
  const leaderStartTime = validStartTime(entry.startTime);
  const memberStartTimes: Record<number, string> = {};
  if (isStateRecord(entry.startTimes)) {
    for (const [key, value] of Object.entries(entry.startTimes)) {
      if (!/^\d+$/.test(key)) continue;
      const pid = Number(key);
      if (!isPositiveInteger(pid)) continue;
      const startTime = validStartTime(value);
      if (startTime === undefined) continue;
      if (leaderStartTime !== undefined && pid === entry.pid) continue;
      memberStartTimes[pid] = startTime;
    }
  }
  return {
    pgid: entry.pgid,
    leaderPid: entry.pid,
    ...(leaderStartTime !== undefined ? { leaderStartTime } : {}),
    ...(Object.keys(memberStartTimes).length > 0 ? { memberStartTimes } : {}),
  };
}

function identityForTracking(entry: ManagedProcessEntry, legacyVerify: boolean): RecordedGroupIdentity {
  const identity = identityFromEntry(entry);
  if (!legacyVerify || identity.leaderStartTime !== undefined) return identity;
  return { ...identity, leaderStartTime: LEGACY_MATCHED_START_TIME };
}

export function createProcessTracker(ops: ProcessTrackerOps = {}): ProcessTracker {
  const entries = new Map<number, ManagedProcessEntry>();
  const customVerifyIdentity = ops.verifyIdentity;
  const leaseCleanupIssues: LeaseCleanupIssue[] = [];
  const baseControlOps: ProcessControlOps = {
    ...(ops.killGroup !== undefined
      ? {
          killTarget: (target: number, signal: NodeJS.Signals | 0): void => {
            ops.killGroup!(target < 0 ? -target : target, signal);
          },
        }
      : {}),
    ...(ops.waitMs !== undefined ? { waitMs: ops.waitMs } : {}),
    ...(ops.processControlOps ?? {}),
  };
  const probeControlOps: ProcessControlOps = { ...baseControlOps };
  delete probeControlOps.scanGroup;

  const findTrackedByPgid = (pgid: number): ManagedProcessEntry | undefined => {
    const direct = entries.get(pgid);
    if (direct !== undefined) return direct;
    for (const entry of entries.values()) {
      if (entry.pgid === pgid) return entry;
    }
    return undefined;
  };

  const probeLegacyBoolean = (entry: ManagedProcessEntry): ProcessIdentityState => {
    const scan = scanProcessGroup(entry.pgid, probeControlOps);
    if (scan.status === "gone") return "exited";
    if (scan.status === "ok") return "reused";
    if (scan.reason === "group_alive_without_proc_members" || scan.reason === "proc_unavailable_non_linux") {
      return "reused";
    }
    return "unknown";
  };

  const legacyScanGroup = customVerifyIdentity === undefined
    ? undefined
    : (pgid: number): ProcScanOutcome => {
        const tracked = findTrackedByPgid(pgid) ?? {
          pid: pgid,
          pgid,
          command: "",
          startedAt: "",
        };
        let raw: ProcessIdentityState | boolean;
        try {
          raw = customVerifyIdentity(tracked);
        } catch {
          return { status: "error", reason: "legacy_identity_verify_failed" };
        }
        const state = isProcessIdentityState(raw)
          ? raw
          : raw === true
            ? "matched"
            : probeLegacyBoolean(tracked);
        if (state === "exited") return { status: "gone" };
        if (state === "unknown") return { status: "error", reason: "legacy_identity_unknown" };
        const identity = identityForTracking(tracked, true);
        const leaderPid = identity.leaderPid ?? pgid;
        const leaderStart = identity.leaderStartTime ?? LEGACY_MATCHED_START_TIME;
        const memberStartTimes = identity.memberStartTimes ?? {};
        const leaderStartTime = state === "reused" ? mismatchStartTime(leaderStart) : leaderStart;
        return {
          status: "ok",
          members: [
            { pid: leaderPid, pgrp: pgid, state: "S", startTime: leaderStartTime },
            ...Object.entries(memberStartTimes).map(([key, startTime]) => ({
              pid: Number(key),
              pgrp: pgid,
              state: "S",
              startTime,
            })),
          ],
        };
      };

  const controlOps: ProcessControlOps = {
    ...baseControlOps,
    ...(legacyScanGroup !== undefined ? { scanGroup: legacyScanGroup } : {}),
  };

  const recordLeaseIssue = (
    entry: ManagedProcessEntry,
    leasePath: string,
    result: ReturnType<typeof unlinkOwnFileChecked>,
  ): void => {
    if (result.status === "removed" || result.status === "missing") return;
    leaseCleanupIssues.push({
      pid: entry.pid,
      leasePath,
      status: result.status,
      detail: result.status === "error" ? result.error : result.detail,
    });
  };

  const cleanupEntryLease = (entry: ManagedProcessEntry): void => {
    if (isForegroundEntry(entry)) return;
    const logPath = entry.logPath;
    if (typeof logPath !== "string" || logPath.length === 0) return;
    const leasePath = leasePathFor(logPath);
    const result = unlinkOwnFileChecked(leasePath, dirname(logPath));
    recordLeaseIssue(entry, leasePath, result);
  };

  const removeIfCurrent = (entry: ManagedProcessEntry): boolean => {
    if (entries.get(entry.pid) !== entry) return false;
    entries.delete(entry.pid);
    cleanupEntryLease(entry);
    return true;
  };

  const persistEntryIdentity = (entry: ManagedProcessEntry, identity: RecordedGroupIdentity): void => {
    if (entries.get(entry.pid) !== entry) return;
    const memberStartTimes: Record<string, string> = {};
    for (const [key, value] of Object.entries(identity.memberStartTimes ?? {})) {
      if (!/^\d+$/.test(key)) continue;
      const startTime = validStartTime(value);
      if (startTime === undefined) continue;
      memberStartTimes[key] = startTime;
    }
    entries.set(entry.pid, normalizeEntry(entry, {
      ...entry,
      ...(validStartTime(identity.leaderStartTime) !== undefined ? { startTime: identity.leaderStartTime } : {}),
      ...(Object.keys(memberStartTimes).length > 0 ? { startTimes: memberStartTimes } : {}),
    }));
  };

  const terminateEntry = async (entry: ManagedProcessEntry, signal: ProcessSignal): Promise<boolean> => {
    const result = await terminateGroupVerified(identityForTracking(entry, customVerifyIdentity !== undefined), {
      primarySignal: signal,
      ops: controlOps,
    });
    if (result.status === "terminated" || result.status === "exited") {
      removeIfCurrent(entry);
      return true;
    }
    if (result.status === "reused") {
      removeIfCurrent(entry);
      return false;
    }
    persistEntryIdentity(entry, result.identity);
    return false;
  };

  return {
    register(entry: ManagedProcessEntry) {
      entries.set(entry.pid, normalizeEntry(entries.get(entry.pid), entry));
    },
    unregister(pid: number) {
      return entries.delete(pid);
    },
    isTracked(pid: number) {
      return entries.has(pid);
    },
    list() {
      return Array.from(entries.values());
    },
    async terminate(pid: number, signal: ProcessSignal = "SIGTERM") {
      const entry = entries.get(pid);
      if (entry === undefined) return false;
      return terminateEntry(entry, signal);
    },
    async terminateAll(signal: ProcessSignal = "SIGTERM") {
      const targets = Array.from(entries.values());
      const results = await Promise.all(
        targets.map(async (entry) => ({ entry, reclaimed: await terminateEntry(entry, signal) })),
      );
      return results.filter((result) => result.reclaimed).map((result) => result.entry.pid);
    },
    get leaseCleanupIssues() {
      return [...leaseCleanupIssues];
    },
  };
}

export type CompatStateController = CompatRuntimeState & {
  setState(next: Partial<BranchState>): BranchState;
  restoreFromBranch(entries: readonly unknown[]): BranchState;
  setExternalSystemPrompt(detected: boolean): void;
  hasExternalSystemPrompt(): boolean;
};

function defaultsBranchState(config: CompatConfig): BranchState {
  return {
    schemaVersion: BRANCH_STATE_SCHEMA_VERSION,
    enabled: config.defaultEnabled,
    promptMode: config.promptMode,
    updatedAt: new Date().toISOString(),
  };
}

export function createCompatRuntimeState(
  config: CompatConfig,
  processOps?: ProcessTrackerOps,
): CompatStateController {
  const processes = createProcessTracker(processOps);
  let externalSystemPrompt = false;
  let branchState = defaultsBranchState(config);

  return {
    config,
    processes,
    getBranchState() {
      return { ...branchState };
    },
    getMode(): CompatMode {
      return branchState.enabled ? "on" : "off";
    },
    isEnabled() {
      return branchState.enabled;
    },
    getPromptMode() {
      return branchState.promptMode;
    },
    getOutputDir() {
      return config.outputDir;
    },
    setState(next: Partial<BranchState>) {
      branchState = {
        schemaVersion: BRANCH_STATE_SCHEMA_VERSION,
        enabled: typeof next.enabled === "boolean" ? next.enabled : branchState.enabled,
        promptMode: next.promptMode === "compat" || next.promptMode === "minimal" ? next.promptMode : branchState.promptMode,
        updatedAt: new Date().toISOString(),
      };
      return { ...branchState };
    },
    restoreFromBranch(entries: readonly unknown[]) {
      externalSystemPrompt = false;
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (!isStateRecord(entry) || entry.type !== "custom" || entry.customType !== BRANCH_STATE_ENTRY_TYPE) continue;
        const data = entry.data;
        if (!isStateRecord(data) || data.schemaVersion !== BRANCH_STATE_SCHEMA_VERSION) continue;
        if (typeof data.enabled !== "boolean") continue;
        if (data.promptMode !== "compat" && data.promptMode !== "minimal") continue;
        branchState = {
          schemaVersion: BRANCH_STATE_SCHEMA_VERSION,
          enabled: data.enabled,
          promptMode: data.promptMode,
          updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : new Date().toISOString(),
        };
        return { ...branchState };
      }
      branchState = defaultsBranchState(config);
      return { ...branchState };
    },
    setExternalSystemPrompt(detected: boolean) {
      externalSystemPrompt = detected;
    },
    hasExternalSystemPrompt() {
      return externalSystemPrompt;
    },
  };
}

export interface SystemPromptOptionsLike {
  customPrompt?: string;
  appendSystemPrompt?: string;
  sections?: Record<string, string>;
  selectedTools?: readonly string[];
  hiddenTools?: readonly string[];
  toolSnippets?: Record<string, string>;
  forceSystemPrompt?: string;
  [key: string]: unknown;
}

export interface BeforeAgentStartEventLike {
  systemPromptOptions?: SystemPromptOptionsLike;
  [key: string]: unknown;
}

function resolveVisibleTools(options: SystemPromptOptionsLike): string[] {
  const selected =
    options.selectedTools === undefined
      ? [...DEFAULT_MINIMAL_TOOLS]
      : (readStringNames(options.selectedTools) ?? []);
  const hidden = new Set(readStringNames(options.hiddenTools) ?? []);
  const seen = new Set<string>();
  const visible: string[] = [];
  for (const name of selected) {
    if (hidden.has(name) || seen.has(name)) continue;
    seen.add(name);
    visible.push(name);
  }
  return visible;
}

function buildCompatInstructions(options: SystemPromptOptionsLike): string {
  const visible = new Set(resolveVisibleTools(options));
  const fileTools = FILE_TOOL_NAMES.filter((name) => visible.has(name));
  const hasBash = visible.has("bash");
  const parts: string[] = [VERIFY_GUIDELINE];
  if (fileTools.length > 0) {
    const list = fileTools.join("/");
    const verb = fileTools.includes("read")
      ? fileTools.length > 1
        ? "inspecting and changing"
        : "inspecting"
      : "changing";
    if (list === "read/edit/write") {
      parts.push(
        hasBash
          ? `Prefer read/edit/write for file inspection and edits; use ${BASH_GUIDELINE_BODY}.`
          : "Prefer read/edit/write for file inspection and edits.",
      );
    } else if (hasBash) {
      parts.push(`Prefer ${list} for ${verb} files; use ${BASH_GUIDELINE_BODY}.`);
    } else {
      parts.push(`Prefer ${list} for ${verb} files.`);
    }
  } else if (hasBash) {
    parts.push(`Use ${BASH_GUIDELINE_BODY}.`);
  }
  parts.push(ASK_GUIDELINE);
  return parts.join("\n");
}

function buildToolSection(options: SystemPromptOptionsLike): string {
  const snippets = isStateRecord(options.toolSnippets) ? options.toolSnippets : {};
  const lines = resolveVisibleTools(options).map((name) => {
    const snippetValue = snippets[name];
    const snippet = typeof snippetValue === "string" ? snippetValue.trim() : "";
    return snippet.length > 0 ? `- ${name}: ${snippet}` : `- ${name}`;
  });
  return lines.length > 0 ? `Available tools:\n${lines.join("\n")}` : "Available tools: none reported for this session.";
}

function writeOwnedSection(sections: Record<string, string>, key: string, content: string): void {
  const existing = sections[key];
  if (existing === undefined || existing === "" || existing === content) {
    sections[key] = content;
  }
}

function markExternalSystemPrompt(state: CompatRuntimeState, detected: boolean): void {
  const controller = state as Partial<CompatStateController>;
  controller.setExternalSystemPrompt?.(detected);
}

export function applyCompatSystemPrompt(
  state: CompatRuntimeState,
  event: BeforeAgentStartEventLike | undefined,
): undefined {
  if (!state.isEnabled()) return undefined;
  const options = event?.systemPromptOptions;
  if (!isStateRecord(options)) return undefined;
  if (options.forceSystemPrompt !== undefined) {
    markExternalSystemPrompt(state, true);
    return undefined;
  }
  markExternalSystemPrompt(state, false);
  const sections = isStateRecord(options.sections) ? options.sections : (options.sections = {});
  if (state.getPromptMode() === "minimal") {
    const existing = typeof options.customPrompt === "string" ? options.customPrompt : "";
    const instructions = buildCompatInstructions(options);
    if (existing.trim().length === 0) {
      options.customPrompt = `${MINIMAL_PREAMBLE_PREFIX}\n${instructions}`;
    } else if (!existing.includes(instructions)) {
      options.customPrompt = `${existing}\n\n${instructions}`;
    }
    writeOwnedSection(sections, TOOLS_SECTION_KEY, buildToolSection(options));
    return undefined;
  }
  writeOwnedSection(sections, GUIDELINES_SECTION_KEY, buildCompatInstructions(options));
  return undefined;
}

export interface CompatUiLike {
  notify(message: string, level?: "info" | "warning" | "error"): void;
}

export interface CompatSessionManagerLike {
  getBranch(): readonly unknown[];
}

export interface CompatCommandContextLike {
  isIdle?: () => boolean;
  ui?: CompatUiLike;
  sessionManager?: CompatSessionManagerLike;
}

export interface CompatExtensionApi {
  registerCommand(
    name: string,
    command: { description: string; handler: (args: string, ctx: CompatCommandContextLike) => unknown },
  ): void;
  on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void;
  appendEntry(customType: string, data: unknown): void;
}

function isCompatConfig(value: unknown): value is CompatConfig {
  return (
    isStateRecord(value) &&
    typeof value.bashTimeoutSec === "number" &&
    typeof value.outputDir === "string" &&
    typeof value.defaultEnabled === "boolean"
  );
}

function isStateController(value: unknown): value is CompatStateController {
  return (
    isStateRecord(value) &&
    typeof value.setState === "function" &&
    typeof value.restoreFromBranch === "function" &&
    typeof value.getBranchState === "function" &&
    typeof value.isEnabled === "function"
  );
}

export function registerStateAndPromptHooks(
  pi: CompatExtensionApi,
  input?: CompatStateController | CompatConfig,
): CompatStateController {
  const state: CompatStateController = isStateController(input)
    ? input
    : createCompatRuntimeState(isCompatConfig(input) ? input : loadCompatConfig());

  const notify = (ctx: CompatCommandContextLike, message: string, level: "info" | "warning" | "error" = "info") => {
    ctx?.ui?.notify?.(message, level);
  };
  const requireIdle = (ctx: CompatCommandContextLike, action: string): boolean => {
    if (ctx?.isIdle?.() === true) return true;
    notify(ctx, `请等待当前回合空闲后再切换（/oppi ${action}）。`, "warning");
    return false;
  };
  const restoreFromContext = (event: unknown, ctx: unknown) => {
    const fromCtx = isStateRecord(ctx) ? ctx.sessionManager : undefined;
    const fromEvent = isStateRecord(event) ? event.sessionManager : undefined;
    const manager = (fromCtx ?? fromEvent) as CompatSessionManagerLike | undefined;
    state.restoreFromBranch(manager?.getBranch?.() ?? []);
  };

  pi.registerCommand("oppi", {
    description: "Inspect pi-oppi-compat state, switch modes, or clean tracked background processes",
    handler: async (args, ctx) => {
      const tokens = String(args ?? "").trim().split(/\s+/).filter(Boolean);
      const command = (tokens[0] ?? "status").toLowerCase();
      if (command === "status") {
        const detected = state.hasExternalSystemPrompt();
        const detail = detected ? "; 当前会话存在外部强制 systemPrompt，扩展提示未注入" : "";
        const tracked = state.processes.list().length;
        const unconfirmed = tracked > 0 ? `; ${tracked} unconfirmed/unreclaimed process group(s)` : "";
        const forced = detected ? "detected" : "none";
        const status = `pi-oppi-compat: enabled=${state.getMode()}, promptMode=${state.getPromptMode()}, `
          + `trackedProcesses=${tracked}, forceSystemPrompt=${forced}${detail}${unconfirmed}`;
        notify(ctx, status);
        return;
      }
      if (command === "on" || command === "off") {
        if (!requireIdle(ctx, command)) return;
        const next = state.setState({ enabled: command === "on" });
        pi.appendEntry(BRANCH_STATE_ENTRY_TYPE, next);
        notify(ctx, `pi-oppi-compat enabled=${command}.`, "info");
        return;
      }
      if (command === "prompt") {
        const mode = (tokens[1] ?? "").toLowerCase();
        if (mode !== "compat" && mode !== "minimal") {
          notify(ctx, USAGE, "warning");
          return;
        }
        if (!requireIdle(ctx, `prompt ${mode}`)) return;
        const next = state.setState({ promptMode: mode });
        pi.appendEntry(BRANCH_STATE_ENTRY_TYPE, next);
        notify(ctx, `pi-oppi-compat promptMode=${mode}.`, "info");
        return;
      }
      if (command === "cleanup") {
        const busy = ctx?.isIdle?.() === false;
        const tracked = state.processes.list();
        const foreground = tracked.filter(isForegroundEntry);
        const background = tracked.filter((entry: ManagedProcessEntry) => !isForegroundEntry(entry));
        const reclaimed = await Promise.all(
          background.map(async (entry: ManagedProcessEntry) => ((await state.processes.terminate(entry.pid)) ? entry.pid : undefined)),
        );
        const pids = reclaimed.filter((pid): pid is number => pid !== undefined);
        const remaining = state.processes.list().length;
        const suffix = remaining > 0 ? `; ${remaining} process group(s) still active or unconfirmed/unreclaimed` : "";
        const foregroundNote = busy
          ? `; 已清理 ${pids.length} 个已追踪后台进程组，当前运行中的前台命令不受影响`
            + " (running foreground commands are unaffected)"
          : foreground.length > 0
            ? `; skipped ${foreground.length} running foreground command(s)`
            : "";
        const tracker = state.processes as Partial<ProcessTracker>;
        const cleanupIssues = tracker.leaseCleanupIssues ?? [];
        const issueSuffix = cleanupIssues.length > 0
          ? `; ${cleanupIssues.length} lease cleanup issue(s): ${cleanupIssues[0]?.detail ?? ""}`
          : "";
        notify(
          ctx,
          `pi-oppi-compat cleanup: terminated ${pids.length} tracked process group(s)`
            + `${foregroundNote}${issueSuffix}${suffix}.`,
          remaining > 0 || foreground.length > 0 || cleanupIssues.length > 0 ? "warning" : "info",
        );
        return;
      }
      notify(ctx, USAGE, "warning");
    },
  });
  pi.on("session_start", restoreFromContext);
  pi.on("session_tree", restoreFromContext);
  pi.on("session_shutdown", async () => {
    await state.processes.terminateAll();
  });
  pi.on("before_agent_start", (event) => applyCompatSystemPrompt(state, event as BeforeAgentStartEventLike));
  return state;
}
