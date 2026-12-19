export interface TextTruncationOutput {
  text: string;
  displayText: string;
  truncated: boolean;
  truncatedBy: "bytes" | "lines" | null;
  outputLines: number;
  outputBytes: number;
  lastLinePartial: boolean;
  firstLineExceedsLimit: boolean;
}

export interface TailTruncationOptions {
  dropLeadingPartialLine?: boolean;
  rawTruncated?: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function errorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

const utf8SequenceLength = (lead: number): number => {
  if (lead < 0x80) return 1;
  if ((lead & 0xe0) === 0xc0) return 2;
  if ((lead & 0xf0) === 0xe0) return 3;
  if ((lead & 0xf8) === 0xf0) return 4;
  return 1;
};

export function trimIncompleteUtf8Start(buf: Buffer): Buffer {
  let start = 0;
  while (start < buf.length && start < 3 && (buf[start]! & 0xc0) === 0x80) start++;
  return start === 0 ? buf : buf.subarray(start);
}

export function trimIncompleteUtf8End(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  let leadIndex = buf.length - 1;
  let continuationCount = 0;
  while (leadIndex >= 0 && continuationCount < 3 && (buf[leadIndex]! & 0xc0) === 0x80) {
    leadIndex--;
    continuationCount++;
  }
  if (leadIndex < 0) return buf.subarray(0, 0);
  const lead = buf[leadIndex]!;
  if ((lead & 0xc0) === 0x80) return buf.subarray(0, leadIndex);
  const needed = utf8SequenceLength(lead);
  if (needed === 1) {
    return continuationCount > 0 ? buf.subarray(0, leadIndex + 1) : buf;
  }
  const available = buf.length - leadIndex;
  return available < needed ? buf.subarray(0, leadIndex) : buf;
}

export function codePointLength(text: string): number {
  let count = 0;
  let offset = 0;
  while (offset < text.length) {
    const code = text.charCodeAt(offset);
    offset += isHighSurrogate(code) && offset + 1 < text.length && isLowSurrogate(text.charCodeAt(offset + 1)) ? 2 : 1;
    count++;
  }
  return count;
}

function codePointIndexToOffset(text: string, index: number): number {
  if (index <= 0) return 0;
  let offset = 0;
  let count = 0;
  while (offset < text.length && count < index) {
    const code = text.charCodeAt(offset);
    offset += isHighSurrogate(code) && offset + 1 < text.length && isLowSurrogate(text.charCodeAt(offset + 1)) ? 2 : 1;
    count++;
  }
  return offset;
}

export function sliceCodePoints(text: string, start: number, end?: number): string {
  if (!text) return "";
  const length = codePointLength(text);
  const normalize = (value: number, fallback: number): number => {
    if (!Number.isFinite(value)) return fallback;
    const truncated = Math.trunc(value);
    return truncated < 0 ? Math.max(0, length + truncated) : Math.min(length, truncated);
  };
  const from = normalize(start, 0);
  const to = end === undefined ? length : normalize(end, length);
  if (to <= from) return "";
  return text.slice(codePointIndexToOffset(text, from), codePointIndexToOffset(text, to));
}

const normalizeCodePointBudget = (maxCodePoints: number): number => {
  if (Number.isNaN(maxCodePoints)) return 0;
  return Math.max(0, Math.floor(maxCodePoints));
};

export function truncateCodePointsEnd(text: string, maxCodePoints: number, suffix = ""): string {
  const limit = normalizeCodePointBudget(maxCodePoints);
  const length = codePointLength(text);
  if (length <= limit) return text;
  if (limit === 0) return "";
  const suffixLength = codePointLength(suffix);
  if (limit <= suffixLength) return sliceCodePoints(text, 0, limit);
  return sliceCodePoints(text, 0, limit - suffixLength) + suffix;
}

export function codePointBigrams(text: string): Set<string> {
  const points = Array.from(text);
  const grams = new Set<string>();
  for (let i = 0; i + 1 < points.length; i++) grams.add(`${points[i]}${points[i + 1]}`);
  return grams;
}

export function collapseCarriageReturns(text: string): string {
  if (!text.includes("\r")) return text;
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const index = line.lastIndexOf("\r");
      return index >= 0 ? line.slice(index + 1) : line;
    })
    .join("\n");
}

export function countLines(text: string): number {
  if (!text) return 0;
  let newlines = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) newlines++;
  return newlines + (text.endsWith("\n") ? 0 : 1);
}

function firstLineCodePointLength(text: string): number {
  if (!text) return 0;
  const newline = text.indexOf("\n");
  return codePointLength(newline >= 0 ? text.slice(0, newline) : text);
}

function normalizeMaxChars(maxChars: number): number {
  if (!Number.isFinite(maxChars)) return maxChars === Infinity ? Number.MAX_SAFE_INTEGER : 1;
  return Math.max(1, Math.floor(maxChars));
}

export function truncateOutputTailOnly(
  text: string,
  maxChars: number,
  options: TailTruncationOptions = {},
): TextTruncationOutput {
  const max = normalizeMaxChars(maxChars);
  const totalCodePoints = codePointLength(text);
  const firstLineExceedsLimit = firstLineCodePointLength(text) > max;
  const rawTruncated = options.rawTruncated === true;
  if (totalCodePoints <= max && !rawTruncated) {
    return {
      text,
      displayText: text,
      truncated: false,
      truncatedBy: null,
      outputLines: countLines(text),
      outputBytes: Buffer.byteLength(text),
      lastLinePartial: false,
      firstLineExceedsLimit,
    };
  }
  const startCodePoint = Math.max(0, totalCodePoints - max);
  const startOffset = codePointIndexToOffset(text, startCodePoint);
  const cutMidLine = startCodePoint > 0 && startOffset > 0 && text[startOffset - 1] !== "\n";
  let out = sliceCodePoints(text, startCodePoint, totalCodePoints);
  let lastLinePartial = false;
  if (options.dropLeadingPartialLine === true || cutMidLine) {
    const newlineIndex = out.indexOf("\n");
    if (newlineIndex >= 0) out = out.slice(newlineIndex + 1);
    else lastLinePartial = startCodePoint > 0 || options.dropLeadingPartialLine === true;
  }
  return {
    text: out,
    displayText: out,
    truncated: true,
    truncatedBy: "bytes",
    outputLines: countLines(out),
    outputBytes: Buffer.byteLength(out),
    lastLinePartial,
    firstLineExceedsLimit,
  };
}

export function truncateOutputHeadTail(text: string, maxChars: number, totalLinesHint?: number): TextTruncationOutput {
  const max = normalizeMaxChars(maxChars);
  const totalCodePoints = codePointLength(text);
  if (max < 128 || totalCodePoints <= max) return truncateOutputTailOnly(text, max);
  const firstLineExceedsLimit = firstLineCodePointLength(text) > max;
  const totalLines = typeof totalLinesHint === "number" && Number.isFinite(totalLinesHint)
    ? Math.max(0, Math.floor(totalLinesHint))
    : countLines(text);
  const bannerEstimate = `... [omitted ${totalLines} lines / ${totalCodePoints} chars] ...`;
  const usable = Math.max(1, max - codePointLength(bannerEstimate) - 4);
  const headBudget = Math.max(0, Math.floor(usable / 3));
  const tailBudget = Math.max(0, usable - headBudget);

  let head = sliceCodePoints(text, 0, headBudget);
  const headCutOffset = codePointIndexToOffset(text, headBudget);
  if (headBudget > 0 && headCutOffset < text.length && text[headCutOffset - 1] !== "\n") {
    const newline = head.lastIndexOf("\n");
    if (newline >= 0) head = head.slice(0, newline);
  }

  const tailStartCodePoint = Math.max(0, totalCodePoints - tailBudget);
  const tailCutOffset = codePointIndexToOffset(text, tailStartCodePoint);
  let tail = sliceCodePoints(text, tailStartCodePoint, totalCodePoints);
  let lastLinePartial = false;
  const tailCutMidLine = tailStartCodePoint > 0 && tailCutOffset > 0 && text[tailCutOffset - 1] !== "\n";
  if (tailCutMidLine) {
    const newline = tail.indexOf("\n");
    if (newline >= 0) tail = tail.slice(newline + 1);
    else lastLinePartial = true;
  }

  const cleanHead = head.replace(/\n+$/, "");
  const textOut = `${cleanHead}${cleanHead && tail ? "\n" : ""}${tail}`;
  const outputLines = countLines(textOut);
  const omittedLines = Math.max(0, totalLines - outputLines);
  const omittedChars = Math.max(0, totalCodePoints - codePointLength(textOut));
  const banner = `... [omitted ${omittedLines} lines / ${omittedChars} chars] ...`;
  const displayParts: string[] = [];
  if (cleanHead) displayParts.push(cleanHead);
  displayParts.push(banner);
  if (tail) displayParts.push(tail);
  const displayText = displayParts.join("\n");
  return {
    text: textOut,
    displayText,
    truncated: true,
    truncatedBy: "bytes",
    outputLines,
    outputBytes: Buffer.byteLength(textOut),
    lastLinePartial,
    firstLineExceedsLimit,
  };
}
