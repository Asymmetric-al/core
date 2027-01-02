import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";

import { reversalCounts } from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import type { ReversalCounts } from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import { confirmLabel } from "../../../../packages/api/src/admin/imports-migration/reversal-run-words";
import { reasonWords } from "../../../../packages/api/src/admin/imports-migration/reversal-words";
import {
  kept,
  owned,
  projectionWorld,
  refusedAs,
  restored,
} from "../issue-2589/projection-world";
import type { ProjectionWorld, Stored } from "../issue-2589/projection-world";

const COLLEAGUE = "Jo Rivers";

const NO_OFFER = {
  prepare: false,
  items: false,
  confirm: false,
  stop: false,
  resume: false,
};

const NOT_FINISHED =
  "This import reversal couldn't be finished. Items already reversed stay reversed.";

const RESUME_IT = "Resume it to go on with the items that are left.";
const ASK_SOMEBODY = "Ask a colleague who can resume it.";

const many = (count: number, make: (record: string) => Stored) =>
  Array.from({ length: count }, () => make(randomUUID()));

const counted = (changes: Partial<ReversalCounts>): ReversalCounts => {
  const counts = {
    total: 0,
    effects: 0,
    ready: 0,
    owner: 0,
    stays: 0,
    restores: 0,
    empties: 0,
    removals: 0,
    people: 0,
    households: 0,
    trashes: 0,
    revisions: 0,
    ...changes,
  };

  const { restores, removals, people, households, trashes, revisions } = counts;

  const ready = restores + removals + people + households + trashes + revisions;

  const total = ready + counts.owner + counts.stays;

  return { ...counts, ready, total, effects: total };
};

describe("#2598 the button that confirms an import reversal", () => {
  let w: ProjectionWorld;

  beforeEach(() => {
    w = projectionWorld();
  });

  it("names the result and carries the numbers and versions to send back", async () => {
    w.grant("imports.reverse");
    w.prepared([
      ...many(2, (id) => restored(id)),
      ...many(1, (id) => restored(id, { empties: true })),
      ...many(2, (id) =>
        restored(id, {
          action: "archive_person",
          reason: "untouched",
          target: "person",
        }),
      ),
      ...many(4, (id) => kept(id, "edited")),
    ]);

    const { confirm, label, offers, progress, results, revision, version } =
      await w.summary();

    expect({ label, offers, progress, results, revision, version }).toEqual({
      label: { code: "prepared", label: "Reversal prepared" },
      offers: { ...NO_OFFER, items: true, confirm: true },
      progress: null,
      results: [],
      revision: 7,
      version: 2,
    });
    expect(confirm?.label).toBe("Restore 3 values and archive 2 people");
    expect(confirm?.counts).toEqual(w.state.attempt?.counts);
    expect(reversalCounts.parse(confirm?.counts)).toEqual(
      counted({ restores: 3, empties: 1, people: 2, stays: 4 }),
    );
  });

  it.each<[string, Partial<ReversalCounts>]>([
    [
      "Restore 1,204 values and archive 37 people",
      { restores: 1204, people: 37 },
    ],
    ["Restore 1 value", { restores: 1 }],
    ["Restore 2 values", { restores: 2, empties: 2, stays: 40 }],
    ["Remove 1 addition", { removals: 1 }],
    ["Restore 3 values and remove 2 additions", { restores: 3, removals: 2 }],
    ["Archive 1 person and 1 household", { people: 1, households: 1 }],
    ["Archive 1,000 households", { households: 1000 }],
    ["Move 1 item to Trash", { trashes: 1 }],
    [
      "Move 3 items to Trash and make 1 private draft",
      { trashes: 3, revisions: 1 },
    ],
    ["Make 2 private drafts", { revisions: 2 }],
    [
      "Restore 4 values, archive 2 people and 1 household, and move 3 items to Trash",
      { restores: 4, people: 2, households: 1, trashes: 3 },
    ],
    ["Finish and leave 1 item as it is", { owner: 1 }],
    ["Finish and leave 1,204 items as they are", { owner: 4, stays: 1200 }],
  ])("says “%s”", (label, changes) => {
    expect(confirmLabel(counted(changes))).toBe(label);
    expect(label).not.toMatch(/revers|undo|void|refund/i);
  });

  it.each<[string, (world: ProjectionWorld) => void]>([
    [
      "the person may not reverse",
      (world) => {
        world.grant("imports.view", "imports.prepare", "imports.run");
        world.prepared([restored(randomUUID())]);
      },
    ],
    [
      "import reversal is switched off",
      (world) => {
        world.grant("imports.reverse");
        world.prepared([restored(randomUUID())]);
        world.state.isOn = false;
      },
    ],
    [
      "nobody can tell whether it is on",
      (world) => {
        world.grant("imports.reverse");
        world.prepared([restored(randomUUID())]);
        world.state.failing = "read_imports_switches";
      },
    ],
    [
      "the page expired",
      (world) => {
        world.grant("imports.reverse");
        world.prepared([restored(randomUUID())], {
          closed: "expired",
          counts: null,
        });
      },
    ],
    [
      "the import changed nothing",
      (world) => {
        world.grant("imports.reverse");
        world.prepared([]);
      },
    ],
    [
      "somebody confirmed it already",
      (world) => {
        world.grant("imports.reverse");
        world.confirmed([restored(randomUUID())]);
      },
    ],
  ])("isn't there while %s", async (_reason, change) => {
    change(w);

    await expect(w.summary()).resolves.toMatchObject({
      confirm: null,
      offers: { confirm: false },
    });
  });

  it("isn't there as long as the correction of people isn't connected", async () => {
    const live = projectionWorld({ hasPeople: false });
    live.grant("imports.reverse");
    live.prepared([restored(randomUUID())]);

    await expect(live.summary()).resolves.toMatchObject({
      state: "prepared",
      confirm: null,
      offers: { prepare: false, confirm: false },
    });
  });
});

describe("#2598 the page while an import reversal runs", () => {
  let w: ProjectionWorld;

  beforeEach(() => {
    w = projectionWorld();
    w.grant("imports.reverse");
  });

  it("shows real counts, Stop and the version that Stop needs", async () => {
    w.confirmed([
      ...many(38, (id) => restored(id, { outcome: "restored" })),
      ...many(4, (id) => restored(id, { outcome: "edited" })),
      ...many(1031, (id) => restored(id)),
      ...many(2, (id) => kept(id, "sent")),
      owned("gift_batches", "batch", randomUUID()),
    ]);

    const shown = await w.summary();

    expect(shown).toMatchObject({
      state: "running",
      label: { code: "reversing", label: "Reversing" },
      problem: null,
      waiting: null,
      progress: {
        text: "42 of 1,073 items checked. 38 changed. 4 left as they are.",
        checked: 42,
        total: 1073,
      },
      results: [],
      version: 6,
      stopVersion: 3,
      revision: 7,
      expires: null,
      confirm: null,
      offers: { ...NO_OFFER, items: true, stop: true },
      counts: { total: 1076 },
    });
    expect(
      shown.counts?.groups.map(({ bucket, label, count }) => [
        bucket,
        label,
        count,
      ]),
    ).toEqual([
      ["now", "Reversed or still to do", 1069],
      ["owner", "Needs its owner's correction", 1],
      ["stays", "Stays as it is", 6],
    ]);
  });

  it.each<[number, number, number, string]>([
    [0, 0, 1, "0 of 1 item checked."],
    [1, 0, 1, "1 of 1 item checked. 1 changed."],
    [0, 1, 2, "1 of 2 items checked. 1 left as it is."],
    [2, 3, 7, "5 of 7 items checked. 2 changed. 3 left as they are."],
  ])(
    "counts %i changed and %i left of %i in words",
    async (applied, skipped, ready, text) => {
      w.confirmed([
        ...many(applied, (id) => restored(id, { outcome: "restored" })),
        ...many(skipped, (id) => restored(id, { outcome: "edited" })),
        ...many(ready - applied - skipped, (id) => restored(id)),
      ]);

      await expect(w.summary()).resolves.toMatchObject({ progress: { text } });
    },
  );

  it.each([
    ["import_reversal", "Waiting to start, after an import reversal."],
    ["people_import", "Waiting to start, after a People import."],
    ["review", "Waiting for another job to finish."],
    ["first_importer", "Waiting for another job to finish."],
    ["duplicate_filing", "Waiting for another job to finish."],
    ["older_job", "Waiting for another job to finish."],
    ["a_later_kind", "Waiting for another job to finish."],
    [null, "Waiting to start."],
  ])("says what it waits for behind %s", async (blocker, waiting) => {
    w.confirmed([restored(randomUUID())], { schedule: "waiting", blocker });

    await expect(w.summary()).resolves.toMatchObject({
      state: "running",
      label: { code: "reversing" },
      waiting,
      offers: { stop: true },
    });
  });

  it("says that it goes on by itself after a pause", async () => {
    w.confirmed([restored(randomUUID())], { schedule: "paused" });

    await expect(w.summary()).resolves.toMatchObject({
      state: "running",
      waiting: "Paused. We'll try again.",
      offers: { stop: true, resume: false },
    });
  });

  it("keeps Stop when import reversal is off or the correction of people isn't connected", async () => {
    const live = projectionWorld({ hasPeople: false });

    for (const world of [w, live]) {
      world.grant("imports.reverse");
      world.confirmed([restored(randomUUID())]);
      world.state.isOn = false;

      await expect(world.summary()).resolves.toMatchObject({
        offers: { ...NO_OFFER, items: true, stop: true },
      });
    }
  });

  it("offers nothing more once somebody pressed Stop", async () => {
    w.confirmed([restored(randomUUID())], {
      state: "stopping",
      cause: "asked",
    });

    await expect(w.summary()).resolves.toMatchObject({
      state: "stopping",
      label: { code: "reversing", label: "Reversing" },
      problem: null,
      offers: { ...NO_OFFER, items: true },
    });
  });

  it("shows the progress to a person who follows along, and no button", async () => {
    const other = projectionWorld();
    other.grant("imports.view");
    other.confirmed([restored(randomUUID(), { outcome: "restored" })]);

    await expect(other.summary()).resolves.toMatchObject({
      state: "running",
      progress: { checked: 1, total: 1 },
      offers: NO_OFFER,
    });
  });

  it("goes on after the time to reverse is over", async () => {
    w.permissions.moveClockTo(new Date("2027-04-02T00:00:00Z"));

    for (const [state, code] of [
      ["running", "reversing"],
      ["stopped", "partly_reversed"],
      ["finished", "reversed"],
    ]) {
      w.confirmed([restored(randomUUID(), { outcome: "restored" })], {
        state: state ?? null,
        cause: state === "stopped" ? "asked" : null,
      });

      await expect(w.summary()).resolves.toMatchObject({
        state,
        label: { code },
        deadline: "1 April 2027, 5:00 AM Indochina Time",
        offers: { stop: state === "running", resume: state === "stopped" },
      });
    }
  });
});

describe("#2598 the page of an import reversal that stopped or failed", () => {
  const items = [
    ...many(2, (id) => restored(id, { outcome: "restored" })),
    restored(randomUUID()),
  ];

  let w: ProjectionWorld;

  beforeEach(() => {
    w = projectionWorld();
    w.grant("imports.reverse");
  });

  it.each<[JsonObject, string]>([
    [{ cause: "asked" }, "Stopped. Items already reversed stay reversed."],
    [
      { cause: "authority_lost", acting_user: randomUUID() },
      "Stopped. The person running this no longer had permission.",
    ],
    [
      {
        cause: "authority_lost",
        acting_user: randomUUID(),
        acting_user_name: COLLEAGUE,
      },
      "Stopped. Jo Rivers no longer had permission.",
    ],
    [{ cause: "authority_lost" }, "Stopped. You no longer had permission."],
    [
      { cause: "organization_suspended" },
      "Stopped. Your ministry's access was suspended.",
    ],
    [
      { cause: "import_reversal_off" },
      "Stopped. Import reversal was switched off.",
    ],
    [
      { cause: "switch_unknown" },
      "Stopped. We couldn't check whether import reversal is on.",
    ],
    [
      { cause: "a_later_cause" },
      "Stopped. Items already reversed stay reversed.",
    ],
    [{ state: "failed", cause: "repeated_failure" }, NOT_FINISHED],
    [{ state: "failed", cause: "owner_unavailable" }, NOT_FINISHED],
  ])("says why with %o, and how it goes on", async (changes, happened) => {
    w.confirmed(items, { state: "stopped", ...changes });

    await expect(w.summary()).resolves.toMatchObject({
      state: changes.state ?? "stopped",
      label: { code: "partly_reversed", label: "Partly reversed" },
      problem: { happened, nextStep: RESUME_IT },
      progress: { text: "2 of 3 items checked. 2 changed." },
      results: [{ code: "restored", label: "Values restored", count: 2 }],
      version: 6,
      offers: { ...NO_OFFER, items: true, resume: true },
    });
  });

  it("is only partly reversed even before the first item", async () => {
    w.confirmed([restored(randomUUID())], { state: "stopped", cause: "asked" });

    await expect(w.summary()).resolves.toMatchObject({
      label: { code: "partly_reversed" },
      progress: { text: "0 of 1 item checked." },
      results: [],
    });
  });

  it("hides who lost the permission while values are hidden", async () => {
    w.state.hidden = true;
    w.confirmed(items, {
      state: "stopped",
      cause: "authority_lost",
      acting_user: randomUUID(),
      acting_user_name: COLLEAGUE,
    });

    await expect(w.summary()).resolves.toMatchObject({
      valuesHidden: true,
      problem: {
        happened: "Stopped. The person running this no longer had permission.",
      },
    });
    expect(w.said.join("")).not.toContain(COLLEAGUE);
  });

  it.each<[string, string, (world: ProjectionWorld) => void]>([
    [
      "the person may not reverse",
      ASK_SOMEBODY,
      (world) => {
        world.grant("imports.view");
      },
    ],
    [
      "import reversal is switched off",
      "Import reversal isn't available for your ministry right now. Ask Asym when it will be available again.",
      (world) => {
        world.grant("imports.reverse");
        world.state.isOn = false;
      },
    ],
    [
      "import reversal is switched off, and the person may not reverse",
      "Import reversal isn't available for your ministry right now. Ask Asym when it will be available again.",
      (world) => {
        world.grant("imports.view");
        world.state.isOn = false;
      },
    ],
    [
      "nobody can tell whether it is on",
      "We couldn't check whether this is switched on. Try again in a few minutes.",
      (world) => {
        world.grant("imports.reverse");
        world.state.failing = "read_imports_switches";
      },
    ],
  ])("offers no Resume while %s", async (_reason, nextStep, change) => {
    const world = projectionWorld();
    change(world);
    world.confirmed(items, { state: "failed", cause: "repeated_failure" });

    await expect(world.summary()).resolves.toMatchObject({
      problem: { nextStep },
      offers: { resume: false },
    });
  });

  it.each(["stopped", "failed"])(
    "goes on checking whether it is on again after it %s, as nobody could tell",
    async (state) => {
      w.grant("imports.view");
      w.state.failing = "read_imports_switches";
      w.confirmed(items, { state, cause: "repeated_failure" });

      await expect(w.summary()).resolves.toMatchObject({
        state,
        waiting:
          "We couldn't check whether import reversal is on. We'll check again.",
      });
    },
  );

  it("offers no Resume as long as the correction of people isn't connected", async () => {
    const live = projectionWorld({ hasPeople: false });
    live.grant("imports.reverse");
    live.confirmed(items, { state: "stopped", cause: "asked" });

    await expect(live.summary()).resolves.toMatchObject({
      problem: {
        nextStep:
          "Data Tools isn't available right now. Try again in a few minutes.",
      },
      offers: { resume: false },
    });
  });
});

describe("#2598 the results of an import reversal", () => {
  let w: ProjectionWorld;

  beforeEach(() => {
    w = projectionWorld();
    w.grant("imports.view");
  });

  it("stay on the page, counted by what really happened", async () => {
    w.confirmed(
      [
        ...many(3, (id) => restored(id, { outcome: "restored" })),
        ...many(2, (id) =>
          restored(id, { action: "remove", outcome: "removed" }),
        ),
        ...many(2, (id) =>
          restored(id, {
            action: "archive_person",
            outcome: "person_archived",
          }),
        ),
        restored(randomUUID(), {
          action: "archive_household",
          outcome: "household_archived",
        }),
        restored(randomUUID(), { action: "trash", outcome: "trashed" }),
        restored(randomUUID(), {
          action: "private_revision",
          outcome: "revised",
        }),
        ...many(4, (id) => restored(id, { outcome: "edited" })),
        ...many(5, (id) => kept(id, "sent")),
        owned("gift_batches", "batch", randomUUID()),
      ],
      { state: "finished_left" },
    );

    const shown = await w.summary();

    expect(shown).toMatchObject({
      state: "finished_left",
      label: { code: "partly_reversed", label: "Partly reversed" },
      problem: null,
      waiting: null,
      progress: {
        text: "14 of 14 items checked. 10 changed. 4 left as they are.",
      },
      offers: NO_OFFER,
    });
    expect(
      shown.results.map(({ code, label, count }) => [code, label, count]),
    ).toEqual([
      ["restored", "Values restored", 3],
      ["removed", "Additions removed", 2],
      ["person_archived", "People archived", 2],
      ["household_archived", "Households archived", 1],
      ["trashed", "Moved to Trash", 1],
      ["revised", "Private drafts made", 1],
      ["skipped", "Left as they are because something changed", 4],
      ["owner", "Needs its owner's correction", 1],
      ["stays", "Stays as it is", 5],
    ]);
    expect(
      shown.counts?.groups.map(({ label, count }) => [label, count]),
    ).toEqual([
      ["Reversed", 10],
      ["Needs its owner's correction", 1],
      ["Stays as it is", 9],
    ]);
  });

  it("say Reversed only when nothing is left", async () => {
    w.confirmed(
      many(2, (id) => restored(id, { outcome: "restored" })),
      { state: "finished" },
    );

    await expect(w.summary()).resolves.toMatchObject({
      state: "finished",
      label: { code: "reversed", label: "Reversed" },
      results: [{ code: "restored", count: 2 }],
      problem: null,
    });
  });

  it("count no progress when there was nothing to change", async () => {
    w.confirmed(
      many(2, (id) => kept(id, "sent")),
      { state: "finished_left" },
    );

    await expect(w.summary()).resolves.toMatchObject({
      progress: null,
      results: [{ code: "stays", label: "Stays as it is", count: 2 }],
    });
  });
});

describe("#2598 who did what", () => {
  const colleague = randomUUID();
  const at = (minute: number) => `2027-03-04T08:0${minute}:00.000000Z`;

  let w: ProjectionWorld;

  beforeEach(() => {
    w = projectionWorld();
    w.grant("imports.view");
  });

  const everyStep = (): readonly JsonObject[] => {
    const own = { actor_id: w.assignment.userId, actor_name: "Mia Stone" };
    const other = { actor_id: colleague, actor_name: COLLEAGUE };

    const steps: readonly JsonObject[] = [
      { ...own, step: "prepare" },
      { ...own, step: "prepared" },
      { ...other, step: "confirm" },
      { ...other, step: "queued" },
      { ...other, step: "start" },
      { ...other, step: "pause", cause: "switch_unknown" },
      { ...other, step: "stop", cause: "asked" },
      { ...other, step: "stopped", cause: "asked" },
      { ...own, step: "resume", actor_id: colleague, actor_name: null },
      { ...other, step: "stop", cause: "authority_lost" },
      { ...other, step: "stopped", cause: "authority_lost" },
      { step: "resume", actor_id: colleague, actor_left: true },
      { ...other, step: "failed", cause: "repeated_failure" },
      { ...own, step: "resume" },
      { ...own, step: "finish" },
    ];

    return steps.map((step, index) => ({
      cause: null,
      ...step,
      seq: index + 1,
      at: at(index % 10),
    }));
  };

  it("is told in order, with the person who pressed each button", async () => {
    w.confirmed([restored(randomUUID(), { outcome: "restored" })], {
      state: "finished",
      steps: [...everyStep()],
    });

    const { steps } = await w.summary();

    expect(steps.slice(0, 2)).toMatchObject([{ at: at(0) }, { at: at(1) }]);
    expect(steps.map(({ label, by }) => [label, by])).toEqual([
      ["Started to prepare", "You"],
      ["Reversal prepared", null],
      ["Confirmed the import reversal", COLLEAGUE],
      ["Started to reverse items", null],
      ["Paused", null],
      ["Stopped the import reversal", COLLEAGUE],
      ["Resumed the import reversal", "A colleague"],
      ["Stopped because somebody no longer had permission", null],
      ["Resumed the import reversal", "A former staff member"],
      ["Failed", null],
      ["Resumed the import reversal", "You"],
      ["Finished", null],
    ]);
    expect(w.said.join("")).not.toContain(colleague);
    expect(w.said.join("")).not.toContain("Mia Stone");
  });

  it("names nobody while values are hidden", async () => {
    w.state.hidden = true;
    w.confirmed([restored(randomUUID(), { outcome: "restored" })], {
      state: "finished",
      steps: [...everyStep()],
    });

    const { steps } = await w.summary();

    expect(new Set(steps.map(({ by }) => by))).toEqual(
      new Set(["You", "A colleague", null]),
    );
    expect(w.said.join("")).not.toContain(COLLEAGUE);
  });

  it.each([
    ["organization_suspended", "Stopped because access was suspended"],
    ["import_reversal_off", "Stopped because import reversal was switched off"],
    [
      "switch_unknown",
      "Stopped because we couldn't check whether import reversal is on",
    ],
    ["a_later_cause", "Stopped"],
  ])("says why it stopped by itself with %s", async (cause, label) => {
    w.confirmed([restored(randomUUID())], {
      state: "stopped",
      cause,
      steps: [
        { step: "stop", at: at(1), actor_id: colleague, cause },
        { step: "stopped", at: at(1), actor_id: colleague, cause },
      ],
    });

    const { steps } = await w.summary();

    expect(steps.map((step) => [step.label, step.by])).toEqual([[label, null]]);
  });
});

describe("#2598 the itemised results after Confirm", () => {
  const ana = randomUUID();
  const household = randomUUID();
  const page = randomUUID();

  const items: readonly Stored[] = [
    restored(ana, { outcome: "restored" }),
    restored(ana, { field: "email", empties: true, outcome: "restored" }),
    restored(ana, { action: "remove", reason: "unused", outcome: "removed" }),
    restored(ana, {
      action: "archive_person",
      reason: "untouched",
      target: "person",
      outcome: "person_archived",
    }),
    restored(ana, {
      action: "archive_household",
      reason: "unused",
      target: "household",
      item: household,
      outcome: "household_archived",
    }),
    restored(ana, { outcome: "edited" }),
    restored(ana),
    kept(ana, "sent"),
    owned("gift_batches", "batch", randomUUID()),
    {
      ...owned("website", "trash", page, "now"),
      action: "trash",
      outcome: "trashed",
    },
    {
      ...owned("website", "private_revision", page, "now"),
      action: "private_revision",
      outcome: "revised",
    },
    {
      ...owned("website", "trash", page, "now"),
      action: "trash",
      outcome: "referenced",
    },
  ];

  let w: ProjectionWorld;

  beforeEach(() => {
    w = projectionWorld();
    w.grant("imports.reverse");
    w.answers.sight = () => ({ sight: "seen", label: "Ana Field", now: [] });
  });

  it("say what happened to each item, and why one was left", async () => {
    w.confirmed(items);

    const { rows } = await w.items();

    expect(
      rows.map(({ bucket, group, happens, reason }) => [
        bucket,
        group,
        happens,
        reason,
      ]),
    ).toEqual([
      [
        "now",
        "Reversed",
        "Went back to what it was before the import",
        reasonWords("last_write"),
      ],
      ["now", "Reversed", "Is empty again", reasonWords("last_write")],
      [
        "now",
        "Reversed",
        "Was taken off this record again",
        reasonWords("unused"),
      ],
      ["now", "Reversed", "This person was archived", reasonWords("untouched")],
      ["now", "Reversed", "This household was archived", reasonWords("unused")],
      ["stays", "Stays as it is", "Stays as it is", reasonWords("edited")],
      [
        "now",
        "Still to do",
        "Goes back to what it was before the import",
        reasonWords("last_write"),
      ],
      ["stays", "Stays as it is", "Stays as it is", reasonWords("sent")],
      [
        "owner",
        "Needs its owner's correction",
        "Needs its owner's correction",
        reasonWords("batch"),
      ],
      ["now", "Reversed", "Went to Trash", reasonWords("trash")],
      [
        "now",
        "Reversed",
        "Got its earlier content back as a private draft",
        reasonWords("private_revision"),
      ],
      ["stays", "Stays as it is", "Stays as it is", reasonWords("referenced")],
    ]);
  });

  it("name the group before Confirm as the page does", async () => {
    w.prepared([
      restored(ana),
      kept(ana, "sent"),
      owned("gift_batches", "batch", randomUUID()),
    ]);

    const { rows } = await w.items();

    expect(rows.map(({ group }) => group)).toEqual([
      "Can be reversed now",
      "Stays as it is",
      "Needs its owner's correction",
    ]);
  });

  it("are filtered by what they show now", async () => {
    w.confirmed(items);

    await expect(w.items({ bucket: "stays" })).resolves.toMatchObject({
      rows: [
        { reason: reasonWords("edited") },
        { reason: reasonWords("sent") },
        { reason: reasonWords("referenced") },
      ],
    });
    await expect(w.items({ reason: "edited" })).resolves.toMatchObject({
      rows: [{ bucket: "stays" }],
    });

    const { rows } = await w.items({ bucket: "now", family: "people" });

    expect(rows.map(({ group }) => group)).toEqual([
      ...Array.from({ length: 5 }, () => "Reversed"),
      "Still to do",
    ]);
  });

  it("stay on one list while the next batches run", async () => {
    w.confirmed(
      many(70, (id) => restored(id)),
      {},
      4,
    );

    const first = await w.items();
    const attempt = { ...w.state.attempt, version: 9 };
    w.state.attempt = attempt;

    await expect(
      w.items({ version: "4", after: first.nextAfterRow ?? "" }),
    ).resolves.toMatchObject({ rows: { length: 20 }, nextAfterRow: null });
    await expect(refusedAs(w.items({ version: "10" }))).resolves.toBe(
      "changed_elsewhere",
    );
  });

  it("start again when the page was opened before Confirm", async () => {
    w.confirmed([restored(ana)]);

    await expect(refusedAs(w.items({ version: "2" }))).resolves.toBe(
      "changed_elsewhere",
    );
    await expect(w.items({ version: "3" })).resolves.toMatchObject({
      rows: { length: 1 },
    });
  });

  it("say about a restricted person only that something was done", async () => {
    w.answers.sight = () => ({ sight: "alias", alias: "Person 7" });
    w.confirmed([
      restored(ana, { field: "email", empties: true, outcome: "restored" }),
      restored(ana, {
        action: "archive_person",
        reason: "untouched",
        target: "person",
        outcome: "person_archived",
      }),
      restored(ana, { outcome: "gift" }),
      restored(ana),
    ]);

    const { rows } = await w.items();
    const [text] = w.said;

    expect(
      rows.map(({ record, group, change, happens, reason }) => [
        record,
        group,
        change,
        happens,
        reason,
      ]),
    ).toEqual([
      [
        "Person 7",
        "Reversed",
        "Reversed",
        "Went back to what it was before the import",
        "Nothing stood in the way.",
      ],
      [
        "Person 7",
        "Reversed",
        "Reversed",
        "Went back to what it was before the import",
        "Nothing stood in the way.",
      ],
      [
        "Person 7",
        "Stays as it is",
        "Stays as it is",
        "Stays as it is",
        "This can't be reversed.",
      ],
      [
        "Person 7",
        "Still to do",
        "Still to do",
        "Goes back to what it was before the import",
        "Nothing stands in the way.",
      ],
    ]);
    expect(text).not.toMatch(/gift|archived|empty|email/i);
    expect(text).not.toContain(ana);
  });

  it.each(["gift", "edited"])(
    "don't let the reason %s tell what happened to a restricted person",
    async (reason) => {
      w.answers.sight = () => ({ sight: "alias", alias: "Person 7" });
      w.confirmed([
        restored(ana, { outcome: "gift" }),
        restored(ana, { outcome: "edited" }),
      ]);

      await expect(w.items({ reason })).resolves.toMatchObject({ rows: [] });
    },
  );
});

describe("#2601 until when an import can be reversed", () => {
  const UNTIL = "1 April 2027, 5:00 AM Indochina Time";

  it("is told with the time that is left, on the page and in the list", async () => {
    const w = projectionWorld();
    w.grant("imports.view", "imports.reverse");
    w.state.list = [w.importId];

    await expect(w.summary()).resolves.toMatchObject({
      deadline: UNTIL,
      hint: "in 28 days",
    });
    await expect(w.wholeList()).resolves.toMatchObject({
      reversal: true,
      imports: [{ reversalDeadline: UNTIL, reversalHint: "in 28 days" }],
    });
  });

  it("loses the time that is left when it is over or somebody confirmed", async () => {
    const w = projectionWorld();
    w.grant("imports.view", "imports.reverse");
    w.state.list = [w.importId];
    w.confirmed([restored(randomUUID())]);

    await expect(w.summary()).resolves.toMatchObject({
      deadline: UNTIL,
      hint: null,
    });
    await expect(w.wholeList()).resolves.toMatchObject({
      imports: [{ reversalDeadline: UNTIL, reversalHint: null }],
    });

    const late = projectionWorld({ deadline: "2027-03-04T09:00:00.000000Z" });
    late.grant("imports.reverse");

    await expect(late.summary()).resolves.toMatchObject({
      state: "closed",
      deadline: "4 March 2027, 4:00 PM Indochina Time",
      hint: null,
    });
  });

  it("isn't promised in the list as long as nobody can reverse an import here", async () => {
    const w = projectionWorld({ hasPeople: false });
    w.grant("imports.view");
    w.state.list = [w.importId];

    await expect(w.wholeList()).resolves.not.toHaveProperty("reversal");
  });
});

describe("#2607 the second label in the list of imports", () => {
  it.each([
    ["running", "reversing", "Reversing"],
    ["stopping", "reversing", "Reversing"],
    ["stopped", "partly_reversed", "Partly reversed"],
    ["failed", "partly_reversed", "Partly reversed"],
    ["finished_left", "partly_reversed", "Partly reversed"],
    ["finished", "reversed", "Reversed"],
  ])("is right beside an import with %s", async (state, code, label) => {
    const w = projectionWorld();
    w.grant("imports.view");
    w.state.list = [randomUUID(), w.importId];
    w.confirmed([restored(randomUUID())], { state, final_counts: null });

    const list = await w.list();

    expect(list.map(({ reversalLabel }) => reversalLabel)).toEqual([
      undefined,
      { code, label },
    ]);
  });
});
