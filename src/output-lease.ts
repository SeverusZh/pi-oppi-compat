import fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import {
  checkRecordedProcessAlive,
  verifyGroupIdentity,
  type ProcessControlOps,
  type RecordedGroupIdentity,
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
} from "./process-control.ts";
import {
  errorCode,
  errorMessage,
  isPositiveInteger,
  isRecord,
// @ts-expect-error Node type stripping requires the explicit .ts specifier.
} from "./text-utils.ts";

const isLeaseRecord: (value: unknown) => value is Record<string, unknown> = isRecord;
const isLeasePositiveInteger: (value: unknown) => value is number = isPositiveInteger;

export const OWN_LOG_PREFIX = "pi-oppi-compat-";
export const RUN_LOG_SUFFIX = ".run.log";
export const FULL_LOG_SUFFIX = ".full.log";
export const LEASE_SUFFIX = ".lease";
export const LEASE_SCHEMA_VERSION = 2;
export const SUBDIR_NAME = ".pi-oppi-compat-output";

export type OutputLogLease =
  | {
      schemaVersion: 2;
      kind: "running";
      token: string;
      ownerPid: number;
      ownerStartTime?: string;
      pgid?: number;
      leaderPid?: number;
      leaderStartTime?: string;
      memberStartTimes?: Record<number, string>;
      createdAt: string;
    }
  | {
      schemaVersion: 2;
      kind: "background";
      token: string;
      pgid: number;
      leaderPid?: number;
      leaderStartTime?: string;
      memberStartTimes?: Record<number, string>;
      createdAt: string;
    };

export type LeaseStatus = "missing" | "active" | "dead" | "unknown";

export interface OutputDirResolution {
  dir: string;
  created: boolean;
  usedSubdir: boolean;
}

export interface PruneResult {
  removedFiles: string[];
  removedStaleLeases: string[];
  retainedProtected: number;
  retainedUnknown: number;
}

type LeaseEvaluation = {
  status: LeaseStatus;
  lease?: OutputLogLease;
  detail?: string;
};

interface PruneLogFile {
  name: string;
  path: string;
  resolved: string;
  leasePath: string;
  size: number;
  mtimeMs: number;
}

let leaseTempSequence = 0;

function hasOwnNameWithSuffix(fileName: string, suffix: string): boolean {
  if (!fileName.startsWith(OWN_LOG_PREFIX) || !fileName.endsWith(suffix)) return false;
  if (fileName.includes("/") || fileName.includes("\\")) return false;
  return fileName.length > OWN_LOG_PREFIX.length + suffix.length;
}

export function leasePathFor(logPath: string): string {
  return `${logPath}${LEASE_SUFFIX}`;
}

export function isOwnLogFileName(fileName: string): boolean {
  return hasOwnNameWithSuffix(fileName, RUN_LOG_SUFFIX) || hasOwnNameWithSuffix(fileName, FULL_LOG_SUFFIX);
}

export function isOwnFullLogFileName(fileName: string): boolean {
  return hasOwnNameWithSuffix(fileName, FULL_LOG_SUFFIX);
}

export function isOwnLeaseFileName(fileName: string): boolean {
  return hasOwnNameWithSuffix(fileName, LEASE_SUFFIX);
}

export type UnlinkOwnFileResult =
  | { status: "removed" }
  | { status: "missing" }
  | { status: "skipped"; detail: string }
  | { status: "error"; error: string };

export function unlinkOwnFileChecked(filePath: string, expectedDir: string): UnlinkOwnFileResult {
  const resolvedFile = resolve(filePath);
  const resolvedDir = resolve(expectedDir);
  if (dirname(resolvedFile) !== resolvedDir) {
    return { status: "skipped", detail: "path outside expected directory" };
  }
  const fileName = basename(resolvedFile);
  if (!isOwnLogFileName(fileName) && !isOwnLeaseFileName(fileName)) {
    return { status: "skipped", detail: "not an own log or lease file name" };
  }
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(resolvedFile);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { status: "missing" };
    return { status: "error", error: errorMessage(error) };
  }
  if (!stats.isFile()) {
    return { status: "skipped", detail: "not a regular file" };
  }
  try {
    fs.unlinkSync(resolvedFile);
    return { status: "removed" };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { status: "missing" };
    return { status: "error", error: errorMessage(error) };
  }
}

export function safeUnlinkOwnFile(filePath: string, expectedDir: string): boolean {
  return unlinkOwnFileChecked(filePath, expectedDir).status === "removed";
}

type CreateDirOutcome = "created" | "exists";

function tryCreatePrivateDirAtomic(targetDir: string): CreateDirOutcome {
  const attempt = (): CreateDirOutcome | "enoent" => {
    try {
      fs.mkdirSync(targetDir, { mode: 0o700 });
    } catch (error) {
      const code = errorCode(error);
      if (code === "EEXIST") return "exists";
      if (code === "ENOENT") return "enoent";
      throw new Error(`Failed to create private output directory ${targetDir}: ${errorMessage(error)}`, { cause: error });
    }
    try {
      fs.chmodSync(targetDir, 0o700);
    } catch (error) {
      try {
        fs.rmdirSync(targetDir);
      } catch {
        // Best-effort rollback of the freshly created directory.
      }
      throw new Error(`Failed to set private permissions on output directory ${targetDir}: ${errorMessage(error)}`, {
        cause: error,
      });
    }
    return "created";
  };
  const first = attempt();
  if (first !== "enoent") return first;
  const parent = dirname(targetDir);
  if (parent === targetDir) {
    throw new Error(`Failed to create private output directory: ${targetDir}`);
  }
  try {
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new Error(`Failed to create parent directory ${parent}: ${errorMessage(error)}`, { cause: error });
  }
  const second = attempt();
  if (second === "enoent") {
    throw new Error(`Failed to create private output directory: ${targetDir}`);
  }
  return second;
}

function statOutputDirectory(dir: string): fs.Stats {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(dir);
  } catch (error) {
    throw new Error(`Failed to inspect output directory ${dir}: ${errorMessage(error)}`, { cause: error });
  }
  if (!stats.isDirectory()) {
    throw new Error(`Output path is not a directory: ${dir}`);
  }
  return stats;
}

function isSharedRootDirectory(resolvedDir: string): boolean {
  const roots = ["/", "/tmp", "/private/tmp", "/var/tmp", "/dev/shm", tmpdir()];
  return roots.some((root) => resolve(root) === resolvedDir);
}

type OutputLogLimitValues = { maxLogFiles: number; maxLogBytes: number; maxLogAgeDays: number };

export interface PruneOutputOptions {
  protectedPaths?: ReadonlySet<string>;
  nowMs?: number;
  procOps?: ProcessControlOps;
}

function rollbackCreatedDir(dir: string): void {
  try {
    fs.rmdirSync(dir);
  } catch {
    // Best-effort rollback of a freshly created directory.
  }
}

function createPrivateOutputDir(requestedDir: string, defaultOutputDir: string): OutputDirResolution {
  const trimmedRequested = requestedDir.trim();
  const trimmedDefault = defaultOutputDir.trim();
  const requestedUnsafe = trimmedRequested.length === 0 || isSharedRootDirectory(resolve(trimmedRequested));
  const source = requestedUnsafe ? trimmedDefault : trimmedRequested;
  if (source.length === 0 || isSharedRootDirectory(resolve(source))) {
    const rejected = trimmedRequested.length > 0 ? resolve(trimmedRequested) : trimmedDefault;
    throw new Error(`Refusing to use shared temporary directory as private output dir: ${rejected}`);
  }
  const resolved = resolve(source);
  const creation = tryCreatePrivateDirAtomic(resolved);
  let stats: fs.Stats;
  try {
    stats = statOutputDirectory(resolved);
  } catch (error) {
    if (creation === "created") rollbackCreatedDir(resolved);
    throw error;
  }
  if (creation === "created") {
    return { dir: resolved, created: true, usedSubdir: false };
  }
  if ((stats.mode & 0o077) === 0) {
    return { dir: resolved, created: false, usedSubdir: false };
  }
  const subdir = join(resolved, SUBDIR_NAME);
  const subCreation = tryCreatePrivateDirAtomic(subdir);
  let subStats: fs.Stats;
  try {
    subStats = statOutputDirectory(subdir);
    if ((subStats.mode & 0o077) !== 0) {
      throw new Error(`Dedicated output directory is not private (expected mode 0700): ${subdir}`);
    }
  } catch (error) {
    if (subCreation === "created") rollbackCreatedDir(subdir);
    throw error;
  }
  return { dir: subdir, created: subCreation === "created", usedSubdir: true };
}

type EnsurePrivateOutputDir = {
  (requestedDir: string, defaultOutputDir: string): OutputDirResolution;
  (dir: string, limits: OutputLogLimitValues, protectedPaths?: ReadonlySet<string>): string;
};

const ensurePrivateOutputDirImpl = (
  requestedDir: string,
  defaultOutputDirOrLimits: string | OutputLogLimitValues,
  protectedPaths?: ReadonlySet<string>,
): OutputDirResolution | string => {
  if (typeof defaultOutputDirOrLimits !== "string") {
    const resolution = createPrivateOutputDir(requestedDir, requestedDir);
    pruneOutputLogs(resolution.dir, defaultOutputDirOrLimits, protectedPaths);
    return resolution.dir;
  }
  return createPrivateOutputDir(requestedDir, defaultOutputDirOrLimits);
};

// SAFETY: The overloaded signature narrows the same implementation's return type per argument form.
export const ensurePrivateOutputDir = ensurePrivateOutputDirImpl as unknown as EnsurePrivateOutputDir;

export function writeLeaseAtomic(leasePath: string, lease: OutputLogLease): void {
  const serialized = JSON.stringify(lease);
  if (typeof serialized !== "string") {
    throw new Error(`Failed to serialize output lease: ${leasePath}`);
  }
  const payload = Buffer.from(serialized, "utf8");
  leaseTempSequence += 1;
  const tmpPath = `${leasePath}.tmp-${process.pid}-${Date.now()}-${leaseTempSequence}`;
  let fd: number | undefined;
  let createdTmp = false;
  let expectedDev: number | undefined;
  let expectedIno: number | undefined;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    createdTmp = true;
    const createdStats = fs.fstatSync(fd);
    expectedDev = createdStats.dev;
    expectedIno = createdStats.ino;
    let offset = 0;
    while (offset < payload.length) {
      const written = fs.writeSync(fd, payload, offset, payload.length - offset);
      if (written <= 0) {
        throw new Error(`Short write while writing lease temp file: ${tmpPath}`);
      }
      offset += written;
    }
    fs.fsyncSync(fd);
    const fdToClose = fd;
    fd = undefined;
    fs.closeSync(fdToClose);
    fs.renameSync(tmpPath, leasePath);
  } catch (error) {
    const cleanupErrors: string[] = [];
    if (fd !== undefined) {
      const fdToClose = fd;
      fd = undefined;
      try {
        fs.closeSync(fdToClose);
      } catch (closeError) {
        if (errorCode(closeError) !== "ENOENT") {
          cleanupErrors.push(`close failed: ${errorMessage(closeError)}`);
        }
      }
    }
    if (createdTmp) {
      if (expectedDev === undefined || expectedIno === undefined) {
        cleanupErrors.push(`refusing to remove temp path without a verified file identity: ${tmpPath}`);
      } else {
        try {
          const currentStats = fs.lstatSync(tmpPath);
          if (!currentStats.isFile()) {
            cleanupErrors.push(`refusing to remove temp path with a non-regular file identity: ${tmpPath}`);
          } else if (currentStats.dev !== expectedDev || currentStats.ino !== expectedIno) {
            cleanupErrors.push(`refusing to remove temp path with a mismatched file identity: ${tmpPath}`);
          } else {
            try {
              fs.unlinkSync(tmpPath);
            } catch (unlinkError) {
              if (errorCode(unlinkError) !== "ENOENT") {
                cleanupErrors.push(`failed to remove temp file ${tmpPath}: ${errorMessage(unlinkError)}`);
              }
            }
          }
        } catch (statError) {
          if (errorCode(statError) !== "ENOENT") {
            cleanupErrors.push(`failed to inspect temp file ${tmpPath}: ${errorMessage(statError)}`);
          }
        }
      }
    }
    if (cleanupErrors.length > 0) {
      throw new Error(`${errorMessage(error)}; cleanup errors: ${cleanupErrors.join("; ")}`, { cause: error });
    }
    throw error;
  }
}

export type PublishFullLogResult =
  | { ok: true; fullLogPath: string; leaseWritten: boolean; cleanupError?: string }
  | { ok: false; error: string; rollbackError?: string };

function unlinkFailureDetail(result: Exclude<UnlinkOwnFileResult, { status: "removed" | "missing" }>): string {
  return result.status === "error" ? result.error : result.detail;
}

export function publishFullLogWithLease(params: {
  runLogPath: string;
  fullLogPath: string;
  outputDir: string;
  backgroundLease?: Extract<OutputLogLease, { kind: "background" }>;
}): PublishFullLogResult {
  const { runLogPath, fullLogPath, outputDir, backgroundLease } = params;
  const targetLeasePath = leasePathFor(fullLogPath);
  let leaseWritten = false;
  if (backgroundLease !== undefined) {
    try {
      writeLeaseAtomic(targetLeasePath, backgroundLease);
      leaseWritten = true;
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }
  try {
    fs.renameSync(runLogPath, fullLogPath);
  } catch (error) {
    if (leaseWritten) {
      const rollback = unlinkOwnFileChecked(targetLeasePath, outputDir);
      if (rollback.status !== "removed" && rollback.status !== "missing") {
        return {
          ok: false,
          error: errorMessage(error),
          rollbackError: `Failed to roll back published lease ${targetLeasePath}: ${unlinkFailureDetail(rollback)}`,
        };
      }
    }
    return { ok: false, error: errorMessage(error) };
  }
  const runLeasePath = leasePathFor(runLogPath);
  const cleanup = unlinkOwnFileChecked(runLeasePath, outputDir);
  if (cleanup.status !== "removed" && cleanup.status !== "missing") {
    return {
      ok: true,
      fullLogPath,
      leaseWritten,
      cleanupError: `Failed to remove run lease ${runLeasePath}: ${unlinkFailureDetail(cleanup)}`,
    };
  }
  return { ok: true, fullLogPath, leaseWritten };
}

function isProcStartTime(value: unknown): value is string {
  return typeof value === "string" && /^\d+$/.test(value);
}

function parseMemberStartTimes(value: unknown): Record<number, string> | null {
  if (!isLeaseRecord(value)) return null;
  const parsed: Record<number, string> = {};
  for (const [key, startTime] of Object.entries(value)) {
    if (!/^\d+$/.test(key)) return null;
    const pid = Number(key);
    if (!isLeasePositiveInteger(pid)) return null;
    if (!isProcStartTime(startTime)) return null;
    parsed[pid] = startTime;
  }
  return parsed;
}

function parseLeaseObject(parsed: unknown): { lease: OutputLogLease } | { detail: string } {
  if (!isLeaseRecord(parsed)) return { detail: "lease_not_object" };
  if (parsed.schemaVersion !== LEASE_SCHEMA_VERSION) return { detail: "unsupported_schema_version" };
  const kind = parsed.kind;
  if (kind !== "running" && kind !== "background") return { detail: "invalid_lease_kind" };
  const token = parsed.token;
  if (typeof token !== "string" || token.length === 0) return { detail: "missing_lease_token" };
  const createdAt = parsed.createdAt;
  if (typeof createdAt !== "string" || createdAt.length === 0) return { detail: "missing_lease_created_at" };
  let leaderPid: number | undefined;
  const rawLeaderPid = parsed.leaderPid;
  if (rawLeaderPid !== undefined) {
    if (!isLeasePositiveInteger(rawLeaderPid)) return { detail: "invalid_leader_pid" };
    leaderPid = rawLeaderPid;
  }
  let leaderStartTime: string | undefined;
  const rawLeaderStartTime = parsed.leaderStartTime;
  if (rawLeaderStartTime !== undefined) {
    if (!isProcStartTime(rawLeaderStartTime)) return { detail: "invalid_leader_start_time" };
    leaderStartTime = rawLeaderStartTime;
  }
  let memberStartTimes: Record<number, string> | undefined;
  if (parsed.memberStartTimes !== undefined) {
    const members = parseMemberStartTimes(parsed.memberStartTimes);
    if (members === null) return { detail: "invalid_member_start_times" };
    memberStartTimes = members;
  }
  if (kind === "running") {
    const ownerPid = parsed.ownerPid;
    if (!isLeasePositiveInteger(ownerPid)) return { detail: "invalid_owner_pid" };
    let ownerStartTime: string | undefined;
    const rawOwnerStartTime = parsed.ownerStartTime;
    if (rawOwnerStartTime !== undefined) {
      if (!isProcStartTime(rawOwnerStartTime)) return { detail: "invalid_owner_start_time" };
      ownerStartTime = rawOwnerStartTime;
    }
    let pgid: number | undefined;
    const rawPgid = parsed.pgid;
    if (rawPgid !== undefined) {
      if (!isLeasePositiveInteger(rawPgid)) return { detail: "invalid_pgid" };
      pgid = rawPgid;
    }
    const lease: OutputLogLease = {
      schemaVersion: LEASE_SCHEMA_VERSION,
      kind: "running",
      token,
      ownerPid,
      createdAt,
      ...(ownerStartTime !== undefined ? { ownerStartTime } : {}),
      ...(pgid !== undefined ? { pgid } : {}),
      ...(leaderPid !== undefined ? { leaderPid } : {}),
      ...(leaderStartTime !== undefined ? { leaderStartTime } : {}),
      ...(memberStartTimes !== undefined ? { memberStartTimes } : {}),
    };
    return { lease };
  }
  const pgid = parsed.pgid;
  if (!isLeasePositiveInteger(pgid)) return { detail: "invalid_pgid" };
  const lease: OutputLogLease = {
    schemaVersion: LEASE_SCHEMA_VERSION,
    kind: "background",
    token,
    pgid,
    createdAt,
    ...(leaderPid !== undefined ? { leaderPid } : {}),
    ...(leaderStartTime !== undefined ? { leaderStartTime } : {}),
    ...(memberStartTimes !== undefined ? { memberStartTimes } : {}),
  };
  return { lease };
}

function groupIdentityFor(
  pgid: number,
  lease: { leaderPid?: number; leaderStartTime?: string; memberStartTimes?: Record<number, string> },
): RecordedGroupIdentity {
  return {
    pgid,
    ...(lease.leaderPid !== undefined ? { leaderPid: lease.leaderPid } : {}),
    ...(lease.leaderStartTime !== undefined ? { leaderStartTime: lease.leaderStartTime } : {}),
    ...(lease.memberStartTimes !== undefined ? { memberStartTimes: lease.memberStartTimes } : {}),
  };
}

export function evaluateLeaseFile(leasePath: string, ops: ProcessControlOps = {}): LeaseEvaluation {
  let raw: string;
  try {
    raw = fs.readFileSync(leasePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { status: "missing" };
    return { status: "unknown", detail: `lease_read_failed:${errorCode(error) ?? errorMessage(error)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { status: "unknown", detail: `invalid_lease_json:${errorMessage(error)}` };
  }
  const validation = parseLeaseObject(parsed);
  if ("detail" in validation) return { status: "unknown", detail: validation.detail };
  const lease = validation.lease;
  try {
    if (lease.kind === "background") {
      const verify = verifyGroupIdentity(groupIdentityFor(lease.pgid, lease), ops);
      if (verify.state === "matched") return { status: "active", lease };
      if (verify.state === "unknown") {
        return { status: "unknown", lease, detail: verify.detail ?? "group_status_unknown" };
      }
      return { status: "dead", lease };
    }
    const ownerState = checkRecordedProcessAlive(lease.ownerPid, lease.ownerStartTime, ops);
    if (ownerState === "alive") return { status: "active", lease };
    if (ownerState === "unknown") return { status: "unknown", lease, detail: "owner_status_unknown" };
    if (lease.pgid === undefined) return { status: "dead", lease };
    const verify = verifyGroupIdentity(groupIdentityFor(lease.pgid, lease), ops);
    if (verify.state === "matched") return { status: "active", lease };
    if (verify.state === "unknown") {
      return { status: "unknown", lease, detail: verify.detail ?? "group_status_unknown" };
    }
    return { status: "dead", lease };
  } catch (error) {
    return { status: "unknown", lease, detail: `process_check_failed:${errorMessage(error)}` };
  }
}

const isProtectedPathSet = (value: unknown): value is ReadonlySet<string> => value instanceof Set;

export const pruneOutputLogs: {
  (outputDir: string, limits: OutputLogLimitValues, options?: PruneOutputOptions): PruneResult;
  (outputDir: string, limits: OutputLogLimitValues, protectedPaths?: ReadonlySet<string>): PruneResult;
} = (
  outputDir: string,
  limits: OutputLogLimitValues,
  optionsOrProtectedPaths?: PruneOutputOptions | ReadonlySet<string>,
): PruneResult => {
  const options: PruneOutputOptions = isProtectedPathSet(optionsOrProtectedPaths)
    ? { protectedPaths: optionsOrProtectedPaths }
    : optionsOrProtectedPaths ?? {};
  const result: PruneResult = {
    removedFiles: [],
    removedStaleLeases: [],
    retainedProtected: 0,
    retainedUnknown: 0,
  };
  let entries: string[];
  try {
    entries = fs.readdirSync(outputDir);
  } catch {
    return result;
  }
  const protectedResolved = new Set<string>();
  for (const protectedPath of options?.protectedPaths ?? []) {
    protectedResolved.add(resolve(protectedPath));
  }
  const procOps = options?.procOps ?? {};
  const leaseCache = new Map<string, LeaseEvaluation>();
  const evaluateCached = (leasePath: string): LeaseEvaluation => {
    const key = resolve(leasePath);
    const cached = leaseCache.get(key);
    if (cached !== undefined) return cached;
    const evaluation = evaluateLeaseFile(leasePath, procOps);
    leaseCache.set(key, evaluation);
    return evaluation;
  };
  const fullLogNames = new Set<string>();
  const fullLogs: PruneLogFile[] = [];
  for (const name of entries) {
    if (!isOwnFullLogFileName(name)) continue;
    fullLogNames.add(name);
    const filePath = join(outputDir, name);
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(filePath);
    } catch {
      continue;
    }
    if (!stats.isFile()) continue;
    fullLogs.push({
      name,
      path: filePath,
      resolved: resolve(filePath),
      leasePath: leasePathFor(filePath),
      size: stats.size,
      mtimeMs: stats.mtimeMs,
    });
  }
  const retainedLogs: PruneLogFile[] = [];
  const candidates: PruneLogFile[] = [];
  for (const file of fullLogs) {
    const evaluation = evaluateCached(file.leasePath);
    if (evaluation.status === "dead") {
      if (safeUnlinkOwnFile(file.leasePath, outputDir)) {
        result.removedStaleLeases.push(file.leasePath);
      }
    }
    if (protectedResolved.has(file.resolved)) {
      result.retainedProtected += 1;
      retainedLogs.push(file);
      continue;
    }
    if (evaluation.status === "active") {
      result.retainedProtected += 1;
      retainedLogs.push(file);
      continue;
    }
    if (evaluation.status === "unknown") {
      result.retainedUnknown += 1;
      retainedLogs.push(file);
      continue;
    }
    candidates.push(file);
  }
  for (const name of entries) {
    if (!isOwnLeaseFileName(name)) continue;
    const baseName = name.slice(0, -LEASE_SUFFIX.length);
    if (!isOwnFullLogFileName(baseName)) continue;
    if (fullLogNames.has(baseName)) continue;
    const leasePath = join(outputDir, name);
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(leasePath);
    } catch {
      continue;
    }
    if (!stats.isFile()) continue;
    const evaluation = evaluateCached(leasePath);
    if (evaluation.status !== "dead") continue;
    if (safeUnlinkOwnFile(leasePath, outputDir)) {
      result.removedStaleLeases.push(leasePath);
    }
  }
  const removeLogFile = (file: PruneLogFile): boolean => {
    if (!safeUnlinkOwnFile(file.path, outputDir)) return false;
    result.removedFiles.push(file.path);
    return true;
  };
  candidates.sort((left, right) => {
    if (left.mtimeMs !== right.mtimeMs) return left.mtimeMs - right.mtimeMs;
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  });
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = Math.max(0, limits.maxLogAgeDays) * 86_400_000;
  const kept: PruneLogFile[] = [];
  for (const file of candidates) {
    if (maxAgeMs > 0 && nowMs - file.mtimeMs > maxAgeMs) {
      if (removeLogFile(file)) continue;
    }
    kept.push(file);
  }
  const maxFiles = Math.max(0, Math.floor(limits.maxLogFiles));
  const maxBytes = Math.max(0, Math.floor(limits.maxLogBytes));
  let totalCount = retainedLogs.length + kept.length;
  let totalBytes = 0;
  for (const file of retainedLogs) totalBytes += file.size;
  for (const file of kept) totalBytes += file.size;
  while (kept.length > 0 && (totalCount > maxFiles || totalBytes > maxBytes)) {
    const file = kept.shift();
    if (file === undefined) break;
    if (removeLogFile(file)) {
      totalCount -= 1;
      totalBytes -= file.size;
    }
  }
  return result;
};
