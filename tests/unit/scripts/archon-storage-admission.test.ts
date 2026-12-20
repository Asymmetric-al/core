import type * as ChildProcesses from "node:child_process";
import type * as Crypto from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { bindRunIdentity } from "../../../scripts/archon-factory/pack/.shared/identity.mjs";
import { setupAdmission, writeEligibility } from "./archon-admission-fixture";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The selector has no transport argument. Record native status, gh and Archon commands to detect assignment or a second identity check for dispatch during a stalled probe.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcesses>()),
  spawn: (file: string, args: string[], options: ChildProcesses.SpawnOptions) =>
    state.spawn(file, args, options),
}));

const beforeHash = vi.fn<() => void>();

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: CLI and file errors are normalized to identity refusals. Fail SHA-256 creation for the profile digest after account verification to prove unexpected identity errors propagate before storage.
vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof Crypto>();

  return {
    ...crypto,
    createHash(...args: Parameters<typeof crypto.createHash>) {
      beforeHash();

      return crypto.createHash(...args);
    },
  };
});

const EXIT = new Error("admission stopped");
const runId = "select-12";
let state: Awaited<ReturnType<typeof setupAdmission>>;
let root: string;
let admissionFile: string;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  beforeHash.mockReset();
  root = mkdtempSync(path.join(tmpdir(), "archon-admission-"));
  state = await setupAdmission(root, runId);
  admissionFile = writeEligibility(state, runId);
  bindRunIdentity({
    config: state.config,
    runId,
    binding: state.identity.binding,
  });
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw EXIT;
  });
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });

  state.storage.assertClean();

  if (state.unexpected.length > 0) {
    throw new Error(state.unexpected.join(", "));
  }
});

const admit = () =>
  import("../../../scripts/archon-factory/pack/select/scripts/admit.ts");

describe("storage at the actual selector assignment boundary", () => {
  it("awaits storage after native identity and immediately before assignment", async () => {
    const { probe } = state.storage;
    const gate = Promise.withResolvers<undefined>();

    probe.mockReturnValueOnce(gate.promise);

    const running = admit();

    try {
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce(), {
        timeout: 20_000,
      });
      expect(state.put).not.toHaveBeenCalled();
      expect(state.verify).toHaveBeenCalledOnce();
      expect(state.unexpected).toEqual([]);
      expect(state.observe).toHaveBeenCalledOnce();
      expect(state.verify).toHaveBeenCalledBefore(state.observe);
      expect(state.observe).toHaveBeenCalledBefore(probe);
      expect(probe).toHaveBeenCalledWith(state.config.archon.home);
      expect(state.storage.mounts).toHaveBeenCalledOnce();
    } finally {
      gate.resolve(undefined);
    }

    await expect(running).rejects.toMatchObject({
      name: "ProcessError",
      code: 1,
      message: "state put core/issues/12 failed (1); reconcile before retry",
    });
    expect(probe.mock.calls.flat()).toEqual(state.targets);
    expect(state.storage.mounts).toHaveBeenCalledTimes(2);
    expect(state.storage.mounts.mock.invocationCallOrder.at(-1)).toBeLessThan(
      z.number().parse(state.put.mock.invocationCallOrder[0]),
    );
    expect(state.put).toHaveBeenCalledOnce();
    expect(probe.mock.invocationCallOrder.at(-1)).toBeLessThan(
      z.number().parse(state.put.mock.invocationCallOrder[0]),
    );
    expect(state.verify).toHaveBeenCalledOnce();
    expect(state.put.mock.calls[0]).toMatchObject([
      ["state", "put", "core/issues/12", "--if-revision", "1"],
      { assignment: { profileDigest: state.identity.binding.profileDigest } },
    ]);
  });

  it.each([
    "STORAGE_POLICY_MISSING",
    "STORAGE_INODES_LOW",
    "STORAGE_PROBE_MISMATCH",
    "STORAGE_PROBE_FAILED",
  ])("refuses %s without assignment or dispatch", async (code) => {
    if (code === "STORAGE_POLICY_MISSING") {
      writeFileSync(
        state.identity.configFile,
        JSON.stringify({ ...state.config, storage: undefined }),
      );
    } else if (code === "STORAGE_INODES_LOW") {
      state.config.storage.reserves.state.minAvailableInodes =
        Number.MAX_SAFE_INTEGER;
      writeFileSync(state.identity.configFile, JSON.stringify(state.config));
    } else if (code === "STORAGE_PROBE_MISMATCH") {
      state.storage.corrupt = true;
    } else {
      state.storage.probe.mockRejectedValueOnce(
        new Error("probe create refused"),
      );
    }

    await expect(admit()).rejects.toBe(EXIT);
    expect(state.put).not.toHaveBeenCalled();
    expect(state.verify).toHaveBeenCalledOnce();
    expect(state.authenticate).toHaveBeenCalledOnce();
    expect(state.observe).toHaveBeenCalledOnce();
    expect(state.unexpected).toEqual([]);

    const record: unknown = JSON.parse(readFileSync(admissionFile, "utf-8"));

    expect(record).toMatchObject({ admitted: "", code, storage: { code } });
  });

  it("preserves the native identity refusal before any storage probe", async () => {
    const failure = new Error("identity fixture refusal");

    state.verify.mockImplementationOnce(() => {
      beforeHash.mockReturnValueOnce(undefined).mockImplementationOnce(() => {
        throw failure;
      });
    });
    await expect(admit()).rejects.toBe(failure);
    expect(state.verify).toHaveBeenCalledOnce();
    expect(state.authenticate).not.toHaveBeenCalled();
    expect(state.observe).not.toHaveBeenCalled();
    expect(state.routes).not.toHaveBeenCalled();
    expect(state.storage.mounts).not.toHaveBeenCalled();
    expect(state.storage.probe).not.toHaveBeenCalled();
    expect(state.put).not.toHaveBeenCalled();
  });
});
