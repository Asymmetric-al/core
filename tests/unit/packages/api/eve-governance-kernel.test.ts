import { assert, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  evaluateEveGovernance,
  recheckEveGovernance,
  runGovernedEveAction,
} from "../../../../packages/api/src/eve/governance/kernel";
import {
  createClearedEveKillSwitchState,
  EVE_AUTONOMOUS_DOMAINS,
} from "../../../../packages/api/src/eve/governance/types";

import type {
  EveGovernanceSnapshot,
  EveGovernanceStore,
} from "../../../../packages/api/src/eve/governance/types";

const enabledSnapshot: EveGovernanceSnapshot = {
  source: "persisted",
  releaseEnabled: true,
  emergencyOff: false,
  killSwitchState: createClearedEveKillSwitchState(),
  policyStatus: "ready",
  stateVersion: 1,
  updatedAt: "2026-07-17T00:00:00.000Z",
};

function createStore(
  snapshot: EveGovernanceSnapshot | null,
): EveGovernanceStore & { recordDecision: ReturnType<typeof vi.fn> } {
  return {
    loadSnapshot: vi.fn().mockResolvedValue(snapshot),
    recordDecision: vi.fn().mockResolvedValue(undefined),
  };
}

describe("Eve governance kernel", () => {
  it("blocks a disabled release gate without invoking the autonomous effect", async () => {
    const store = createStore({
      ...enabledSnapshot,
      releaseEnabled: false,
    });

    const effect = vi.fn();

    const result = await runGovernedEveAction({
      action: "github.review",
      domain: "github_actions",
      target: "Asymmetric-al/core#999",
      store,
      effect,
    });

    expect(result).toEqual({
      executed: false,
      reason: "release_disabled",
    });
    expect(effect).not.toHaveBeenCalled();
    expect(store.recordDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "github.review",
        decision: "blocked",
        reason: "release_disabled",
        status: "skipped",
      }),
    );
  });

  it("fails closed when governance state is absent or unavailable", async () => {
    const absentStore = createStore(null);
    const unavailableStore = createStore(enabledSnapshot);
    vi.spyOn(unavailableStore, "loadSnapshot").mockRejectedValue(
      new Error("database unavailable"),
    );
    const effect = vi.fn();

    const absentResult = await runGovernedEveAction({
      action: "schedule.tick",
      domain: "dynamic_workflows",
      store: absentStore,
      effect,
    });

    const unavailableResult = await runGovernedEveAction({
      action: "schedule.tick",
      domain: "dynamic_workflows",
      store: unavailableStore,
      effect,
    });

    expect(absentResult).toEqual({
      executed: false,
      reason: "governance_unavailable",
    });
    expect(unavailableResult).toEqual({
      executed: false,
      reason: "governance_unavailable",
    });
    expect(effect).not.toHaveBeenCalled();
  });

  it("gives emergency-off precedence over an enabled gate", () => {
    expect(
      evaluateEveGovernance(
        {
          ...enabledSnapshot,
          emergencyOff: true,
        },
        { domain: "active_runs" },
      ),
    ).toEqual({ allowed: false, reason: "emergency_off" });
  });

  it("requires ready policy and clear all-automation kill-switch state", () => {
    expect(
      evaluateEveGovernance(
        {
          ...enabledSnapshot,
          policyStatus: "blocked",
        },
        { domain: "active_runs" },
      ),
    ).toEqual({ allowed: false, reason: "policy_not_ready" });

    expect(
      evaluateEveGovernance(
        {
          ...enabledSnapshot,
          killSwitchState: {
            ...createClearedEveKillSwitchState(),
            all_automation: true,
          },
        },
        { domain: "active_runs" },
      ),
    ).toEqual({ allowed: false, reason: "kill_switch_active" });
  });

  it("executes only after an allow decision is recorded", async () => {
    const store = createStore(enabledSnapshot);
    const effect = vi.fn().mockResolvedValue("done");

    const result = await runGovernedEveAction({
      action: "eval.run",
      domain: "active_runs",
      store,
      effect,
    });

    expect(store.recordDecision).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "allowed", status: "started" }),
    );
    expect(effect).toHaveBeenCalledOnce();
    expect(result).toEqual({ executed: true, value: "done" });
  });

  it("does not execute when the required decision record cannot be written", async () => {
    const store = createStore(enabledSnapshot);
    store.recordDecision.mockRejectedValue(new Error("write failed"));
    const effect = vi.fn();

    const result = await runGovernedEveAction({
      action: "eval.run",
      domain: "active_runs",
      store,
      effect,
    });

    expect(result).toEqual({
      executed: false,
      reason: "decision_record_failed",
    });
    expect(effect).not.toHaveBeenCalled();
  });

  it("retries the same completion record without replaying the executed effect", async () => {
    const store = createStore(enabledSnapshot);
    store.recordDecision
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("completion write failed"));
    const effect = vi.fn().mockResolvedValue("done");

    const result = await runGovernedEveAction({
      action: "eval.run",
      domain: "active_runs",
      store,
      effect,
    });

    expect(effect).toHaveBeenCalledOnce();
    expect(result).toEqual({ executed: true, value: "done" });

    const [start, completion, retry] = store.recordDecision.mock.calls;

    assert.isDefined(start);
    expect(start[0]).toMatchObject({ status: "started" });
    expect(completion).toEqual([{ ...start[0], status: "completed" }]);
    expect(retry).toEqual(completion);
    expect(store.recordDecision).toHaveBeenCalledTimes(3);
  });

  function terminalWriteOutage() {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
    const store = createStore(enabledSnapshot);

    onTestFinished(() => warn.mockRestore());
    store.recordDecision
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error("private database details"));

    return {
      input: {
        action: "eval.run",
        domain: "active_runs",
        runId: crypto.randomUUID(),
        target: "private target",
        store,
      } as const,
      warn,
    };
  }

  it("preserves the confirmed result and reports only safe metadata after both writes fail", async () => {
    const { input, warn } = terminalWriteOutage();
    const effect = vi.fn().mockResolvedValue("done");

    await expect(runGovernedEveAction({ ...input, effect })).resolves.toEqual({
      executed: true,
      value: "done",
    });
    expect(effect).toHaveBeenCalledOnce();
    expect(input.store.recordDecision).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls).toEqual([
      [
        "Eve run summary update unconfirmed",
        { runId: input.runId, status: "completed" },
      ],
    ]);
  });

  it("rethrows the original error even when neither failure update is confirmed", async () => {
    const { input, warn } = terminalWriteOutage();
    const failure = new Error("original error");
    const effect = vi.fn().mockRejectedValue(failure);

    await expect(runGovernedEveAction({ ...input, effect })).rejects.toBe(
      failure,
    );
    expect(effect).toHaveBeenCalledOnce();
    expect(input.store.recordDecision).toHaveBeenCalledTimes(3);
    expect(input.store.recordDecision).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: input.runId, status: "failed" }),
    );
    expect(warn.mock.calls).toEqual([
      [
        "Eve run summary update unconfirmed",
        { runId: input.runId, status: "failed" },
      ],
    ]);
  });

  it.each(EVE_AUTONOMOUS_DOMAINS)(
    "blocks the %s domain from persisted switch state",
    (domain) => {
      expect(
        evaluateEveGovernance(
          {
            ...enabledSnapshot,
            killSwitchState: {
              ...createClearedEveKillSwitchState(),
              [domain]: true,
            },
          },
          { domain },
        ),
      ).toEqual({ allowed: false, reason: "kill_switch_active" });
    },
  );

  it.each(EVE_AUTONOMOUS_DOMAINS)(
    "stops a %s effect of an already-started run once active runs are paused",
    async (domain) => {
      const store = createStore(enabledSnapshot);
      const firstEffect = vi.fn(() => "first");
      const secondEffect = vi.fn(() => "second");

      await expect(
        runGovernedEveAction({
          action: "run.step.one",
          domain,
          store,
          effect: firstEffect,
        }),
      ).resolves.toEqual({ executed: true, value: "first" });

      vi.mocked(store.loadSnapshot).mockResolvedValue({
        ...enabledSnapshot,
        killSwitchState: {
          ...createClearedEveKillSwitchState(),
          active_runs: true,
        },
        stateVersion: 2,
      });

      await expect(
        runGovernedEveAction({
          action: "run.step.two",
          domain,
          store,
          effect: secondEffect,
        }),
      ).resolves.toEqual({ executed: false, reason: "kill_switch_active" });

      expect(secondEffect).not.toHaveBeenCalled();
      expect(store.recordDecision).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: "run.step.two",
          decision: "blocked",
          reason: "kill_switch_active",
          stateVersion: 2,
          status: "skipped",
        }),
      );
    },
  );

  it.each([
    {
      name: "its own switch under force approval",
      switches: { github_actions: true, force_approval: true },
      reason: "kill_switch_active",
    },
    {
      name: "force approval while active runs are paused",
      switches: { active_runs: true, force_approval: true },
      reason: "approval_required",
    },
  ])(
    "keeps the recorded reason of an action blocked by $name",
    async ({ switches, reason }) => {
      const store = createStore({
        ...enabledSnapshot,
        killSwitchState: { ...createClearedEveKillSwitchState(), ...switches },
      });

      const effect = vi.fn();

      await expect(
        runGovernedEveAction({
          action: "github.review",
          domain: "github_actions",
          store,
          effect,
        }),
      ).resolves.toEqual({ executed: false, reason });
      expect(effect).not.toHaveBeenCalled();
      expect(store.recordDecision).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ decision: "blocked", reason }),
      );
    },
  );

  it("requires explicit approval while force-approval mode is engaged", () => {
    const snapshot = {
      ...enabledSnapshot,
      killSwitchState: {
        ...createClearedEveKillSwitchState(),
        force_approval: true,
      },
    };

    expect(
      evaluateEveGovernance(snapshot, { domain: "production_writes" }),
    ).toEqual({ allowed: false, reason: "approval_required" });
    expect(
      evaluateEveGovernance(snapshot, {
        domain: "production_writes",
        approvalGranted: true,
      }),
    ).toEqual({ allowed: true, reason: "governance_allowed" });
  });

  it.each([
    { name: "is absent", loadSnapshot: async () => null },
    {
      name: "cannot be read",
      loadSnapshot: async () => {
        throw new Error("database unavailable");
      },
    },
  ])(
    "refuses a recheck when the saved state $name",
    async ({ loadSnapshot }) => {
      await expect(
        recheckEveGovernance({ ...createStore(null), loadSnapshot }, [
          "github_actions",
        ]),
      ).resolves.toEqual({ allowed: false, reason: "governance_unavailable" });
    },
  );

  it.each(["github_actions", "active_runs", "production_writes"] as const)(
    "refuses a recheck when only the %s switch among the requested domains is set",
    async (domain) => {
      const store = createStore({
        ...enabledSnapshot,
        killSwitchState: {
          ...createClearedEveKillSwitchState(),
          [domain]: true,
        },
      });

      await expect(
        recheckEveGovernance(store, [
          "github_actions",
          "active_runs",
          "production_writes",
        ]),
      ).resolves.toEqual({ allowed: false, reason: "kill_switch_active" });
    },
  );

  it("allows a recheck from one fresh read when no requested domain is stopped", async () => {
    const store = createStore({
      ...enabledSnapshot,
      killSwitchState: {
        ...createClearedEveKillSwitchState(),
        sandbox_networking: true,
      },
    });

    await expect(
      recheckEveGovernance(store, ["github_actions", "active_runs"]),
    ).resolves.toEqual({ allowed: true, reason: "governance_allowed" });
    expect(store.loadSnapshot).toHaveBeenCalledOnce();
    expect(store.recordDecision).not.toHaveBeenCalled();
  });
});
