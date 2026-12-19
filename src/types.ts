/**
 * Shared contracts for pi-oppi-compat.
 *
 * This module is intentionally dependency-free and contains only erasable
 * TypeScript syntax so Node can execute tests directly with type stripping.
 */

export type CompatMode = "on" | "off";

export type PromptMode = "compat" | "minimal";

export type TruncationStrategy = "head-tail" | "tail-only";

export type ProcessSignal = "SIGINT" | "SIGTERM" | "SIGHUP" | "SIGKILL";

export interface CompatConfig {
  /** Bash command timeout in seconds. Default: 300. */
  readonly bashTimeoutSec: number;
  /** Maximum characters returned to the model before truncation. Default: 12000. */
  readonly maxOutputChars: number;
  /** Private directory for bash output and logs. Default: <home>/.local/state/pi-oppi-compat/output. */
  readonly outputDir: string;
  /** Characters of file context included around edits. Default: 1200. */
  readonly editSnippetChars: number;
  /** Initial enabled state when no branch state exists yet. Default: true. */
  readonly defaultEnabled: boolean;
  /** Initial system prompt mode when no branch state exists yet. Default: "compat". */
  readonly promptMode: PromptMode;
  /** Maximum retained log files in outputDir. Default: 20. */
  readonly maxLogFiles: number;
  /** Maximum total bytes retained across log files. Default: 5 MiB. */
  readonly maxLogBytes: number;
  /** Maximum age of retained log files in days. Default: 14. */
  readonly maxLogAgeDays: number;
}

export const BRANCH_STATE_SCHEMA_VERSION = 1 as const;

export const BRANCH_STATE_ENTRY_TYPE = "pi-oppi-compat:branch-state";

export const PROMPT_SECTION_ID = "pi-oppi-compat";

export const GUIDELINES_SECTION_KEY = "pi_oppi_compat_guidelines";

export const TOOLS_SECTION_KEY = "pi_oppi_compat_tools";

export const DEFAULT_TRUNCATION_STRATEGY: TruncationStrategy = "head-tail";

export const COMPAT_ENV_KEYS = {
  bashTimeoutSec: "PI_OPPI_BASH_TIMEOUT_SEC",
  maxOutputChars: "PI_OPPI_MAX_OUTPUT_CHARS",
  outputDir: "PI_OPPI_OUTPUT_DIR",
  editSnippetChars: "PI_OPPI_EDIT_SNIPPET_CHARS",
  defaultEnabled: "PI_OPPI_DEFAULT_ENABLED",
  promptMode: "PI_OPPI_PROMPT_MODE",
  maxLogFiles: "PI_OPPI_MAX_LOG_FILES",
  maxLogBytes: "PI_OPPI_MAX_LOG_BYTES",
  maxLogAgeDays: "PI_OPPI_MAX_LOG_AGE_DAYS",
} as const;

export const DEFAULT_COMPAT_OUTPUT_SUBPATH = ".local/state/pi-oppi-compat/output";

export type CompatConfigDefaults = Omit<CompatConfig, "outputDir">;

export const COMPAT_DEFAULTS: CompatConfigDefaults = {
  bashTimeoutSec: 300,
  maxOutputChars: 12000,
  editSnippetChars: 1200,
  defaultEnabled: true,
  promptMode: "compat",
  maxLogFiles: 20,
  maxLogBytes: 5 * 1024 * 1024,
  maxLogAgeDays: 14,
};

/** Resolve the default private output directory without touching the Pi profile. */
export function defaultCompatOutputDir(homeDir: string): string {
  const trimmed = homeDir.replace(/\/+$/, "");
  return `${trimmed}/${DEFAULT_COMPAT_OUTPUT_SUBPATH}`;
}

/** Build the baseline configuration used when no environment override is set. */
export function createDefaultCompatConfig(homeDir: string): CompatConfig {
  return {
    ...COMPAT_DEFAULTS,
    outputDir: defaultCompatOutputDir(homeDir),
  };
}

/** Versioned branch state persisted through `pi.appendEntry`. */
export interface BranchState {
  readonly schemaVersion: typeof BRANCH_STATE_SCHEMA_VERSION;
  readonly enabled: boolean;
  readonly promptMode: PromptMode;
  /** ISO-8601 timestamp of the last state change. */
  readonly updatedAt: string;
}

export type TrackedProcessLifecycle = "foreground" | "background";

export interface ManagedProcessEntry {
  readonly pid: number;
  /** Process group id; equals pid when the child leads its own group. */
  readonly pgid: number;
  readonly command: string;
  /** ISO-8601 timestamp when the process was spawned. */
  readonly startedAt: string;
  /** File receiving combined stdout/stderr, when captured. */
  readonly logPath?: string;
  /** Linux `/proc/<pid>/stat` starttime of the leader, used to detect PID reuse. */
  readonly startTime?: string;
  /** Per-survivor `/proc/<pid>/stat` starttime values for tracked process groups. */
  readonly startTimes?: Readonly<Record<string, string>>;
  /** Explicit foreground or retained background lifecycle. Missing means "background". */
  readonly lifecycle?: TrackedProcessLifecycle;
}

/** Explicit tracked process group contract shared by state-prompt and bash-engine. */
export interface TrackedProcessGroup extends ManagedProcessEntry {
  readonly lifecycle?: TrackedProcessLifecycle;
}

/**
 * Tracks session-scoped child process groups so `session_shutdown` can clean up
 * anything still running after a timeout, abort, or extension reload.
 */
export interface ManagedProcessTracker {
  register(entry: ManagedProcessEntry): void;
  unregister(pid: number): boolean;
  isTracked(pid: number): boolean;
  list(): readonly ManagedProcessEntry[];
  /** Terminate one tracked process group. Resolves false when it was not tracked. */
  terminate(pid: number, signal?: ProcessSignal): Promise<boolean>;
  /** Terminate every tracked process group and return the affected pids. */
  terminateAll(signal?: ProcessSignal): Promise<readonly number[]>;
}

/**
 * Read-only view shared by bash-engine, file-tools, and state-prompt.
 * State mutations are owned by state-prompt and observed through these getters.
 */
export interface CompatRuntimeState {
  readonly config: CompatConfig;
  readonly processes: ManagedProcessTracker;
  getBranchState(): BranchState;
  getMode(): CompatMode;
  isEnabled(): boolean;
  getPromptMode(): PromptMode;
  getOutputDir(): string;
}

export interface TruncationOptions {
  readonly maxChars: number;
  readonly strategy: TruncationStrategy;
}

export interface TruncationResult {
  readonly text: string;
  readonly truncated: boolean;
  readonly strategy: TruncationStrategy;
  readonly originalChars: number;
  readonly returnedChars: number;
  readonly omittedChars: number;
}
