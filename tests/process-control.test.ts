import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";

import {
  checkRecordedProcessAlive,
  isLiveProcState,
  parseProcStatText,
  parseSigintIgnoredMask,
  readProcStatStrict,
  readSigintIgnored,
  scanProcessGroup,
  signalGroupVerified,
  snapshotGroupIdentity,
  terminateForegroundKeepBackground,
  terminateGroupVerified,
  verifyGroupIdentity,
  type ProcMemberInfo,
  type ProcScanOutcome,
  type ProcessControlOps,
  type RecordedGroupIdentity,
} from "../src/process-control.ts";
import type { TrackedProcessGroup, TrackedProcessLifecycle } from "../src/types.ts";

function fakeStatLine(pid: number, comm: string, state: string, pgrp: number, startTime: string): string {
  const tail = [
    state,
    "1",
    String(pgrp),
    "123",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "20",
    "0",
    "1",
    "0",
    startTime,
    "0",
  ];
  return `${pid} (${comm}) ${tail.join(" ")}`;
}

function makeMember(pid: number, pgrp: number, startTime: string, state = "S"): ProcMemberInfo {
  return { pid, pgrp, state, startTime };
}

function errnoError(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

function staticScan(scan: ProcScanOutcome): ProcessControlOps {
  return {
    scanGroup: () => scan,
    killTarget: () => {
      throw new Error("unexpected killTarget call");
    },
    waitMs: () => {},
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return withTimeout(
    new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    }),
    timeoutMs,
    "child exit",
  );
}

test("parseProcStatText parses normal and hostile comm names and rejects malformed stat text", () => {
  assert.deepEqual(parseProcStatText(fakeStatLine(123, "bash", "S", 123, "98765")), {
    pgrp: 123,
    state: "S",
    startTime: "98765",
  });
  assert.deepEqual(parseProcStatText(fakeStatLine(456, "my (weird) proc", "R", 789, "12345")), {
    pgrp: 789,
    state: "R",
    startTime: "12345",
  });
  assert.deepEqual(parseProcStatText(fakeStatLine(457, "a)b)c) d", "D", 457, "77")), {
    pgrp: 457,
    state: "D",
    startTime: "77",
  });

  assert.equal(parseProcStatText(""), null);
  assert.equal(parseProcStatText("123 (bash S 1 2 3"), null);
  assert.equal(parseProcStatText("123 (bash) S 1 2"), null);
  assert.equal(parseProcStatText("123 (bash) SS 1 123 1 0 0 0 0 0 0 0 0 0 0 0 20 0 1 0 999"), null);
  assert.equal(parseProcStatText("123 (bash) S 1 abc 1 0 0 0 0 0 0 0 0 0 0 0 20 0 1 0 999"), null);
  assert.equal(parseProcStatText("123 (bash) S 1 123 1 0 0 0 0 0 0 0 0 0 0 0 20 0 1 0 12x"), null);
});

test("isLiveProcState excludes zombie and dead states", () => {
  assert.equal(isLiveProcState("R"), true);
  assert.equal(isLiveProcState("S"), true);
  assert.equal(isLiveProcState("D"), true);
  for (const dead of ["Z", "X", "x", ""]) {
    assert.equal(isLiveProcState(dead), false);
  }
});

test("readProcStatStrict reads live processes and reports missing or invalid pids", () => {
  const live = readProcStatStrict(process.pid);
  assert.equal(live.status, "ok");
  if (live.status === "ok") {
    assert.equal(live.info.pid, process.pid);
    assert.ok(live.info.pgrp > 0);
    assert.match(live.info.startTime, /^\d+$/);
  }
  assert.deepEqual(readProcStatStrict(999999999), { status: "gone" });
  assert.equal(readProcStatStrict(0).status, "error");
});

test("verifyGroupIdentity rejects identity-less groups and never approximates startup time", () => {
  const member = makeMember(4000, 4000, "500");
  const okOps = staticScan({ status: "ok", members: [member] });
  const missing = verifyGroupIdentity({ pgid: 4000 }, okOps);
  assert.equal(missing.state, "unknown");
  assert.equal(missing.detail, "no_recorded_identity");

  const emptyFields = verifyGroupIdentity(
    { pgid: 4000, leaderStartTime: "", memberStartTimes: { 4000: "" } },
    okOps,
  );
  assert.equal(emptyFields.state, "unknown");
  assert.equal(emptyFields.detail, "no_recorded_identity");

  const gone = verifyGroupIdentity({ pgid: 4000 }, staticScan({ status: "gone" }));
  assert.equal(gone.state, "exited");

  const failed = verifyGroupIdentity(
    { pgid: 4000 },
    staticScan({ status: "error", reason: "proc_scan_incomplete" }),
  );
  assert.equal(failed.state, "unknown");
  assert.notEqual(failed.state, "exited");
});

test("verifyGroupIdentity enforces exact starttime matching across all four states", () => {
  const identity: RecordedGroupIdentity = {
    pgid: 5000,
    leaderPid: 5000,
    leaderStartTime: "1000",
    memberStartTimes: { 5000: "1000", 5001: "1001" },
  };
  const matchedByLeader = verifyGroupIdentity(
    { pgid: 5000, leaderPid: 5000, leaderStartTime: "1000" },
    staticScan({ status: "ok", members: [makeMember(5000, 5000, "1000"), makeMember(5001, 5000, "1999")] }),
  );
  assert.equal(matchedByLeader.state, "matched");
  assert.equal(matchedByLeader.members?.length, 2);

  const matchedByChild = verifyGroupIdentity(
    { pgid: 5000, leaderPid: 5000, leaderStartTime: "1000", memberStartTimes: { 5001: "1001" } },
    staticScan({ status: "ok", members: [makeMember(5001, 5000, "1001")] }),
  );
  assert.equal(matchedByChild.state, "matched");

  const reused = verifyGroupIdentity(
    { pgid: 5000, leaderPid: 5000, leaderStartTime: "1000" },
    staticScan({ status: "ok", members: [makeMember(5000, 5000, "1001"), makeMember(5002, 5000, "1002")] }),
  );
  assert.equal(reused.state, "reused");
  assert.equal(reused.detail, "leader_starttime_mismatch");

  const oneTick = verifyGroupIdentity(
    { pgid: 5000, leaderPid: 5000, leaderStartTime: "1000", memberStartTimes: { 5001: "1001" } },
    staticScan({ status: "ok", members: [makeMember(5001, 5000, "1002")] }),
  );
  assert.equal(oneTick.state, "unknown");
  assert.equal(oneTick.detail, "unverified_group_members");

  const exited = verifyGroupIdentity(identity, staticScan({ status: "gone" }));
  assert.equal(exited.state, "exited");

  const failed = verifyGroupIdentity(identity, staticScan({ status: "error", reason: "EACCES" }));
  assert.equal(failed.state, "unknown");
  assert.equal(failed.detail, "EACCES");

  const unverified = verifyGroupIdentity(identity, staticScan({
    status: "ok",
    members: [makeMember(5002, 5000, "2002")],
  }));
  assert.equal(unverified.state, "unknown");
  assert.equal(unverified.detail, "unverified_group_members");
  assert.equal(unverified.members?.[0]?.pid, 5002);
});

test("verifyGroupIdentity prioritizes leader starttime conflict over recorded member matches", () => {
  const leaderOnly = staticScan({ status: "ok", members: [makeMember(100, 100, "200")] });
  const conflictsByRecordedLeader = verifyGroupIdentity(
    { pgid: 100, leaderPid: 100, leaderStartTime: "100", memberStartTimes: { 100: "200" } },
    leaderOnly,
  );
  assert.equal(conflictsByRecordedLeader.state, "reused");
  assert.equal(conflictsByRecordedLeader.detail, "leader_starttime_mismatch");

  const leaderAndChild = staticScan({
    status: "ok",
    members: [makeMember(100, 100, "200"), makeMember(101, 100, "101")],
  });
  const conflictsByRecordedChild = verifyGroupIdentity(
    { pgid: 100, leaderPid: 100, leaderStartTime: "100", memberStartTimes: { 101: "101" } },
    leaderAndChild,
  );
  assert.equal(conflictsByRecordedChild.state, "reused");
  assert.equal(conflictsByRecordedChild.detail, "leader_starttime_mismatch");
});

test("snapshotGroupIdentity keeps leader starttime independent from surviving children", () => {
  const children = [makeMember(101, 100, "222"), makeMember(102, 100, "333")];
  const snap = snapshotGroupIdentity(100, { leaderPid: 100, leaderStartTime: "111" }, children);
  assert.deepEqual(snap, {
    pgid: 100,
    leaderPid: 100,
    leaderStartTime: "111",
    memberStartTimes: { 101: "222", 102: "333" },
  });

  const conflictingLeader = snapshotGroupIdentity(
    100,
    { leaderPid: 100, leaderStartTime: "111" },
    [makeMember(100, 100, "222"), makeMember(101, 100, "222")],
  );
  assert.equal(conflictingLeader.leaderStartTime, "111");
  assert.deepEqual(conflictingLeader.memberStartTimes, { 101: "222" });

  const noLeaderStart = snapshotGroupIdentity(100, { leaderPid: 100 }, children);
  assert.equal(noLeaderStart.leaderStartTime, undefined);
  assert.equal("leaderStartTime" in noLeaderStart, false);
  assert.deepEqual(noLeaderStart.memberStartTimes, { 101: "222", 102: "333" });

  const withLeaderMember = snapshotGroupIdentity(
    100,
    { leaderPid: 100 },
    [makeMember(101, 100, "222"), makeMember(100, 100, "111")],
  );
  assert.equal(withLeaderMember.leaderStartTime, "111");

  const zombiesIgnored = snapshotGroupIdentity(
    100,
    { leaderPid: 100 },
    [makeMember(101, 100, "222", "Z"), makeMember(102, 100, "333")],
  );
  assert.deepEqual(zombiesIgnored.memberStartTimes, { 102: "333" });
});

test("scanProcessGroup never reports gone on non-Linux probes or incomplete Linux scans", () => {
  const success = scanProcessGroup(9001, { platform: "darwin", killTarget: () => {} });
  assert.equal(success.status, "error");
  if (success.status === "error") assert.equal(success.reason, "proc_unavailable_non_linux");

  const esrch = scanProcessGroup(9001, {
    platform: "darwin",
    killTarget: () => {
      throw errnoError("ESRCH");
    },
  });
  assert.deepEqual(esrch, { status: "gone" });

  const eperm = scanProcessGroup(9001, {
    platform: "darwin",
    killTarget: () => {
      throw errnoError("EPERM");
    },
  });
  assert.equal(eperm.status, "error");
  if (eperm.status === "error") assert.equal(eperm.reason, "proc_unavailable_non_linux");

  const crossAlive = scanProcessGroup(9002, {
    platform: "linux",
    readSingleProcess: () => ({ status: "gone" }),
    killTarget: () => {},
  });
  assert.equal(crossAlive.status, "error");
  if (crossAlive.status === "error") assert.equal(crossAlive.reason, "group_alive_without_proc_members");

  const crossGone = scanProcessGroup(9002, {
    platform: "linux",
    readSingleProcess: () => ({ status: "gone" }),
    killTarget: () => {
      throw errnoError("ESRCH");
    },
  });
  assert.deepEqual(crossGone, { status: "gone" });

  const readErrors = scanProcessGroup(9002, {
    platform: "linux",
    readSingleProcess: () => ({ status: "error", reason: "EACCES" }),
    killTarget: () => {
      throw new Error("unexpected kill probe with incomplete scan");
    },
  });
  assert.equal(readErrors.status, "error");
  if (readErrors.status === "error") assert.match(readErrors.reason, /proc_scan_incomplete/);
});

test("scanProcessGroup reports error and verify reports unknown when any proc read fails", () => {
  const scanOps: ProcessControlOps = {
    platform: "linux",
    readSingleProcess: (pid) => {
      if (pid === process.pid) return { status: "ok", info: makeMember(process.pid, 4242, "1") };
      return { status: "error", reason: "EACCES" };
    },
    killTarget: () => {
      throw new Error("unexpected kill probe with incomplete scan");
    },
  };
  const scan = scanProcessGroup(4242, scanOps);
  assert.equal(scan.status, "error");
  if (scan.status === "error") {
    assert.match(scan.reason, /proc_scan_incomplete/);
  }
  const verify = verifyGroupIdentity(
    { pgid: 4242, leaderPid: process.pid, leaderStartTime: "1" },
    { ...scanOps, scanGroup: undefined },
  );
  assert.equal(verify.state, "unknown");
  assert.match(verify.detail ?? "", /proc_scan_incomplete/);
});

test("signalGroupVerified verifies identity before signaling and maps kill errors", () => {
  const identity: RecordedGroupIdentity = {
    pgid: 5400,
    leaderPid: 5400,
    leaderStartTime: "100",
    memberStartTimes: { 5400: "100" },
  };
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const matchedOps: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(5400, 5400, "100")] }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
    },
  };
  const signaled = signalGroupVerified(identity, "SIGTERM", matchedOps);
  assert.equal(signaled.status, "signaled");
  assert.equal(signaled.snapshot?.length, 1);
  assert.deepEqual(kills, [{ target: -5400, signal: "SIGTERM" }]);

  const reusedOps: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(5400, 5400, "200")] }),
    killTarget: () => {
      throw new Error("reused group must not be signaled");
    },
  };
  assert.equal(signalGroupVerified(identity, "SIGKILL", reusedOps).status, "reused");

  const unknown = signalGroupVerified({ pgid: 5400 }, "SIGTERM", matchedOps);
  assert.equal(unknown.status, "unknown");
  assert.equal(kills.length, 1);

  const exitedOps: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "gone" }),
    killTarget: () => {
      throw new Error("exited group must not be signaled");
    },
  };
  assert.equal(signalGroupVerified(identity, "SIGTERM", exitedOps).status, "exited");

  const esrchOps: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(5400, 5400, "100")] }),
    killTarget: () => {
      throw errnoError("ESRCH");
    },
  };
  assert.equal(signalGroupVerified(identity, "SIGTERM", esrchOps).status, "exited");

  const epermOps: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(5400, 5400, "100")] }),
    killTarget: () => {
      throw errnoError("EPERM");
    },
  };
  const failed = signalGroupVerified(identity, "SIGTERM", epermOps);
  assert.equal(failed.status, "error");
  assert.match(failed.detail ?? "", /EPERM/);
});

test("terminateGroupVerified terminates cleanly with SIGTERM", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 6000,
    leaderPid: 6000,
    leaderStartTime: "100",
    memberStartTimes: { 6000: "100", 6001: "101" },
  };
  let members = [makeMember(6000, 6000, "100"), makeMember(6001, 6000, "101")];
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => (members.length === 0
      ? { status: "gone" }
      : { status: "ok", members: members.map((member) => ({ ...member })) }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
      if (signal === "SIGTERM") members = [];
    },
    waitMs: () => {},
  };
  const result = await terminateGroupVerified(identity, { graceMs: 50, pollMs: 10, killWaitMs: 50, ops });
  assert.deepEqual(result, {
    status: "terminated",
    escalated: false,
    remainingCount: 0,
    identity: {
      pgid: 6000,
      leaderPid: 6000,
      leaderStartTime: "100",
      memberStartTimes: { 6000: "100", 6001: "101" },
    },
  });
  assert.deepEqual(kills, [{ target: -6000, signal: "SIGTERM" }]);
});

test("terminateGroupVerified escalates when only a recorded child survives early leader exit", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 6100,
    leaderPid: 6100,
    leaderStartTime: "100",
    memberStartTimes: { 6100: "100", 6101: "101" },
  };
  let members = [makeMember(6100, 6100, "100"), makeMember(6101, 6100, "101")];
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  let waits = 0;
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => (members.length === 0
      ? { status: "gone" }
      : { status: "ok", members: members.map((member) => ({ ...member })) }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
      if (signal === "SIGTERM") members = members.filter((member) => member.pid !== 6100);
      if (signal === "SIGKILL") members = [];
    },
    waitMs: () => {
      waits += 1;
    },
  };
  const result = await terminateGroupVerified(identity, { graceMs: 30, pollMs: 10, killWaitMs: 30, ops });
  assert.deepEqual(result, {
    status: "terminated",
    escalated: true,
    remainingCount: 0,
    identity: {
      pgid: 6100,
      leaderPid: 6100,
      leaderStartTime: "100",
      memberStartTimes: { 6100: "100", 6101: "101" },
    },
  });
  assert.deepEqual(kills, [
    { target: -6100, signal: "SIGTERM" },
    { target: -6100, signal: "SIGKILL" },
  ]);
  assert.ok(waits > 0);
});

test("terminateGroupVerified inherits verified children so early leader exit still escalates", async () => {
  const identity: RecordedGroupIdentity = { pgid: 6150, leaderPid: 6150, leaderStartTime: "100" };
  let members = [makeMember(6150, 6150, "100"), makeMember(6151, 6150, "105")];
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => (members.length === 0
      ? { status: "gone" }
      : { status: "ok", members: members.map((member) => ({ ...member })) }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
      if (signal === "SIGTERM") members = members.filter((member) => member.pid !== 6150);
      if (signal === "SIGKILL") members = [];
    },
    waitMs: () => {},
  };
  const result = await terminateGroupVerified(identity, { graceMs: 30, pollMs: 10, killWaitMs: 30, ops });
  assert.deepEqual(result, {
    status: "terminated",
    escalated: true,
    remainingCount: 0,
    identity: {
      pgid: 6150,
      leaderPid: 6150,
      leaderStartTime: "100",
      memberStartTimes: { 6150: "100", 6151: "105" },
    },
  });
  assert.deepEqual(kills, [
    { target: -6150, signal: "SIGTERM" },
    { target: -6150, signal: "SIGKILL" },
  ]);
  assert.equal(identity.memberStartTimes, undefined);
});

test("terminateGroupVerified stops without SIGKILL when identity becomes unknown", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 6200,
    leaderPid: 6200,
    leaderStartTime: "100",
    memberStartTimes: { 6200: "100", 6201: "101" },
  };
  let members = [makeMember(6200, 6200, "100"), makeMember(6201, 6200, "101")];
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: members.map((member) => ({ ...member })) }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
      if (signal === "SIGTERM") members = [makeMember(6299, 6200, "999")];
    },
    waitMs: () => {},
  };
  const result = await terminateGroupVerified(identity, { graceMs: 30, pollMs: 10, killWaitMs: 30, ops });
  assert.equal(result.status, "unknown");
  assert.equal(result.escalated, false);
  assert.equal(result.remainingCount, 1);
  assert.deepEqual(kills, [{ target: -6200, signal: "SIGTERM" }]);
});

test("terminateGroupVerified treats scan failure during grace as unknown and does not escalate", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 6300,
    leaderPid: 6300,
    leaderStartTime: "100",
    memberStartTimes: { 6300: "100" },
  };
  let broken = false;
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => (broken
      ? { status: "error", reason: "proc_scan_incomplete" }
      : { status: "ok", members: [makeMember(6300, 6300, "100")] }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
      if (signal === "SIGTERM") broken = true;
    },
    waitMs: () => {},
  };
  const result = await terminateGroupVerified(identity, { graceMs: 30, pollMs: 10, killWaitMs: 30, ops });
  assert.equal(result.status, "unknown");
  assert.equal(result.escalated, false);
  assert.equal(result.detail, "proc_scan_incomplete");
  assert.deepEqual(kills, [{ target: -6300, signal: "SIGTERM" }]);
});

test("terminateGroupVerified keeps verified children through transient proc errors and retries cleanly", async () => {
  for (const code of ["EACCES", "EIO"] as const) {
    const identity: RecordedGroupIdentity = { pgid: 6250, leaderPid: 6250, leaderStartTime: "100" };
    let members = [makeMember(6250, 6250, "100"), makeMember(6251, 6250, "105")];
    let failing = false;
    let killCount = 0;
    const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    const ops: ProcessControlOps = {
      platform: "linux",
      scanGroup: () => (failing
        ? { status: "error", reason: `proc_scan_incomplete:1:${code}` }
        : members.length === 0
          ? { status: "gone" }
          : { status: "ok", members: members.map((member) => ({ ...member })) }),
      killTarget: (target, signal) => {
        kills.push({ target, signal });
        if (signal !== "SIGTERM") return;
        killCount += 1;
        if (killCount === 1) {
          members = members.filter((member) => member.pid !== 6250);
          failing = true;
        } else {
          members = [];
        }
      },
      waitMs: () => {},
    };
    const first = await terminateGroupVerified(identity, { graceMs: 30, pollMs: 10, killWaitMs: 30, ops });
    assert.equal(first.status, "unknown");
    assert.equal(first.escalated, false);
    assert.match(first.detail ?? "", new RegExp(code));
    assert.equal(first.identity.leaderPid, 6250);
    assert.equal(first.identity.leaderStartTime, "100");
    assert.equal(first.identity.memberStartTimes?.[6251], "105");
    assert.equal(identity.memberStartTimes, undefined);

    failing = false;
    const retry = await terminateGroupVerified(first.identity, { graceMs: 30, pollMs: 10, killWaitMs: 30, ops });
    assert.equal(retry.status, "terminated");
    assert.equal(retry.escalated, false);
    assert.equal(retry.identity.leaderStartTime, "100");
    assert.equal(retry.identity.memberStartTimes?.[6251], "105");
    assert.deepEqual(kills, [
      { target: -6250, signal: "SIGTERM" },
      { target: -6250, signal: "SIGTERM" },
    ]);
  }
});

test("terminateGroupVerified refuses to signal a reused leader identity", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 6400,
    leaderPid: 6400,
    leaderStartTime: "100",
    memberStartTimes: { 6400: "100" },
  };
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(6400, 6400, "200")] }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
    },
    waitMs: () => {},
  };
  const result = await terminateGroupVerified(identity, { ops });
  assert.equal(result.status, "reused");
  assert.equal(result.escalated, false);
  assert.equal(result.remainingCount, 0);
  assert.deepEqual(kills, []);
});

test("terminateGroupVerified reports failure when members survive SIGKILL", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 6500,
    leaderPid: 6500,
    leaderStartTime: "100",
    memberStartTimes: { 6500: "100", 6501: "101" },
  };
  const members = [makeMember(6500, 6500, "100"), makeMember(6501, 6500, "101")];
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: members.map((member) => ({ ...member })) }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
    },
    waitMs: () => {},
  };
  const result = await terminateGroupVerified(identity, { graceMs: 20, pollMs: 10, killWaitMs: 20, ops });
  assert.equal(result.status, "failed");
  assert.equal(result.escalated, true);
  assert.equal(result.remainingCount, 2);
  assert.equal(result.identity.memberStartTimes?.[6501], "101");
  assert.deepEqual(kills, [
    { target: -6500, signal: "SIGTERM" },
    { target: -6500, signal: "SIGKILL" },
  ]);
});

test("terminateGroupVerified returns exited and unknown without sending signals", async () => {
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const exitedOps: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "gone" }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
    },
    waitMs: () => {},
  };
  const exited = await terminateGroupVerified(
    { pgid: 6600, leaderPid: 6600, leaderStartTime: "100" },
    { ops: exitedOps },
  );
  assert.deepEqual(exited, {
    status: "exited",
    escalated: false,
    remainingCount: 0,
    identity: { pgid: 6600, leaderPid: 6600, leaderStartTime: "100" },
  });

  const unknownOps: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(6600, 6600, "100")] }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
    },
    waitMs: () => {},
  };
  const unknown = await terminateGroupVerified({ pgid: 6600 }, { ops: unknownOps });
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.escalated, false);
  assert.equal(unknown.remainingCount, 1);
  assert.deepEqual(kills, []);
});

test("terminateForegroundKeepBackground preserves SIGINT-ignored and unknown survivors", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 8000,
    leaderPid: 8000,
    leaderStartTime: "1000",
    memberStartTimes: { 8000: "1000", 8001: "1001", 8002: "1002" },
  };
  let members = [
    makeMember(8000, 8000, "1000"),
    makeMember(8001, 8000, "1001"),
    makeMember(8002, 8000, "1002"),
  ];
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => (members.length === 0
      ? { status: "gone" }
      : { status: "ok", members: members.map((member) => ({ ...member })) }),
    readSingleProcess: (pid) => {
      const found = members.find((member) => member.pid === pid);
      return found === undefined ? { status: "gone" } : { status: "ok", info: { ...found } };
    },
    isSigintIgnored: (pid) => {
      if (pid === 8000) return "default";
      if (pid === 8001) return "ignored";
      return "unknown";
    },
    killTarget: (target, signal) => {
      kills.push({ target, signal });
      if (signal === "SIGKILL" && target === 8000) members = members.filter((member) => member.pid !== 8000);
    },
    waitMs: () => {},
  };
  const result = await terminateForegroundKeepBackground(identity, { graceMs: 20, pollMs: 10, ops });
  assert.equal(result.status, "background_survived");
  assert.deepEqual(result.survivors.map((member) => member.pid), [8001, 8002]);
  assert.deepEqual(result.updatedIdentity, {
    pgid: 8000,
    leaderPid: 8000,
    leaderStartTime: "1000",
    memberStartTimes: { 8001: "1001", 8002: "1002" },
  });
  assert.deepEqual(kills, [
    { target: -8000, signal: "SIGINT" },
    { target: 8000, signal: "SIGKILL" },
  ]);
});

test("terminateForegroundKeepBackground returns unknown on proc failure instead of an empty exit", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 8100,
    leaderPid: 8100,
    leaderStartTime: "2000",
    memberStartTimes: { 8100: "2000" },
  };
  let broken = false;
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => (broken
      ? { status: "error", reason: "proc_scan_incomplete" }
      : { status: "ok", members: [makeMember(8100, 8100, "2000")] }),
    readSingleProcess: () => ({ status: "error", reason: "EACCES" }),
    isSigintIgnored: () => "default",
    killTarget: (target, signal) => {
      kills.push({ target, signal });
      if (signal === "SIGINT") broken = true;
    },
    waitMs: () => {},
  };
  const result = await terminateForegroundKeepBackground(identity, { graceMs: 20, pollMs: 10, ops });
  assert.equal(result.status, "unknown");
  assert.equal(result.updatedIdentity.leaderStartTime, "2000");
  assert.equal(result.updatedIdentity.leaderPid, 8100);
  assert.deepEqual(kills, [{ target: -8100, signal: "SIGINT" }]);

  const initialFailKills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const initialFailOps: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "error", reason: "proc_root_read_failed" }),
    killTarget: (target, signal) => {
      initialFailKills.push({ target, signal });
    },
    waitMs: () => {},
  };
  const initialFail = await terminateForegroundKeepBackground(identity, { ops: initialFailOps });
  assert.equal(initialFail.status, "unknown");
  assert.deepEqual(initialFailKills, []);
});

test("terminateForegroundKeepBackground retains verified children through transient proc errors", async () => {
  for (const code of ["EACCES", "EIO"] as const) {
    const identity: RecordedGroupIdentity = { pgid: 8250, leaderPid: 8250, leaderStartTime: "200" };
    let members = [makeMember(8250, 8250, "200"), makeMember(8251, 8250, "205")];
    let failing = false;
    let killCount = 0;
    const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
    const ops: ProcessControlOps = {
      platform: "linux",
      scanGroup: () => (failing
        ? { status: "error", reason: `proc_scan_incomplete:1:${code}` }
        : members.length === 0
          ? { status: "gone" }
          : { status: "ok", members: members.map((member) => ({ ...member })) }),
      readSingleProcess: () => ({ status: "gone" }),
      isSigintIgnored: () => "default",
      killTarget: (target, signal) => {
        kills.push({ target, signal });
        if (signal !== "SIGINT") return;
        killCount += 1;
        if (killCount === 1) {
          members = members.filter((member) => member.pid !== 8250);
          failing = true;
        } else {
          members = [];
        }
      },
      waitMs: () => {},
    };
    const first = await terminateForegroundKeepBackground(identity, { graceMs: 30, pollMs: 10, ops });
    assert.equal(first.status, "unknown");
    assert.match(first.detail ?? "", new RegExp(code));
    assert.equal(first.identity.leaderPid, 8250);
    assert.equal(first.identity.leaderStartTime, "200");
    assert.equal(first.identity.memberStartTimes?.[8251], "205");
    assert.equal(first.updatedIdentity.leaderStartTime, "200");
    assert.equal(first.updatedIdentity.memberStartTimes?.[8251], "205");
    assert.equal(identity.memberStartTimes, undefined);

    failing = false;
    const retry = await terminateForegroundKeepBackground(first.identity, { graceMs: 30, pollMs: 10, ops });
    assert.equal(retry.status, "exited");
    assert.equal(retry.identity.leaderStartTime, "200");
    assert.equal(retry.identity.memberStartTimes?.[8251], "205");
    assert.deepEqual(kills, [
      { target: -8250, signal: "SIGINT" },
      { target: -8250, signal: "SIGINT" },
    ]);
  }
});

test("terminateForegroundKeepBackground rechecks pgrp before signaling SIGKILL", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 8050,
    leaderPid: 8050,
    leaderStartTime: "100",
    memberStartTimes: { 8050: "100" },
  };
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(8050, 8050, "100")] }),
    readSingleProcess: (pid) => ({ status: "ok", info: makeMember(pid, 9999, "100") }),
    isSigintIgnored: () => "default",
    killTarget: (target, signal) => {
      kills.push({ target, signal });
    },
    waitMs: () => {},
  };
  const result = await terminateForegroundKeepBackground(identity, { graceMs: 20, pollMs: 10, ops });
  assert.equal(result.status, "background_survived");
  assert.deepEqual(result.survivors.map((member) => member.pid), [8050]);
  assert.deepEqual(kills, [{ target: -8050, signal: "SIGINT" }]);
});

test("terminateForegroundKeepBackground reports failed when SIGKILL fails", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 8060,
    leaderPid: 8060,
    leaderStartTime: "100",
    memberStartTimes: { 8060: "100" },
  };
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(8060, 8060, "100")] }),
    readSingleProcess: () => ({ status: "ok", info: makeMember(8060, 8060, "100") }),
    isSigintIgnored: () => "default",
    killTarget: (target, signal) => {
      kills.push({ target, signal });
      if (signal === "SIGKILL") throw errnoError("EPERM");
    },
    waitMs: () => {},
  };
  const result = await terminateForegroundKeepBackground(identity, { graceMs: 20, pollMs: 10, ops });
  assert.equal(result.status, "failed");
  assert.equal(result.killErrors?.length, 1);
  assert.match(result.killErrors?.[0] ?? "", /EPERM/);
  assert.match(result.detail ?? "", /foreground_kill_failed/);
  assert.deepEqual(result.survivors.map((member) => member.pid), [8060]);
  assert.equal(result.updatedIdentity.leaderStartTime, "100");
  assert.equal(result.updatedIdentity.leaderPid, 8060);
  assert.deepEqual(kills, [
    { target: -8060, signal: "SIGINT" },
    { target: 8060, signal: "SIGKILL" },
  ]);
});

test("terminateForegroundKeepBackground reports unverified members without adopting them", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 8200,
    leaderPid: 8200,
    leaderStartTime: "3000",
    memberStartTimes: { 8200: "3000" },
  };
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(8299, 8200, "9000")] }),
    readSingleProcess: () => ({ status: "gone" }),
    isSigintIgnored: () => "default",
    killTarget: (target, signal) => {
      kills.push({ target, signal });
    },
    waitMs: () => {},
  };
  const result = await terminateForegroundKeepBackground(identity, { graceMs: 10, pollMs: 5, ops });
  assert.equal(result.status, "unknown");
  assert.equal(result.detail, "unverified_group_members");
  assert.deepEqual(result.survivors.map((member) => member.pid), [8299]);
  assert.deepEqual(result.updatedIdentity, identity);
  assert.deepEqual(kills, []);
});

test("terminateForegroundKeepBackground does not signal reused identities", async () => {
  const identity: RecordedGroupIdentity = {
    pgid: 8300,
    leaderPid: 8300,
    leaderStartTime: "4000",
    memberStartTimes: { 8300: "4000" },
  };
  const kills: Array<{ target: number; signal: NodeJS.Signals | 0 }> = [];
  const ops: ProcessControlOps = {
    platform: "linux",
    scanGroup: () => ({ status: "ok", members: [makeMember(8300, 8300, "5000")] }),
    killTarget: (target, signal) => {
      kills.push({ target, signal });
    },
    waitMs: () => {},
  };
  const result = await terminateForegroundKeepBackground(identity, { ops });
  assert.equal(result.status, "reused");
  assert.deepEqual(kills, []);
});

test("checkRecordedProcessAlive distinguishes alive dead and unknown states", () => {
  const ok = (info: ProcMemberInfo): ProcessControlOps => ({
    readSingleProcess: () => ({ status: "ok", info }),
  });
  const alive = makeMember(7000, 7000, "12345");
  assert.equal(checkRecordedProcessAlive(7000, "12345", ok(alive)), "alive");
  assert.equal(checkRecordedProcessAlive(7000, "12345", ok(makeMember(7000, 7000, "12345", "Z"))), "dead");
  assert.equal(checkRecordedProcessAlive(7000, "12345", ok(makeMember(7000, 7000, "12345", "X"))), "dead");
  assert.equal(checkRecordedProcessAlive(7000, "12345", ok(makeMember(7000, 7000, "99999"))), "dead");
  const goneOps: ProcessControlOps = { readSingleProcess: () => ({ status: "gone" }) };
  assert.equal(checkRecordedProcessAlive(7000, "12345", goneOps), "dead");
  const deniedOps: ProcessControlOps = { readSingleProcess: () => ({ status: "error", reason: "EACCES" }) };
  assert.equal(checkRecordedProcessAlive(7000, "12345", deniedOps), "unknown");
  const epermErrorOps: ProcessControlOps = { readSingleProcess: () => ({ status: "error", reason: "EPERM" }) };
  assert.equal(checkRecordedProcessAlive(7000, "12345", epermErrorOps), "unknown");

  assert.equal(checkRecordedProcessAlive(7000, undefined, ok(alive)), "unknown");
  assert.equal(checkRecordedProcessAlive(7000, undefined, goneOps), "dead");
  assert.equal(checkRecordedProcessAlive(7000, undefined, deniedOps), "unknown");
  assert.equal(checkRecordedProcessAlive(7000, undefined, ok(makeMember(7000, 7000, "1", "Z"))), "dead");

  const darwinEsrch: ProcessControlOps = {
    platform: "darwin",
    killTarget: () => {
      throw errnoError("ESRCH");
    },
  };
  assert.equal(checkRecordedProcessAlive(7000, undefined, darwinEsrch), "dead");
  const darwinPerm: ProcessControlOps = {
    platform: "darwin",
    killTarget: () => {
      throw errnoError("EPERM");
    },
  };
  assert.equal(checkRecordedProcessAlive(7000, undefined, darwinPerm), "unknown");
  const darwinAlive: ProcessControlOps = { platform: "darwin", killTarget: () => {} };
  assert.equal(checkRecordedProcessAlive(7000, undefined, darwinAlive), "unknown");
  assert.equal(checkRecordedProcessAlive(7000, "12345", darwinPerm), "unknown");

  const live = readProcStatStrict(process.pid);
  assert.equal(live.status, "ok");
  if (live.status === "ok") {
    assert.equal(checkRecordedProcessAlive(process.pid, live.info.startTime), "alive");
    assert.equal(checkRecordedProcessAlive(process.pid, "0"), "dead");
    assert.equal(checkRecordedProcessAlive(process.pid), "unknown");
  }
});

test("parseSigintIgnoredMask evaluates 64-bit masks with BigInt", () => {
  assert.equal(parseSigintIgnoredMask("0000000000000000"), "default");
  assert.equal(parseSigintIgnoredMask("0000000000000002"), "ignored");
  assert.equal(parseSigintIgnoredMask("0000000180000002"), "ignored");
  assert.equal(parseSigintIgnoredMask("0000000180000000"), "default");
  assert.equal(parseSigintIgnoredMask("0000000100000002"), "ignored");
  assert.equal(parseSigintIgnoredMask("0000000100000000"), "default");
  assert.equal(parseSigintIgnoredMask("0000000080000000"), "default");
  assert.equal(parseSigintIgnoredMask("0000000080000002"), "ignored");
  assert.equal(parseSigintIgnoredMask("fffffffffffffffe"), "ignored");
  assert.equal(parseSigintIgnoredMask("fffffffffffffffd"), "default");
  assert.equal(parseSigintIgnoredMask(""), "unknown");
  assert.equal(parseSigintIgnoredMask("not-hex"), "unknown");
  assert.equal(parseSigintIgnoredMask("0x2"), "unknown");
});

test("readSigintIgnored uses injected results and reads real proc status", () => {
  const states = ["ignored", "default", "gone", "unknown"] as const;
  for (const state of states) {
    const ops: ProcessControlOps = { isSigintIgnored: (pid) => (pid === 9100 ? state : "unknown") };
    assert.equal(readSigintIgnored(9100, ops), state);
  }
  const real = readSigintIgnored(process.pid);
  assert.ok(real === "default" || real === "ignored");
});

test("TrackedProcessGroup exposes an explicit lifecycle contract defaulting to background", () => {
  const foreground: TrackedProcessLifecycle = "foreground";
  const background: TrackedProcessLifecycle = "background";
  const group: TrackedProcessGroup = {
    pid: 4300,
    pgid: 4300,
    command: "sleep 1",
    startedAt: "2026-01-01T00:00:00.000Z",
    lifecycle: foreground,
  };
  const retained: TrackedProcessGroup = {
    pid: 4301,
    pgid: 4301,
    command: "sleep 1",
    startedAt: "2026-01-01T00:00:00.000Z",
    lifecycle: background,
  };
  const defaulted: TrackedProcessGroup = {
    pid: 4302,
    pgid: 4302,
    command: "sleep 1",
    startedAt: "2026-01-01T00:00:00.000Z",
  };
  assert.equal(group.lifecycle, "foreground");
  assert.equal(retained.lifecycle, "background");
  assert.equal(defaulted.lifecycle ?? "background", "background");
});

test("terminateGroupVerified cleans up a real child group with zero residue", async () => {
  let child: ChildProcess | undefined;
  try {
    child = spawn(
      process.execPath,
      ["-e", "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1000);"],
      { detached: true, stdio: ["ignore", "pipe", "ignore"] },
    );
    const pid = child.pid;
    assert.equal(typeof pid, "number");
    if (typeof pid !== "number") throw new Error("failed to spawn child process");
    let output = "";
    const ready = withTimeout(
      new Promise<void>((resolve, reject) => {
        child?.stdout?.on("data", (chunk: Buffer) => {
          output += chunk.toString();
          if (output.includes("ready")) resolve();
        });
        child?.once("error", reject);
        child?.once("exit", (code, signal) => {
          if (!output.includes("ready")) reject(new Error(`child exited before ready: ${code}/${signal}`));
        });
      }),
      3000,
      "child ready",
    );
    await ready;

    let leader: ProcMemberInfo | undefined;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const read = readProcStatStrict(pid);
      if (read.status === "ok") {
        leader = read.info;
        break;
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    assert.notEqual(leader, undefined);
    if (leader === undefined) throw new Error("failed to read child stat");

    const identity = snapshotGroupIdentity(pid, { leaderPid: pid }, [leader]);
    const result = await withTimeout(
      terminateGroupVerified(identity, { graceMs: 150, killWaitMs: 600, pollMs: 20 }),
      4000,
      "terminateGroupVerified",
    );
    assert.equal(result.status, "terminated");
    assert.equal(result.escalated, true);
    assert.equal(result.remainingCount, 0);
    await waitForChildExit(child, 1000);
    assert.equal(scanProcessGroup(pid).status, "gone");
    assert.equal(readProcStatStrict(pid).status, "gone");
  } finally {
    if (child !== undefined && typeof child.pid === "number") {
      const pid = child.pid;
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
      try {
        await waitForChildExit(child, 1000);
      } catch {}
    }
  }
});
