import { readFileSync, readdirSync } from "node:fs";

export type ProcScanOutcome =
  | { status: "ok"; members: ProcMemberInfo[] }
  | { status: "gone" }
  | { status: "error"; reason: string };

export interface ProcMemberInfo {
  pid: number;
  pgrp: number;
  state: string;
  startTime: string;
}

export type ProcessAliveState = "alive" | "dead" | "unknown";

export type ProcessIdentityState = "exited" | "matched" | "reused" | "unknown";

export interface RecordedGroupIdentity {
  pgid: number;
  leaderPid?: number;
  leaderStartTime?: string;
  memberStartTimes?: Record<number, string>;
}

export interface ProcessControlOps {
  platform?: NodeJS.Platform;
  scanGroup?: (pgid: number) => ProcScanOutcome;
  readSingleProcess?: (pid: number) =>
    | { status: "ok"; info: ProcMemberInfo }
    | { status: "gone" }
    | { status: "error"; reason: string };
  isSigintIgnored?: (pid: number) => "ignored" | "default" | "gone" | "unknown";
  killTarget?: (target: number, signal: NodeJS.Signals | 0) => void;
  waitMs?: (ms: number) => void;
}

export interface SignalVerifiedResult {
  status: "signaled" | "exited" | "reused" | "unknown" | "error";
  detail?: string;
  snapshot?: ProcMemberInfo[];
}

export interface TerminateGroupResult {
  status: "terminated" | "exited" | "reused" | "unknown" | "failed";
  escalated: boolean;
  remainingCount: number;
  identity: RecordedGroupIdentity;
  detail?: string;
}

export interface ForegroundKeepBackgroundResult {
  status: "exited" | "background_survived" | "reused" | "unknown" | "failed";
  identity: RecordedGroupIdentity;
  updatedIdentity: RecordedGroupIdentity;
  survivors: ProcMemberInfo[];
  detail?: string;
  killErrors?: string[];
}

type PcSingleProcessResult =
  | { status: "ok"; info: ProcMemberInfo }
  | { status: "gone" }
  | { status: "error"; reason: string };

type PcVerifyResult = {
  state: ProcessIdentityState;
  members?: ProcMemberInfo[];
  detail?: string;
};

function pcIsPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

function pcErrnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/\bESRCH\b/.test(text)) return "ESRCH";
  if (/\bEPERM\b/.test(text)) return "EPERM";
  if (/\bENOENT\b/.test(text)) return "ENOENT";
  if (/\bEACCES\b/.test(text)) return "EACCES";
  if (/\bEMFILE\b/.test(text)) return "EMFILE";
  return undefined;
}

function pcErrorDetail(error: unknown): string {
  const code = pcErrnoCode(error);
  const message = error instanceof Error ? error.message : String(error);
  return code !== undefined ? `${code}:${message}` : message;
}

function pcDefaultKillTarget(target: number, signal: NodeJS.Signals | 0): void {
  process.kill(target, signal);
}

function pcDefaultWaitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function pcValidStartTime(value: unknown): value is string {
  return typeof value === "string" && /^\d+$/.test(value);
}

function pcBuildVerifyResult(state: ProcessIdentityState, members?: ProcMemberInfo[], detail?: string): PcVerifyResult {
  return {
    state,
    ...(members !== undefined ? { members } : {}),
    ...(detail !== undefined ? { detail } : {}),
  };
}

function pcExistingLeader(identity: RecordedGroupIdentity): { leaderPid?: number; leaderStartTime?: string } {
  return {
    ...(identity.leaderPid !== undefined ? { leaderPid: identity.leaderPid } : {}),
    ...(identity.leaderStartTime !== undefined ? { leaderStartTime: identity.leaderStartTime } : {}),
  };
}

function pcWithDetail<T extends object>(result: T, detail: string | undefined): T {
  if (detail === undefined) return result;
  return { ...result, detail } as T;
}

function pcCloneIdentity(identity: RecordedGroupIdentity): RecordedGroupIdentity {
  const memberStartTimes = identity.memberStartTimes === undefined ? undefined : { ...identity.memberStartTimes };
  return {
    pgid: identity.pgid,
    ...(identity.leaderPid !== undefined ? { leaderPid: identity.leaderPid } : {}),
    ...(identity.leaderStartTime !== undefined ? { leaderStartTime: identity.leaderStartTime } : {}),
    ...(memberStartTimes !== undefined ? { memberStartTimes } : {}),
  };
}

function pcTerminateResult(
  result: Omit<TerminateGroupResult, "identity">,
  identity: RecordedGroupIdentity,
): TerminateGroupResult {
  return { ...result, identity: pcCloneIdentity(identity) };
}

function pcForegroundResult(
  result: Omit<ForegroundKeepBackgroundResult, "identity" | "updatedIdentity">,
  identity: RecordedGroupIdentity,
  updatedIdentity: RecordedGroupIdentity = identity,
): ForegroundKeepBackgroundResult {
  return {
    ...result,
    identity: pcCloneIdentity(identity),
    updatedIdentity: pcCloneIdentity(updatedIdentity),
  };
}

function pcRecordedMemberStartTimes(identity: RecordedGroupIdentity): Array<[number, string]> {
  const out: Array<[number, string]> = [];
  const map = identity.memberStartTimes;
  if (map === undefined) return out;
  for (const [key, value] of Object.entries(map)) {
    if (!/^\d+$/.test(key)) continue;
    const pid = Number(key);
    if (!pcIsPositiveInteger(pid)) continue;
    if (!pcValidStartTime(value)) continue;
    out.push([pid, value]);
  }
  return out;
}

function pcWaitForOps(ops: ProcessControlOps, ms: number): Promise<void> {
  if (!(ms > 0)) return Promise.resolve();
  if (ops.waitMs !== undefined) {
    const result = ops.waitMs(ms) as unknown;
    return Promise.resolve(result).then(() => undefined);
  }
  return pcDefaultWaitMs(ms);
}

function pcMergeVerifiedMembers(
  identity: RecordedGroupIdentity,
  members: ProcMemberInfo[] | undefined,
): RecordedGroupIdentity {
  if (members === undefined || members.length === 0) return identity;
  const leaderPid = identity.leaderPid !== undefined && pcIsPositiveInteger(identity.leaderPid)
    ? identity.leaderPid
    : identity.pgid;
  const leaderStartTime = pcValidStartTime(identity.leaderStartTime) ? identity.leaderStartTime : undefined;
  const merged: Record<number, string> = {};
  for (const [pid, startTime] of pcRecordedMemberStartTimes(identity)) {
    merged[pid] = startTime;
  }
  for (const member of members) {
    if (!pcIsPositiveInteger(member.pid)) continue;
    if (!isLiveProcState(member.state)) continue;
    if (!pcValidStartTime(member.startTime)) continue;
    if (member.pid === leaderPid && leaderStartTime !== undefined && member.startTime !== leaderStartTime) {
      continue;
    }
    if (merged[member.pid] === undefined) merged[member.pid] = member.startTime;
  }
  return {
    pgid: identity.pgid,
    ...(identity.leaderPid !== undefined ? { leaderPid: identity.leaderPid } : {}),
    ...(identity.leaderStartTime !== undefined ? { leaderStartTime: identity.leaderStartTime } : {}),
    memberStartTimes: merged,
  };
}

function pcVerifyWorking(
  working: { identity: RecordedGroupIdentity },
  ops: ProcessControlOps,
): PcVerifyResult {
  const verify = verifyGroupIdentity(working.identity, ops);
  if (verify.state === "matched") {
    working.identity = pcMergeVerifiedMembers(working.identity, verify.members);
  }
  return verify;
}

async function pcPollVerification(
  working: { identity: RecordedGroupIdentity },
  ops: ProcessControlOps,
  durationMs: number,
  pollMs: number,
): Promise<PcVerifyResult> {
  let elapsed = 0;
  for (;;) {
    if (elapsed < durationMs) {
      const step = Math.min(pollMs, durationMs - elapsed);
      await pcWaitForOps(ops, step);
      elapsed += step;
    }
    const verify = pcVerifyWorking(working, ops);
    if (verify.state !== "matched") return verify;
    if (elapsed >= durationMs) return verify;
  }
}

function pcReadSingleForKill(pid: number, ops: ProcessControlOps): PcSingleProcessResult {
  try {
    if (ops.readSingleProcess !== undefined) return ops.readSingleProcess(pid);
    const platform = ops.platform ?? process.platform;
    if (platform === "linux") return readProcStatStrict(pid);
    return { status: "error", reason: "proc_unavailable_non_linux" };
  } catch (error) {
    return { status: "error", reason: `proc_stat_read_failed:${pcErrorDetail(error)}` };
  }
}

export function parseProcStatText(statText: string): { pgrp: number; state: string; startTime: string } | null {
  const closeIndex = statText.lastIndexOf(")");
  if (closeIndex < 0) return null;
  const fields = statText.slice(closeIndex + 1).trim().split(/\s+/);
  if (fields.length < 20) return null;
  const state = fields[0] ?? "";
  const pgrpText = fields[2] ?? "";
  const startTime = fields[19] ?? "";
  if (state.length !== 1) return null;
  if (!/^\d+$/.test(pgrpText) || !/^\d+$/.test(startTime)) return null;
  const pgrp = Number(pgrpText);
  if (!Number.isSafeInteger(pgrp) || pgrp < 0) return null;
  return { pgrp, state, startTime };
}

export function readProcStatStrict(pid: number): PcSingleProcessResult {
  if (!pcIsPositiveInteger(pid)) return { status: "error", reason: "invalid_pid" };
  let raw: string;
  try {
    raw = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch (error) {
    const code = pcErrnoCode(error);
    if (code === "ENOENT" || code === "ESRCH") return { status: "gone" };
    return { status: "error", reason: `proc_stat_read_failed:${code ?? pcErrorDetail(error)}` };
  }
  const parsed = parseProcStatText(raw);
  if (parsed === null) return { status: "error", reason: `proc_stat_malformed:${pid}` };
  return {
    status: "ok",
    info: { pid, pgrp: parsed.pgrp, state: parsed.state, startTime: parsed.startTime },
  };
}

export function isLiveProcState(state: string): boolean {
  return state.length > 0 && state !== "Z" && state !== "X" && state !== "x";
}

export function scanProcessGroup(pgid: number, ops: ProcessControlOps = {}): ProcScanOutcome {
  if (ops.scanGroup !== undefined) return ops.scanGroup(pgid);
  if (!pcIsPositiveInteger(pgid)) return { status: "error", reason: "invalid_pgid" };
  const platform = ops.platform ?? process.platform;
  const killTarget = ops.killTarget ?? pcDefaultKillTarget;
  if (platform !== "linux") {
    try {
      killTarget(-pgid, 0);
      return { status: "error", reason: "proc_unavailable_non_linux" };
    } catch (error) {
      if (pcErrnoCode(error) === "ESRCH") return { status: "gone" };
      return { status: "error", reason: "proc_unavailable_non_linux" };
    }
  }
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch (error) {
    return { status: "error", reason: `proc_root_read_failed:${pcErrorDetail(error)}` };
  }
  const readSingle = ops.readSingleProcess ?? readProcStatStrict;
  const members: ProcMemberInfo[] = [];
  const readErrors: string[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    let read: PcSingleProcessResult;
    try {
      read = readSingle(pid);
    } catch (error) {
      readErrors.push(`${pid}:${pcErrorDetail(error)}`);
      continue;
    }
    if (read.status === "gone") continue;
    if (read.status === "error") {
      readErrors.push(`${pid}:${read.reason}`);
      continue;
    }
    if (read.info.pgrp === pgid && isLiveProcState(read.info.state)) {
      members.push({ ...read.info, pid });
    }
  }
  if (readErrors.length > 0) {
    return { status: "error", reason: `proc_scan_incomplete:${readErrors.length}:${readErrors[0] ?? ""}` };
  }
  if (members.length > 0) return { status: "ok", members };
  try {
    killTarget(-pgid, 0);
    return { status: "error", reason: "group_alive_without_proc_members" };
  } catch (error) {
    if (pcErrnoCode(error) === "ESRCH") return { status: "gone" };
    return { status: "error", reason: "group_alive_without_proc_members" };
  }
}

export function parseSigintIgnoredMask(maskHex: string): "ignored" | "default" | "unknown" {
  const trimmed = maskHex.trim();
  if (!/^[0-9a-fA-F]+$/.test(trimmed)) return "unknown";
  try {
    return (BigInt(`0x${trimmed}`) & 2n) !== 0n ? "ignored" : "default";
  } catch {
    return "unknown";
  }
}

export function readSigintIgnored(
  pid: number,
  ops: ProcessControlOps = {},
): "ignored" | "default" | "gone" | "unknown" {
  if (ops.isSigintIgnored !== undefined) return ops.isSigintIgnored(pid);
  if (!pcIsPositiveInteger(pid)) return "unknown";
  const platform = ops.platform ?? process.platform;
  if (platform !== "linux") return "unknown";
  let statusText: string;
  try {
    statusText = readFileSync(`/proc/${pid}/status`, "utf8");
  } catch (error) {
    const code = pcErrnoCode(error);
    if (code === "ENOENT" || code === "ESRCH") return "gone";
    return "unknown";
  }
  const match = /^SigIgn:\s*([0-9a-fA-F]+)/m.exec(statusText);
  const hex = match?.[1];
  if (hex === undefined) return "unknown";
  return parseSigintIgnoredMask(hex);
}

export function checkRecordedProcessAlive(
  pid: number,
  startTime?: string,
  ops: ProcessControlOps = {},
): ProcessAliveState {
  if (!pcIsPositiveInteger(pid)) return "dead";
  const platform = ops.platform ?? process.platform;
  const killTarget = ops.killTarget ?? pcDefaultKillTarget;
  if (startTime === undefined || startTime.length === 0) {
    if (ops.readSingleProcess !== undefined || platform === "linux") {
      const read = ops.readSingleProcess !== undefined ? ops.readSingleProcess(pid) : readProcStatStrict(pid);
      if (read.status === "gone") return "dead";
      if (read.status === "error") {
        return /\bESRCH\b/.test(read.reason) ? "dead" : "unknown";
      }
      return isLiveProcState(read.info.state) ? "unknown" : "dead";
    }
    try {
      killTarget(pid, 0);
      return "unknown";
    } catch (error) {
      return pcErrnoCode(error) === "ESRCH" ? "dead" : "unknown";
    }
  }
  if (ops.readSingleProcess === undefined && platform !== "linux") {
    try {
      killTarget(pid, 0);
      return "unknown";
    } catch (error) {
      return pcErrnoCode(error) === "ESRCH" ? "dead" : "unknown";
    }
  }
  const read = ops.readSingleProcess !== undefined ? ops.readSingleProcess(pid) : readProcStatStrict(pid);
  if (read.status === "gone") return "dead";
  if (read.status === "error") return "unknown";
  if (!isLiveProcState(read.info.state)) return "dead";
  if (read.info.startTime !== startTime) return "dead";
  return "alive";
}

export function verifyGroupIdentity(identity: RecordedGroupIdentity, ops: ProcessControlOps = {}): PcVerifyResult {
  if (!pcIsPositiveInteger(identity.pgid)) {
    return pcBuildVerifyResult("unknown", undefined, "invalid_pgid");
  }
  const leaderPid = identity.leaderPid !== undefined && pcIsPositiveInteger(identity.leaderPid)
    ? identity.leaderPid
    : identity.pgid;
  const leaderStartTime = pcValidStartTime(identity.leaderStartTime) ? identity.leaderStartTime : undefined;
  const recordedEntries = pcRecordedMemberStartTimes(identity);
  const hasIdentity = leaderStartTime !== undefined || recordedEntries.length > 0;
  const scan = scanProcessGroup(identity.pgid, ops);
  if (scan.status === "gone") return pcBuildVerifyResult("exited");
  if (scan.status === "error") return pcBuildVerifyResult("unknown", undefined, scan.reason);
  const members = scan.members;
  if (!hasIdentity) return pcBuildVerifyResult("unknown", members, "no_recorded_identity");
  const leader = members.find((member) => member.pid === leaderPid);
  if (leader !== undefined && leaderStartTime !== undefined && leader.startTime !== leaderStartTime) {
    return pcBuildVerifyResult("reused", members, "leader_starttime_mismatch");
  }
  const matched = members.some((member) => {
    if (member.pid === leaderPid && leaderStartTime !== undefined && member.startTime === leaderStartTime) return true;
    return recordedEntries.some(([pid, startTime]) => pid === member.pid && startTime === member.startTime);
  });
  if (matched) return pcBuildVerifyResult("matched", members);
  return pcBuildVerifyResult("unknown", members, "unverified_group_members");
}

export function snapshotGroupIdentity(
  pgid: number,
  existingLeader?: { leaderPid?: number; leaderStartTime?: string },
  members: ProcMemberInfo[] = [],
): RecordedGroupIdentity {
  const leaderPid = existingLeader?.leaderPid !== undefined && pcIsPositiveInteger(existingLeader.leaderPid)
    ? existingLeader.leaderPid
    : pgid;
  const liveMembers = members.filter((member) => isLiveProcState(member.state) && pcIsPositiveInteger(member.pid));
  const existingStart = existingLeader?.leaderStartTime;
  const recordedLeaderStart = pcValidStartTime(existingStart) ? existingStart : undefined;
  const memberStartTimes: Record<number, string> = {};
  for (const member of liveMembers) {
    if (!pcValidStartTime(member.startTime)) continue;
    if (member.pid === leaderPid && recordedLeaderStart !== undefined && member.startTime !== recordedLeaderStart) {
      continue;
    }
    memberStartTimes[member.pid] = member.startTime;
  }
  let leaderStartTime: string | undefined = recordedLeaderStart;
  if (leaderStartTime === undefined) {
    const leader = liveMembers.find((member) => member.pid === leaderPid);
    if (leader !== undefined && pcValidStartTime(leader.startTime)) leaderStartTime = leader.startTime;
  }
  return {
    pgid,
    leaderPid,
    ...(leaderStartTime !== undefined ? { leaderStartTime } : {}),
    memberStartTimes,
  };
}

export function signalGroupVerified(
  identity: RecordedGroupIdentity,
  signal: NodeJS.Signals,
  ops: ProcessControlOps = {},
): SignalVerifiedResult {
  const verify = verifyGroupIdentity(identity, ops);
  const snapshot = verify.members;
  const withSnapshot = (result: SignalVerifiedResult): SignalVerifiedResult => {
    if (snapshot === undefined || result.snapshot !== undefined) return result;
    return { ...result, snapshot };
  };
  if (verify.state === "exited") return withSnapshot({ status: "exited" });
  if (verify.state === "reused") {
    return withSnapshot(pcWithDetail({ status: "reused" } satisfies SignalVerifiedResult, verify.detail));
  }
  if (verify.state === "unknown") {
    return withSnapshot(pcWithDetail({ status: "unknown" } satisfies SignalVerifiedResult, verify.detail));
  }
  const killTarget = ops.killTarget ?? pcDefaultKillTarget;
  try {
    killTarget(-identity.pgid, signal);
    return withSnapshot({ status: "signaled" });
  } catch (error) {
    if (pcErrnoCode(error) === "ESRCH") return withSnapshot({ status: "exited" });
    return withSnapshot({ status: "error", detail: pcErrorDetail(error) });
  }
}

export async function terminateGroupVerified(
  identity: RecordedGroupIdentity,
  options: {
    primarySignal?: NodeJS.Signals;
    graceMs?: number;
    killWaitMs?: number;
    pollMs?: number;
    ops?: ProcessControlOps;
  } = {},
): Promise<TerminateGroupResult> {
  const ops = options.ops ?? {};
  const primarySignal = options.primarySignal ?? "SIGTERM";
  const graceMs = Math.max(0, Math.floor(options.graceMs ?? 200));
  const killWaitMs = Math.max(0, Math.floor(options.killWaitMs ?? 800));
  const pollMs = Math.max(1, Math.floor(options.pollMs ?? 25));
  const killTarget = ops.killTarget ?? pcDefaultKillTarget;

  const working = { identity: pcCloneIdentity(identity) };
  const initial = pcVerifyWorking(working, ops);
  if (initial.state === "exited") {
    return pcTerminateResult({ status: "exited", escalated: false, remainingCount: 0 }, working.identity);
  }
  if (initial.state === "reused") {
    return pcWithDetail(
      pcTerminateResult({ status: "reused", escalated: false, remainingCount: 0 }, working.identity),
      initial.detail,
    );
  }
  if (initial.state === "unknown") {
    return pcWithDetail(
      pcTerminateResult({
        status: "unknown",
        escalated: false,
        remainingCount: initial.members?.length ?? 0,
      }, working.identity),
      initial.detail,
    );
  }

  try {
    killTarget(-identity.pgid, primarySignal);
  } catch (error) {
    if (pcErrnoCode(error) === "ESRCH") {
      return pcTerminateResult({ status: "terminated", escalated: false, remainingCount: 0 }, working.identity);
    }
    return pcWithDetail(
      pcTerminateResult({
        status: "failed",
        escalated: false,
        remainingCount: initial.members?.length ?? 0,
      }, working.identity),
      pcErrorDetail(error),
    );
  }

  const afterGrace = await pcPollVerification(working, ops, graceMs, pollMs);
  if (afterGrace.state === "exited") {
    return pcTerminateResult({ status: "terminated", escalated: false, remainingCount: 0 }, working.identity);
  }
  if (afterGrace.state === "reused") {
    return pcWithDetail(
      pcTerminateResult({ status: "reused", escalated: false, remainingCount: 0 }, working.identity),
      afterGrace.detail,
    );
  }
  if (afterGrace.state === "unknown") {
    return pcWithDetail(
      pcTerminateResult({
        status: "unknown",
        escalated: false,
        remainingCount: afterGrace.members?.length ?? 0,
      }, working.identity),
      afterGrace.detail,
    );
  }

  try {
    killTarget(-identity.pgid, "SIGKILL");
  } catch (error) {
    if (pcErrnoCode(error) === "ESRCH") {
      return pcTerminateResult({ status: "terminated", escalated: true, remainingCount: 0 }, working.identity);
    }
    return pcWithDetail(
      pcTerminateResult({
        status: "failed",
        escalated: true,
        remainingCount: afterGrace.members?.length ?? 0,
      }, working.identity),
      pcErrorDetail(error),
    );
  }

  const afterKill = await pcPollVerification(working, ops, killWaitMs, pollMs);
  if (afterKill.state === "exited") {
    return pcTerminateResult({ status: "terminated", escalated: true, remainingCount: 0 }, working.identity);
  }
  if (afterKill.state === "reused") {
    return pcWithDetail(
      pcTerminateResult({ status: "reused", escalated: true, remainingCount: 0 }, working.identity),
      afterKill.detail,
    );
  }
  if (afterKill.state === "unknown") {
    return pcWithDetail(
      pcTerminateResult({
        status: "unknown",
        escalated: true,
        remainingCount: afterKill.members?.length ?? 0,
      }, working.identity),
      afterKill.detail,
    );
  }
  return pcWithDetail(
    pcTerminateResult({
      status: "failed",
      escalated: true,
      remainingCount: afterKill.members?.length ?? 0,
    }, working.identity),
    "group_survived_sigkill",
  );
}

export async function terminateForegroundKeepBackground(
  identity: RecordedGroupIdentity,
  options: {
    graceMs?: number;
    pollMs?: number;
    ops?: ProcessControlOps;
  } = {},
): Promise<ForegroundKeepBackgroundResult> {
  const ops = options.ops ?? {};
  const graceMs = Math.max(0, Math.floor(options.graceMs ?? 2000));
  const pollMs = Math.max(1, Math.floor(options.pollMs ?? 25));
  const killTarget = ops.killTarget ?? pcDefaultKillTarget;

  const working = { identity: pcCloneIdentity(identity) };
  const initial = pcVerifyWorking(working, ops);
  if (initial.state === "exited") {
    return pcForegroundResult(
      { status: "exited", survivors: [] },
      working.identity,
      snapshotGroupIdentity(identity.pgid, pcExistingLeader(identity), []),
    );
  }
  if (initial.state === "reused") {
    return pcWithDetail(
      pcForegroundResult({ status: "reused", survivors: [] }, working.identity),
      initial.detail,
    );
  }
  if (initial.state === "unknown") {
    return pcWithDetail(
      pcForegroundResult(
        { status: "unknown", survivors: initial.members ?? [] },
        working.identity,
      ),
      initial.detail,
    );
  }

  try {
    killTarget(-identity.pgid, "SIGINT");
  } catch (error) {
    if (pcErrnoCode(error) === "ESRCH") {
      return pcForegroundResult({ status: "exited", survivors: [] }, working.identity);
    }
    return pcForegroundResult(
      {
        status: "unknown",
        survivors: initial.members ?? [],
        detail: pcErrorDetail(error),
      },
      working.identity,
    );
  }

  const afterGrace = await pcPollVerification(working, ops, graceMs, pollMs);
  if (afterGrace.state === "exited") {
    return pcForegroundResult(
      { status: "exited", survivors: [] },
      working.identity,
      snapshotGroupIdentity(identity.pgid, pcExistingLeader(identity), []),
    );
  }
  if (afterGrace.state === "reused") {
    return pcWithDetail(
      pcForegroundResult({ status: "reused", survivors: [] }, working.identity),
      afterGrace.detail,
    );
  }
  if (afterGrace.state === "unknown") {
    return pcWithDetail(
      pcForegroundResult(
        { status: "unknown", survivors: afterGrace.members ?? [] },
        working.identity,
      ),
      afterGrace.detail,
    );
  }

  const members = afterGrace.members ?? [];
  let killedCount = 0;
  const killErrors: string[] = [];
  for (const member of members) {
    if (!isLiveProcState(member.state)) continue;
    const sigState = readSigintIgnored(member.pid, ops);
    if (sigState !== "default") continue;
    const current = pcReadSingleForKill(member.pid, ops);
    if (current.status !== "ok") continue;
    if (current.info.startTime !== member.startTime) continue;
    if (current.info.pgrp !== identity.pgid) continue;
    if (!isLiveProcState(current.info.state)) continue;
    try {
      killTarget(member.pid, "SIGKILL");
      killedCount += 1;
    } catch (error) {
      if (pcErrnoCode(error) === "ESRCH") continue;
      killErrors.push(`${member.pid}:${pcErrorDetail(error)}`);
    }
  }
  if (killedCount > 0) await pcWaitForOps(ops, 100);
  const killFailureDetail = killErrors.length > 0
    ? `foreground_kill_failed:${killErrors.length}:${killErrors[0] ?? ""}`
    : undefined;

  const finalVerify = pcVerifyWorking(working, ops);
  if (finalVerify.state === "exited") {
    const updatedIdentity = snapshotGroupIdentity(identity.pgid, pcExistingLeader(working.identity), []);
    if (killFailureDetail !== undefined) {
      return pcForegroundResult(
        {
          status: "failed",
          survivors: [],
          detail: killFailureDetail,
          killErrors,
        },
        working.identity,
        updatedIdentity,
      );
    }
    return pcForegroundResult({ status: "exited", survivors: [] }, working.identity, updatedIdentity);
  }
  if (finalVerify.state === "reused") {
    if (killFailureDetail !== undefined) {
      return pcForegroundResult(
        {
          status: "failed",
          survivors: finalVerify.members ?? [],
          detail: killFailureDetail,
          killErrors,
        },
        working.identity,
      );
    }
    return pcWithDetail(
      pcForegroundResult({ status: "reused", survivors: [] }, working.identity),
      finalVerify.detail,
    );
  }
  if (finalVerify.state === "unknown") {
    if (killFailureDetail !== undefined) {
      return pcForegroundResult(
        {
          status: "failed",
          survivors: finalVerify.members ?? [],
          detail: killFailureDetail,
          killErrors,
        },
        working.identity,
      );
    }
    return pcWithDetail(
      pcForegroundResult(
        { status: "unknown", survivors: finalVerify.members ?? [] },
        working.identity,
      ),
      finalVerify.detail,
    );
  }
  const survivors = finalVerify.members ?? [];
  const updatedIdentity = snapshotGroupIdentity(identity.pgid, pcExistingLeader(working.identity), survivors);
  if (killFailureDetail !== undefined) {
    return pcForegroundResult(
      {
        status: "failed",
        survivors,
        detail: killFailureDetail,
        killErrors,
      },
      working.identity,
      updatedIdentity,
    );
  }
  return pcForegroundResult(
    {
      status: survivors.length > 0 ? "background_survived" : "exited",
      survivors,
    },
    working.identity,
    updatedIdentity,
  );
}
