import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// @ts-expect-error Build script is plain ESM without a declaration file.
import { DEFAULT_MODULE_ORDER, GENERATED_HEADER, buildSingleFileSource } from "../scripts/build-single-file.mjs";

// @ts-expect-error Node types are provided by the runtime.
const SCRIPT_PATH = fileURLToPath(new URL("../scripts/build-single-file.mjs", import.meta.url));

function createFixture(t: TestContext, files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-build-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(dir, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
  return dir;
}

test("merges, sorts, dedupes external imports deterministically under 140 columns", (t: TestContext) => {
  const dir = createFixture(t, {
    "src/types.ts": [
      "export interface SharedThing { name: string }",
      'export const SHARED_VALUE = 1;',
      "",
    ].join("\n"),
    "src/a.ts": [
      'import * as fs from "node:fs";',
      "import {",
      "  chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,",
      "  type Stats,",
      '} from "node:fs";',
      'import { join } from "node:path";',
      'import { Type } from "typebox";',
      'import { createReadToolDefinition, createEditToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";',
      'import type { ExtensionAPI as HostApi } from "@earendil-works/pi-coding-agent";',
      'import { readFileSync as readAgain } from "node:fs";',
      'import type { Stats as StatsAlias } from "node:fs";',
      'import type { Stats as NodeStats } from "node:fs";',
      'import { SHARED_VALUE, type SharedThing } from "./types.ts";',
      "export const aValue = SHARED_VALUE + 1;",
      "",
    ].join("\n"),
    "src/b.ts": [
      'import { readFileSync, statSync, type Stats } from "node:fs";',
      'import { Type } from "typebox";',
      'import type { Type } from "typebox";',
      'import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";',
      'import { SHARED_VALUE as sharedAlias } from "./types.ts";',
      "export const bValue = sharedAlias;",
      "",
    ].join("\n"),
  });

  const moduleOrder = ["src/types.ts", "src/a.ts", "src/b.ts"];
  const first = buildSingleFileSource({ rootDir: dir, moduleOrder });
  const second = buildSingleFileSource({ rootDir: dir, moduleOrder });

  assert.ok(first.startsWith(`${GENERATED_HEADER}\n`));
  assert.ok(first.endsWith("\n"));
  assert.ok(!first.endsWith("\n\n"));
  assert.ok(Buffer.from(first).equals(Buffer.from(second)));

  const firstImportIndex = first.indexOf('from "@earendil-works/pi-coding-agent"');
  const nodeFsIndex = first.indexOf('from "node:fs"');
  const nodePathIndex = first.indexOf('from "node:path"');
  const typeboxIndex = first.indexOf('from "typebox"');
  assert.ok(firstImportIndex >= 0 && firstImportIndex < nodeFsIndex);
  assert.ok(nodeFsIndex < nodePathIndex && nodePathIndex < typeboxIndex);

  assert.match(first, /import \* as fs from "node:fs";/);
  assert.match(first, /import \{ Type \} from "typebox";/);
  assert.doesNotMatch(first, /import type \{ Type \}/);

  const importSection = first.slice(0, first.indexOf("// --- src/types.ts ---"));
  assert.match(importSection, /import \{\n  /);
  assert.equal((importSection.match(/readFileSync as readAgain/g) ?? []).length, 1);
  assert.equal((importSection.match(/^  readFileSync,$/gm) ?? []).length, 1);
  assert.equal((importSection.match(/^  type Stats,$/gm) ?? []).length, 1);
  assert.equal((importSection.match(/createReadToolDefinition/g) ?? []).length, 1);
  assert.equal((importSection.match(/ExtensionAPI/g) ?? []).length, 2);

  assert.doesNotMatch(first, /from\s*["']\.\.?\//);
  assert.match(first, /\/\/ --- src\/a\.ts ---/);
  assert.match(first, /\/\/ --- src\/b\.ts ---/);

  for (const line of first.split("\n")) {
    assert.ok(line.length <= 140, `line exceeds 140 columns: ${line}`);
  }
});

test("strips relative imports and re-exports and emits a Node-executable single file", async (t: TestContext) => {
  const dir = createFixture(t, {
    "src/types.ts": [
      "export type Greeting = string;",
      'export const BASE = "hello";',
      "export interface Config { name: string }",
      "",
    ].join("\n"),
    "src/utils.ts": [
      'import { BASE, type Greeting } from "./types.ts";',
      'import { BASE as baseAlias } from "./types.ts";',
      'export function greet(name: string): Greeting { return baseAlias + ":" + name; }',
      "export const utilityValue = 42;",
      "",
    ].join("\n"),
    "src/reexport.ts": [
      'export { greet, type Greeting } from "./utils.ts";',
      'export { greet as hello } from "./utils.ts";',
      'export type { Config } from "./types.ts";',
      'export type { Config as RenamedConfig } from "./types.ts";',
      "",
    ].join("\n"),
    "src/index.ts": [
      'import { greet } from "./utils.ts";',
      'import { hello } from "./reexport.ts";',
      'import { join } from "node:path";',
      "export default function main(name: string): string { return join(greet(name), hello(name)); }",
      'export const namedExport = greet("world");',
      "",
    ].join("\n"),
  });

  const moduleOrder = ["src/types.ts", "src/utils.ts", "src/reexport.ts", "src/index.ts"];
  const source = buildSingleFileSource({ rootDir: dir, moduleOrder });

  assert.doesNotMatch(source, /^(?:import|export)\b[^;]*?\bfrom\s*["']\.\.?\//m);
  assert.match(source, /const baseAlias = BASE;/);
  assert.match(source, /const hello = greet;/);
  assert.match(source, /export \{ greet as hello \};/);
  assert.match(source, /import \{ join \} from "node:path";/);

  const outputPath = join(dir, "bundle.ts");
  writeFileSync(outputPath, source, "utf8");
  const imported = await import(pathToFileURL(outputPath).href);

  assert.equal(typeof imported.default, "function");
  assert.equal(imported.default("hi"), "hello:hi/hello:hi");
  assert.equal(imported.namedExport, "hello:world");
  assert.equal(imported.utilityValue, 42);
  assert.equal(imported.BASE, "hello");
  assert.equal(imported.hello("x"), "hello:x");
  assert.equal(imported.greet("x"), "hello:x");
});

test("rejects disallowed external imports, duplicate declarations, and residual relative imports", (t: TestContext) => {
  const dir = createFixture(t, {
    "src/lodash.ts": ['import { chunk } from "lodash";', "export const chunked = chunk;", ""].join("\n"),
  });
  assert.throws(
    () => buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/lodash.ts"] }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /Disallowed external import/);
      assert.match(message, /lodash/);
      return true;
    },
  );

  writeFileSync(join(dir, "src/a.ts"), "export function helper() { return 1; }\n", "utf8");
  writeFileSync(
    join(dir, "src/b.ts"),
    "function helper() { return 2; }\nexport const value = helper();\n",
    "utf8",
  );
  assert.throws(
    () => buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/a.ts", "src/b.ts"] }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /Duplicate top-level declaration/);
      assert.match(message, /helper/);
      assert.match(message, /src\/a\.ts/);
      assert.match(message, /src\/b\.ts/);
      return true;
    },
  );

  writeFileSync(
    join(dir, "src/c.ts"),
    'export const before = 1;\nimport { helper } from "./a.ts";\nexport const after = helper();\n',
    "utf8",
  );
  assert.throws(
    () => buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/c.ts"] }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /Residual relative import/);
      assert.match(message, /\.\/a\.ts/);
      return true;
    },
  );
});

test("preserves strings, template literals, and comments that look like import or export statements", (t: TestContext) => {
  const dir = createFixture(t, {
    "src/types.ts": "export const BASE = 1;\n",
    "src/doc.ts": [
      "/*",
      'import bogus from "lodash";',
      "export const dup = 1;",
      "*/",
      "export const templateText = `",
      'import foo from "./fake.ts";',
      "export const dup = 1;",
      'const nested = `${BASE ? `import nested from "lodash";` : "export const dup = 2;"}`;',
      "`;",
      'const quoted = "import quoted from \\"./fake.ts\\"; export const dup = 3;";',
      '// import commented from "lodash";',
      "export const afterDoc = templateText.length + quoted.length;",
      "",
    ].join("\n"),
    "src/consumer.ts": [
      'import { afterDoc, templateText } from "./doc.ts";',
      'import { BASE } from "./types.ts";',
      "export const summary = templateText + afterDoc + BASE;",
      "",
    ].join("\n"),
  });

  const source = buildSingleFileSource({
    rootDir: dir,
    moduleOrder: ["src/types.ts", "src/doc.ts", "src/consumer.ts"],
  });

  assert.ok(source.includes('import bogus from "lodash";'));
  assert.ok(source.includes('import foo from "./fake.ts";'));
  assert.ok(source.includes("export const dup = 1;"));
  assert.ok(source.includes('import nested from "lodash";'));
  assert.ok(source.includes('import quoted from \\"./fake.ts\\";'));
  assert.ok(source.includes('// import commented from "lodash";'));
  assert.match(source, /export const afterDoc = templateText\.length \+ quoted\.length;/);
  assert.match(source, /export const summary = templateText \+ afterDoc \+ BASE;/);
  assert.ok(!source.includes('from "./doc.ts"'));
});

test("detects top-level duplicates in destructuring, multi-variable, declare, class, and type forms", (t: TestContext) => {
  const dir = createFixture(t, { "src/a.ts": "", "src/b.ts": "" });
  const cases = [
    {
      first: "export const { sharedA, orig: sharedB } = { sharedA: 1, orig: 2 };\n",
      second: "export const sharedA = 3;\n",
      name: "sharedA",
    },
    {
      first: "export const { sharedA, orig: sharedB } = { sharedA: 1, orig: 2 };\n",
      second: "const sharedB = 4;\n",
      name: "sharedB",
    },
    {
      first: "export const {\n  first,\n  nested: [deepName],\n} = { first: 1, nested: [2] };\n",
      second: "export const deepName = 5;\n",
      name: "deepName",
    },
    {
      first: "const a = 1, dupVar = 2;\n",
      second: "export const dupVar = 3;\n",
      name: "dupVar",
    },
    {
      first: "abstract class DupCls {}\n",
      second: "export interface DupCls { value: number }\n",
      name: "DupCls",
    },
    {
      first: 'export declare const declaredValue: string;\n',
      second: 'export const declaredValue = "x";\n',
      name: "declaredValue",
    },
    {
      first: "export async function asyncDup(): Promise<void> {}\n",
      second: "function asyncDup(): void {}\n",
      name: "asyncDup",
    },
    {
      first: "export type DuplicateType = { value: number };\n",
      second: "export type DuplicateType = string;\n",
      name: "DuplicateType",
    },
  ];

  for (const testCase of cases) {
    writeFileSync(join(dir, "src/a.ts"), testCase.first, "utf8");
    writeFileSync(join(dir, "src/b.ts"), testCase.second, "utf8");
    assert.throws(
      () => buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/a.ts", "src/b.ts"] }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /Duplicate top-level declaration/);
        assert.ok(message.includes(testCase.name), `expected duplicate ${testCase.name} in: ${message}`);
        assert.match(message, /src\/a\.ts/);
        assert.match(message, /src\/b\.ts/);
        return true;
      },
    );
  }

  writeFileSync(join(dir, "src/a.ts"), "export const { orig: boundName } = { orig: 1 };\n", "utf8");
  writeFileSync(join(dir, "src/b.ts"), "export const orig = 2;\n", "utf8");
  const propertyKeySource = buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/a.ts", "src/b.ts"] });
  assert.ok(propertyKeySource.includes("const { orig: boundName } = { orig: 1 };"));
  assert.ok(propertyKeySource.includes("export const orig = 2;"));

  writeFileSync(
    join(dir, "src/a.ts"),
    "export function localA() { const localOnly = 1; return localOnly; }\n",
    "utf8",
  );
  writeFileSync(
    join(dir, "src/b.ts"),
    "export function localB() { const localOnly = 2; return localOnly; }\n",
    "utf8",
  );
  const localScopes = buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/a.ts", "src/b.ts"] });
  assert.ok(localScopes.includes("export function localA()"));
  assert.ok(localScopes.includes("export function localB()"));
});

test("tracks regex literals after control-flow parentheses without corrupting brace depth", (t: TestContext) => {
  const dir = createFixture(t, {
    "src/a.ts": [
      "export function scanRegex(cond: boolean, flag: boolean, s: string): string {",
      "  let i = 0;",
      "  if (cond) /foo{bar/.test(s);",
      "  while (flag) /a}b/.test(s);",
      "  for (;i<1;i++) /[{]/.test(s);",
      "  if (flag) /[\"'`{}]\\//.test(s);",
      "  return s;",
      "}",
      "export const dup = 1;",
      "",
    ].join("\n"),
    "src/b.ts": "export const dup = 2;\n",
  });

  assert.throws(
    () => buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/a.ts", "src/b.ts"] }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /Duplicate top-level declaration/);
      assert.match(message, /- dup:/);
      assert.match(message, /src\/a\.ts/);
      assert.match(message, /src\/b\.ts/);
      return true;
    },
  );
});

test("keeps slash after ordinary parenthesized expressions as division", (t: TestContext) => {
  const dir = createFixture(t, {
    "src/a.ts": [
      "const a = 8;",
      "const b = 4;",
      "const c = 6;",
      "const d = 2;",
      "const x = (a + b) / 2;",
      "const y = (c + d) / 2;",
      "export const afterDivision = x + y;",
      "",
    ].join("\n"),
    "src/b.ts": "export const y = 5;\nexport const afterDivision = 6;\n",
  });

  assert.throws(
    () => buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/a.ts", "src/b.ts"] }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /Duplicate top-level declaration/);
      assert.match(message, /- y:/);
      assert.match(message, /- afterDivision:/);
      return true;
    },
  );

  writeFileSync(join(dir, "src/b.ts"), "export const unrelated = 1;\n", "utf8");
  const source = buildSingleFileSource({ rootDir: dir, moduleOrder: ["src/a.ts", "src/b.ts"] });
  assert.ok(source.includes("const x = (a + b) / 2;"));
  assert.ok(source.includes("const y = (c + d) / 2;"));
  assert.ok(source.includes("export const afterDivision = x + y;"));
});

test("CLI --out writes, --check accepts identical bytes, and reports the first differing line", (t: TestContext) => {
  const files: Record<string, string> = {};
  const names: Record<string, string> = {
    "src/types.ts": "TYPES_VALUE",
    "src/text-utils.ts": "TEXT_UTILS_VALUE",
    "src/process-control.ts": "PROCESS_CONTROL_VALUE",
    "src/output-lease.ts": "OUTPUT_LEASE_VALUE",
    "src/state-prompt.ts": "STATE_PROMPT_VALUE",
    "src/bash-engine.ts": "BASH_ENGINE_VALUE",
    "src/file-tools.ts": "FILE_TOOLS_VALUE",
    "src/index.ts": "INDEX_VALUE",
  };
  for (const [modulePath, symbolName] of Object.entries(names)) {
    files[modulePath] = `export const ${symbolName} = "${symbolName}";\n`;
  }
  files["src/index.ts"] = [
    'import { TYPES_VALUE } from "./types.ts";',
    "export default function piOppiCompat(): string { return TYPES_VALUE; }",
    "export const INDEX_VALUE = 1;",
    "",
  ].join("\n");

  const dir = createFixture(t, files);
  const outPath = join(dir, "dist", "bundle.ts");
  const expected = buildSingleFileSource({ rootDir: dir, moduleOrder: DEFAULT_MODULE_ORDER });

  const writeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "--root", dir, "--out", outPath],
    { encoding: "utf8" },
  );
  assert.equal(writeResult.status, 0, writeResult.stderr);
  assert.ok(existsSync(outPath));
  assert.equal(readFileSync(outPath, "utf8"), expected);
  assert.ok(!existsSync(join(dir, "extension/pi-oppi-compat.ts")));

  const checkOk = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "--root", dir, "--check", "--out", outPath],
    { encoding: "utf8" },
  );
  assert.equal(checkOk.status, 0, checkOk.stderr);
  assert.match(checkOk.stdout, /\bOK\b/);

  const originalLines: string[] = String(readFileSync(outPath, "utf8")).split("\n");
  const targetIndex = originalLines.findIndex((line: string) => line.includes("piOppiCompat"));
  assert.ok(targetIndex >= 0);
  const targetLine = originalLines[targetIndex];
  if (targetLine === undefined) throw new Error("Expected a generated line containing piOppiCompat.");
  const modifiedLines = [...originalLines];
  modifiedLines[targetIndex] = targetLine.replace("function", "functioN");
  writeFileSync(outPath, modifiedLines.join("\n"), "utf8");

  const checkDiff = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "--root", dir, "--check", "--out", outPath],
    { encoding: "utf8" },
  );
  assert.equal(checkDiff.status, 1);
  const diffOutput = `${checkDiff.stdout}${checkDiff.stderr}`;
  assert.match(diffOutput, /Mismatch/i);
  assert.match(diffOutput, new RegExp(`line\\s+${targetIndex + 1}\\b`, "i"));

  const missingCheck = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "--root", dir, "--check", "--out", join(dir, "missing.ts")],
    { encoding: "utf8" },
  );
  assert.equal(missingCheck.status, 1);
  assert.match(`${missingCheck.stdout}${missingCheck.stderr}`, /Missing target file/i);
});
