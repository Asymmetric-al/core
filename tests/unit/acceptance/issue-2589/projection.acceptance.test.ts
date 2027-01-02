import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";

import {
  excludedUnit,
  STAY_CODES,
} from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import {
  FAMILY_REASONS,
  REVERSAL_REASONS,
} from "../../../../packages/api/src/admin/imports-migration/reversal-families";
import {
  RECORD_FAMILIES,
  REVERSAL_BUCKETS,
} from "../../../../packages/api/src/admin/imports-migration/reversal-groups";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { abandonCode } from "../../../../packages/api/src/admin/imports-migration/reversal-job-records";
import {
  canPrepareAgain,
  CLOSED_CODES,
  closedWords,
  reasonWords,
} from "../../../../packages/api/src/admin/imports-migration/reversal-words";
import { routesWith, WORKING_OWNERS } from "./owners";
import {
  DEADLINE,
  kept,
  owned,
  projectionWorld,
  refusedAs,
  restored,
} from "./projection-world";
import type { ItemFilters, ProjectionWorld, Stored } from "./projection-world";

const HIDDEN = { sight: "hidden" } as const;

const NO_OFFER = {
  prepare: false,
  items: false,
  confirm: false,
  stop: false,
  resume: false,
};

const seen = (label: string) => ({ sight: "seen", label, now: [] }) as const;

const many = (count: number, make: (record: string) => Stored) =>
  Array.from({ length: count }, () => make(randomUUID()));

const everyFamily = (person: string, item = randomUUID()): readonly Stored[] =>
  RECORD_FAMILIES.flatMap((family) =>
    REVERSAL_BUCKETS.flatMap((bucket) =>
      FAMILY_REASONS[family][bucket].map((reason): Stored =>
        family === "people" || family === "protections"
          ? {
              bucket,
              family,
              reason,
              record: person,
              target: family === "protections" ? "kept" : "field",
              ...(bucket === "now" && { action: "restore" }),
            }
          : {
              ...owned(family, reason, item, bucket),
              ...(bucket === "now" && {
                action: reason === "trash" ? "trash" : "private_revision",
              }),
            },
      ),
    ),
  );

const STILL_SAVING =
  "This import is still saving rows. It can be reversed once they are saved.";

const STANDS_IN_THE_WAY: readonly (readonly [
  string,
  (world: ProjectionWorld) => void,
  string,
])[] = [
  [
    "it is switched off",
    (world) => {
      world.grant("imports.view", "imports.reverse");
      world.state.isOn = false;
    },
    "Import reversal isn't available for your ministry right now. Ask Asym when it will be available again.",
  ],
  [
    "nobody can tell whether it is on",
    (world) => {
      world.grant("imports.view", "imports.reverse");
      world.state.failing = "read_imports_switches";
    },
    "We couldn't check whether this is switched on. Try again in a few minutes.",
  ],
  [
    "it is switched off, the import saves rows and the person may not reverse",
    (world) => {
      world.grant("imports.view");
      world.state.isOn = false;
      world.state.opened = { still_writes: true };
    },
    "Import reversal isn't available for your ministry right now. Ask Asym when it will be available again.",
  ],
  [
    "the person may not reverse",
    (world) => {
      world.grant("imports.view");
    },
    "Ask a colleague who can prepare it again.",
  ],
];

const CHECKS_AGAIN =
  "We couldn't check whether import reversal is on. We'll check again.";

const OFF_FOR_NOW = {
  problem: {
    happened: "Import reversal isn't available for your ministry right now.",
    nextStep: "Ask Asym when it will be available again.",
  },
  waiting: null,
  hint: null,
  offers: { prepare: false, confirm: false },
};

const BEFORE_A_PRESS: readonly (readonly [
  string,
  "none" | "prepared",
  (world: ProjectionWorld) => void,
])[] = [
  ["nobody prepared one", "none", () => undefined],
  [
    "a page is prepared",
    "prepared",
    (world) => {
      world.prepared([restored(randomUUID())]);
    },
  ],
];

describe("#2589 the summary of a prepared page", () => {
  let w: ProjectionWorld;

  beforeEach(() => {
    w = projectionWorld();
  });

  it("puts everything in one of three groups that add up, with the nine families under them", async () => {
    w.grant("imports.view");
    w.prepared([
      ...many(12, (id) => restored(id, { empties: true })),
      ...many(3, (id) => restored(id)),
      ...many(2, (id) => kept(id, "edited")),
      ...many(1, (id) =>
        kept(id, "never_removed", { family: "protections", target: "kept" }),
      ),
    ]);

    const { counts, label, state } = await w.summary();

    expect({ label, state }).toEqual({
      label: { code: "prepared", label: "Reversal prepared" },
      state: "prepared",
    });
    expect(counts).toMatchObject({ total: 18, empties: 12 });
    expect(counts?.groups.map((group) => [group.label, group.count])).toEqual([
      ["Can be reversed now", 15],
      ["Needs its owner's correction", 0],
      ["Stays as it is", 3],
    ]);
    expect(
      new Set(
        counts?.groups.flatMap(({ families }) =>
          families.map(({ family }) => family),
        ),
      ),
    ).toEqual(new Set(RECORD_FAMILIES));
    expect(
      counts?.groups.map(({ families }) =>
        families.flatMap(({ family, count }) =>
          count === 0 ? [] : [[family, count]],
        ),
      ),
    ).toEqual([
      [["people", 15]],
      [],
      [
        ["people", null],
        ["protections", null],
      ],
    ]);
  });

  it("counts the same for a person who sees every record and for one who sees none", async () => {
    w.grant("imports.view", "imports.prepare");
    w.prepared([
      ...many(4, (id) => restored(id)),
      ...many(2, (id) => kept(id, "sent")),
    ]);

    w.answers.sight = () => seen("Ana");
    const all = await w.summary();
    const { rows } = await w.items();
    w.answers.sight = () => HIDDEN;
    const none = await w.summary();

    expect(rows).toHaveLength(6);
    await expect(w.items()).resolves.toMatchObject({ rows: [] });
    expect(none.counts).toEqual(all.counts);
  });

  it("names dates in the time zone of the ministry", async () => {
    w.grant("imports.view");
    w.prepared();

    await expect(w.summary()).resolves.toMatchObject({
      expires: "5 March 2027, 4:00 PM Indochina Time",
      deadline: "1 April 2027, 5:00 AM Indochina Time",
      steps: [
        {
          label: "Started to prepare",
          by: "You",
          when: "4 March 2027, 3:00 PM Indochina Time",
        },
      ],
    });
  });

  it("names nobody else who worked on it", async () => {
    w.grant("imports.view");
    const actor = randomUUID();
    w.prepared([], {
      prepared_by: actor,
      steps: [
        { step: "prepare", at: "2027-03-04T08:00:00Z", actor_id: actor },
        { step: "prepared", at: "2027-03-04T08:01:00Z", actor_id: actor },
      ],
    });

    const { steps } = await w.summary();

    expect(steps.map(({ label, by }) => [label, by])).toEqual([
      ["Started to prepare", "A colleague"],
      ["Reversal prepared", null],
    ]);
    expect(w.said.join("")).not.toContain(actor);
  });

  it("offers Prepare reversal to a person who may reverse, with the revision to send", async () => {
    w.grant("imports.reverse", "imports.view");

    await expect(w.summary()).resolves.toMatchObject({
      state: "none",
      revision: 7,
      offers: { prepare: true, items: false },
    });
  });

  it.each<[string, (world: ProjectionWorld) => void]>([
    [
      "nobody may reverse",
      (world) => {
        world.grant("imports.view", "imports.prepare");
      },
    ],
    [
      "the switch is off",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.isOn = false;
      },
    ],
    [
      "the time to reverse is over",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.opened = { deadline: "2027-03-04T09:00:00Z" };
      },
    ],
    [
      "the import still saves rows",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.opened = { still_writes: true };
      },
    ],
    [
      "the import hasn't changed anything",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.opened = { deadline: null };
      },
    ],
    [
      "it isn't a People import",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.opened = { kind: "gift_file" };
      },
    ],
    [
      "an attempt is already confirmed",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.confirmed([restored(randomUUID())]);
      },
    ],
    [
      "a prepared page is valid",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.prepared();
      },
    ],
  ])("offers nothing while %s", async (_reason, change) => {
    change(w);

    await expect(w.summary()).resolves.toMatchObject({
      offers: { prepare: false },
    });
  });

  it("offers nothing as long as the correction of people isn't connected", async () => {
    const live = projectionWorld({ hasPeople: false });
    live.grant("imports.view", "imports.reverse");

    await expect(live.summary()).resolves.toMatchObject({
      offers: { prepare: false },
      deadline: null,
      hint: null,
      changesAt: null,
    });
  });

  it.each(CLOSED_CODES)(
    "says in words why a page with %s is closed, with one next step",
    async (code) => {
      w.grant("imports.view", "imports.reverse");
      const isAbandoned = !["expired", "window_closed"].includes(code);
      w.prepared(
        [restored(randomUUID())],
        isAbandoned
          ? { state: "preparing", abandon_code: code, counts: null }
          : { state: "prepared", closed: code, counts: null },
      );

      const { state, label, counts, problem, expires } = await w.summary();

      expect({ state, label, counts, expires }).toEqual({
        state: "closed",
        label: null,
        counts: null,
        expires: null,
      });
      expect(problem?.happened).toMatch(/\.$/);
      expect(problem?.nextStep).toMatch(/\.$/);
    },
  );

  it.each<[string, JsonObject, string, boolean]>([
    [
      "its 24 hours are over",
      { state: "prepared", closed: "expired" },
      "Prepare again.",
      true,
    ],
    [
      "Confirm came too late",
      { state: "expired", closed: "expired" },
      "Prepare again.",
      true,
    ],
    [
      "the import changed after it was prepared",
      { state: "expired", closed: "superseded" },
      "Prepare again.",
      true,
    ],
    [
      "the import changed while it was prepared",
      { state: "preparing", abandon_code: "superseded" },
      "Prepare again.",
      true,
    ],
    [
      "the import saved rows while it was prepared",
      { state: "preparing", abandon_code: "still_writing" },
      "Prepare again.",
      true,
    ],
    [
      "the person lost the right",
      { state: "preparing", abandon_code: "authority_lost" },
      "Prepare again.",
      true,
    ],
    [
      "it failed too often",
      { state: "preparing", abandon_code: "repeated_failure" },
      "Prepare again.",
      true,
    ],
    [
      "the time to reverse is over",
      { state: "prepared", closed: "window_closed" },
      "To correct these people, import a corrected file.",
      false,
    ],
    [
      "Import reversal was switched off and is on again",
      { state: "preparing", abandon_code: "import_reversal_off" },
      "Prepare again.",
      true,
    ],
    [
      "changes of the import are missing",
      { state: "preparing", abandon_code: "evidence_unavailable" },
      "Ask Asym for help with this import.",
      false,
    ],
  ])(
    "lets a person prepare again after %s only where that helps",
    async (_reason, closing, nextStep, prepare) => {
      w.grant("imports.view", "imports.reverse");
      w.prepared([restored(randomUUID())], { counts: null, ...closing });

      await expect(w.summary()).resolves.toMatchObject({
        state: "closed",
        problem: { nextStep },
        offers: { ...NO_OFFER, prepare },
      });
    },
  );

  it.each<
    [string, (world: ProjectionWorld) => void, { [key: string]: string }]
  >([
    [
      "it is still off",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.isOn = false;
      },
      {
        happened:
          "Import reversal isn't available for your ministry right now.",
        nextStep: "Ask Asym when it will be available again.",
      },
    ],
    [
      "it is still off, for a person who may not prepare it",
      (world) => {
        world.grant("imports.view");
        world.state.isOn = false;
      },
      {
        happened:
          "Import reversal isn't available for your ministry right now.",
        nextStep: "Ask Asym when it will be available again.",
      },
    ],
    [
      "it is still off, and the import goes on",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.isOn = false;
        world.state.opened = { still_writes: true };
      },
      {
        happened:
          "Import reversal isn't available for your ministry right now.",
        nextStep: "Ask Asym when it will be available again.",
      },
    ],
    [
      "nobody can tell whether it is on",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.failing = "read_imports_switches";
      },
      {
        happened: "We couldn't check whether this is switched on.",
        nextStep: "Try again in a few minutes.",
      },
    ],
    [
      "it is on again, for a person who may not prepare it",
      (world) => {
        world.grant("imports.view");
      },
      {
        happened: "Import reversal was switched off while we prepared this.",
        nextStep: "Ask a colleague who can prepare it again.",
      },
    ],
    [
      "it is on again, and the import goes on",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.opened = { still_writes: true };
      },
      {
        happened: "Import reversal was switched off while we prepared this.",
        nextStep:
          "This import is still saving rows. Try again when it has finished.",
      },
    ],
  ])(
    "says what is true now of a preparation that the switch ended: %s",
    async (_reason, change, problem) => {
      change(w);
      w.prepared([restored(randomUUID())], {
        state: "preparing",
        abandon_code: "import_reversal_off",
        counts: null,
      });

      await expect(w.summary()).resolves.toMatchObject({
        state: "closed",
        problem,
        offers: NO_OFFER,
      });
    },
  );

  it.each(
    (
      [
        ["expired", { state: "prepared", closed: "expired" }],
        ["superseded", { state: "expired", closed: "superseded" }],
        ...(
          ["still_writing", "authority_lost", "repeated_failure"] as const
        ).map(
          (code) => [code, { state: "preparing", abandon_code: code }] as const,
        ),
      ] as const
    ).flatMap(([code, closing]) =>
      STANDS_IN_THE_WAY.map(
        ([why, change, nextStep]) =>
          [why, code, closing, change, nextStep] as const,
      ),
    ),
  )(
    "says what stands in the way of preparing again when %s (%s)",
    async (_why, _code, closing, change, nextStep) => {
      const world = projectionWorld();
      change(world);
      world.prepared([restored(randomUUID())], { counts: null, ...closing });

      const { state, problem, offers } = await world.summary();

      expect({ state, offers }).toEqual({ state: "closed", offers: NO_OFFER });
      expect(problem?.nextStep).toBe(nextStep);
    },
  );

  it.each(["expired", "superseded", "authority_lost", "repeated_failure"])(
    "tells everybody after %s that the import must finish first",
    async (code) => {
      w.grant("imports.view");
      w.state.opened = { still_writes: true };
      w.prepared([], { state: "expired", closed: code, counts: null });

      await expect(w.summary()).resolves.toMatchObject({
        state: "closed",
        problem: {
          nextStep:
            "This import is still saving rows. Try again when it has finished.",
        },
        waiting: STILL_SAVING,
        offers: NO_OFFER,
      });
    },
  );

  it("says that nobody can prepare again while the correction of people isn't connected", async () => {
    const live = projectionWorld({ hasPeople: false });
    live.grant("imports.view");
    live.prepared([restored(randomUUID())], {
      closed: "expired",
      counts: null,
    });

    await expect(live.summary()).resolves.toMatchObject({
      state: "closed",
      problem: {
        happened: "This page expired.",
        nextStep:
          "Data Tools isn't available right now. Try again in a few minutes.",
      },
      offers: NO_OFFER,
    });
  });

  it.each([
    [
      "is over when it was prepared before",
      { state: "prepared", closed: "import_reversal_off" },
      "Import reversal isn't available for your ministry right now.",
    ],
    [
      "ended the preparation",
      { state: "preparing", abandon_code: "import_reversal_off" },
      "Import reversal was switched off while we prepared this.",
    ],
  ])(
    "says what the switch did when it %s, also while the correction of people isn't connected",
    async (_when, closing, happened) => {
      const live = projectionWorld({ hasPeople: false });
      live.grant("imports.view", "imports.reverse");
      live.state.isOn = false;
      live.prepared([restored(randomUUID())], { counts: null, ...closing });

      await expect(live.summary()).resolves.toMatchObject({
        state: "closed",
        problem: {
          happened,
          nextStep:
            "Data Tools isn't available right now. Try again in a few minutes.",
        },
        offers: NO_OFFER,
      });
    },
  );

  it("keeps a prepared page back while the import saves rows, and then shows it again", async () => {
    w.grant("imports.view", "imports.reverse");
    w.state.opened = { still_writes: true };
    w.prepared([restored(randomUUID())], {
      closed: "still_writing",
      counts: null,
    });

    await expect(w.summary()).resolves.toMatchObject({
      state: "closed",
      label: null,
      counts: null,
      problem: {
        happened: "This import is still saving rows.",
        nextStep: "Try again when it has finished.",
      },
      waiting: STILL_SAVING,
      offers: NO_OFFER,
    });

    w.state.opened = {};
    w.prepared([restored(randomUUID())]);

    await expect(w.summary()).resolves.toMatchObject({
      state: "prepared",
      problem: null,
      waiting: null,
      offers: { confirm: true },
    });
  });

  it("says in the past why a preparation ended that met a saving import", async () => {
    w.grant("imports.view", "imports.reverse");
    w.prepared([], {
      state: "preparing",
      abandon_code: "still_writing",
      counts: null,
    });

    await expect(w.summary()).resolves.toMatchObject({
      state: "closed",
      problem: {
        happened:
          "This import was still saving rows, so we couldn't prepare this.",
        nextStep: "Prepare again.",
      },
      waiting: null,
      offers: { prepare: true },
    });
  });

  it.each<[string, JsonObject]>([
    ["a page is kept back", { state: "prepared", closed: "still_writing" }],
    [
      "a preparation ended",
      { state: "preparing", abandon_code: "still_writing" },
    ],
  ])(
    "says in the present that the import saves rows after %s, also while it is switched off",
    async (_what, attempt) => {
      w.grant("imports.view", "imports.reverse");
      w.state.isOn = false;
      w.state.opened = { still_writes: true };
      w.prepared([restored(randomUUID())], { ...attempt, counts: null });

      await expect(w.summary()).resolves.toMatchObject({
        state: "closed",
        problem: {
          happened: "This import is still saving rows.",
          nextStep:
            "Import reversal isn't available for your ministry right now. Ask Asym when it will be available again.",
        },
        waiting: null,
        offers: NO_OFFER,
      });
    },
  );

  it("tells a person who may reverse that the import must finish first", async () => {
    w.grant("imports.view", "imports.reverse");
    w.state.opened = { still_writes: true };

    await expect(w.summary()).resolves.toMatchObject({
      state: "none",
      problem: null,
      waiting: STILL_SAVING,
      offers: NO_OFFER,
    });
  });

  it.each(BEFORE_A_PRESS)(
    "says while %s that it is switched off, to whoever may reverse, and promises it to nobody",
    async (_when, state, begin) => {
      const { problem, ...others } = OFF_FOR_NOW;
      const onlooker = projectionWorld();

      w.grant("imports.view", "imports.reverse");
      onlooker.grant("imports.view");

      for (const world of [w, onlooker]) {
        world.state.isOn = false;
        begin(world);
      }

      await expect(w.summary()).resolves.toMatchObject({
        state,
        problem,
        ...others,
      });
      await expect(onlooker.summary()).resolves.toMatchObject({
        state,
        problem: null,
        ...others,
      });
    },
  );

  it.each(BEFORE_A_PRESS)(
    "says while %s that nobody can tell whether it is on, and that it checks again, to whoever may reverse",
    async (_when, state, begin) => {
      const shown = {
        state,
        problem: null,
        hint: "in 28 days",
        offers: { prepare: false, confirm: false },
      };

      const onlooker = projectionWorld();

      w.grant("imports.view", "imports.reverse");
      onlooker.grant("imports.view");

      for (const world of [w, onlooker]) {
        world.state.failing = "read_imports_switches";
        begin(world);
      }

      await expect(w.summary()).resolves.toMatchObject({
        ...shown,
        waiting: CHECKS_AGAIN,
      });
      await expect(onlooker.summary()).resolves.toMatchObject({
        ...shown,
        waiting: null,
      });
    },
  );

  it.each([["imports.reverse"], ["imports.view"]] as const)(
    "goes on checking on a closed page too, for a person with %s",
    async (right) => {
      w.grant(right);
      w.state.failing = "read_imports_switches";
      w.prepared([], { closed: "expired", counts: null });

      await expect(w.summary()).resolves.toMatchObject({
        state: "closed",
        problem: {
          happened: "This page expired.",
          nextStep:
            "We couldn't check whether this is switched on. Try again in a few minutes.",
        },
        waiting: CHECKS_AGAIN,
      });
    },
  );

  it("promises no Import reversal that can't show everything, and still says when the time is over", async () => {
    w.grant("imports.view", "imports.reverse");
    w.prepared([], {
      state: "preparing",
      abandon_code: "evidence_unavailable",
      counts: null,
    });

    await expect(w.summary()).resolves.toMatchObject({
      state: "closed",
      hint: null,
      changesAt: DEADLINE,
    });
  });

  it.each(["authority_lost", "repeated_failure", "superseded", "expired"])(
    "still says until when it can be reversed after %s",
    async (code) => {
      w.grant("imports.view", "imports.reverse");
      w.prepared([], { state: "expired", closed: code, counts: null });

      await expect(w.summary()).resolves.toMatchObject({
        state: "closed",
        hint: "in 28 days",
      });
    },
  );

  it("blames nobody for a preparation that lost its access, which a suspension does too", async () => {
    w.grant("imports.view", "imports.reverse");
    w.prepared([], {
      state: "preparing",
      abandon_code: "authority_lost",
      counts: null,
    });

    await expect(w.summary()).resolves.toMatchObject({
      state: "closed",
      problem: {
        happened: "Access was missing while we prepared this.",
        nextStep: "Prepare again.",
      },
      offers: { prepare: true },
    });
  });

  it.each([
    ["expired", "The prepared page expired"],
    ["window_closed", "The prepared page expired"],
    ["superseded", "The prepared page was out of date"],
  ])("tells how a page ended with %s among its steps", async (cause, label) => {
    const colleague = randomUUID();

    w.grant("imports.view");
    w.prepared([restored(randomUUID())], {
      state: "expired",
      closed: cause,
      counts: null,
      steps: [null, cause].map((each, index) => ({
        seq: index + 1,
        step: each === null ? "prepared" : "expired",
        cause: each,
        at: `2027-03-04T08:${index}0:00.000000Z`,
        actor_id: colleague,
      })),
    });

    const { steps } = await w.summary();

    expect(steps.map((step) => [step.label, step.by])).toEqual([
      ["Reversal prepared", null],
      [label, null],
    ]);
  });

  it.each<[string, (world: ProjectionWorld) => void]>([
    [
      "the person may not reverse",
      (world) => {
        world.grant("imports.view", "imports.prepare");
      },
    ],
    [
      "import reversal is switched off",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.state.isOn = false;
      },
    ],
    [
      "the time to reverse is over",
      (world) => {
        world.grant("imports.view", "imports.reverse");
        world.permissions.moveClockTo(new Date("2027-04-02T00:00:00Z"));
      },
    ],
  ])("promises nothing after a saving import when %s", async (_why, change) => {
    w.state.opened = { still_writes: true };
    change(w);

    await expect(w.summary()).resolves.toMatchObject({
      waiting: null,
      offers: NO_OFFER,
    });
  });

  it("shows the past date and no action when the time is over", async () => {
    w.grant("imports.view", "imports.reverse");
    w.permissions.moveClockTo(new Date("2027-04-02T00:00:00Z"));
    w.prepared([restored(randomUUID())], {
      state: "expired",
      closed: "expired",
      counts: null,
    });

    await expect(w.summary()).resolves.toMatchObject({
      state: "closed",
      problem: {
        happened:
          "This import could be reversed until 1 April 2027, 5:00 AM Indochina Time.",
        nextStep: "To correct these people, import a corrected file.",
      },
      offers: { prepare: false, items: false },
    });
  });

  it.each<[string, (world: ProjectionWorld) => void, string | null]>([
    [
      "the end of a prepared page",
      (world) => {
        world.prepared([restored(randomUUID())]);
      },
      "2027-03-05T09:00:00.000000Z",
    ],
    [
      "the end of a prepared page that is kept back while rows are saved",
      (world) => {
        world.state.opened = { still_writes: true };
        world.prepared([restored(randomUUID())], {
          closed: "still_writing",
          counts: null,
        });
      },
      "2027-03-05T09:00:00.000000Z",
    ],
    [
      "the end of a prepared page that is kept back by the switch",
      (world) => {
        world.state.isOn = false;
        world.prepared([restored(randomUUID())], {
          closed: "import_reversal_off",
          counts: null,
        });
      },
      "2027-03-05T09:00:00.000000Z",
    ],
    [
      "the end of a prepared page that the import has overtaken",
      (world) => {
        world.prepared([restored(randomUUID())], {
          closed: "superseded",
          counts: null,
        });
      },
      "2027-03-05T09:00:00.000000Z",
    ],
    [
      "the end of the time to reverse, while nobody prepared one",
      () => undefined,
      DEADLINE,
    ],
    [
      "the end of the time to reverse, also after a page expired",
      (world) => {
        world.prepared([], { closed: "expired", counts: null });
      },
      DEADLINE,
    ],
    [
      "nothing once that time is over",
      (world) => {
        world.state.opened = { deadline: "2027-03-04T09:00:00Z" };
      },
      null,
    ],
    [
      "nothing when the import changed nothing",
      (world) => {
        world.state.opened = { deadline: null };
      },
      null,
    ],
    [
      "nothing once somebody confirmed",
      (world) => {
        world.confirmed([restored(randomUUID())]);
      },
      null,
    ],
  ])(
    "names %s as the moment from which it says something else",
    async (_moment, change, changesAt) => {
      w.grant("imports.view");
      change(w);

      await expect(w.summary()).resolves.toMatchObject({ changesAt });
    },
  );

  it("names the end of the time to reverse for a closed page, also while the correction of people isn't connected", async () => {
    const live = projectionWorld({ hasPeople: false });
    live.grant("imports.view");
    live.prepared([], { closed: "expired", counts: null });

    await expect(live.summary()).resolves.toMatchObject({
      state: "closed",
      changesAt: DEADLINE,
    });
  });

  it("gives a person with Reverse alone everything that the next press needs, and reads nothing else of the import", async () => {
    w.grant("imports.reverse");

    await expect(w.summary()).resolves.toMatchObject({
      state: "none",
      revision: 7,
      deadline: "1 April 2027, 5:00 AM Indochina Time",
      offers: { prepare: true },
    });

    w.prepared([restored(randomUUID())]);

    await expect(w.summary()).resolves.toMatchObject({
      state: "prepared",
      revision: 7,
      counts: { total: 1 },
      offers: { confirm: true, items: true },
    });
    expect(new Set(w.calls.map(({ name }) => name))).toEqual(
      new Set(["read_import_reversals", "read_imports_switches"]),
    );
  });

  it("refuses a person without a right, before it reads anything", async () => {
    w.grant("imports.run");

    await expect(refusedAs(w.summary())).resolves.toBe("access_refused");
    await expect(refusedAs(w.items())).resolves.toBe("access_refused");
    expect(w.calls).toEqual([]);
  });

  it("shows the counts to a person who follows along, and no items", async () => {
    w.grant("imports.view");
    w.prepared([restored(randomUUID())]);

    await expect(w.summary()).resolves.toMatchObject({
      counts: { total: 1 },
      offers: { prepare: false, items: false },
    });
    await expect(refusedAs(w.items())).resolves.toBe("access_refused");
  });

  it("asks for another try while rights can't be read", async () => {
    w.grant("imports.view");
    w.permissions.setState("unavailable");

    await expect(refusedAs(w.summary())).resolves.toBe(
      "temporarily_unavailable",
    );
    await expect(refusedAs(w.items())).resolves.toBe("temporarily_unavailable");
  });

  it("answers an unknown import and one of another ministry the same way", async () => {
    w.grant("imports.view", "imports.reverse");
    w.state.answers.set("read_import_reversals", { outcome: "not_found" });
    w.state.answers.set("read_reversal_items", { outcome: "not_found" });

    await expect(refusedAs(w.summary())).resolves.toBe("import_not_found");
    await expect(refusedAs(w.summary("none"))).resolves.toBe(
      "import_not_found",
    );
    await expect(refusedAs(w.items())).resolves.toBe("import_not_found");
    w.state.hidden = true;
    await expect(refusedAs(w.items())).resolves.toBe("import_not_found");
  });

  it("shows nothing of an answer that carries another ministry", async () => {
    w.grant("imports.view", "imports.reverse");
    w.state.answers.set("read_import_reversals", {
      outcome: "found",
      tenant_id: randomUUID(),
      time_zone: "UTC",
      imports: [],
      reversals: [],
    });

    await expect(refusedAs(w.summary())).resolves.toBe("unexpected_failure");
  });
});

describe("#2589 the itemised results", () => {
  let w: ProjectionWorld;

  beforeEach(() => {
    w = projectionWorld();
    w.grant("imports.prepare");
    w.answers.sight = () => seen("Ana Field");
  });

  it("shows each item once, with its group and one plain reason", async () => {
    const items = everyFamily(randomUUID());
    w.prepared(items);

    const { rows, nextAfterRow } = await w.items();

    expect(nextAfterRow).toBeNull();
    expect(rows.map(({ bucket, reason }) => [bucket, reason])).toEqual(
      items.map(({ bucket, reason }) => [bucket, reasonWords(reason)]),
    );
    expect(rows.every(({ tryAgain }) => !tryAgain)).toBe(true);
  });

  it("says what changed, for whom, and what happens", async () => {
    const id = randomUUID();
    w.prepared([
      restored(id),
      restored(id, { empties: true, field: "email" }),
      restored(id, { field: "not_a_field_you_know" }),
      kept(id, "later_import"),
    ]);

    const { rows } = await w.items();

    expect(
      rows.map(({ record, change, happens, reason }) => [
        record,
        change,
        happens,
        reason,
      ]),
    ).toEqual([
      [
        "Ana Field",
        "Last name",
        "Goes back to what it was before the import",
        "Nobody changed this after the import.",
      ],
      [
        "Ana Field",
        "Email",
        "Becomes empty again",
        "Nobody changed this after the import.",
      ],
      [
        "Ana Field",
        "A field",
        "Goes back to what it was before the import",
        "Nobody changed this after the import.",
      ],
      [
        "Ana Field",
        "Last name",
        "Stays as it is",
        "A later import changed this field.",
      ],
    ]);
    expect(w.said.join("")).not.toContain("not_a_field_you_know");
  });

  it("finds 50 visible items behind 1,000 hidden ones and pages on from there", async () => {
    const visible = many(51, (id) => restored(id));
    const shown = new Set(visible.map(({ record }) => record));
    w.answers.sight = (id) => (shown.has(id) ? seen(id.slice(0, 8)) : HIDDEN);
    w.prepared([...many(1000, (id) => restored(id)), ...visible]);

    const first = await w.items();
    const second = await w.items({ after: first.nextAfterRow ?? "" });

    expect([...first.rows, ...second.rows].map(({ record }) => record)).toEqual(
      visible.map(({ record }) => record?.slice(0, 8)),
    );
    expect(first.rows).toHaveLength(50);
    expect(second.nextAfterRow).toBeNull();
  });

  it("offers no next page when only hidden items follow", async () => {
    const visible = many(50, (id) => restored(id));
    const shown = new Set(visible.map(({ record }) => record));
    w.answers.sight = (id) => (shown.has(id) ? seen("Ana") : HIDDEN);
    w.prepared([...visible, ...many(300, (id) => restored(id))]);

    const page = await w.items();

    expect(page.rows).toHaveLength(50);
    expect(page.nextAfterRow).toBeNull();
  });

  it("says nothing about a hidden or restricted record", async () => {
    const hidden = randomUUID();
    const restrictedId = randomUUID();
    w.answers.sight = (id) =>
      id === hidden ? HIDDEN : { ...seen("Restricted Rita"), restricted: true };
    w.prepared([
      restored(hidden),
      kept(restrictedId, "gift"),
      restored(restrictedId),
    ]);

    await expect(w.items()).resolves.toEqual({ rows: [], nextAfterRow: null });
    expect(w.said.join("")).not.toMatch(/Rita|gift/);
  });

  it("shows a restricted person only by the permitted alias, with nothing that gives them away", async () => {
    const id = randomUUID();
    const item = randomUUID();
    w.answers.sight = () => ({ sight: "alias", alias: "Person 7" });
    w.prepared([
      kept(id, "gift", { target: "person", item }),
      restored(id, { empties: true }),
      kept(id, "never_removed", { family: "protections", target: "kept" }),
    ]);

    const { rows } = await w.items();
    const [text] = w.said;

    expect(rows.map(({ record }) => record)).toEqual([
      "Person 7",
      "Person 7",
      "Person 7",
    ]);
    expect(rows[0]).toEqual({
      ...rows[2],
      record: "Person 7",
    });
    expect(rows.every(({ link }) => link === null)).toBe(true);
    expect(text).not.toMatch(/gift|opt-out|empty|Last name/i);
    expect(text).not.toContain(id);
    expect(text).not.toContain(item);
  });

  it.each<ItemFilters>([
    { reason: "gift" },
    { family: "people" },
    { reason: "never_removed" },
    { family: "protections" },
  ])(
    "doesn't let %o tell what happened to a restricted person",
    async (filter) => {
      const id = randomUUID();
      w.answers.sight = () => ({ sight: "alias", alias: "Person 7" });
      w.prepared([
        kept(id, "gift"),
        kept(id, "never_removed", { family: "protections", target: "kept" }),
      ]);

      await expect(w.items(filter)).resolves.toMatchObject({ rows: [] });
    },
  );

  it.each([
    ["link", "parent"],
    ["household", "item"],
  ] as const)(
    "leaves out a %s when the viewer can't see one of its two ends",
    async (target, end) => {
      const person = randomUUID();
      const other = randomUUID();

      const item = restored(person, {
        action: "remove",
        reason: "unused",
        target,
        item: randomUUID(),
        [end]: other,
      });

      w.prepared([item]);
      await expect(w.items()).resolves.toMatchObject({
        rows: [{ record: "Ana Field" }],
      });

      for (const gone of [person, other]) {
        w.answers.sight = (id) => (id === gone ? HIDDEN : seen("Ana Field"));

        await expect(w.items()).resolves.toMatchObject({ rows: [] });
      }

      w.answers.sight = (id) =>
        id === person ? { sight: "alias", alias: "Person 7" } : seen("Home");
      await expect(w.items()).resolves.toMatchObject({ rows: [] });
    },
  );

  it("sends no item while values are hidden, and all of them after", async () => {
    w.prepared(many(3, (id) => restored(id)));

    await expect(w.items()).resolves.toMatchObject({ rows: { length: 3 } });
    w.state.hidden = true;
    await expect(w.items()).resolves.toEqual({
      valuesHidden: true,
      rows: [],
      nextAfterRow: null,
    });
    expect(w.said.at(-1)).not.toContain("Ana");
    w.state.hidden = false;
    await expect(w.items()).resolves.toMatchObject({ rows: { length: 3 } });
  });

  it("filters on the server and binds the next page to the filters, the version and the person", async () => {
    w.prepared([
      ...many(60, (id) => restored(id)),
      ...many(5, (id) => kept(id, "sent")),
    ]);

    await expect(w.items({ reason: "sent" })).resolves.toMatchObject({
      rows: { length: 5 },
    });

    const { nextAfterRow } = await w.items({ bucket: "now" });
    const after = nextAfterRow ?? "";

    await expect(w.items({ bucket: "now", after })).resolves.toMatchObject({
      rows: { length: 10 },
    });
    await expect(refusedAs(w.items({ after }))).resolves.toBe(
      "changed_elsewhere",
    );
    await expect(refusedAs(w.items({ bucket: "stays", after }))).resolves.toBe(
      "changed_elsewhere",
    );
    await expect(
      refusedAs(w.items({ bucket: "now", version: "3", after })),
    ).resolves.toBe("changed_elsewhere");
  });

  it("starts again when the page was prepared again", async () => {
    w.prepared(many(60, (id) => restored(id)));
    const { nextAfterRow } = await w.items();
    w.prepared(
      many(60, (id) => restored(id)),
      {},
      3,
    );

    await expect(
      refusedAs(w.items({ version: "2", after: nextAfterRow ?? "" })),
    ).resolves.toBe("changed_elsewhere");
  });

  it.each<ItemFilters>([
    { bucket: "ready" },
    { family: "households" },
    { reason: "x" },
    { version: "0" },
    { reversalId: "x" },
    { other: "1" },
  ])("refuses %o", async (query) => {
    w.prepared(many(1, (id) => restored(id)));

    await expect(refusedAs(w.items(query))).resolves.toBe("request_refused");
  });
});

describe("#2589 an item that its owner corrects", () => {
  const item = randomUUID();
  const batch = owned("gift_batches", "batch", item);

  const itemsWith = async (
    owners: Parameters<typeof routesWith>[0],
    items: readonly Stored[] = [batch],
  ) => {
    const w = projectionWorld({ routes: routesWith(owners) });
    w.grant("imports.prepare");
    w.prepared(items);
    const { rows } = await w.items();

    return { rows, text: w.said.join("") };
  };

  it("leads straight to the tool of its owner", async () => {
    const { rows } = await itemsWith({});

    expect(rows).toEqual([
      {
        bucket: "owner",
        group: "Needs its owner's correction",
        record: null,
        change: "Gifts",
        happens: "Needs its owner's correction",
        reason: "These gifts are corrected in Contributions.",
        link: {
          label: "Open in Contributions",
          path: `/contributions/batches/${item}`,
        },
        tryAgain: false,
      },
    ]);
  });

  it("asks each owner of notes, files and other records, and takes the one that knows it", async () => {
    const hidden = {
      ...WORKING_OWNERS.notes,
      linksTo: async (
        ...[, ids]: Parameters<typeof WORKING_OWNERS.notes.linksTo>
      ) => await Promise.resolve(ids.map(() => HIDDEN)),
    };

    const { rows } = await itemsWith(
      {
        notes: hidden,
        interactions: hidden,
        applications: hidden,
        care: hidden,
      },
      [owned("records", "correction_run", item)],
    );

    expect(rows[0]?.link?.path).toBe(`/files/${item}`);
  });

  it.each([
    ["isn't connected", undefined],
    [
      "doesn't answer",
      {
        ...WORKING_OWNERS.gift_batches,
        linksTo: async () => await Promise.reject(new Error("no answer")),
      },
    ],
    [
      "leads out of Asym",
      {
        ...WORKING_OWNERS.gift_batches,
        linksTo: async () =>
          await Promise.resolve([
            { sight: "seen" as const, path: "//elsewhere.example" },
          ]),
      },
    ],
    [
      "answers for another number of items",
      {
        ...WORKING_OWNERS.gift_batches,
        linksTo: async () => await Promise.resolve([]),
      },
    ],
  ])("says Try again while its owner %s", async (_reason, connection) => {
    const { rows, text } = await itemsWith({ gift_batches: connection });

    expect(rows).toMatchObject([{ link: null, tryAgain: true }]);
    expect(text).not.toContain(item);
  });

  it("leaves out what its owner doesn't show this person", async () => {
    const { rows, text } = await itemsWith({
      gift_batches: {
        ...WORKING_OWNERS.gift_batches,
        linksTo: async () => await Promise.resolve([HIDDEN]),
      },
    });

    expect(rows).toEqual([]);
    expect(text).not.toContain(item);
  });

  it("leaves out website content that nobody can check", async () => {
    const { rows } = await itemsWith({ website: undefined }, [
      { ...owned("website", "trash", item, "now"), action: "trash" },
      owned("website", "edited", item, "stays"),
    ]);

    expect(rows).toEqual([]);
  });
});

describe("#2586 the label Reversal prepared in the list of imports", () => {
  let w: ProjectionWorld;

  const labels = async () =>
    (await w.list()).map(({ reversalLabel }) => reversalLabel?.label);

  const readings = () =>
    w.calls.filter(({ name }) => name === "read_import_reversals");

  beforeEach(() => {
    w = projectionWorld();
    w.grant("imports.view");
    w.state.list = [w.importId, randomUUID()];
  });

  it("stands beside an import with a valid page, after one reading for the whole list", async () => {
    w.prepared();

    await expect(labels()).resolves.toEqual(["Reversal prepared", undefined]);
    expect(readings().map(({ args }) => args.p_import_ids)).toEqual([
      w.state.list,
    ]);
  });

  it.each([
    { closed: "expired" },
    { closed: "superseded" },
    { state: "expired", closed: "expired" },
    { state: "preparing" },
  ])("isn't there with %o", async (changes) => {
    w.prepared([], changes);

    await expect(labels()).resolves.toEqual([undefined, undefined]);
  });

  it("leaves the list as it is when the label can't be read", async () => {
    w.prepared();
    w.state.failing = "read_import_reversals";

    await expect(labels()).resolves.toEqual([undefined, undefined]);
  });

  it("asks nothing as long as the correction of people isn't connected", async () => {
    w = projectionWorld({ hasPeople: false });
    w.grant("imports.view");
    w.state.list = [w.importId];
    w.prepared();

    await expect(labels()).resolves.toEqual([undefined]);
    expect(readings()).toEqual([]);
  });
});

describe("#2589 words", () => {
  it("has another plain sentence for each reason", () => {
    const words = [...REVERSAL_REASONS].map(reasonWords);

    expect(new Set(words).size).toBe(words.length);
    expect(words.filter((text) => !/^[A-Z].*\.$/.test(text))).toEqual([]);
  });

  it("covers each code that People, the job and the website plan can give", () => {
    expect(
      [
        ...STAY_CODES,
        ...excludedUnit.shape.code.options,
        ...REVERSAL_BUCKETS.flatMap((bucket) => FAMILY_REASONS.website[bucket]),
      ].filter((code) => !REVERSAL_REASONS.has(code)),
    ).toEqual([]);
    expect(CLOSED_CODES).toEqual(expect.arrayContaining(abandonCode.options));
  });

  it.each(CLOSED_CODES)("tells everybody one next step after %s", (code) => {
    for (const isWriting of [true, false]) {
      for (const barrier of [undefined, "right_missing"] as const) {
        const { nextStep } = closedWords(code, {
          barrier,
          wasPreparing: isWriting,
          isWriting,
          deadline: null,
        });

        expect(nextStep.match(/[.!?]/g)).toHaveLength(1);
      }
    }
  });

  it.each(CLOSED_CODES)(
    "says once what stands in the way after %s, and then the next step",
    (code) => {
      for (const barrier of [
        "import_reversal_off",
        "switch_unreadable",
        "temporarily_unavailable",
        "reversal_still_writing",
      ] as const) {
        const { happened, nextStep } = closedWords(code, {
          barrier,
          wasPreparing: true,
          isWriting: barrier === "reversal_still_writing",
          deadline: null,
        });

        const { reason } = OUTCOMES[barrier];
        const isLost = !canPrepareAgain(code);

        expect(`${happened} ${nextStep}`.split(reason)).toHaveLength(
          isLost ? 1 : 2,
        );
        expect(nextStep.endsWith(OUTCOMES[barrier].nextStep)).toBe(!isLost);
      }
    },
  );
});
