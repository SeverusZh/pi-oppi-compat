import { test } from "node:test";
import assert from "node:assert/strict";
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FULL_LOG_SUFFIX,
  LEASE_SCHEMA_VERSION,
  LEASE_SUFFIX,
  OWN_LOG_PREFIX,
  RUN_LOG_SUFFIX,
  SUBDIR_NAME,
  ensurePrivateOutputDir,
  evaluateLeaseFile,
  isOwnFullLogFileName,
  isOwnLeaseFileName,
  isOwnLogFileName,
  leasePathFor,
  pruneOutputLogs,
  publishFullLogWithLease,
  safeUnlinkOwnFile,
  unlinkOwnFileChecked,
  writeLeaseAtomic,
  type OutputLogLease,
} from "../src/output-lease.ts";
import type { ProcMemberInfo, ProcScanOutcome, ProcessControlOps } from "../src/process-control.ts";

type RunningLease = Extract<OutputLogLease, { kind: "running" }>;
type BackgroundLease = Extract<OutputLogLease, { kind: "background" }>;

async function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "pi-oppi-output-lease-test-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runningLease(token: string, overrides: Partial<RunningLease> = {}): RunningLease {
  return {
    schemaVersion: LEASE_SCHEMA_VERSION,
    kind: "running",
    token,
    ownerPid: process.pid,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function backgroundLease(token: string, overrides: Partial<BackgroundLease> = {}): BackgroundLease {
  return {
    schemaVersion: LEASE_SCHEMA_VERSION,
    kind: "background",
    token,
    pgid: 424242,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function member(pid: number, pgrp: number, startTime: string, state = "S"): ProcMemberInfo {
  return { pid, pgrp, state, startTime };
}

function writeLeaseJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
}

function tempDirEntries(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.includes(".tmp-"));
}

test("lease naming helpers enforce own prefix and exact suffixes", () => {
  assert.equal(OWN_LOG_PREFIX, "pi-oppi-compat-");
  assert.equal(RUN_LOG_SUFFIX, ".run.log");
  assert.equal(FULL_LOG_SUFFIX, ".full.log");
  assert.equal(LEASE_SUFFIX, ".lease");
  assert.equal(LEASE_SCHEMA_VERSION, 2);
  assert.equal(SUBDIR_NAME, ".pi-oppi-compat-output");
  assert.equal(leasePathFor("/logs/a.full.log"), "/logs/a.full.log.lease");

  const run = `${OWN_LOG_PREFIX}token${RUN_LOG_SUFFIX}`;
  const full = `${OWN_LOG_PREFIX}token${FULL_LOG_SUFFIX}`;
  const runLease = `${run}${LEASE_SUFFIX}`;
  const fullLease = `${full}${LEASE_SUFFIX}`;
  assert.equal(isOwnLogFileName(run), true);
  assert.equal(isOwnLogFileName(full), true);
  assert.equal(isOwnLogFileName(fullLease), false);
  assert.equal(isOwnLogFileName("other.full.log"), false);
  assert.equal(isOwnLogFileName(`${OWN_LOG_PREFIX}.full.log`), false);
  assert.equal(isOwnFullLogFileName(full), true);
  assert.equal(isOwnFullLogFileName(run), false);
  assert.equal(isOwnFullLogFileName("other.full.log"), false);
  assert.equal(isOwnLeaseFileName(fullLease), true);
  assert.equal(isOwnLeaseFileName(runLease), true);
  assert.equal(isOwnLeaseFileName(full), false);
  assert.equal(isOwnLeaseFileName(`${OWN_LOG_PREFIX}.lease`), false);
  assert.equal(isOwnLeaseFileName("other.full.log.lease"), false);
  assert.equal(isOwnLeaseFileName(`${fullLease}.tmp`), false);
});

test("writeLeaseAtomic writes private JSON atomically and rethrows without temp leftovers", async () => {
  await withTempDir(async (dir) => {
    const leasePath = leasePathFor(join(dir, `${OWN_LOG_PREFIX}atomic${FULL_LOG_SUFFIX}`));
    const lease = runningLease("atomic");
    writeLeaseAtomic(leasePath, lease);
    assert.equal(statSync(leasePath).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(leasePath, "utf8")), lease);
    assert.deepEqual(tempDirEntries(dir), []);

    const updated = runningLease("atomic-two");
    writeLeaseAtomic(leasePath, updated);
    assert.deepEqual(JSON.parse(readFileSync(leasePath, "utf8")), updated);
    assert.deepEqual(tempDirEntries(dir), []);

    const blockedLeasePath = leasePathFor(join(dir, `${OWN_LOG_PREFIX}blocked${FULL_LOG_SUFFIX}`));
    mkdirSync(blockedLeasePath, { mode: 0o700 });
    assert.throws(() => writeLeaseAtomic(blockedLeasePath, lease), (error: unknown) => error instanceof Error);
    assert.equal(statSync(blockedLeasePath).isDirectory(), true);
    assert.deepEqual(tempDirEntries(dir), []);

    const invalidPath = join(dir, "missing-parent", `lease${LEASE_SUFFIX}`);
    assert.throws(() => writeLeaseAtomic(invalidPath, lease), (error: unknown) => error instanceof Error);

    const readonlyDir = join(dir, "readonly");
    mkdirSync(readonlyDir, { mode: 0o500 });
    chmodSync(readonlyDir, 0o500);
    try {
      if (process.getuid?.() !== 0) {
        const readonlyLease = join(readonlyDir, `${OWN_LOG_PREFIX}ro${FULL_LOG_SUFFIX}${LEASE_SUFFIX}`);
        assert.throws(() => writeLeaseAtomic(readonlyLease, lease), (error: unknown) => error instanceof Error);
        assert.deepEqual(readdirSync(readonlyDir), []);
      }
    } finally {
      chmodSync(readonlyDir, 0o700);
    }
  });
});

test("writeLeaseAtomic never deletes a pre-existing temp path when exclusive create fails", async () => {
  await withTempDir(async (dir) => {
    const leasePath = leasePathFor(join(dir, `${OWN_LOG_PREFIX}eexist${FULL_LOG_SUFFIX}`));
    const fixedNow = 1_700_000_000_000;
    const originalNow = Date.now;
    Date.now = () => fixedNow;
    try {
      const preexisting = new Map<string, string>();
      let exclusiveError: unknown;
      for (let start = 1; start <= 4096 && exclusiveError === undefined; start += 64) {
        for (let sequence = start; sequence < start + 64; sequence++) {
          const tmpPath = `${leasePath}.tmp-${process.pid}-${fixedNow}-${sequence}`;
          if (preexisting.has(tmpPath)) continue;
          const content = `sentinel-${sequence}`;
          writeFileSync(tmpPath, content, { mode: 0o600 });
          preexisting.set(tmpPath, content);
        }
        try {
          writeLeaseAtomic(leasePath, runningLease("eexist"));
        } catch (error) {
          exclusiveError = error;
        }
        if (exclusiveError === undefined) {
          rmSync(leasePath, { force: true });
        }
      }
      assert.ok(exclusiveError instanceof Error, "expected exclusive temp creation to fail with EEXIST");
      assert.equal((exclusiveError as NodeJS.ErrnoException).code, "EEXIST");
      assert.equal(existsSync(leasePath), false);
      for (const [tmpPath, content] of preexisting) {
        assert.equal(existsSync(tmpPath), true, `pre-existing temp path must not be removed: ${tmpPath}`);
        assert.equal(readFileSync(tmpPath, "utf8"), content);
      }
    } finally {
      Date.now = originalNow;
    }
  });
});

test("writeLeaseAtomic closes the fd at most once and aggregates close and cleanup failures", async () => {
  const scenarios = [
    { label: "main-close", failFsync: false, expected: [/injected close failure/, /injected unlink failure/] },
    {
      label: "cleanup-close",
      failFsync: true,
      expected: [/injected fsync failure/, /injected close failure/, /injected unlink failure/],
    },
  ] as const;
  for (const scenario of scenarios) {
    await withTempDir(async (dir) => {
      const leasePath = leasePathFor(join(dir, `${OWN_LOG_PREFIX}${scenario.label}${FULL_LOG_SUFFIX}`));
      const originalCloseSync = fs.closeSync;
      const originalUnlinkSync = fs.unlinkSync;
      const originalFsyncSync = fs.fsyncSync;
      let closeCalls = 0;
      fs.closeSync = ((_fd: number): void => {
        closeCalls += 1;
        throw new Error("injected close failure");
      }) as typeof fs.closeSync;
      fs.unlinkSync = ((_path: Parameters<typeof fs.unlinkSync>[0]): void => {
        throw new Error("injected unlink failure");
      }) as typeof fs.unlinkSync;
      if (scenario.failFsync) {
        fs.fsyncSync = ((_fd: number): void => {
          throw new Error("injected fsync failure");
        }) as typeof fs.fsyncSync;
      }
      try {
        assert.throws(
          () => writeLeaseAtomic(leasePath, runningLease(scenario.label)),
          (error: unknown) => {
            if (!(error instanceof Error)) return false;
            for (const pattern of scenario.expected) assert.match(error.message, pattern);
            assert.ok(error.cause instanceof Error);
            return true;
          },
        );
        assert.equal(closeCalls, 1, `closeSync must never be called twice for the same fd (${scenario.label})`);
        assert.equal(existsSync(leasePath), false);
        assert.equal(tempDirEntries(dir).length, 1, "failed cleanup leaves the temp file visible");
      } finally {
        fs.closeSync = originalCloseSync;
        fs.unlinkSync = originalUnlinkSync;
        fs.fsyncSync = originalFsyncSync;
      }
    });
  }
});

test("writeLeaseAtomic refuses to delete a replaced temp path and reports the identity mismatch", async () => {
  for (const mode of ["different-inode", "symlink"] as const) {
    await withTempDir(async (dir) => {
      const leasePath = leasePathFor(join(dir, `${OWN_LOG_PREFIX}replaced-${mode}${FULL_LOG_SUFFIX}`));
      const originalFsyncSync = fs.fsyncSync;
      const backupPath = join(dir, `original-temp-${mode}`);
      const targetPath = join(dir, `symlink-target-${mode}.txt`);
      let replacedPath = "";
      fs.fsyncSync = ((fd: number): void => {
        originalFsyncSync(fd);
        const tmpName = readdirSync(dir).find((name: string) => name.includes(".tmp-"));
        assert.ok(tmpName, "expected a temp file during lease write");
        replacedPath = join(dir, tmpName);
        fs.renameSync(replacedPath, backupPath);
        if (mode === "different-inode") {
          writeFileSync(replacedPath, "replacement payload", { mode: 0o600 });
        } else {
          writeFileSync(targetPath, "symlink target payload", { mode: 0o600 });
          symlinkSync(targetPath, replacedPath);
        }
        throw new Error("injected fsync failure after temp replacement");
      }) as typeof fs.fsyncSync;
      try {
        assert.throws(
          () => writeLeaseAtomic(leasePath, runningLease(`replaced-${mode}`)),
          (error: unknown) => {
            if (!(error instanceof Error)) return false;
            assert.match(error.message, /injected fsync failure after temp replacement/);
            assert.match(error.message, /refusing to remove temp path/);
            assert.match(error.message, /file identity/);
            assert.ok(error.message.includes(replacedPath));
            return true;
          },
        );
        assert.ok(replacedPath.length > 0);
        assert.equal(existsSync(leasePath), false);
        assert.equal(existsSync(backupPath), true, "original temp file must remain untouched");
        if (mode === "different-inode") {
          assert.equal(lstatSync(replacedPath).isSymbolicLink(), false);
          assert.equal(readFileSync(replacedPath, "utf8"), "replacement payload");
        } else {
          assert.equal(lstatSync(replacedPath).isSymbolicLink(), true);
          assert.equal(readFileSync(targetPath, "utf8"), "symlink target payload");
        }
      } finally {
        fs.fsyncSync = originalFsyncSync;
      }
    });
  }
});

test("publishFullLogWithLease reports run lease cleanup failures and rollback failures", async () => {
  await withTempDir(async (dir) => {
    const lease = backgroundLease("cleanup-fails", { pgid: 4555, leaderPid: 4555, leaderStartTime: "12" });

    const cleanupToken = "cleanup-dir";
    const runLogPath = join(dir, `${OWN_LOG_PREFIX}${cleanupToken}${RUN_LOG_SUFFIX}`);
    const fullLogPath = join(dir, `${OWN_LOG_PREFIX}${cleanupToken}${FULL_LOG_SUFFIX}`);
    const runLeasePath = leasePathFor(runLogPath);
    writeFileSync(runLogPath, "cleanup payload", { mode: 0o600 });
    mkdirSync(runLeasePath, { mode: 0o700 });
    const cleanupResult = publishFullLogWithLease({ runLogPath, fullLogPath, outputDir: dir });
    assert.equal(cleanupResult.ok, true);
    if (cleanupResult.ok) {
      assert.equal(cleanupResult.fullLogPath, fullLogPath);
      assert.equal(cleanupResult.leaseWritten, false);
      assert.ok(cleanupResult.cleanupError?.includes(runLeasePath), "cleanup failure must be reported");
    }
    assert.equal(lstatSync(runLeasePath).isDirectory(), true);
    assert.equal(readFileSync(fullLogPath, "utf8"), "cleanup payload");

    const rollbackToken = "rollback-fails";
    const rollbackRun = join(dir, `${OWN_LOG_PREFIX}${rollbackToken}${RUN_LOG_SUFFIX}`);
    const rollbackFull = join(dir, `${OWN_LOG_PREFIX}${rollbackToken}${FULL_LOG_SUFFIX}`);
    const rollbackLeasePath = leasePathFor(rollbackFull);
    writeFileSync(rollbackRun, "rollback payload", { mode: 0o600 });
    writeLeaseJson(leasePathFor(rollbackRun), runningLease(rollbackToken));
    mkdirSync(rollbackFull, { mode: 0o700 });
    const otherDir = join(dir, "other-output-dir");
    mkdirSync(otherDir, { mode: 0o700 });
    const rollbackResult = publishFullLogWithLease({
      runLogPath: rollbackRun,
      fullLogPath: rollbackFull,
      outputDir: otherDir,
      backgroundLease: lease,
    });
    assert.equal(rollbackResult.ok, false);
    if (!rollbackResult.ok) {
      assert.ok(rollbackResult.error.length > 0);
      assert.ok(rollbackResult.rollbackError?.includes(rollbackLeasePath), "rollback failure must be reported");
    }
    assert.equal(existsSync(rollbackLeasePath), true, "failed rollback must leave the lease visible");
    assert.equal(existsSync(rollbackRun), true);
    assert.deepEqual(tempDirEntries(dir), []);
  });
});

test("unlinkOwnFileChecked distinguishes removal, missing paths, skipped paths, and errors", async () => {
  await withTempDir(async (dir) => {
    const ownLog = join(dir, `${OWN_LOG_PREFIX}checked${FULL_LOG_SUFFIX}`);
    assert.deepEqual(unlinkOwnFileChecked(ownLog, dir), { status: "missing" });
    writeFileSync(ownLog, "data", { mode: 0o600 });
    assert.deepEqual(unlinkOwnFileChecked(ownLog, dir), { status: "removed" });
    const directoryPath = join(dir, `${OWN_LOG_PREFIX}checked-dir${FULL_LOG_SUFFIX}`);
    mkdirSync(directoryPath, { mode: 0o700 });
    assert.equal(unlinkOwnFileChecked(directoryPath, dir).status, "skipped");
    const foreign = join(dir, "foreign.full.log");
    writeFileSync(foreign, "foreign", { mode: 0o600 });
    assert.equal(unlinkOwnFileChecked(foreign, dir).status, "skipped");
    const linkPath = join(dir, `${OWN_LOG_PREFIX}checked-link${RUN_LOG_SUFFIX}`);
    symlinkSync(ownLog, linkPath);
    assert.equal(unlinkOwnFileChecked(linkPath, dir).status, "skipped");
    const missingParent = join(dir, "missing-dir", `${OWN_LOG_PREFIX}ghost${FULL_LOG_SUFFIX}`);
    assert.equal(unlinkOwnFileChecked(missingParent, join(dir, "missing-dir")).status, "missing");
  });
});

test("ensurePrivateOutputDir falls back to the default for shared roots and rejects unsafe defaults", async () => {
  await withTempDir(async (dir) => {
    const sharedRoots = ["/", "/tmp", "/private/tmp", "/var/tmp", "/dev/shm", tmpdir()];
    for (const [index, sharedRoot] of sharedRoots.entries()) {
      const fallback = join(dir, `fallback-${index}`);
      const result = ensurePrivateOutputDir(sharedRoot, fallback);
      assert.deepEqual(result, { dir: fallback, created: true, usedSubdir: false });
      assert.equal(statSync(fallback).mode & 0o777, 0o700);
    }

    const validDefaultDir = join(dir, "valid-default-for-shared-root");
    assert.deepEqual(ensurePrivateOutputDir("/tmp", validDefaultDir), {
      dir: validDefaultDir,
      created: true,
      usedSubdir: false,
    });
    assert.equal(statSync(validDefaultDir).mode & 0o777, 0o700);

    const userDir = join(dir, "user-0750");
    mkdirSync(userDir, { mode: 0o750 });
    chmodSync(userDir, 0o750);
    const defaultDir = join(dir, "default-private");
    const subdirResult = ensurePrivateOutputDir(userDir, defaultDir);
    assert.deepEqual(subdirResult, { dir: join(userDir, SUBDIR_NAME), created: true, usedSubdir: true });
    assert.equal(statSync(userDir).mode & 0o777, 0o750, "existing user directory must not be chmod-ed");

    const privateUserDir = join(dir, "user-0700");
    mkdirSync(privateUserDir, { mode: 0o700 });
    chmodSync(privateUserDir, 0o700);
    assert.deepEqual(ensurePrivateOutputDir(privateUserDir, defaultDir), {
      dir: privateUserDir,
      created: false,
      usedSubdir: false,
    });

    for (const sharedRoot of sharedRoots) {
      assert.throws(() => ensurePrivateOutputDir(sharedRoot, sharedRoot), /shared temporary/);
    }
    const limits = { maxLogFiles: 1, maxLogBytes: 1, maxLogAgeDays: 1 };
    assert.throws(() => ensurePrivateOutputDir("/tmp", limits), /shared temporary/);
    assert.throws(() => ensurePrivateOutputDir("/var/tmp", limits), /shared temporary/);
  });
});

test("publishFullLogWithLease publishes target lease before rename and cleans the run lease", async () => {
  await withTempDir(async (dir) => {
    const token = "publish-ok";
    const runLogPath = join(dir, `${OWN_LOG_PREFIX}${token}${RUN_LOG_SUFFIX}`);
    const fullLogPath = join(dir, `${OWN_LOG_PREFIX}${token}${FULL_LOG_SUFFIX}`);
    writeFileSync(runLogPath, "full payload", { mode: 0o600 });
    writeLeaseJson(leasePathFor(runLogPath), runningLease(token));
    const lease = backgroundLease(token, {
      pgid: 4321,
      leaderPid: 4321,
      leaderStartTime: "99",
      memberStartTimes: { 4321: "99" },
    });

    const result = publishFullLogWithLease({ runLogPath, fullLogPath, outputDir: dir, backgroundLease: lease });
    assert.deepEqual(result, { ok: true, fullLogPath, leaseWritten: true });
    assert.equal(existsSync(runLogPath), false);
    assert.equal(readFileSync(fullLogPath, "utf8"), "full payload");
    assert.deepEqual(JSON.parse(readFileSync(leasePathFor(fullLogPath), "utf8")), lease);
    assert.equal("ownerPid" in lease, false);
    assert.equal(existsSync(leasePathFor(runLogPath)), false);
    assert.equal(statSync(leasePathFor(fullLogPath)).mode & 0o777, 0o600);
    assert.deepEqual(tempDirEntries(dir), []);

    const tokenTwo = "publish-no-background";
    const runTwo = join(dir, `${OWN_LOG_PREFIX}${tokenTwo}${RUN_LOG_SUFFIX}`);
    const fullTwo = join(dir, `${OWN_LOG_PREFIX}${tokenTwo}${FULL_LOG_SUFFIX}`);
    writeFileSync(runTwo, "payload two", { mode: 0o600 });
    writeLeaseJson(leasePathFor(runTwo), runningLease(tokenTwo));
    const resultTwo = publishFullLogWithLease({ runLogPath: runTwo, fullLogPath: fullTwo, outputDir: dir });
    assert.deepEqual(resultTwo, { ok: true, fullLogPath: fullTwo, leaseWritten: false });
    assert.equal(existsSync(runTwo), false);
    assert.equal(existsSync(fullTwo), true);
    assert.equal(existsSync(leasePathFor(fullTwo)), false);
    assert.equal(existsSync(leasePathFor(runTwo)), false);
  });
});

test("publishFullLogWithLease fails closed when lease writing fails and rolls back on rename failure", async () => {
  await withTempDir(async (dir) => {
    const lease = backgroundLease("publish-fail", { pgid: 4444, leaderPid: 4444, leaderStartTime: "11" });

    const tokenOne = "lease-write-fails";
    const runOne = join(dir, `${OWN_LOG_PREFIX}${tokenOne}${RUN_LOG_SUFFIX}`);
    const fullOne = join(dir, `${OWN_LOG_PREFIX}${tokenOne}${FULL_LOG_SUFFIX}`);
    writeFileSync(runOne, "payload one", { mode: 0o600 });
    writeLeaseJson(leasePathFor(runOne), runningLease(tokenOne));
    mkdirSync(leasePathFor(fullOne), { mode: 0o700 });
    const failedLease = publishFullLogWithLease({ runLogPath: runOne, fullLogPath: fullOne, outputDir: dir, backgroundLease: lease });
    assert.equal(failedLease.ok, false);
    if (!failedLease.ok) assert.ok(failedLease.error.length > 0);
    assert.equal(existsSync(runOne), true, "run log must stay private when target lease cannot be written");
    assert.equal(readFileSync(runOne, "utf8"), "payload one");
    assert.equal(existsSync(fullOne), false, "full log must not be exposed without its lease");
    assert.equal(existsSync(leasePathFor(runOne)), true);
    assert.equal(lstatSync(leasePathFor(fullOne)).isDirectory(), true);
    assert.deepEqual(tempDirEntries(dir), []);

    const tokenTwo = "rename-fails";
    const runTwo = join(dir, `${OWN_LOG_PREFIX}${tokenTwo}${RUN_LOG_SUFFIX}`);
    const fullTwo = join(dir, `${OWN_LOG_PREFIX}${tokenTwo}${FULL_LOG_SUFFIX}`);
    writeFileSync(runTwo, "payload two", { mode: 0o600 });
    writeLeaseJson(leasePathFor(runTwo), runningLease(tokenTwo));
    mkdirSync(fullTwo, { mode: 0o700 });
    const failedRename = publishFullLogWithLease({ runLogPath: runTwo, fullLogPath: fullTwo, outputDir: dir, backgroundLease: lease });
    assert.equal(failedRename.ok, false);
    if (!failedRename.ok) assert.ok(failedRename.error.length > 0);
    assert.equal(existsSync(runTwo), true);
    assert.equal(lstatSync(fullTwo).isDirectory(), true);
    assert.equal(existsSync(leasePathFor(fullTwo)), false, "prepublished lease must be rolled back after rename failure");
    assert.equal(existsSync(leasePathFor(runTwo)), true, "run lease must survive until the full log is published");
    assert.deepEqual(tempDirEntries(dir), []);
  });
});

test("evaluateLeaseFile treats missing, corrupt, unsupported, and unreadable leases as fail-closed states", async () => {
  await withTempDir(async (dir) => {
    assert.deepEqual(evaluateLeaseFile(join(dir, "absent.lease")), { status: "missing" });

    const badJson = join(dir, "bad-json.lease");
    writeFileSync(badJson, "{not valid json", { mode: 0o600 });
    const badJsonResult = evaluateLeaseFile(badJson);
    assert.equal(badJsonResult.status, "unknown");
    assert.equal(typeof badJsonResult.detail, "string");

    const oldVersion = join(dir, "old-version.lease");
    writeLeaseJson(oldVersion, { schemaVersion: 1, kind: "running", token: "old", ownerPid: 1, createdAt: "2026-01-01" });
    const oldVersionResult = evaluateLeaseFile(oldVersion);
    assert.equal(oldVersionResult.status, "unknown");
    assert.equal(oldVersionResult.lease, undefined);

    const missingField = join(dir, "missing-field.lease");
    writeLeaseJson(missingField, {
      schemaVersion: LEASE_SCHEMA_VERSION,
      kind: "background",
      token: "missing-pgid",
      createdAt: "2026-01-01",
    });
    assert.equal(evaluateLeaseFile(missingField).status, "unknown");

    const readError = join(dir, "read-error.lease");
    mkdirSync(readError, { mode: 0o700 });
    const readErrorResult = evaluateLeaseFile(readError);
    assert.equal(readErrorResult.status, "unknown");
    assert.equal(typeof readErrorResult.detail, "string");
  });
});

test("evaluateLeaseFile checks background leases only by group identity", async () => {
  await withTempDir(async (dir) => {
    const leasePath = join(dir, "background.lease");
    const lease = backgroundLease("background", {
      pgid: 600,
      leaderPid: 600,
      leaderStartTime: "50",
      memberStartTimes: { 600: "50" },
    });
    writeLeaseAtomic(leasePath, lease);

    const deadResult = evaluateLeaseFile(leasePath, { scanGroup: () => ({ status: "gone" }) });
    assert.equal(deadResult.status, "dead");
    assert.deepEqual(deadResult.lease, lease);
    assert.ok(process.pid > 0);

    const activeOps: ProcessControlOps = {
      scanGroup: () => ({ status: "ok", members: [member(600, 600, "50")] }),
    };
    const activeResult = evaluateLeaseFile(leasePath, activeOps);
    assert.equal(activeResult.status, "active");

    const errorOps: ProcessControlOps = {
      scanGroup: () => ({ status: "error", reason: "proc_root_read_failed:EACCES" }),
    };
    const errorResult = evaluateLeaseFile(leasePath, errorOps);
    assert.equal(errorResult.status, "unknown");
    assert.ok(errorResult.detail?.includes("proc_root_read_failed"));

    const unverifiedOps: ProcessControlOps = {
      scanGroup: () => ({ status: "ok", members: [member(601, 600, "51")] }),
    };
    assert.equal(evaluateLeaseFile(leasePath, unverifiedOps).status, "unknown");

    const reusedOps: ProcessControlOps = {
      scanGroup: () => ({ status: "ok", members: [member(600, 600, "999")] }),
    };
    assert.equal(evaluateLeaseFile(leasePath, reusedOps).status, "dead");

    const throwingOps: ProcessControlOps = {
      scanGroup: () => {
        throw new Error("proc scan exploded");
      },
    };
    assert.equal(evaluateLeaseFile(leasePath, throwingOps).status, "unknown");
  });
});

test("evaluateLeaseFile evaluates running leases by owner with group identity fallback", async () => {
  await withTempDir(async (dir) => {
    const leasePath = join(dir, "running.lease");
    const lease = runningLease("running", {
      ownerPid: 9001,
      ownerStartTime: "777",
      pgid: 500,
      leaderPid: 500,
      leaderStartTime: "42",
      memberStartTimes: { 500: "42" },
    });
    writeLeaseAtomic(leasePath, lease);

    const aliveOps: ProcessControlOps = {
      readSingleProcess: () => ({ status: "ok", info: member(9001, 9001, "777") }),
      scanGroup: () => ({ status: "gone" }),
    };
    assert.equal(evaluateLeaseFile(leasePath, aliveOps).status, "active");

    const deadLease = runningLease("running-dead", { ownerPid: 9002, ownerStartTime: "778" });
    writeLeaseAtomic(leasePath, deadLease);
    const goneOps: ProcessControlOps = { readSingleProcess: () => ({ status: "gone" }) };
    assert.equal(evaluateLeaseFile(leasePath, goneOps).status, "dead");

    const deadWithGroupLease = runningLease("running-dead-group", {
      ownerPid: 9003,
      ownerStartTime: "779",
      pgid: 501,
      leaderPid: 501,
      leaderStartTime: "43",
    });
    writeLeaseAtomic(leasePath, deadWithGroupLease);
    const groupAliveOps: ProcessControlOps = {
      readSingleProcess: () => ({ status: "gone" }),
      scanGroup: () => ({ status: "ok", members: [member(501, 501, "43")] }),
    };
    assert.equal(evaluateLeaseFile(leasePath, groupAliveOps).status, "active");

    const groupUnknownOps: ProcessControlOps = {
      readSingleProcess: () => ({ status: "gone" }),
      scanGroup: () => ({ status: "error", reason: "proc_scan_incomplete:1" }),
    };
    assert.equal(evaluateLeaseFile(leasePath, groupUnknownOps).status, "unknown");

    const groupExitedOps: ProcessControlOps = {
      readSingleProcess: () => ({ status: "gone" }),
      scanGroup: () => ({ status: "gone" }),
    };
    assert.equal(evaluateLeaseFile(leasePath, groupExitedOps).status, "dead");

    const ownerErrorOps: ProcessControlOps = {
      readSingleProcess: () => ({ status: "error", reason: "proc_stat_read_failed:EACCES" }),
    };
    const ownerError = evaluateLeaseFile(leasePath, ownerErrorOps);
    assert.equal(ownerError.status, "unknown");
    assert.equal(ownerError.detail, "owner_status_unknown");

    const throwingOps: ProcessControlOps = {
      readSingleProcess: () => {
        throw new Error("proc read exploded");
      },
    };
    assert.equal(evaluateLeaseFile(leasePath, throwingOps).status, "unknown");
  });
});

test("safeUnlinkOwnFile refuses directories, symlinks, foreign names, and wrong directories", async () => {
  await withTempDir(async (dir) => {
    const ownLog = join(dir, `${OWN_LOG_PREFIX}safe${FULL_LOG_SUFFIX}`);
    writeFileSync(ownLog, "data", { mode: 0o600 });
    assert.equal(safeUnlinkOwnFile(ownLog, dir), true);
    assert.equal(existsSync(ownLog), false);
    assert.equal(safeUnlinkOwnFile(ownLog, dir), false);

    const ownLease = leasePathFor(join(dir, `${OWN_LOG_PREFIX}safe${RUN_LOG_SUFFIX}`));
    writeFileSync(ownLease, "{}", { mode: 0o600 });
    assert.equal(safeUnlinkOwnFile(ownLease, dir), true);
    assert.equal(existsSync(ownLease), false);

    const directoryPath = join(dir, `${OWN_LOG_PREFIX}dir${FULL_LOG_SUFFIX}`);
    mkdirSync(directoryPath, { mode: 0o700 });
    const child = join(directoryPath, "keep.txt");
    writeFileSync(child, "keep");
    assert.equal(safeUnlinkOwnFile(directoryPath, dir), false);
    assert.equal(statSync(directoryPath).isDirectory(), true);
    assert.equal(readFileSync(child, "utf8"), "keep");

    const target = join(dir, "target.txt");
    writeFileSync(target, "precious");
    const linkLog = join(dir, `${OWN_LOG_PREFIX}link${FULL_LOG_SUFFIX}`);
    symlinkSync(target, linkLog);
    assert.equal(safeUnlinkOwnFile(linkLog, dir), false);
    assert.equal(lstatSync(linkLog).isSymbolicLink(), true);
    assert.equal(readFileSync(target, "utf8"), "precious");
    const linkLease = leasePathFor(join(dir, `${OWN_LOG_PREFIX}link${RUN_LOG_SUFFIX}`));
    symlinkSync(target, linkLease);
    assert.equal(safeUnlinkOwnFile(linkLease, dir), false);
    assert.equal(lstatSync(linkLease).isSymbolicLink(), true);
    assert.equal(readFileSync(target, "utf8"), "precious");

    const foreign = join(dir, "foreign.full.log");
    writeFileSync(foreign, "foreign");
    assert.equal(safeUnlinkOwnFile(foreign, dir), false);
    assert.equal(readFileSync(foreign, "utf8"), "foreign");

    const otherDir = join(dir, "other");
    mkdirSync(otherDir, { mode: 0o700 });
    const ownElsewhere = join(otherDir, `${OWN_LOG_PREFIX}elsewhere${FULL_LOG_SUFFIX}`);
    writeFileSync(ownElsewhere, "elsewhere");
    assert.equal(safeUnlinkOwnFile(ownElsewhere, dir), false);
    assert.equal(existsSync(ownElsewhere), true);
  });
});

test("ensurePrivateOutputDir creates 0700 dirs atomically and never chmods existing dirs", async () => {
  await withTempDir(async (dir) => {
    const defaultDir = join(dir, "default-output");
    const fresh = join(dir, "nested", "fresh-output");
    const freshResult = ensurePrivateOutputDir(fresh, defaultDir);
    assert.deepEqual(freshResult, { dir: fresh, created: true, usedSubdir: false });
    assert.equal(statSync(fresh).mode & 0o777, 0o700);

    const existing = join(dir, "existing-0755");
    mkdirSync(existing, { mode: 0o755 });
    chmodSync(existing, 0o755);
    const existingResult = ensurePrivateOutputDir(existing, defaultDir);
    assert.deepEqual(existingResult, { dir: join(existing, SUBDIR_NAME), created: true, usedSubdir: true });
    assert.equal(statSync(existing).mode & 0o777, 0o755, "existing directory must never be chmod-ed");
    assert.equal(statSync(existingResult.dir).mode & 0o777, 0o700);

    const secondResult = ensurePrivateOutputDir(existing, defaultDir);
    assert.deepEqual(secondResult, { dir: join(existing, SUBDIR_NAME), created: false, usedSubdir: true });
    assert.equal(statSync(existing).mode & 0o777, 0o755);

    const privateExisting = join(dir, "existing-0700");
    mkdirSync(privateExisting, { mode: 0o700 });
    chmodSync(privateExisting, 0o700);
    const before = statSync(privateExisting, { bigint: true }).ctimeNs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const privateResult = ensurePrivateOutputDir(privateExisting, defaultDir);
    assert.deepEqual(privateResult, { dir: privateExisting, created: false, usedSubdir: false });
    const after = statSync(privateExisting, { bigint: true }).ctimeNs;
    assert.equal(after, before, "EEXIST must not chmod an existing 0700 directory");

    const tmpFallback = ensurePrivateOutputDir(tmpdir(), defaultDir);
    assert.deepEqual(tmpFallback, { dir: defaultDir, created: true, usedSubdir: false });
    assert.equal(statSync(defaultDir).mode & 0o777, 0o700);

    const rootDefault = join(dir, "root-default");
    const rootFallback = ensurePrivateOutputDir("/", rootDefault);
    assert.deepEqual(rootFallback, { dir: rootDefault, created: true, usedSubdir: false });
    assert.equal(statSync(rootDefault).mode & 0o777, 0o700);

    const dangerousDefault = join(tmpdir(), "");
    assert.throws(() => ensurePrivateOutputDir(tmpdir(), dangerousDefault), /shared temporary/);
    assert.throws(() => ensurePrivateOutputDir("", ""), /shared temporary/);
  });
});

test("pruneOutputLogs retains active, unknown, and explicitly protected logs", async () => {
  await withTempDir(async (dir) => {
    const makeLog = (token: string, size: number): string => {
      const logPath = join(dir, `${OWN_LOG_PREFIX}${token}${FULL_LOG_SUFFIX}`);
      writeFileSync(logPath, "x".repeat(size), { mode: 0o600 });
      return logPath;
    };
    const activeLog = makeLog("active", 10);
    const activeLease = backgroundLease("active", { pgid: 1100, leaderPid: 1100, leaderStartTime: "70" });
    writeLeaseAtomic(leasePathFor(activeLog), activeLease);
    const unknownJsonLog = makeLog("unknown-json", 10);
    writeFileSync(leasePathFor(unknownJsonLog), "{broken", { mode: 0o600 });
    const unknownSchemaLog = makeLog("unknown-schema", 10);
    writeLeaseJson(leasePathFor(unknownSchemaLog), { schemaVersion: 99 });
    const unknownProcLog = makeLog("unknown-proc", 10);
    const unknownProcLease = backgroundLease("unknown-proc", { pgid: 1200, leaderPid: 1200, leaderStartTime: "71" });
    writeLeaseAtomic(leasePathFor(unknownProcLog), unknownProcLease);
    const deadLog = makeLog("dead", 10);
    const deadLease = backgroundLease("dead", { pgid: 1300, leaderPid: 1300, leaderStartTime: "72" });
    writeLeaseAtomic(leasePathFor(deadLog), deadLease);
    const missingLog = makeLog("missing", 10);
    const protectedLog = makeLog("protected", 10);
    const protectedLease = backgroundLease("protected", { pgid: 1400, leaderPid: 1400, leaderStartTime: "73" });
    writeLeaseAtomic(leasePathFor(protectedLog), protectedLease);
    const runLog = join(dir, `${OWN_LOG_PREFIX}running${RUN_LOG_SUFFIX}`);
    writeFileSync(runLog, "run output", { mode: 0o600 });
    const foreignLog = join(dir, "foreign.full.log");
    writeFileSync(foreignLog, "foreign", { mode: 0o600 });

    const ops: ProcessControlOps = {
      scanGroup: (pgid) => {
        if (pgid === 1100) return { status: "ok", members: [member(1100, 1100, "70")] };
        if (pgid === 1400) return { status: "ok", members: [member(1400, 1400, "73")] };
        if (pgid === 1200) return { status: "error", reason: "proc_root_read_failed:EACCES" };
        return { status: "gone" };
      },
    };
    const result = pruneOutputLogs(
      dir,
      { maxLogFiles: 0, maxLogBytes: 0, maxLogAgeDays: 0 },
      { protectedPaths: new Set([protectedLog]), procOps: ops },
    );
    assert.equal(existsSync(activeLog), true);
    assert.equal(existsSync(leasePathFor(activeLog)), true);
    assert.equal(existsSync(unknownJsonLog), true);
    assert.equal(existsSync(leasePathFor(unknownJsonLog)), true);
    assert.equal(existsSync(unknownSchemaLog), true);
    assert.equal(existsSync(leasePathFor(unknownSchemaLog)), true);
    assert.equal(existsSync(unknownProcLog), true);
    assert.equal(existsSync(leasePathFor(unknownProcLog)), true);
    assert.equal(existsSync(protectedLog), true);
    assert.equal(existsSync(leasePathFor(protectedLog)), true);
    assert.equal(existsSync(deadLog), false);
    assert.equal(existsSync(leasePathFor(deadLog)), false);
    assert.equal(existsSync(missingLog), false);
    assert.equal(existsSync(runLog), true);
    assert.equal(existsSync(foreignLog), true);
    assert.deepEqual(result.removedFiles.slice().sort(), [deadLog, missingLog].sort());
    assert.deepEqual(result.removedStaleLeases, [leasePathFor(deadLog)]);
    assert.equal(result.retainedProtected, 2);
    assert.equal(result.retainedUnknown, 3);
  });
});

test("pruneOutputLogs cleans only confirmed-dead orphan full-log leases", async () => {
  await withTempDir(async (dir) => {
    const orphanDead = leasePathFor(join(dir, `${OWN_LOG_PREFIX}orphan-dead${FULL_LOG_SUFFIX}`));
    const orphanActive = leasePathFor(join(dir, `${OWN_LOG_PREFIX}orphan-active${FULL_LOG_SUFFIX}`));
    const orphanUnknown = leasePathFor(join(dir, `${OWN_LOG_PREFIX}orphan-unknown${FULL_LOG_SUFFIX}`));
    const orphanDirectory = leasePathFor(join(dir, `${OWN_LOG_PREFIX}orphan-dir${FULL_LOG_SUFFIX}`));
    writeLeaseAtomic(orphanDead, backgroundLease("orphan-dead", { pgid: 2100, leaderPid: 2100, leaderStartTime: "80" }));
    writeLeaseAtomic(
      orphanActive,
      backgroundLease("orphan-active", { pgid: 2200, leaderPid: 2200, leaderStartTime: "81" }),
    );
    writeFileSync(orphanUnknown, "{bad", { mode: 0o600 });
    mkdirSync(orphanDirectory, { mode: 0o700 });

    const ops: ProcessControlOps = {
      scanGroup: (pgid): ProcScanOutcome => pgid === 2200
        ? { status: "ok", members: [member(2200, 2200, "81")] }
        : { status: "gone" },
    };
    const result = pruneOutputLogs(
      dir,
      { maxLogFiles: 10, maxLogBytes: 1000, maxLogAgeDays: 7 },
      { procOps: ops },
    );
    assert.equal(existsSync(orphanDead), false);
    assert.equal(existsSync(orphanActive), true);
    assert.equal(existsSync(orphanUnknown), true);
    assert.equal(lstatSync(orphanDirectory).isDirectory(), true);
    assert.deepEqual(result.removedStaleLeases, [orphanDead]);
    assert.deepEqual(result.removedFiles, []);
    assert.equal(result.retainedProtected, 0);
    assert.equal(result.retainedUnknown, 0);
  });
});

test("pruneOutputLogs enforces age, byte, and count limits oldest-first while cleaning dead leases", async () => {
  await withTempDir(async (dir) => {
    const nowMs = 1_800_000_000_000;
    const ops: ProcessControlOps = { scanGroup: () => ({ status: "gone" }) };
    const makeLog = (targetDir: string, token: string, bytes: number, ageMs: number): string => {
      const logPath = join(targetDir, `${OWN_LOG_PREFIX}${token}${FULL_LOG_SUFFIX}`);
      writeFileSync(logPath, "a".repeat(bytes), { mode: 0o600 });
      const mtimeSeconds = (nowMs - ageMs) / 1000;
      utimesSync(logPath, mtimeSeconds, mtimeSeconds);
      return logPath;
    };

    const ageDir = join(dir, "age");
    mkdirSync(ageDir, { mode: 0o700 });
    const oldAge = makeLog(ageDir, "old-age", 10, 30 * 86_400_000);
    const deadOld = makeLog(ageDir, "dead-old", 50, 20 * 86_400_000);
    const mid = makeLog(ageDir, "mid", 100, 10 * 86_400_000);
    const newest = makeLog(ageDir, "newest", 100, 86_400_000);
    writeLeaseAtomic(
      leasePathFor(deadOld),
      backgroundLease("dead-old", { pgid: 3100, leaderPid: 3100, leaderStartTime: "90" }),
    );
    const ageResult = pruneOutputLogs(
      ageDir,
      { maxLogFiles: 10, maxLogBytes: 10_000, maxLogAgeDays: 15 },
      { nowMs, procOps: ops },
    );
    assert.equal(existsSync(oldAge), false);
    assert.equal(existsSync(deadOld), false);
    assert.equal(existsSync(leasePathFor(deadOld)), false);
    assert.equal(existsSync(mid), true);
    assert.equal(existsSync(newest), true);
    assert.deepEqual(ageResult.removedFiles.slice().sort(), [deadOld, oldAge].sort());
    assert.deepEqual(ageResult.removedStaleLeases, [leasePathFor(deadOld)]);

    const byteDir = join(dir, "bytes");
    mkdirSync(byteDir, { mode: 0o700 });
    const b1 = makeLog(byteDir, "b1", 100, 3000);
    const b2 = makeLog(byteDir, "b2", 100, 2000);
    const b3 = makeLog(byteDir, "b3", 100, 1000);
    const byteResult = pruneOutputLogs(
      byteDir,
      { maxLogFiles: 10, maxLogBytes: 250, maxLogAgeDays: 7 },
      { nowMs, procOps: ops },
    );
    assert.equal(existsSync(b1), false);
    assert.equal(existsSync(b2), true);
    assert.equal(existsSync(b3), true);
    assert.deepEqual(byteResult.removedFiles, [b1]);

    const countDir = join(dir, "count");
    mkdirSync(countDir, { mode: 0o700 });
    const c1 = makeLog(countDir, "c1", 10, 4000);
    const c2 = makeLog(countDir, "c2", 10, 3000);
    const c3 = makeLog(countDir, "c3", 10, 2000);
    const c4 = makeLog(countDir, "c4", 10, 1000);
    const countResult = pruneOutputLogs(
      countDir,
      { maxLogFiles: 2, maxLogBytes: 1000, maxLogAgeDays: 7 },
      { nowMs, procOps: ops },
    );
    assert.equal(existsSync(c1), false);
    assert.equal(existsSync(c2), false);
    assert.equal(existsSync(c3), true);
    assert.equal(existsSync(c4), true);
    assert.deepEqual(countResult.removedFiles, [c1, c2]);
  });
});
