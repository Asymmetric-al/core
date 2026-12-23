import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import {
  changeSwitch,
  readSwitchesAsOperator,
  recordGateEvidence,
  setImportReversalEverywhere,
} from "../../../../packages/api/src/admin/imports-migration/activation-operations";
import {
  checkAnyDataToolsKind,
  checkImportReversal,
  checkTarget,
} from "../../../../packages/api/src/admin/imports-migration/switch-state";
import {
  MONITOR,
  NIL_UUID,
  PORTS,
  REGISTRY,
  SELF_IMPORT,
  WITHOUT_RECURRING,
  actorAs,
  change,
  gatesOfTarget,
  job,
  monitor,
  operator,
  revisionOf,
  satisfy,
  satisfyAll,
  staff,
  switchOn,
} from "./harness";
import type { World } from "./harness";
import type { SwitchReader } from "../../../../packages/api/src/admin/imports-migration/switch-state";

const KINDS = ["people_import", "gift_file", "switch"];
const RECURRING = ["o12", "o31", "o36", "o37", "o38", "o39", "o40"];
const TARGETS = [...REGISTRY.targets.keys()];
const OFF = { on: false, code: "not_switched_on" };
const REVERSAL_OFF = { on: false, code: "import_reversal_off" };
const UNREADABLE = { on: false, code: "switch_unreadable" };

const unreadable: SwitchReader = async () =>
  await Promise.reject(new Error("no answer"));

const missing = (...ids: string[]) => ({
  outcome: "refused",
  code: "gates_missing",
  missing: ids,
});

const refused = (code: string) => ({ outcome: "refused", code, missing: [] });

export function describeActivation(name: string, setup: () => Promise<World>) {
  describe(name, () => {
    let world: World;

    beforeEach(async () => {
      world = await setup();
    });

    const onTargets = async (tenantId: string) => {
      const answers = await Promise.all(
        TARGETS.map(async (target) => {
          const answer = await checkTarget(
            staff(world, tenantId),
            tenantId,
            target,
            REGISTRY,
          );

          return answer.on ? [target] : [];
        }),
      );

      return answers.flat();
    };

    const reversal = async (tenantId: string) =>
      await checkImportReversal(staff(world, tenantId), tenantId);

    const setEverywhere = async (on: boolean) =>
      await setImportReversalEverywhere(operator(world), {
        on,
        expectedRevision: Math.max(
          0,
          ...(await world.trail())
            .filter((row) => row.tenant_id === null)
            .map((row) => row.revision),
        ),
      });

    it("starts with every kind and unlock off and import reversal available", async () => {
      for (const tenantId of [world.A, world.B]) {
        for (const read of [staff(world, tenantId), job(world, tenantId)]) {
          for (const target of TARGETS) {
            await expect(
              checkTarget(read, tenantId, target, REGISTRY),
            ).resolves.toEqual(OFF);
          }

          await expect(checkAnyDataToolsKind(read, tenantId)).resolves.toEqual(
            OFF,
          );
          await expect(checkImportReversal(read, tenantId)).resolves.toEqual({
            on: true,
          });
        }
      }
    });

    it("answers off with a code when the switch cannot be read or belongs to another ministry", async () => {
      await switchOn(world, world.A, "people_import");

      for (const read of [
        staff(world, world.A),
        job(world, world.A),
        unreadable,
      ]) {
        await expect(
          checkTarget(read, world.B, "people_import"),
        ).resolves.toEqual(UNREADABLE);
        await expect(checkAnyDataToolsKind(read, world.B)).resolves.toEqual(
          UNREADABLE,
        );
        await expect(checkImportReversal(read, world.B)).resolves.toEqual(
          UNREADABLE,
        );
      }

      await expect(
        checkTarget(staff(world, world.A), world.A, "switch_start"),
      ).resolves.toEqual({ on: false, code: "switch_unknown" });
    });

    it("switches one kind for one ministry and leaves everything else as it was", async () => {
      await switchOn(world, world.A, "people_import");
      await expect(onTargets(world.A)).resolves.toEqual(["people_import"]);
      await expect(onTargets(world.B)).resolves.toEqual([]);

      await switchOn(world, world.A, "asym_help_access");
      await switchOn(world, world.A, "gift_file");
      await change(world, world.A, "gift_file", false);
      await expect(onTargets(world.A)).resolves.toEqual([
        "people_import",
        "asym_help_access",
      ]);
      await expect(onTargets(world.B)).resolves.toEqual([]);
      await expect(reversal(world.A)).resolves.toEqual({ on: true });
    });

    it.each(TARGETS)(
      "%s waits for each of its gates, by name, and changes nothing until the last",
      async (target) => {
        const gates = gatesOfTarget(target);
        const left = gates.map((gate) => gate.id);

        for (const gate of gates) {
          await expect(change(world, world.A, target, true)).resolves.toEqual(
            missing(...left),
          );
          await satisfy(world, world.A, gate);
          left.shift();
        }

        await expect(revisionOf(world, world.A, target)).resolves.toBe(0);
        await expect(change(world, world.A, target, true)).resolves.toEqual({
          outcome: "changed",
          revision: 1,
        });

        const rows = await world.trail();

        expect(rows.at(-1)).toEqual({
          tenant_id: world.A,
          target,
          revision: 1,
          was_on: false,
          is_on: true,
          operator_id: world.operatorId,
          monitor_id: null,
          checked_gates: gates.map((gate) => gate.id),
        });
        await expect(
          checkTarget(staff(world, world.A), world.A, target, REGISTRY),
        ).resolves.toEqual({
          on: true,
          checkedGates: gates.map((gate) => gate.id),
        });
      },
    );

    it("asks a ministry without recurring giving for no recurring gate, and one that is unknown for all of them", async () => {
      for (const target of ["switch", "switch_scheduling"]) {
        await satisfyAll(world, world.A, target, RECURRING);
        await expect(change(world, world.A, target, true)).resolves.toEqual(
          missing(...RECURRING),
        );
        await expect(
          change(world, world.A, target, true, { ports: WITHOUT_RECURRING }),
        ).resolves.toEqual({ outcome: "changed", revision: 1 });
      }
    });

    it("never lets evidence for one target satisfy another, and lets a global proof serve every ministry", async () => {
      await satisfyAll(world, world.A, "switch");
      await satisfy(world, world.A, {
        id: "o25",
        source: "",
        scope: "ministry",
        target: "switch_scheduling",
      });

      const result = await change(world, world.A, "switch_scheduling", true);

      expect(result).toEqual(
        missing(
          ...gatesOfTarget("switch_scheduling")
            .map((gate) => gate.id)
            .filter((id) => id !== "o25"),
        ),
      );

      await switchOn(world, world.A, "people_import");

      const elsewhere = await change(world, world.B, "people_import", true);

      expect(elsewhere).toEqual(
        missing(
          ...gatesOfTarget("people_import")
            .filter((gate) => gate.scope === "ministry")
            .map((gate) => gate.id),
        ),
      );
    });

    it("never lets evidence for Switch scheduling satisfy the Switch kind", async () => {
      const kindGates = new Set(gatesOfTarget("switch").map(({ id }) => id));

      const shared = gatesOfTarget("switch_scheduling").filter(({ id }) =>
        kindGates.has(id),
      );

      const ids = shared.map(({ id }) => id);
      expect(ids).toEqual(RECURRING);

      for (const gate of shared) {
        await satisfy(world, world.A, gate);
      }

      await satisfyAll(world, world.A, "switch", ids);

      await expect(change(world, world.A, "switch", true)).resolves.toEqual(
        missing(...ids),
      );
      await expect(world.trail()).resolves.toEqual([]);
    });

    it("switches a later kind on and off without touching another kind or ministry", async () => {
      await switchOn(world, world.A, "people_import");
      await change(world, world.A, "import_reversal", false);
      await switchOn(world, world.A, SELF_IMPORT);

      await expect(onTargets(world.A)).resolves.toEqual([
        "people_import",
        SELF_IMPORT,
      ]);
      await expect(onTargets(world.B)).resolves.toEqual([]);

      await switchOn(world, world.B, SELF_IMPORT);

      await expect(change(world, world.A, SELF_IMPORT, false)).resolves.toEqual(
        { outcome: "changed", revision: 2 },
      );

      await expect(onTargets(world.A)).resolves.toEqual(["people_import"]);
      await expect(onTargets(world.B)).resolves.toEqual([SELF_IMPORT]);
      await expect(reversal(world.A)).resolves.toEqual(REVERSAL_OFF);
      await expect(reversal(world.B)).resolves.toEqual({ on: true });
    });

    it("answers an operator from the named ministry's own switches alone", async () => {
      await switchOn(world, world.A, "switch");
      await change(world, world.A, "import_reversal", false);

      const states = await readSwitchesAsOperator(
        operator(world).client,
        world.B,
      );

      expect(states).toMatchObject({
        outcome: "read",
        states: { switches: [] },
      });

      await satisfyAll(world, world.B, "switch_scheduling", ["switch_on"]);
      await expect(
        change(world, world.B, "switch_scheduling", true),
      ).resolves.toEqual(missing("switch_on"));

      await satisfyAll(world, world.B, "people_import");
      await expect(
        change(world, world.B, "people_import", true),
      ).resolves.toEqual({ outcome: "changed", revision: 1 });
    });

    it("turns import reversal off for one ministry or for all, and gives each its own setting back", async () => {
      await change(world, world.A, "import_reversal", false);
      await expect(reversal(world.A)).resolves.toEqual(REVERSAL_OFF);
      await expect(reversal(world.B)).resolves.toEqual({ on: true });

      await setEverywhere(false);
      await expect(reversal(world.A)).resolves.toEqual(REVERSAL_OFF);
      await expect(reversal(world.B)).resolves.toEqual(REVERSAL_OFF);

      await setEverywhere(true);
      await expect(reversal(world.A)).resolves.toEqual(REVERSAL_OFF);
      await expect(reversal(world.B)).resolves.toEqual({ on: true });

      await change(world, world.A, "import_reversal", true);
      await expect(reversal(world.A)).resolves.toEqual({ on: true });
      expect((await world.trail()).map((row) => row.is_on)).toEqual(
        expect.arrayContaining([true, false]),
      );
      expect(await world.trail()).toHaveLength(4);
    });

    it("keeps import reversal when a kind goes off", async () => {
      for (const kind of KINDS) {
        await switchOn(world, world.A, kind);
        await expect(change(world, world.A, kind, false)).resolves.toEqual({
          outcome: "changed",
          revision: 2,
        });
        await expect(reversal(world.A)).resolves.toEqual({ on: true });
      }
    });

    it.each(["people_import", "gift_file"])(
      "refuses %s while import reversal is off, and no other target",
      async (kind) => {
        for (const target of [kind, "switch", SELF_IMPORT]) {
          await satisfyAll(world, world.A, target);
        }

        await change(world, world.A, "import_reversal", false);
        await expect(change(world, world.A, kind, true)).resolves.toEqual(
          refused("import_reversal_needed"),
        );
        await change(world, world.A, "import_reversal", true);
        await setEverywhere(false);
        await expect(change(world, world.A, kind, true)).resolves.toEqual(
          refused("import_reversal_needed"),
        );

        for (const target of ["switch", SELF_IMPORT]) {
          await expect(
            change(world, world.A, target, true),
          ).resolves.toMatchObject({ outcome: "changed" });
        }

        await setEverywhere(true);
        await expect(change(world, world.A, kind, true)).resolves.toMatchObject(
          { outcome: "changed" },
        );
      },
    );

    it("counts only the three Data Tools kinds as a Data Tools kind", async () => {
      const any = async () =>
        await checkAnyDataToolsKind(staff(world, world.A), world.A, REGISTRY);

      await switchOn(world, world.A, SELF_IMPORT);
      await switchOn(world, world.A, "outside_helpers");
      await expect(any()).resolves.toEqual(OFF);

      for (const kind of KINDS) {
        await switchOn(world, world.A, kind);
        await expect(any()).resolves.toEqual({ on: true });
        await change(world, world.A, kind, false);
        await expect(any()).resolves.toEqual(OFF);
      }

      await expect(onTargets(world.A)).resolves.toEqual([
        "outside_helpers",
        SELF_IMPORT,
      ]);
    });

    it("refuses a change made on an older state and does nothing for a repeated one", async () => {
      const off = {
        tenantId: world.A,
        target: "import_reversal",
        on: false,
        expectedRevision: 0,
      };

      await expect(changeSwitch(operator(world), off)).resolves.toEqual({
        outcome: "changed",
        revision: 1,
      });
      await expect(changeSwitch(operator(world), off)).resolves.toEqual(
        refused("changed_elsewhere"),
      );
      await expect(
        changeSwitch(operator(world), { ...off, expectedRevision: 1 }),
      ).resolves.toEqual({ outcome: "unchanged", revision: 1 });
      expect(await world.trail()).toHaveLength(1);
    });

    it("refuses every caller that is not a named operator", async () => {
      for (const caller of [
        "nobody",
        "service",
        { staffOf: world.A },
      ] as const) {
        const actor = actorAs(world, caller);

        await expect(
          change(world, world.A, "import_reversal", false, { actor }),
        ).resolves.toEqual(refused("operator_needed"));
        await expect(
          setImportReversalEverywhere(actor, {
            on: false,
            expectedRevision: 0,
          }),
        ).resolves.toEqual(refused("operator_needed"));

        for (const evidence of [
          { target: "switch", gateId: "o29", tenantId: world.A },
          { target: "data_tools_release", gateId: "o102" },
        ]) {
          await expect(
            recordGateEvidence(actor, { ...evidence, reference: "docs/x.md" }),
          ).resolves.toEqual(refused("operator_needed"));
        }
      }

      expect(await world.trail()).toEqual([]);
      expect(await world.evidence()).toEqual([]);
    });

    it("lets a registered monitor switch People import or Gift file off, under its own ID", async () => {
      for (const kind of ["people_import", "gift_file"]) {
        await switchOn(world, world.A, kind);
        await expect(
          change(world, world.A, kind, false, {
            actor: monitor(world, world.A),
          }),
        ).resolves.toEqual({ outcome: "changed", revision: 2 });
        expect((await world.trail()).at(-1)).toMatchObject({
          tenant_id: world.A,
          target: kind,
          was_on: true,
          is_on: false,
          operator_id: null,
          monitor_id: MONITOR,
        });
      }
    });

    it("refuses a monitor everything else, and refuses an unregistered one", async () => {
      await switchOn(world, world.A, "people_import");
      await switchOn(world, world.A, "switch");
      const before = await world.trail();
      const actor = monitor(world, world.A);

      for (const [target, on] of [
        ["people_import", true],
        ["gift_file", true],
        ["switch", false],
        ["outside_helpers", true],
        ["import_reversal", false],
        [SELF_IMPORT, false],
      ] as const) {
        await expect(
          change(world, world.A, target, on, { actor }),
        ).resolves.toEqual(refused("monitor_refused"));
      }

      await expect(
        setImportReversalEverywhere(actor, { on: false, expectedRevision: 0 }),
      ).resolves.toEqual(refused("monitor_refused"));
      await expect(
        recordGateEvidence(actor, {
          target: "data_tools_release",
          gateId: "o102",
          reference: "docs/x.md",
        }),
      ).resolves.toEqual(refused("monitor_refused"));

      for (const id of [NIL_UUID, "M-Q18-2", ""]) {
        await expect(
          change(world, world.A, "people_import", false, {
            actor: monitor(world, world.A, id),
          }),
        ).resolves.toEqual(refused("monitor_refused"));
      }

      await expect(
        change(world, world.A, "people_import", false, {
          actor: monitor(world, world.B),
        }),
      ).resolves.toEqual(refused("switch_unreadable"));
      expect(await world.trail()).toEqual(before);
    });

    it("records evidence only for a known gate in its own scope", async () => {
      for (const evidence of [
        { target: "switch", gateId: "o29" },
        { target: "data_tools_release", gateId: "o102", tenantId: world.A },
        { target: "switch", gateId: "o102", tenantId: world.A },
        { target: "switch", gateId: "switch_on", tenantId: world.A },
        { target: "switch_start", gateId: "o29", tenantId: world.A },
      ]) {
        await expect(
          recordGateEvidence(
            operator(world),
            { ...evidence, reference: "docs/x.md" },
            PORTS,
          ),
        ).resolves.toEqual(refused("request_refused"));
      }

      await recordGateEvidence(operator(world), {
        target: "switch",
        gateId: "o29",
        tenantId: world.A,
        reference: "docs/o29.md",
      });
      expect(await world.evidence()).toEqual([
        {
          tenant_id: world.A,
          target: "switch",
          gate_id: "o29",
          evidence_reference: "docs/o29.md",
          operator_id: world.operatorId,
        },
      ]);
    });

    it("refuses an ID that no organization has, for a read, a change and evidence", async () => {
      const nowhere = randomUUID();
      const { client } = operator(world);

      await expect(readSwitchesAsOperator(client, nowhere)).resolves.toEqual(
        refused("organization_unknown"),
      );

      for (const target of ["people_import", "import_reversal"]) {
        for (const on of [true, false]) {
          await expect(change(world, nowhere, target, on)).resolves.toEqual(
            refused("organization_unknown"),
          );
        }
      }

      const evidence = {
        target: "switch",
        gateId: "o29",
        tenantId: nowhere,
        reference: "docs/o29.md",
      };

      await expect(
        recordGateEvidence(operator(world), evidence),
      ).resolves.toEqual(refused("organization_unknown"));

      const outsider = actorAs(world, "nobody");

      await expect(recordGateEvidence(outsider, evidence)).resolves.toEqual(
        refused("operator_needed"),
      );
      await expect(
        change(world, nowhere, "people_import", false, { actor: outsider }),
      ).resolves.toEqual(refused("operator_needed"));
      expect(await world.trail()).toEqual([]);
      expect(await world.evidence()).toEqual([]);
    });

    it("refuses an unknown target", async () => {
      await expect(
        change(world, world.A, "switch_start", true),
      ).resolves.toEqual(refused("switch_unknown"));
      await expect(
        change(world, randomUUID(), SELF_IMPORT, true),
      ).resolves.toMatchObject({ outcome: "refused" });
      expect(await world.trail()).toEqual([]);
    });
  });
}
