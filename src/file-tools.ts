import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import type { CompatRuntimeState } from "./types.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { codePointBigrams, codePointLength, errorMessage, isRecord, trimIncompleteUtf8End, truncateCodePointsEnd } from "./text-utils.ts";

const isFileToolsRecord: (value: unknown) => value is Record<string, unknown> = isRecord;

export interface NativeToolContent {
  type: string; text?: string; data?: string; mimeType?: string; [key: string]: unknown;
}
export interface NativeToolResult { content: NativeToolContent[]; details?: unknown; structuredContent?: unknown; [key: string]: unknown }
export interface NativeToolContext { cwd?: string; [key: string]: unknown }
export interface NativeToolDefinition {
  name: string; label: string; description: string; parameters: unknown;
  promptSnippet?: string; promptGuidelines?: string[]; outputSchema?: unknown;
  prepareArguments?: (args: unknown) => unknown;
  execute: (
    id: string, params: Record<string, unknown>, signal?: unknown, onUpdate?: unknown, ctx?: NativeToolContext,
  ) => Promise<NativeToolResult>;
  [key: string]: unknown;
}
export type NativeToolFactory = (cwd: string) => NativeToolDefinition;
export interface CompatFileToolsOptions {
  readonly state: CompatRuntimeState; readonly baseCwd?: string;
  readonly createReadToolDefinition?: NativeToolFactory;
  readonly createEditToolDefinition?: NativeToolFactory;
  readonly createWriteToolDefinition?: NativeToolFactory;
}
export interface ClosestLineMatch { lineNumber: number; lineText: string; score: number }

const PATH_ALIASES = ["file_path", "filePath", "filename", "file", "absolute_path"];
const OLD_TEXT_ALIASES = ["old_string", "old_str", "old"];
const NEW_TEXT_ALIASES = ["new_string", "new_str", "new"];
const READ_ALIASES = { path: PATH_ALIASES, offset: ["start_line", "line"], limit: ["lines", "max_lines"] };
const EDIT_ALIASES = { path: PATH_ALIASES, oldText: OLD_TEXT_ALIASES, newText: NEW_TEXT_ALIASES };
const EDIT_REQUIRED_PARAMS = ["path"];
const EDIT_KNOWN_PARAMS = ["path", "oldText", "newText", "edits"];
const WRITE_ALIASES = { path: PATH_ALIASES, content: ["contents", "text", "data"] };

const describeArgType = (value: unknown): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
};

interface ArgsNormalization {
  normalized: Record<string, unknown>;
  nonObjectMessage: string | null;
  missing: string[];
  unknown: string[];
  expectedList: string;
}

function normalizeArgsState(
  args: unknown,
  aliasMap: Record<string, string[]>,
  required: string[],
  allKnown: string[],
  toolName: string,
): ArgsNormalization {
  const expected = [...new Set([...allKnown, ...required])];
  const list = expected.map((name) => `${name} (${required.includes(name) ? "required" : "optional"})`).join(", ");
  if (!isFileToolsRecord(args)) {
    return {
      normalized: {},
      nonObjectMessage: `${toolName}: expected an object, received ${describeArgType(args)}. Expected parameters: ${list}.`,
      missing: [],
      unknown: [],
      expectedList: list,
    };
  }
  const result: Record<string, unknown> = { ...args };
  for (const [canonical, aliases] of Object.entries(aliasMap)) {
    if (result[canonical] === undefined || result[canonical] === null) {
      const value = aliases.map((alias) => result[alias]).find((candidate) => candidate !== undefined);
      if (value !== undefined) result[canonical] = value;
    }
    for (const alias of aliases) delete result[alias];
  }
  const missing = required.filter((name) => result[name] === undefined || result[name] === null);
  const unknown = Object.keys(result).filter((key) => !expected.includes(key));
  return { normalized: result, nonObjectMessage: null, missing, unknown, expectedList: list };
}

export function normalizeArgsWithAliases(
  args: unknown,
  aliasMap: Record<string, string[]>,
  required: string[],
  allKnown: string[],
  toolName: string,
): Record<string, unknown> {
  const state = normalizeArgsState(args, aliasMap, required, allKnown, toolName);
  if (state.nonObjectMessage) throw new Error(state.nonObjectMessage);
  if (state.missing.length > 0) {
    const suffix = state.unknown.length > 0 ? ` Unknown parameter(s): ${state.unknown.join(", ")}.` : "";
    throw new Error(
      `${toolName}: missing required parameter(s): ${state.missing.join(", ")}. ` +
      `Expected parameters: ${state.expectedList}.${suffix}`,
    );
  }
  if (state.unknown.length > 0) {
    throw new Error(
      `${toolName}: unknown parameter(s): ${state.unknown.join(", ")}. Expected parameters: ${state.expectedList}.`,
    );
  }
  return state.normalized;
}

interface PreparedFileLine {
  lineNumber: number;
  raw: string;
  normalized: string;
  tokens: Set<string>;
}

interface PreparedNeedle {
  text: string;
  tokens: string[];
  grams: Set<string>;
}

const TOKEN_SPLIT = /[^a-z0-9_$]+/;

function tokenizeNormalized(text: string): string[] {
  return text.split(TOKEN_SPLIT).filter(Boolean);
}

function prepareFileLines(fileContent: string): PreparedFileLine[] {
  if (!fileContent) return [];
  const lines = fileContent.replace(/\r\n?/g, "\n").split("\n");
  const prepared: PreparedFileLine[] = [];
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index] ?? "";
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = trimmed.replace(/\s+/g, " ").toLowerCase();
    prepared.push({
      lineNumber: index + 1,
      raw: trimmed,
      normalized,
      tokens: new Set(tokenizeNormalized(normalized)),
    });
  }
  return prepared;
}

function prepareNeedle(needle: string): PreparedNeedle | null {
  if (!needle) return null;
  const first = needle.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim()).find((line) => line.length > 0);
  if (!first) return null;
  const text = first.replace(/\s+/g, " ").toLowerCase();
  const tokens = [...new Set(tokenizeNormalized(text))];
  const grams = codePointBigrams(text);
  return { text, tokens, grams };
}

function similarityScore(needle: PreparedNeedle, line: PreparedFileLine): number {
  if (line.normalized.includes(needle.text)) return 1;
  const overlap = needle.tokens.length > 0
    ? needle.tokens.filter((token) => line.tokens.has(token)).length / needle.tokens.length
    : 0;
  const lineGrams = codePointBigrams(line.normalized);
  let matches = 0;
  for (const gram of lineGrams) {
    if (needle.grams.has(gram)) matches++;
  }
  const dice =
    needle.grams.size > 0 && lineGrams.size > 0
      ? (2 * matches) / (needle.grams.size + lineGrams.size)
      : 0;
  return Math.max(dice, overlap);
}

const MAX_MATCH_LINE_CHARS = 200;

function truncateMatchLine(lineText: string): string {
  return truncateCodePointsEnd(lineText, MAX_MATCH_LINE_CHARS, "...");
}

function findClosestMatchInPrepared(lines: PreparedFileLine[], needle: PreparedNeedle | null): ClosestLineMatch | null {
  if (!needle || lines.length === 0) return null;
  let best: ClosestLineMatch | null = null;
  for (const line of lines) {
    const score = similarityScore(needle, line);
    if (score >= 0.25 && (best === null || score > best.score)) {
      best = { lineNumber: line.lineNumber, lineText: truncateMatchLine(line.raw), score };
    }
  }
  return best;
}

export function findClosestLineMatch(fileContent: string, needle: string): ClosestLineMatch | null {
  if (!fileContent || !needle) return null;
  const preparedNeedle = prepareNeedle(needle);
  if (!preparedNeedle) return null;
  return findClosestMatchInPrepared(prepareFileLines(fileContent), preparedNeedle);
}

export function formatCompactEditDiff(diffText: string, maxChars: number): string {
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0;
  if (!diffText || limit === 0) return "";
  const lines = diffText
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  const full = lines.join("\n");
  if (codePointLength(full) <= limit) return full;
  const notice = "\n… (truncated)";
  const budget = limit - codePointLength(notice);
  if (budget <= 0) return truncateCodePointsEnd(full, limit);
  let out = "";
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (codePointLength(next) > budget) {
      if (!out) out = truncateCodePointsEnd(line, budget).trimEnd();
      break;
    }
    out = next;
  }
  return `${out}${notice}`;
}

type PreparedArgs = Record<string, unknown>;
const resolveCwd = (ctx: NativeToolContext | undefined, baseCwd: string): string => ctx?.cwd || baseCwd;
const finalizePrepare = (basePrepare: ((args: unknown) => unknown) | null, args: unknown): PreparedArgs => {
  const prepared = basePrepare ? basePrepare(args) : args;
  return isFileToolsRecord(prepared) ? prepared : {};
};

function replaceTextContent(content: NativeToolContent[] | undefined, text: string): NativeToolContent[] {
  const blocks = Array.isArray(content) ? [...content] : [];
  const index = blocks.findIndex((block) => block && block.type === "text");
  const existing = index >= 0 ? blocks[index] : undefined;
  if (existing) blocks[index] = { ...existing, text };
  else blocks.unshift({ type: "text", text });
  return blocks;
}

function isGenuineImageResult(result: NativeToolResult): boolean {
  const content = Array.isArray(result.content) ? result.content : [];
  if (content.some((block) => block?.type === "image")) return true;
  if (isFileToolsRecord(result.structuredContent) && result.structuredContent.type === "image") return true;
  return isFileToolsRecord(result.details) && Boolean(result.details.imageUnsupportedByModel);
}

function enhanceReadResult(result: NativeToolResult, path: string): NativeToolResult {
  if (!isGenuineImageResult(result)) return result;
  const content = Array.isArray(result.content) ? result.content : [];
  const isImageText = (block: NativeToolContent) =>
    block?.type === "text" && typeof block.text === "string" && block.text.includes("Read image file [");
  let injected = false;
  const updated = content.map((block) => {
    if (!isImageText(block)) return block;
    injected = true;
    return { ...block, text: (block.text ?? "").replaceAll("Read image file [", `Image ${path} [`) };
  });
  if (!injected) {
    const image = updated.find((block) => block?.type === "image");
    const mime = typeof image?.mimeType === "string" && image.mimeType ? image.mimeType : "";
    updated.unshift({ type: "text", text: mime ? `Image ${path} [${mime}]` : `Image ${path} [` });
  }
  return { ...result, content: updated };
}

const EDIT_ITEM_ALLOWED_KEYS = new Set([
  "oldText",
  "newText",
  "range",
  ...OLD_TEXT_ALIASES,
  ...NEW_TEXT_ALIASES,
]);
const EDIT_ITEM_KEY_LIST = "oldText, newText, range";
const EDIT_ITEM_ALIAS_LIST = [...OLD_TEXT_ALIASES, ...NEW_TEXT_ALIASES].join(", ");

function normalizeEditItem(item: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...item };
  for (const [canonical, aliases] of [["oldText", OLD_TEXT_ALIASES], ["newText", NEW_TEXT_ALIASES]] as Array<[string, string[]]>) {
    if (result[canonical] === undefined || result[canonical] === null) {
      const value = aliases.map((alias) => result[alias]).find((candidate) => candidate !== undefined && candidate !== null);
      if (value !== undefined) result[canonical] = value;
    }
    for (const alias of aliases) delete result[alias];
  }
  return result;
}

function editItemUnknownKeys(item: Record<string, unknown>): string[] {
  return Object.keys(item).filter((key) => !EDIT_ITEM_ALLOWED_KEYS.has(key));
}

interface NormalizedEdits {
  value: unknown;
  issues: string[];
}

function collectEditItemIssues(normalized: Record<string, unknown>, index: number, issues: string[]): void {
  const oldText = normalized.oldText;
  if (oldText === undefined || oldText === null) {
    issues.push(`edits[${index}] missing required parameter(s): oldText`);
  } else if (typeof oldText !== "string") {
    issues.push(`edits[${index}].oldText must be a string, received ${describeArgType(oldText)}`);
  } else if (oldText.length === 0) {
    issues.push(`edits[${index}].oldText must not be empty`);
  }
  const newText = normalized.newText;
  if (newText === undefined || newText === null) {
    issues.push(`edits[${index}] missing required parameter(s): newText`);
  } else if (typeof newText !== "string") {
    issues.push(`edits[${index}].newText must be a string, received ${describeArgType(newText)}`);
  }
}

function normalizeEditItemEntry(item: unknown, index: number, issues: string[]): Record<string, unknown> {
  if (!isFileToolsRecord(item)) {
    issues.push(`edits[${index}] must be an object, received ${describeArgType(item)}`);
    return {};
  }
  const normalized = normalizeEditItem(item);
  const unknown = editItemUnknownKeys(normalized);
  if (unknown.length > 0) issues.push(`unknown parameter(s) in edits[${index}]: ${unknown.join(", ")}`);
  collectEditItemIssues(normalized, index, issues);
  return normalized;
}

function normalizeNestedEdits(value: unknown): NormalizedEdits {
  let candidate = value;
  const issues: string[] = [];
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      issues.push("edits must be valid JSON array or edit object");
      return { value: candidate, issues };
    }
  }
  if (Array.isArray(candidate)) {
    if (candidate.length === 0) {
      issues.push("edits must be a non-empty array or edit object");
      return { value: candidate, issues };
    }
    return { value: candidate.map((item, index) => normalizeEditItemEntry(item, index, issues)), issues };
  }
  if (isFileToolsRecord(candidate)) return { value: [normalizeEditItemEntry(candidate, 0, issues)], issues };
  issues.push(`edits must be an array or edit object, received ${describeArgType(candidate)}`);
  return { value: candidate, issues };
}

const getDiffText = (details: unknown): string => {
  if (!isFileToolsRecord(details)) return "";
  if (typeof details.diff === "string") return details.diff;
  return typeof details.patch === "string" ? details.patch : "";
};

interface EditOldTextCandidate {
  index: number;
  oldText: string;
}

function getEditOldText(item: unknown): string | null {
  if (!isFileToolsRecord(item)) return null;
  if (typeof item.oldText === "string") return item.oldText;
  for (const alias of OLD_TEXT_ALIASES) {
    const value = item[alias];
    if (typeof value === "string") return value;
  }
  return null;
}

function collectEditOldTextCandidates(params: Record<string, unknown>): EditOldTextCandidate[] {
  const candidates: EditOldTextCandidate[] = [];
  const edits = params.edits;
  if (Array.isArray(edits)) {
    edits.forEach((item, index) => {
      const oldText = getEditOldText(item);
      if (oldText !== null) candidates.push({ index, oldText });
    });
  } else if (isFileToolsRecord(edits)) {
    const oldText = getEditOldText(edits);
    if (oldText !== null) candidates.push({ index: 0, oldText });
  } else if (typeof params.oldText === "string") {
    candidates.push({ index: 0, oldText: params.oldText });
  } else {
    for (const alias of OLD_TEXT_ALIASES) {
      const value = params[alias];
      if (typeof value === "string") {
        candidates.push({ index: 0, oldText: value });
        break;
      }
    }
  }
  return candidates;
}

function parseExplicitFailureIndex(message: string): number | null {
  const bracket = /\bedits?\s*\[\s*(\d+)\s*\]/i.exec(message);
  if (bracket) {
    const index = Number.parseInt(bracket[1] ?? "", 10);
    if (Number.isInteger(index) && index >= 0) return index;
  }
  const numbered = /\bedit\s*(?:#\s*|(?:number|no\.?)\s+)(\d+)\b/i.exec(message);
  if (numbered) {
    const ordinal = Number.parseInt(numbered[1] ?? "", 10);
    if (Number.isInteger(ordinal) && ordinal >= 1) return ordinal - 1;
  }
  return null;
}

interface SampledFileText {
  text: string;
  truncated: boolean;
}

const MAX_SAMPLE_BYTES = 256 * 1024;
const TRUNCATED_SAMPLE_NOTE = `Note: closest match search sampled only the first ${MAX_SAMPLE_BYTES / 1024}KB of the file.`;
const EDIT_SAMPLE_TOKEN_CHAR = /[A-Za-z0-9_$]/;
const NON_MISMATCH_PATTERN = [
  "\\b(enoent|eacces|eperm|eisdir|enotdir|abort(?:ed)?|cancel(?:l?ed)?|permission|invalid",
  "|must be unique|must not be empty|identical content|overlap)\\b",
  "|file not found|no such file|does not exist|could not edit file",
].join("");
const NON_MISMATCH_ERROR = new RegExp(NON_MISMATCH_PATTERN, "i");
const TEXT_MISMATCH_ERROR =
  /could not find|not found|no match|did not match|does not match|failed to match|must match|\bmatch(?:es|ing)?\b/i;

function isAbortedSignal(signal: unknown): boolean {
  return isFileToolsRecord(signal) && signal.aborted === true;
}

function resolveEditPath(cwd: string, rawPath: string): string {
  let candidate = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
  if (candidate === "~") candidate = homedir();
  else if (candidate.startsWith("~/")) candidate = resolvePath(homedir(), candidate.slice(2));
  return resolvePath(cwd, candidate);
}

function isTextMismatchError(error: unknown, aborted: boolean): boolean {
  if (aborted) return false;
  if (isFileToolsRecord(error)) {
    if (typeof error.code === "string" && error.code.length > 0) return false;
    if (error.name === "AbortError") return false;
  }
  const message = errorMessage(error);
  if (NON_MISMATCH_ERROR.test(message)) return false;
  return TEXT_MISMATCH_ERROR.test(message);
}

interface ClosestMatchLookup {
  match: ClosestLineMatch;
  note: string | null;
}

async function readSampleText(filePath: string): Promise<SampledFileText | null> {
  try {
    const stats = await stat(filePath);
    if (!stats.isFile()) return null;
    const truncated = stats.size > MAX_SAMPLE_BYTES;
    const size = Math.min(stats.size, MAX_SAMPLE_BYTES);
    if (size <= 0) return { text: "", truncated: false };
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, 0);
      const sample = trimIncompleteUtf8End(buffer.subarray(0, bytesRead));
      if (sample.includes(0)) return null;
      return { text: sample.toString("utf8"), truncated };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

function editOldTextHitsSample(sampleText: string, oldText: string): boolean {
  if (!oldText) return false;
  const head = oldText[0]!;
  const tail = oldText[oldText.length - 1]!;
  const limit = sampleText.length - oldText.length;
  let from = 0;
  while (from <= limit) {
    const index = sampleText.indexOf(oldText, from);
    if (index < 0) return false;
    const before = index > 0 ? sampleText[index - 1]! : "";
    const afterIndex = index + oldText.length;
    const after = afterIndex < sampleText.length ? sampleText[afterIndex]! : "";
    const headOk = !EDIT_SAMPLE_TOKEN_CHAR.test(head) || !EDIT_SAMPLE_TOKEN_CHAR.test(before);
    const tailOk = !EDIT_SAMPLE_TOKEN_CHAR.test(tail) || !EDIT_SAMPLE_TOKEN_CHAR.test(after);
    if (headOk && tailOk) return true;
    from = index + 1;
  }
  return false;
}

function closestMatchForOldText(oldText: string, lines: PreparedFileLine[], note: string | null): ClosestMatchLookup | null {
  const needle = prepareNeedle(oldText);
  if (!needle) return null;
  const match = findClosestMatchInPrepared(lines, needle);
  return match ? { match, note } : null;
}

async function findClosestForParams(
  cwd: string,
  params: Record<string, unknown>,
  originalError: unknown,
  signal?: unknown,
): Promise<ClosestMatchLookup | null> {
  if (isAbortedSignal(signal)) return null;
  const path = params.path;
  if (typeof path !== "string" || !path) return null;
  const candidates = collectEditOldTextCandidates(params);
  if (candidates.length === 0) return null;
  const message = errorMessage(originalError);
  const explicitIndex = parseExplicitFailureIndex(message);
  const explicitCandidate =
    explicitIndex === null ? undefined : candidates.find((candidate) => candidate.index === explicitIndex);
  const sample = await readSampleText(resolveEditPath(cwd, path));
  if (isAbortedSignal(signal)) throw originalError;
  if (sample === null) return null;
  const lines = prepareFileLines(sample.text);
  const note = sample.truncated ? TRUNCATED_SAMPLE_NOTE : null;
  if (explicitCandidate) return closestMatchForOldText(explicitCandidate.oldText, lines, note);
  if (!sample.truncated) {
    const selected =
      candidates.find((candidate) => !editOldTextHitsSample(sample.text, candidate.oldText)) ?? candidates[0]!;
    return closestMatchForOldText(selected.oldText, lines, null);
  }
  if (candidates.length === 1) return closestMatchForOldText(candidates[0]!.oldText, lines, note);
  const missingInSample = candidates.filter((candidate) => !editOldTextHitsSample(sample.text, candidate.oldText));
  if (missingInSample.length !== 1) return null;
  return closestMatchForOldText(missingInSample[0]!.oldText, lines, note);
}

function collectLegacyEditIssues(normalized: Record<string, unknown>, issues: string[]): void {
  const oldText = normalized.oldText;
  if (oldText === undefined || oldText === null) {
    issues.push("missing required parameter(s): oldText");
  } else if (typeof oldText !== "string") {
    issues.push(`oldText must be a string, received ${describeArgType(oldText)}`);
  } else if (oldText.length === 0) {
    issues.push("oldText must not be empty");
  }
  const newText = normalized.newText;
  if (newText === undefined || newText === null) {
    issues.push("missing required parameter(s): newText");
  } else if (typeof newText !== "string") {
    issues.push(`newText must be a string, received ${describeArgType(newText)}`);
  }
}

function prepareEditArgs(args: unknown, basePrepare: ((args: unknown) => unknown) | null): PreparedArgs {
  let candidate = args;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch (cause) {
      const state = normalizeArgsState(candidate, EDIT_ALIASES, EDIT_REQUIRED_PARAMS, EDIT_KNOWN_PARAMS, "edit");
      throw new SyntaxError(state.nonObjectMessage ?? "edit: expected an object.", { cause });
    }
  }
  const parsed = normalizeArgsState(candidate, EDIT_ALIASES, EDIT_REQUIRED_PARAMS, EDIT_KNOWN_PARAMS, "edit");
  if (parsed.nonObjectMessage) throw new Error(parsed.nonObjectMessage);
  const issues: string[] = [];
  if (parsed.missing.length > 0) issues.push(`missing required parameter(s): ${parsed.missing.join(", ")}`);
  if (parsed.unknown.length > 0) issues.push(`unknown parameter(s): ${parsed.unknown.join(", ")}`);
  const normalized = parsed.normalized;
  const hasEdits = normalized.edits !== undefined;
  const hasLegacyText = normalized.oldText !== undefined || normalized.newText !== undefined;
  let hasNestedIssues = false;
  if (hasEdits) {
    const nested = normalizeNestedEdits(normalized.edits);
    normalized.edits = nested.value;
    if (nested.issues.length > 0) {
      issues.push(...nested.issues);
      hasNestedIssues = true;
    }
    if (hasLegacyText) {
      issues.push("cannot combine edits with top-level oldText/newText");
      hasNestedIssues = true;
    }
  } else {
    collectLegacyEditIssues(normalized, issues);
  }
  if (issues.length > 0) {
    const keys = hasNestedIssues ? ` Expected keys: ${EDIT_ITEM_KEY_LIST} (aliases: ${EDIT_ITEM_ALIAS_LIST}).` : "";
    throw new Error(`edit: ${issues.join(". ")}.${keys} Expected parameters: ${parsed.expectedList}.`);
  }
  if (!hasEdits) {
    normalized.edits = [{ oldText: normalized.oldText, newText: normalized.newText }];
    delete normalized.oldText;
    delete normalized.newText;
  }
  return finalizePrepare(basePrepare, normalized);
}

interface NativeCall {
  toolCallId: string; params: Record<string, unknown>; signal: unknown;
  onUpdate: unknown; ctx: NativeToolContext | undefined; cwd: string;
}

function makeCompatTool(
  options: CompatFileToolsOptions,
  name: string,
  factory: NativeToolFactory | undefined,
  prepare: (args: unknown, basePrepare: ((args: unknown) => unknown) | null) => unknown,
  run: (native: NativeToolDefinition, call: NativeCall, state: CompatRuntimeState) => Promise<NativeToolResult>,
): NativeToolDefinition {
  if (typeof factory !== "function") throw new Error(`createCompat ${name} tool requires a ${name} tool factory.`);
  const baseCwd = options.baseCwd ?? process.cwd();
  const base = factory(baseCwd);
  const basePrepare = typeof base.prepareArguments === "function" ? base.prepareArguments.bind(base) : null;
  return {
    ...base,
    name,
    prepareArguments: (args) => {
      if (!options.state.isEnabled()) return basePrepare ? basePrepare(args) : args;
      return prepare(args, basePrepare);
    },
    execute: (toolCallId, params, signal, onUpdate, ctx) => {
      const cwd = resolveCwd(ctx, baseCwd);
      const native = factory(cwd);
      if (!options.state.isEnabled()) return native.execute(toolCallId, params, signal, onUpdate, ctx);
      return run(native, { toolCallId, params, signal, onUpdate, ctx, cwd }, options.state);
    },
  };
}

function validateReadArgTypes(normalized: Record<string, unknown>): void {
  const issues: string[] = [];
  if (typeof normalized.path !== "string") issues.push(`path must be a string, received ${describeArgType(normalized.path)}`);
  if (normalized.offset !== undefined && typeof normalized.offset !== "number") {
    issues.push(`offset must be a number, received ${describeArgType(normalized.offset)}`);
  }
  if (normalized.limit !== undefined && typeof normalized.limit !== "number") {
    issues.push(`limit must be a number, received ${describeArgType(normalized.limit)}`);
  }
  if (issues.length > 0) throw new Error(`read: ${issues.join(". ")}.`);
}

function validateWriteArgTypes(normalized: Record<string, unknown>): void {
  const issues: string[] = [];
  if (typeof normalized.path !== "string") issues.push(`path must be a string, received ${describeArgType(normalized.path)}`);
  if (typeof normalized.content !== "string") {
    issues.push(`content must be a string, received ${describeArgType(normalized.content)}`);
  }
  if (issues.length > 0) throw new Error(`write: ${issues.join(". ")}.`);
}

export function createCompatReadTool(options: CompatFileToolsOptions): NativeToolDefinition {
  const prepare = (args: unknown, basePrepare: ((args: unknown) => unknown) | null) => {
    const normalized = normalizeArgsWithAliases(args, READ_ALIASES, ["path"], ["path", "offset", "limit"], "read");
    validateReadArgTypes(normalized);
    return finalizePrepare(basePrepare, normalized);
  };
  const run = async (native: NativeToolDefinition, call: NativeCall) =>
    enhanceReadResult(
      await native.execute(call.toolCallId, call.params, call.signal, call.onUpdate, call.ctx),
      String(call.params.path ?? ""),
    );
  return makeCompatTool(options, "read", options.createReadToolDefinition, prepare, run);
}

export function createCompatEditTool(options: CompatFileToolsOptions): NativeToolDefinition {
  const run = async (native: NativeToolDefinition, call: NativeCall, state: CompatRuntimeState) => {
    try {
      const result = await native.execute(call.toolCallId, call.params, call.signal, call.onUpdate, call.ctx);
      const count = Array.isArray(call.params.edits) ? call.params.edits.length : 1;
      const diff = formatCompactEditDiff(getDiffText(result.details), state.config?.editSnippetChars ?? 1200);
      const header = `Edited ${String(call.params.path ?? "")} (${count} ${count === 1 ? "replacement" : "replacements"})`;
      return { ...result, content: replaceTextContent(result.content, diff ? `${header}\n${diff}` : header) };
    } catch (error) {
      if (!isTextMismatchError(error, isAbortedSignal(call.signal))) throw error;
      const lookup = await findClosestForParams(call.cwd, call.params, error, call.signal);
      if (!lookup) throw error;
      const { match, note } = lookup;
      const original = errorMessage(error);
      const location = `line ${match.lineNumber}, score ${match.score.toFixed(2)}`;
      const noteSuffix = note ? `\n${note}` : "";
      const wrapped = new Error(
        `${original}\nClosest match near line ${match.lineNumber}: ${match.lineText} (closestMatch ${location})${noteSuffix}`,
        { cause: error },
      ) as Error & { closestMatch?: ClosestLineMatch };
      wrapped.closestMatch = match;
      if (error instanceof Error) wrapped.name = error.name;
      throw wrapped;
    }
  };
  return makeCompatTool(options, "edit", options.createEditToolDefinition, prepareEditArgs, run);
}

export function createCompatWriteTool(options: CompatFileToolsOptions): NativeToolDefinition {
  const prepare = (args: unknown, basePrepare: ((args: unknown) => unknown) | null) => {
    const normalized = normalizeArgsWithAliases(args, WRITE_ALIASES, ["path", "content"], ["path", "content"], "write");
    validateWriteArgTypes(normalized);
    return finalizePrepare(basePrepare, normalized);
  };
  const run = async (native: NativeToolDefinition, call: NativeCall) => {
    const result = await native.execute(call.toolCallId, call.params, call.signal, call.onUpdate, call.ctx);
    const content = typeof call.params.content === "string" ? call.params.content : String(call.params.content ?? "");
    const lines = content.length === 0 ? 0 : content.split("\n").length;
    const text = `Wrote ${String(call.params.path ?? "")} (${lines} lines, ${Buffer.byteLength(content, "utf8")} bytes)`;
    return { ...result, content: replaceTextContent(result.content, text), details: result.details };
  };
  return makeCompatTool(options, "write", options.createWriteToolDefinition, prepare, run);
}
