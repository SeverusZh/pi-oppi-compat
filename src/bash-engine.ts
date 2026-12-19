import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { open as openAsync } from "node:fs/promises";
import { constants as osConstants, homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import {
  defaultCompatOutputDir,
  type CompatRuntimeState,
  type ManagedProcessEntry,
  type TruncationStrategy,
} from "./types.ts";
import {
  collapseCarriageReturns as textCollapseCarriageReturns,
  codePointLength as textCodePointLength,
  countLines as textCountLines,
  errorCode as textErrorCode,
  errorMessage as textErrorMessage,
  isRecord as textIsRecord,
  sliceCodePoints as textSliceCodePoints,
  trimIncompleteUtf8End as textTrimIncompleteUtf8End,
  trimIncompleteUtf8Start as textTrimIncompleteUtf8Start,
  truncateOutputHeadTail as textTruncateOutputHeadTail,
  truncateOutputTailOnly as textTruncateOutputTailOnly,
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
} from "./text-utils.ts";
import {
  readProcStatStrict as processReadProcStatStrict,
  snapshotGroupIdentity as processSnapshotGroupIdentity,
  terminateForegroundKeepBackground as processTerminateForegroundKeepBackground,
  terminateGroupVerified as processTerminateGroupVerified,
  verifyGroupIdentity as processVerifyGroupIdentity,
  type ProcMemberInfo as PcMemberInfo,
  type ProcessControlOps as PcOps,
  type ProcessIdentityState as PcIdentityState,
  type RecordedGroupIdentity as PcGroupIdentity,
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
} from "./process-control.ts";
import {
  FULL_LOG_SUFFIX as OUTPUT_FULL_LOG_SUFFIX,
  OWN_LOG_PREFIX as OUTPUT_LOG_PREFIX,
  RUN_LOG_SUFFIX as OUTPUT_RUN_LOG_SUFFIX,
  ensurePrivateOutputDir as leaseEnsurePrivateOutputDir,
  leasePathFor as leasePathForOutputLog,
  pruneOutputLogs as leasePruneOutputLogs,
  publishFullLogWithLease as leasePublishFullLogWithLease,
  safeUnlinkOwnFile as leaseSafeUnlinkOwnFile,
  unlinkOwnFileChecked as leaseUnlinkOwnFileChecked,
  writeLeaseAtomic as leaseWriteLeaseAtomic,
  type OutputLogLease as OutputLeaseRecord,
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
} from "./output-lease.ts";

// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { ensurePrivateOutputDir, pruneOutputLogs } from "./output-lease.ts";
export { textCollapseCarriageReturns as collapseCarriageReturns };

const isBashRecord: (value: unknown) => value is Record<string, unknown> = textIsRecord;

export interface BoundedReadResult {
  text: string;
  content: string;
  totalBytes: number;
  totalLines: number;
  outputLines: number;
  outputBytes: number;
  truncated: boolean;
  truncatedBy: "bytes" | "lines" | null;
  lastLinePartial: boolean;
  firstLineExceedsLimit: boolean;
}

export interface OutputLogLimits {
  maxLogFiles: number;
  maxLogBytes: number;
  maxLogAgeDays: number;
}

export interface PreparedBashArgs {
  command: string;
  timeout?: number;
}

export interface ToolDefinition<P = any, R = any> {
  name: string;
  label?: string;
  description?: string;
  promptSnippet?: string;
  promptGuidelines?: readonly string[];
  parameters?: any;
  outputSchema?: any;
  prepareArguments?: (args: unknown) => P;
  execute?: (
    toolCallId: string,
    params: P,
    signal?: AbortSignal,
    onUpdate?: (update: R) => void,
    ctx?: any,
  ) => Promise<R>;
}

export interface CompatBashToolDeps {
  state: CompatRuntimeState;
  baseCwd: string;
  nativeFactory: (cwd: string) => ToolDefinition<any, any>;
  Type: any;
  procOps?: PcOps;
  previewReader?: (filePath: string, maxChars: number) => Promise<string>;
  defaultOutputDir?: string;
}

const BASH_SESSION_ENV_KEYS = ["PI_SESSION_ID", "PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"];
const BASH_FILE_VIEWERS =
  /^(cat|bat|batcat|less|more|nl|head|tail|sed|awk|gawk|mawk|grep|egrep|fgrep|rg|ag|ack|wc|sort|uniq|cut|tr|jq|yq|find)$/;
const BASH_ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const BASH_COMMAND_PREFIXES = new Set(["env", "command", "time", "sudo", "nice", "stdbuf"]);
const BASH_BUILD_TOOLS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "cargo",
  "pytest",
  "make",
  "cmake",
  "tsc",
  "mvn",
  "gradle",
  "gradlew",
  "dotnet",
  "gcc",
  "g++",
  "clang",
  "rustc",
]);
const BASH_SMALL_READ_FLOOR = 256 * 1024;
let bashLogSequence = 0;

function bashMapTruncation(
  output: ReturnType<typeof textTruncateOutputTailOnly>,
  totalBytes: number,
  totalLines: number,
  rawTruncated: boolean,
): BoundedReadResult {
  const truncated = output.truncated || rawTruncated;
  return {
    text: output.displayText,
    content: output.text,
    totalBytes,
    totalLines,
    outputLines: output.outputLines,
    outputBytes: output.outputBytes,
    truncated,
    truncatedBy: truncated ? "bytes" : null,
    lastLinePartial: output.lastLinePartial,
    firstLineExceedsLimit: output.firstLineExceedsLimit,
  };
}

function bashEmptyRead(): BoundedReadResult {
  return {
    text: "",
    content: "",
    totalBytes: 0,
    totalLines: 0,
    outputLines: 0,
    outputBytes: 0,
    truncated: false,
    truncatedBy: null,
    lastLinePartial: false,
    firstLineExceedsLimit: false,
  };
}

function bashDropLeadingPartialLine(text: string): string {
  const newlineIndex = text.indexOf("\n");
  return newlineIndex >= 0 ? text.slice(newlineIndex + 1) : "";
}

function bashCodePointPrefix(text: string, limit: number): string {
  if (limit <= 0 || text.length === 0) return "";
  let offset = 0;
  let count = 0;
  while (offset < text.length && count < limit) {
    const code = text.charCodeAt(offset);
    const isPair = code >= 0xd800 && code <= 0xdbff && offset + 1 < text.length
      && text.charCodeAt(offset + 1) >= 0xdc00 && text.charCodeAt(offset + 1) <= 0xdfff;
    offset += isPair ? 2 : 1;
    count += 1;
  }
  return offset >= text.length ? text : text.slice(0, offset);
}

function bashCodePointSuffix(text: string, limit: number): string {
  if (limit <= 0 || text.length === 0) return "";
  let offset = text.length;
  let count = 0;
  while (offset > 0 && count < limit) {
    const code = text.charCodeAt(offset - 1);
    if (code >= 0xdc00 && code <= 0xdfff && offset >= 2) {
      const previous = text.charCodeAt(offset - 2);
      if (previous >= 0xd800 && previous <= 0xdbff) {
        offset -= 2;
        count += 1;
        continue;
      }
    }
    offset -= 1;
    count += 1;
  }
  return offset <= 0 ? text : text.slice(offset);
}

function bashStreamBoundedResult(
  fd: number,
  size: number,
  max: number,
  strategy: TruncationStrategy,
): BoundedReadResult {
  const windowChars = Math.max(max * 4, 8192);
  const decoder = new StringDecoder("utf8");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let position = 0;
  let rawCodePoints = 0;
  let headText = "";
  let headLength = 0;
  let tailItems: Array<string | undefined> = [];
  let tailHead = 0;
  let tailCount = 0;
  let tailCapacity = 0;
  let tailStored = 0;
  const tailQueueClear = (): void => {
    tailItems = [];
    tailHead = 0;
    tailCount = 0;
    tailCapacity = 0;
  };
  const tailQueuePush = (value: string): void => {
    if (tailCount === tailCapacity) {
      const nextCapacity = Math.max(16, tailCapacity * 2);
      const next: Array<string | undefined> = new Array(nextCapacity);
      for (let index = 0; index < tailCount; index += 1) {
        next[index] = tailItems[(tailHead + index) % tailCapacity];
      }
      tailItems = next;
      tailHead = 0;
      tailCapacity = nextCapacity;
    }
    tailItems[(tailHead + tailCount) % tailCapacity] = value;
    tailCount += 1;
  };
  const tailQueuePeek = (): string | undefined => (tailCount > 0 ? tailItems[tailHead] : undefined);
  const tailQueueShift = (): void => {
    if (tailCount === 0) return;
    tailItems[tailHead] = undefined;
    tailHead = (tailHead + 1) % tailCapacity;
    tailCount -= 1;
  };
  const tailQueueJoin = (): string => {
    const parts: string[] = [];
    for (let index = 0; index < tailCount; index += 1) {
      const item = tailItems[(tailHead + index) % tailCapacity];
      if (item !== undefined) parts.push(item);
    }
    return parts.join("");
  };
  let decodeEnd = size;
  if (size > 0) {
    const probeLength = Math.min(4, size);
    const probe = Buffer.allocUnsafe(probeLength);
    const probeRead = readSync(fd, probe, 0, probeLength, size - probeLength);
    if (probeRead > 0) {
      const trimmedProbe = textTrimIncompleteUtf8End(probe.subarray(0, probeRead));
      decodeEnd = size - (probeRead - trimmedProbe.length);
    }
  }
  let lineHead = "";
  let lineHeadLength = 0;
  let lineTail = "";
  let lineTailLength = 0;
  let lineCharCount = 0;
  let totalChars = 0;
  let totalNewlines = 0;
  let partialLine = false;
  let pendingCR = false;
  const appendHead = (text: string): void => {
    if (!text || headLength >= windowChars) return;
    const piece = bashCodePointPrefix(text, windowChars - headLength);
    const pieceLength = textCodePointLength(piece);
    if (pieceLength === 0) return;
    headText += piece;
    headLength += pieceLength;
  };
  const appendTail = (text: string): void => {
    if (!text) return;
    const textLength = textCodePointLength(text);
    if (textLength <= 0) return;
    if (textLength >= windowChars) {
      tailQueueClear();
      tailQueuePush(bashCodePointSuffix(text, windowChars));
      tailStored = windowChars;
      return;
    }
    tailQueuePush(text);
    tailStored += textLength;
    while (tailStored > windowChars * 2 && tailCount > 0) {
      const first = tailQueuePeek();
      if (first === undefined) break;
      const firstLength = textCodePointLength(first);
      if (tailStored - firstLength < windowChars) break;
      tailQueueShift();
      tailStored -= firstLength;
    }
  };
  const resetLine = (): void => {
    lineHead = "";
    lineHeadLength = 0;
    lineTail = "";
    lineTailLength = 0;
    lineCharCount = 0;
  };
  const appendLineText = (segment: string): void => {
    if (!segment) return;
    const segmentLength = textCodePointLength(segment);
    if (segmentLength <= 0) return;
    lineCharCount += segmentLength;
    if (lineHeadLength < windowChars) {
      const piece = bashCodePointPrefix(segment, windowChars - lineHeadLength);
      const pieceLength = textCodePointLength(piece);
      if (pieceLength > 0) {
        lineHead += piece;
        lineHeadLength += pieceLength;
      }
    }
    if (segmentLength >= windowChars) {
      lineTail = bashCodePointSuffix(segment, windowChars);
      lineTailLength = windowChars;
      return;
    }
    if (lineTailLength + segmentLength <= windowChars) {
      lineTail += segment;
      lineTailLength += segmentLength;
      return;
    }
    lineTail = bashCodePointSuffix(lineTail + segment, windowChars);
    lineTailLength = textCodePointLength(lineTail);
  };
  const flushLine = (withNewline: boolean): void => {
    if (lineCharCount > 0) {
      appendHead(lineHead);
      appendTail(lineTail);
      totalChars += lineCharCount;
      if (!withNewline) partialLine = true;
    }
    if (withNewline) {
      appendHead("\n");
      appendTail("\n");
      totalChars += 1;
      totalNewlines += 1;
    }
    resetLine();
  };
  const processChunk = (chunk: string): void => {
    if (!chunk) return;
    rawCodePoints += textCodePointLength(chunk);
    let index = 0;
    while (index < chunk.length) {
      if (pendingCR) {
        if (chunk.charCodeAt(index) === 10) {
          pendingCR = false;
          index += 1;
          flushLine(true);
          continue;
        }
        pendingCR = false;
        resetLine();
      }
      const code = chunk.charCodeAt(index);
      if (code === 13) {
        pendingCR = true;
        index += 1;
        continue;
      }
      if (code === 10) {
        index += 1;
        flushLine(true);
        continue;
      }
      let end = index + 1;
      while (end < chunk.length) {
        const next = chunk.charCodeAt(end);
        if (next === 13 || next === 10) break;
        end += 1;
      }
      appendLineText(chunk.slice(index, end));
      index = end;
    }
  };
  while (position < decodeEnd) {
    const bytesRead = readSync(fd, buffer, 0, Math.min(buffer.length, decodeEnd - position), position);
    if (bytesRead <= 0) break;
    position += bytesRead;
    processChunk(decoder.write(buffer.subarray(0, bytesRead)));
  }
  processChunk(decoder.end());
  if (pendingCR) {
    pendingCR = false;
    resetLine();
  }
  flushLine(false);
  let tailText = tailQueueJoin();
  let tailLength = textCodePointLength(tailText);
  if (tailLength > windowChars) {
    tailText = bashCodePointSuffix(tailText, windowChars);
    tailLength = windowChars;
  }
  const totalLines = totalNewlines + (partialLine ? 1 : 0);
  const rawTruncated = rawCodePoints > max;
  let firstLineExceedsLimit = false;
  const firstNewline = headText.indexOf("\n");
  if (firstNewline >= 0) {
    firstLineExceedsLimit = textCodePointLength(headText.slice(0, firstNewline)) > max;
  } else if (headLength < totalChars) {
    firstLineExceedsLimit = true;
  } else {
    firstLineExceedsLimit = textCodePointLength(headText) > max;
  }
  if (strategy === "tail-only" || max < 128 || totalChars <= max) {
    const source = totalChars <= max ? headText : tailText;
    const output = textTruncateOutputTailOnly(source, max, { rawTruncated });
    const mapped = bashMapTruncation(output, size, totalLines, rawTruncated);
    mapped.firstLineExceedsLimit = firstLineExceedsLimit;
    return mapped;
  }
  const bannerEstimate = `... [omitted ${totalLines} lines / ${totalChars} chars] ...`;
  const usable = Math.max(1, max - textCodePointLength(bannerEstimate) - 4);
  const headBudget = Math.max(0, Math.floor(usable / 3));
  const tailBudget = Math.max(0, usable - headBudget);
  let head = textSliceCodePoints(headText, 0, headBudget);
  if (headBudget > 0 && headBudget < totalChars) {
    const lastCut = textSliceCodePoints(headText, headBudget - 1, headBudget);
    if (lastCut !== "\n") {
      const newline = head.lastIndexOf("\n");
      if (newline >= 0) head = head.slice(0, newline);
    }
  }
  const tailStart = Math.max(0, totalChars - tailBudget);
  const tailWindowStart = totalChars - tailLength;
  const tailOffset = Math.max(0, tailStart - tailWindowStart);
  let tail = textSliceCodePoints(tailText, tailOffset, tailLength);
  let lastLinePartial = false;
  if (tailStart > 0) {
    const previous = textSliceCodePoints(tailText, tailOffset - 1, tailOffset);
    if (previous !== "\n") {
      const newline = tail.indexOf("\n");
      if (newline >= 0) tail = tail.slice(newline + 1);
      else lastLinePartial = true;
    }
  }
  const cleanHead = head.replace(/\n+$/, "");
  const textOut = `${cleanHead}${cleanHead && tail ? "\n" : ""}${tail}`;
  const outputLines = textCountLines(textOut);
  const omittedLines = Math.max(0, totalLines - outputLines);
  const omittedChars = Math.max(0, totalChars - textCodePointLength(textOut));
  const banner = `... [omitted ${omittedLines} lines / ${omittedChars} chars] ...`;
  const displayParts: string[] = [];
  if (cleanHead) displayParts.push(cleanHead);
  displayParts.push(banner);
  if (tail) displayParts.push(tail);
  return {
    text: displayParts.join("\n"),
    content: textOut,
    totalBytes: size,
    totalLines,
    outputLines,
    outputBytes: Buffer.byteLength(textOut),
    truncated: true,
    truncatedBy: "bytes",
    lastLinePartial,
    firstLineExceedsLimit,
  };
}

export function detectTruncationStrategy(command: string): TruncationStrategy {
  const segments = command
    .split(/\s*(?:&&|\|\||;|\||\n)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (segments.length === 0) return "tail-only";
  for (const segment of segments) {
    const tokens = segment.split(/\s+/).filter(Boolean);
    let index = 0;
    while (
      index < tokens.length
      && (BASH_ENV_ASSIGNMENT.test(tokens[index] ?? "") || BASH_COMMAND_PREFIXES.has(tokens[index] ?? ""))
    ) {
      index += 1;
    }
    const raw = tokens[index] ?? "";
    const base = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
    const args = tokens.slice(index + 1);
    if (!base || BASH_FILE_VIEWERS.test(base)) return "tail-only";
    if (base === "git" && (args.includes("log") || args.includes("diff"))) continue;
    if ((base === "node" || base === "deno" || base === "exec") && args.includes("--test")) continue;
    if (base === "go" && ["test", "build", "vet"].includes(args[0] ?? "")) continue;
    if ((base === "python" || base === "python3") && !(args.includes("-m") && args.includes("pytest"))) {
      return "tail-only";
    }
    if (base === "python" || base === "python3" || BASH_BUILD_TOOLS.has(base)) continue;
    return "tail-only";
  }
  return "head-tail";
}

export function readBoundedFileText(filePath: string, maxChars: number, strategy: TruncationStrategy): BoundedReadResult {
  const max = Math.max(1, Math.floor(maxChars));
  const size = statSync(filePath).size;
  if (size <= Math.max(max * 4, BASH_SMALL_READ_FLOOR)) {
    const rawBuffer = textTrimIncompleteUtf8Start(textTrimIncompleteUtf8End(readFileSync(filePath)));
    const rawText = rawBuffer.toString("utf8");
    const text = textCollapseCarriageReturns(rawText);
    const totalLines = textCountLines(text);
    const rawTruncated = textCodePointLength(rawText) > max;
    const output = strategy === "tail-only"
      ? textTruncateOutputTailOnly(text, max, { rawTruncated })
      : textTruncateOutputHeadTail(text, max, totalLines);
    return bashMapTruncation(output, size, totalLines, rawTruncated);
  }
  const fd = openSync(filePath, "r");
  try {
    return bashStreamBoundedResult(fd, size, max, strategy);
  } finally {
    closeSync(fd);
  }
}

async function bashTailPreview(filePath: string, maxChars: number): Promise<string> {
  let handle: Awaited<ReturnType<typeof openAsync>> | undefined;
  try {
    handle = await openAsync(filePath, "r");
    const stats = await handle.stat();
    const size = stats.size;
    if (size <= 0) return "";
    const windowBytes = Math.min(size, Math.min(Math.max(maxChars * 2, 1024), 32768));
    const offset = size - windowBytes;
    let dropLeadingPartial = false;
    if (offset > 0) {
      const previous = Buffer.allocUnsafe(1);
      const previousRead = await handle.read(previous, 0, 1, offset - 1);
      if (previousRead.bytesRead === 1 && previous[0] !== 10) dropLeadingPartial = true;
    }
    const buffer = Buffer.allocUnsafe(windowBytes);
    const { bytesRead } = await handle.read(buffer, 0, windowBytes, offset);
    if (bytesRead <= 0) return "";
    let slice = textTrimIncompleteUtf8Start(buffer.subarray(0, bytesRead));
    slice = textTrimIncompleteUtf8End(slice);
    let text = textCollapseCarriageReturns(slice.toString("utf8"));
    if (dropLeadingPartial) text = bashDropLeadingPartialLine(text);
    return textTruncateOutputTailOnly(text, maxChars).text;
  } catch {
    return "";
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        // Closing a preview handle must not mask the read result.
      }
    }
  }
}

export function prepareBashArguments(args: unknown): PreparedBashArgs {
  const expected =
    "Expected parameters: command (required, string), timeout (optional, seconds, max 86400). "
    + "Accepted aliases: cmd, script -> command; timeout_seconds, timeoutSeconds, timeout_sec -> timeout.";
  if (!isBashRecord(args)) throw new Error(`Invalid bash arguments: expected an object. ${expected}`);
  const allowed = new Set([
    "command",
    "timeout",
    "cmd",
    "script",
    "timeout_seconds",
    "timeoutSeconds",
    "timeout_sec",
  ]);
  const unknown = Object.keys(args).filter((key) => !allowed.has(key));
  const hasOwn = (key: string): boolean => Object.prototype.hasOwnProperty.call(args, key);
  const pick = (names: readonly string[]): string | number | undefined => {
    for (const name of names) {
      if (hasOwn(name) && args[name] !== undefined) return args[name] as string | number | undefined;
    }
    return undefined;
  };
  const errors: string[] = [];
  const command = pick(["command", "cmd", "script"]);
  const timeout = pick(["timeout", "timeout_seconds", "timeoutSeconds", "timeout_sec"]);
  if (command === undefined || command === null) errors.push("missing required parameter command");
  else if (typeof command !== "string" || command.trim() === "") {
    errors.push("command must be a non-empty string");
  }
  if (
    timeout !== undefined
    && timeout !== null
    && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0 || timeout > 86400)
  ) {
    errors.push("timeout must be a positive number of seconds (max 86400)");
  }
  if (unknown.length > 0) errors.push(`unknown parameters: ${unknown.join(", ")}`);
  if (errors.length > 0) throw new Error(`Invalid bash arguments: ${errors.join("; ")}. ${expected}`);
  return timeout === undefined || timeout === null
    ? { command: command as string }
    : { command: command as string, timeout: timeout as number };
}

function bashRaceTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<T>((resolvePromise) => {
      timer = setTimeout(() => resolvePromise(fallback), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function bashBuildEnv(ctx: any): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of BASH_SESSION_ENV_KEYS) delete env[key];
  if (!ctx) return env;
  const set = (key: string, value: unknown): void => {
    if (value) env[key] = String(value);
  };
  set("PI_SESSION_ID", ctx.sessionManager?.getSessionId?.());
  set("PI_SESSION_FILE", ctx.sessionManager?.getSessionFile?.());
  set("PI_PROVIDER", ctx.model?.provider);
  set("PI_MODEL", ctx.model?.id);
  set("PI_REASONING_LEVEL", ctx.thinkingLevel);
  return env;
}

function bashAppendStatus(text: string, status: string): string {
  return `${text ? `${text}\n\n` : ""}${status}`;
}

function bashSignalExitCode(signal: NodeJS.Signals | null): number | null {
  if (!signal) return null;
  const number = (osConstants.signals as Record<string, number | undefined>)[signal];
  return 128 + (number ?? 0);
}

function bashReadStartTime(pid: number, ops: PcOps): string | undefined {
  let read: { status: "ok"; info: PcMemberInfo } | { status: "gone" } | { status: "error"; reason: string };
  try {
    read = ops.readSingleProcess !== undefined ? ops.readSingleProcess(pid) : processReadProcStatStrict(pid);
  } catch {
    return undefined;
  }
  return read.status === "ok" ? read.info.startTime : undefined;
}

function bashLeaderRef(pid: number, leaderStartTime: string | undefined): {
  leaderPid: number;
  leaderStartTime?: string;
} {
  return {
    leaderPid: pid,
    ...(leaderStartTime !== undefined ? { leaderStartTime } : {}),
  };
}

type BashIdentityVerification = {
  state: PcIdentityState;
  identity: PcGroupIdentity;
  members: PcMemberInfo[];
  detail?: string;
};

function bashVerifyIdentity(identity: PcGroupIdentity, ops: PcOps): BashIdentityVerification {
  let verify: ReturnType<typeof processVerifyGroupIdentity>;
  try {
    verify = processVerifyGroupIdentity(identity, ops);
  } catch (error) {
    return { state: "unknown", identity, members: [], detail: `verify_failed:${textErrorMessage(error)}` };
  }
  const members = verify.members ?? [];
  const detail = verify.detail !== undefined ? { detail: verify.detail } : {};
  if (verify.state === "matched") {
    return {
      state: "matched",
      identity: processSnapshotGroupIdentity(identity.pgid, identity, members),
      members,
      ...detail,
    };
  }
  return { state: verify.state, identity, members, ...detail };
}

function bashEntryIdentity(entry: ManagedProcessEntry): PcGroupIdentity {
  const memberStartTimes: Record<number, string> = {};
  const startTimes = entry.startTimes;
  if (startTimes !== undefined) {
    for (const [key, value] of Object.entries(startTimes)) {
      if (!/^\d+$/.test(key)) continue;
      const memberPid = Number(key);
      if (!Number.isInteger(memberPid) || memberPid <= 0) continue;
      if (typeof value !== "string" || !/^\d+$/.test(value)) continue;
      memberStartTimes[memberPid] = value;
    }
  }
  const leaderStartTime = typeof entry.startTime === "string" && /^\d+$/.test(entry.startTime)
    ? entry.startTime
    : undefined;
  return {
    pgid: entry.pgid,
    leaderPid: entry.pid,
    ...(leaderStartTime !== undefined ? { leaderStartTime } : {}),
    ...(Object.keys(memberStartTimes).length > 0 ? { memberStartTimes } : {}),
  };
}

function bashToEntryStartTimes(identity: PcGroupIdentity): Record<string, string> | undefined {
  const source: Readonly<Record<string, string>> | undefined = identity.memberStartTimes;
  if (source === undefined) return undefined;
  const converted: Record<string, string> = {};
  for (const [pid, startTime] of Object.entries(source)) converted[pid] = String(startTime);
  return Object.keys(converted).length > 0 ? converted : undefined;
}

function bashBuildBackgroundLease(
  token: string,
  identity: PcGroupIdentity,
  createdAt: string,
): Extract<OutputLeaseRecord, { kind: "background" }> {
  const memberStartTimes = identity.memberStartTimes;
  return {
    schemaVersion: 2,
    kind: "background",
    token,
    pgid: identity.pgid,
    ...(identity.leaderPid !== undefined ? { leaderPid: identity.leaderPid } : {}),
    ...(identity.leaderStartTime !== undefined ? { leaderStartTime: identity.leaderStartTime } : {}),
    ...(memberStartTimes !== undefined && Object.keys(memberStartTimes).length > 0 ? { memberStartTimes } : {}),
    createdAt,
  };
}

function bashTruncationDetails(
  read: BoundedReadResult,
  maxChars: number,
  fullOutputPath?: string,
  fullOutputError?: string,
  leaseError?: string,
) {
  return {
    truncation: {
      content: read.content,
      truncated: read.truncated,
      truncatedBy: read.truncatedBy,
      totalLines: read.totalLines,
      totalBytes: read.totalBytes,
      outputLines: read.outputLines,
      outputBytes: read.outputBytes,
      lastLinePartial: read.lastLinePartial,
      firstLineExceedsLimit: read.firstLineExceedsLimit,
      maxLines: 2000,
      maxBytes: maxChars,
    },
    ...(fullOutputPath !== undefined ? { fullOutputPath } : {}),
    ...(fullOutputError !== undefined ? { fullOutputError } : {}),
    ...(leaseError !== undefined ? { leaseError } : {}),
  };
}

function bashMergeGroupIdentity(
  base: PcGroupIdentity | undefined,
  update: PcGroupIdentity | undefined,
): PcGroupIdentity | undefined {
  if (base === undefined) return update;
  if (update === undefined) return base;
  const merged: Record<number, string> = {};
  for (const source of [base.memberStartTimes, update.memberStartTimes]) {
    if (source === undefined) continue;
    for (const [key, value] of Object.entries(source)) {
      if (!/^\d+$/.test(key)) continue;
      const memberPid = Number(key);
      if (!Number.isInteger(memberPid) || memberPid <= 0) continue;
      if (typeof value !== "string" || !/^\d+$/.test(value)) continue;
      merged[memberPid] = value;
    }
  }
  return {
    ...base,
    ...update,
    ...(Object.keys(merged).length > 0 ? { memberStartTimes: merged } : {}),
  };
}

export function createCompatBashTool(deps: CompatBashToolDeps): ToolDefinition<any, any> {
  const { state, baseCwd, nativeFactory, Type } = deps;
  const controlOps: PcOps = deps.procOps ?? {};
  const readPreview = deps.previewReader ?? bashTailPreview;
  const native = nativeFactory(baseCwd);
  const parameters = Type?.Object
    ? Type.Object({
        command: Type.String({ description: "Shell command to execute" }),
        timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (max 86400)" })),
      })
    : native?.parameters;
  const meta: any = {
    name: native?.name ?? "bash",
    parameters,
    prepareArguments: (args: unknown) => {
      if (!state.isEnabled()) {
        return typeof native?.prepareArguments === "function" ? native.prepareArguments(args) : args;
      }
      return prepareBashArguments(args);
    },
  };
  for (const key of ["label", "description", "promptSnippet", "promptGuidelines", "outputSchema"]) {
    if ((native as any)?.[key] !== undefined) meta[key] = (native as any)[key];
  }
  return {
    ...meta,
    async execute(toolCallId, rawParams, signal, onUpdate, ctx) {
      if (!state.isEnabled()) {
        return nativeFactory(ctx?.cwd || baseCwd).execute!(toolCallId, rawParams, signal, onUpdate, ctx);
      }
      if (!rawParams || typeof rawParams !== "object" || typeof (rawParams as any).command !== "string") {
        throw new Error("Invalid prepared bash arguments: expected { command, timeout? }.");
      }
      const params = rawParams as PreparedBashArgs;
      const command = params.command;
      const config = state.config;
      const maxChars = Math.max(1, config.maxOutputChars);
      const limits: OutputLogLimits = {
        maxLogFiles: config.maxLogFiles,
        maxLogBytes: config.maxLogBytes,
        maxLogAgeDays: config.maxLogAgeDays,
      };
      const cwd = ctx?.cwd || baseCwd;
      const timeoutSec = Math.min(86400, Math.max(0.001, params.timeout ?? config.bashTimeoutSec ?? 300));
      const startedAt = Date.now();
      const startedIso = new Date(startedAt).toISOString();
      const env = bashBuildEnv(ctx);
      const outputDir = state.getOutputDir?.() || config.outputDir;
      const defaultOutputDir = deps.defaultOutputDir ?? defaultCompatOutputDir(homedir());
      if (signal?.aborted) throw new Error("Command aborted");
      const cleanupNotices: string[] = [];
      const outputResolution = leaseEnsurePrivateOutputDir(outputDir, defaultOutputDir);
      const effectiveOutputDir = outputResolution.dir;
      const collectProtectedLogPaths = (): Set<string> => {
        const paths = new Set<string>();
        let entries: readonly ManagedProcessEntry[] = [];
        try {
          entries = state.processes.list();
        } catch {
          return paths;
        }
        for (const entry of entries) {
          const logPath = typeof entry.logPath === "string" ? entry.logPath : undefined;
          const verify = bashVerifyIdentity(bashEntryIdentity(entry), controlOps);
          if (verify.state === "exited" || verify.state === "reused") {
            try {
              state.processes.unregister(entry.pgid);
            } catch {
              // Tracker reconciliation failures must not prevent pruning.
            }
            if (logPath !== undefined) {
              const leasePath = leasePathForOutputLog(logPath);
              const leaseCleanup = leaseUnlinkOwnFileChecked(leasePath, effectiveOutputDir);
              if (leaseCleanup.status === "error" || leaseCleanup.status === "skipped") {
                const detail = leaseCleanup.status === "error" ? leaseCleanup.error : leaseCleanup.detail;
                cleanupNotices.push(`Failed to remove stale output lease ${leasePath}: ${detail}`);
              }
            }
            continue;
          }
          if (logPath !== undefined) paths.add(logPath);
        }
        return paths;
      };
      leasePruneOutputLogs(effectiveOutputDir, limits, {
        protectedPaths: collectProtectedLogPaths(),
        procOps: controlOps,
      });
      bashLogSequence += 1;
      const logToken = `${startedAt}-${process.pid}-${bashLogSequence}`;
      const runLogPath = join(effectiveOutputDir, `${OUTPUT_LOG_PREFIX}${logToken}${OUTPUT_RUN_LOG_SUFFIX}`);
      const fullLogPath = join(effectiveOutputDir, `${OUTPUT_LOG_PREFIX}${logToken}${OUTPUT_FULL_LOG_SUFFIX}`);
      const runLeasePath = leasePathForOutputLog(runLogPath);
      let fd: number;
      try {
        fd = openSync(runLogPath, "wx", 0o600);
      } catch (error) {
        throw new Error(`Failed to create bash output log at ${runLogPath}: ${textErrorMessage(error)}`, {
          cause: error,
        });
      }
      let child: ReturnType<typeof spawn>;
      const spawnState: { error: Error | null } = { error: null };
      try {
        child = spawn("bash", ["-c", command], {
          cwd,
          env,
          detached: true,
          stdio: ["ignore", fd, fd],
        });
      } catch (error) {
        try {
          closeSync(fd);
        } catch {
          // Closing the log descriptor must not mask the spawn failure.
        }
        leaseSafeUnlinkOwnFile(runLogPath, effectiveOutputDir);
        throw new Error(`Failed to spawn bash for command: ${textErrorMessage(error)}`, { cause: error });
      } finally {
        try {
          closeSync(fd);
        } catch {
          // Closing the log descriptor must not mask the spawn failure.
        }
      }
      const pid = typeof child.pid === "number" ? child.pid : undefined;
      const leaderStartTime = pid !== undefined ? bashReadStartTime(pid, controlOps) : undefined;
      const ownerStartTime = bashReadStartTime(process.pid, controlOps);
      const baseIdentity: PcGroupIdentity | undefined = pid !== undefined
        ? {
            pgid: pid,
            leaderPid: pid,
            ...(leaderStartTime !== undefined ? { leaderStartTime } : {}),
            ...(leaderStartTime !== undefined ? { memberStartTimes: { [pid]: leaderStartTime } } : {}),
          }
        : undefined;
      let leaseError: string | undefined;
      const runningLease: OutputLeaseRecord = {
        schemaVersion: 2,
        kind: "running",
        token: logToken,
        ownerPid: process.pid,
        ...(ownerStartTime !== undefined ? { ownerStartTime } : {}),
        ...(pid !== undefined ? { pgid: pid, leaderPid: pid } : {}),
        ...(leaderStartTime !== undefined ? { leaderStartTime } : {}),
        ...(baseIdentity?.memberStartTimes !== undefined ? { memberStartTimes: baseIdentity.memberStartTimes } : {}),
        createdAt: startedIso,
      };
      try {
        leaseWriteLeaseAtomic(runLeasePath, runningLease);
      } catch (error) {
        leaseError = `Failed to write running output lease ${runLeasePath}: ${textErrorMessage(error)}`;
      }
      const buildTrackEntry = (
        logPath?: string,
        memberStartTimes?: Readonly<Record<string, string>>,
      ): ManagedProcessEntry | undefined => {
        if (pid === undefined) return undefined;
        return {
          pid,
          pgid: pid,
          command,
          startedAt: startedIso,
          lifecycle: "background",
          ...(leaderStartTime !== undefined ? { startTime: leaderStartTime } : {}),
          ...(logPath !== undefined ? { logPath } : {}),
          ...(memberStartTimes !== undefined && Object.keys(memberStartTimes).length > 0
            ? { startTimes: memberStartTimes }
            : {}),
        };
      };
      const onSpawnError = (error: Error): void => {
        spawnState.error = error;
      };
      child.on("error", onSpawnError);
      let settled = false;
      const safeUpdate = (update: any, guard?: () => boolean): void => {
        if (!onUpdate) return;
        Promise.resolve()
          .then(() => {
            if (guard !== undefined && guard()) return undefined;
            return onUpdate(update);
          })
          .catch(() => {});
      };
      if (onUpdate) safeUpdate({ content: [], details: undefined });
      let interval: NodeJS.Timeout | undefined;
      let previewInFlight = false;
      const cleanupFns: Array<() => void> = [];
      let disposed = false;
      const dispose = (): void => {
        if (disposed) return;
        disposed = true;
        if (interval !== undefined) {
          clearInterval(interval);
          interval = undefined;
        }
        for (const cleanup of cleanupFns.splice(0)) {
          try {
            cleanup();
          } catch {
            // Cleanup failures must not mask the command outcome.
          }
        }
      };
      if (onUpdate) {
        interval = setInterval(() => {
          if (settled || disposed || previewInFlight) return;
          previewInFlight = true;
          void readPreview(runLogPath, maxChars)
            .then((text) => {
              if (!settled && !disposed && text) {
                safeUpdate({ content: [{ type: "text", text }], details: undefined }, () => settled || disposed);
              }
            })
            .catch(() => {})
            .finally(() => {
              previewInFlight = false;
            });
        }, 100);
        interval.unref?.();
      }
      type ExitRecord = { code: number | null; signal: NodeJS.Signals | null };
      let resolveExit!: (info: ExitRecord) => void;
      const exitPromise = new Promise<ExitRecord>((resolvePromise) => {
        resolveExit = resolvePromise;
      });
      const onExit = (code: number | null, exitSignal: NodeJS.Signals | null): void => {
        resolveExit({ code, signal: exitSignal });
      };
      const onExitError = (): void => {
        resolveExit({ code: null, signal: null });
      };
      child.once("exit", onExit);
      child.once("error", onExitError);
      cleanupFns.push(() => {
        child.removeListener("exit", onExit);
        child.removeListener("error", onExitError);
      });
      let timedOut = false;
      let aborted = false;
      let outcome: "exit" | "timeout" | "abort" = "exit";
      let read = bashEmptyRead();
      let readIssue: string | undefined;
      let readError: unknown;
      let fullOutputPath: string | undefined;
      let fullOutputError: string | undefined;
      let retainedPath: string | undefined;
      let groupStatus: "exited" | "survivors" | "unknown" | "failed" | "reused" =
        pid !== undefined ? "unknown" : "exited";
      let groupDetail: string | undefined;
      let survivors: PcMemberInfo[] = [];
      let keepTracking = pid !== undefined;
      let identity: PcGroupIdentity | undefined = baseIdentity;
      let groupResolved = false;
      let workspaceFinalized = false;
      const recordFullOutputError = (message: string): void => {
        fullOutputError = fullOutputError === undefined ? message : `${fullOutputError}; ${message}`;
      };
      const removeOwnOutputFile = (targetPath: string, label: string): boolean => {
        const result = leaseUnlinkOwnFileChecked(targetPath, effectiveOutputDir);
        if (result.status === "removed" || result.status === "missing") return true;
        const detail = result.status === "error" ? result.error : result.detail;
        recordFullOutputError(`Failed to remove ${label} ${targetPath}: ${detail}`);
        return false;
      };
      const ensureRetainedRunLease = (): void => {
        let leasePresent = false;
        try {
          leasePresent = statSync(runLeasePath).isFile();
        } catch {
          leasePresent = false;
        }
        if (leasePresent) return;
        const fallbackLease: OutputLeaseRecord = keepTracking && identity !== undefined
          ? bashBuildBackgroundLease(logToken, identity, startedIso)
          : runningLease;
        try {
          leaseWriteLeaseAtomic(runLeasePath, fallbackLease);
        } catch (error) {
          recordFullOutputError(`Failed to write fallback run lease ${runLeasePath}: ${textErrorMessage(error)}`);
        }
      };
      const finalizeWorkspace = (): void => {
        if (workspaceFinalized) return;
        workspaceFinalized = true;
        if (!groupResolved) {
          if (pid !== undefined) {
            groupStatus = "unknown";
            groupDetail = "finalized_before_process_verification";
            keepTracking = true;
            survivors = [];
            identity = identity ?? baseIdentity;
          } else {
            groupStatus = "exited";
            keepTracking = false;
          }
          groupResolved = true;
        }
        if (readIssue !== undefined && fullOutputError === undefined) fullOutputError = readIssue;
        const needsRetention = readIssue === undefined ? (read.truncated || keepTracking) : keepTracking;
        let retainedLogPath: string | undefined;
        try {
          if (needsRetention) {
            let logSize: number | undefined;
            try {
              const stats = statSync(runLogPath);
              if (stats.isFile()) logSize = stats.size;
              else recordFullOutputError(`Failed to inspect run output log: not a regular file (${runLogPath})`);
            } catch (error) {
              recordFullOutputError(`Failed to inspect run output log: ${textErrorMessage(error)}`);
            }
            if (logSize !== undefined && logSize > limits.maxLogBytes) {
              if (keepTracking) {
                recordFullOutputError(
                  `Full output (${logSize} bytes) exceeds maxLogBytes limit (${limits.maxLogBytes} bytes) `
                  + "and could not be archived as .full.log.",
                );
                retainedLogPath = runLogPath;
                ensureRetainedRunLease();
                recordFullOutputError(`Run output retained at ${runLogPath}.`);
              } else {
                recordFullOutputError(
                  `Full output (${logSize} bytes) exceeds maxLogBytes limit (${limits.maxLogBytes} bytes) and was not retained.`,
                );
                const removed = removeOwnOutputFile(runLogPath, "run output log");
                if (removed) removeOwnOutputFile(runLeasePath, "run output lease");
              }
            } else if (logSize !== undefined) {
              let backgroundLease: Extract<OutputLeaseRecord, { kind: "background" }> | undefined;
              if (pid !== undefined && keepTracking && groupStatus !== "exited" && identity !== undefined) {
                backgroundLease = bashBuildBackgroundLease(logToken, identity, startedIso);
              }
              try {
                const published = leasePublishFullLogWithLease({
                  runLogPath,
                  fullLogPath,
                  outputDir: effectiveOutputDir,
                  ...(backgroundLease !== undefined ? { backgroundLease } : {}),
                });
                const publishedCleanupError = (published as { cleanupError?: string }).cleanupError;
                if (published.ok) {
                  fullOutputPath = fullLogPath;
                  retainedLogPath = fullLogPath;
                  if (publishedCleanupError !== undefined) {
                    recordFullOutputError(`Failed to clean up run output lease: ${publishedCleanupError}`);
                  }
                } else {
                  const parts = [`Failed to retain full output: ${published.error}`];
                  if (published.rollbackError !== undefined) parts.push(published.rollbackError);
                  if (publishedCleanupError !== undefined) parts.push(publishedCleanupError);
                  parts.push(`Run output retained at ${runLogPath}.`);
                  recordFullOutputError(parts.join("; "));
                  retainedLogPath = runLogPath;
                  ensureRetainedRunLease();
                }
              } catch (error) {
                recordFullOutputError(
                  `Failed to retain full output: ${textErrorMessage(error)}; run output retained at ${runLogPath}.`,
                );
                retainedLogPath = runLogPath;
                ensureRetainedRunLease();
              }
            } else if (keepTracking) {
              retainedLogPath = runLogPath;
              ensureRetainedRunLease();
            } else {
              const removed = removeOwnOutputFile(runLogPath, "run output log");
              if (removed) removeOwnOutputFile(runLeasePath, "run output lease");
            }
          } else {
            const removed = removeOwnOutputFile(runLogPath, "run output log");
            if (removed) removeOwnOutputFile(runLeasePath, "run output lease");
          }
        } catch (error) {
          recordFullOutputError(`Failed to finalize output log: ${textErrorMessage(error)}`);
        }
        retainedPath = retainedLogPath;
        if (
          pid !== undefined
          && keepTracking
          && identity !== undefined
          && groupStatus !== "exited"
          && groupStatus !== "reused"
        ) {
          const entry = buildTrackEntry(retainedPath, bashToEntryStartTimes(identity));
          if (entry !== undefined) {
            try {
              state.processes.unregister(pid);
              state.processes.register(entry);
            } catch {
              // Tracking reconciliation failures must not mask the command outcome.
            }
          }
        } else if (pid !== undefined) {
          try {
            state.processes.unregister(pid);
          } catch {
            // Tracking reconciliation failures must not mask the command outcome.
          }
        }
        try {
          const protectedPaths = collectProtectedLogPaths();
          if (retainedPath !== undefined) protectedPaths.add(retainedPath);
          if (fullOutputPath !== undefined) protectedPaths.add(fullOutputPath);
          leasePruneOutputLogs(effectiveOutputDir, limits, { protectedPaths, procOps: controlOps });
        } catch {
          // Pruning failures must not mask the command outcome.
        }
      };
      try {
        outcome = await new Promise<"exit" | "timeout" | "abort">((resolveOutcome) => {
          let done = false;
          const finish = (kind: "exit" | "timeout" | "abort"): void => {
            if (done) return;
            done = true;
            resolveOutcome(kind);
          };
          const onAbort = (): void => {
            aborted = true;
            if (!timedOut) finish("abort");
          };
          if (signal) {
            if (signal.aborted) {
              onAbort();
            } else {
              signal.addEventListener("abort", onAbort, { once: true });
              cleanupFns.push(() => signal.removeEventListener("abort", onAbort));
            }
          }
          if (!aborted) {
            const timer = setTimeout(() => {
              if (done || aborted) return;
              timedOut = true;
              finish("timeout");
            }, timeoutSec * 1000);
            timer.unref?.();
            cleanupFns.push(() => clearTimeout(timer));
            void exitPromise.then(() => {
              if (!timedOut && !aborted) finish("exit");
            });
          }
        });
        if (aborted || signal?.aborted === true) outcome = "abort";
        settled = true;
        if (pid === undefined) {
          groupStatus = "exited";
          keepTracking = false;
          groupResolved = true;
        } else if (outcome === "abort") {
          const fallbackIdentity: PcGroupIdentity = { pgid: pid, leaderPid: pid };
          const currentIdentity = identity ?? baseIdentity ?? fallbackIdentity;
          const verified = bashVerifyIdentity(currentIdentity, controlOps);
          identity = verified.identity;
          survivors = verified.members;
          if (verified.state === "exited") {
            groupStatus = "exited";
            keepTracking = false;
            survivors = [];
            identity = processSnapshotGroupIdentity(pid, bashLeaderRef(pid, identity.leaderStartTime), []);
          } else if (verified.state === "reused") {
            groupStatus = "reused";
            keepTracking = false;
            survivors = [];
            groupDetail = verified.detail;
          } else if (verified.state === "unknown") {
            groupStatus = "unknown";
            keepTracking = true;
            groupDetail = verified.detail ?? "group_status_unknown";
          } else {
            try {
              const term = await processTerminateGroupVerified(identity, {
                primarySignal: "SIGKILL",
                graceMs: 100,
                killWaitMs: 500,
                pollMs: 25,
                ops: controlOps,
              });
              identity = bashMergeGroupIdentity(identity, term.identity);
              if (term.status === "terminated" || term.status === "exited") {
                groupStatus = "exited";
                keepTracking = false;
                survivors = [];
                identity = processSnapshotGroupIdentity(pid, bashLeaderRef(pid, identity.leaderStartTime), []);
              } else if (term.status === "reused") {
                groupStatus = "reused";
                keepTracking = false;
                survivors = [];
                groupDetail = term.detail;
              } else {
                groupStatus = term.status === "failed" ? "failed" : "unknown";
                keepTracking = true;
                groupDetail = term.detail ?? `terminate_status_${term.status}`;
                survivors = verified.members;
              }
            } catch (error) {
              groupStatus = "unknown";
              keepTracking = true;
              groupDetail = `terminate_failed:${textErrorMessage(error)}`;
              survivors = verified.members;
            }
          }
          groupResolved = true;
        } else if (outcome === "timeout") {
          const fallbackIdentity: PcGroupIdentity = { pgid: pid, leaderPid: pid };
          const currentIdentity = identity ?? baseIdentity ?? fallbackIdentity;
          identity = currentIdentity;
          try {
            const term = await processTerminateForegroundKeepBackground(currentIdentity, {
              pollMs: 25,
              ops: controlOps,
            });
            identity = bashMergeGroupIdentity(term.identity, term.updatedIdentity);
            survivors = term.survivors;
            if (term.status === "exited") {
              groupStatus = "exited";
              keepTracking = false;
              survivors = [];
            } else if (term.status === "background_survived") {
              groupStatus = "survivors";
              keepTracking = true;
            } else if (term.status === "reused") {
              groupStatus = "reused";
              keepTracking = false;
              survivors = [];
              groupDetail = term.detail ?? "process_group_reused";
            } else if (term.status === "failed") {
              groupStatus = "failed";
              keepTracking = true;
              const killErrors = term.killErrors ?? [];
              const detailParts = [term.detail ?? "foreground_kill_failed"];
              if (killErrors.length > 0) detailParts.push(`killErrors=${killErrors.join("|")}`);
              groupDetail = detailParts.join("; ");
            } else {
              groupStatus = "unknown";
              keepTracking = true;
              groupDetail = term.detail ?? "process_group_unknown";
            }
          } catch (error) {
            groupStatus = "unknown";
            keepTracking = true;
            groupDetail = `terminate_failed:${textErrorMessage(error)}`;
          }
          groupResolved = true;
        } else {
          const fallbackIdentity: PcGroupIdentity = { pgid: pid, leaderPid: pid };
          const currentIdentity = identity ?? baseIdentity ?? fallbackIdentity;
          const verified = bashVerifyIdentity(currentIdentity, controlOps);
          identity = verified.identity;
          survivors = verified.members;
          if (verified.state === "exited") {
            groupStatus = "exited";
            keepTracking = false;
            survivors = [];
            identity = processSnapshotGroupIdentity(pid, bashLeaderRef(pid, identity.leaderStartTime), []);
          } else if (verified.state === "reused") {
            groupStatus = "reused";
            keepTracking = false;
            survivors = [];
            groupDetail = verified.detail;
          } else if (verified.state === "unknown") {
            groupStatus = "unknown";
            keepTracking = true;
            groupDetail = verified.detail;
          } else {
            groupStatus = "survivors";
            keepTracking = true;
          }
          groupResolved = true;
        }
        const exitInfo = await bashRaceTimeout(exitPromise, 200, { code: null, signal: null });
        const strategy = detectTruncationStrategy(command);
        try {
          read = readBoundedFileText(runLogPath, maxChars, strategy);
        } catch (error) {
          readError = error;
          if (textErrorCode(error) === "ENOENT") {
            readIssue = `Run output log is missing (ENOENT): ${runLogPath}`;
          } else {
            readIssue = `Failed to read run output log: ${textErrorMessage(error)}`;
          }
        }
        finalizeWorkspace();
        const abortedNow = aborted || signal?.aborted === true || outcome === "abort";
        const timedOutNow = !abortedNow && (timedOut || outcome === "timeout");
        const outputText = read.text;
        const structuredOutput = read.content;
        const notices: string[] = [];
        if (readIssue !== undefined) notices.push(`[Run output log unavailable: ${readIssue}]`);
        if (leaseError !== undefined) notices.push(`[Output lease unavailable: ${leaseError}]`);
        for (const note of cleanupNotices) notices.push(`[Output cleanup warning: ${note}]`);
        if (read.truncated) {
          const location = fullOutputPath !== undefined
            ? ` Full output: ${fullOutputPath}.`
            : fullOutputError !== undefined
              ? ` Failed to retain full log: ${fullOutputError}`
              : "";
          notices.push(
            `[Output truncated: showing ${read.outputLines} of ${read.totalLines} lines `
            + `(${read.outputBytes} of ${read.totalBytes} bytes).${location}]`,
          );
          if (fullOutputPath !== undefined && fullOutputError !== undefined) {
            notices.push(`[Full output log warning: ${fullOutputError}]`);
          }
        } else if (fullOutputError !== undefined && readIssue === undefined) {
          notices.push(`[Full output log unavailable: ${fullOutputError}]`);
        } else if (fullOutputError !== undefined && fullOutputError !== readIssue) {
          notices.push(`[Full output log unavailable: ${fullOutputError}]`);
        }
        if (!abortedNow && !timedOutNow && pid !== undefined && groupStatus === "unknown") {
          notices.push(`[Process group ${pid} state is unknown: ${groupDetail ?? "unconfirmed"}]`);
        } else if (!abortedNow && !timedOutNow && pid !== undefined && groupStatus === "reused") {
          notices.push(`[Process group ${pid} identity was reused: ${groupDetail ?? "reused"}]`);
        }
        if (abortedNow) {
          let status = "Command aborted";
          if (pid !== undefined && groupStatus !== "exited" && groupStatus !== "reused") {
            const count = survivors.length;
            status += `. Residual process group ${pid}`;
            if (count > 0) status += ` still has ${count} surviving process(es) (PGID ${pid})`;
            else status += ` (state ${groupStatus}${groupDetail ? `: ${groupDetail}` : ""}; PGID ${pid})`;
            if (count > 0 && (groupStatus === "unknown" || groupStatus === "failed")) {
              status += `; termination not confirmed (${groupStatus}${groupDetail ? `: ${groupDetail}` : ""})`;
            }
            if (retainedPath !== undefined) status += `; output log: ${retainedPath}`;
            else if (fullOutputError !== undefined) status += `; full log unavailable: ${fullOutputError}`;
            status += ". Tracking retained for cleanup.";
          } else if (pid !== undefined && groupStatus === "reused") {
            status += `. Process group ${pid} identity was reused; no signals were sent.`;
            if (retainedPath !== undefined) status += `; output log: ${retainedPath}`;
            else if (fullOutputError !== undefined) status += `; full log unavailable: ${fullOutputError}`;
          } else {
            status += ".";
          }
          const message = bashAppendStatus([outputText, ...notices].filter(Boolean).join("\n\n"), status);
          throw new Error(message, readError !== undefined ? { cause: readError } : undefined);
        }
        if (timedOutNow) {
          let status = `Command timed out after ${timeoutSec} seconds`;
          if (pid === undefined) {
            status += ".";
          } else if (groupStatus === "exited") {
            status += ". Process group terminated.";
            if (retainedPath !== undefined) status += ` Output log: ${retainedPath}.`;
          } else if (groupStatus === "survivors") {
            status += `. Background processes preserved in process group ${pid}`;
            if (retainedPath !== undefined) status += `; output log: ${retainedPath}`;
            else if (fullOutputError !== undefined) status += `; full log unavailable: ${fullOutputError}`;
            status += ".";
          } else if (groupStatus === "reused") {
            status += `. Process group ${pid} identity was reused; no signals were sent.`;
            if (retainedPath !== undefined) status += `; output log: ${retainedPath}`;
            else if (fullOutputError !== undefined) status += `; full log unavailable: ${fullOutputError}`;
            status += ".";
          } else {
            status += `. Process group ${pid} state is ${groupStatus}`;
            if (survivors.length > 0) status += ` (${survivors.length} surviving process(es))`;
            if (groupDetail !== undefined) status += `: ${groupDetail}`;
            status += "; termination not confirmed";
            if (retainedPath !== undefined) status += `; output log: ${retainedPath}`;
            else if (fullOutputError !== undefined) status += `; full log unavailable: ${fullOutputError}`;
            status += ". Tracking retained for cleanup.";
          }
          const message = bashAppendStatus([outputText, ...notices].filter(Boolean).join("\n\n"), status);
          throw new Error(message, readError !== undefined ? { cause: readError } : undefined);
        }
        const exitCode = exitInfo.code ?? bashSignalExitCode(exitInfo.signal) ?? 1;
        const isError = Boolean(
          spawnState.error
            || exitInfo.signal
            || exitCode !== 0
            || readIssue !== undefined
            || groupStatus === "unknown",
        );
        const finalNotices = [...notices];
        if (spawnState.error) finalNotices.unshift(`Failed to start bash: ${spawnState.error.message}`);
        if (exitInfo.code !== null && exitInfo.code !== 0) {
          finalNotices.push(`Command exited with code ${exitInfo.code}.`);
        } else if (exitInfo.signal) {
          finalNotices.push(`Command terminated by signal ${exitInfo.signal}.`);
        }
        const finalText = [outputText, ...finalNotices].filter(Boolean).join("\n\n");
        const detailExtras: Record<string, unknown> = {};
        if (fullOutputPath !== undefined) detailExtras.fullOutputPath = fullOutputPath;
        if (fullOutputError !== undefined) detailExtras.fullOutputError = fullOutputError;
        if (leaseError !== undefined) detailExtras.leaseError = leaseError;
        if (groupStatus === "unknown" || groupStatus === "reused") {
          detailExtras.processGroupStatus = groupStatus;
          if (groupDetail !== undefined) detailExtras.processGroupDetail = groupDetail;
        }
        let details: any;
        if (read.truncated) {
          details = bashTruncationDetails(read, maxChars, fullOutputPath, fullOutputError, leaseError);
          if (detailExtras.processGroupStatus !== undefined) {
            details.processGroupStatus = detailExtras.processGroupStatus;
            if (detailExtras.processGroupDetail !== undefined) {
              details.processGroupDetail = detailExtras.processGroupDetail;
            }
          }
        } else if (Object.keys(detailExtras).length > 0) {
          details = detailExtras;
        }
        const structuredContent: Record<string, unknown> = {
          output: structuredOutput,
          truncated: read.truncated,
          ...(fullOutputPath !== undefined ? { full_output_path: fullOutputPath } : {}),
          ...(fullOutputError !== undefined ? { full_output_error: fullOutputError } : {}),
          ...(leaseError !== undefined ? { lease_error: leaseError } : {}),
          ...(groupStatus === "unknown" || groupStatus === "reused"
            ? {
                process_group_status: groupStatus,
                ...(groupDetail !== undefined ? { process_group_detail: groupDetail } : {}),
              }
            : {}),
          exit_code: exitCode,
          wall_time_seconds: Math.round((Date.now() - startedAt) / 10) / 100,
        };
        return {
          content: [{ type: "text", text: finalText }],
          ...(details !== undefined ? { details } : {}),
          structuredContent,
          ...(isError ? { isError: true } : {}),
        };
      } finally {
        settled = true;
        try {
          finalizeWorkspace();
        } catch {
          // Workspace cleanup must not mask the command outcome.
        }
        dispose();
        child.removeListener("error", onSpawnError);
      }
    },
  };
}
