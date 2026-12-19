import { test } from "node:test";
import assert from "node:assert/strict";

import {
  codePointBigrams,
  codePointLength,
  collapseCarriageReturns,
  countLines,
  errorCode,
  errorMessage,
  isRecord,
  sliceCodePoints,
  trimIncompleteUtf8End,
  trimIncompleteUtf8Start,
  truncateCodePointsEnd,
  truncateOutputHeadTail,
  truncateOutputTailOnly,
} from "../src/text-utils.ts";

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertWellFormed(text: string): void {
  assert.equal(hasLoneSurrogate(text), false, `lone surrogate found in ${JSON.stringify(text)}`);
  assert.equal(text.includes("\uFFFD"), false, `replacement char found in ${JSON.stringify(text)}`);
}

const fullLineCount = (text: string): number => (text ? text.replace(/\n$/, "").split("\n").length : 0);

test("isRecord excludes null and arrays but accepts plain objects", () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord({ a: 1 }), true);
  assert.equal(isRecord(new Error("boom")), true);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord(undefined), false);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord([1, 2]), false);
  assert.equal(isRecord("text"), false);
  assert.equal(isRecord(42), false);
  assert.equal(isRecord(() => {}), false);
});

test("errorCode extracts string codes safely", () => {
  assert.equal(errorCode(null), undefined);
  assert.equal(errorCode(undefined), undefined);
  assert.equal(errorCode([]), undefined);
  assert.equal(errorCode({}), undefined);
  assert.equal(errorCode({ code: 42 }), undefined);
  assert.equal(errorCode({ code: "ENOENT" }), "ENOENT");
  const error = new Error("missing") as NodeJS.ErrnoException;
  error.code = "EACCES";
  assert.equal(errorCode(error), "EACCES");
});

test("errorMessage uses Error.message and String() fallback", () => {
  assert.equal(errorMessage(new Error("boom")), "boom");
  assert.equal(errorMessage(new TypeError("bad type")), "bad type");
  assert.equal(errorMessage("oops"), "oops");
  assert.equal(errorMessage(42), "42");
  assert.equal(errorMessage(null), "null");
  assert.equal(errorMessage(undefined), "undefined");
  assert.equal(errorMessage({}), "[object Object]");
});

test("trimIncompleteUtf8Start skips leading continuation bytes up to three bytes", () => {
  const ascii = Buffer.from("hello", "utf8");
  assert.equal(trimIncompleteUtf8Start(ascii), ascii);
  const chinese = Buffer.from("中文", "utf8");
  assert.equal(trimIncompleteUtf8Start(chinese), chinese);
  const emoji = Buffer.from("😀🚀", "utf8");
  assert.equal(trimIncompleteUtf8Start(emoji), emoji);

  const emojiBytes = Buffer.from("😀", "utf8");
  assert.equal(trimIncompleteUtf8Start(emojiBytes.subarray(1)).toString("utf8"), "");
  assert.equal(trimIncompleteUtf8Start(Buffer.concat([emojiBytes.subarray(1), Buffer.from("a")])).toString("utf8"), "a");

  const chineseBytes = Buffer.from("中文", "utf8");
  assert.equal(trimIncompleteUtf8Start(chineseBytes.subarray(1)).toString("utf8"), "文");
  assert.equal(trimIncompleteUtf8Start(chineseBytes.subarray(2)).toString("utf8"), "文");

  const source = "aé中😀b";
  const buf = Buffer.from(source, "utf8");
  for (let offset = 0; offset < buf.length; offset++) {
    const trimmed = trimIncompleteUtf8Start(buf.subarray(offset));
    assertWellFormed(trimmed.toString("utf8"));
    assert.ok(source.endsWith(trimmed.toString("utf8")));
  }
});

test("trimIncompleteUtf8End keeps complete characters and trims truncated tails", () => {
  for (const complete of ["hello", "中文", "😀🚀", "aé中😀b"]) {
    const buf = Buffer.from(complete, "utf8");
    assert.equal(trimIncompleteUtf8End(buf).equals(buf), true, `complete text modified: ${complete}`);
    assert.equal(trimIncompleteUtf8End(buf).toString("utf8"), complete);
  }

  const twoByteTruncated = Buffer.from([0x61, 0xc3]);
  assert.equal(trimIncompleteUtf8End(twoByteTruncated).toString("utf8"), "a");
  const threeByteTruncated = Buffer.from([0x61, 0xe4, 0xb8]);
  assert.equal(trimIncompleteUtf8End(threeByteTruncated).toString("utf8"), "a");
  const fourByteTruncated = Buffer.from([0x61, 0xf0, 0x9f, 0x98]);
  assert.equal(trimIncompleteUtf8End(fourByteTruncated).toString("utf8"), "a");

  const completeTwo = Buffer.from([0x61, 0xc3, 0xa9]);
  assert.equal(trimIncompleteUtf8End(completeTwo).equals(completeTwo), true);
  const completeThree = Buffer.from([0x61, 0xe4, 0xb8, 0xad]);
  assert.equal(trimIncompleteUtf8End(completeThree).equals(completeThree), true);
  const completeFour = Buffer.from([0x61, 0xf0, 0x9f, 0x98, 0x80]);
  assert.equal(trimIncompleteUtf8End(completeFour).equals(completeFour), true);

  assert.equal(trimIncompleteUtf8End(Buffer.alloc(0)).length, 0);

  const source = "aé中😀b";
  const buf = Buffer.from(source, "utf8");
  for (let end = 0; end <= buf.length; end++) {
    const trimmed = trimIncompleteUtf8End(buf.subarray(0, end));
    const decoded = trimmed.toString("utf8");
    assertWellFormed(decoded);
    assert.ok(source.startsWith(decoded));
  }
});

test("codePointLength counts Unicode code points", () => {
  assert.equal(codePointLength(""), 0);
  assert.equal(codePointLength("a"), 1);
  assert.equal(codePointLength("😀"), 1);
  assert.equal(codePointLength("中"), 1);
  assert.equal(codePointLength("a😀中"), 3);
  assert.equal(codePointLength("🚀🎉"), 2);
  assert.equal(codePointLength("😀\n🚀"), 3);
});

test("sliceCodePoints slices by code point index without splitting surrogate pairs", () => {
  const text = "a😀中";
  assert.equal(sliceCodePoints(text, 0, 2), "a😀");
  assert.equal(sliceCodePoints(text, 1, 3), "😀中");
  assert.equal(sliceCodePoints(text, 1), "😀中");
  assert.equal(sliceCodePoints(text, -1), "中");
  assert.equal(sliceCodePoints(text, -3, -1), "a😀");
  assert.equal(sliceCodePoints(text, 0, 0), "");
  assert.equal(sliceCodePoints(text, 2, 1), "");
  assert.equal(sliceCodePoints(text, 99), "");
  assert.equal(sliceCodePoints(text, -99, 2), "a😀");
  assert.equal(sliceCodePoints("😀🚀", 0, 1), "😀");
  assert.equal(sliceCodePoints("😀🚀", 1, 2), "🚀");
  assert.equal(sliceCodePoints("", 0, 1), "");

  for (let start = -3; start <= 3; start++) {
    for (let end = -3; end <= 3; end++) {
      assertWellFormed(sliceCodePoints("😀🚀中", start, end));
    }
  }
});

test("truncateCodePointsEnd respects budgets, suffixes, and surrogate pairs", () => {
  assert.equal(truncateCodePointsEnd("abc", 5), "abc");
  assert.equal(truncateCodePointsEnd("😀", 1), "😀");
  assert.equal(truncateCodePointsEnd("中文字", 3), "中文字");
  assert.equal(truncateCodePointsEnd("中文字", 2), "中文");
  assert.equal(truncateCodePointsEnd("中文字", 0), "");
  assert.equal(truncateCodePointsEnd("中文字符串", 4, ".."), "中文..");
  assert.equal(truncateCodePointsEnd("中文字", 2, "..."), "中文");
  assert.equal(truncateCodePointsEnd("😀🚀abcd", 5, "..."), "😀🚀...");
  assert.equal(truncateCodePointsEnd("😀🚀abc", 3, "..."), "😀🚀a");
  assert.equal(truncateCodePointsEnd("😀abc", 2, "..."), "😀a");

  assert.equal(codePointLength(truncateCodePointsEnd("😀🚀abcd", 5, "...")), 5);
  assert.equal(codePointLength(truncateCodePointsEnd("😀🚀abc", 3, "...")), 3);
  for (let limit = 0; limit <= 6; limit++) {
    assertWellFormed(truncateCodePointsEnd("😀🚀中文字abc", limit, "..."));
    assert.ok(codePointLength(truncateCodePointsEnd("😀🚀中文字abc", limit, "...")) <= limit);
  }
});

test("codePointBigrams builds two-grams from Unicode code points", () => {
  const emojiGrams = codePointBigrams("😀🚀中");
  assert.deepEqual([...emojiGrams], ["😀🚀", "🚀中"]);
  assert.equal(emojiGrams.size, 2);
  assert.equal(codePointBigrams("a😀a").size, 2);
  assert.deepEqual([...codePointBigrams("a😀a")], ["a😀", "😀a"]);
  assert.equal(codePointBigrams("a").size, 0);
  assert.equal(codePointBigrams("").size, 0);
  assert.equal(codePointBigrams("😀").size, 0);
  for (const gram of codePointBigrams("a😀🚀中b")) assertWellFormed(gram);
});

test("collapseCarriageReturns collapses progress lines and preserves CRLF", () => {
  assert.equal(collapseCarriageReturns("plain text\nsecond"), "plain text\nsecond");
  assert.equal(collapseCarriageReturns("10%\r50%\r100%\n"), "100%\n");
  assert.equal(collapseCarriageReturns("a\r\nb\r\n"), "a\nb\n");
  assert.equal(collapseCarriageReturns("progress 50%\rcomplete\nnext line"), "complete\nnext line");
  assert.equal(collapseCarriageReturns("line1\rpart\nline2\rdone"), "part\ndone");
  assert.equal(collapseCarriageReturns("one\r\ntwo\rthree\n"), "one\nthree\n");
});

test("countLines matches existing line accounting semantics", () => {
  const cases: Array<[string, number]> = [
    ["", 0],
    ["a", 1],
    ["a\n", 1],
    ["a\nb", 2],
    ["a\nb\n", 2],
    ["\n", 1],
    ["\n\n", 2],
    ["a\n\nb\n", 3],
    ["😀\n🚀\n", 2],
  ];
  for (const [text, expected] of cases) {
    assert.equal(countLines(text), expected, JSON.stringify(text));
    assert.equal(countLines(text), fullLineCount(text), JSON.stringify(text));
  }
});

test("truncateOutputTailOnly keeps a single emoji when maxChars is one", () => {
  const result = truncateOutputTailOnly("😀", 1);
  assert.equal(result.text, "😀");
  assert.equal(result.displayText, "😀");
  assert.equal(result.truncated, false);
  assert.equal(result.truncatedBy, null);
  assert.equal(result.outputLines, 1);
  assert.equal(result.outputBytes, 4);
  assert.equal(result.lastLinePartial, false);
  assert.equal(result.firstLineExceedsLimit, false);
  assertWellFormed(result.text);

  const mixed = truncateOutputTailOnly("a😀", 1);
  assert.equal(mixed.text, "😀");
  assert.equal(mixed.displayText, "😀");
  assert.equal(mixed.truncated, true);
  assert.equal(mixed.truncatedBy, "bytes");
  assert.equal(mixed.outputLines, 1);
  assert.equal(mixed.lastLinePartial, true);
  assert.equal(mixed.firstLineExceedsLimit, true);
  assertWellFormed(mixed.text);
});

test("truncateOutputTailOnly drops a partial leading line and keeps exact complete tail lines", () => {
  const lines = ["row-001-xxxx", "row-002-xxxx", "row-003-xxxx"];
  const text = `${lines.join("\n")}\n`;

  const cut = truncateOutputTailOnly(text, 14);
  assert.equal(cut.truncated, true);
  assert.equal(cut.truncatedBy, "bytes");
  assert.equal(cut.text, "row-003-xxxx\n");
  assert.equal(cut.displayText, cut.text);
  assert.equal(cut.text.includes("omitted"), false);
  assert.equal(cut.text.includes("..."), false);
  assert.equal(cut.outputLines, 1);
  assert.equal(cut.outputLines, fullLineCount(cut.text));
  assert.equal(cut.lastLinePartial, false);
  assert.equal(cut.firstLineExceedsLimit, false);

  const aligned = truncateOutputTailOnly(text, 26);
  assert.equal(aligned.text, "row-002-xxxx\nrow-003-xxxx\n");
  assert.equal(aligned.outputLines, 2);
  assert.equal(aligned.outputLines, fullLineCount(aligned.text));
  assert.equal(aligned.lastLinePartial, false);
  assert.equal(aligned.truncated, true);
});

test("truncateOutputTailOnly keeps whole code points for a single over-long line", () => {
  const emojiResult = truncateOutputTailOnly("😀🚀🎉✨🔥", 3);
  assert.equal(emojiResult.text, "🎉✨🔥");
  assert.equal(codePointLength(emojiResult.text), 3);
  assert.equal(emojiResult.truncated, true);
  assert.equal(emojiResult.lastLinePartial, true);
  assert.equal(emojiResult.firstLineExceedsLimit, true);
  assert.equal(emojiResult.outputLines, 1);
  assertWellFormed(emojiResult.text);

  const longLine = "abcdefghij";
  const asciiResult = truncateOutputTailOnly(longLine, 4);
  assert.equal(asciiResult.text, "ghij");
  assert.equal(asciiResult.lastLinePartial, true);
  assert.equal(asciiResult.firstLineExceedsLimit, true);
  assert.equal(asciiResult.outputLines, 1);
});

test("truncateOutputTailOnly honors rawTruncated and dropLeadingPartialLine options", () => {
  const raw = truncateOutputTailOnly("short\n", 100, { rawTruncated: true });
  assert.equal(raw.text, "short\n");
  assert.equal(raw.truncated, true);
  assert.equal(raw.truncatedBy, "bytes");
  assert.equal(raw.outputLines, 1);
  assert.equal(raw.lastLinePartial, false);

  const text = "aaa\nbbb\nccc\n";
  const normal = truncateOutputTailOnly(text, 8);
  assert.equal(normal.text, "bbb\nccc\n");
  assert.equal(normal.outputLines, 2);
  assert.equal(normal.lastLinePartial, false);

  const dropped = truncateOutputTailOnly(text, 8, { dropLeadingPartialLine: true });
  assert.equal(dropped.text, "ccc\n");
  assert.equal(dropped.outputLines, 1);
  assert.equal(dropped.outputLines, fullLineCount(dropped.text));
});

test("truncateOutputHeadTail separates pure text from display banner", () => {
  const lines = Array.from({ length: 60 }, (_, index) => `line-${String(index + 1).padStart(3, "0")}-${"x".repeat(20)}`);
  const text = `${lines.join("\n")}\n`;
  const result = truncateOutputHeadTail(text, 300);

  assert.equal(result.truncated, true);
  assert.equal(result.truncatedBy, "bytes");
  assert.equal(result.text.includes("omitted"), false);
  assert.equal(result.text.includes("chars]"), false);
  assert.equal(result.displayText.includes("omitted"), true);
  assert.match(result.displayText, /\[omitted \d+ lines \/ \d+ chars\]/);
  assert.ok(codePointLength(result.text) <= 300);
  assert.ok(codePointLength(result.displayText) <= 300);
  assert.ok(result.text.includes(lines[0]!));
  assert.ok(result.text.includes(lines[lines.length - 1]!));
  assert.equal(result.outputLines, countLines(result.text));
  assert.equal(result.outputLines, fullLineCount(result.text));
  assert.ok(result.outputLines > 0 && result.outputLines < lines.length);
  assert.equal(result.outputBytes, Buffer.byteLength(result.text));
  assert.equal(result.firstLineExceedsLimit, false);
  assert.equal(result.lastLinePartial, false);
  assert.equal(result.displayText.includes(`${lines.length - result.outputLines} lines`), true);
});

test("truncateOutputHeadTail falls back to tail-only below 128 chars", () => {
  const lines = Array.from({ length: 30 }, (_, index) => `row-${String(index + 1).padStart(3, "0")}-${"y".repeat(10)}`);
  const text = `${lines.join("\n")}\n`;
  const fallback = truncateOutputHeadTail(text, 127);
  const tailOnly = truncateOutputTailOnly(text, 127);
  assert.deepEqual(fallback, tailOnly);
  assert.equal(fallback.text.includes("omitted"), false);
  assert.equal(fallback.displayText, fallback.text);

  const small = truncateOutputHeadTail(text, 64);
  assert.deepEqual(small, truncateOutputTailOnly(text, 64));
});

test("truncateOutputHeadTail handles a first line longer than 4096 code points", () => {
  const firstLine = "a".repeat(5000);
  const rest = Array.from({ length: 30 }, (_, index) => `tail-${String(index + 1).padStart(3, "0")}-${"z".repeat(20)}`);
  const text = `${firstLine}\n${rest.join("\n")}\n`;

  const smallBudget = truncateOutputHeadTail(text, 200);
  assert.equal(smallBudget.truncated, true);
  assert.equal(smallBudget.firstLineExceedsLimit, true);
  assert.equal(smallBudget.text.includes("omitted"), false);
  assert.equal(smallBudget.displayText.includes("omitted"), true);
  assert.ok(codePointLength(smallBudget.text) <= 200);
  assert.ok(codePointLength(smallBudget.displayText) <= 200);

  const largeBudget = truncateOutputHeadTail(text, 4200);
  assert.equal(largeBudget.truncated, true);
  assert.equal(largeBudget.firstLineExceedsLimit, true);
  assert.equal(largeBudget.text.includes("omitted"), false);
  assert.equal(largeBudget.displayText.includes("omitted"), true);
  assert.ok(codePointLength(largeBudget.text) <= 4200);
  assert.ok(codePointLength(largeBudget.displayText) <= 4200);
});

test("truncateOutputHeadTail stays well-formed on multibyte content and returns full text when within budget", () => {
  const lines = Array.from({ length: 80 }, (_, index) => `第${String(index + 1).padStart(3, "0")}行😀🚀-中文-${"字".repeat(15)}`);
  const text = `${lines.join("\n")}\n`;
  const result = truncateOutputHeadTail(text, 420);
  assert.equal(result.truncated, true);
  assertWellFormed(result.text);
  assertWellFormed(result.displayText);
  assert.ok(codePointLength(result.text) <= 420);
  assert.ok(codePointLength(result.displayText) <= 420);
  assert.equal(result.outputLines, countLines(result.text));
  assert.equal(result.text.includes("omitted"), false);
  assert.equal(result.displayText.includes("omitted"), true);

  const full = truncateOutputHeadTail("完整😀内容\n", 500);
  assert.equal(full.truncated, false);
  assert.equal(full.truncatedBy, null);
  assert.equal(full.text, "完整😀内容\n");
  assert.equal(full.displayText, "完整😀内容\n");
  assert.equal(full.outputLines, 1);

  const emojiFirstLine = truncateOutputHeadTail(`${"😀".repeat(100)}\n${"tail\n".repeat(60)}`, 150);
  assert.equal(emojiFirstLine.truncated, true);
  assert.equal(emojiFirstLine.firstLineExceedsLimit, false);
  assertWellFormed(emojiFirstLine.text);
  assertWellFormed(emojiFirstLine.displayText);

  const hinted = truncateOutputHeadTail(text, 420, 1000);
  assert.equal(hinted.displayText.includes(`${1000 - hinted.outputLines} lines`), true);
});
