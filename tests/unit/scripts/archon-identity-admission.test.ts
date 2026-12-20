import type * as ChildProcesses from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bindRunIdentity } from "../../../scripts/archon-factory/pack/.shared/identity.mjs";
import { setupAdmission, writeEligibility } from "./archon-admission-fixture";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The imported selector builds its own Archon, gh and native identity clients. Replay account status and conditional assignment at spawn before any CLI can run.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcesses>()),
  spawn: (file: string, args: string[], options: ChildProcesses.SpawnOptions) =>
    state.spawn(file, args, options),
}));

const stopped = new Error("admission fixture stopped");
const runId = "run-select-identity";
let state: Awaited<ReturnType<typeof setupAdmission>>;
let root: string;
let admissionFile: string;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  root = mkdtempSync(path.join(tmpdir(), "archon-admission-"));
  state = await setupAdmission(root, runId);
  admissionFile = writeEligibility(state, runId);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw stopped;
  });
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });

  state.storage.assertClean();

  if (state.unexpected.length > 0) {
    throw new Error(state.unexpected.join(", "));
  }
});

describe("selector admission binding", () => {
  it("keeps the selector's bound digest instead of calculating a new ambient identity", async () => {
    const {
      config,
      identity: { binding },
    } = state;

    bindRunIdentity({ config, runId, binding });
    await expect(
      import("../../../scripts/archon-factory/pack/select/scripts/admit.ts"),
    ).rejects.toMatchObject({
      name: "ProcessError",
      code: 1,
      message: "state put core/issues/12 failed (1); reconcile before retry",
    });
    expect(state.verify).toHaveBeenCalledOnce();
    expect(state.verify.mock.calls[0]?.[0]).toMatchObject({
      cwd: state.identity.control,
      env: {
        HOME: config.archon.serviceHome,
        CLAUDE_CONFIG_DIR: binding.profile,
      },
    });
    expect(state.authenticate).toHaveBeenCalledOnce();
    expect(state.observe).toHaveBeenCalledOnce();
    expect(state.verify).toHaveBeenCalledBefore(state.observe);
    expect(state.observe).toHaveBeenCalledBefore(state.storage.mounts);
    expect(state.storage.mounts).toHaveBeenCalledTimes(2);
    expect(state.storage.mounts).toHaveBeenCalledBefore(state.put);
    expect(state.storage.probe.mock.calls.flat()).toEqual(state.targets);
    expect(state.read.mock.calls.flat()).toEqual([
      "core/scope",
      "core/factory",
      "core/scope",
      "core/reservations",
      "core/issues/12",
      "core/factory",
      "core/scope",
      "core/issues/12",
    ]);
    expect(state.routes.mock.calls.flat()).toEqual([
      "pulls?state=open&per_page=100",
      "issues/12",
      "issues/12/dependencies/blocked_by?per_page=100",
      "issues/12/comments?per_page=100",
    ]);
    expect(state.put).toHaveBeenCalledOnce();
    expect(state.put.mock.calls[0]).toMatchObject([
      ["state", "put", "core/issues/12", "--if-revision", "1"],
      { assignment: { owner: "conrad", profileDigest: binding.profileDigest } },
    ]);
  });

  it.each(["identity-drift", "identity-run-binding-missing"])(
    "refuses %s before recording any assignment",
    async (code) => {
      if (code === "identity-drift") {
        bindRunIdentity({
          config: state.config,
          runId,
          binding: { ...state.identity.binding, profileDigest: "a".repeat(64) },
        });
      }

      await expect(
        import("../../../scripts/archon-factory/pack/select/scripts/admit.ts"),
      ).rejects.toBe(stopped);
      expect(state.verify).toHaveBeenCalledTimes(
        code === "identity-drift" ? 1 : 0,
      );
      expect(state.read.mock.calls).toEqual([["core/scope"]]);
      expect(state.authenticate).not.toHaveBeenCalled();
      expect(state.observe).not.toHaveBeenCalled();
      expect(state.routes).not.toHaveBeenCalled();
      expect(state.storage.mounts).not.toHaveBeenCalled();
      expect(state.put).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(admissionFile, "utf-8"))).toMatchObject({
        admitted: "",
        code,
        reason: `Native identity refused: ${code}`,
      });
    },
  );
});
