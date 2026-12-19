// @ts-expect-error Host-provided module resolved by the Pi extension loader.
import { createBashToolDefinition, createEditToolDefinition, createReadToolDefinition, createWriteToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
// @ts-expect-error Host-provided module resolved by the Pi extension loader.
import { Type } from "typebox";

// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { createCompatBashTool } from "./bash-engine.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { createCompatEditTool, createCompatReadTool, createCompatWriteTool } from "./file-tools.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
import { createCompatRuntimeState, loadCompatConfig, registerStateAndPromptHooks } from "./state-prompt.ts";

// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export * from "./types.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { codePointBigrams, codePointLength, collapseCarriageReturns, countLines, errorCode, errorMessage, isPositiveInteger, isRecord, sliceCodePoints, trimIncompleteUtf8End, trimIncompleteUtf8Start, truncateCodePointsEnd, truncateOutputHeadTail, truncateOutputTailOnly, type TailTruncationOptions, type TextTruncationOutput } from "./text-utils.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { checkRecordedProcessAlive, isLiveProcState, parseProcStatText, parseSigintIgnoredMask, readProcStatStrict, readSigintIgnored, scanProcessGroup, signalGroupVerified, snapshotGroupIdentity, terminateForegroundKeepBackground, terminateGroupVerified, verifyGroupIdentity, type ForegroundKeepBackgroundResult, type ProcMemberInfo, type ProcScanOutcome, type ProcessAliveState, type ProcessControlOps, type ProcessIdentityState, type RecordedGroupIdentity, type SignalVerifiedResult, type TerminateGroupResult } from "./process-control.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { FULL_LOG_SUFFIX, LEASE_SCHEMA_VERSION, LEASE_SUFFIX, OWN_LOG_PREFIX, RUN_LOG_SUFFIX, SUBDIR_NAME, ensurePrivateOutputDir, evaluateLeaseFile, isOwnFullLogFileName, isOwnLeaseFileName, isOwnLogFileName, leasePathFor, pruneOutputLogs, publishFullLogWithLease, safeUnlinkOwnFile, unlinkOwnFileChecked, writeLeaseAtomic, type LeaseStatus, type OutputDirResolution, type OutputLogLease, type PruneOutputOptions, type PruneResult, type PublishFullLogResult, type UnlinkOwnFileResult } from "./output-lease.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { COMPAT_INSTRUCTIONS, HARNESS_GUIDELINES_SECTION, HARNESS_TOOLS_SECTION, applyCompatSystemPrompt, createCompatRuntimeState, createProcessTracker, loadCompatConfig, registerStateAndPromptHooks, type BeforeAgentStartEventLike, type CompatCommandContextLike, type CompatExtensionApi, type CompatSessionManagerLike, type CompatStateController, type CompatUiLike, type LeaseCleanupIssue, type ProcessTracker, type ProcessTrackerOps, type SystemPromptOptionsLike } from "./state-prompt.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { createCompatBashTool, detectTruncationStrategy, prepareBashArguments, readBoundedFileText, type BoundedReadResult, type CompatBashToolDeps, type OutputLogLimits, type PreparedBashArgs, type ToolDefinition } from "./bash-engine.ts";
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
export { createCompatEditTool, createCompatReadTool, createCompatWriteTool, findClosestLineMatch, formatCompactEditDiff, normalizeArgsWithAliases, type ClosestLineMatch, type CompatFileToolsOptions, type NativeToolContent, type NativeToolContext, type NativeToolDefinition, type NativeToolFactory, type NativeToolResult } from "./file-tools.ts";

export default function piOppiCompat(pi: ExtensionAPI): void {
  const config = loadCompatConfig();
  const state = registerStateAndPromptHooks(pi as any, createCompatRuntimeState(config));
  const baseCwd = process.cwd();

  pi.registerTool(
    createCompatBashTool({
      state,
      baseCwd,
      nativeFactory: (cwd: string) => createBashToolDefinition(cwd),
      Type,
    }) as any,
  );
  pi.registerTool(createCompatReadTool({ state, baseCwd, createReadToolDefinition }) as any);
  pi.registerTool(createCompatEditTool({ state, baseCwd, createEditToolDefinition }) as any);
  pi.registerTool(createCompatWriteTool({ state, baseCwd, createWriteToolDefinition }) as any);
}
