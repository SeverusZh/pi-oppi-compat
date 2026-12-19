import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDefaultCompatConfig, type CompatConfig, type CompatRuntimeState } from "../src/types.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { createCompatEditTool, createCompatReadTool, createCompatWriteTool, findClosestLineMatch } from "../src/file-tools.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { formatCompactEditDiff, normalizeArgsWithAliases, type NativeToolDefinition } from "../src/file-tools.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { codePointLength } from "../src/text-utils.ts";

function hasLoneSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertWellFormedText(text: string): void {
  assert.equal(hasLoneSurrogate(text), false, `lone surrogate found in ${JSON.stringify(text)}`);
  assert.equal(text.includes("\uFFFD"), false, `replacement char found in ${JSON.stringify(text)}`);
}

function makeState(enabled: boolean, overrides: Partial<CompatConfig> = {}): CompatRuntimeState {
  const config: CompatConfig = { ...createDefaultCompatConfig("/home/example"), ...overrides };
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
    getPromptMode: () => "compat",
    getOutputDir: () => config.outputDir,
  };
}

function nativeEditPrepare(args: unknown): Record<string, unknown> {
  let value: unknown = args;
  if (typeof value === "string") value = JSON.parse(value);
  const input: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  let edits = input.edits;
  if (typeof edits === "string") edits = JSON.parse(edits);
  if (edits && typeof edits === "object" && !Array.isArray(edits)) edits = [edits];
  if (!Array.isArray(edits) && typeof input.oldText === "string" && typeof input.newText === "string") {
    edits = [{ oldText: input.oldText, newText: input.newText }];
    delete input.oldText;
    delete input.newText;
  }
  if (Array.isArray(edits)) input.edits = edits;
  return input;
}

test("normalizeArgsWithAliases maps aliases, prefers canonical keys, and reports full errors", () => {
  const aliasMap = {
    path: ["file_path", "filePath", "filename", "file", "absolute_path"],
    offset: ["start_line", "line"],
    limit: ["lines", "max_lines"],
  };
  const normalized = normalizeArgsWithAliases(
    { file_path: "/tmp/a.txt", start_line: 5, max_lines: 10 },
    aliasMap,
    ["path"],
    ["path", "offset", "limit"],
    "read",
  );
  assert.deepEqual(normalized, { path: "/tmp/a.txt", offset: 5, limit: 10 });
  assert.equal("file_path" in normalized, false);
  assert.equal("start_line" in normalized, false);

  const preferred = normalizeArgsWithAliases(
    { path: "/canonical", file_path: "/alias" },
    aliasMap,
    ["path"],
    ["path", "offset", "limit"],
    "read",
  );
  assert.equal(preferred.path, "/canonical");
  assert.equal("file_path" in preferred, false);

  assert.throws(
    () =>
      normalizeArgsWithAliases(
        { contents: "hello", mystery: 1, another: 2 },
        { path: ["file_path"], content: ["contents"] },
        ["path", "content"],
        ["path", "content", "offset"],
        "write",
      ),
    (error: unknown) => {
      if (!(error instanceof Error)) return false;
      const message = error.message;
      assert.match(message, /missing required parameter\(s\): path/);
      assert.match(message, /path \(required\)/);
      assert.match(message, /content \(required\)/);
      assert.match(message, /offset \(optional\)/);
      assert.match(message, /Unknown parameter\(s\): mystery, another/);
      assert.equal(message.includes("contents"), false);
      return true;
    },
  );

  assert.throws(
    () =>
      normalizeArgsWithAliases(
        { mystery: 1 },
        { path: ["file_path"], content: ["contents"] },
        ["path", "content"],
        ["path", "content", "offset"],
        "write",
      ),
    /missing required parameter\(s\): path, content/,
  );
});

test("findClosestLineMatch finds the nearest line and returns null when nothing is similar", () => {
  const file = "import x from 'x';\nfunction greet(name) {\n  return `Hello, ${name}!`;\n}\n";
  const match = findClosestLineMatch(file, "\n  return `Hello, ${world}!`;\n  more");
  assert.ok(match);
  assert.equal(match.lineNumber, 3);
  assert.equal(match.lineText, "return `Hello, ${name}!`;");
  assert.ok(match.score > 0.5 && match.score <= 1);
  assert.equal(findClosestLineMatch("", "x"), null);
  assert.equal(findClosestLineMatch(file, "   \n  "), null);
  assert.equal(findClosestLineMatch(file, "zzzz qqqq vvvv"), null);
});

test("formatCompactEditDiff keeps numbered diff lines and truncates with a notice", () => {
  const diff = " 1 const a = 1;\n-2 const b = 2;\n+2 const b = 3;\n+3 const c = 4;";
  assert.equal(formatCompactEditDiff(diff, 500), diff);
  assert.equal(formatCompactEditDiff("", 100), "");
  assert.equal(formatCompactEditDiff(diff, 0), "");
  const compact = formatCompactEditDiff(diff, 50);
  assert.ok(compact.length <= 50);
  assert.match(compact, /truncated/);
  assert.match(compact, /-2 const b = 2;/);
  assert.notEqual(compact, diff);
});

test("read preserves text, details, structuredContent and continuation notice using ctx cwd", async () => {
  const calls: string[] = [];
  const nativeResult = {
    content: [{ type: "text", text: "line one\nline two\n\n[Showing lines 1-2 of 10. Use offset=3 to continue.]" }],
    details: { truncation: { truncated: true, nextOffset: 3 }, lines: 2 },
    structuredContent: "line one\nline two",
  };
  const factory = (cwd: string): NativeToolDefinition => {
    calls.push(cwd);
    return {
      name: "read",
      label: "Read",
      description: "Read files",
      promptSnippet: "read snippet",
      promptGuidelines: ["read guideline"],
      parameters: { type: "object", properties: { path: { type: "string" } } },
      outputSchema: { type: "object" },
      execute: async () => nativeResult,
    };
  };
  const baseCwd = "/base/read";
  const tool = createCompatReadTool({ state: makeState(true), baseCwd, createReadToolDefinition: factory });
  assert.equal(tool.name, "read");
  assert.equal(tool.label, "Read");
  assert.equal(tool.description, "Read files");
  assert.equal(tool.promptSnippet, "read snippet");
  assert.deepEqual(tool.promptGuidelines, ["read guideline"]);
  assert.deepEqual(tool.parameters, { type: "object", properties: { path: { type: "string" } } });
  assert.deepEqual(tool.outputSchema, { type: "object" });
  assert.deepEqual(tool.prepareArguments?.({ file_path: "/tmp/a.txt", start_line: 2, max_lines: 5 }), {
    path: "/tmp/a.txt",
    offset: 2,
    limit: 5,
  });

  calls.length = 0;
  const params = { path: "/tmp/a.txt", offset: 1, limit: 2 };
  const result = await tool.execute("call-read-1", params, undefined, undefined, { cwd: "/ctx/cwd" });
  assert.deepEqual(calls, ["/ctx/cwd"]);
  assert.strictEqual(result, nativeResult);
  assert.strictEqual(result.details, nativeResult.details);
  assert.strictEqual(result.structuredContent, nativeResult.structuredContent);
  assert.equal(result.content[0]!.text, nativeResult.content[0]!.text);

  await tool.execute("call-read-2", params, undefined, undefined, undefined);
  assert.deepEqual(calls, ["/ctx/cwd", baseCwd]);
});

test("read injects image path into image content while preserving details and structuredContent", async () => {
  const calls: string[] = [];
  const imagePath = "/tmp/pic.png";
  const details = { imageUnsupportedByModel: true };
  const structured = { type: "image", mimeType: "image/png", data: "abc" };
  const factory = (cwd: string): NativeToolDefinition => {
    calls.push(cwd);
    return {
      name: "read",
      label: "Read",
      description: "Read files",
      parameters: {},
      execute: async () => ({
        content: [
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", data: "abc", mimeType: "image/png" },
        ],
        details,
        structuredContent: structured,
      }),
    };
  };
  const tool = createCompatReadTool({ state: makeState(true), baseCwd: "/base", createReadToolDefinition: factory });
  const result = await tool.execute("call-image", { path: imagePath }, undefined, undefined, { cwd: "/ctx" });
  assert.equal(result.content[0]!.text, `Image ${imagePath} [image/png]`);
  assert.deepEqual(result.content[1]!, { type: "image", data: "abc", mimeType: "image/png" });
  assert.strictEqual(result.details, details);
  assert.strictEqual(result.structuredContent, structured);

  const imageOnlyFactory = (): NativeToolDefinition => ({
    name: "read",
    label: "Read",
    description: "Read files",
    parameters: {},
    execute: async () => ({
      content: [{ type: "image", data: "xyz", mimeType: "image/jpeg" }],
      details: { imageUnsupportedByModel: false },
    }),
  });
  const imageOnly = createCompatReadTool({
    state: makeState(true),
    baseCwd: "/base",
    createReadToolDefinition: imageOnlyFactory,
  });
  const imageOnlyResult = await imageOnly.execute("call-image-2", { path: "/tmp/a.jpg" }, undefined, undefined, {
    cwd: "/ctx",
  });
  assert.equal(imageOnlyResult.content[0]!.text, "Image /tmp/a.jpg [image/jpeg]");
  assert.equal(imageOnlyResult.content[1]!.type, "image");
});

test("read disabled returns the native result and params untouched", async () => {
  const calls: string[] = [];
  const params = { path: "/tmp/pic.png" };
  const nativeResult = {
    content: [
      { type: "text", text: "Read image file [image/png]" },
      { type: "image", data: "a", mimeType: "image/png" },
    ],
    details: { imageUnsupportedByModel: false },
    structuredContent: { type: "image" },
  };
  const factory = (cwd: string): NativeToolDefinition => {
    calls.push(cwd);
    return {
      name: "read",
      label: "Read",
      description: "Read files",
      parameters: {},
      execute: async (_id: string, received: Record<string, unknown>) => {
        assert.strictEqual(received, params);
        return nativeResult;
      },
    };
  };
  const tool = createCompatReadTool({ state: makeState(false), baseCwd: "/base", createReadToolDefinition: factory });
  const result = await tool.execute("read-off", params, undefined, undefined, { cwd: "/ctx/off" });
  assert.strictEqual(result, nativeResult);
  assert.equal(result.content[0]!.text, "Read image file [image/png]");
  assert.deepEqual(calls, ["/base", "/ctx/off"]);
});

test("edit prepareArguments normalizes aliases, nested edits, JSON strings, and legacy fields", () => {
  const prepareSeen: unknown[] = [];
  const factory = (): NativeToolDefinition => ({
    name: "edit",
    label: "Edit",
    description: "Edit files",
    parameters: {},
    prepareArguments: (args: unknown) => {
      prepareSeen.push(args);
      return nativeEditPrepare(args);
    },
    execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
  });
  const tool = createCompatEditTool({ state: makeState(true), baseCwd: "/base", createEditToolDefinition: factory });

  const fromJson = tool.prepareArguments?.(
    JSON.stringify({ file_path: "a.txt", edits: [{ old_string: "a", new_string: "b" }] }),
  );
  assert.deepEqual(fromJson, { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] });
  assert.deepEqual(prepareSeen[0], { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] });

  const singleObject = tool.prepareArguments?.({
    file_path: "b.txt",
    edits: { old_str: "x", new_str: "y" },
  });
  assert.deepEqual(singleObject, { path: "b.txt", edits: [{ oldText: "x", newText: "y" }] });

  const legacy = tool.prepareArguments?.({ path: "c.txt", old_string: "x", new_string: "y" });
  assert.deepEqual(legacy, { path: "c.txt", edits: [{ oldText: "x", newText: "y" }] });

  assert.throws(() => tool.prepareArguments?.("{not json"), SyntaxError);
});

test("edit success preserves native details and returns compact numbered diff with replacement count", async () => {
  const diff = " 1 const a = 1;\n-2 const b = 2;\n+2 const b = 3;\n+3 const c = 4;";
  const nativeDetails = { diff, patch: "--- a\n+++ b", firstChangedLine: 2 };
  const calls: string[] = [];
  const seen: Array<Record<string, unknown>> = [];
  const factory = (cwd: string): NativeToolDefinition => {
    calls.push(cwd);
    return {
      name: "edit",
      label: "Edit",
      description: "Edit files",
      promptSnippet: "edit snippet",
      promptGuidelines: ["edit guideline"],
      outputSchema: { type: "object" },
      parameters: {},
      prepareArguments: nativeEditPrepare,
      execute: async (_id: string, params: Record<string, unknown>) => {
        seen.push(params);
        return {
          content: [{ type: "text", text: "native success text" }],
          details: nativeDetails,
          structuredContent: "extra",
        };
      },
    };
  };
  const tool = createCompatEditTool({
    state: makeState(true, { editSnippetChars: 50 }),
    baseCwd: "/base",
    createEditToolDefinition: factory,
  });
  assert.equal(tool.name, "edit");
  assert.equal(tool.label, "Edit");
  assert.equal(tool.promptSnippet, "edit snippet");
  assert.deepEqual(tool.promptGuidelines, ["edit guideline"]);
  assert.deepEqual(tool.outputSchema, { type: "object" });

  calls.length = 0;
  const params = {
    path: "/tmp/file.ts",
    edits: [
      { oldText: "b", newText: "c" },
      { oldText: "d", newText: "e" },
    ],
  };
  const result = await tool.execute("edit-1", params, undefined, undefined, { cwd: "/ctx/edit" });
  assert.deepEqual(calls, ["/ctx/edit"]);
  assert.strictEqual(seen[0], params);
  assert.strictEqual(result.details, nativeDetails);
  const details = result.details as { diff: string; patch: string; firstChangedLine: number };
  assert.equal(details.diff, diff);
  assert.equal(details.patch, "--- a\n+++ b");
  assert.equal(details.firstChangedLine, 2);
  assert.strictEqual(result.structuredContent, "extra");
  const text = result.content[0]!.text;
  assert.match(text, /^Edited \/tmp\/file\.ts \(2 replacements\)\n/);
  assert.match(text, /-2 const b = 2;/);
  assert.match(text, /truncated/);
  assert.equal(text.includes("native success text"), false);
  assert.ok(text.slice(text.indexOf("\n") + 1).length <= 50);

  const singleResult = await tool.execute(
    "edit-single",
    { path: "x.ts", edits: [{ oldText: "a", newText: "b" }] },
    undefined,
    undefined,
    { cwd: "/ctx/edit" },
  );
  assert.match(singleResult.content[0]!.text, /^Edited x\.ts \(1 replacement\)/);
});

test("edit passes the same params and in-place mutated edits array to the native tool", async () => {
  let receivedParams: unknown;
  let receivedEdits: unknown;
  const factory = (): NativeToolDefinition => ({
    name: "edit",
    label: "Edit",
    description: "Edit files",
    parameters: {},
    prepareArguments: nativeEditPrepare,
    execute: async (_id: string, params: Record<string, unknown>) => {
      receivedParams = params;
      receivedEdits = params.edits;
      return {
        content: [{ type: "text", text: "ok" }],
        details: { diff: "+2 changed", patch: "p", firstChangedLine: 2 },
      };
    },
  });
  const tool = createCompatEditTool({ state: makeState(true), baseCwd: "/base", createEditToolDefinition: factory });
  const prepared = tool.prepareArguments?.({
    file_path: "/tmp/multi.ts",
    edits: [
      { old_string: "a", new_string: "A" },
      { old_string: "b", new_string: "B" },
    ],
  }) as Record<string, unknown>;
  const edits = prepared.edits as Array<Record<string, unknown>>;
  assert.equal(edits.length, 2);
  edits.splice(1, 1);
  const result = await tool.execute("edit-mutated", prepared, undefined, undefined, { cwd: "/ctx" });
  assert.strictEqual(receivedParams, prepared);
  assert.strictEqual(receivedEdits, edits);
  assert.equal((receivedEdits as unknown[]).length, 1);
  assert.match(result.content[0]!.text, /^Edited \/tmp\/multi\.ts \(1 replacement\)/);
  assert.match(result.content[0]!.text, /\+2 changed/);
});

test("edit disabled returns native results and errors untouched", async () => {
  const calls: string[] = [];
  const nativeResult = {
    content: [{ type: "text", text: "native raw" }],
    details: { diff: "-1 old", patch: "p", firstChangedLine: 1 },
  };
  const params = { path: "x.ts", edits: [{ oldText: "old", newText: "new" }] };
  const factory = (cwd: string): NativeToolDefinition => {
    calls.push(cwd);
    return {
      name: "edit",
      label: "Edit",
      description: "Edit files",
      parameters: {},
      execute: async (_id: string, received: Record<string, unknown>) => {
        assert.strictEqual(received, params);
        return nativeResult;
      },
    };
  };
  const tool = createCompatEditTool({ state: makeState(false), baseCwd: "/base", createEditToolDefinition: factory });
  const result = await tool.execute("edit-off", params, undefined, undefined, { cwd: "/ctx/off" });
  assert.strictEqual(result, nativeResult);
  assert.equal(result.content[0]!.text, "native raw");
  assert.strictEqual(result.details, nativeResult.details);
  assert.deepEqual(calls, ["/base", "/ctx/off"]);

  const originalError = new Error("native failure");
  const failingTool = createCompatEditTool({
    state: makeState(false),
    baseCwd: "/base",
    createEditToolDefinition: () => ({
      name: "edit",
      label: "Edit",
      description: "Edit files",
      parameters: {},
      execute: async () => {
        throw originalError;
      },
    }),
  });
  await assert.rejects(
    failingTool.execute("edit-off-error", { path: "x.ts", edits: [] }, undefined, undefined, { cwd: "/ctx/off" }),
    (error: unknown) => error === originalError,
  );
});

test("edit failure appends the closest match line and rethrows when unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-file-tools-edit-"));
  try {
    writeFileSync(
      join(dir, "sample.ts"),
      'function alpha() {\n  const greeting = "hello world";\n  return greeting;\n}\n',
    );
    const nativeError = new Error("Could not find oldText in file");
    const tool = createCompatEditTool({
      state: makeState(true),
      baseCwd: "/base",
      createEditToolDefinition: () => ({
        name: "edit",
        label: "Edit",
        description: "Edit files",
        parameters: {},
        execute: async () => {
          throw nativeError;
        },
      }),
    });

    const params = { path: "sample.ts", edits: [{ oldText: "  const greeting = 'hello there';", newText: "x" }] };
    await assert.rejects(
      tool.execute("edit-fail", params, undefined, undefined, { cwd: dir }),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        assert.match(error.message, /Could not find oldText in file/);
        assert.match(error.message, /Closest match near line 2: const greeting = "hello world";/);
        return true;
      },
    );

    await assert.rejects(
      tool.execute(
        "edit-fail-missing",
        { path: "missing.ts", edits: [{ oldText: "const greeting = 'hello there';", newText: "x" }] },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => error === nativeError,
    );

    await assert.rejects(
      tool.execute(
        "edit-fail-unrelated",
        { path: "sample.ts", edits: [{ oldText: "zzzz qqqq vvvv", newText: "x" }] },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => error === nativeError,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("write reports UTF-8 byte and line counts and preserves native details", async () => {
  const calls: string[] = [];
  const content = "你好\nworld";
  const nativeDetails = { anything: true };
  let seenParams: unknown;
  const factory = (cwd: string): NativeToolDefinition => {
    calls.push(cwd);
    return {
      name: "write",
      label: "Write",
      description: "Write files",
      promptSnippet: "write snippet",
      promptGuidelines: ["write guideline"],
      outputSchema: { type: "object" },
      parameters: {},
      prepareArguments: (args: unknown) => args as Record<string, unknown>,
      execute: async (_id: string, params: Record<string, unknown>) => {
        seenParams = params;
        return {
          content: [{ type: "text", text: "native write ok" }],
          details: nativeDetails,
          structuredContent: "meta",
        };
      },
    };
  };
  const tool = createCompatWriteTool({ state: makeState(true), baseCwd: "/base", createWriteToolDefinition: factory });
  assert.equal(tool.name, "write");
  assert.equal(tool.label, "Write");
  assert.equal(tool.promptSnippet, "write snippet");
  assert.deepEqual(tool.promptGuidelines, ["write guideline"]);
  assert.deepEqual(tool.outputSchema, { type: "object" });
  calls.length = 0;

  const prepared = tool.prepareArguments?.({ file_path: "out.txt", text: content });
  assert.deepEqual(prepared, { path: "out.txt", content });
  const params = prepared as Record<string, unknown>;
  const result = await tool.execute("write-1", params, undefined, undefined, { cwd: "/ctx/write" });
  assert.deepEqual(calls, ["/ctx/write"]);
  assert.strictEqual(seenParams, params);
  assert.equal(result.content[0]!.text, "Wrote out.txt (2 lines, 12 bytes)");
  assert.strictEqual(result.details, nativeDetails);
  assert.strictEqual(result.structuredContent, "meta");
});

test("write disabled returns the native result and details untouched", async () => {
  const calls: string[] = [];
  const params = { path: "x.txt", content: "hello" };
  const nativeResult = {
    content: [{ type: "text", text: "native write raw" }],
    details: { kept: true },
  };
  const factory = (cwd: string): NativeToolDefinition => {
    calls.push(cwd);
    return {
      name: "write",
      label: "Write",
      description: "Write files",
      parameters: {},
      execute: async (_id: string, received: Record<string, unknown>) => {
        assert.strictEqual(received, params);
        return nativeResult;
      },
    };
  };
  const tool = createCompatWriteTool({ state: makeState(false), baseCwd: "/base", createWriteToolDefinition: factory });
  const result = await tool.execute("write-off", params, undefined, undefined, { cwd: "/ctx/off" });
  assert.strictEqual(result, nativeResult);
  assert.equal(result.content[0]!.text, "native write raw");
  assert.strictEqual(result.details, nativeResult.details);
  assert.deepEqual(calls, ["/base", "/ctx/off"]);
});

test("read leaves plain text files that contain the image marker literal untouched", async () => {
  const sourceText = [
    'const label = "Read image file [image/png]";',
    "export const note = label;",
    "",
    "[Showing lines 1-2 of 10. Use offset=3 to continue.]",
  ].join("\n");
  const nativeResult = {
    content: [{ type: "text", text: sourceText }],
    details: { truncation: { truncated: true, nextOffset: 3 } },
    structuredContent: sourceText,
  };
  const tool = createCompatReadTool({
    state: makeState(true),
    baseCwd: "/base",
    createReadToolDefinition: () => ({
      name: "read",
      label: "read",
      description: "Read files",
      parameters: {},
      execute: async () => nativeResult,
    }),
  });
  const result = await tool.execute("read-literal-text", { path: "/tmp/source.ts" }, undefined, undefined, {
    cwd: "/ctx",
  });
  assert.strictEqual(result, nativeResult);
  assert.equal(result.content[0]!.text, sourceText);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0]!.text.includes("Image /tmp/source.ts ["), false);
});

test("read rewrites the image marker when structuredContent reports an image", async () => {
  const nativeResult = {
    content: [{ type: "text", text: "Read image file [image/webp]\nsome hint" }],
    details: {},
    structuredContent: { type: "image", data: "abc", mimeType: "image/webp", note: "" },
  };
  const tool = createCompatReadTool({
    state: makeState(true),
    baseCwd: "/base",
    createReadToolDefinition: () => ({
      name: "read",
      label: "read",
      description: "Read files",
      parameters: {},
      execute: async () => nativeResult,
    }),
  });
  const result = await tool.execute("read-structured-image", { path: "/tmp/pic.webp" }, undefined, undefined, {
    cwd: "/ctx",
  });
  assert.equal(result.content[0]!.text, "Image /tmp/pic.webp [image/webp]\nsome hint");
  assert.strictEqual(result.structuredContent, nativeResult.structuredContent);
  assert.strictEqual(result.details, nativeResult.details);
});

test("edit failure skips closest match sampling when aborted or for non-mismatch errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-file-tools-edit-abort-"));
  try {
    writeFileSync(join(dir, "sample.ts"), 'function alpha() {\n  const greeting = "hello world";\n}\n');
    const mismatchError = new Error("Could not find the exact text in sample.ts.");
    const makeTool = (error: Error) =>
      createCompatEditTool({
        state: makeState(true),
        baseCwd: "/base",
        createEditToolDefinition: () => ({
          name: "edit",
          label: "edit",
          description: "Edit files",
          parameters: {},
          execute: async () => {
            throw error;
          },
        }),
      });
    const params = { path: "sample.ts", edits: [{ oldText: "  const greeting = 'hello there';", newText: "x" }] };

    const abortedSignal = { aborted: true };
    await assert.rejects(
      makeTool(mismatchError).execute("edit-aborted", params, abortedSignal, undefined, { cwd: dir }),
      (error: unknown) => error === mismatchError,
    );

    const abortError = new Error("Operation aborted");
    await assert.rejects(
      makeTool(abortError).execute("edit-abort-error", params, undefined, undefined, { cwd: dir }),
      (error: unknown) => error === abortError,
    );

    const enoentWithCode = Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
    await assert.rejects(
      makeTool(enoentWithCode).execute("edit-enoent-code", params, undefined, undefined, { cwd: dir }),
      (error: unknown) => error === enoentWithCode,
    );

    const nativeMissingError = new Error("Could not edit file: sample.ts. Error code: ENOENT.");
    await assert.rejects(
      makeTool(nativeMissingError).execute("edit-enoent-message", params, undefined, undefined, { cwd: dir }),
      (error: unknown) => error === nativeMissingError,
    );

    const permissionError = new Error("EACCES: permission denied");
    await assert.rejects(
      makeTool(permissionError).execute("edit-eacces", params, undefined, undefined, { cwd: dir }),
      (error: unknown) => error === permissionError,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit failure sample ignores content past 256KB, binary files, and truncates long lines", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-file-tools-edit-sample-"));
  try {
    const mismatchError = new Error("Could not find the exact text in target.");
    const tool = createCompatEditTool({
      state: makeState(true),
      baseCwd: "/base",
      createEditToolDefinition: () => ({
        name: "edit",
        label: "edit",
        description: "Edit files",
        parameters: {},
        execute: async () => {
          throw mismatchError;
        },
      }),
    });

    const padding = "// padding line ------------------------------------------------------------\n".repeat(5000);
    assert.ok(Buffer.byteLength(padding, "utf8") > 300 * 1024);
    writeFileSync(join(dir, "large.ts"), `${padding}const target = "unique needle value";\n`);
    const largeParams = {
      path: "large.ts",
      edits: [{ oldText: 'const target = "unique needle vxlue";', newText: "x" }],
    };
    const started = Date.now();
    await assert.rejects(
      tool.execute("edit-large", largeParams, undefined, undefined, { cwd: dir }),
      (error: unknown) => error === mismatchError,
    );
    assert.ok(Date.now() - started < 5000);

    writeFileSync(join(dir, "binary.bin"), Buffer.from('function alpha() {\x00\n  const greeting = "hello world";\n}\n', "utf8"));
    await assert.rejects(
      tool.execute(
        "edit-binary",
        { path: "binary.bin", edits: [{ oldText: "  const greeting = 'hello there';", newText: "x" }] },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => error === mismatchError,
    );

    const longLine = `const value = ${"a".repeat(900)};`;
    writeFileSync(join(dir, "long.ts"), `${longLine}\n`);
    await assert.rejects(
      tool.execute(
        "edit-long",
        { path: "long.ts", edits: [{ oldText: `const value = ${"a".repeat(880)}b;`, newText: "x" }] },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const withMatch = error as Error & { closestMatch?: { lineText: string } };
        assert.ok(withMatch.closestMatch);
        assert.ok(withMatch.closestMatch.lineText.length <= 200);
        assert.ok(withMatch.closestMatch.lineText.endsWith("..."));
        assert.equal(error.message.includes("a".repeat(300)), false);
        return true;
      },
    );

    writeFileSync(join(dir, "short.ts"), 'const greeting = "hello world";\n');
    await assert.rejects(
      tool.execute(
        "edit-short",
        { path: "short.ts", edits: [{ oldText: "const greeting = 'hello there';", newText: "x" }] },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const withMatch = error as Error & { closestMatch?: { lineText: string } };
        assert.ok(withMatch.closestMatch);
        assert.equal(withMatch.closestMatch.lineText, 'const greeting = "hello world";');
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("disabled tools delegate prepareArguments to the native tool or pass args through", () => {
  const readSeen: unknown[] = [];
  const readTool = createCompatReadTool({
    state: makeState(false),
    baseCwd: "/base",
    createReadToolDefinition: () => ({
      name: "read",
      label: "read",
      description: "Read files",
      parameters: {},
      prepareArguments: (args: unknown) => {
        readSeen.push(args);
        return { ...(args as Record<string, unknown>), nativeRead: true };
      },
      execute: async () => ({ content: [] }),
    }),
  });
  const readArgs = { file_path: "/tmp/a.txt", start_line: 3 };
  assert.deepEqual(readTool.prepareArguments?.(readArgs), { ...readArgs, nativeRead: true });
  assert.strictEqual(readSeen[0], readArgs);

  const editTool = createCompatEditTool({
    state: makeState(false),
    baseCwd: "/base",
    createEditToolDefinition: () => ({
      name: "edit",
      label: "edit",
      description: "Edit files",
      parameters: {},
      prepareArguments: nativeEditPrepare,
      execute: async () => ({ content: [] }),
    }),
  });
  assert.deepEqual(editTool.prepareArguments?.({ file_path: "a.txt", old_string: "x", new_string: "y" }), {
    file_path: "a.txt",
    old_string: "x",
    new_string: "y",
  });

  const writeArgs = { filename: "out.txt", contents: "hi", startLine: 1 };
  const writeTool = createCompatWriteTool({
    state: makeState(false),
    baseCwd: "/base",
    createWriteToolDefinition: () => ({
      name: "write",
      label: "write",
      description: "Write files",
      parameters: {},
      execute: async () => ({ content: [] }),
    }),
  });
  assert.strictEqual(writeTool.prepareArguments?.(writeArgs), writeArgs);
});

test("enabled tools reject unknown parameters even when required parameters are present", () => {
  const readTool = createCompatReadTool({
    state: makeState(true),
    baseCwd: "/base",
    createReadToolDefinition: () => ({
      name: "read",
      label: "read",
      description: "Read files",
      parameters: {},
      execute: async () => ({ content: [] }),
    }),
  });
  assert.throws(
    () => readTool.prepareArguments?.({ path: "/tmp/a.txt", startLine: 4 }),
    /unknown parameter\(s\): startLine/,
  );

  const writeTool = createCompatWriteTool({
    state: makeState(true),
    baseCwd: "/base",
    createWriteToolDefinition: () => ({
      name: "write",
      label: "write",
      description: "Write files",
      parameters: {},
      execute: async () => ({ content: [] }),
    }),
  });
  assert.throws(
    () => writeTool.prepareArguments?.({ path: "a.txt", content: "hello", overwrite: true }),
    /unknown parameter\(s\): overwrite/,
  );
  assert.throws(
    () => writeTool.prepareArguments?.({ path: "a.txt", content: "hello", startLine: 2 }),
    /unknown parameter\(s\): startLine/,
  );

  const editTool = createCompatEditTool({
    state: makeState(true),
    baseCwd: "/base",
    createEditToolDefinition: () => ({
      name: "edit",
      label: "edit",
      description: "Edit files",
      parameters: {},
      prepareArguments: nativeEditPrepare,
      execute: async () => ({ content: [] }),
    }),
  });
  assert.throws(
    () =>
      editTool.prepareArguments?.({
        file_path: "a.txt",
        edits: [{ oldText: "x", newText: "y" }],
        replace_all: true,
      }),
    /unknown parameter\(s\): replace_all/,
  );
});

test("edit prepareArguments preserves pi-lens range and rejects unknown nested edit keys only when enabled", () => {
  const enabledSeen: unknown[] = [];
  const makeFactory = (seen: unknown[] | null): NativeToolDefinition => ({
    name: "edit",
    label: "Edit",
    description: "Edit files",
    parameters: {},
    prepareArguments: (args: unknown) => {
      if (seen) seen.push(args);
      return nativeEditPrepare(args);
    },
    execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
  });
  const enabled = createCompatEditTool({
    state: makeState(true),
    baseCwd: "/base",
    createEditToolDefinition: () => makeFactory(enabledSeen),
  });
  const range = {
    start: { line: 2, character: 1 },
    end: { line: 2, character: 4 },
  };

  const preparedRange = enabled.prepareArguments?.({
    path: "a.ts",
    edits: [{ oldText: "a", newText: "b", range }],
  });
  assert.deepEqual(preparedRange, { path: "a.ts", edits: [{ oldText: "a", newText: "b", range }] });
  assert.equal((preparedRange as { edits: Array<Record<string, unknown>> }).edits[0]!.range, range);

  const preparedAliasRange = enabled.prepareArguments?.({
    file_path: "a.ts",
    edits: [{ old_string: "a", new_string: "b", range }],
  });
  assert.deepEqual(preparedAliasRange, { path: "a.ts", edits: [{ oldText: "a", newText: "b", range }] });

  assert.throws(
    () =>
      enabled.prepareArguments?.({
        path: "a.ts",
        edits: [{ oldText: "a", newText: "b", replaceWith: "c" }],
      }),
    (error: unknown) => {
      if (!(error instanceof Error)) return false;
      assert.match(error.message, /unknown parameter\(s\) in edits\[0\]: replaceWith/);
      assert.match(error.message, /Expected keys: oldText, newText, range/);
      return true;
    },
  );

  assert.throws(
    () =>
      enabled.prepareArguments?.({
        path: "a.ts",
        edits: [
          { oldText: "a", newText: "b" },
          { oldTex: "c", newText: "d" },
        ],
      }),
    /unknown parameter\(s\) in edits\[1\]: oldTex/,
  );

  assert.throws(
    () =>
      enabled.prepareArguments?.({
        path: "a.ts",
        edits: JSON.stringify([{ oldText: "a", newText: "b", range, extra: true }]),
      }),
    /unknown parameter\(s\) in edits\[0\]: extra/,
  );

  const disabledSeen: unknown[] = [];
  const disabledInput = {
    path: "a.ts",
    edits: [{ oldText: "a", newText: "b", replaceWith: "c" }],
  };
  const disabled = createCompatEditTool({
    state: makeState(false),
    baseCwd: "/base",
    createEditToolDefinition: () => makeFactory(disabledSeen),
  });
  const disabledPrepared = disabled.prepareArguments?.(disabledInput);
  assert.strictEqual(disabledSeen[0], disabledInput);
  assert.deepEqual(disabledPrepared, disabledInput);
});

test("edit failure picks the closest match for the actual mismatched multi-edit item", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-file-tools-edit-multi-"));
  try {
    writeFileSync(
      join(dir, "multi.ts"),
      [
        'const first = "alpha exact line";',
        'const second = "beta target original";',
        'const third = "gamma unrelated line";',
      ].join("\n") + "\n",
    );
    const makeTool = (error: Error) =>
      createCompatEditTool({
        state: makeState(true),
        baseCwd: "/base",
        createEditToolDefinition: () => ({
          name: "edit",
          label: "edit",
          description: "Edit files",
          parameters: {},
          execute: async () => {
            throw error;
          },
        }),
      });
    const params = {
      path: "multi.ts",
      edits: [
        { oldText: 'const first = "alpha exact line";', newText: "x" },
        { oldText: 'const second = "beta target changed";', newText: "y" },
      ],
    };
    const mismatchError = new Error("Could not find the exact text in multi.ts.");
    await assert.rejects(
      makeTool(mismatchError).execute("edit-multi-detect", params, undefined, undefined, { cwd: dir }),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const withMatch = error as Error & { closestMatch?: { lineNumber: number; lineText: string } };
        assert.ok(withMatch.closestMatch);
        assert.equal(withMatch.closestMatch.lineNumber, 2);
        assert.equal(withMatch.closestMatch.lineText, 'const second = "beta target original";');
        assert.match(error.message, /Closest match near line 2: const second = "beta target original";/);
        return true;
      },
    );

    const indexedParams = {
      path: "multi.ts",
      edits: [
        { oldText: 'const missing = "zzzz qqqq vvvv";', newText: "x" },
        { oldText: 'const second = "beta target changed";', newText: "y" },
      ],
    };
    const indexedError = new Error("Failed to apply edit #2: Could not find the exact text.");
    await assert.rejects(
      makeTool(indexedError).execute("edit-multi-index", indexedParams, undefined, undefined, { cwd: dir }),
      (error: unknown) => {
        const withMatch = error as Error & { closestMatch?: { lineNumber: number; lineText: string } };
        assert.ok(withMatch.closestMatch);
        assert.equal(withMatch.closestMatch.lineNumber, 2);
        assert.equal(withMatch.closestMatch.lineText, 'const second = "beta target original";');
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("truncateMatchLine and formatCompactEditDiff stay surrogate-safe and code-point exact", () => {
  const emojiLine = `${"a".repeat(196)}😀${"b".repeat(20)}`;
  const match = findClosestLineMatch(`${emojiLine}\n`, emojiLine);
  assert.ok(match);
  assertWellFormedText(match.lineText);
  assert.equal(codePointLength(match.lineText), 200);
  assert.equal(match.lineText, `${"a".repeat(196)}😀...`);

  const singleLine = "😀".repeat(10);
  const hardLimited = formatCompactEditDiff(singleLine, 9);
  assertWellFormedText(hardLimited);
  assert.equal(codePointLength(hardLimited), 9);
  assert.equal(hardLimited, "😀".repeat(9));

  const noticed = formatCompactEditDiff("😀".repeat(30), 20);
  assertWellFormedText(noticed);
  assert.equal(codePointLength(noticed), 20);
  assert.match(noticed, /truncated/);
  assert.ok(noticed.endsWith("\n… (truncated)"));

  const mixedBoundary = formatCompactEditDiff(`${"a".repeat(5)}😀${"b".repeat(10)}`, 7);
  assertWellFormedText(mixedBoundary);
  assert.ok(codePointLength(mixedBoundary) <= 7);
});

test("non-object arguments report expected an object with the full expected parameter list", () => {
  for (const invalid of [null, [], "str", 42]) {
    assert.throws(
      () => normalizeArgsWithAliases(invalid, { path: ["file_path"] }, ["path"], ["path", "offset"], "read"),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        assert.match(error.message, /read: expected an object/);
        assert.match(error.message, /path \(required\)/);
        assert.match(error.message, /offset \(optional\)/);
        return true;
      },
    );
  }

  const editTool = createCompatEditTool({
    state: makeState(true),
    baseCwd: "/base",
    createEditToolDefinition: () => ({
      name: "edit",
      label: "edit",
      description: "Edit files",
      parameters: {},
      prepareArguments: nativeEditPrepare,
      execute: async () => ({ content: [] }),
    }),
  });
  for (const invalid of [null, [], "str"]) {
    assert.throws(
      () => editTool.prepareArguments?.(invalid),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        assert.match(error.message, /edit: expected an object/);
        assert.match(error.message, /path \(required\)/);
        assert.match(error.message, /oldText \(optional\)/);
        assert.match(error.message, /newText \(optional\)/);
        assert.match(error.message, /edits \(optional\)/);
        return true;
      },
    );
  }
});

test("readSampleText trims an incomplete UTF-8 tail at the 256KB boundary", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-file-tools-utf8-boundary-"));
  try {
    const maxSampleBytes = 256 * 1024;
    const targetStart = maxSampleBytes - 30;
    const paddingLine = "// padding line\n";
    const paddingLength = Buffer.byteLength(paddingLine, "utf8");
    const repeats = Math.floor(targetStart / paddingLength);
    const remainder = targetStart - repeats * paddingLength;
    const tail = remainder > 0 ? `${"x".repeat(remainder - 1)}\n` : "";
    const prefix = `${paddingLine.repeat(repeats)}${tail}`;
    assert.equal(Buffer.byteLength(prefix, "utf8"), targetStart);

    const targetLine = `const target = "${"😀".repeat(80)}";`;
    const content = `${prefix}${targetLine}\n`;
    const naiveBoundary = Buffer.from(content, "utf8").subarray(0, maxSampleBytes).toString("utf8");
    assert.equal(naiveBoundary.includes("\uFFFD"), true);
    writeFileSync(join(dir, "boundary.ts"), content);

    const mismatchError = new Error("Could not find the exact text in boundary.ts.");
    const tool = createCompatEditTool({
      state: makeState(true),
      baseCwd: "/base",
      createEditToolDefinition: () => ({
        name: "edit",
        label: "edit",
        description: "Edit files",
        parameters: {},
        execute: async () => {
          throw mismatchError;
        },
      }),
    });
    const needle = `const target = "${"😀".repeat(80)}x";`;
    const expectedLineNumber = repeats + (remainder > 0 ? 2 : 1);
    await assert.rejects(
      tool.execute(
        "edit-utf8-boundary",
        { path: "boundary.ts", edits: [{ oldText: needle, newText: "x" }] },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const withMatch = error as Error & { closestMatch?: { lineNumber: number; lineText: string } };
        const closest = withMatch.closestMatch;
        if (!closest) return false;
        assert.equal(closest.lineNumber, expectedLineNumber);
        assertWellFormedText(closest.lineText);
        assert.ok(closest.lineText.includes("😀"));
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit prepareArguments aggregates all top-level and nested edit issues in one error", () => {
  const enabledSeen: unknown[] = [];
  const makeFactory = (seen: unknown[]): NativeToolDefinition => ({
    name: "edit",
    label: "Edit",
    description: "Edit files",
    parameters: {},
    prepareArguments: (args: unknown) => {
      seen.push(args);
      return nativeEditPrepare(args);
    },
    execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
  });
  const tool = createCompatEditTool({
    state: makeState(true),
    baseCwd: "/base",
    createEditToolDefinition: () => makeFactory(enabledSeen),
  });

  assert.throws(
    () =>
      tool.prepareArguments?.({
        edits: [
          { oldText: "a", newText: "b", foo: 1 },
          { oldText: "c", newText: "d", bar: 2 },
          "not-an-object",
        ],
        extraTop: true,
      }),
    (error: unknown) => {
      if (!(error instanceof Error)) return false;
      const message = error.message;
      assert.match(message, /missing required parameter\(s\): path/);
      assert.match(message, /unknown parameter\(s\): extraTop/);
      assert.match(message, /unknown parameter\(s\) in edits\[0\]: foo/);
      assert.match(message, /unknown parameter\(s\) in edits\[1\]: bar/);
      assert.match(message, /edits\[2\] must be an object, received string/);
      assert.match(message, /Expected keys: oldText, newText, range/);
      assert.match(message, /path \(required\)/);
      assert.match(message, /oldText \(optional\)/);
      assert.match(message, /newText \(optional\)/);
      assert.match(message, /edits \(optional\)/);
      return true;
    },
  );

  const range = { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } };
  const valid = tool.prepareArguments?.({
    file_path: "a.ts",
    edits: [{ old_string: "a", new_string: "b", range }],
  });
  assert.deepEqual(valid, { path: "a.ts", edits: [{ oldText: "a", newText: "b", range }] });
  assert.strictEqual((valid as { edits: Array<Record<string, unknown>> }).edits[0]!.range, range);

  const disabledInput = {
    path: "a.ts",
    edits: [{ oldText: "a", newText: "b", replaceWith: "c" }],
  };
  const disabled = createCompatEditTool({
    state: makeState(false),
    baseCwd: "/base",
    createEditToolDefinition: () => ({
      name: "edit",
      label: "edit",
      description: "Edit files",
      parameters: {},
      execute: async () => ({ content: [] }),
    }),
  });
  assert.strictEqual(disabled.prepareArguments?.(disabledInput), disabledInput);
});

test("edit failure rechecks abort after sampling and rethrows the original error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-file-tools-edit-abort-sample-"));
  try {
    writeFileSync(join(dir, "sample.ts"), 'const greeting = "hello world";\n');
    const nativeError = new Error("Could not find the exact text in sample.ts.");
    const tool = createCompatEditTool({
      state: makeState(true),
      baseCwd: "/base",
      createEditToolDefinition: () => ({
        name: "edit",
        label: "edit",
        description: "Edit files",
        parameters: {},
        execute: async () => {
          throw nativeError;
        },
      }),
    });
    const controller = new AbortController();
    let abortedReads = 0;
    const signal = new Proxy(controller.signal, {
      get(target, prop) {
        if (prop === "aborted") {
          abortedReads++;
          if (abortedReads === 3) controller.abort();
        }
        return Reflect.get(target, prop, target);
      },
    });
    const params = {
      path: "sample.ts",
      edits: [{ oldText: "const greeting = 'hello there';", newText: "x" }],
    };
    await assert.rejects(
      tool.execute("edit-abort-after-sample", params, signal, undefined, { cwd: dir }),
      (error: unknown) => {
        assert.strictEqual(error, nativeError);
        assert.equal((error as { closestMatch?: unknown }).closestMatch, undefined);
        assert.equal(error instanceof Error && error.message.includes("Closest match"), false);
        return true;
      },
    );
    assert.equal(controller.signal.aborted, true);
    assert.ok(abortedReads >= 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edit prepareArguments rejects malformed JSON edits even when legacy oldText and newText are present", () => {
  const seen: unknown[] = [];
  const tool = createCompatEditTool({
    state: makeState(true),
    baseCwd: "/base",
    createEditToolDefinition: () => ({
      name: "edit",
      label: "Edit",
      description: "Edit files",
      parameters: {},
      prepareArguments: (args: unknown) => {
        seen.push(args);
        return nativeEditPrepare(args);
      },
      execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
    }),
  });

  assert.throws(
    () => tool.prepareArguments?.({ path: "a.txt", edits: "{not valid json", oldText: "a", newText: "b" }),
    (error: unknown) => {
      if (!(error instanceof Error)) return false;
      assert.match(error.message, /edits must be valid JSON array or edit object/);
      assert.match(error.message, /cannot combine edits with top-level oldText\/newText/);
      return true;
    },
  );
  assert.equal(seen.length, 0);

  assert.throws(
    () =>
      tool.prepareArguments?.({
        path: "a.txt",
        edits: [{ oldText: "a", newText: "b" }],
        oldText: "c",
        newText: "d",
      }),
    /cannot combine edits with top-level oldText\/newText/,
  );
  assert.equal(seen.length, 0);
});

test("edit prepareArguments aggregates nested edit required and type errors while accepting empty newText and range", () => {
  const tool = createCompatEditTool({
    state: makeState(true),
    baseCwd: "/base",
    createEditToolDefinition: () => ({
      name: "edit",
      label: "Edit",
      description: "Edit files",
      parameters: {},
      prepareArguments: nativeEditPrepare,
      execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
    }),
  });

  assert.throws(
    () =>
      tool.prepareArguments?.({
        path: "a.ts",
        edits: [
          { newText: "b" },
          { oldText: "a", newText: 42 },
          "not-an-object",
          { oldText: "a", newText: "b", mystery: 1 },
          { oldText: "", newText: "b" },
          { oldText: "a" },
        ],
      }),
    (error: unknown) => {
      if (!(error instanceof Error)) return false;
      const message = error.message;
      assert.match(message, /edits\[0\] missing required parameter\(s\): oldText/);
      assert.match(message, /edits\[1\]\.newText must be a string, received number/);
      assert.match(message, /edits\[2\] must be an object, received string/);
      assert.match(message, /unknown parameter\(s\) in edits\[3\]: mystery/);
      assert.match(message, /edits\[4\]\.oldText must not be empty/);
      assert.match(message, /edits\[5\] missing required parameter\(s\): newText/);
      return true;
    },
  );

  assert.throws(
    () => tool.prepareArguments?.({ path: "a.ts", edits: [] }),
    /edits must be a non-empty array or edit object/,
  );
  assert.throws(
    () => tool.prepareArguments?.({ path: "a.ts", edits: 42 }),
    /edits must be an array or edit object, received number/,
  );
  assert.throws(
    () => tool.prepareArguments?.({ path: "a.ts", edits: "42" }),
    /edits must be an array or edit object, received number/,
  );

  assert.throws(
    () => tool.prepareArguments?.({ path: "a.ts", oldText: 5 }),
    (error: unknown) => {
      if (!(error instanceof Error)) return false;
      assert.match(error.message, /oldText must be a string, received number/);
      assert.match(error.message, /missing required parameter\(s\): newText/);
      return true;
    },
  );

  const range = { start: { line: 2, character: 0 }, end: { line: 2, character: 4 } };
  const prepared = tool.prepareArguments?.({
    path: "a.ts",
    edits: [{ oldText: "remove me", newText: "", range }],
  });
  assert.deepEqual(prepared, { path: "a.ts", edits: [{ oldText: "remove me", newText: "", range }] });
  assert.strictEqual((prepared as { edits: Array<Record<string, unknown>> }).edits[0]!.range, range);
  assert.strictEqual((prepared as { edits: Array<Record<string, unknown>> }).edits[0]!.newText, "");
});

test("enabled read and write prepareArguments validate top-level argument types", () => {
  const readTool = createCompatReadTool({
    state: makeState(true),
    baseCwd: "/base",
    createReadToolDefinition: () => ({
      name: "read",
      label: "read",
      description: "Read files",
      parameters: {},
      execute: async () => ({ content: [] }),
    }),
  });
  assert.throws(() => readTool.prepareArguments?.({ path: 42 }), /path must be a string, received number/);
  assert.throws(
    () => readTool.prepareArguments?.({ path: "a.txt", offset: "2" }),
    /offset must be a number, received string/,
  );
  assert.throws(
    () => readTool.prepareArguments?.({ path: "a.txt", limit: "10" }),
    /limit must be a number, received string/,
  );

  const writeTool = createCompatWriteTool({
    state: makeState(true),
    baseCwd: "/base",
    createWriteToolDefinition: () => ({
      name: "write",
      label: "write",
      description: "Write files",
      parameters: {},
      execute: async () => ({ content: [] }),
    }),
  });
  assert.throws(
    () => writeTool.prepareArguments?.({ path: "a.txt", content: 42 }),
    /content must be a string, received number/,
  );
});

test("edit failure with truncated >256KB sample does not blame out-of-sample edits in multi-edit calls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-file-tools-edit-large-multi-"));
  try {
    const paddingLine = "// padding line ------------------------------------------------------------\n";
    const repeats = Math.ceil((300 * 1024) / Buffer.byteLength(paddingLine));
    const content = [
      'const alpha = "beta target original";',
      `${paddingLine.repeat(repeats)}const beyond = "far away unique needle";`,
      "",
    ].join("\n");
    assert.ok(Buffer.byteLength(content, "utf8") > 256 * 1024);
    writeFileSync(join(dir, "large-multi.ts"), content);

    const mismatchError = new Error("Could not find the exact text in large-multi.ts.");
    const tool = createCompatEditTool({
      state: makeState(true),
      baseCwd: "/base",
      createEditToolDefinition: () => ({
        name: "edit",
        label: "edit",
        description: "Edit files",
        parameters: {},
        execute: async () => {
          throw mismatchError;
        },
      }),
    });

    await assert.rejects(
      tool.execute(
        "edit-large-multi-unique-miss",
        {
          path: "large-multi.ts",
          edits: [
            { oldText: 'const alpha = "beta target original";', newText: "y" },
            { oldText: 'const alpha = "beta target changed";', newText: "x" },
          ],
        },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const withMatch = error as Error & { closestMatch?: { lineNumber: number; lineText: string } };
        assert.ok(withMatch.closestMatch);
        assert.equal(withMatch.closestMatch.lineNumber, 1);
        assert.equal(withMatch.closestMatch.lineText, 'const alpha = "beta target original";');
        assert.match(error.message, /first 256KB/);
        return true;
      },
    );

    await assert.rejects(
      tool.execute(
        "edit-large-multi-ambiguous",
        {
          path: "large-multi.ts",
          edits: [
            { oldText: 'const beyond = "far away unique needle";', newText: "y" },
            { oldText: 'const alpha = "beta target changed";', newText: "x" },
          ],
        },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        assert.strictEqual(error, mismatchError);
        assert.equal((error as { closestMatch?: unknown }).closestMatch, undefined);
        assert.equal((error as Error).message.includes("Closest match"), false);
        return true;
      },
    );

    await assert.rejects(
      tool.execute(
        "edit-large-multi-fallback",
        {
          path: "large-multi.ts",
          edits: [
            { oldText: 'const beyond = "far away unique needle";', newText: "y" },
            { oldText: "zzzz qqqq vvvv wwww", newText: "x" },
          ],
        },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        assert.strictEqual(error, mismatchError);
        assert.equal((error as { closestMatch?: unknown }).closestMatch, undefined);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("truncated >256KB multi-edit mismatch without index keeps the original error when edits are ambiguous", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-file-tools-edit-large-ambiguous-"));
  try {
    const paddingLine = "// padding line ------------------------------------------------------------\n";
    const repeats = Math.ceil((270 * 1024) / Buffer.byteLength(paddingLine));
    const content = `header=10\nalpha=42\n${paddingLine.repeat(repeats)}header=1\n`;
    assert.ok(Buffer.byteLength(content, "utf8") > 256 * 1024);
    const filePath = join(dir, "settings.conf");
    writeFileSync(filePath, content);
    const sample = content.slice(0, 256 * 1024);
    assert.equal(sample.includes("\nheader=1\n"), false);

    const makeTool = (error: Error) =>
      createCompatEditTool({
        state: makeState(true),
        baseCwd: "/base",
        createEditToolDefinition: () => ({
          name: "edit",
          label: "edit",
          description: "Edit files",
          parameters: {},
          execute: async () => {
            throw error;
          },
        }),
      });

    const unindexed = new Error("Could not find the exact text in settings.conf.");
    await assert.rejects(
      makeTool(unindexed).execute(
        "edit-large-ambiguous-unindexed",
        {
          path: "settings.conf",
          edits: [
            { oldText: "header=1", newText: "header=2" },
            { oldText: "alpha=43", newText: "alpha=44" },
          ],
        },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        assert.strictEqual(error, unindexed);
        assert.equal((error as { closestMatch?: unknown }).closestMatch, undefined);
        assert.equal((error as Error).message.includes("Closest match"), false);
        assert.equal((error as Error).message.includes("header=10"), false);
        assert.equal((error as Error).message.includes("line 1"), false);
        return true;
      },
    );

    const indexed = new Error("Failed to apply edits[1]: Could not find the exact text in settings.conf.");
    await assert.rejects(
      makeTool(indexed).execute(
        "edit-large-ambiguous-indexed",
        {
          path: "settings.conf",
          edits: [
            { oldText: "header=1", newText: "header=2" },
            { oldText: "alpha=43", newText: "alpha=44" },
          ],
        },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const withMatch = error as Error & { closestMatch?: { lineNumber: number; lineText: string } };
        assert.ok(withMatch.closestMatch);
        assert.equal(withMatch.closestMatch.lineNumber, 2);
        assert.equal(withMatch.closestMatch.lineText, "alpha=42");
        assert.match(error.message, /first 256KB/);
        assert.equal(error.message.includes("header=10"), false);
        return true;
      },
    );

    const uniqueMiss = new Error("Could not find the exact text in settings.conf.");
    await assert.rejects(
      makeTool(uniqueMiss).execute(
        "edit-large-ambiguous-unique-miss",
        {
          path: "settings.conf",
          edits: [
            { oldText: "alpha=42", newText: "alpha=45" },
            { oldText: "alpha=43", newText: "alpha=44" },
          ],
        },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const withMatch = error as Error & { closestMatch?: { lineNumber: number; lineText: string } };
        assert.ok(withMatch.closestMatch);
        assert.equal(withMatch.closestMatch.lineNumber, 2);
        assert.equal(withMatch.closestMatch.lineText, "alpha=42");
        assert.match(error.message, /first 256KB/);
        return true;
      },
    );

    const singleEdit = new Error("Could not find the exact text in settings.conf.");
    await assert.rejects(
      makeTool(singleEdit).execute(
        "edit-large-single-edit",
        { path: "settings.conf", edits: [{ oldText: "alpha=43", newText: "alpha=44" }] },
        undefined,
        undefined,
        { cwd: dir },
      ),
      (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const withMatch = error as Error & { closestMatch?: { lineNumber: number; lineText: string } };
        assert.ok(withMatch.closestMatch);
        assert.equal(withMatch.closestMatch.lineNumber, 2);
        assert.equal(withMatch.closestMatch.lineText, "alpha=42");
        assert.match(error.message, /first 256KB/);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
