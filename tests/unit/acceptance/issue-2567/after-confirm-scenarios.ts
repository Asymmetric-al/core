import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import type { ImportsOperationContext } from "../../../../packages/api/src/admin/imports-migration/with-imports-operation";
import { deliver } from "../issue-2547/harness";
import { collectUntilFailure, inspect } from "../issue-2550/harness";
import { clientOf } from "../issue-2552/harness";
import {
  checkRows,
  readImport,
  saved,
  stage,
  target,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import {
  csv,
  FIELDS,
  idOf,
  knownPeople,
  SINGLE_FIELDS,
} from "../issue-2568/known-people";
import {
  giveLevel,
  LEFT_OUT_WORDS,
  leaveOutRow,
} from "../issue-2579/held-review";
import { importRun, LAST_ATTEMPT } from "../issue-2580/import-run";
import type { ImportRun, Row } from "../issue-2580/import-run";
import { asked as newName, viewOf } from "../issue-2580/rename-scenarios";

const ROWS_AT_ONCE = 8;
const FOUND_OUT_FIRST = "a look-up that is unsure";

const foundImport = z.looseObject({
  outcomes: z.looseObject({ held: z.number() }).catchall(z.json()),
});

export const REASONS = {
  unsaved:
    "This row wasn't saved, or only a part of it was. Check it in a new import.",
  notEditable:
    "The person who confirmed this import can't edit the fields this row needs, so nothing was written.",
  unsure:
    "This row may have been saved, or a part of it. Check this person in the People list before you send the row again.",
  stopped: "The import stopped before this row.",
  held: "Held for review",
  leftOut: "Left out",
} as const;

export const auditOf = (
  world: World,
  { assignmentId, userId }: ReturnType<Stage["caller"]>["assignment"],
): ImportsOperationContext["audit"] => ({
  record: async ({ action, resource, resourceId, facts }) => {
    const answer = await world.work.rpc("record_export_audit", {
      p_membership_id: assignmentId,
      p_actor_user_id: userId,
      p_action: action,
      p_resource_type: resource,
      p_resource_id: resourceId,
      p_details: z.record(z.string(), z.json()).parse(facts),
      p_ip_address: null,
      p_user_agent: null,
    });

    if (!("data" in answer)) {
      throw new Error("The audit entry was refused");
    }
  },
});

interface Asked {
  readonly caller?: ReturnType<Stage["caller"]>;
  readonly changes?: JsonObject;
}

export const askForRows = async (
  world: World,
  s: Stage,
  importId: string,
  { caller = s.caller(), changes = {} }: Asked = {},
) => {
  const audit = auditOf(world, caller.assignment);

  return await s.commands.downloadRows(
    caller,
    { importId, planRevision: 1, group: "did_not_come_in", ...changes },
    audit,
  );
};

export const bytesOf = async (stream: ReadableStream<Uint8Array>) =>
  Buffer.from(await new Response(stream).arrayBuffer());

export const sheetIn = (bytes: Buffer) => {
  const rows: string[][] = [];

  for (const [address, { value }] of inspect(bytes).cells()) {
    const row = Number(address.replace(/^\D+/u, "")) - 1;
    const column = address.replace(/\d+$/u, "").codePointAt(0) ?? 0;
    (rows[row] ??= [])[column - 65] = value;
  }

  const width = rows[0]?.length ?? 0;

  return rows.map((row) =>
    Array.from({ length: width }, (_none, column) => row[column] ?? ""),
  );
};

export const rowsFor = async (
  world: World,
  s: Stage,
  importId: string,
  how: Asked = {},
) => {
  const answer = await askForRows(world, s, importId, how);

  if (answer.outcome === "refused") {
    throw new Error(answer.code);
  }

  return sheetIn(await bytesOf(answer.stream));
};

const countingRows = (world: World, leftOut: number) =>
  clientOf(
    async (caller, name, args) => {
      const answer = await world.backend(caller, name, args);

      if (name !== "read_data_import" || !("data" in answer)) {
        return answer;
      }

      const found = foundImport.parse(answer.data);
      const { held } = found.outcomes;

      return {
        data: {
          ...found,
          outcomes: { ...found.outcomes, left_out: leftOut - held },
        },
      };
    },
    { staffOf: world.A },
  );

export function describeRowsAfterConfirm(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;
    let people: ReturnType<typeof knownPeople>;
    let run: ImportRun;

    const begin = () => {
      s = stage(world);
      people = knownPeople(s, SINGLE_FIELDS);
      run = importRun(world, s, ROWS_AT_ONCE);
    };

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
      begin();
    });

    const leaveOut = (...names: readonly string[]) => {
      const { match } = s.answers;
      s.answers.match = (asked) =>
        asked.values.some(({ value }) => names.includes(value))
          ? { match: "left_out" }
          : (match?.(asked) ?? { match: "none" });
    };

    const refuseNew = (...names: readonly string[]) => {
      s.answers.next = ({ values }) =>
        values.some(({ value }) => names.includes(value))
          ? { outcome: "refused", code: "owner_refused" }
          : undefined;
    };

    const refuseFillIn = (...names: readonly string[]) => {
      run.refuseWrite("fillInPerson", "changed_since_check", ({ personId }) =>
        names.map(idOf).includes(personId),
      );
    };

    const named = (first_name: string, more: Row = {}): Row => ({
      first_name,
      employer: "North",
      ...more,
    });

    const reasonsIn = (sheet: readonly (readonly string[])[]) =>
      sheet.slice(1).map((row) => [row.at(0), row.at(-1)]);

    const deliverOne = async () => {
      await deliver(world.work, run.jobOf(), s.planBox, run.nextEvent());
    };

    const linesOf = async (importId: string) => {
      const { summary, didNotComeIn } = await viewOf(s, importId);

      const counted = summary
        .filter(({ code }) => !["added", "filled_in", "kept"].includes(code))
        .reduce((sum, { count }) => sum + count, 0);

      expect(didNotComeIn?.rows).toBe(counted);

      return didNotComeIn;
    };

    const everyKind = async () => {
      for (const name of ["Filled", "Refused", "Held", "Lost", "Part"]) {
        people.know(name);
      }

      people.know("Kept", { employer: "South" });
      leaveOut("Gone", "Away", "Off");
      refuseNew("Nobody");
      s.answers.staff = (id) => id === idOf("Held");

      const { id } = await run.planned(
        [
          named("Ana"),
          named("Gone"),
          named("Nobody"),
          named("Held"),
          named("Filled"),
          named("Refused"),
          named("Kept", { phone: "+1 555 010 0002" }),
          named("Bea"),
          named("Lost"),
          named("Away"),
          named("Dan"),
          named("Part", { no_mail: "yes" }),
          named("Eve"),
          named("Flo"),
          named("Gus"),
          named("Hal"),
          named("Ida"),
          named("Off"),
          named("Jon"),
        ].map((row) => ({ phone: "", no_mail: "", ...row })),
      );

      await run.confirm(id);
      refuseFillIn("Refused");
      await deliverOne();
      run.failFillIn("Part");
      await run.die(run.failingAt("record_import_outcomes"));

      s.answers.wrote = (identity) =>
        /\/row\/10(?:\/|$)/u.test(identity)
          ? { outcome: "unknown" }
          : undefined;
      await run.stop(id);
      await run.takeUpAgain();
      await run.drainAll();
      await run.expectStopped(id);

      return id;
    };

    it("gives every row that did not come in, by its number, with its reason and the file's own cells", async () => {
      const id = await everyKind();
      const line = await linesOf(id);
      const sheet = await rowsFor(world, s, id);

      expect(sheet[0]).toEqual([
        "First name",
        "Employer",
        "Phone",
        "No mail",
        "Reason",
      ]);
      expect(sheet).toHaveLength((line?.rows ?? 0) + 1);
      expect(reasonsIn(sheet)).toEqual([
        ["Gone", REASONS.leftOut],
        ["Nobody", REASONS.unsaved],
        ["Held", REASONS.held],
        ["Refused", REASONS.unsaved],
        ["Lost", REASONS.unsure],
        ["Away", REASONS.leftOut],
        ["Part", REASONS.unsure],
        ["Eve", REASONS.unsure],
        ["Flo", REASONS.unsure],
        ["Gus", REASONS.unsure],
        ["Hal", REASONS.unsure],
        ["Ida", REASONS.stopped],
        ["Off", REASONS.leftOut],
        ["Jon", REASONS.stopped],
      ]);
    });

    const settleRegion = async (importId: string) => {
      const answer = await s.queries.readValues(s.caller(), {
        importId,
        column: 2,
      });

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      for (const { row } of answer.values) {
        saved(
          await s.commands.chooseValue(s.caller(), {
            ...target(await readImport(s, importId)),
            column: 2,
            row,
            optionId: "north",
          }),
        );
      }

      await checkRows(s, target(await readImport(s, importId)));
    };

    it("gives the words of the file in every column, also where Asym stores something else", async () => {
      people.know("Refused");
      refuseNew("Nobody");

      const { file, columns } = csv(
        ["Nobody", "Refused", "A", "B", "C", "D", "E", "F", "Late"].map(
          (first_name) => ({
            first_name,
            region: "North",
            joined: "2021/04/01",
          }),
        ),
        [...FIELDS, ...SINGLE_FIELDS],
      );

      const [header = "", ...lines] = file.split("\n");

      const { id } = await run.plannedFrom({
        file: [
          `${header},Shoe size`,
          ...lines.map((line) => `${line}, 38½ `),
        ].join("\n"),
        columns: [
          ...columns,
          { column: columns.length + 1, field: null, reason: "not_needed" },
        ],
      });

      await settleRegion(id);
      await run.confirm(id);
      refuseFillIn("Refused");
      await deliverOne();
      await run.stop(id);
      await run.drainAll();
      await run.expectStopped(id);

      await expect(
        rowsFor(world, s, id, { changes: { planRevision: 2 } }),
      ).resolves.toEqual([
        ["First name", "Region", "Joined on", "Shoe size", "Reason"],
        ["Nobody", "North", "2021/04/01", " 38½ ", REASONS.unsaved],
        ["Refused", "North", "2021/04/01", " 38½ ", REASONS.unsaved],
        ["Late", "North", "2021/04/01", " 38½ ", REASONS.stopped],
      ]);
    });

    describe("what the file tells about people in Asym", () => {
      const TWIN: Row = {
        first_name: "Twin",
        employer: "North",
        email: "twin@example.org",
      };

      const RESTRICTED: Row = { ...TWIN, no_mail: "yes", no_contact: "yes" };

      interface Variant {
        readonly name: string;
        readonly code: string;
        readonly isKnown?: true;
        readonly afterCheck: (importId: string) => Promise<void> | void;
        readonly afterRun?: () => void;
      }

      const holdEmail = () => {
        people.know("Holder");
        s.answers.holdersNow = () => [idOf("Holder")];
      };

      const protectTwin = () => {
        s.answers.staff = (id) => id === idOf("Twin");
      };

      const NOBODY: Variant = {
        name: "nobody in Asym",
        code: "owner_refused",
        afterCheck: () => {
          refuseNew("Twin");
        },
      };

      const CHANGED: Variant = {
        name: "a person who changed",
        code: "changed_since_check",
        isKnown: true,
        afterCheck: protectTwin,
      };

      const takeEmail = () => {
        run.refuseWrite("fillInPerson", "email_taken", () => true);
      };

      const PLAIN: readonly Variant[] = [
        NOBODY,
        {
          name: "a new address that somebody they can open has",
          code: "email_taken",
          afterCheck: holdEmail,
        },
        {
          name: "a new address that somebody they can't open has",
          code: "email_taken",
          afterCheck: holdEmail,
          afterRun: () => {
            people.hide("Holder");
          },
        },
        CHANGED,
        {
          name: "a known person whose address somebody else has",
          code: "email_taken",
          isKnown: true,
          afterCheck: takeEmail,
        },
        {
          name: "a person they can't open whose address somebody else has",
          code: "email_taken",
          isKnown: true,
          afterCheck: takeEmail,
          afterRun: () => {
            people.hide("Twin");
          },
        },
      ];

      const WITH_RESTRICTIONS: readonly Variant[] = [
        NOBODY,
        CHANGED,
        {
          name: "a person whose second restriction was refused",
          code: "restriction_partly_saved",
          isKnown: true,
          afterCheck: () => {
            run.refuseWrite(
              "restrictPerson",
              "restriction_not_saved",
              ({ restriction }) => restriction === "no_contact",
            );
          },
        },
        {
          name: "a person who became protected after a part was saved",
          code: "row_unfinished",
          isKnown: true,
          afterCheck: async (id) => {
            run.failFillIn();
            await run.die();
            await run.takeUpAgain();
            protectTwin();
            s.crm.hooks.answer = undefined;
            await run.drainAll();
            await run.goOn(id);
          },
        },
      ];

      const bytesFor = async (
        row: Row,
        { code, isKnown, afterCheck, afterRun }: Variant,
      ) => {
        begin();

        if (isKnown) {
          people.know("Twin");
        }

        const { id } = await run.planned([row]);
        await run.confirm(id);
        await afterCheck(id);
        await run.drainAll();
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { reason_code: code },
        ]);
        afterRun?.();

        const answer = await askForRows(world, s, id);

        if (answer.outcome === "refused") {
          throw new Error(answer.code);
        }

        return await bytesOf(answer.stream);
      };

      it.each([
        ["", TWIN, PLAIN],
        [" with restrictions", RESTRICTED, WITH_RESTRICTIONS],
      ])(
        "gives the same bytes for a row%s whatever Asym holds about its person",
        async (_title, row, variants) => {
          const first = await bytesFor(row, NOBODY);
          expect(sheetIn(first).at(-1)).toEqual([
            ...Object.values(row),
            REASONS.unsaved,
          ]);

          for (const variant of variants) {
            const bytes = await bytesFor(row, variant);
            expect({ name: variant.name, same: bytes.equals(first) }).toEqual({
              name: variant.name,
              same: true,
            });
          }
        },
      );
    });

    describe("an import that stopped inside a batch", () => {
      const begun = async (attempt = 0) => {
        run = importRun(world, s, 4);
        people.know("Part");
        people.know("Locked");

        const { id } = await run.planned(
          [
            named("Ana"),
            named("Part", { no_mail: "yes" }),
            { first_name: "Locked", tag: "Choir" },
            named("Bea"),
            named("Late"),
          ].map((row) => ({ employer: "", no_mail: "", tag: "", ...row })),
        );

        s.answers.mayEdit = (field) => field !== "tag";
        await run.confirm(id, ["tag"]);
        run.failFillIn("Part");
        await run.die(world.work, attempt);

        return id;
      };

      const stops = {
        "a look-up that is sure": async () => {
          const id = await begun();
          await run.stop(id);
          await run.takeUpAgain();
          await run.drainAll();

          return id;
        },
        "a stop that no look-up confirmed": async () => {
          const id = await begun();
          await run.takeUpAgain();
          s.answers.staff = (person) => person === idOf("Part");
          await run.drainAll();
          await run.expectStopped(id, "write_not_confirmed");
          s.answers.staff = undefined;

          return id;
        },
        [FOUND_OUT_FIRST]: async () => {
          const id = await begun();
          s.answers.wrote = () => ({ outcome: "unknown" });
          await run.stop(id);
          await run.takeUpAgain();
          await run.drainAll();
          s.answers.wrote = undefined;

          return id;
        },
        "a worker that gave up": async () => {
          const id = await begun(LAST_ATTEMPT);
          await run.drainAll();
          await run.expectStopped(id, "repeated_failure");

          return id;
        },
      };

      it.each(Object.entries(stops))(
        "after %s names every open row of that batch alike, and none after Continue",
        async (name, stopped) => {
          const id = await stopped();
          await run.expectStopped(id);

          expect(reasonsIn(await rowsFor(world, s, id))).toEqual([
            ["Part", REASONS.unsure],
            ["Locked", REASONS.unsure],
            ["Bea", REASONS.unsure],
            ["Late", REASONS.stopped],
          ]);
          await expect(viewOf(s, id)).resolves.toMatchObject({
            didNotComeIn: { rows: 4, open: 4 },
          });

          s.crm.hooks.answer = undefined;
          await run.goOn(id);
          await run.drainAll();

          if (name === FOUND_OUT_FIRST) {
            await run.expectStopped(id, "write_not_confirmed");
            await run.goOn(id);
            await run.drainAll();
          }

          expect(reasonsIn(await rowsFor(world, s, id))).toEqual([
            ["Locked", REASONS.notEditable],
          ]);
          await expect(viewOf(s, id)).resolves.toMatchObject({
            didNotComeIn: { rows: 1, open: 0 },
          });
        },
      );
    });

    const withHeld = async () => {
      people.know("Held");
      s.answers.staff = (id) => id === idOf("Held");
      leaveOut("Gone");

      return await run.imported([named("Ana"), named("Held"), named("Gone")]);
    };

    it("gives a held row once when a reviewer leaves it out during the download", async () => {
      const id = await withHeld();
      giveLevel(s);
      const answer = await askForRows(world, s, id);

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      await expect(leaveOutRow(s, id, 3)).resolves.toMatchObject({
        outcome: "recorded",
      });
      expect(reasonsIn(sheetIn(await bytesOf(answer.stream)))).toEqual([
        ["Held", LEFT_OUT_WORDS],
        ["Gone", REASONS.leftOut],
      ]);
    });

    it("refuses an old button when every row has come in since, and records nothing", async () => {
      run = importRun(world, s, 2);

      const { id } = await run.planned(
        ["Ana", "Bea", "Cal", "Dan"].map((name) => named(name)),
      );

      await run.confirm(id);
      await deliverOne();
      await run.stop(id);
      await run.drainAll();
      await run.expectStopped(id);
      await expect(rowsFor(world, s, id)).resolves.toHaveLength(3);
      const written = [await world.audited(id), await world.activity(id)];

      await run.goOn(id);
      await run.drainAll();

      await expect(askForRows(world, s, id)).resolves.toMatchObject({
        outcome: "refused",
        code: "changed_elsewhere",
      });
      await expect(
        Promise.all([world.audited(id), world.activity(id)]),
      ).resolves.toEqual(written);
    });

    describe("who gets the rows", () => {
      const expectRefused = async (
        importId: string,
        code: string,
        how: Asked = {},
      ) => {
        const before = [
          await world.audited(importId),
          await world.activity(importId),
        ];

        await expect(
          askForRows(world, s, importId, how),
        ).resolves.toMatchObject({ outcome: "refused", code });
        await expect(
          Promise.all([world.audited(importId), world.activity(importId)]),
        ).resolves.toEqual(before);
      };

      it("nobody before the end of the import", async () => {
        const { id } = await run.planned([named("Ana")]);
        await expectRefused(id, "changed_elsewhere");
        await run.confirm(id);
        await expectRefused(id, "changed_elsewhere");
        await expect(viewOf(s, id)).resolves.not.toHaveProperty("didNotComeIn");
      });

      it("nobody without Prepare, and nobody who lost it between the page and the request", async () => {
        const id = await withHeld();
        await expect(viewOf(s, id)).resolves.toMatchObject({
          didNotComeIn: { rows: 2, open: 0 },
        });
        s.take("imports.prepare");
        await expectRefused(id, "access_refused");
        await expect(viewOf(s, id)).resolves.not.toHaveProperty("didNotComeIn");
        s.take("imports.run");
        await expectRefused(id, "access_refused");
        await expect(viewOf(s, id)).resolves.not.toHaveProperty("didNotComeIn");
      });

      it("nobody of Asym", async () => {
        const id = await withHeld();
        s.permissions.markAsym(world.personOf(world.A));
        await expectRefused(id, "access_refused");
      });

      it("no viewer whose values are hidden", async () => {
        const id = await withHeld();

        await expect(
          s.queries.readImport(s.caller(), id, { hidden: true }),
        ).resolves.not.toHaveProperty("didNotComeIn");
      });

      it("an unknown import and one of another ministry get the same answer", async () => {
        const id = await withHeld();
        const caller = s.caller(world.B);
        await expectRefused(id, "import_not_found", { caller });
        await expectRefused(randomUUID(), "import_not_found", { caller });
      });
    });

    it.each([
      ["half", 3],
      ["all", undefined],
    ] as const)(
      "refuses when the sweep took %s of the rows, and records nothing",
      async (_part, upToRow) => {
        const id = await withHeld();
        await world.sweepRows(id, upToRow);

        await expect(askForRows(world, s, id)).resolves.toMatchObject({
          outcome: "refused",
          code: "rows_no_longer_kept",
        });
        await expect(world.audited(id)).resolves.toEqual([]);
        await expect(world.activity(id)).resolves.toEqual([]);

        if (upToRow === undefined) {
          await expect(viewOf(s, id)).resolves.not.toHaveProperty(
            "didNotComeIn",
          );
        }
      },
    );

    it.each([
      [1_000_000, "download"],
      [1_000_001, "refused"],
    ])(
      "answers %d rows with %s before the first byte",
      async (count, outcome) => {
        const id = await withHeld();
        const caller = s.caller();

        const answer = await askForRows(world, s, id, {
          caller: { ...caller, client: countingRows(world, count) },
        });

        expect(answer).toMatchObject({
          outcome,
          ...(outcome === "refused" && { code: "download_over_limit" }),
        });
        await expect(world.audited(id)).resolves.toHaveLength(
          outcome === "refused" ? 0 : 1,
        );

        if (answer.outcome === "download") {
          const { error } = await collectUntilFailure(answer.stream);
          expect(error).toMatchObject({ message: "changed_elsewhere" });
        }
      },
    );

    it("writes one audit entry and one line for each of two downloads at the same moment", async () => {
      const id = await withHeld();

      const sheets = await Promise.all([
        rowsFor(world, s, id),
        rowsFor(world, s, id),
      ]);

      expect(sheets[0]).toHaveLength(3);
      expect(sheets[1]).toEqual(sheets[0]);

      const audited = await world.audited(id);
      const { revision } = await readImport(s, id);

      const entry = {
        action: "import_rows_downloaded",
        actor: s.caller().assignment.userId,
        facts: { rowCount: 2, heldCount: 1, planRevision: 1 },
        ip_address: null,
        user_agent: null,
      };

      expect(audited).toMatchObject([entry, entry]);
      const lines = await world.activity(id);
      expect(lines).toMatchObject([
        { sequence: 1, activity: "rows_downloaded", import_revision: revision },
        { sequence: 2, activity: "rows_downloaded", import_revision: revision },
      ]);
      expect(new Set(lines.map(({ operation_id: key }) => key))).toEqual(
        new Set(audited.map(({ id: key }) => key)),
      );

      const { history } = await viewOf(s, id);
      expect(
        history.filter(({ did }) => did === "Downloaded rows of the file"),
      ).toHaveLength(1);
    });

    it("is no new name: a name given after a download still fits the page", async () => {
      const id = await withHeld();
      giveLevel(s);
      const before = await viewOf(s, id);
      await rowsFor(world, s, id);
      const { rename } = await viewOf(s, id);
      expect(rename).toEqual(before.rename);

      await expect(
        s.commands.rename(s.caller(), newName(id, "Spring letter")),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await expect(world.activity(id)).resolves.toMatchObject([
        { sequence: 1, activity: "rows_downloaded" },
        { sequence: 2, activity: "renamed", import_revision: null },
      ]);
    });

    it("names the last change and no download when a save comes too late", async () => {
      const tom = await s.seat("Tom Okoro");
      const maria = await s.seat("Maria Lopez");

      const planned = await run.planned([named("Ana"), named("")]);

      maria();

      const change = await s.commands.editRows(s.caller(), {
        ...target(planned),
        planRevision: 1,
        row: 3,
        action: "exclude",
      });

      expect(change).toMatchObject({ outcome: "recorded" });
      tom();
      await rowsFor(world, s, planned.id, {
        changes: { group: "left_out" },
      });

      await expect(
        s.commands.editRows(s.caller(), {
          ...target(planned),
          planRevision: 1,
          row: 3,
          action: "exclude",
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "changed_elsewhere",
      });

      const latest = await s.queries.changedSince(s.caller(), target(planned));
      expect(latest?.happened).toMatch(/^Maria Lopez changed this at /u);
    });

    it("keeps every step when 200 people download the rows afterwards, and names the newest 20 of them", async () => {
      const id = await withHeld();
      const { history: steps } = await viewOf(s, id);
      expect(steps.length).toBeGreaterThanOrEqual(6);

      for (let count = 0; count < 200; count += 1) {
        const colleague = await world.addColleague(world.A);

        await auditOf(world, colleague).record({
          action: "import_rows_downloaded",
          resource: "import",
          resourceId: identifier(id),
          facts: { rowCount: 2, heldCount: 1, planRevision: 1 },
        });
      }

      const { history } = await viewOf(s, id);

      const isDownload = ({ did }: (typeof history)[number]) =>
        did === "Downloaded rows of the file";

      expect(history.filter((line) => !isDownload(line))).toEqual(steps);
      expect(history.slice(0, 20).every(isDownload)).toBe(true);
      expect(history).toHaveLength(steps.length + 20);
      expect(history.map(({ at }) => at)).toEqual(
        history
          .map(({ at }) => at)
          .toSorted((one, other) => (one < other ? 1 : -1)),
      );

      const latest = await s.queries.changedSince(s.caller(), {
        importId: id,
        expectedRevision: (steps[0]?.revision ?? 0) - 1,
      });

      expect(latest?.happened).toMatch(/^You changed this /u);
    }, 60_000);
  });
}
