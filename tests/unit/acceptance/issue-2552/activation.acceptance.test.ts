import { describe, expect, it, vi } from "vitest";

import {
  ACTIVATION_REGISTRY,
  createRegistry,
} from "../../../../packages/api/src/admin/imports-migration/activation-registry";
import {
  checkAnyDataToolsKind,
  checkImportReversal,
  checkTarget,
} from "../../../../packages/api/src/admin/imports-migration/switch-state";
import { describeActivation } from "./activation-scenarios";
import {
  PORTS,
  REGISTRY,
  SELF_IMPORT,
  change,
  gatesOfTarget,
  satisfyAll,
} from "./harness";
import { memoryWorld } from "./memory-world";

describeActivation(
  "#2552 import switches",
  async () => await Promise.resolve(memoryWorld()),
);

const RELEASE = [
  "o102",
  "o103",
  "o104",
  "o98",
  "o99",
  "o70",
  "o71",
  "o101",
  "actor_authority_carrier",
];

const RECURRING = ["o12", "o31", "o36", "o37", "o38", "o39", "o40"];

const DECIDED = {
  people_import: [
    ...RELEASE,
    "o41",
    "o47",
    "o51",
    "o78",
    "o87",
    "o88",
    "o89",
    "o93",
    "performance_targets",
    "switch_off_rehearsal",
    "import_reversal_row",
  ],
  gift_file: [
    ...RELEASE,
    "o50",
    "o90",
    "o94",
    "switch_off_rehearsal",
    "import_reversal_row",
  ],
  switch: [
    ...RELEASE,
    "o29",
    "o30",
    "o19_with_o64",
    "o31_fixes",
    "d13_hosted_census",
    "o20_live_read_back",
    "o96",
    "o70_held_switch_files",
    "o72_held_switch_files",
    ...RECURRING,
  ],
  switch_scheduling: [
    "switch_on",
    "o41",
    "o47",
    "o16",
    "o22",
    "o28",
    "o49",
    "o53",
    "o25",
    "o79",
    "r07_suite",
    "s13_switch_pause_journey",
    "switch_rehearsal",
    "switch_day_owner_suites",
    "import_reversal_row_parties_and_households",
    "import_reversal_row_contact_points",
    "import_reversal_row_giving_history",
    "import_reversal_row_recurring_evidence",
    ...RECURRING,
  ],
  switch_history_money: ["switch_scheduling_on", "import_reversal_row"],
  backfill_money: [
    "switch_scheduling_on",
    "o33",
    "o34",
    "zero_donor_messages",
    "import_reversal_row",
  ],
  list_moves: ["switch_on", "o42", "o43", "counsel_q9"],
  ministry_domain: ["switch_on", "o85", "route_owner_serving_evidence"],
  notes_and_interactions: [
    "switch_scheduling_on",
    "o61",
    "import_reversal_row",
  ],
  missionary_notes: ["switch_scheduling_on", "o63", "import_reversal_row"],
  files_and_photos: ["switch_scheduling_on", "o64", "import_reversal_row"],
  applications: ["switch_scheduling_on", "o65", "import_reversal_row"],
  care: ["switch_scheduling_on", "o62", "import_reversal_row"],
  asym_help_access: ["o26", "help_access_notice_binding"],
  outside_helpers: ["o27", "o105"],
};

const ONE_OFF_PROOFS = [
  "people_import performance_targets",
  "people_import zero_effect_proof",
  "people_import switch_off_rehearsal",
  "people_import import_reversal_row",
  "gift_file zero_effect_proof",
  "gift_file switch_off_rehearsal",
  "gift_file import_reversal_row",
  "switch_scheduling import_reversal_row_parties_and_households",
  "switch_scheduling import_reversal_row_contact_points",
  "switch_scheduling import_reversal_row_giving_history",
  "switch_scheduling import_reversal_row_recurring_evidence",
  "switch_history_money import_reversal_row",
  "backfill_money import_reversal_row",
  "notes_and_interactions import_reversal_row",
  "missionary_notes import_reversal_row",
  "files_and_photos import_reversal_row",
  "applications import_reversal_row",
  "care import_reversal_row",
];

describe("#2552 gate lists", () => {
  it("covers exactly the kinds and unlocks of decision 43", () => {
    expect([...ACTIVATION_REGISTRY.targets.keys()]).toEqual(
      Object.keys(DECIDED),
    );
    expect(ACTIVATION_REGISTRY.monitors.size).toBe(0);
  });

  it.each(Object.entries(DECIDED))(
    "%s holds its decided gates",
    (target, ids) => {
      const held = gatesOfTarget(target);

      expect(held.map((gate) => gate.id)).toEqual(
        expect.arrayContaining([...ids]),
      );
      expect(new Set(held.map((gate) => gate.id)).size).toBe(held.length);

      for (const gate of held) {
        expect(gate.source).not.toBe("");
      }
    },
  );

  it("asks for each one-off proof of the ticket once, for every ministry", () => {
    const proofs = [...ACTIVATION_REGISTRY.targets.values()]
      .flatMap(({ gates, recurringGates }) => [...gates, ...recurringGates])
      .filter(({ source }) => /L0[456]/.test(source));

    expect(proofs.map(({ target, id }) => `${target} ${id}`)).toEqual(
      ONE_OFF_PROOFS,
    );
    expect(new Set(proofs.map(({ scope }) => scope))).toEqual(
      new Set(["global"]),
    );
  });

  it.each(
    Object.keys(DECIDED).flatMap((target) =>
      gatesOfTarget(target).map((gate) => [target, gate.id] as const),
    ),
  )("%s is refused with only %s missing", async (target, id) => {
    const world = memoryWorld();
    await satisfyAll(world, world.A, target, [id]);
    const before = await world.trail();

    await expect(change(world, world.A, target, true)).resolves.toEqual({
      outcome: "refused",
      code: "gates_missing",
      missing: [id],
    });
    await expect(world.trail()).resolves.toEqual(before);
  });
});

describe("#2552 kind registry", () => {
  it("gives a later kind its own gates and no part in the Data Tools rules", () => {
    expect(REGISTRY.targets.get(SELF_IMPORT)).toMatchObject({
      dataTools: false,
      needsImportReversal: false,
      gates: [{ id: "phase_29_scanner" }, { id: "d17_qualification" }],
      recurringGates: [],
    });

    for (const [target, rule] of ACTIVATION_REGISTRY.targets) {
      expect(REGISTRY.targets.get(target)).toEqual(rule);
    }
  });

  it.each([
    "people_import",
    "import_reversal",
    "data_tools_release",
    "No name",
  ])("refuses a later kind named %s", (kind) => {
    expect(() =>
      createRegistry({
        laterKinds: [
          {
            kind,
            families: [],
            gates: [{ id: "x_gate", source: "x", scope: "global" }],
          },
        ],
      }),
    ).toThrow(TypeError);
  });

  it("refuses a later kind without a gate", () => {
    expect(() =>
      createRegistry({
        laterKinds: [{ kind: "other_kind", families: [], gates: [] }],
      }),
    ).toThrow(TypeError);
  });

  it("takes a failed recurring-giving answer as unknown", async () => {
    const world = memoryWorld();
    await satisfyAll(world, world.A, "switch", RECURRING);

    await expect(
      change(world, world.A, "switch", true, {
        ports: {
          ...PORTS,
          recurringGiving: async () =>
            await Promise.reject(new Error("no answer")),
        },
      }),
    ).resolves.toMatchObject({ missing: RECURRING });
  });
});

describe("#2552 reading a switch", () => {
  it("asks on every call and keeps nothing between ministries or requests", async () => {
    const tenant = "5e694d2e-e4b0-4438-9fa9-5f6e2564561e";
    let on = true;

    const read = vi.fn(
      async () =>
        await Promise.resolve({
          tenant_id: tenant,
          switches: ["people_import", "import_reversal"].map((target) => ({
            target,
            is_on: on,
            revision: 1,
            checked_gates: [],
          })),
          reversal_everywhere: { is_on: true, revision: 0 },
        }),
    );

    const ask = async () => [
      (await checkTarget(read, tenant, "people_import", REGISTRY)).on,
      (await checkAnyDataToolsKind(read, tenant)).on,
      (await checkImportReversal(read, tenant)).on,
    ];

    await expect(ask()).resolves.toEqual([true, true, true]);
    on = false;
    await expect(ask()).resolves.toEqual([false, false, false]);
    expect(read).toHaveBeenCalledTimes(6);
  });
});
