import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";

import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import { wantedIn } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import type { PeopleField } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createImportRecords } from "../../../../packages/api/src/admin/imports-migration/import-records";
import type { Saved } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { READING_CHANGED } from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  checkRows,
  confirmHeader,
  FILE,
  MATCHES,
  PEOPLE_FIELDS,
  pressConfirm,
  readImport,
  readWith,
  saved,
  stage,
  start,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
  upload,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";

const MARIA = "Maria Lopez";
const TOM = "Tom Okoro";

const refused = (code: OutcomeCode) => ({ outcome: "refused", code });

const FIRST_NAME = { column: 1, field: "first_name" };
const LAST_NAME = { column: 2, field: "last_name" };
const SHOE_SIZE = { column: 4, field: null, reason: "not_needed" };

const RULED: readonly PeopleField[] = [
  ...PEOPLE_FIELDS,
  {
    key: "born",
    label: "Birthday",
    cardinality: "single",
    kind: "date",
    required: false,
  },
  {
    key: "no_contact",
    label: "Do not contact",
    cardinality: "single",
    kind: "restriction",
    required: false,
  },
  {
    key: "zip",
    label: "ZIP",
    cardinality: "single",
    kind: "postal_code",
    required: false,
  },
  {
    key: "old_id",
    label: "Contact ID",
    cardinality: "single",
    kind: "source_id",
    required: false,
  },
];

const RULED_FILE = [
  "First name,Last name,Joined,no_contact,Post code,Old number,SSN",
  "Ana,Reyes,25/12/1999,No,02134,A-17,",
  "Ben,Okoro,13/04/2019,Yes,00501,A-18,",
].join("\n");

export const LETTERS_FILE = Buffer.from(
  "First name,Last name\nZoë,Müller\nAna,Reyes\n",
  "latin1",
);

export const saveColumns = async (
  { commands, caller }: Stage,
  record: Saved["import"],
  columns: Json[],
  extra: Readonly<Record<string, Json>> = {},
) =>
  await commands.saveColumns(caller(), {
    ...target(record),
    columns,
    ...extra,
  });

export const pickRow = async (
  { commands, caller }: Stage,
  record: Saved["import"],
  picked: Readonly<Record<string, Json>>,
) => await commands.saveFileChoice(caller(), { ...target(record), ...picked });

export async function shown({ queries, caller }: Stage, importId: string) {
  const view = await queries.readImport(caller(), importId);

  if (view.outcome === "refused") {
    throw new Error(view.code);
  }

  return view;
}

const mappingOf = async (s: Stage, importId: string) =>
  (await shown(s, importId)).prepared?.mapping;

const doneIn = async (s: Stage, importId: string) =>
  (await shown(s, importId)).history.map(({ who, did }) => [who, did]);

export const workedOn = async (
  s: Stage,
  { maria, tom }: { readonly maria: () => void; readonly tom: () => void },
) => {
  const first = await toReview(s, `${FILE}\nDee,,dee@example.org,,`);
  tom();
  const semicolon = saved(await readWith(s, first, ";"));
  const comma = saved(await readWith(s, semicolon, ","));
  maria();

  const confirmed = saved(
    await s.commands.confirmColumns(s.caller(), {
      ...target(saved(await confirmHeader(s, comma))),
      columns: MATCHES,
    }),
  );

  const checked = await checkRows(s, target(confirmed));
  tom();

  const corrected = saved(
    await s.commands.editRows(s.caller(), {
      ...target(checked),
      planRevision: checked.plan?.revision ?? 0,
      action: "fix",
      row: 7,
      column: 2,
      seen: "",
      value: "Moss",
    }),
  );

  await startCheck(s, target(corrected));

  return first.id;
};

export function describeDrafts(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;
    let maria: () => void;
    let tom: () => void;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      s = stage(world);
      tom = await s.seat(TOM);
      maria = await s.seat(MARIA);
    });

    it("leaves only the dated summary after staff discard, even on a retry", async () => {
      const ready = await toReview(s);
      const request = target(ready);
      const discard = async () => await s.commands.discard(s.caller(), request);

      await expect(shown(s, ready.id)).resolves.toMatchObject({
        mayDiscard: true,
      });
      await expect(
        s.commands.discard(s.caller(), { ...request, expectedRevision: 1 }),
      ).resolves.toMatchObject(refused("changed_elsewhere"));
      await expect(discard()).resolves.toMatchObject({ outcome: "recorded" });
      await expect(discard()).resolves.toMatchObject({ outcome: "existing" });

      const view = await shown(s, ready.id);

      expect(view).toMatchObject({
        mayDiscard: false,
        revision: ready.revision + 1,
        status: { code: "discarded" },
        rename: null,
        discard: {
          state: "manual",
          rows: ready.plan?.rows,
        },
      });
      expect(view.discard?.when).toBeTruthy();
      expect(view.prepared).toBeUndefined();
      expect(view.plan).toBeUndefined();
      expect(view.confirm).toBeUndefined();
      expect(view.history[0]).toMatchObject({
        who: MARIA,
        did: "Discarded the draft",
        when: view.discard?.when,
      });
      await expect(
        createImportsList(s.ports).read(
          s.caller(),
          wantedIn(new URLSearchParams()),
        ),
      ).resolves.toMatchObject({
        imports: [
          { id: ready.id, discard: view.discard, rows: ready.plan?.rows },
        ],
      });

      const { client, subject } = s.caller();

      await expect(
        createImportRecords(client, subject.tenantId).readPlan(ready.id, 1),
      ).resolves.toMatchObject(refused("import_not_found"));
      tom();
      await expect(discard()).resolves.toMatchObject(
        refused("request_refused"),
      );
    });

    it("tells the same history after the draft is discarded", async () => {
      const id = await workedOn(s, { maria, tom });
      const { history: before } = await shown(s, id);

      expect(before.map(({ who, did }) => [who, did])).toEqual([
        [TOM, "Asked for a check of the rows"],
        [TOM, "Corrected cells"],
        [MARIA, "Checked the rows"],
        [MARIA, "Confirmed the columns"],
        [MARIA, "Confirmed the header row"],
        [TOM, "Had the file read in another way"],
        [MARIA, "Checked the rows"],
        [MARIA, "Confirmed the columns"],
        [MARIA, "Confirmed the header row"],
        [MARIA, "Chose a file"],
        [MARIA, "Created this import"],
      ]);

      maria();
      saved(
        await s.commands.discard(s.caller(), target(await readImport(s, id))),
      );

      const [discarded, ...rest] = (await shown(s, id)).history;

      expect(discarded).toMatchObject({
        who: MARIA,
        did: "Discarded the draft",
      });
      expect(rest).toEqual(before);
    });

    it("tells a colleague who is still sending a file that the draft was changed", async () => {
      const draft = await start(s);
      tom();

      const sending = await s.commands.startUpload(s.caller(), {
        ...target(draft),
        fileName: "people.csv",
        fileType: "csv",
        sizeBytes: 100,
      });

      if (sending.outcome === "refused") {
        throw new Error(sending.code);
      }

      maria();
      saved(
        await s.commands.discard(
          s.caller(),
          target(await readImport(s, draft.id)),
        ),
      );
      tom();

      await expect(
        s.commands.nextPart(s.caller(), {
          importId: draft.id,
          uploadId: sending.upload.id,
        }),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(
        s.commands.startUpload(s.caller(), {
          ...target(await readImport(s, draft.id)),
          fileName: "people.csv",
          fileType: "csv",
          sizeBytes: 100,
        }),
      ).resolves.toEqual(refused("changed_elsewhere"));
    });

    it("keeps the starter, rename and column choices distinct when two people share a draft", async () => {
      const mapped = await toColumns(s);
      const first = saved(await saveColumns(s, mapped, [FIRST_NAME]));

      const request = {
        operationId: randomUUID(),
        importId: mapped.id,
        expectedVersion: 0,
        name: "Autumn letter",
      };

      const grant = () =>
        s.permissions.grantLevel(world.personOf(world.A), "manage", {
          tenantId: world.A,
        });

      tom();
      grant();
      await expect(
        s.commands.rename(s.caller(), request),
      ).resolves.toMatchObject({
        outcome: "recorded",
      });
      await expect(
        s.commands.rename(s.caller(), request),
      ).resolves.toMatchObject({
        outcome: "existing",
      });

      maria();
      grant();
      await expect(
        s.commands.rename(s.caller(), request),
      ).resolves.toMatchObject(refused("request_refused"));
      const second = saved(await saveColumns(s, first, [SHOE_SIZE]));
      expect(second.revision).toBe(first.revision + 1);
      await expect(shown(s, mapped.id)).resolves.toMatchObject({
        startedBy: MARIA,
        name: request.name,
        renamed: { by: TOM },
        rename: { version: 1 },
        prepared: {
          mapping: {
            columns: [
              { column: 1, field: "first_name" },
              { column: 2, field: null },
              { column: 3, field: null },
              { column: 4, reason: "not_needed" },
            ],
          },
        },
      });
      await expect(
        createImportsList(s.ports).read(
          s.caller(),
          wantedIn(new URLSearchParams()),
        ),
      ).resolves.toMatchObject({
        imports: [
          {
            id: mapped.id,
            startedBy: MARIA,
            name: request.name,
            renamed: { by: TOM },
          },
        ],
      });
      expect((await doneIn(s, mapped.id)).slice(0, 2)).toEqual([
        [MARIA, "Chose what the columns hold"],
        [MARIA, "Confirmed the header row"],
      ]);

      const hidden = await s.queries.readImport(s.caller(), mapped.id, {
        hidden: true,
      });

      expect(hidden).toMatchObject({ outcome: "found", rename: null });
      expect(JSON.stringify(hidden)).not.toContain(MARIA);
      expect(JSON.stringify(hidden)).not.toContain(TOM);
    });

    it("keeps each finished column choice, for whoever goes on with the draft", async () => {
      const mapped = await toColumns(s);
      const first = saved(await saveColumns(s, mapped, [FIRST_NAME]));

      expect(first).toMatchObject({
        revision: mapped.revision + 1,
        status: "checking_file",
        plan: undefined,
      });

      const second = saved(await saveColumns(s, first, [SHOE_SIZE]));

      tom();

      await expect(mappingOf(s, mapped.id)).resolves.toMatchObject({
        confirmed: false,
        headerRow: 2,
        columns: [
          { column: 1, field: "first_name", examples: ["Ana", "Ben", "Cy"] },
          { column: 2, field: null, proposed: "last_name" },
          { column: 3, field: null, proposed: "email" },
          {
            column: 4,
            field: null,
            reason: "not_needed",
            examples: ["38", "41"],
          },
        ],
      });

      const changed = saved(
        await saveColumns(s, second, [
          { column: 4, field: "email" },
          LAST_NAME,
        ]),
      );

      await expect(mappingOf(s, mapped.id)).resolves.toMatchObject({
        columns: [
          { field: "first_name" },
          { field: "last_name" },
          { field: null },
          { field: "email", chosen: true },
        ],
      });

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(changed),
          columns: MATCHES,
        }),
      );

      await expect(checkRows(s, target(confirmed))).resolves.toMatchObject({
        status: "ready_to_review",
        plan: { rows: 3, new: 3 },
      });
    });

    it("refuses the later choice, says who was first and when, and takes it on the newest version", async () => {
      const mapped = await toColumns(s);
      const [marias, toms] = [target(mapped), target(mapped)];

      const kept = saved(
        await s.commands.saveColumns(s.caller(), {
          ...marias,
          columns: [FIRST_NAME],
        }),
      );

      const before = await world.recorded();

      tom();

      await expect(
        s.commands.saveColumns(s.caller(), { ...toms, columns: [LAST_NAME] }),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(world.recorded()).resolves.toEqual(before);

      const latest = await s.queries.changedSince(s.caller(), toms);

      expect(latest?.nextStep).toBe("Reload to see their changes.");
      expect(latest?.happened).toMatch(
        /^Maria Lopez changed this at \d{2}:\d{2}\.$/,
      );
      expect(
        Math.abs(Date.parse(latest?.changedAt ?? "") - Date.now()),
      ).toBeLessThan(60_000);

      maria();
      const own = await s.queries.changedSince(s.caller(), toms);

      expect(own?.happened).toMatch(/^You changed this at \d{2}:\d{2}\.$/);
      expect(own?.nextStep).toBe("Reload to see it.");
      await expect(
        s.queries.changedSince(s.caller(), target(kept)),
      ).resolves.toBeUndefined();

      tom();
      const both = saved(await saveColumns(s, kept, [LAST_NAME]));

      expect(both.revision).toBe(kept.revision + 1);
      await expect(mappingOf(s, mapped.id)).resolves.toMatchObject({
        columns: [
          { field: "first_name" },
          { field: "last_name" },
          { field: null },
          { field: null },
        ],
      });
    });

    it("tells a late person of the newer version first, also when their choice no longer fits", async () => {
      const mapped = await toColumns(s);
      const late = target(mapped);

      const other = saved(
        await upload(s, mapped, "First name,Last name\nAna,Reyes\n"),
      );

      saved(await confirmHeader(s, other, 1));
      const before = await world.recorded();

      tom();

      for (const answer of [
        await s.commands.saveColumns(s.caller(), {
          ...late,
          columns: [SHOE_SIZE],
        }),
        await s.commands.confirmColumns(s.caller(), {
          ...late,
          operationId: randomUUID(),
          columns: MATCHES,
        }),
        await s.commands.buildPlan(s.caller(), {
          ...late,
          operationId: randomUUID(),
        }),
      ]) {
        expect(answer).toEqual(refused("changed_elsewhere"));
      }

      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("changes nothing when the same choice is sent again", async () => {
      const uploaded = saved(await upload(s, await start(s)));

      const picked = saved(await pickRow(s, uploaded, { headerRow: 2 }));
      const pickedState = await world.recorded();

      await expect(pickRow(s, picked, { headerRow: 2 })).resolves.toEqual({
        outcome: "existing",
        import: picked,
      });
      await expect(world.recorded()).resolves.toEqual(pickedState);

      const mapped = saved(await confirmHeader(s, picked));
      const chosen = saved(await saveColumns(s, mapped, [FIRST_NAME]));
      const chosenState = await world.recorded();
      const same = { outcome: "existing", import: chosen };

      await expect(confirmHeader(s, chosen)).resolves.toEqual(same);
      await expect(saveColumns(s, chosen, [FIRST_NAME])).resolves.toEqual(same);
      await expect(world.recorded()).resolves.toEqual(chosenState);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(chosen),
          columns: MATCHES,
        }),
      );

      const reviewed = await checkRows(s, target(confirmed));
      const history = await doneIn(s, reviewed.id);
      const reviewedState = await world.recorded();

      tom();

      for (const again of [
        async () => await confirmHeader(s, reviewed),
        async () => await saveColumns(s, reviewed, MATCHES),
        async () =>
          await s.commands.confirmColumns(s.caller(), {
            ...target(reviewed),
            columns: MATCHES,
          }),
      ]) {
        await expect(again()).resolves.toEqual({
          outcome: "existing",
          import: reviewed,
        });
      }

      await expect(world.recorded()).resolves.toEqual(reviewedState);
      await expect(doneIn(s, reviewed.id)).resolves.toEqual(history);
      await expect(shown(s, reviewed.id)).resolves.toMatchObject({
        plan: { revision: 1 },
        confirm: "Add 3 people",
        rebuilt: undefined,
      });
    });

    it("keeps a reviewed import with corrected cells as it is when nothing changes", async () => {
      const checked = await toReview(s, `${FILE}\nDee,,dee@example.org,,`);

      const fixed = saved(
        await s.commands.editRows(s.caller(), {
          ...target(checked),
          planRevision: 1,
          action: "fix",
          row: 7,
          column: 2,
          seen: "",
          value: "Moss",
        }),
      );

      const before = await world.recorded();

      await expect(confirmHeader(s, fixed)).resolves.toMatchObject({
        outcome: "existing",
      });
      await expect(
        s.commands.confirmColumns(s.caller(), {
          ...target(fixed),
          columns: MATCHES,
        }),
      ).resolves.toMatchObject({ outcome: "existing" });
      await expect(
        saveColumns(s, fixed, [
          { column: 3, field: null, reason: "not_needed" },
        ]),
      ).resolves.toEqual(refused("request_refused"));
      await expect(confirmHeader(s, fixed, 1)).resolves.toMatchObject({
        outcome: "refused",
      });
      await expect(world.recorded()).resolves.toEqual(before);

      const reset = saved(
        await saveColumns(
          s,
          fixed,
          [{ column: 3, field: null, reason: "not_needed" }],
          { resetEdits: true },
        ),
      );

      expect(reset.plan).toBeUndefined();
    });

    it("says why Review was built again", async () => {
      const because = async (id: string) => (await shown(s, id)).rebuilt;

      const review = async (record: Saved["import"], columns: Json[]) => {
        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(record),
            columns,
          }),
        );

        return await checkRows(s, target(confirmed));
      };

      const first = await toReview(s);

      await expect(because(first.id)).resolves.toBeUndefined();

      const withoutEmail = [
        ...MATCHES.slice(0, 2),
        { column: 3, field: null, reason: "not_needed" },
        SHOE_SIZE,
      ];

      const chosen = saved(await saveColumns(s, first, withoutEmail));

      expect(chosen).toMatchObject({
        status: "ready_to_review",
        plan: undefined,
      });

      const second = await review(chosen, withoutEmail);

      await expect(because(first.id)).resolves.toBe(
        "Asym built this review again because the columns changed.",
      );

      const again = await checkRows(s, target(second));

      await expect(because(first.id)).resolves.toBeUndefined();

      const third = saved(await confirmHeader(s, again, 3));

      const fourth = await review(third, [
        { column: 1, field: "first_name" },
        { column: 2, field: "last_name" },
        { column: 3, field: "email" },
        SHOE_SIZE,
      ]);

      await expect(because(first.id)).resolves.toBe(
        "Asym built this review again because another header row was chosen.",
      );

      const reread = saved(await readWith(s, fourth, ";"));
      const comma = saved(await readWith(s, reread, ","));
      const fifth = saved(await confirmHeader(s, comma));

      await review(fifth, MATCHES);
      await expect(because(first.id)).resolves.toBe(
        "Asym built this review again because the file was read in another way.",
      );

      const sent = saved(
        await upload(
          s,
          await readImport(s, first.id),
          `${FILE}\nDee,,dee@example.org,,`,
        ),
      );

      const sixth = await review(saved(await confirmHeader(s, sent)), MATCHES);

      await expect(because(first.id)).resolves.toBe(
        "Asym built this review again because another file was chosen.",
      );

      const fixed = saved(
        await s.commands.editRows(s.caller(), {
          ...target(sixth),
          planRevision: sixth.plan?.revision ?? 0,
          action: "fix",
          row: 7,
          column: 2,
          seen: "",
          value: "Moss",
        }),
      );

      await checkRows(s, target(fixed));
      await expect(because(first.id)).resolves.toBe(
        "Asym built this review again because cells were corrected.",
      );
    });

    it("lets a colleague go on after the first person has left, and shows who did what", async () => {
      const mapped = await toColumns(s);
      const kept = saved(await saveColumns(s, mapped, [FIRST_NAME]));
      const more = saved(await saveColumns(s, kept, [LAST_NAME]));

      await world.endAssignment(world.A);
      tom();

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(more),
          columns: MATCHES,
        }),
      );

      const { id } = await checkRows(s, target(confirmed));
      const { history, startedBy } = await shown(s, id);

      expect(startedBy).toBe(MARIA);
      expect(history.map(({ who, did }) => [who, did])).toEqual([
        [TOM, "Checked the rows"],
        [TOM, "Confirmed the columns"],
        [MARIA, "Chose what the columns hold"],
        [MARIA, "Confirmed the header row"],
        [MARIA, "Chose a file"],
        [MARIA, "Created this import"],
      ]);

      for (const { when, at } of history) {
        expect(when).toMatch(/^\d{1,2} \w+ \d{4}.* \d{2}:\d{2} .+$/);
        expect(Date.parse(at)).not.toBeNaN();
      }
    });

    it("writes a name that may not be told as not available, and none while values are hidden", async () => {
      await s.seat(null);
      const mapped = await toColumns(s);

      tom();

      await expect(shown(s, mapped.id)).resolves.toMatchObject({
        history: [
          { who: "Name not available" },
          { who: "Name not available" },
          { who: "Name not available" },
        ],
      });

      const late = { importId: mapped.id, expectedRevision: 1 };
      const unknown = await s.queries.changedSince(s.caller(), late);

      expect(unknown?.happened).toMatch(
        /^A colleague changed this at \d{2}:\d{2}\. Name not available\.$/,
      );
      expect(unknown?.nextStep).toBe("Reload to see their changes.");

      maria();
      saved(await saveColumns(s, mapped, [FIRST_NAME]));
      tom();

      const hidden = { hidden: true };

      const latest = await s.queries.changedSince(s.caller(), late, hidden);

      const view = await s.queries.readImport(s.caller(), mapped.id, hidden);

      expect(latest?.happened).toMatch(/^A colleague changed this at /);
      expect(JSON.stringify([latest, view])).not.toContain(MARIA);
    });

    it("shows the history only to somebody who may prepare or confirm", async () => {
      const { id } = await toReview(s);
      tom();

      const runner = stage(world, ["imports.view", "imports.run"]);
      const viewer = stage(world, ["imports.view"]);

      const seen = await shown(runner, id);

      expect(seen.prepared).toBeUndefined();
      expect(seen.history).toContainEqual(
        expect.objectContaining({ who: MARIA, did: "Checked the rows" }),
      );
      await expect(shown(viewer, id)).resolves.toMatchObject({
        followOnly: true,
        history: [],
        rebuilt: undefined,
      });
      await expect(
        viewer.queries.changedSince(viewer.caller(), {
          importId: id,
          expectedRevision: 1,
        }),
      ).resolves.toBeUndefined();
    });

    it("keeps the picked header row and separator until they are used or the file changes", async () => {
      const pickedIn = async (id: string) =>
        (await shown(s, id)).prepared?.picked;

      const uploaded = saved(await upload(s, await start(s)));

      await expect(pickedIn(uploaded.id)).resolves.toBeUndefined();

      const row = saved(await pickRow(s, uploaded, { headerRow: 3 }));

      expect(row).toMatchObject({
        revision: uploaded.revision + 1,
        status: "checking_file",
      });
      tom();
      await expect(pickedIn(row.id)).resolves.toEqual({
        headerRow: 3,
        separator: undefined,
      });
      await expect(pickRow(s, uploaded, { headerRow: 2 })).resolves.toEqual(
        refused("changed_elsewhere"),
      );

      const both = saved(
        await pickRow(s, row, { headerRow: 3, separator: ";" }),
      );

      await expect(pickedIn(row.id)).resolves.toEqual({
        headerRow: 3,
        separator: ";",
      });

      const mapped = saved(await confirmHeader(s, both));

      await expect(pickedIn(row.id)).resolves.toBeUndefined();

      const later = saved(await pickRow(s, mapped, { headerRow: 1 }));

      await expect(pickedIn(row.id)).resolves.toMatchObject({ headerRow: 1 });

      const reread = saved(await readWith(s, later, ";"));

      await expect(pickedIn(row.id)).resolves.toBeUndefined();

      const last = saved(await pickRow(s, reread, { headerRow: 1 }));

      saved(await upload(s, last));
      await expect(pickedIn(row.id)).resolves.toBeUndefined();
    });

    it("records once who confirmed the letters", async () => {
      const sent = saved(await upload(s, await start(s), LETTERS_FILE));

      const answer = { importId: sent.id, uploadId: sent.file?.id ?? "" };

      const confirmed = saved(
        await s.commands.confirmLetters(s.caller(), answer),
      );

      expect(confirmed.revision).toBe(sent.revision + 1);
      tom();
      await expect(
        s.commands.confirmLetters(s.caller(), answer),
      ).resolves.toEqual({ outcome: "existing", import: confirmed });
      await expect(doneIn(s, sent.id)).resolves.toEqual([
        [MARIA, "Confirmed the letters"],
        [MARIA, "Chose a file"],
        [MARIA, "Created this import"],
      ]);
      await expect(confirmHeader(s, sent, 1)).resolves.toEqual(
        refused("changed_elsewhere"),
      );
      saved(await confirmHeader(s, confirmed, 1));
    });

    it.each([
      ["row of names", { headerRow: 3 }],
      ["separator", { separator: ";" }],
      ["row of names and separator", { headerRow: 2, separator: ";" }],
    ])(
      "closes Confirm while somebody has picked another %s, until it is taken back",
      async (_what, other) => {
        const reviewed = await toReview(s);
        const picked = saved(await pickRow(s, reviewed, other));

        expect(picked).toMatchObject({
          status: "ready_to_review",
          plan: { revision: 1, rows: 3 },
        });

        const closed = await shown(s, reviewed.id);

        expect(closed).toMatchObject({
          readingChanged: true,
          confirm: undefined,
          cannotConfirm: {
            happened:
              "The row of names or the separator was changed after this check.",
            nextStep: "Finish the File step, or go back to what was checked.",
          },
          prepared: { mapping: { headerRow: 2, confirmed: true } },
        });

        const outOfDate = {
          ...refused("check_out_of_date"),
          advice: READING_CHANGED,
        };

        await expect(pressConfirm(s, reviewed.id)).resolves.toEqual(outOfDate);
        await expect(
          s.commands.buildPlan(s.caller(), target(picked)),
        ).resolves.toEqual(outOfDate);

        const back = saved(
          await pickRow(s, picked, { headerRow: 2, separator: "," }),
        );

        expect(back).toMatchObject({ plan: { revision: 1, rows: 3 } });

        const open = await shown(s, reviewed.id);

        expect(open).toMatchObject({
          readingChanged: false,
          confirm: "Add 3 people",
          cannotConfirm: undefined,
        });
        saved(await pressConfirm(s, reviewed.id));
      },
    );

    it("changes nothing in Review when somebody picks what was checked", async () => {
      const reviewed = await toReview(s);

      saved(await pickRow(s, reviewed, { headerRow: 2, separator: "," }));
      await expect(shown(s, reviewed.id)).resolves.toMatchObject({
        readingChanged: false,
        confirm: "Add 3 people",
      });
      saved(await pressConfirm(s, reviewed.id));
    });

    it.each([
      ["row of names", { headerRow: 3 }],
      ["separator", { separator: ";" }],
    ])(
      "goes back to what was checked when its row of names is confirmed again after another picked %s",
      async (_what, other) => {
        const checked = await toReview(s, `${FILE}\nDee,,dee@example.org,,`);

        const fixed = saved(
          await s.commands.editRows(s.caller(), {
            ...target(checked),
            planRevision: 1,
            action: "fix",
            row: 7,
            column: 2,
            seen: "",
            value: "Moss",
          }),
        );

        const reviewed = await checkRows(s, target(fixed));
        const picked = saved(await pickRow(s, reviewed, other));
        const before = await doneIn(s, reviewed.id);
        const back = await confirmHeader(s, picked);

        expect(back).toMatchObject({
          outcome: "recorded",
          import: {
            status: "ready_to_review",
            revision: picked.revision + 1,
            plan: reviewed.plan,
          },
        });
        await expect(shown(s, reviewed.id)).resolves.toMatchObject({
          readingChanged: false,
          confirm: "Add 4 people",
          cannotConfirm: undefined,
          prepared: {
            mapping: { headerRow: 2, separator: ",", confirmed: true },
          },
        });
        const after = await doneIn(s, reviewed.id);
        expect(after).toHaveLength(before.length + 1);

        const settled = saved(back);
        await expect(confirmHeader(s, settled)).resolves.toEqual({
          outcome: "existing",
          import: settled,
        });
        saved(await pressConfirm(s, reviewed.id));
      },
    );

    it("keeps no other pick for later when the row of names is confirmed again before the columns", async () => {
      const mapped = await toColumns(s);
      const picked = saved(await pickRow(s, mapped, { headerRow: 3 }));

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(saved(await confirmHeader(s, picked))),
          columns: MATCHES,
        }),
      );

      const { id } = await checkRows(s, target(confirmed));
      await expect(shown(s, id)).resolves.toMatchObject({
        readingChanged: false,
        confirm: "Add 3 people",
      });
    });

    it("tells a person who may only start imports whom to ask", async () => {
      const reviewed = await toReview(s);
      saved(await pickRow(s, reviewed, { headerRow: 3 }));
      s.take("imports.prepare");

      await expect(shown(s, reviewed.id)).resolves.toMatchObject({
        readingChanged: true,
        confirm: undefined,
        cannotConfirm: {
          happened: READING_CHANGED.happened,
          nextStep: "Ask a person who prepares imports to finish it.",
        },
        prepared: undefined,
      });
    });

    it("remembers rules, the address answer and the source before the columns are confirmed", async () => {
      s.offer(RULED);
      const mapped = await toColumns(s, RULED_FILE, 1);

      const dated = saved(
        await saveColumns(s, mapped, [
          { column: 3, field: "born", rules: { dateFormat: "day_first" } },
        ]),
      );

      const placed = saved(
        await saveColumns(s, dated, [{ column: 5, field: "zip" }], {
          addressService: true,
        }),
      );

      const named = saved(
        await saveColumns(s, placed, [{ column: 6, field: "old_id" }], {
          source: { name: "Little Green Light" },
        }),
      );

      tom();
      const { prepared } = await shown(s, mapped.id);

      expect(prepared?.mapping?.columns).toMatchObject([
        {},
        {},
        { field: "born", rules: { dateFormat: "day_first" } },
        { field: null, restriction: "no_contact" },
        { field: "zip", fromAddressService: true },
        { field: "old_id" },
        {},
      ]);
      expect(
        prepared?.sources?.known.find(
          ({ id }) => id === prepared.sources?.chosen,
        ),
      ).toMatchObject({ label: "Little green light" });

      const later = saved(await saveColumns(s, named, [FIRST_NAME]));

      await expect(shown(s, later.id)).resolves.toMatchObject({
        prepared: { sources: { chosen: prepared?.sources?.chosen } },
      });
    });

    it("registers a new source only together with the choice that names it", async () => {
      s.offer(RULED);
      const mapped = await toColumns(s, RULED_FILE, 1);
      const late = target(mapped);
      const saves = saved(await saveColumns(s, mapped, [FIRST_NAME]));

      const known = async () =>
        (await shown(s, mapped.id)).prepared?.sources?.known.map(
          ({ label }) => label,
        );

      const wanted = {
        ...late,
        source: { name: "Old donors" },
        addressService: true,
      };

      const chosen = [
        FIRST_NAME,
        LAST_NAME,
        { column: 3, field: "born", rules: { dateFormat: "day_first" } },
        { column: 4, field: "no_contact" },
        { column: 5, field: "zip" },
        { column: 6, field: "old_id" },
        { column: 7, field: null },
      ];

      tom();
      await expect(
        s.commands.saveColumns(s.caller(), {
          ...wanted,
          columns: [{ column: 6, field: "old_id" }],
        }),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(known()).resolves.toEqual([]);
      await expect(
        s.commands.confirmColumns(s.caller(), { ...wanted, columns: chosen }),
      ).resolves.toEqual(refused("changed_elsewhere"));
      await expect(known()).resolves.toEqual([]);

      const newest = { ...wanted, ...target(saves) };

      await expect(
        s.commands.saveColumns(s.caller(), {
          ...newest,
          columns: [{ column: 6, field: "old_id" }],
        }),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await expect(known()).resolves.toEqual(["Old donors"]);

      maria();
      const other = await toColumns(s, RULED_FILE, 1);

      const confirm = {
        ...wanted,
        ...target(other),
        source: { name: "Other donors" },
        columns: chosen,
      };

      saved(await s.commands.confirmColumns(s.caller(), confirm));
      await expect(
        s.commands.confirmColumns(s.caller(), confirm),
      ).resolves.toMatchObject({ outcome: "existing" });
      await expect(known()).resolves.toEqual(["Old donors", "Other donors"]);
    });

    it("saves a column without its rule, and none that Asym could never use", async () => {
      s.offer(RULED);
      const mapped = await toColumns(s, RULED_FILE, 1);

      const dated = saved(
        await saveColumns(s, mapped, [{ column: 3, field: "born" }]),
      );

      const before = await world.recorded();

      for (const [column, code] of [
        [{ column: 7, field: "last_name" }, "column_refused"],
        [{ column: 1, field: "nickname" }, "columns_not_confirmed"],
        [{ column: 9, field: "first_name" }, "columns_not_confirmed"],
        [{ column: 1, field: null }, "columns_not_confirmed"],
        [SHOE_SIZE, "restriction_required"],
        [
          { column: 3, field: "born", rules: { dateFormat: "month_first" } },
          "request_refused",
        ],
      ] as const) {
        await expect(
          saveColumns(s, dated, [column]),
          code,
        ).resolves.toMatchObject(refused(code));
      }

      await expect(saveColumns(s, dated, [])).resolves.toMatchObject(
        refused("request_refused"),
      );
      await expect(world.recorded()).resolves.toEqual(before);
    });
  });
}
