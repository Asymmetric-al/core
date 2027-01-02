import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { ADDITION_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { RowOutcome } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import type { ReviewGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { failingOnce, recoverImport } from "../issue-2557/job-scenarios";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  confirmHeader,
  readWith,
  upload,
  pressConfirm,
  saved,
  stage,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { csv, FIELDS, idOf, knownPeople } from "../issue-2568/known-people";

import {
  boundSources,
  COLUMNS,
  directory,
  FIELDS as SOURCE_FIELDS,
  fileOf,
  SOURCE_FIELD,
} from "../issue-2569/people";

import { confirmWith, LEAVE_OUT, named, PERSON } from "./harness";

type Row = Readonly<Record<string, string>>;

const REPEAT = "same_person_in_file";

const EMPLOYER = "Won't be written: you can't edit Employer";

const locking =
  (...locked: readonly string[]) =>
  (field: string) =>
    !locked.includes(field);

export function describeRights(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;
    let people: ReturnType<typeof knownPeople>;
    let telemetry: ReturnType<typeof recordedTelemetry>;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      s = stage(world);
      people = knownPeople(s);
      telemetry = recordedTelemetry();
    });

    describe("a confirmed restriction", () => {
      const file =
        "first_name,last_name,Preference\nAna,Reyes,yes\nBen,Lee,yes";

      const names = [
        { column: 1, field: "first_name" },
        { column: 2, field: "last_name" },
      ];

      const confirmed = async () => {
        s.offer(PERSON);
        const record = await named(s, file);

        return saved(
          await confirmWith(s, record, [
            ...names,
            { column: 3, field: "no_mail", chosen: true },
          ]),
        );
      };

      it.each([
        ["header row", LEAVE_OUT],
        ["header row", { field: "cf_blood_type", chosen: true }],
        ["separator", LEAVE_OUT],
      ] as const)(
        "survives a different %s before choosing %j",
        async (change, choice) => {
          const original = await confirmed();

          const other =
            change === "header row"
              ? saved(await confirmHeader(s, original, 2))
              : saved(
                  await readWith(
                    s,
                    saved(await readWith(s, original, ";")),
                    ",",
                  ),
                );

          const back = saved(await confirmHeader(s, other, 1));

          await expect(
            confirmWith(s, back, [...names, { column: 3, ...choice }]),
          ).resolves.toMatchObject({
            outcome: "refused",
            code: "restriction_required",
          });
        },
      );

      it.each([
        "Preference ",
        " Preference",
        "PREFERENCE",
        "Pref\u200Berence",
        "Ｐｒｅｆｅｒｅｎｃｅ",
        "Pref\uFE0Eerence",
      ])(
        "keeps the restriction on a second spelling of the same heading (%j)",
        async (heading) => {
          s.offer(PERSON);

          const record = await named(
            s,
            [
              "first_name,last_name,Preference",
              `first_name,last_name,${heading}`,
              "Ana,Reyes,yes",
              "Ben,Lee,yes",
            ].join("\n"),
          );

          const first = saved(
            await confirmWith(s, record, [
              ...names,
              { column: 3, field: "no_mail", chosen: true },
            ]),
          );

          const second = saved(await confirmHeader(s, first, 2));

          await expect(
            confirmWith(s, second, [...names, { column: 3, ...LEAVE_OUT }]),
          ).resolves.toMatchObject({
            outcome: "refused",
            code: "restriction_required",
          });
        },
      );

      it.each([
        ["Preference", "Preference "],
        ["Preference ", "Preference"],
      ])(
        "keeps an older restriction when history also holds an ordinary spelling (%j then %j)",
        async (first, second) => {
          let older = true;

          const legacy = stage({
            ...world,
            backend: async (caller, name, args) => {
              if (
                !older ||
                name !== "record_data_import_columns" ||
                args.p_header_row !== 2
              ) {
                return await world.backend(caller, name, args);
              }

              older = false;

              const columns = z
                .array(z.record(z.string(), z.json()))
                .parse(args.p_columns);

              return await world.backend(caller, name, {
                ...args,
                p_columns: columns.map(
                  ({ restrictionField: _, ...column }) => column,
                ),
              });
            },
          });

          legacy.offer(PERSON);

          const record = await named(
            legacy,
            [
              `first_name,last_name,${first}`,
              `first_name,last_name,${second}`,
              "Ana,Reyes,yes",
              "Ben,Lee,yes",
            ].join("\n"),
          );

          const held = saved(
            await confirmWith(legacy, record, [
              ...names,
              { column: 3, field: "no_mail", chosen: true },
            ]),
          );

          const other = saved(await confirmHeader(legacy, held, 2));
          const again = saved(await confirmHeader(legacy, other, 2));

          await expect(
            confirmWith(legacy, again, [...names, { column: 3, ...LEAVE_OUT }]),
          ).resolves.toMatchObject({
            outcome: "refused",
            code: "restriction_required",
          });
        },
      );

      it("stays with its file when another file has the same columns", async () => {
        const original = await confirmed();

        const next = saved(
          await upload(s, original, file.replaceAll("yes", "blue")),
        );

        const back = saved(await confirmHeader(s, next, 1));

        await expect(
          confirmWith(s, back, [...names, { column: 3, ...LEAVE_OUT }]),
        ).resolves.toMatchObject({
          outcome: "recorded",
        });
      });
    });

    const plan = async (rows: readonly Row[], more: JsonObject = {}) => {
      const { file, columns } = csv(rows);

      return await checkRows(
        s,
        target(
          saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(await toColumns(s, file, 1)),
              columns,
              ...more,
            }),
          ),
        ),
      );
    };

    const confirm = async (id: string, notWritten: readonly string[] = []) =>
      await pressConfirm(s, id, { notWritten: [...notWritten] });

    const goOn = async (
      rowsAtOnce?: number,
      work: World["work"] = world.work,
    ) => {
      const job = createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: REGISTRY,
        telemetry: telemetry.ports,
      });

      const { limits } = job;

      await drain(
        work,
        {
          ...job,
          ...(rowsAtOnce !== undefined &&
            limits !== undefined && {
              limits: async (...asked: Parameters<typeof limits>) => ({
                ...(await limits(...asked)),
                chunkSize: rowsAtOnce,
              }),
            }),
        },
        s.planBox,
      );
    };

    const runConfirmed = async (
      confirmed: Awaited<ReturnType<typeof confirm>>,
      rowsAtOnce?: number,
      work?: World["work"],
    ) => {
      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);
      await goOn(rowsAtOnce, work);
    };

    const run = async (
      id: string,
      notWritten: readonly string[] = [],
      rowsAtOnce?: number,
      work?: World["work"],
    ) => {
      await runConfirmed(await confirm(id, notWritten), rowsAtOnce, work);
    };

    const doAgain = async () => {
      await recoverImport(world, s.planBox);
      await goOn();
    };

    const view = async (id: string) => {
      const found = await s.queries.readImport(s.caller(), id);

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found;
    };

    const rowsIn = async (id: string, group: ReviewGroup) => {
      const found = await s.queries.readRows(s.caller(), {
        importId: id,
        planRevision: 1,
        group,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found.rows;
    };

    const stored = async (id: string) =>
      (await world.outcomes(id)).map(
        ({ row_number: row, outcome, reason_code: reason }) => [
          row,
          outcome,
          reason,
        ],
      );

    const wordsOf = async (id: string, outcome: RowOutcome) => {
      const found = await s.queries.readOutcomes(s.caller(), {
        importId: id,
        outcome,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found.rows.map(({ happened }) => happened);
    };

    const written = () =>
      s.asked.map(({ values }) => values.map(({ field }) => field));

    const TWO = [
      { first_name: "Ana", employer: "Northside", tag: "Choir" },
      { first_name: "Ben", employer: "Southside", tag: "" },
    ];

    it.each(["at Confirm", "before writing"])(
      "withholds warning values from the raw piece when Employer is lost %s",
      async (when) => {
        const { id } = await plan([
          { first_name: "Ana", employer: "87342.0", tag: "Choir" },
        ]);

        const immediately = when === "at Confirm";

        if (immediately) {
          s.answers.mayEdit = locking("employer");
        }

        const chunks: string[] = [];
        await run(id, immediately ? ["employer"] : [], undefined, {
          ...world.work,
          rpc: async (name, args) => {
            const reply = await world.work.rpc(name, args);

            if (name === "read_import_chunk") {
              chunks.push(JSON.stringify(reply));
              s.answers.mayEdit = locking("employer");
            }

            return reply;
          },
        });

        if (!immediately) {
          expect(chunks[0]).toContain("87342.0");
          expect(chunks.length).toBeGreaterThan(1);
        }

        expect(chunks.at(-1)).toContain("Choir");
        expect(chunks.at(-1)).not.toMatch(
          /87342|"warnings"|"cells"|"column"|"problems"|"disposition"/u,
        );
        expect(written()).toEqual([["first_name", "tag"]]);
      },
    );

    describe("somebody else who confirms", () => {
      it("sees each field they can't edit before Confirm, and its values are never written", async () => {
        const { id } = await plan(TWO);

        await expect(view(id)).resolves.toMatchObject({
          notWritten: [],
          confirm: "Add 2 people",
        });

        s.answers.mayEdit = locking("employer");

        await expect(view(id)).resolves.toMatchObject({
          notWritten: [{ field: "employer", happened: EMPLOYER }],
          cannotConfirm: undefined,
          confirm: "Add 2 people",
        });

        await run(id, ["employer"]);

        expect(written()).toEqual([["first_name", "tag"], ["first_name"]]);
        expect(JSON.stringify(s.asked)).not.toContain("side");
        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "added", null],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          notWritten: [
            {
              field: "employer",
              happened:
                "Not written: Employer. The person who confirmed this import can't edit it.",
            },
          ],
        });
      });

      const withBindings = () => {
        const bindings = boundSources();
        s = stage(world, undefined, bindings);

        const importPeople = async (
          id: string,
          omitted: string[] = [],
          afterConfirm?: () => void,
        ) => {
          const confirmed = await confirm(id, omitted);

          if (confirmed.outcome === "refused" || confirmed.job === undefined) {
            throw new Error("Confirm gave no job");
          }

          afterConfirm?.();
          await sendJob(confirmed.job, s.planBox.dispatcher);
          await drain(
            world.work,
            createPeopleImportJob({
              owners: s.owners,
              sources: bindings.sources,
              access: s.ports.access,
              registry: REGISTRY,
            }),
            s.planBox,
          );
        };

        return { bindings, importPeople };
      };

      const keepAddress = async (importId: string) => {
        const request = { importId, planRevision: 1 };

        const page = await s.queries.readRows(s.caller(), {
          ...request,
          group: "needs_decision",
        });

        if (page.outcome === "refused") {
          throw new Error(page.code);
        }

        expect(page.rows.map((r) => r.row)).toEqual([2, 3]);
        saved(
          await s.commands.decideHolder(s.caller(), {
            ...request,
            operationId: randomUUID(),
            row: 2,
            seenAddress: page.rows[0]?.sharedAddress?.seen ?? 0,
            keepsAddress: true,
          }),
        );
      };

      const withDirectory = () => {
        const { bindings, importPeople } = withBindings();
        s.offer(SOURCE_FIELDS);

        const review = async (...lines: string[]) =>
          await toReview(s, fileOf(...lines), 1, COLUMNS, {
            name: "SiteStacker",
          });

        const decideNew = async (importId: string, row: number) =>
          saved(
            await s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId,
              planRevision: 1,
              row,
              seenDecision: null,
              choice: "add_as_new",
            }),
          );

        return {
          bindings,
          known: directory(s),
          review,
          decideNew,
          importPeople,
        };
      };

      it.each([
        ["fill_in", false],
        ["fill_in", true],
        ["kept", false],
        ["kept", true],
      ] as const)(
        "withholds a decided %s update when a second match becomes hidden (mixed file %s)",
        async (group, mixed) => {
          const { importPeople } = withBindings();
          people = knownPeople(s);

          const first = people.know(
            "Anna",
            group === "kept" ? { employer: "Other" } : {},
          );

          const second = people.know("Ann");

          s.answers.find = ({ values }) =>
            values.some(({ value }) => value === "Anna")
              ? {
                  found: "several_people",
                  records: [
                    { id: first, revision: "r1", firstName: "agrees" },
                    { id: second, revision: "r1", firstName: "differs" },
                  ],
                }
              : { found: "nobody" };

          const { id } = await plan([
            { first_name: "Anna", employer: "Acme", email: "a@example.org" },
            ...(mixed ? [{ first_name: "Ben" }] : []),
          ]);

          saved(
            await s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              planRevision: 1,
              row: 2,
              seenDecision: null,
              recordId: first,
              choice: "use_match",
            }),
          );

          const before = await view(id);
          expect(before.confirm).toBe(
            mixed ? "Add 1 person and update 1" : "Update 1 person",
          );
          const anyText: unknown = expect.any(String);
          const anyList: unknown = expect.any(Array);
          await expect(rowsIn(id, group)).resolves.toMatchObject([
            {
              row: 2,
              decision: { choice: "use_match" },
              fits: anyText,
              changes: anyList,
            },
          ]);

          await s.handToColleague();
          people.hide("Ann");

          await expect.soft(view(id)).resolves.toMatchObject({
            groups: before.groups,
            confirm: mixed ? "Add or update people you can access" : undefined,
            cannotConfirm: mixed
              ? undefined
              : { happened: "There are no rows you can write." },
          });

          await expect.soft(rowsIn(id, group)).resolves.toMatchObject([
            {
              decision: { choice: "use_match" },
              notice:
                "This row won't be written. Ask someone else to review it.",
              reason: undefined,
              changes: undefined,
              fits: undefined,
            },
          ]);

          if (!mixed) {
            await expect(confirm(id)).resolves.toEqual({
              outcome: "refused",
              code: "no_writable_rows",
            });
            expect((await view(id)).confirmed).toBe(false);

            return;
          }

          await importPeople(id);
          expect(s.crm.asked).toEqual([]);
          expect(s.asked.map(({ origin }) => origin.row)).toEqual([3]);
          await expect(stored(id)).resolves.toEqual([
            [2, "not_filled_in", "changed_since_check"],
            [3, "added", null],
          ]);
        },
      );

      it("can add a decided New row that originally matched nobody", async () => {
        const { review, decideNew, importPeople } = withDirectory();
        s.answers.find = () => ({ found: "shared_mailbox", records: [] });
        const { id } = await review("Cy,Lind,cy@example.org,");
        await decideNew(id, 2);
        await s.handToColleague();
        await expect(view(id)).resolves.toMatchObject({
          confirm: "Add 1 person",
        });
        await importPeople(id);
        await expect(stored(id)).resolves.toEqual([[2, "added", null]]);
      });

      it.each([
        ["only", false],
        ["second", false],
        ["second", true],
      ] as const)(
        "checks the %s original match before adding a decided New row (mixed file %s)",
        async (hidden, mixed) => {
          const { known, review, decideNew, importPeople } = withDirectory();
          const first = known.add("Benedict", "ben@example.org");

          const other =
            hidden === "only" ? first : known.add("Bennet", "ben@example.org");

          const ben = "Ben,Okoro,ben@example.org,";

          s.offer([
            ...SOURCE_FIELDS,
            ...FIELDS.filter(({ key }) => key === "no_mail"),
          ]);

          const { id } = mixed
            ? await toReview(
                s,
                [
                  "First name,Last Name,Email,Donor ID,No mail",
                  "Ana,Reyes,ana@example.org,D-1,no",
                  `${ben}D-2,yes`,
                  "Cy,Lind,cy@example.org,,no",
                ].join("\n"),
                1,
                [...COLUMNS, { column: 5, field: "no_mail" }],
                { name: "SiteStacker" },
              )
            : await review(ben);

          if (mixed) {
            await expect(rowsIn(id, "needs_decision")).resolves.toMatchObject([
              { changes: [{ label: "No mail", result: "yes" }] },
            ]);
          }

          await decideNew(id, mixed ? 3 : 2);
          const before = await view(id);
          expect(before.confirm).toBe(mixed ? "Add 3 people" : "Add 1 person");

          const selected = (await rowsIn(id, "new")).find(
            ({ row }) => row === (mixed ? 3 : 2),
          );

          expect.soft(selected).toMatchObject({
            decision: { choice: "add_as_new" },
            notice:
              "The email address stays with the person who has it now. This person is added without it.",
            changes: undefined,
          });
          await s.handToColleague();
          const colleague = s.caller().subject.personId;
          const { sight } = s.answers;
          s.answers.sight = (person, viewer) =>
            person === other && viewer === colleague
              ? { sight: "hidden" }
              : (sight?.(person, viewer) ?? { sight: "hidden" });

          const reviewed = await view(id);
          expect.soft(reviewed).toMatchObject({
            groups: before.groups,
            plan: { rows: mixed ? 3 : 1, new: mixed ? 3 : 1, updates: 0 },
            confirm: mixed ? "Add or update people you can access" : undefined,
            confirmNote: undefined,
            cannotConfirm: mixed
              ? undefined
              : { happened: "There are no rows you can write." },
          });
          const rows = await rowsIn(id, "new");
          expect(JSON.stringify([reviewed, rows])).not.toContain(other);

          if (hidden === "only") {
            expect(rows).toEqual([]);
          } else {
            const shown = rows.find(({ row }) => row === (mixed ? 3 : 2));
            expect.soft(shown).toMatchObject({
              decision: { choice: "add_as_new" },
              match: { record: `Person ${first}` },
              reason: undefined,
              notice:
                "This row won't be written. Ask someone else to review it.",
              changes: undefined,
            });
          }

          expect(rows.every(({ fits }) => fits === undefined)).toBe(true);

          if (!mixed) {
            const requests = await world.work.requests();
            expect
              .soft(await confirm(id))
              .toEqual({ outcome: "refused", code: "no_writable_rows" });
            expect.soft((await view(id)).confirmed).toBe(false);
            await expect(world.work.requests()).resolves.toEqual(requests);

            return;
          }

          await importPeople(id);
          expect(s.asked.map(({ origin }) => origin.row)).toEqual([2, 4]);
          expect(s.filed).toEqual([]);
          await expect(stored(id)).resolves.toEqual([
            [2, "added", null],
            [3, "not_added", "changed_since_check"],
            [4, "added", null],
          ]);
        },
      );

      it.each([
        ["Smith", true],
        ["Smith", false],
        ["Brown", true],
        ["Brown", false],
      ] as const)(
        "counts people by the IDs still usable at Confirm (second surname %s, locked %s)",
        async (last, locked) => {
          const { bindings, review, importPeople } = withDirectory();

          const { id } = await review(
            "John,Smith,office@example.org,1001",
            `John,${last},office@example.org,1002`,
          );

          await keepAddress(id);
          const { groups } = await view(id);
          await s.handToColleague();
          const omitted = locked ? [SOURCE_FIELD] : [];
          s.answers.mayEdit = locking(...omitted);
          const reviewed = await view(id);
          expect.soft(reviewed).toMatchObject({
            plan: { rows: 2, new: 2 },
            groups,
            confirm: "Add 2 people",
          });
          await importPeople(id, omitted);
          expect(new Set(s.people.values()).size).toBe(2);
          expect(s.addedWithout.size).toBe(1);
          expect(bindings.saved().map(({ sourceId }) => sourceId)).toEqual(
            locked ? [] : ["1001", "1002"],
          );
          await expect(stored(id)).resolves.toEqual([
            [2, "added", null],
            [3, "added", null],
          ]);
        },
      );

      it.each(["added", "filled_in"])(
        "finishes when a second source ID loses its right before the first part (%s)",
        async (firstOutcome) => {
          const { bindings, importPeople } = withBindings();
          people = knownPeople(s);
          const ana = people.know("Ana");

          s.offer([
            ...FIELDS,
            {
              key: "legacy_id",
              kind: "source_id",
              cardinality: "single",
              label: "Legacy ID",
              required: false,
            },
          ]);
          s.answers.find = ({ values }) =>
            values.some(({ value }) => value === "Ana")
              ? {
                  found: "one_person",
                  record: { id: ana, revision: "r1", firstName: "agrees" },
                }
              : { found: "nobody" };

          const rows = Array.from({ length: 102 }, (_, index) => {
            const name =
              firstOutcome === "filled_in" && index === 0
                ? "Ana"
                : `Ben${index}`;

            return `${name},Choir,D-${index},${index === 100 ? "L-100" : ""}`;
          });

          const { id } = await toReview(
            s,
            ["First name,Employer,Donor ID,Legacy ID", ...rows].join("\n"),
            1,
            ["first_name", "employer", "donor", "legacy_id"].map(
              (field, index) => ({ column: index + 1, field }),
            ),
            { name: "SiteStacker" },
          );

          await importPeople(id, [], () => {
            s.answers.mayEdit = locking("legacy_id");
          });

          await expect(stored(id)).resolves.toEqual(
            rows.map((_, index) => [
              index + 2,
              index === 0 ? firstOutcome : "added",
              null,
            ]),
          );
          expect(bindings.saved().map(({ sourceId }) => sourceId)).toEqual([
            ...Array.from({ length: 100 }, (_, index) => `D-${index}`),
            "D-101",
          ]);
          await expect(view(id)).resolves.toMatchObject({
            status: { code: "done" },
            notWritten: [
              {
                field: "legacy_id",
                happened:
                  "Not written from row 102 on: Legacy ID. The person importing these rows couldn't edit this field.",
              },
            ],
          });
        },
      );

      const withSourceRows = async (rows: readonly Row[]) => {
        const { bindings, importPeople } = withBindings();
        people = knownPeople(s);
        const ana = people.know("Ana");
        people.know("Bea");
        s.answers.find = ({ values }) => {
          const name = values.find(
            ({ field }) => field === "first_name",
          )?.value;

          if (name === "Ann") {
            return {
              found: "one_person",
              record: { id: ana, revision: "r1", firstName: "differs" },
            };
          }

          return name !== undefined && people.knows(name)
            ? {
                found: "one_person",
                record: { id: idOf(name), revision: "r1", firstName: "agrees" },
              }
            : { found: "nobody" };
        };

        const { id } = await plan(rows, { source: { name: "SiteStacker" } });

        return { ana, bindings, id, importPeople };
      };

      const cy = { first_name: "Cy", donor: "D-1", no_mail: "no" };
      const restrictAna = { first_name: "Ana", donor: "D-1", no_mail: "yes" };

      it("uses the decision instead of the earlier match to resolve a source ID conflict", async () => {
        const { id, importPeople, bindings } = await withSourceRows([
          { first_name: "Ann", donor: "D-1", no_contact: "yes" },
          restrictAna,
        ]);

        const decide = async (choice: string, seenDecision: number | null) =>
          saved(
            await s.commands.decideRow(s.caller(), {
              importId: id,
              planRevision: 1,
              operationId: randomUUID(),
              row: 2,
              choice,
              seenDecision,
            }),
          );

        const added = await decide("add_as_new", null);
        await expect(view(id)).resolves.toMatchObject({
          confirm: undefined,
          cannotConfirm: {
            happened: "The same source ID is used for different people.",
          },
        });
        await expect(rowsIn(id, "new")).resolves.toMatchObject([
          { changes: undefined, decision: { choice: "add_as_new" } },
        ]);
        const left = await decide("leave_out", added.revision);
        await expect(rowsIn(id, "left_out")).resolves.toMatchObject([
          { changes: undefined, decision: { choice: "leave_out" } },
        ]);
        await expect(view(id)).resolves.toMatchObject({
          confirm: "Update 1 person",
        });
        await decide("use_match", left.revision);
        await expect(rowsIn(id, "fill_in")).resolves.toMatchObject([
          {
            decision: { choice: "use_match" },
            changes: [{ label: "No contact", result: "yes" }],
          },
          { changes: [{ label: "No mail", result: "yes" }] },
        ]);
        await expect(view(id)).resolves.toMatchObject({
          confirm: "Update 1 person",
        });
        await importPeople(id);
        expect(bindings.saved()).toHaveLength(1);
      });

      it.each([true, false])(
        "requires review before one source ID can add and update different people (new first %s)",
        async (newFirst) => {
          const { id, bindings, ana, importPeople } = await withSourceRows(
            newFirst ? [cy, restrictAna] : [restrictAna, cy],
          );

          const requests = await world.work.requests();
          const reviewed = await view(id);
          expect.soft(reviewed).toMatchObject({
            plan: { new: 1, updates: 1, rows: 2 },
            confirm: undefined,
            cannotConfirm: {
              happened: "The same source ID is used for different people.",
              nextStep:
                "Check the IDs in your file and correct the rows before starting this import.",
            },
          });
          expect(JSON.stringify([reviewed.cannotConfirm])).not.toContain("D-1");
          expect.soft(await confirm(id)).toEqual({
            outcome: "refused",
            code: "rows_need_fixing",
          });
          expect.soft((await view(id)).confirmed).toBe(false);
          expect.soft(await world.work.requests()).toEqual(requests);
          expect(bindings.saved()).toEqual([]);
          await s.handToColleague();
          s.answers.mayEdit = locking("donor");
          await expect(view(id)).resolves.toMatchObject({
            groups: reviewed.groups,
            confirm: "Add 1 person and update 1",
            cannotConfirm: undefined,
          });
          await importPeople(id, ["donor"]);
          expect(bindings.saved()).toEqual([]);
          expect([...s.crm.personOf(ana).restrictions]).toEqual(["no_mail"]);
          expect(s.asked).toHaveLength(1);
        },
      );

      it("withholds the cause of a source ID conflict when the update isn't visible", async () => {
        const { id, ana } = await withSourceRows([cy, restrictAna]);
        await s.handToColleague();
        people.hide("Ana");
        const reviewed = await view(id);
        expect.soft(reviewed).toMatchObject({
          confirm: undefined,
          cannotConfirm: {
            happened: "Some rows need fixing before this can start.",
          },
        });
        expect(JSON.stringify([reviewed.cannotConfirm])).not.toMatch(
          /D-1|source ID|Ana|match/u,
        );
        expect(JSON.stringify(reviewed)).not.toContain(ana);
        await expect(rowsIn(id, "fill_in")).resolves.toEqual([]);
        await expect(confirm(id)).resolves.toEqual({
          outcome: "refused",
          code: "rows_need_fixing",
        });
      });

      it("ignores a blocked update when checking a retained source ID", async () => {
        const { id, bindings, importPeople } = await withSourceRows([
          cy,
          { first_name: "Ana", donor: "D-1", employer: "North" },
        ]);

        s.answers.mayEdit = locking("employer");
        await expect(view(id)).resolves.toMatchObject({
          confirm: "Add 1 person",
          cannotConfirm: undefined,
        });
        await importPeople(id, ["employer"]);
        expect(bindings.saved().map(({ sourceId }) => sourceId)).toEqual([
          "D-1",
        ]);
        await expect(stored(id)).resolves.toMatchObject([
          [2, "added", null],
          [3, "not_filled_in", "fields_not_editable"],
        ]);
      });

      it("adds nobody under a source ID when a contact block of another row with it can't be saved", async () => {
        const { id, bindings, importPeople } = await withSourceRows([
          cy,
          restrictAna,
          { first_name: "Dan", donor: "D-2" },
        ]);

        s.answers.mayEdit = locking("no_mail");
        await expect(view(id)).resolves.toMatchObject({
          confirm: "Add 1 person",
          cannotConfirm: undefined,
        });
        await importPeople(id, ["no_mail"]);
        expect(bindings.saved().map(({ sourceId }) => sourceId)).toEqual([
          "D-2",
        ]);
        await expect(stored(id)).resolves.toMatchObject([
          [2, "not_added", "restriction_not_saved"],
          [3, "not_filled_in", "restriction_not_saved"],
          [4, "added", null],
        ]);
      });

      it.each(["Ana", "Bea"])(
        "distinguishes repeated updates to one person from conflicting targets (Ana and %s)",
        async (name) => {
          const { id, importPeople, bindings } = await withSourceRows([
            restrictAna,
            { first_name: name, donor: "D-1", no_contact: "yes" },
          ]);

          if (name === "Ana") {
            await expect(view(id)).resolves.toMatchObject({
              confirm: "Update 1 person",
            });
            await importPeople(id);
            expect(bindings.saved()).toHaveLength(1);

            return;
          }

          await expect(view(id)).resolves.toMatchObject({
            confirm: undefined,
            cannotConfirm: {
              happened: "The same source ID is used for different people.",
            },
          });
          await expect(confirm(id)).resolves.toEqual({
            outcome: "refused",
            code: "rows_need_fixing",
          });
        },
      );

      it("counts the unbound person once when the second row repeats an earlier ID", async () => {
        const { bindings, review, importPeople } = withDirectory();

        const { id } = await review(
          "Jane,Smith,jane@example.org,1001",
          "John,Brown,office@example.org,1001",
          "John,Smith,office@example.org,",
        );

        expect.soft(await view(id)).toMatchObject({
          plan: { new: 3, rows: 3 },
          confirm: "Add 2 people",
        });
        await importPeople(id);
        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "not_added", REPEAT],
          [4, "added", null],
        ]);
        expect(bindings.saved().map(({ sourceId }) => sourceId)).toEqual([
          "1001",
        ]);
        expect(new Set(s.people.values()).size).toBe(2);
      });

      it.each([
        ["", "\u00A0JOHN\t,Brown,OFFICE@example.org,", true, REPEAT],
        ["", "Jane,Brown,office@example.org,", false, "shared"],
        ["", "John,Brown,other@example.org,", false, null],
        ["", "John,Brown,,", false, null],
        ["", "John,Brown,office@example.org,1002", true, REPEAT],
        ["1001", "John,Brown,office@example.org,", true, REPEAT],
      ] as const)(
        "counts a repeat once and keeps two people with different names (%s, %s)",
        async (firstId, second, same, why) => {
          const { bindings, review, importPeople } = withDirectory();

          const { id } = await review(
            `John,Smith,office@example.org,${firstId}`,
            second,
          );

          if (why === "shared") {
            await keepAddress(id);
          }

          const { groups } = await view(id);
          await s.handToColleague();
          expect.soft(await view(id)).toMatchObject({
            groups,
            plan: { rows: 2, new: 2 },
            confirm: same ? "Add 1 person" : "Add 2 people",
          });
          await importPeople(id);
          expect(new Set(s.people.values()).size).toBe(same ? 1 : 2);
          expect(bindings.saved().map(({ sourceId }) => sourceId)).toEqual(
            firstId ? [firstId] : [],
          );
          await expect(stored(id)).resolves.toEqual([
            [2, "added", null],
            same ? [3, "not_added", why] : [3, "added", null],
          ]);
        },
      );

      it.each([
        [true, true],
        [false, true],
        [true, false],
        [false, false],
      ])(
        "reveals no hidden change after handoff (already tagged %s, another row %s)",
        async (tagged, another) => {
          people.know(
            "Ana",
            tagged ? { employer: "", tag: "Choir" } : { employer: "" },
          );

          const { id } = await plan([
            { first_name: "Ana", employer: "Northside", tag: "Choir" },
            ...(another ? [{ first_name: "Ben" }] : []),
          ]);

          const { groups } = await view(id);
          await s.handToColleague();
          people.hide("Ana");
          s.answers.mayEdit = locking("employer");
          const reviewed = await view(id);
          expect.soft(reviewed).toMatchObject({
            groups,
            plan: { rows: another ? 2 : 1, new: another ? 1 : 0, updates: 1 },
            notWritten: [{ field: "employer", happened: EMPLOYER }],
            confirm: another
              ? "Add or update people you can access"
              : undefined,
            confirmNote: undefined,
            cannotConfirm: another
              ? undefined
              : { happened: "There are no rows you can write." },
          });
          await expect(rowsIn(id, "fill_in")).resolves.toEqual([]);
          const result = await confirm(id, ["employer"]);

          if (another) {
            expect(result).toMatchObject({ started: true });
            await runConfirmed(result);
            expect(written()).toEqual([["first_name"]]);
            expect(s.crm.asked).toEqual([]);
          } else {
            expect(result).toEqual({
              outcome: "refused",
              code: "no_writable_rows",
            });
            await expect(view(id)).resolves.toMatchObject({ confirmed: false });
          }
        },
      );

      it("keeps an unseen match out even if the confirmer gains sight before the batch", async () => {
        people.know("Ana", { employer: "" });

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside" },
          { first_name: "Ben" },
        ]);

        await s.handToColleague();
        const { sight } = s.answers;
        s.answers.sight = () => ({ sight: "hidden" });
        const confirmed = await confirm(id);

        if (confirmed.outcome === "refused" || confirmed.job === undefined) {
          throw new Error("Confirm gave no job");
        }

        s.answers.sight = sight;
        await sendJob(confirmed.job, s.planBox.dispatcher);
        await goOn();

        expect(written()).toEqual([["first_name"]]);
        expect(s.crm.asked).toEqual([]);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "changed_since_check"],
          [3, "added", null],
        ]);
      });

      it.each([true, false])(
        "does not promise a lone household after omitting Person 2 (another row %s)",
        async (another) => {
          people.know("Ana");

          const { id } = await plan([
            { first_name: "Ana", household: "H1", second: "Bo" },
            ...(another ? [{ first_name: "Ben" }] : []),
          ]);

          const { groups } = await view(id);
          s.answers.mayEdit = locking("second");
          expect.soft(await view(id)).toMatchObject({
            groups,
            plan: { updates: 1, rows: another ? 2 : 1 },
            confirm: another ? "Add 1 person" : undefined,
            confirmNote: another
              ? "1 row won't be written, because you can't edit a field it needs."
              : undefined,
          });
          const [row] = await rowsIn(id, "fill_in");
          expect
            .soft(row?.notice)
            .toContain("This row won't be written: you can't edit Person 2.");
          expect
            .soft(row?.changes?.map(({ result, now }) => result === now))
            .toEqual([true, true]);

          if (!another) {
            await expect(confirm(id, ["second"])).resolves.toMatchObject({
              outcome: "refused",
              code: "nothing_editable",
            });

            return;
          }

          await run(id, ["second"]);
          expect(s.crm.asked).toEqual([]);
          await expect(stored(id)).resolves.toEqual([
            [2, "not_filled_in", "fields_not_editable"],
            [3, "added", null],
          ]);
        },
      );

      it("keeps a shared household ID when Person 2 is left out", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", household: "H1", second: "Bo" },
          { first_name: "Ben", household: "H1" },
        ]);

        s.answers.mayEdit = locking("second");
        await expect(view(id)).resolves.toMatchObject({
          confirm: "Add 1 person and update 1",
          confirmNote: undefined,
        });
        await run(id, ["second"]);
        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "added", null],
        ]);
        expect(
          s.crm.asked.filter(({ port }) => port === "addToHousehold"),
        ).toHaveLength(2);
      });

      it("does not promise a household for two rows of one person when Person 2 is left out", async () => {
        people.know("Ana");
        const ana = { first_name: "Ana", household: "H1", second: "Bo" };
        const { id } = await plan([ana, ana, { first_name: "Ben" }]);

        s.answers.mayEdit = locking("second");
        await expect(view(id)).resolves.toMatchObject({
          confirm: "Add 1 person",
          confirmNote:
            "2 rows won't be written, because you can't edit a field they need.",
        });
        await run(id, ["second"]);
        expect(s.crm.asked).toEqual([]);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "fields_not_editable"],
          [3, "not_filled_in", "fields_not_editable"],
          [4, "added", null],
        ]);
      });

      it("confirms nothing the page didn't show", async () => {
        const { id } = await plan(TWO);
        s.answers.mayEdit = locking("employer");

        for (const shown of [[], ["tag"], ["employer", "tag"]]) {
          await expect(confirm(id, shown)).resolves.toEqual({
            outcome: "refused",
            code: "changed_elsewhere",
          });
        }

        await expect(view(id)).resolves.toMatchObject({ confirmed: false });
      });

      it("can't start an import without a field every person needs", async () => {
        const { id } = await plan(TWO);
        s.answers.mayEdit = locking("first_name");

        await expect(view(id)).resolves.toMatchObject({
          confirm: undefined,
          cannotConfirm: {
            happened:
              "You can't edit First name, so you can't start this import.",
          },
        });
        const newRows = await rowsIn(id, "new");
        expect(newRows.length).toBeGreaterThan(0);

        for (const row of newRows) {
          expect(row.notice).toBe(
            "This row won't be written: you can't edit First name.",
          );
        }

        await expect(confirm(id, ["first_name"])).resolves.toEqual({
          outcome: "refused",
          code: "required_field_not_editable",
          present: { fields: ["First name"] },
        });
        await expect(view(id)).resolves.toMatchObject({ confirmed: false });
      });

      it("can't start an import of which they can edit no field", async () => {
        s.offer(FIELDS.map((field) => ({ ...field, required: false })));
        const { id } = await plan(TWO);
        s.answers.mayEdit = () => false;

        await expect(
          confirm(id, ["first_name", "employer", "tag"]),
        ).resolves.toMatchObject({ code: "nothing_editable" });
      });

      const MIXED: readonly Readonly<Record<string, string>>[] = [
        { first_name: "Ana", tag: "Choir" },
        { first_name: "Ben", employer: "Northside" },
        { first_name: "Cy", tag: "Choir", no_mail: "yes" },
        { first_name: "Di", employer: "Southside", tag: "Choir" },
      ];

      const LOCKED = ["employer", "no_mail"];

      const mixed = async () => {
        people.know("Ben", { employer: "" });
        people.know("Di", { employer: "" });

        return await plan(MIXED);
      };

      it("is told how many people the import can write, and that other rows stay out", async () => {
        const { id } = await mixed();
        const { groups } = await view(id);

        await expect(view(id)).resolves.toMatchObject({
          confirm: "Add 2 people and update 2",
          confirmNote: undefined,
        });

        s.answers.mayEdit = locking(...LOCKED);

        await expect(view(id)).resolves.toMatchObject({
          confirm: "Add 1 person and update 1",
          confirmNote:
            "2 rows won't be written, because you can't edit a field they need.",
          groups,
        });

        await run(id, LOCKED);

        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "not_filled_in", "fields_not_editable"],
          [4, "not_added", "restriction_not_saved"],
          [5, "filled_in", null],
        ]);
      });

      it("sees on each row what they can't write", async () => {
        const { id } = await mixed();
        s.answers.mayEdit = locking(...LOCKED);

        const found = [
          ...(await rowsIn(id, "new")),
          ...(await rowsIn(id, "fill_in")),
        ];

        expect(
          found.map(({ row, notice, changes }) => [
            row,
            notice,
            changes?.map(({ label, result, note }) => [label, result, note]),
          ]),
        ).toEqual([
          [2, undefined, undefined],
          [4, "This row won't be written: you can't edit No mail.", undefined],
          [
            3,
            "This row won't be written: you can't edit Employer.",
            [["Employer", "", EMPLOYER]],
          ],
          [
            5,
            undefined,
            [
              ["Employer", "", EMPLOYER],
              ["Tag", "Choir", undefined],
            ],
          ],
        ]);
      });

      it("can't start an import that would write no row, though they can edit some of its fields", async () => {
        people.know("Ben", { employer: "" });

        const { id } = await plan([
          { first_name: "Ben", employer: "Northside" },
          { first_name: "Cy", employer: "", no_mail: "yes" },
        ]);

        s.answers.mayEdit = locking(...LOCKED);

        await expect(view(id)).resolves.toMatchObject({
          confirm: undefined,
          confirmNote: undefined,
          cannotConfirm: {
            happened:
              "You can't edit Employer and No mail, so you can't start this import.",
          },
          notWritten: [{ field: "employer" }, { field: "no_mail" }],
        });
        await expect(confirm(id, LOCKED)).resolves.toMatchObject({
          outcome: "refused",
          code: "nothing_editable",
        });
        await expect(view(id)).resolves.toMatchObject({ confirmed: false });
      });

      it("promises no main phone when they can't edit which one is the main one", async () => {
        people.know("Ana", { phone: "555-0100" });

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", phone_first: "yes" },
        ]);

        const noteOf = async () =>
          (await rowsIn(id, "fill_in")).flatMap(({ changes }) =>
            (changes ?? []).map(({ note }) => note),
          );

        await expect(noteOf()).resolves.toEqual([ADDITION_WORDS.becomesMain]);
        s.answers.mayEdit = locking("phone_first");
        await expect(noteOf()).resolves.toEqual([ADDITION_WORDS.beside]);
      });

      it("compares only the rights missing at Confirm after another right ends", async () => {
        const { id, revision } = await plan(TWO);
        s.answers.mayEdit = locking("employer");
        const first = await confirm(id, ["employer"]);
        s.answers.mayEdit = locking("employer", "tag");
        await runConfirmed(first);

        const bothRights: unknown = expect.arrayContaining([
          expect.objectContaining({ field: "employer" }),
          expect.objectContaining({ field: "tag" }),
        ]);

        await expect(view(id)).resolves.toMatchObject({
          notWritten: bothRights,
        });

        await expect(
          pressConfirm(s, id, {
            expectedRevision: revision,
            notWritten: ["employer"],
          }),
        ).resolves.toMatchObject({ outcome: "existing", started: true });
        await expect(
          pressConfirm(s, id, {
            expectedRevision: revision,
            notWritten: ["tag", "employer"],
          }),
        ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
      });

      it("keeps a right that came back out of an import that was confirmed without it", async () => {
        const { id } = await plan(TWO);
        s.answers.mayEdit = locking("employer");
        const confirmed = await confirm(id, ["employer"]);
        s.answers.mayEdit = undefined;
        await runConfirmed(confirmed);

        expect(JSON.stringify(s.asked)).not.toContain("side");
      });
    });

    describe("a right that goes away while the import runs", () => {
      const MANY = [
        { first_name: "Ana", employer: "Northside", tag: "Choir" },
        { first_name: "Ben", employer: "", tag: "Choir" },
        { first_name: "Cy", employer: "Southside", tag: "Choir" },
        { first_name: "Di", employer: "Westside", tag: "Choir" },
      ];

      const endAfter = (people_: number, ...fields: readonly string[]) => {
        s.answers.mayEdit = (field) =>
          s.asked.length < people_ || !fields.includes(field);
      };

      it.each([
        ["in the next part", 1],
        ["in the same part", undefined],
      ])(
        "is written no more from the next row on, %s, and the import says from which row",
        async (_, rowsAtOnce) => {
          const { id } = await plan(MANY);
          endAfter(1, "employer");
          await run(id, [], rowsAtOnce);

          expect(
            s.asked.map(({ values }) => values.map(({ value }) => value)),
          ).toEqual([
            ["Ana", "Northside", "Choir"],
            ["Ben", "Choir"],
            ["Cy", "Choir"],
            ["Di", "Choir"],
          ]);
          await expect(view(id)).resolves.toMatchObject({
            status: { code: "done" },
            notWritten: [
              {
                field: "employer",
                happened:
                  "Not written from row 4 on: Employer. The person importing these rows couldn't edit this field.",
              },
            ],
          });
        },
      );

      it.each(["before", "after"] as const)(
        "saves the completed rows and lost right together when the connection fails %s commit",
        async (when) => {
          const { id } = await plan(MANY);
          endAfter(1, "employer");

          const broken: World["work"] = {
            ...world.work,
            rpc: async (name, args) =>
              name === "record_import_outcomes" ||
              name === "record_import_lost_fields"
                ? await failingOnce(world.work, name, when).rpc(name, args)
                : await world.work.rpc(name, args),
          };

          await expect(run(id, [], undefined, broken)).rejects.toThrow(/./u);
          expect(s.asked).toHaveLength(2);
          await expect(stored(id)).resolves.toEqual(
            when === "before"
              ? []
              : [
                  [2, "added", null],
                  [3, "added", null],
                ],
          );

          const missing = [
            {
              field: "employer",
              happened:
                "Not written from row 4 on: Employer. The person importing these rows couldn't edit this field.",
            },
          ];

          await expect.soft(view(id)).resolves.toMatchObject({
            notWritten: when === "before" ? [] : missing,
          });

          if (when === "after") {
            s.answers.mayEdit = () => true;
          }

          await doAgain();

          expect(JSON.stringify(s.asked)).not.toMatch(/Southside|Westside/u);
          await expect(view(id)).resolves.toMatchObject({
            status: { code: "done" },
            notWritten: missing,
          });
        },
      );

      it("stays away for the rest of the import when it comes back", async () => {
        const { id } = await plan(MANY);
        s.answers.mayEdit = (field) =>
          s.asked.length !== 2 || field !== "employer";
        await run(id, [], 1);

        expect(JSON.stringify(s.asked)).not.toMatch(/Southside|Westside/u);
      });

      it("adds nobody without a field every person needs, and says why", async () => {
        const { id } = await plan(MANY);
        endAfter(1, "first_name");
        await run(id, [], 1);

        expect(s.asked).toHaveLength(1);
        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "not_added", "fields_not_editable"],
          [4, "not_added", "fields_not_editable"],
          [5, "not_added", "fields_not_editable"],
        ]);
        await expect(wordsOf(id, "not_added")).resolves.toContain(
          "The person who confirmed this import can't edit the fields this row needs, so nothing was written.",
        );
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
          outcomes: { written: 1, notWritten: 3 },
        });
      });

      it("is asked for again before each write of one row", async () => {
        const ana = people.know("Ana");

        const { id } = await plan([
          {
            first_name: "Ana",
            tag: "Choir",
            household: "H1",
            no_mail: "yes",
            opted_in: "2021-04-01",
          },
          { first_name: "Ben", household: "H1" },
        ]);

        const ends = new Map([
          ["tag", 1],
          ["household", 3],
        ]);

        s.answers.mayEdit = (field) =>
          s.crm.asked.length < (ends.get(field) ?? Infinity);
        await run(id);

        expect(s.crm.asked.map(({ port }) => port)).toEqual([
          "restrictPerson",
          "keepOptInEvidence",
          "addToHousehold",
        ]);
        expect(s.crm.personOf(ana)).toMatchObject({ details: [] });
        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "added", null],
        ]);
      });

      it.each(["phone", "phone_2"])(
        "makes %s no main phone when the right to that mark ends just before the write",
        async (key) => {
          people.know("Ana", { phone: "555-0100" });
          s.offer([
            ...FIELDS,
            {
              key: "phone_2",
              label: "Phone 2",
              kind: "phone",
              partOf: "phone",
              cardinality: "multiple",
              required: false,
            },
          ]);

          const { file, columns } = csv([
            {
              first_name: "Ana",
              phone: "555-0199",
              phone_first: "yes",
              no_mail: "yes",
            },
          ]);

          const { id } = await checkRows(
            s,
            target(
              saved(
                await s.commands.confirmColumns(s.caller(), {
                  ...target(await toColumns(s, file, 1)),
                  columns: columns.map((column) =>
                    column.field === "phone"
                      ? { ...column, field: key, chosen: true }
                      : column,
                  ),
                }),
              ),
            ),
          );

          s.answers.mayEdit = (field) =>
            field !== "phone_first" || s.crm.asked.length < 1;
          await run(id);

          expect(s.crm.asked.map(({ port }) => port)).toEqual([
            "restrictPerson",
            "fillInPerson",
          ]);
          expect(s.crm.personOf(idOf("Ana")).details).toMatchObject([
            { field: "phone", values: ["555-0100"], isPrimary: true },
            { field: key, values: ["555-0199"], isPrimary: false },
          ]);
          await expect(view(id)).resolves.toMatchObject({
            notWritten: [{ field: "phone_first" }],
          });
        },
      );

      it("says nobody was left out who was written before the answer got lost", async () => {
        const { id } = await plan(MANY);

        const broken = failingOnce(
          world.work,
          "record_import_outcomes",
          "before",
        );

        await expect(run(id, [], undefined, broken)).rejects.toThrow(/./u);
        await expect(stored(id)).resolves.toEqual([]);

        s.answers.mayEdit = () => false;
        await doAgain();

        expect(s.asked).toHaveLength(4);
        await expect(
          world
            .outcomes(id)
            .then((rows) =>
              rows.map((row) => [row.outcome, row.added_record_id]),
            ),
        ).resolves.toEqual(
          [...s.people.values()].map((person) => ["added", person]),
        );
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "done" },
          notWritten: [],
        });
      });

      it("finds a person whose answer got lost, and leaves out the rows after", async () => {
        const { id } = await plan(MANY);
        const { addPerson } = s.owners;

        Object.assign(s.owners, {
          addPerson: async (person: Parameters<typeof addPerson>[0]) => {
            const answer = await addPerson(person);

            if (s.asked.length === 3) {
              throw new Error("The answer got lost");
            }

            return answer;
          },
        });

        await expect(run(id)).rejects.toThrow(/./u);
        s.answers.mayEdit = locking("first_name");
        await doAgain();

        expect(s.asked).toHaveLength(3);
        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "added", null],
          [4, "added", null],
          [5, "not_added", "fields_not_editable"],
        ]);
        await expect(view(id)).resolves.toMatchObject({
          notWritten: [
            {
              happened:
                "Not written from row 5 on: First name. The person importing these rows couldn't edit this field.",
            },
          ],
        });
      });

      it.each([
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ])(
        "recovers the owner answer after omission (reply lost %s, partial %s)",
        async (lost, partial) => {
          const ana = people.know("Ana", { employer: "" });

          const { id } = await plan([
            {
              first_name: "Ana",
              employer: "Northside",
              tag: "Choir",
              ...(partial && { email: "occupied@example.org" }),
            },
          ]);

          const confirmed = await confirm(id);

          if (confirmed.outcome === "refused" || confirmed.job === undefined) {
            throw new Error("Confirm gave no job");
          }

          await sendJob(confirmed.job, s.planBox.dispatcher);
          s.answers.mayEdit = locking("employer");

          if (partial) {
            s.crm.emails.set("occupied@example.org", randomUUID());
          }

          if (lost) {
            s.crm.hooks.after = () => {
              throw new Error("The answer got lost");
            };

            await expect(goOn()).rejects.toThrow(/./u);
            s.crm.hooks.after = undefined;
            await doAgain();
          } else {
            await goOn();
          }

          expect(s.crm.asked).toHaveLength(1);
          expect(s.crm.asked[0]).toMatchObject({
            request: { record: { id: ana } },
          });
          expect(s.crm.personOf(ana).details).toMatchObject([
            { field: "tag", values: ["Choir"] },
          ]);
          await expect(view(id)).resolves.toMatchObject({
            notWritten: [
              {
                field: "employer",
                happened:
                  "Not written from row 2 on: Employer. The person importing these rows couldn't edit this field.",
              },
            ],
          });
          await expect(stored(id)).resolves.toEqual([
            [2, "filled_in", partial ? "email_taken" : null],
          ]);
        },
      );

      it("finds what was filled in when the answer got lost, and fills it in once", async () => {
        const ana = people.know("Ana", { employer: "" });

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside", tag: "Choir" },
          { first_name: "New", employer: "Southside" },
        ]);

        s.crm.hooks.after = () => {
          throw new Error("The answer got lost");
        };

        await expect(run(id)).rejects.toThrow(/./u);

        const before = structuredClone(s.crm.personOf(ana));
        s.crm.hooks.after = undefined;
        s.answers.mayEdit = locking("employer", "tag");
        await doAgain();

        expect(s.crm.personOf(ana)).toEqual(before);
        expect(s.crm.asked).toHaveLength(1);
        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "added", null],
        ]);
      });

      it("decides nothing about a row while nobody knows if it was written", async () => {
        const { id } = await plan(MANY);
        endAfter(1, "first_name");
        s.answers.wrote = () => ({ outcome: "unknown" });

        await expect(run(id)).rejects.toThrow(/./u);
        expect(s.asked).toHaveLength(1);
        await expect(stored(id)).resolves.toEqual([[2, "added", null]]);
        await expect(view(id)).resolves.toMatchObject({
          status: { code: "importing" },
          notWritten: [],
        });

        s.answers.wrote = undefined;
        await doAgain();
        expect(s.asked).toHaveLength(1);
        await expect(stored(id)).resolves.toHaveLength(4);
      });

      it("keeps a lost field out of a row whose household or opt-in was written", async () => {
        const { id } = await plan([
          {
            first_name: "Ana",
            employer: "Northside",
            household: "H1",
            opted_in: "2021-04-01",
          },
          { first_name: "Ben", employer: "Southside", household: "H1" },
        ]);

        s.answers.mayEdit = (field) =>
          s.crm.asked.length === 0 || field !== "household";
        await run(id);

        expect(s.crm.asked.map(({ port }) => port)).toEqual([
          "keepOptInEvidence",
        ]);
        expect(s.asked).toHaveLength(2);
        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "added", null],
        ]);
      });

      it("says so when only a part of what a person asked for was saved", async () => {
        const ana = people.know("Ana");

        const { id } = await plan([
          {
            first_name: "Ana",
            tag: "Choir",
            no_mail: "yes",
            no_contact: "yes",
          },
        ]);

        s.answers.mayEdit = (field) =>
          s.crm.asked.length === 0 || field !== "no_contact";
        await run(id);

        expect([...s.crm.personOf(ana).restrictions]).toEqual(["no_mail"]);
        expect(s.crm.personOf(ana).details).toEqual([]);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "restriction_partly_saved"],
        ]);
      });

      it("writes nothing while nobody can say who may edit what", async () => {
        const { id } = await plan(MANY);

        Object.assign(s.owners, {
          mayEditFields: async (question: {
            readonly fields: readonly string[];
          }) =>
            await Promise.resolve(
              s.asked.length === 0 && question.fields.length === 0
                ? []
                : [true],
            ),
        });

        await expect(run(id)).rejects.toThrow(/./u);
        expect(s.asked).toEqual([]);
      });
    });

    describe("a person who is in Asym already", () => {
      it("gets the other fields of the row", async () => {
        const ana = people.know("Ana", { employer: "" });

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside", tag: "Choir" },
        ]);

        s.answers.mayEdit = locking("employer");
        const chunks: unknown[] = [];
        await run(id, ["employer"], undefined, {
          ...world.work,
          rpc: async (name, args) => {
            const reply = await world.work.rpc(name, args);

            if (name === "read_import_chunk") {
              chunks.push(reply);
            }

            return reply;
          },
        });

        expect(chunks[0]).toMatchObject({
          data: {
            rows: [
              {
                changes: [{ field: "tag" }],
                withheld_changes: ["employer"],
              },
            ],
          },
        });

        const { fields, details } = s.crm.personOf(ana);

        expect(fields.get("employer")?.value).toBe("");
        expect(details).toMatchObject([{ field: "tag", values: ["Choir"] }]);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      });

      it("is left as they are when no other field is left, and the row counts as not filled in", async () => {
        const ana = people.know("Ana", { employer: "" });

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside" },
          { first_name: "New", employer: "Southside" },
        ]);

        const before = structuredClone(s.crm.personOf(ana).details);
        s.answers.mayEdit = locking("employer");
        await run(id, ["employer"]);

        expect(s.crm.personOf(ana).details).toEqual(before);
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", "fields_not_editable"],
          [3, "added", null],
        ]);
      });
    });

    it("adds nobody whose file says not to contact them when that can't be saved", async () => {
      people.know("Ben", { tag: "Friends" });

      const { id } = await plan([
        { first_name: "Ana", tag: "Choir", no_mail: "yes" },
        { first_name: "Ben", tag: "Choir", no_mail: "yes" },
        { first_name: "Cy", tag: "Choir", no_mail: "no" },
      ]);

      s.answers.mayEdit = locking("no_mail");
      const [ben] = await rowsIn(id, "fill_in");
      expect(ben?.notice).toBe(
        "This row won't be written: you can't edit No mail.",
      );
      expect(ben?.changes?.find(({ label }) => label === "Tag")).toMatchObject({
        now: "Friends",
        result: "Friends",
        note: undefined,
      });
      await run(id, ["no_mail"]);

      await expect(stored(id)).resolves.toEqual([
        [2, "not_added", "restriction_not_saved"],
        [3, "not_filled_in", "restriction_not_saved"],
        [4, "added", null],
      ]);
      expect(written()).toEqual([["first_name", "tag"]]);
    });

    it.each([
      ["a no-break space", "\u00A0"],
      ["a tab", "\t"],
      ["a line break", "\r\n"],
      ["a wide space", "\u3000"],
      ["a mark at the start of a file", "\uFEFF"],
    ])(
      "reads the same yes, no and nothing beside %s as the check does",
      async (_, space) => {
        people.know("Ben");
        const cell = (value: string) => `"${space}${value}${space}"`;

        const { id } = await plan([
          { first_name: "Ana", tag: "Choir", no_mail: cell("Yes") },
          { first_name: "Ben", tag: "Choir", no_mail: cell("X") },
          { first_name: "Cy", tag: "Choir", no_mail: cell("no") },
          { first_name: "Di", tag: "Choir", no_mail: cell("") },
        ]);

        s.answers.mayEdit = locking("no_mail");
        await run(id, ["no_mail"]);

        await expect(stored(id)).resolves.toEqual([
          [2, "not_added", "restriction_not_saved"],
          [3, "not_filled_in", "restriction_not_saved"],
          [4, "added", null],
          [5, "added", null],
        ]);
      },
    );

    it("tells no log, trace or job a field name or a value", async () => {
      const { id } = await plan(TWO);
      s.answers.mayEdit = locking("employer");
      await run(id, ["employer"]);

      const kept = JSON.stringify([
        telemetry.emitted,
        await world.work.requests(),
      ]);

      expect(kept).toContain(id);
      expect(kept).not.toMatch(/Employer|employer|side|Choir/u);
    });

    it("refuses a list of fields that is no list", async () => {
      const { id } = await plan(TWO);

      await expect(
        s.commands.confirm(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: 1,
          expectedRevision: (await view(id)).revision,
          notWritten: "employer",
        }),
      ).resolves.toEqual({ outcome: "refused", code: "request_refused" });
    });
  });
}
