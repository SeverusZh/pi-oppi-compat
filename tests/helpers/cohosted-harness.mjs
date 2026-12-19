import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, entry, piLensEntry, resultPath] = process.argv.slice(2);
const pi = await import(process.env.HARNESS_PI_INDEX);
const { createAssistantMessageEventStream, fauxAssistantMessage, fauxToolCall } = await import(process.env.HARNESS_PI_AI_INDEX);

const work = join(dir, "work");
const home = join(dir, "home");
const agentDir = join(dir, "agent");
const sessions = join(dir, "sessions");
for (const path of [work, home, agentDir, sessions]) mkdirSync(path, { recursive: true });
const lines = Array.from({ length: 100 }, (_, index) => `export const value${String(index + 1).padStart(3, "0")} = ${index + 1};`);
writeFileSync(join(work, "lines.ts"), lines.join("\n") + "\n");
writeFileSync(join(work, "unread.ts"), lines.join("\n") + "\n");
writeFileSync(
  join(agentDir, "models.json"),
  JSON.stringify({
    providers: {
      faux: {
        api: "faux",
        baseUrl: "http://127.0.0.1:9",
        apiKey: "test-key",
        models: [{ id: "faux-1", name: "Faux", api: "faux" }],
      },
    },
  }),
);
process.chdir(work);

const result = { fatal: null };
try {
  const flags = new Map(
    [
      "no-lsp",
      "no-opengrep",
      "no-ast-grep",
      "no-zizmor",
      "no-typos",
      "no-tests",
      "no-autoformat",
      "no-autofix",
      "no-lens-context",
      "no-knip",
      "no-jscpd",
      "no-madge",
      "no-gitleaks",
      "no-govulncheck",
      "no-dead-code",
      "no-complexity",
    ].map((name) => [name, true]),
  );
  const services = await pi.createAgentSessionServices({
    cwd: work,
    agentDir,
    extensionFlagValues: flags,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      additionalExtensionPaths: [piLensEntry, entry],
    },
  });
  result.diagnostics = services.diagnostics;
  result.extensionLoadErrors = services.resourceLoader.getExtensions().errors;
  result.extensionPaths = services.resourceLoader.getExtensions().extensions.map((ext) => ext.path);
  result.modelAvailable = Boolean(services.modelRuntime.getModel("faux", "faux-1"));
  const model = services.modelRuntime.getModel("faux", "faux-1");
  const created = await pi.createAgentSessionFromServices({
    services,
    sessionManager: pi.SessionManager.create(work, sessions),
    model,
  });
  const session = created.session;
  const bindErrors = [];
  await session.bindExtensions({ onError: (error) => bindErrors.push(error) });
  result.bindErrors = bindErrors;

  const script = [
    fauxAssistantMessage([fauxToolCall("bash", { command: "cat lines.ts" }, { id: "call-bash-cat" })], { stopReason: "toolUse" }),
    fauxAssistantMessage(
      [
        fauxToolCall(
          "edit",
          {
            path: "lines.ts",
            edits: [{ oldText: lines[87], newText: "export const value088 = 8888;", range: { start: { line: 88 }, end: { line: 88 } } }],
          },
          { id: "call-edit-boundary" },
        ),
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      [fauxToolCall("edit", { path: "unread.ts", edits: [{ oldText: lines[49], newText: "export const value050 = 5555;" }] }, { id: "call-edit-unread" })],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      [fauxToolCall("edit", { path: "lines.ts", edits: [{ oldText: lines[91], newText: "export const value092 = 9292;" }] }, { id: "call-edit-first-shown" })],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      [fauxToolCall("edit", { path: "lines.ts", edits: [{ oldText: lines[99], newText: "export const value100 = 1000;" }] }, { id: "call-edit-tail" })],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("COHOSTED_DONE"),
  ];
  let step = 0;
  session.agent.streamFunction = async () => {
    const message = script[step++] ?? fauxAssistantMessage("COHOSTED_DONE");
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
    return stream;
  };
  await session.prompt("exercise cohosted pi-lens read guard");

  const messages = session.messages;
  const toolResults = messages.filter((message) => message.role === "toolResult");
  const text = (message) => (message?.content ?? []).map((block) => block?.text ?? "").join("");
  const pick = (toolName, index) => toolResults.filter((message) => message.toolName === toolName)[index];
  const bashResult = pick("bash", 0);
  const boundaryEdit = pick("edit", 0);
  const unreadEdit = pick("edit", 1);
  const firstShownEdit = pick("edit", 2);
  const tailEdit = pick("edit", 3);
  const fullPath = bashResult?.details?.fullOutputPath;
  result.bash = {
    isError: bashResult?.isError ?? false,
    text: text(bashResult),
    truncation: bashResult?.details?.truncation
      ? {
          content: bashResult.details.truncation.content,
          truncated: bashResult.details.truncation.truncated,
          truncatedBy: bashResult.details.truncation.truncatedBy,
          totalLines: bashResult.details.truncation.totalLines,
          outputLines: bashResult.details.truncation.outputLines,
          lastLinePartial: bashResult.details.truncation.lastLinePartial,
          firstLineExceedsLimit: bashResult.details.truncation.firstLineExceedsLimit,
        }
      : null,
    fullOutputPath: fullPath,
    fullOutputExists: typeof fullPath === "string" && existsSync(fullPath),
    fullOutputSize: typeof fullPath === "string" && existsSync(fullPath) ? statSync(fullPath).size : 0,
    fullOutputLines: typeof fullPath === "string" && existsSync(fullPath) ? readFileSync(fullPath, "utf8").replace(/\n$/, "").split("\n").length : 0,
  };
  result.boundaryEdit = { isError: boundaryEdit?.isError ?? false, text: text(boundaryEdit), details: boundaryEdit?.details ?? null };
  result.unreadEdit = { isError: unreadEdit?.isError ?? false, text: text(unreadEdit), details: unreadEdit?.details ?? null };
  result.firstShownEdit = {
    isError: firstShownEdit?.isError ?? false,
    text: text(firstShownEdit),
    hasDiff: typeof firstShownEdit?.details?.diff === "string",
    hasPatch: typeof firstShownEdit?.details?.patch === "string",
    firstChangedLine: firstShownEdit?.details?.firstChangedLine,
  };
  result.tailEdit = {
    isError: tailEdit?.isError ?? false,
    text: text(tailEdit),
    hasDiff: typeof tailEdit?.details?.diff === "string",
    firstChangedLine: tailEdit?.details?.firstChangedLine,
  };
  const finalLines = readFileSync(join(work, "lines.ts"), "utf8");
  result.files = {
    blockedBoundaryApplied: finalLines.includes("value088 = 8888"),
    firstShownApplied: finalLines.includes("value092 = 9292"),
    tailApplied: finalLines.includes("value100 = 1000"),
    unreadApplied: readFileSync(join(work, "unread.ts"), "utf8").includes("value050 = 5555"),
  };
  const logsDir = process.env.PI_LENS_HOME ?? join(home, ".pi-lens");
  const readGuardLog = join(logsDir, "read-guard.log");
  if (existsSync(readGuardLog)) {
    result.readGuardLog = readFileSync(readGuardLog, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        try {
          const entry = JSON.parse(line);
          return {
            event: entry.event,
            filePath: entry.filePath,
            verdictAction: entry.metadata?.verdictAction,
            reasonKind: entry.metadata?.reasonKind,
            reads: entry.metadata?.reads,
            touchedLines: entry.metadata?.touchedLines,
          };
        } catch {
          return { raw: line };
        }
      });
  }
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "shutdown" });
  session.dispose();
} catch (error) {
  result.fatal = error instanceof Error ? { message: error.message, stack: error.stack } : String(error);
}
writeFileSync(resultPath, JSON.stringify(result, null, 2));
process.exit(result.fatal ? 1 : 0);
