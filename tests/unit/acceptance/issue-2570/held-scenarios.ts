import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type {
  ImportOwners,
  RecordSight,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import type { RowsView } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { REVIEW_GROUPS } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import type { ReviewGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { deliver, drain, recover } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  confirmHeader,
  MATCHES,
  pressConfirm,
  readImport,
  readSentFile,
  readWith,
  saved,
  sendFile,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
  upload,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import {
  fileOf,
  KINDS,
  knownPeople,
  NOW_VALUE,
  personName,
  recordIdOf,
} from "../issue-2561/people";
import type { KindName } from "../issue-2561/people";
import { boundSources } from "../issue-2569/people";

const HELD_WORDS =
  "Held for review: someone who can see the matching records will review these rows. Nothing has changed for them.";

const CHUNK_ROWS = 100;
const LAST_ATTEMPT = 4;

type People = ReturnType<typeof knownPeople>;

type Mark = (people: People, name: string) => void;

interface Protection {
  readonly name: string;
  readonly mark: Mark;
  readonly hidesPerson: boolean;
}

const HIDDEN: Protection = {
  name: "the preparer may not see the person",
  mark: (people, name) => {
    people.hide(name);
  },
  hidesPerson: true,
};

const ELSEWHERE: Protection = {
  name: "the person is in another region",
  mark: (people, name) => {
    people.hide(name, { sight: "alias", alias: "Protected 7" });
  },
  hidesPerson: true,
};

const STAFF: Protection = {
  name: "the person is a member of staff",
  mark: (people, name) => {
    people.joinStaff(name);
  },
  hidesPerson: false,
};

const DECEASED: Protection = {
  name: "the person is marked deceased",
  mark: (people, name) => {
    people.markDeceased(name);
  },
  hidesPerson: false,
};

const MARKS = [HIDDEN, ELSEWHERE, STAFF, DECEASED].map(({ mark }) => mark);

const HOLDS = [
  [HIDDEN],
  [ELSEWHERE],
  [STAFF],
  [DECEASED],
  [HIDDEN, STAFF],
  [HIDDEN, DECEASED],
  [ELSEWHERE, STAFF],
  [ELSEWHERE, DECEASED],
  [STAFF, DECEASED],
  [HIDDEN, STAFF, DECEASED],
  [ELSEWHERE, STAFF, DECEASED],
].map((protections): [string, readonly Mark[], number] => [
  protections.map(({ name }) => name).join(" and "),
  protections.map(({ mark }) => mark),
  protections.some(({ hidesPerson }) => hidesPerson) ? 1 : 0,
]);

const MATCHED_KINDS = [
  ["a certain match by details", "Filled"],
  ["a certain match by source ID", "Same"],
  ["a match with a kept value", "Edited"],
  ["an uncertain match", "Mailbox"],
  ["a match with an email in use", "Taken"],
  ["a match whose values the owner refuses", "Wrong"],
] as const satisfies readonly (readonly [string, KindName])[];

const claimedOwners = z.custom<Partial<ImportOwners>>();

const nothing = () => undefined;

const many = (kind: KindName, count: number) =>
  Array.from({ length: count }, () => kind);

const nextEvent = ({ planBox }: Stage) => {
  const event = planBox.events.shift();

  if (event === undefined) {
    throw new Error("No event was sent");
  }

  return event;
};

export function describeHeldRows(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const mapped = async (kinds: readonly KindName[]) => {
      const s = stage(world);
      const people = knownPeople(s);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(await toColumns(s, fileOf(kinds), 1)),
          columns: MATCHES,
        }),
      );

      return { s, people, confirmed, id: confirmed.id };
    };

    const checked = async (
      kinds: readonly KindName[],
      arrange: (people: People) => void = nothing,
    ) => {
      const { s, people, confirmed, id } = await mapped(kinds);
      arrange(people);
      await checkRows(s, target(confirmed));

      return { s, people, id };
    };

    const checkAgain = async (s: Stage, id: string) =>
      await checkRows(s, target(await readImport(s, id)));

    const view = async (s: Stage, id: string) => {
      const answer = await s.queries.readImport(s.caller(), id);

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      return answer;
    };

    const pageOf = async (
      s: Stage,
      importId: string,
      group: ReviewGroup,
      planRevision = 1,
    ): Promise<RowsView> => {
      const answer = await s.queries.readRows(s.caller(), {
        importId,
        planRevision,
        group,
      });

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      return answer;
    };

    const everyPage = async (s: Stage, id: string, planRevision = 1) => {
      const pages: RowsView[] = [];

      for (const group of REVIEW_GROUPS) {
        pages.push(await pageOf(s, id, group, planRevision));
      }

      return pages;
    };

    const heldNumbers = async (s: Stage, id: string, planRevision = 1) => {
      const { rows } = await pageOf(s, id, "held", planRevision);

      return rows.map(({ row }) => row);
    };

    const runImport = async (s: Stage, id: string, planRevision = 1) => {
      const confirmed = await pressConfirm(s, id, { planRevision });

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("The import did not start");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);
      await drain(
        world.work,
        createPeopleImportJob({
          owners: s.owners,
          access: s.ports.access,
          registry: REGISTRY,
        }),
        s.planBox,
      );
    };

    const jobWith = (
      s: Stage,
      changed: Partial<ImportOwners>,
      telemetry?: ReturnType<typeof recordedTelemetry>,
    ) =>
      createImportPlanJob({
        owners: { ...s.owners, ...changed },
        match: s.match,
        access: s.ports.access,
        registry: REGISTRY,
        ...(telemetry && { telemetry: telemetry.ports }),
      });

    describe("which rows are held", () => {
      describe.each(MATCHED_KINDS)("%s", (_, kind) => {
        it.each(HOLDS)("is held when %s", async (__, marks, attempts) => {
          const { s, id } = await checked([kind, "Fresh"], (people) => {
            for (const mark of marks) {
              mark(people, personName(kind, 2));
            }
          });

          await expect(heldNumbers(s, id)).resolves.toEqual([2]);
          await expect(readImport(s, id)).resolves.toMatchObject({
            plan: { new: 1, groups: { held: 1 } },
          });
          expect(s.reported).toHaveLength(attempts);
        });

        it("is not held when nothing protects the person", async () => {
          const { s, id } = await checked([kind]);

          await expect(heldNumbers(s, id)).resolves.toEqual([]);
          await expect(pageOf(s, id, KINDS[kind].group)).resolves.toMatchObject(
            { rows: [{ row: 2 }] },
          );
          expect(s.reported).toEqual([]);
        });
      });

      describe.each([
        ["several_people", STAFF, HIDDEN],
        ["shared_mailbox", DECEASED, ELSEWHERE],
      ] as const)("when a row fits %s", (found, visible, unseen) => {
        it.each(["first", "last"])(
          "holds for the unseen person when the visible protected person comes %s",
          async (order) => {
            const s = stage(world, undefined, boundSources());
            const people = knownPeople(s);
            visible.mark(people, "Visible");
            unseen.mark(people, "Unseen");

            const seen = {
              id: recordIdOf("Visible"),
              revision: "r1",
              firstName: "agrees",
            } as const;

            const hidden = {
              id: recordIdOf("Unseen"),
              revision: "r2",
              firstName: "agrees",
            } as const;

            s.answers.find = () => ({
              found,
              records: order === "first" ? [seen, hidden] : [hidden, seen],
            });

            const { id } = await toReview(s, fileOf(["Mailbox"]), 1);

            await expect(world.heldRows(id)).resolves.toMatchObject([
              { row_number: 2, record_id: hidden.id, record_revision: "r2" },
            ]);
            expect(s.reported).toMatchObject([{ row: 2, recordId: hidden.id }]);
            expect(s.validated).toEqual([]);
          },
        );
      });

      it("leaves a match that names no record with the person who decides", async () => {
        const { s, id } = await checked(["Loose"]);

        await expect(heldNumbers(s, id)).resolves.toEqual([]);
        await expect(pageOf(s, id, "needs_decision")).resolves.toMatchObject({
          rows: [{ row: 2, reason: { code: "uncertain_match" } }],
        });
        await expect(world.heldRows(id)).resolves.toEqual([]);
      });

      it("asks no owner to validate a held row, and does ask for the others", async () => {
        const { s } = await checked(
          ["Filled", "Mailbox", "Same", "Mailbox", "Fresh"],
          (people) => {
            people.hide("Filled2x");
            people.joinStaff("Mailbox3x");
          },
        );

        expect(
          s.validated
            .map(({ row }) => row)
            .toSorted((one, other) => one - other),
        ).toEqual([4, 5, 5, 6]);
      });

      it("asks every owner the same questions, whether a row ends up held or not", async () => {
        const asked = async (arrange: (people: People) => void) => {
          const { s, people, confirmed } = await mapped([
            "Filled",
            "Mailbox",
            "Fresh",
          ]);

          arrange(people);
          const questions: unknown[] = [];

          const job = jobWith(s, {
            sightOf: async (viewer, ids) => {
              questions.push(["sight", ids]);

              return await s.owners.sightOf(viewer, ids);
            },
            staffAmong: async (question) => {
              questions.push(["staff", question.recordIds]);

              return await s.owners.staffAmong(question);
            },
            deceasedAmong: async (question) => {
              questions.push(["deceased", question.recordIds]);

              return await s.owners.deceasedAmong(question);
            },
            auditRestrictedMatches: async (matches) => {
              questions.push("audit");

              return await s.owners.auditRestrictedMatches(matches);
            },
          });

          await startCheck(s, target(confirmed));
          await drain(world.work, job, s.planBox);

          return questions;
        };

        const ids = [recordIdOf("Filled2x"), recordIdOf("Mailbox3x")];
        const free = await asked(nothing);

        expect(free).toEqual([
          ["sight", ids],
          ["staff", ids],
          ["deceased", ids],
          "audit",
        ]);

        for (const mark of MARKS) {
          await expect(
            asked((people) => {
              mark(people, "Filled2x");
            }),
          ).resolves.toEqual(free);
        }
      });
    });

    describe("what a held row says", () => {
      const FOUR: readonly KindName[] = [
        "Filled",
        "Edited",
        "Mailbox",
        "Taken",
      ];

      const holdAll = (people: People) => {
        for (const [index, mark] of MARKS.entries()) {
          mark(people, personName(FOUR[index] ?? "Fresh", index + 2));
        }
      };

      it("reads the same for each, whatever protects the person", async () => {
        const { s, id } = await checked(FOUR, holdAll);
        const page = await pageOf(s, id, "held");

        expect(page).toEqual({
          outcome: "found",
          nextAfterRow: undefined,
          notOpen: undefined,
          reasons: undefined,
          seesCells: true,
          rows: FOUR.map((kind, index) => {
            const name = personName(kind, index + 2);

            return {
              row: index + 2,
              group: "held",
              cells: [
                { column: 1, label: "First name", value: name },
                { column: 2, label: "Last name", value: "Reyes" },
                {
                  column: 3,
                  label: "Email",
                  value: `${name.toLowerCase()}@file.example.org`,
                },
              ],
              problems: [],
              notice: HELD_WORDS,
            };
          }),
        });

        s.take("imports.prepare");

        const { rows } = await pageOf(s, id, "held");

        expect(rows).toEqual(
          FOUR.map((_, index) => ({
            row: index + 2,
            group: "held",
            problems: [],
            notice: HELD_WORDS,
          })),
        );
      });

      it("says nothing of the kind about a row that is not held", async () => {
        const { s, id } = await checked(["Filled", "Mailbox", "Fresh"]);
        const pages = await everyPage(s, id);

        expect(
          pages.flatMap(({ rows }) => rows.map(({ notice }) => notice)),
        ).toEqual([undefined, undefined, undefined]);
      });

      it("shows nothing Asym knows, also to somebody who may see the person", async () => {
        const { s, people, id } = await checked(FOUR, holdAll);

        const known = FOUR.flatMap((kind, index) => {
          const recordId = recordIdOf(personName(kind, index + 2));

          return [recordId, recordId.slice(0, 8)];
        });

        for (const [index, kind] of FOUR.entries()) {
          people.show(personName(kind, index + 2));
        }

        const shown = JSON.stringify([
          await view(s, id),
          await everyPage(s, id),
          await s.queries.readOutcomes(s.caller(), {
            importId: id,
            outcome: "added",
          }),
        ]);

        expect(shown).toContain(HELD_WORDS);

        for (const fact of [
          ...known,
          NOW_VALUE,
          "Protected",
          "shared_mailbox",
          "email_in_use",
          "staff",
          "deceased",
        ]) {
          expect(shown, fact).not.toContain(fact);
        }
      });

      it("takes no decision", async () => {
        const { s, id } = await checked(["Mailbox"], (people) => {
          people.hide("Mailbox2x");
        });

        const before = await world.recorded();

        const decided = await s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: 1,
          row: 2,
          choice: "add_as_new",
          seenDecision: null,
        });

        expect(decided.outcome).toBe("refused");
        expect(JSON.stringify(decided)).not.toMatch(/protect|staff|deceased/i);
        await expect(world.recorded()).resolves.toEqual(before);
      });

      it("leaves no trace of the person in a request, log, trace, error or job answer", async () => {
        const telemetry = recordedTelemetry();
        const { s, people, confirmed, id } = await mapped([...FOUR, "Fresh"]);
        holdAll(people);

        const job = jobWith(s, {}, telemetry);
        await startCheck(s, target(confirmed));
        const sent = structuredClone(s.planBox.events);
        const thrown: string[] = [];

        s.answers.audit = (matches) => {
          throw new Error(`${JSON.stringify(matches)} can't be counted`);
        };

        try {
          await drain(world.work, job, s.planBox);
        } catch (error) {
          thrown.push(
            error instanceof Error
              ? `${error.message}${error.stack}${String(error.cause)}`
              : String(error),
          );
        }

        expect(thrown).toHaveLength(1);
        s.answers.audit = undefined;
        await world.work.expireLeases();
        await recover(world.work, s.planBox);
        sent.push(...structuredClone(s.planBox.events));
        const answers = await drain(world.work, job, s.planBox);

        await expect(heldNumbers(s, id)).resolves.toEqual([2, 3, 4, 5]);

        const captured = JSON.stringify([
          sent,
          answers,
          thrown,
          telemetry.emitted,
          await world.work.requests(),
          await world.work.leases(),
        ]);

        expect(captured).toContain(id);

        for (const word of [
          ...FOUR.map((kind, index) => recordIdOf(personName(kind, index + 2))),
          "Reyes",
          "Protected",
          "deceased",
          "restricted",
          '"held"',
        ]) {
          expect(captured, word).not.toContain(word);
        }
      });
    });

    describe("the record of a held row", () => {
      it("keeps the record, its revision, the plan, the row and who prepared it", async () => {
        const { s, id } = await checked(
          ["Fresh", "Filled", "Mailbox"],
          (people) => {
            people.hide("Filled3x");
            people.changeRecord("Mailbox4x");
            people.joinStaff("Mailbox4x");
          },
        );

        const common = {
          plan_revision: 1,
          state: "held",
          prepared_by: world.personOf(s.caller().subject.tenantId),
        };

        await expect(world.heldRows(id)).resolves.toEqual([
          {
            ...common,
            row_number: 3,
            record_id: recordIdOf("Filled3x"),
            record_revision: "r1",
          },
          {
            ...common,
            row_number: 4,
            record_id: recordIdOf("Mailbox4x"),
            record_revision: "r2",
          },
        ]);
      });
    });

    describe("Confirm", () => {
      it.each([
        ["the person who may not see the record", nothing],
        [
          "somebody who may see the record by now",
          (people: People) => {
            people.show("Filled2x");
            people.show("Mailbox3x");
          },
        ],
      ])("writes the rest and no held row for %s", async (_, clear) => {
        const { s, people, id } = await checked(
          ["Filled", "Mailbox", "Fresh", "Edited"],
          (known) => {
            known.hide("Filled2x");
            known.hide("Mailbox3x");
            known.joinStaff("Edited5x");
          },
        );

        clear(people);

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 1 person",
        });
        await runImport(s, id);

        expect(s.asked.map(({ origin }) => origin.row)).toEqual([4]);
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { row_number: 4, outcome: "added" },
        ]);
        await expect(view(s, id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
          outcomes: { written: 1, notWritten: 0 },
          groups: expect.arrayContaining([
            { group: "held", label: "Held for review", rows: 3 },
          ]) as unknown,
        });
        await expect(heldNumbers(s, id)).resolves.toEqual([2, 3, 5]);
        expect((await world.heldRows(id)).map(({ state }) => state)).toEqual([
          "held",
          "held",
          "held",
        ]);
      });

      it("writes no held row when a colleague who may see the record confirms", async () => {
        const { s, people, id } = await checked(
          ["Filled", "Fresh"],
          (known) => {
            known.hide("Filled2x");
          },
        );

        await s.handToColleague();
        people.show("Filled2x");
        await runImport(s, id);

        expect(s.asked.map(({ origin }) => origin.row)).toEqual([3]);
      });

      it("has nothing to add when every row is held", async () => {
        const { s, id } = await checked(["Filled"], (people) => {
          people.hide("Filled2x");
        });

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: undefined,
        });
        await expect(runImport(s, id)).rejects.toThrow("did not start");
      });
    });

    describe("counts", () => {
      it("stay the same for everyone, while Confirm depends on access to the update and ignores held matches", async () => {
        const kinds: readonly KindName[] = [
          "Filled",
          "Mailbox",
          "Edited",
          "Same",
          "Gone",
          "Fresh",
          "Filled",
        ];

        const { s, people, id } = await checked(kinds, (known) => {
          known.hide("Filled2x");
          known.hide("Mailbox3x");
          known.joinStaff("Edited4x");
        });

        const summary = async () => {
          const current = await view(s, id);

          expect(
            current.groups.reduce((total, { rows }) => total + rows, 0),
          ).toBe(kinds.length);

          return { ...current, held: await pageOf(s, id, "held") };
        };

        const bySight = async () => {
          const held = ["Filled2x", "Mailbox3x", "Edited4x"];

          for (const name of [...held, "Same5x", "Filled8x"]) {
            people.show(name);
          }

          const visible = await summary();
          expect(
            visible.held.rows.map(({ row, notice, match }) => [
              row,
              notice,
              match,
            ]),
          ).toEqual([
            [2, HELD_WORDS, undefined],
            [3, HELD_WORDS, undefined],
            [4, HELD_WORDS, undefined],
          ]);

          people.hide("Filled8x");
          const hidden = await summary();
          people.show("Filled8x");

          for (const name of held) {
            people.hide(name);
          }

          await expect(summary()).resolves.toEqual(visible);
          people.hide("Same5x");
          await expect(summary()).resolves.toEqual(visible);
          people.hide("Filled8x");
          await expect(summary()).resolves.toEqual(hidden);

          return { visible, hidden };
        };

        await expect(pageOf(s, id, "fill_in")).resolves.toMatchObject({
          rows: [{ row: 8, changes: [{ now: NOW_VALUE }] }],
        });
        const before = await bySight();
        expect(before.visible).toMatchObject({
          plan: { rows: 7, new: 1, updates: 1, groups: { held: 3 } },
          confirm: "Add 1 person and update 1",
          confirmNote: undefined,
          cannotConfirm: undefined,
        });
        expect(before.hidden).toEqual({
          ...before.visible,
          confirm: "Add or update people you can access",
        });
        await expect(pageOf(s, id, "fill_in")).resolves.toMatchObject({
          rows: [],
        });

        await runImport(s, id);

        const after = await bySight();
        expect(after.visible).toMatchObject({
          plan: { groups: { held: 3 } },
          outcomes: { written: 1, notWritten: 0, filledIn: 0, notFilledIn: 1 },
          confirm: undefined,
        });
        expect(after.hidden).toEqual(after.visible);
      });
    });

    describe("the restricted-access entry", () => {
      it("counts each match the preparer may not see once, with identifiers only", async () => {
        const { s, id } = await checked(
          ["Filled", "Mailbox", "Same", "Edited", "Fresh", "Loose"],
          (people) => {
            people.hide("Filled2x");
            people.hide("Mailbox3x", { sight: "alias", alias: "Protected 7" });
            people.joinStaff("Same4x");
            people.markDeceased("Edited5x");
          },
        );

        const { file } = await readImport(s, id);
        const person = world.personOf(world.A);

        const entry = (row: number, name: string) => ({
          identity: `${id}/${person}/${file?.id}/2/catalog-1/policy-1/${row}/${recordIdOf(name)}`,
          fileId: file?.id,
          mappingVersion: 2,
          tenantId: world.A,
          actorId: person,
          importId: id,
          row,
          recordId: recordIdOf(name),
        });

        expect(s.reported).toEqual([
          entry(2, "Filled2x"),
          entry(3, "Mailbox3x"),
        ]);
      });

      it("counts once when the part is repeated after a crash between the entry and the store", async () => {
        const { s, people, confirmed, id } = await mapped([
          "Filled",
          "Mailbox",
          "Fresh",
        ]);

        people.hide("Filled2x");
        people.hide("Mailbox3x");
        await startCheck(s, target(confirmed));
        await deliver(world.work, s.planJob, s.planBox, nextEvent(s));

        const crashing: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "record_import_plan_rows") {
              throw new Error("The process ended");
            }

            return await world.work.rpc(name, args);
          },
        };

        await expect(
          deliver(crashing, s.planJob, s.planBox, nextEvent(s)),
        ).rejects.toThrow("unexpected_failure");
        expect(s.reported).toHaveLength(2);
        await expect(world.heldRows(id)).resolves.toEqual([]);

        await world.work.expireLeases();
        await recover(world.work, s.planBox);
        await drain(world.work, s.planJob, s.planBox);

        expect(s.reported).toHaveLength(4);
        expect(s.counted.size).toBe(2);
        await expect(heldNumbers(s, id)).resolves.toEqual([2, 3]);
        await expect(world.heldRows(id)).resolves.toHaveLength(2);
      });

      it("counts once when the same file is checked again", async () => {
        const { s, id } = await checked(["Filled"], (people) => {
          people.hide("Filled2x");
        });

        await checkAgain(s, id);

        expect(s.reported).toHaveLength(2);
        expect(s.counted.size).toBe(1);
      });

      const again = async (
        s: Stage,
        id: string,
        content: string | undefined,
        columns: Json[] = MATCHES,
      ) => {
        const before = await readImport(s, id);

        const mapping =
          content === undefined
            ? before
            : saved(
                await confirmHeader(
                  s,
                  saved(await upload(s, before, content)),
                  1,
                ),
              );

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(mapping),
            columns,
          }),
        );

        await checkRows(s, target(confirmed));
      };

      const oneHeld = async () =>
        await checked(["Filled"], (people) => {
          people.hide("Filled2x");
        });

      const sameRowAndRecord = [
        { row: 2, recordId: recordIdOf("Filled2x") },
        { row: 2, recordId: recordIdOf("Filled2x") },
      ];

      it("counts again when another file is checked in the same import", async () => {
        const { s, id } = await oneHeld();

        await again(
          s,
          id,
          fileOf(["Filled"]).replace("filled2x@", "another2x@"),
        );

        expect(s.reported).toMatchObject(sameRowAndRecord);
        expect(s.counted.size).toBe(2);
      });

      it("counts again after a read with another separator, like after another file", async () => {
        const { s, id } = await oneHeld();

        for (const separator of [";", ","]) {
          saved(await readWith(s, await readImport(s, id), separator));
        }

        const columns = await confirmHeader(s, await readImport(s, id), 1);

        await checkRows(
          s,
          target(
            saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(saved(columns)),
                columns: MATCHES,
              }),
            ),
          ),
        );

        expect(s.reported).toMatchObject(sameRowAndRecord);
        expect(s.counted.size).toBe(2);
        await expect(heldNumbers(s, id, 2)).resolves.toEqual([2]);
        await expect(world.heldRows(id)).resolves.toMatchObject([
          { plan_revision: 1, state: "held" },
          { plan_revision: 2, state: "held" },
        ]);
      });

      it("asks about the file it holds, also when its upload is repeated with other bytes", async () => {
        const { s, id } = await oneHeld();
        const sent = target(await readImport(s, id));
        const first = fileOf(["Filled"]).replace("filled2x@", "another2x@");

        const send = async (content: string) => {
          const uploaded = await sendFile(s, sent, content);
          await readSentFile(s, uploaded);

          return saved(uploaded);
        };

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(saved(await confirmHeader(s, await send(first), 1))),
            columns: MATCHES,
          }),
        );

        await checkRows(s, target(confirmed));
        await send(first.replace("another2x@", "a.third2x@"));
        await checkAgain(s, id);

        const emails = s.matched.flatMap(({ values }) =>
          values.flatMap(({ field, value }) =>
            field === "email" ? [value.split("@")[0]] : [],
          ),
        );

        expect(emails).toEqual(["filled2x", "another2x", "another2x"]);
        expect(s.counted.size).toBe(2);
      });

      it("counts again when the columns are matched differently", async () => {
        const { s, id } = await oneHeld();

        await again(
          s,
          id,
          undefined,
          MATCHES.map((match) =>
            match.field === "email"
              ? { ...match, field: null, reason: "not_needed" }
              : match,
          ),
        );

        expect(s.reported).toMatchObject(sameRowAndRecord);
        expect(s.counted.size).toBe(2);
      });

      it("charges the second person too when the record is hidden from both", async () => {
        const { s, id } = await oneHeld();
        const first = world.personOf(world.A);

        await s.handToColleague();
        await checkAgain(s, id);

        const second = world.personOf(world.A);

        expect(second).not.toBe(first);
        expect(s.reported).toMatchObject(sameRowAndRecord);
        expect([...s.counted.values()].map(({ actorId }) => actorId)).toEqual([
          first,
          second,
        ]);
      });

      it.each([
        ["the fields people have", "changeCatalog"],
        ["the rules for those fields", "changePolicy"],
      ] as const)("counts again when %s changed", async (_, change) => {
        const { s, id } = await oneHeld();

        s[change]();
        await checkAgain(s, id);

        expect(s.reported).toMatchObject(sameRowAndRecord);
        expect(s.counted.size).toBe(2);
      });

      it("names the same file and columns in every part of a check", async () => {
        const { s, id } = await checked(
          ["Filled", ...many("Fresh", CHUNK_ROWS), "Filled"],
          (people) => {
            people.hide("Filled2x");
            people.hide(`Filled${CHUNK_ROWS + 3}x`);
          },
        );

        const { file } = await readImport(s, id);

        expect(
          s.reported.map(({ row, fileId, mappingVersion }) => [
            row,
            fileId,
            mappingVersion,
          ]),
        ).toEqual([
          [2, file?.id, 2],
          [CHUNK_ROWS + 3, file?.id, 2],
        ]);
      });

      it.each([
        ["the count of restricted matches", "auditRestrictedMatches"],
        ["the staff answer", "staffAmong"],
        ["the deceased answer", "deceasedAmong"],
        ["the sight of the preparer", "sightOf"],
      ] as const)(
        "stores no row of the part while %s can't be had, up to the last try",
        async (_, port) => {
          const { s, people, confirmed, id } = await mapped([
            ...many("Fresh", CHUNK_ROWS),
            "Filled",
            "Fresh",
          ]);

          people.hide(`Filled${CHUNK_ROWS + 2}x`);
          await startCheck(s, target(confirmed));

          await deliver(world.work, s.planJob, s.planBox, nextEvent(s));
          await deliver(world.work, s.planJob, s.planBox, nextEvent(s));

          const down = jobWith(s, {
            [port]: async () => {
              await Promise.resolve();

              throw new Error("The owner is down");
            },
          });

          const event = nextEvent(s);
          const before = await world.recorded();

          await expect(
            deliver(world.work, down, s.planBox, event),
          ).rejects.toThrow("unexpected_failure");
          await world.work.expireLeases();
          await expect(
            deliver(world.work, down, s.planBox, event, LAST_ATTEMPT),
          ).rejects.toThrow("unexpected_failure");

          await expect(world.recorded()).resolves.toEqual(before);
          await expect(world.heldRows(id)).resolves.toEqual([]);
          await expect(view(s, id)).resolves.toMatchObject({
            plan: undefined,
            confirm: undefined,
          });
        },
      );

      it.each<
        [string, Partial<Record<keyof ImportOwners, () => Promise<Json>>>]
      >([
        [
          "too few staff answers",
          { staffAmong: async () => await Promise.resolve([]) },
        ],
        [
          "too few deceased answers",
          { deceasedAmong: async () => await Promise.resolve([]) },
        ],
        [
          "a staff answer that is neither yes nor no",
          { staffAmong: async () => await Promise.resolve(["unknown"]) },
        ],
        [
          "a deceased answer that is neither yes nor no",
          { deceasedAmong: async () => await Promise.resolve([null]) },
        ],
        ["too few sights", { sightOf: async () => await Promise.resolve([]) }],
        [
          "no word on an entry",
          { auditRestrictedMatches: async () => await Promise.resolve([]) },
        ],
        [
          "an entry that was not accepted",
          {
            auditRestrictedMatches: async () =>
              await Promise.resolve(["refused"]),
          },
        ],
      ])("does not go on with %s", async (_, answers) => {
        const { s, people, confirmed, id } = await mapped(["Filled"]);
        people.hide("Filled2x");
        await startCheck(s, target(confirmed));

        await expect(
          drain(
            world.work,
            jobWith(s, claimedOwners.parse(answers)),
            s.planBox,
          ),
        ).rejects.toThrow(/^(?:unexpected_failure|request_refused)$/);
        await expect(world.heldRows(id)).resolves.toEqual([]);
      });
    });

    describe("a new check", () => {
      const seenOnlyBy =
        (allowed: () => string) =>
        (recordId: string, viewer: string): RecordSight =>
          viewer === allowed()
            ? {
                sight: "seen",
                label: `Person ${recordId.slice(0, 8)}`,
                now: [],
              }
            : { sight: "hidden" };

      it("asks with the sight of the person who starts it: a held row gets free", async () => {
        const { s, confirmed, id } = await mapped(["Filled", "Fresh"]);
        const first = world.personOf(world.A);
        let cleared = "";
        s.answers.sight = seenOnlyBy(() => cleared);

        await checkRows(s, target(confirmed));
        await expect(heldNumbers(s, id)).resolves.toEqual([2]);

        await s.handToColleague();
        cleared = world.personOf(world.A);
        expect(cleared).not.toBe(first);
        await checkAgain(s, id);

        await expect(heldNumbers(s, id, 2)).resolves.toEqual([]);
        await expect(pageOf(s, id, "fill_in", 2)).resolves.toMatchObject({
          rows: [{ row: 2 }],
        });
        expect(s.reported.map(({ actorId }) => actorId)).toEqual([first]);
        await expect(world.heldRows(id)).resolves.toMatchObject([
          { plan_revision: 1, state: "held", prepared_by: first },
        ]);
      });

      it("holds a row that was free when a colleague may not see the person", async () => {
        const { s, confirmed, id } = await mapped(["Filled", "Fresh"]);
        const first = world.personOf(world.A);
        s.answers.sight = seenOnlyBy(() => first);

        await checkRows(s, target(confirmed));
        await expect(heldNumbers(s, id)).resolves.toEqual([]);

        await s.handToColleague();
        const colleague = world.personOf(world.A);
        await checkAgain(s, id);

        await expect(heldNumbers(s, id, 2)).resolves.toEqual([2]);
        await expect(world.heldRows(id)).resolves.toMatchObject([
          { plan_revision: 2, row_number: 2, prepared_by: colleague },
        ]);
      });

      it("carries no decision into a held row, and brings none back afterwards", async () => {
        const { s, people, id } = await checked(["Mailbox", "Fresh"]);

        saved(
          await s.commands.decideRow(s.caller(), {
            operationId: randomUUID(),
            importId: id,
            planRevision: 1,
            row: 2,
            choice: "add_as_new",
            seenDecision: null,
          }),
        );

        await expect(pageOf(s, id, "new")).resolves.toMatchObject({
          rows: [{ row: 2 }, { row: 3 }],
        });

        people.joinStaff("Mailbox2x");
        await checkAgain(s, id);

        const held = await pageOf(s, id, "held", 2);
        expect(held.rows).toMatchObject([{ row: 2, notice: HELD_WORDS }]);
        expect(held.rows[0]?.decision).toBeUndefined();
        await expect(readImport(s, id)).resolves.toMatchObject({
          plan: { new: 1, groups: { held: 1 } },
        });

        people.leaveStaff("Mailbox2x");
        await checkAgain(s, id);

        const again = await pageOf(s, id, "needs_decision", 3);
        expect(again.rows).toMatchObject([{ row: 2 }]);
        expect(again.rows[0]?.decision).toBeUndefined();
      });
    });

    it("answers another ministry as if the import never existed", async () => {
      const { s, id } = await checked(["Filled"], (people) => {
        people.hide("Filled2x");
      });

      await expect(
        s.queries.readRows(s.caller(world.B), {
          importId: id,
          planRevision: 1,
          group: "held",
        }),
      ).resolves.toEqual({ outcome: "refused", code: "import_not_found" });
    });
  });
}
