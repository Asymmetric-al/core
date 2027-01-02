import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type {
  MatchAnswer,
  ValidationAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import type { RowsView } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { REVIEW_GROUPS } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import type { ReviewGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { deliver, drain, recover } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { change, REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  confirmHeader,
  MATCHES,
  pressConfirm,
  readImport,
  readWith,
  saved,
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
  KIND_NAMES,
  KINDS,
  knownPeople,
  NOW_VALUE,
  personName,
  recordIdOf,
} from "./people";
import type { KindName } from "./people";

const NO_ROWS = {
  seesCells: true,
  outcome: "found",
  rows: [],
  nextAfterRow: undefined,
  notOpen: undefined,
  reasons: undefined,
};

const refused = (code: OutcomeCode) => ({ outcome: "refused", code });

const CHUNK_ROWS = 100;
const LAST_ATTEMPT = 4;

const nameAt = (kinds: readonly KindName[], row: number) =>
  personName(kinds[row - 2] ?? "Fresh", row);

const checkedRows = z.tuple(
  [z.object({ row_number: z.int() }).catchall(z.json())],
  z.json(),
);

const versionOf = (name: string) => ({ id: recordIdOf(name), revision: "r1" });

const PROPOSED = versionOf("Ann");

const ALSO_FITS = versionOf("Ben");

const TWO_PEOPLE_FIT = {
  match: "uncertain",
  reason: "shared_mailbox",
  record: PROPOSED,
  fitted: [PROPOSED, ALSO_FITS],
} as const satisfies MatchAnswer;

const ACCEPTED: ValidationAnswer = { outcome: "accepted", changes: [] };

const REFUSED: ValidationAnswer = { outcome: "refused", fields: ["email"] };

const SINCE_THE_DECISION = {
  "has another reason": ({ answers }) => {
    answers.match = () => ({ ...TWO_PEOPLE_FIT, reason: "email_in_use" });
  },
  "fits one more person": ({ answers }) => {
    answers.match = () => ({
      ...TWO_PEOPLE_FIT,
      fitted: [PROPOSED, ALSO_FITS, versionOf("Cleo")],
    });
  },
  "is proposed for another person": ({ answers }) => {
    answers.validate = ({ record }) =>
      record?.id === PROPOSED.id ? REFUSED : ACCEPTED;
  },
  "would lose a value": ({ answers }) => {
    answers.validate = ({ record }) =>
      record === undefined ? { ...ACCEPTED, leftOut: ["email"] } : ACCEPTED;
  },
  "can't be added any more": ({ answers }) => {
    answers.validate = ({ record }) =>
      record === undefined ? REFUSED : ACCEPTED;
  },
} satisfies Readonly<Record<string, (s: Stage) => void>>;

const many = (kind: KindName, count: number) =>
  Array.from({ length: count }, () => kind);

const found = (answer: Awaited<ReturnType<Stage["queries"]["readRows"]>>) => {
  if (answer.outcome === "refused") {
    throw new Error(answer.code);
  }

  return answer;
};

const nextEvent = ({ planBox }: Stage) => {
  const event = planBox.events.shift();

  if (event === undefined) {
    throw new Error("No event was sent");
  }

  return event;
};

export function describeReview(
  title: string,
  makeWorld: () => Promise<World> | World,
  {
    files,
    verify,
  }: {
    readonly files: number;
    readonly verify?: (id: string) => Promise<void>;
  },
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

    const reviewed = async (kinds: readonly KindName[]) => {
      const s = stage(world);
      const people = knownPeople(s);
      const record = await toReview(s, fileOf(kinds), 1);

      return { s, people, record, id: record.id };
    };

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

    const readPage = async (
      s: Stage,
      importId: string,
      asked: JsonObject,
      planRevision = 1,
    ) =>
      await s.queries.readRows(s.caller(), {
        importId,
        planRevision,
        ...asked,
      });

    const allRows = async (
      s: Stage,
      importId: string,
      asked: JsonObject,
      planRevision = 1,
    ) => {
      const rows: RowsView["rows"][number][] = [];
      let afterRow: number | undefined = 0;

      while (afterRow !== undefined) {
        const page: RowsView = found(
          await readPage(s, importId, { ...asked, afterRow }, planRevision),
        );

        rows.push(...page.rows);
        afterRow = page.nextAfterRow;
      }

      return rows;
    };

    const numbersIn = async (
      s: Stage,
      importId: string,
      group: ReviewGroup,
      planRevision = 1,
    ) => {
      const rows = await allRows(s, importId, { group }, planRevision);

      return rows.map(({ row }) => row);
    };

    const view = async (s: Stage, importId: string) => {
      const answer = await s.queries.readImport(s.caller(), importId);

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      return answer;
    };

    const decision = (importId: string, planRevision = 1) => ({
      operationId: randomUUID(),
      importId,
      planRevision,
    });

    const oneRow = (
      importId: string,
      row: number,
      choice: string,
      seenDecision: number | null = null,
    ) => ({ ...decision(importId), row, choice, seenDecision });

    const ofReason = async (
      s: Stage,
      importId: string,
      reason: string,
      choice: string,
    ) => {
      const { revision: seenRevision } = await readImport(s, importId);

      return { ...decision(importId), reason, choice, seenRevision };
    };

    const checkFile = async (s: Stage, importId: string, content: string) => {
      const uploaded = saved(
        await upload(s, await readImport(s, importId), content),
      );

      const columns = saved(await confirmHeader(s, uploaded, 1));

      const again = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(columns),
          columns: MATCHES,
        }),
      );

      return await checkRows(s, target(again));
    };

    const colleagueOf = async (s: Stage) => ({
      ...s.caller(),
      assignment: await world.addColleague(world.A),
    });

    const confirm = pressConfirm;

    const runImport = async (
      s: Stage,
      confirmed: Awaited<ReturnType<typeof confirm>>,
    ) => {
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

    describe("the eight groups", () => {
      it("puts each row of any file in exactly one group, and the counts add up to the file's rows", async () => {
        await assertProperty(
          asyncProperty(
            array(constantFrom(...KIND_NAMES), {
              minLength: 1,
              maxLength: 40,
            }),
            async (kinds) => {
              const { s, id } = await reviewed(kinds);
              const { groups, plan } = await view(s, id);
              const seen: [number, ReviewGroup][] = [];

              for (const { group, rows } of groups) {
                const numbers = await numbersIn(s, id, group);

                const unlisted = kinds.filter(
                  (kind) => kind === "Gone" && KINDS[kind].group === group,
                ).length;

                expect(numbers).toHaveLength(rows - unlisted);
                seen.push(
                  ...numbers.map((row): [number, ReviewGroup] => [row, group]),
                );
              }

              expect(groups.map(({ group }) => group)).toEqual(REVIEW_GROUPS);
              expect(plan?.rows).toBe(kinds.length);
              expect(seen.toSorted(([one], [other]) => one - other)).toEqual(
                kinds.flatMap((kind, index) =>
                  kind === "Gone" ? [] : [[index + 2, KINDS[kind].group]],
                ),
              );
            },
          ),
          { numRuns: files, seed: 2561 },
        );
      });

      it("names each group for the reader, and gives every viewer the same counts", async () => {
        const { s, people, id } = await reviewed(KIND_NAMES);
        const before = await view(s, id);

        expect(before.groups.map(({ label, rows }) => [label, rows])).toEqual([
          ["Needs fixing", 6],
          ["Needs your decision", 5],
          ["New", 1],
          ["Will be filled in", 1],
          ["No change", 1],
          ["Changed in Asym since: kept", 1],
          ["Left out", 1],
          ["Held for review", 1],
        ]);

        for (const [index, kind] of KIND_NAMES.entries()) {
          people.hide(personName(kind, index + 2));
        }

        s.take("imports.prepare");
        s.take("imports.run");
        const restricted = await view(s, id);

        expect(restricted.groups).toEqual(before.groups);
      });

      it("asks the owner's rules with the source ID and the values of each good row only", async () => {
        const s = stage(world);
        const id = "source";

        const SOURCE = {
          key: id,
          label: "Source ID",
          cardinality: "single",
          kind: "source_id",
          required: false,
        } as const;

        const { fields } = await s.owners.peopleFields(s.caller().subject);
        s.offer([...fields, SOURCE]);

        await toReview(
          s,
          "First name,Last Name,Source ID\nAna,Reyes, D-7 \nBen,,D-8\nTotal,,2\nCy,Lind,",
          1,
          [
            { column: 1, field: "first_name" },
            { column: 2, field: "last_name" },
            { column: 3, field: id },
          ],
          { name: "Old donor system" },
        );

        expect(
          s.matched.map(({ row, sourceId, values }) => [
            row,
            sourceId,
            values.map(({ value }) => value.trim()),
          ]),
        ).toEqual([
          [2, "D-7", ["Ana", "Reyes", "D-7"]],
          [5, undefined, ["Cy", "Lind"]],
        ]);
        expect(s.asked).toEqual([]);
      });

      it("says what happened to a row that needs fixing, and one next step", async () => {
        const { s, id } = await reviewed(["Bare", "Sum", "Refused", "Fresh"]);

        const rows = await allRows(s, id, { group: "needs_fixing" });

        expect(
          rows.map(({ row, problems, cells }) => [
            row,
            problems,
            cells?.map(({ value }) => value),
          ]),
        ).toEqual([
          [
            2,
            [
              {
                label: "Last name",
                happened: "A required value is missing.",
                nextStep: "Add the value to your file.",
              },
            ],
            ["Bare2x"],
          ],
          [
            3,
            [
              {
                label: "First name",
                happened: "This row looks like a total, not a person.",
                nextStep: "Remove this row from your file.",
              },
            ],
            ["Total", "120"],
          ],
          [
            4,
            [
              {
                label: "Email",
                happened: "This value can't be used in Asym.",
                nextStep: "Correct the value in your file.",
              },
            ],
            ["Refused4x", "Reyes", "refused4x@file.example.org"],
          ],
        ]);

        await expect(
          allRows(s, id, { group: "needs_fixing", problem: "totals_row" }),
        ).resolves.toMatchObject([{ row: 3 }]);
      });
    });

    describe("the check", () => {
      it("shows Checking file while it runs, and lets the person leave and come back", async () => {
        const { s, confirmed, id } = await mapped(
          many("Fresh", CHUNK_ROWS + 1),
        );

        await startCheck(s, target(confirmed));

        const during = {
          status: { code: "checking_file", label: "Checking file" },
          check: { state: "running", working: false },
          plan: undefined,
          groups: [],
          confirm: undefined,
        };

        await expect(view(s, id)).resolves.toMatchObject(during);
        await deliver(world.work, s.planJob, s.planBox, nextEvent(s));
        await expect(view(s, id)).resolves.toMatchObject({
          ...during,
          check: { state: "running", working: true },
        });
        await expect(confirm(s, id)).resolves.toEqual(
          refused("changed_elsewhere"),
        );
        await expect(readPage(s, id, { group: "new" })).resolves.toEqual(
          refused("changed_elsewhere"),
        );

        const back = { ...s, ...stage(world), answers: s.answers };
        await drain(world.work, s.planJob, s.planBox);

        await expect(view(back, id)).resolves.toMatchObject({
          status: { code: "ready_to_review" },
          check: undefined,
          confirm: `Add ${CHUNK_ROWS + 1} people`,
        });

        await startCheck(s, target(await readImport(s, id)));
        await expect(view(back, id)).resolves.toMatchObject(during);
        expect(s.asked).toEqual([]);
      });

      it("carries identifiers only, and leaves no cell in a request, log, trace or answer", async () => {
        const telemetry = recordedTelemetry();
        const { s, confirmed, id } = await mapped(KIND_NAMES);

        const job = createImportPlanJob({
          owners: s.owners,
          match: s.match,
          access: s.ports.access,
          registry: REGISTRY,
          telemetry: telemetry.ports,
        });

        await startCheck(s, target(confirmed));
        const sent = structuredClone(s.planBox.events);
        const down = s.answers.match;
        const thrown: string[] = [];

        s.answers.match = ({ values }) => {
          throw new Error(`${JSON.stringify(values)} is down`);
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

        s.answers.match = down;
        await world.work.expireLeases();
        await recover(world.work, s.planBox);
        sent.push(...structuredClone(s.planBox.events));
        const answers = await drain(world.work, job, s.planBox);

        await expect(view(s, id)).resolves.toMatchObject({
          status: { code: "ready_to_review" },
        });
        expect(thrown).toHaveLength(1);

        expect(z.object({ data: z.json() }).parse(sent[0]).data).toMatchObject({
          tenantId: world.A,
          subject: { type: "import_plan", id },
          context: {
            planRevision: 1,
            chunk: 1,
            actorId: world.personOf(world.A),
          },
        });

        const captured = JSON.stringify([
          sent,
          answers,
          thrown,
          telemetry.emitted,
          await world.work.requests(),
          await world.work.leases(),
        ]);

        expect(captured).toContain(id);

        for (const word of ["Reyes", "file.example.org", "Fresh2x", "Total"]) {
          expect(captured).not.toContain(word);
        }
      });

      it.each([
        ["before its first part", 0],
        ["between two parts", 1],
      ])(
        "stops without effect when a newer check took over %s",
        async (_, partsRun) => {
          const { s, confirmed, id } = await mapped(
            many("Fresh", CHUNK_ROWS + 1),
          );

          await startCheck(s, target(confirmed));

          for (let part = 0; part < partsRun; part += 1) {
            await deliver(world.work, s.planJob, s.planBox, nextEvent(s));
          }

          const older = nextEvent(s);
          await startCheck(s, target(await readImport(s, id)));
          const before = await world.recorded();

          await expect(
            deliver(world.work, s.planJob, s.planBox, older),
          ).resolves.toEqual({
            outcome: "stopped",
            reason: "changed_elsewhere",
          });
          await expect(world.recorded()).resolves.toEqual(before);

          await drain(world.work, s.planJob, s.planBox);
          await expect(readImport(s, id)).resolves.toMatchObject({
            plan: { revision: 2, new: CHUNK_ROWS + 1 },
          });
        },
      );

      it("stores nothing when a newer check takes over in the middle of a part", async () => {
        const { s, confirmed, id } = await mapped(["Fresh", "Same"]);
        await startCheck(s, target(confirmed));
        await deliver(world.work, s.planJob, s.planBox, nextEvent(s));

        const taken: Json[] = [];

        const slow: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            if (name === "record_import_plan_rows" && taken.length === 0) {
              await startCheck(s, target(await readImport(s, id)));
              taken.push(await world.recorded());
            }

            return await world.work.rpc(name, args);
          },
        };

        const older = nextEvent(s);

        await expect(
          deliver(slow, s.planJob, s.planBox, older),
        ).resolves.toMatchObject({ outcome: "completed", next: "none" });
        await expect(world.recorded()).resolves.toEqual(taken[0]);
      });

      it("takes what a check found only for the rows of its own part, and only once", async () => {
        const { s, confirmed, id } = await mapped(
          many("Fresh", CHUNK_ROWS + 1),
        );

        await startCheck(s, target(confirmed));
        const answers: unknown[] = [];

        const watched: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            if (name !== "record_import_plan_rows") {
              return await world.work.rpc(name, args);
            }

            const [row] = checkedRows.parse(args.p_rows);

            const store = async (changes: JsonObject) =>
              await world.work.rpc(name, {
                ...args,
                p_rows: [{ ...row, ...changes }],
              });

            const ofOtherPart = row.row_number === 2 ? CHUNK_ROWS + 2 : 2;
            answers.push(await store({ row_number: ofOtherPart }));
            const stored = await world.work.rpc(name, args);
            answers.push(await store({ planned: "left_out" }));

            return stored;
          },
        };

        await drain(watched, s.planJob, s.planBox);

        expect(answers).toMatchObject(
          Array.from({ length: 4 }, () => ({ code: "22023" })),
        );
        await expect(readImport(s, id)).resolves.toMatchObject({
          plan: { new: CHUNK_ROWS + 1, groups: { left_out: 0 } },
        });
      });

      it("ends without effect when the file is replaced while it runs", async () => {
        const { s, confirmed, id } = await mapped(["Fresh"]);
        await startCheck(s, target(confirmed));
        const during = await readImport(s, id);
        saved(await upload(s, during, fileOf(["Bare"])));

        await expect(
          drain(world.work, s.planJob, s.planBox),
        ).resolves.toMatchObject([{ outcome: "stopped" }]);
        await expect(view(s, id)).resolves.toMatchObject({
          check: undefined,
          plan: undefined,
          status: { code: "checking_file" },
        });
      });

      it("ends without effect when the file is read with another separator while it runs", async () => {
        const { s, confirmed, id } = await mapped(["Fresh"]);
        await startCheck(s, target(confirmed));
        saved(await readWith(s, await readImport(s, id), ";"));

        await expect(
          drain(world.work, s.planJob, s.planBox),
        ).resolves.toMatchObject([{ outcome: "stopped" }]);
        await expect(view(s, id)).resolves.toMatchObject({
          check: undefined,
          plan: undefined,
          status: { code: "checking_file" },
        });
      });

      it.each([
        [
          "a read with another separator and back",
          async (s: Stage, id: string) => {
            for (const separator of [";", ","]) {
              saved(await readWith(s, await readImport(s, id), separator));
              await expect(
                s.commands.decideRow(s.caller(), oneRow(id, 2, "leave_out")),
              ).resolves.toEqual(refused("changed_elsewhere"));
              await expect(confirm(s, id)).resolves.toEqual(
                refused("changed_elsewhere"),
              );
            }
          },
        ],
        [
          "a new file with the same rows",
          async (s: Stage, id: string, content: string) => {
            saved(await upload(s, await readImport(s, id), content));
          },
        ],
      ])(
        "brings a decision back for the same row after %s, in a new plan only",
        async (_, replace) => {
          const kinds = ["Mailbox", "Loose", "Fresh"] as const;
          const { s, id } = await reviewed(kinds);

          saved(
            await s.commands.decideRow(s.caller(), oneRow(id, 2, "add_as_new")),
          );
          await replace(s, id, fileOf(kinds));

          const columns = saved(
            await confirmHeader(s, await readImport(s, id), 1),
          );

          const confirmed = saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(columns),
              columns: MATCHES,
            }),
          );

          await checkRows(s, target(confirmed));
          await expect(numbersIn(s, id, "new", 2)).resolves.toEqual([2, 4]);
          await expect(numbersIn(s, id, "needs_decision", 2)).resolves.toEqual([
            3,
          ]);
          await expect(confirm(s, id, { planRevision: 1 })).resolves.toEqual(
            refused("changed_elsewhere"),
          );
          await expect(confirm(s, id, { planRevision: 2 })).resolves.toEqual(
            refused("rows_need_decision"),
          );
        },
      );

      it.each([
        [
          "the person may no longer prepare imports",
          "The person who started this check no longer has permission.",
          async (s: Stage) => {
            await Promise.resolve();
            s.take("imports.prepare");
          },
        ],
        [
          "the kind is switched off",
          "This isn't switched on for your ministry.",
          async () => {
            await change(world, world.A, "people_import", false);
          },
        ],
        [
          "the file turns out to be unsafe",
          "This file didn't pass our safety check.",
          async (s: Stage) => {
            await Promise.resolve();
            s.say("refused");
          },
        ],
      ])("stops and says why when %s", async (_, happened, lose) => {
        const { s, confirmed, id } = await mapped(["Fresh"]);
        await startCheck(s, target(confirmed));
        await lose(s);
        await drain(world.work, s.planJob, s.planBox);

        const { check, plan } = await view(s, id);

        expect(plan).toBeUndefined();
        expect(check).toMatchObject({ state: "stopped", happened });

        expect(s.asked).toEqual([]);
      });

      it("tries a part again when the owner is down, and keeps what was already checked", async () => {
        const { s, confirmed, id } = await mapped([
          ...many("Fresh", CHUNK_ROWS),
          "Same",
        ]);

        const known = s.answers.match;
        await startCheck(s, target(confirmed));

        s.answers.match = (person) => {
          if (person.row === CHUNK_ROWS + 2) {
            throw new Error("The owner is down");
          }

          return known?.(person) ?? { match: "none" };
        };

        await expect(drain(world.work, s.planJob, s.planBox)).rejects.toThrow(
          "unexpected_failure",
        );
        await expect(view(s, id)).resolves.toMatchObject({
          check: { state: "running" },
        });

        s.answers.match = known;
        s.matched.length = 0;
        await world.work.expireLeases();
        await recover(world.work, s.planBox);
        await drain(world.work, s.planJob, s.planBox);

        expect(s.matched.map(({ row }) => row)).toEqual([CHUNK_ROWS + 2]);
        await expect(readImport(s, id)).resolves.toMatchObject({
          plan: { new: CHUNK_ROWS, groups: { no_change: 1 } },
        });
      });

      it("waits while no owner is connected", async () => {
        const { s, confirmed, id } = await mapped(["Fresh"]);
        await startCheck(s, target(confirmed));

        const { access } = s.ports;

        const waiting = createImportPlanJob({
          ...(access && { access }),
          registry: REGISTRY,
        });

        await expect(
          deliver(world.work, waiting, s.planBox, nextEvent(s), LAST_ATTEMPT),
        ).resolves.toEqual({ outcome: "paused" });
        await expect(view(s, id)).resolves.toMatchObject({
          check: { state: "running" },
        });
      });
    });

    describe("decisions", () => {
      const QUESTIONS: readonly KindName[] = [
        "Mailbox",
        "Mailbox",
        "Taken",
        "Loose",
        "Fresh",
      ];

      it("decides one row at a time, and lets Confirm through when none is left", async () => {
        const { s, id } = await reviewed(QUESTIONS);

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: undefined,
        });
        await expect(confirm(s, id)).resolves.toEqual(
          refused("rows_need_decision"),
        );

        for (const [row, choice, group] of [
          [2, "add_as_new", "new"],
          [3, "use_match", "fill_in"],
          [4, "leave_out", "left_out"],
        ] as const) {
          await expect(
            s.commands.decideRow(s.caller(), oneRow(id, row, choice)),
          ).resolves.toMatchObject({ outcome: "recorded", decided: 1 });
          await expect(numbersIn(s, id, group)).resolves.toContain(row);
          await expect(confirm(s, id)).resolves.toEqual(
            refused("rows_need_decision"),
          );
        }

        await expect(
          s.commands.decideRow(s.caller(), oneRow(id, 5, "use_match")),
        ).resolves.toEqual(refused("changed_elsewhere"));
        await expect(
          s.commands.decideRow(s.caller(), oneRow(id, 6, "leave_out")),
        ).resolves.toEqual(refused("changed_elsewhere"));

        saved(
          await s.commands.decideRow(s.caller(), oneRow(id, 5, "leave_out")),
        );

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 2 people and update 1",
          plan: {
            rows: 5,
            groups: { new: 2, fill_in: 1, left_out: 2, needs_decision: 0 },
          },
        });

        const confirmed = await confirm(s, id);
        await runImport(s, confirmed);

        expect(s.asked.map(({ origin }) => origin.row)).toEqual([2, 6]);
        await expect(view(s, id)).resolves.toMatchObject({
          status: { code: "needs_attention" },
          outcomes: { written: 2, notWritten: 0 },
        });
      });

      it("recounts without a closed email field and keeps the checked total for the next reader", async () => {
        const s = stage(world);
        const line = "Ana,Reyes,ana@example.org,";

        const { id } = await toReview(
          s,
          ["First name,Last Name,Email,Other", line, line].join("\n"),
          1,
        );

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 1 person",
        });
        s.answers.mayEdit = (field) => field !== "email";
        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 2 people",
        });
        await verify?.(id);
        s.answers.mayEdit = undefined;
        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 1 person",
        });
      });

      it("keeps checked counts equal to the live rows through decisions, edits and a new check", async () => {
        const { s, id } = await reviewed([
          "Mailbox",
          "Fresh",
          "Bare",
          "Gone",
          "Loose",
          "Bare",
          "Filled",
          "Mailbox",
          "Mailbox",
        ]);

        const check = async () => {
          const record = await readImport(s, id);
          const revision = record.plan?.revision;

          for (const group of REVIEW_GROUPS) {
            const { rows, notOpen } = found(
              await readPage(s, id, { group }, revision),
            );

            const unlisted = group === "left_out" ? 1 : 0;

            expect(notOpen?.rows ?? 0, group).toBe(unlisted);
            expect(record.plan?.groups[group], group).toBe(
              rows.length + unlisted,
            );
          }

          await verify?.(id);

          return record;
        };

        const decide = async (row: number, choice: string, seen?: number) => {
          saved(
            await s.commands.decideRow(
              s.caller(),
              oneRow(id, row, choice, seen),
            ),
          );

          return await check();
        };

        await check();
        await decide(2, "leave_out");
        const [left] = await allRows(s, id, { group: "left_out" });
        await decide(2, "add_as_new", left?.decision?.id);
        await decide(6, "leave_out");
        const decided = await decide(9, "use_match");

        const edit = async (record: typeof decided, changes: JsonObject) => {
          const request = { ...target(record), planRevision: 1, ...changes };
          saved(await s.commands.editRows(s.caller(), request));

          return { current: await check(), operation: request.operationId };
        };

        const excluded = await edit(decided, { action: "exclude", row: 4 });

        const restored = await edit(excluded.current, {
          action: "restore",
          row: 4,
        });

        const fix = {
          action: "fix",
          row: 4,
          column: 2,
          seen: "",
          value: "Reyes",
        };

        const fixed = await edit(restored.current, fix);

        const undone = await edit(fixed.current, {
          action: "undo",
          undoOperationId: fixed.operation,
        });

        const again = await edit(undone.current, fix);

        const replaced = await edit(again.current, {
          action: "replace",
          column: 2,
          find: "Reyes",
          replacement: "Santos",
          matchCase: true,
          whole: true,
          preview: false,
        });

        const back = await edit(replaced.current, {
          action: "undo",
          undoOperationId: replaced.operation,
        });

        const without = await edit(back.current, {
          action: "excludeGroup",
          problem: "missing_value",
          column: 2,
        });

        expect(without.current.plan?.groups).toMatchObject({
          left_out: 4,
          needs_fixing: 0,
        });

        const mixed = await decide(10, "leave_out");
        const restoredOne = await edit(mixed, { action: "restore", row: 4 });

        const last = await edit(restoredOne.current, {
          ...fix,
          seen: "Reyes",
          value: "Cruz",
        });

        await checkRows(s, target(last.current));
        expect((await check()).plan?.revision).toBe(2);
      });

      it("lets a decision be changed until Confirm", async () => {
        const { s, id } = await reviewed(["Mailbox", "Fresh"]);

        saved(
          await s.commands.decideRow(s.caller(), oneRow(id, 2, "leave_out")),
        );
        const [left] = await allRows(s, id, { group: "left_out" });
        expect(left?.reason?.code).toBe("shared_mailbox");
        expect(left?.notice).toBeUndefined();
        expect(left?.choices).toContainEqual({
          choice: "add_as_new",
          label: "Add as a new person",
        });

        saved(
          await s.commands.decideRow(
            s.caller(),
            oneRow(id, 2, "add_as_new", left?.decision?.id),
          ),
        );

        await expect(numbersIn(s, id, "new")).resolves.toEqual([2, 3]);
        saved(await confirm(s, id));
        await expect(
          s.commands.decideRow(s.caller(), oneRow(id, 2, "leave_out")),
        ).resolves.toMatchObject(refused("changed_elsewhere"));
      });

      it("decides every row of one reason, and no row of another", async () => {
        const { s, id } = await reviewed([
          ...many("Mailbox", 1003),
          "Taken",
          "Loose",
        ]);

        await expect(
          s.commands.decideReason(
            s.caller(),
            await ofReason(s, id, "shared_mailbox", "use_match"),
          ),
        ).resolves.toMatchObject({
          outcome: "recorded",
          decided: 1003,
          others: 0,
        });
        await expect(numbersIn(s, id, "needs_decision")).resolves.toEqual([
          1005, 1006,
        ]);
        await expect(
          s.commands.decideReason(s.caller(), {
            ...decision(id),
            choice: "leave_out",
          }),
        ).resolves.toEqual(refused("request_refused"));
      });

      it("counts a repeated decision once", async () => {
        const { s, id } = await reviewed(["Mailbox", "Fresh"]);
        const press = oneRow(id, 2, "add_as_new");

        const first = saved(await s.commands.decideRow(s.caller(), press));
        const before = await world.recorded();

        await expect(
          s.commands.decideRow(s.caller(), press),
        ).resolves.toMatchObject({ outcome: "existing", import: first });
        await expect(world.recorded()).resolves.toEqual(before);
      });

      it("keeps a decision through a new check only while the row and the record are the same", async () => {
        const { s, people, id } = await reviewed(QUESTIONS);

        for (const reason of [
          "shared_mailbox",
          "email_in_use",
          "uncertain_match",
        ]) {
          saved(
            await s.commands.decideReason(
              s.caller(),
              await ofReason(s, id, reason, "add_as_new"),
            ),
          );
        }

        await expect(numbersIn(s, id, "needs_decision")).resolves.toEqual([]);

        people.changeRecord(nameAt(QUESTIONS, 4));
        await checkFile(
          s,
          id,
          fileOf(QUESTIONS).replace("mailbox3x@", "other@"),
        );

        await expect(numbersIn(s, id, "needs_decision", 2)).resolves.toEqual([
          3, 4,
        ]);
        await expect(numbersIn(s, id, "new", 2)).resolves.toEqual([2, 5, 6]);
        await expect(
          s.commands.decideRow(s.caller(), {
            ...oneRow(id, 3, "add_as_new"),
            planRevision: 1,
          }),
        ).resolves.toEqual(refused("changed_elsewhere"));
      });

      it("brings a decision back only when the file has no more rows of that content than before", async () => {
        for (const [before, after] of [
          [1, 2],
          [2, 3],
          [2, 2],
          [3, 1],
        ] as const) {
          const s = stage(world);
          knownPeople(s);
          const [header = "", line = ""] = fileOf(["Mailbox"]).split("\n");

          const file = (rows: number) =>
            [header, ...Array.from({ length: rows }, () => line)].join("\n");

          const { id } = await toReview(s, file(before), 1);

          saved(
            await s.commands.decideReason(
              s.caller(),
              await ofReason(s, id, "shared_mailbox", "add_as_new"),
            ),
          );

          await expect(
            checkFile(s, id, file(after)),
            `${before} rows, then ${after}`,
          ).resolves.toMatchObject({
            plan: {
              groups:
                after > before
                  ? { needs_decision: after, new: 0 }
                  : { needs_decision: 0, new: after },
            },
          });
        }
      });

      it("brings each decision back with the person who made it", async () => {
        const s = stage(world);
        knownPeople(s);

        const [header = "", line = "", other = ""] = fileOf([
          "Mailbox",
          "Mailbox",
        ]).split("\n");

        const { id } = await toReview(
          s,
          [header, line, other, line, line].join("\n"),
          1,
        );

        const colleague = await colleagueOf(s);

        for (const [person, row] of [
          [colleague, 2],
          [s.caller(), 3],
          [s.caller(), 4],
          [colleague, 5],
        ] as const) {
          saved(
            await s.commands.decideRow(person, oneRow(id, row, "leave_out")),
          );
        }

        await checkFile(s, id, [header, other, line, line, line].join("\n"));

        const review = s.ports.openReview?.(s.caller().assignment);

        const { rows } = z
          .object({
            rows: z.array(
              z.object({ row: z.int(), decided_by_viewer: z.boolean() }),
            ),
          })
          .parse(
            (
              await review?.readRows({
                p_import_id: id,
                p_plan_revision: 2,
                p_group: "left_out",
                p_reason_code: null,
                p_problem_code: null,
                p_search: null,
                p_outcome: null,
                p_after_row: 0,
                p_limit: 10,
              })
            )?.data,
          );

        expect(rows.map((row) => [row.row, row.decided_by_viewer])).toEqual([
          [2, true],
          [3, false],
          [4, true],
          [5, false],
        ]);
      });

      it("asks again about rows of one content when only some of them were decided", async () => {
        const s = stage(world);
        knownPeople(s);
        const [header = "", line = ""] = fileOf(["Mailbox"]).split("\n");
        const file = [header, line, line].join("\n");
        const { id } = await toReview(s, file, 1);

        saved(
          await s.commands.decideRow(s.caller(), oneRow(id, 2, "add_as_new")),
        );
        await expect(checkFile(s, id, file)).resolves.toMatchObject({
          plan: { groups: { needs_decision: 2, new: 0 } },
        });
      });

      it("asks again when the owner no longer accepts the choice that was made", async () => {
        const { s, id } = await reviewed(["Mailbox"]);

        saved(
          await s.commands.decideRow(s.caller(), oneRow(id, 2, "add_as_new")),
        );

        const { validate } = s.answers;

        s.answers.validate = (request) =>
          request.record === undefined
            ? { outcome: "refused", fields: ["email"] }
            : (validate?.(request) ?? { outcome: "accepted", changes: [] });

        await checkRows(s, target(await readImport(s, id)));

        const rows = await allRows(s, id, {
          group: "needs_decision",
          planRevision: 2,
        });

        expect(
          rows.map(({ choices }) => choices?.map(({ choice }) => choice)),
        ).toEqual([["use_match", "leave_out"]]);
      });

      it.each(
        Object.entries(SINCE_THE_DECISION).flatMap(([what, happens]) => [
          { what, file: "the same file", happens },
          { what, file: "a new file with the same rows", happens },
        ]),
      )(
        "asks again about a decided row that $what, in $file",
        async ({ file: which, happens }) => {
          const s = stage(world);
          knownPeople(s);
          s.answers.match = () => TWO_PEOPLE_FIT;
          s.answers.validate = () => ACCEPTED;
          const file = fileOf(["Mailbox"]);
          const { id } = await toReview(s, file, 1);

          const checkAgain = async () =>
            which === "the same file"
              ? await checkRows(s, target(await readImport(s, id)))
              : await checkFile(s, id, file);

          saved(
            await s.commands.decideRow(s.caller(), oneRow(id, 2, "add_as_new")),
          );
          await expect(checkAgain()).resolves.toMatchObject({
            plan: { groups: { needs_decision: 0, new: 1 } },
          });

          happens(s);
          await expect(checkAgain()).resolves.toMatchObject({
            plan: { groups: { needs_decision: 1, new: 0 } },
          });
        },
      );

      it("keeps different decisions about equal rows only while the file is the same", async () => {
        const s = stage(world);
        knownPeople(s);
        const [header = "", line = ""] = fileOf(["Mailbox"]).split("\n");
        const file = [header, line, line].join("\n");
        const { id } = await toReview(s, file, 1);

        for (const [row, choice] of [
          [2, "add_as_new"],
          [3, "leave_out"],
        ] as const) {
          saved(
            await s.commands.decideRow(s.caller(), oneRow(id, row, choice)),
          );
        }

        await checkRows(s, target(await readImport(s, id)));
        await expect(numbersIn(s, id, "new", 2)).resolves.toEqual([2]);
        await expect(numbersIn(s, id, "left_out", 2)).resolves.toEqual([3]);

        await checkFile(s, id, file);
        await expect(numbersIn(s, id, "needs_decision", 3)).resolves.toEqual([
          2, 3,
        ]);
      });

      it("asks again about a decided row whose matched columns are others", async () => {
        const { s, id } = await reviewed(["Mailbox"]);

        saved(
          await s.commands.decideRow(s.caller(), oneRow(id, 2, "leave_out")),
        );

        const matched = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await readImport(s, id)),
            columns: MATCHES.map((match) =>
              match.column === 3
                ? { column: 3, field: null, reason: "not_needed" }
                : match,
            ),
          }),
        );

        await expect(checkRows(s, target(matched))).resolves.toMatchObject({
          plan: { groups: { needs_decision: 1, left_out: 0 } },
        });
      });

      it("counts a row whose choice is not possible only for somebody who may see it", async () => {
        const { s, people, id } = await reviewed([
          "Stuck",
          "Stuck",
          "Unfit",
          "Loose",
        ]);

        people.hide("Stuck2x");
        await expect(
          s.commands.decideReason(
            s.caller(),
            await ofReason(s, id, "shared_mailbox", "use_match"),
          ),
        ).resolves.toMatchObject({ decided: 1, others: 0, notPossible: 1 });
        await expect(
          s.commands.decideReason(
            s.caller(),
            await ofReason(s, id, "uncertain_match", "use_match"),
          ),
        ).resolves.toMatchObject({
          outcome: "existing",
          decided: 0,
          others: 0,
          notPossible: 1,
        });
      });

      it("does not call a decision the person had already seen a decision of somebody else meanwhile", async () => {
        const { s, id } = await reviewed(many("Mailbox", 2));
        const colleague = await colleagueOf(s);

        saved(
          await s.commands.decideRow(colleague, oneRow(id, 2, "leave_out")),
        );
        await expect(
          s.commands.decideReason(
            s.caller(),
            await ofReason(s, id, "shared_mailbox", "add_as_new"),
          ),
        ).resolves.toMatchObject({ decided: 1, others: 0 });
      });

      it("takes of one reason only what nobody else decided, and says how many others did", async () => {
        const { s, people, id } = await reviewed([
          ...many("Mailbox", 5),
          "Taken",
        ]);

        const colleague = await colleagueOf(s);
        people.hide("Mailbox6x");

        const press = await ofReason(s, id, "shared_mailbox", "leave_out");
        const waiting = [3, 4];

        saved(
          await s.commands.decideRow(colleague, oneRow(id, 2, "add_as_new")),
        );

        const slow = createImportCommands({
          ...s.ports,
          owners: {
            ...s.owners,
            sightOf: async (viewer, records) => {
              for (const row of waiting.splice(0)) {
                saved(
                  await s.commands.decideRow(
                    colleague,
                    oneRow(id, row, "add_as_new"),
                  ),
                );
              }

              return await s.owners.sightOf(viewer, records);
            },
          },
        });

        await expect(
          slow.decideReason(s.caller(), press),
        ).resolves.toMatchObject({ decided: 1, others: 3 });
        await expect(numbersIn(s, id, "new")).resolves.toEqual([2, 3, 4]);
        await expect(numbersIn(s, id, "left_out")).resolves.toEqual([5]);
        await expect(
          s.commands.decideReason(s.caller(), press),
        ).resolves.toMatchObject({ decided: 1, others: 3 });
        await expect(view(s, id)).resolves.toMatchObject({
          plan: { groups: { needs_decision: 2 } },
        });
      });

      it("refuses a decision about a row that somebody else decided since, and shows that decision", async () => {
        const { s, people, id } = await reviewed(["Mailbox", "Fresh"]);
        const colleague = await colleagueOf(s);

        saved(
          await s.commands.decideRow(colleague, oneRow(id, 2, "leave_out")),
        );

        const [left] = await allRows(s, id, { group: "left_out" });

        for (const seen of [null, 1]) {
          await expect(
            s.commands.decideRow(s.caller(), oneRow(id, 2, "add_as_new", seen)),
          ).resolves.toEqual({
            ...refused("changed_elsewhere"),
            present: {
              id: left?.decision?.id,
              choice: "leave_out",
              label: "Leave out",
              yours: false,
            },
          });

          await expect(
            s.commands.decideRow(colleague, oneRow(id, 2, "add_as_new", seen)),
          ).resolves.toMatchObject({
            present: { id: left?.decision?.id, yours: true },
          });
        }

        await expect(numbersIn(s, id, "left_out")).resolves.toEqual([2]);
        people.hide("Mailbox2x");
        await expect(
          s.commands.decideRow(s.caller(), oneRow(id, 2, "add_as_new")),
        ).resolves.toEqual(refused("changed_elsewhere"));
      });

      it("offers only the choices the owner accepts, and takes no other", async () => {
        const { s, id } = await reviewed([
          "Unfit",
          "Stuck",
          "Mailbox",
          "Loose",
          "Neither",
          "Alone",
        ]);

        const rows = await allRows(s, id, { group: "needs_decision" });

        expect(
          rows.map(({ row, choices }) => [
            row,
            choices?.map(({ choice }) => choice),
          ]),
        ).toEqual([
          [2, ["use_match", "leave_out"]],
          [3, ["add_as_new", "leave_out"]],
          [4, ["add_as_new", "use_match", "leave_out"]],
          [5, ["add_as_new", "leave_out"]],
        ]);

        const notPossible = (choice: string, label: string) => [
          {
            choice,
            label,
            happened: "The value for Email can't be used for this choice.",
            nextStep: "To use this choice, correct the row in your file.",
          },
        ];

        expect(rows.map((row) => row.notPossible)).toEqual([
          notPossible("add_as_new", "Add as a new person"),
          notPossible("use_match", "Use the person in Asym"),
          [],
          [],
        ]);
        await expect(numbersIn(s, id, "needs_fixing")).resolves.toEqual([6, 7]);

        for (const [row, choice] of [
          [2, "add_as_new"],
          [3, "use_match"],
        ] as const) {
          await expect(
            s.commands.decideRow(s.caller(), oneRow(id, row, choice)),
          ).resolves.toEqual(refused("changed_elsewhere"));
        }

        await expect(
          s.commands.decideReason(
            s.caller(),
            await ofReason(s, id, "shared_mailbox", "use_match"),
          ),
        ).resolves.toMatchObject({ decided: 2, others: 0, notPossible: 1 });
        await expect(numbersIn(s, id, "needs_decision")).resolves.toEqual([
          3, 5,
        ]);
        await checkRows(s, target(await readImport(s, id)));
        await expect(numbersIn(s, id, "fill_in", 2)).resolves.toEqual([2, 4]);
      });

      it("adds nobody when every row is matched, and does not call that an import", async () => {
        const { s, id } = await reviewed(["Same", "Edited"]);

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: undefined,
        });
        await expect(confirm(s, id)).resolves.toEqual(
          refused("nothing_to_add"),
        );
      });

      it("ends as Done when the other rows need no change", async () => {
        const { s, id } = await reviewed(["Same", "Fresh", "Edited"]);

        await runImport(s, await confirm(s, id));
        expect(s.asked.map(({ origin }) => origin.row)).toEqual([3]);
        await expect(view(s, id)).resolves.toMatchObject({
          status: { code: "done" },
          outcomes: { written: 1, notWritten: 0 },
        });
      });
    });

    describe("who sees what", () => {
      const MATCHED: readonly KindName[] = ["Filled", "Edited", "Mailbox"];

      it("shows Now, In your file and Result, the person and how the row was matched", async () => {
        const { s, id } = await reviewed(MATCHED);

        await expect(allRows(s, id, { group: "fill_in" })).resolves.toEqual([
          {
            row: 2,
            group: "fill_in",
            cells: [
              { column: 1, label: "First name", value: "Filled2x" },
              { column: 2, label: "Last name", value: "Reyes" },
              {
                column: 3,
                label: "Email",
                value: "filled2x@file.example.org",
              },
            ],
            problems: [],
            reason: undefined,
            match: {
              record: expect.stringMatching(/^Person /) as unknown,
              how: "Same details",
            },
            changes: [
              {
                label: "Email",
                now: NOW_VALUE,
                inYourFile: "filled2x@file.example.org",
                result: "result@asym.example.org",
                note: "Will be added beside what is in Asym now.",
              },
            ],
            decision: undefined,
            choices: undefined,
            notPossible: undefined,
          },
        ]);
        await expect(allRows(s, id, { group: "kept" })).resolves.toMatchObject([
          {
            changes: [
              {
                now: NOW_VALUE,
                result: NOW_VALUE,
                note: "The value in Asym stays.",
              },
            ],
          },
        ]);
        await expect(
          allRows(s, id, { group: "needs_decision" }),
        ).resolves.toMatchObject([
          {
            row: 4,
            reason: {
              code: "shared_mailbox",
              happened: "This email address is marked as shared.",
            },
          },
        ]);
      });

      it("lists no row about a person the viewer may not see, and says at the end how many there are", async () => {
        const kinds: readonly KindName[] = [
          ...MATCHED,
          ...MATCHED,
          "Same",
          "Mailbox",
          "Mailbox",
          "Fresh",
          "Gone",
        ];

        const { s, people, id } = await reviewed(kinds);

        for (const [row, choice] of [
          [10, "leave_out"],
          [4, "add_as_new"],
        ] as const) {
          saved(
            await s.commands.decideRow(s.caller(), oneRow(id, row, choice)),
          );
        }

        const before = await view(s, id);

        for (const row of [2, 3, 4, 8, 9, 10]) {
          people.hide(
            nameAt(kinds, row),
            row === 3 ? { sight: "alias", alias: "Protected 7" } : undefined,
          );
        }

        const cannotOpen = (rows: number, words: string) => ({
          rows,
          label: `${rows} more ${words}`,
        });

        const one = "row is about a person you can't open.";

        for (const [group, listed, notOpen] of [
          ["fill_in", [5], cannotOpen(1, one)],
          ["kept", [6], cannotOpen(1, one)],
          ["no_change", [], cannotOpen(1, one)],
          [
            "left_out",
            [],
            cannotOpen(2, "rows are about people you can't open."),
          ],
          [
            "needs_decision",
            [7],
            cannotOpen(1, "row needs somebody who can open this person."),
          ],
          ["new", [11], cannotOpen(1, one)],
        ] as const) {
          const page = found(await readPage(s, id, { group }));

          expect(
            page.rows.map(({ row }) => row),
            group,
          ).toEqual(listed);
          expect(page.notOpen, group).toEqual(notOpen);
          expect(JSON.stringify(page)).not.toContain("Protected");
          await expect(
            readPage(s, id, { group, search: "x" }),
          ).resolves.toMatchObject({ notOpen: undefined });
        }

        const after = await view(s, id);
        expect(after.groups).toEqual(before.groups);
      });

      it("says the same of a row left out for a person nobody may name, to everybody", async () => {
        const { s, id } = await reviewed(["Gone", "Gone", "Fresh"]);

        await expect(readPage(s, id, { group: "left_out" })).resolves.toEqual({
          ...NO_ROWS,
          notOpen: {
            rows: 2,
            label: "2 more rows are about people you can't open.",
          },
        });

        for (const asked of [{ search: "gone" }, { reason: "email_in_use" }]) {
          await expect(
            readPage(s, id, { group: "left_out", ...asked }),
          ).resolves.toEqual(NO_ROWS);
        }

        await expect(
          s.commands.decideRow(s.caller(), oneRow(id, 2, "add_as_new")),
        ).resolves.toEqual(refused("changed_elsewhere"));
      });

      it("fills each page past the hidden rows, tells nothing of them by a filter, and lets nobody decide them blind", async () => {
        const kinds = many("Mailbox", 250);
        const { s, people, id } = await reviewed(kinds);

        for (let row = 2; row <= 140; row += 1) {
          people.hide(nameAt(kinds, row));
        }

        const first = found(await readPage(s, id, { group: "needs_decision" }));
        expect(first).toMatchObject({
          rows: { length: 100, 0: { row: 141 } },
          nextAfterRow: 240,
          notOpen: undefined,
        });
        await expect(
          readPage(s, id, { group: "needs_decision", afterRow: 240 }),
        ).resolves.toMatchObject({
          rows: { length: 11 },
          nextAfterRow: undefined,
          notOpen: {
            rows: 139,
            label: "139 more rows need somebody who can open these people.",
          },
        });
        await expect(
          readPage(s, id, {
            group: "needs_decision",
            reason: "shared_mailbox",
            afterRow: 240,
          }),
        ).resolves.toMatchObject({
          rows: { length: 11 },
          notOpen: undefined,
        });
        await expect(
          s.commands.decideReason(
            s.caller(),
            await ofReason(s, id, "shared_mailbox", "leave_out"),
          ),
        ).resolves.toMatchObject({ decided: 111, others: 0 });

        for (const choice of ["use_match", "add_as_new", "leave_out"]) {
          await expect(
            s.commands.decideRow(s.caller(), oneRow(id, 2, choice)),
          ).resolves.toEqual(refused("changed_elsewhere"));
        }
      });

      it.each(["add_as_new", "use_match", "leave_out"])(
        "tells a second viewer nothing about a hidden row when a colleague decides it: %s",
        async (choice) => {
          const { s, people, id } = await reviewed([
            "Mailbox",
            "Mailbox",
            "Fresh",
          ]);

          const colleague = s.caller();

          const seen = async () => {
            const listed: Json[] = [];
            let unseen = 0;

            for (const group of REVIEW_GROUPS) {
              const page = found(await readPage(s, id, { group }));
              unseen += page.notOpen?.rows ?? 0;

              for (const asked of [
                { group },
                { group, search: "mailbox2x" },
                { group, reason: "shared_mailbox" },
              ]) {
                const rows = await allRows(s, id, asked);
                listed.push(z.json().parse(rows.map(({ row }) => row)));
              }
            }

            return { listed, unseen };
          };

          people.hide("Mailbox2x");
          const before = await seen();
          people.show("Mailbox2x");
          saved(await s.commands.decideRow(colleague, oneRow(id, 2, choice)));
          people.hide("Mailbox2x");

          expect(before.unseen).toBe(1);
          await expect(seen()).resolves.toEqual(before);
        },
      );

      it("leaves a row the viewer may not see out of the results too, and counts it", async () => {
        const { s, people, id } = await reviewed([
          "Mailbox",
          "Mailbox",
          "Fresh",
          "Fresh",
        ]);

        saved(
          await s.commands.decideReason(
            s.caller(),
            await ofReason(s, id, "shared_mailbox", "add_as_new"),
          ),
        );

        s.answers.next = ({ origin }) =>
          [3, 5].includes(origin.row)
            ? { outcome: "refused", code: "changed_since_check" }
            : undefined;

        await runImport(s, await confirm(s, id));

        const results = async (outcome: string) => {
          const page = await s.queries.readOutcomes(s.caller(), {
            importId: id,
            outcome,
          });

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          return [page.rows.map(({ row }) => row), page.notOpen];
        };

        await expect(results("added")).resolves.toEqual([[2, 4], undefined]);
        await expect(results("not_added")).resolves.toEqual([
          [3, 5],
          undefined,
        ]);

        people.hide("Mailbox2x");
        people.hide("Mailbox3x");

        const notOpen = {
          rows: 1,
          label: "1 more row is about a person you can't open.",
        };

        await expect(results("added")).resolves.toEqual([[4], notOpen]);
        await expect(results("not_added")).resolves.toEqual([[5], notOpen]);
      });

      it("offers a next page after every full page, with hidden rows and without", async () => {
        const pages: Json[] = [];

        for (const hiddenRows of [0, 2]) {
          const kinds = many("Same", 100 + hiddenRows);
          const { s, people, id } = await reviewed(kinds);

          for (let row = 2; row < 2 + hiddenRows; row += 1) {
            people.hide(nameAt(kinds, row));
          }

          const { rows, nextAfterRow, notOpen } = found(
            await readPage(s, id, { group: "no_change" }),
          );

          pages.push([rows.length, nextAfterRow ?? 0, notOpen?.rows ?? 0]);
          await expect(
            readPage(s, id, { group: "no_change", afterRow: 101 + hiddenRows }),
          ).resolves.toEqual({
            ...NO_ROWS,
            notOpen:
              hiddenRows === 0
                ? undefined
                : {
                    rows: 2,
                    label: "2 more rows are about people you can't open.",
                  },
          });
        }

        expect(pages).toEqual([
          [100, 101, 0],
          [100, 103, 0],
        ]);
      });

      it("finds a row that comes after many hidden ones", async () => {
        const kinds: readonly KindName[] = [
          "Loose",
          ...many("Mailbox", 120),
          "Loose",
        ];

        const { s, people, id } = await reviewed(kinds);

        for (let row = 3; row <= 122; row += 1) {
          people.hide(nameAt(kinds, row));
        }

        await expect(
          readPage(s, id, { group: "needs_decision" }),
        ).resolves.toMatchObject({
          rows: [{ row: 2 }, { row: 123 }],
          nextAfterRow: undefined,
          notOpen: { rows: 120 },
        });
      });

      it("counts for each reason the rows this viewer may decide, and what each choice would decide", async () => {
        const { s, people, id } = await reviewed([
          "Mailbox",
          "Mailbox",
          "Mailbox",
          "Unfit",
          "Stuck",
          "Taken",
          "Loose",
          "Mailbox",
          "Taken",
        ]);

        people.hide("Mailbox2x");
        people.hide("Taken7x");
        people.hide("Taken10x");
        saved(
          await s.commands.decideRow(s.caller(), oneRow(id, 3, "leave_out")),
        );

        const page = found(await readPage(s, id, { group: "needs_decision" }));

        const choices = (asNew: number, asMatch: number, out: number) => [
          { choice: "add_as_new", label: "Add as a new person", rows: asNew },
          {
            choice: "use_match",
            label: "Use the person in Asym",
            rows: asMatch,
          },
          { choice: "leave_out", label: "Leave out", rows: out },
        ];

        expect(page.reasons).toEqual([
          {
            code: "shared_mailbox",
            happened: "This email address is marked as shared.",
            nextStep:
              "Decide if this person is already in Asym. If you add someone as new, any email address already in Asym stays with its current holder.",
            rows: 4,
            choices: choices(3, 3, 4),
          },
          {
            code: "uncertain_match",
            happened: "This person may already be in Asym.",
            nextStep:
              "Decide if this is the same person. If you add someone as new, any email address already in Asym stays with its current holder.",
            rows: 1,
            choices: choices(1, 0, 1),
          },
        ]);

        for (const { code, choices: offered } of page.reasons ?? []) {
          for (const { choice, rows } of offered ?? []) {
            const {
              s: other,
              people: known,
              id: copy,
            } = await reviewed([
              "Mailbox",
              "Mailbox",
              "Mailbox",
              "Unfit",
              "Stuck",
              "Taken",
              "Loose",
              "Mailbox",
              "Taken",
            ]);

            known.hide("Mailbox2x");
            saved(
              await other.commands.decideRow(
                other.caller(),
                oneRow(copy, 3, "leave_out"),
              ),
            );
            await expect(
              other.commands.decideReason(
                other.caller(),
                await ofReason(other, copy, code, choice),
              ),
              `${code}, ${choice}`,
            ).resolves.toMatchObject({ decided: rows });
          }
        }

        for (const asked of [
          { group: "needs_decision", afterRow: 5 },
          { group: "needs_decision", reason: "shared_mailbox" },
          { group: "needs_decision", search: "x" },
          { group: "left_out" },
        ]) {
          await expect(readPage(s, id, asked)).resolves.toMatchObject({
            reasons: undefined,
          });
        }

        s.take("imports.prepare");
        expect(
          found(await readPage(s, id, { group: "needs_decision" })).reasons,
        ).toMatchObject([
          {
            code: "shared_mailbox",
            nextStep: "Decide if this person is already in Asym.",
            rows: 4,
            choices: undefined,
          },
          {
            code: "uncertain_match",
            nextStep: "Decide if this is the same person.",
            rows: 1,
            choices: undefined,
          },
        ]);
      });

      it("speaks of the email address only when the import brings one", async () => {
        const s = stage(world);
        knownPeople(s);

        const { id } = await toReview(
          s,
          fileOf(["Loose"]),
          1,
          MATCHES.map((match) =>
            match.field === "email"
              ? { column: match.column, field: null, reason: "not_needed" }
              : match,
          ),
        );

        await expect(
          readPage(s, id, { group: "needs_decision" }),
        ).resolves.toMatchObject({
          reasons: [
            {
              code: "uncertain_match",
              nextStep: "Decide if this is the same person.",
              rows: 1,
            },
          ],
        });
      });

      it("offers a choice only to somebody who may prepare, and only before Confirm", async () => {
        const { s, id } = await reviewed(["Unfit", "Mailbox", "Fresh"]);

        for (const row of [2, 3]) {
          saved(
            await s.commands.decideRow(
              s.caller(),
              oneRow(id, row, "leave_out"),
            ),
          );
        }

        const offered = async () => {
          const rows = await allRows(s, id, { group: "left_out" });

          return rows.map(({ choices, notPossible, decision: made }) => [
            choices?.length,
            notPossible?.length,
            made?.choice,
          ]);
        };

        await expect(offered()).resolves.toEqual([
          [2, 1, "leave_out"],
          [3, 0, "leave_out"],
        ]);
        saved(await confirm(s, id));
        await expect(offered()).resolves.toEqual([
          [undefined, undefined, "leave_out"],
          [undefined, undefined, "leave_out"],
        ]);

        const { s: other, id: open } = await reviewed(["Unfit"]);
        other.take("imports.prepare");
        await expect(
          allRows(other, open, { group: "needs_decision" }),
        ).resolves.toMatchObject([
          {
            reason: { code: "shared_mailbox" },
            choices: undefined,
            notPossible: undefined,
          },
        ]);
      });

      it("reads the end of a long group without reading its rows again, and asks about 1,000 people at most", async () => {
        const kinds = [...many("Same", 1200), ...many("Fresh", 101)];
        const { s, people, id } = await reviewed(kinds);

        for (let row = 2; row <= 1200; row += 1) {
          people.hide(nameAt(kinds, row));
        }

        const read: string[] = [];
        const asked: number[] = [];

        const queries = createImportQueries({
          ...s.ports,
          owners: {
            ...s.owners,
            sightOf: async (viewer, records) => {
              asked.push(records.length);

              return await s.owners.sightOf(viewer, records);
            },
          },
          openReview: (person) => {
            const review = s.ports.openReview?.(person);

            if (review === undefined) {
              throw new Error("No review");
            }

            return {
              ...review,
              readRows: async (args) => {
                read.push(`rows after ${args.p_after_row}`);

                return await review.readRows(args);
              },
              readRecords: async (args) => {
                read.push("records");

                return await review.readRecords(args);
              },
            };
          },
        });

        const page = async (group: ReviewGroup, afterRow: number) =>
          found(
            await queries.readRows(s.caller(), {
              importId: id,
              planRevision: 1,
              group,
              afterRow,
            }),
          );

        await expect(page("new", 1301)).resolves.toMatchObject({
          rows: { length: 1 },
          notOpen: undefined,
        });
        expect(asked).toEqual([]);
        expect(read).toEqual(["rows after 1301", "records"]);
        read.splice(0);

        await expect(page("no_change", 1200)).resolves.toMatchObject({
          rows: { length: 1 },
          notOpen: { rows: 1199 },
        });
        expect(read).toEqual(["rows after 1200", "records"]);
        expect(Math.max(...asked)).toBe(1000);

        people.hide(nameAt(kinds, 1201));
        read.splice(0);
        await expect(page("no_change", 0)).resolves.toMatchObject({
          rows: [],
          nextAfterRow: undefined,
          notOpen: { rows: 1200 },
        });
        expect(read).toEqual(["rows after 0", "records"]);
      });

      it("searches the whole group in the file's own words, and never in what Asym knows", async () => {
        const kinds = [...many("Fresh", 130), ...many("Filled", 2)];
        const { s, people, id } = await reviewed(kinds);
        people.hide(nameAt(kinds, 132));

        await expect(
          readPage(s, id, { group: "new", search: "FRESH125x" }),
        ).resolves.toMatchObject({ rows: [{ row: 125 }] });
        await expect(
          readPage(s, id, { group: "fill_in", search: "filled132x" }),
        ).resolves.toEqual(NO_ROWS);
        await expect(
          readPage(s, id, { group: "fill_in", search: "filled133x" }),
        ).resolves.toMatchObject({ rows: [{ row: 133 }] });

        for (const search of [NOW_VALUE, "result@asym", "Person", "%", "_"]) {
          await expect(
            readPage(s, id, { group: "fill_in", search }),
            search,
          ).resolves.toEqual(NO_ROWS);
        }
      });

      it("gives a viewer who may not prepare imports no cell, no file name and no search", async () => {
        const { s, people, id } = await reviewed(KIND_NAMES);

        people.hide(personName("Filled", 8), {
          sight: "alias",
          alias: "Protected person 7",
        });
        s.take("imports.prepare");

        const shown = [
          await view(s, id),
          ...(await Promise.all(
            REVIEW_GROUPS.map(async (group) => await allRows(s, id, { group })),
          )),
        ];

        const text = JSON.stringify(shown);

        for (const value of [
          "file.example.org",
          "Reyes",
          "Fresh2x",
          "people of may",
          NOW_VALUE,
        ]) {
          expect(text).not.toContain(value);
        }

        expect(text).not.toContain("Protected person 7");

        for (const asked of [{ search: "Reyes" }, { problem: "totals_row" }]) {
          await expect(
            readPage(s, id, { group: "new", ...asked }),
          ).resolves.toEqual(refused("access_refused"));
        }

        s.take("imports.view");
        await expect(readPage(s, id, { group: "new" })).resolves.toEqual(
          refused("access_refused"),
        );
      });

      it("answers another ministry as if the import never existed", async () => {
        const { s, id } = await reviewed(["Mailbox"]);
        const other: Stage = { ...s, caller: () => s.caller(world.B) };

        await expect(
          readPage(other, id, { group: "needs_decision" }),
        ).resolves.toEqual(refused("import_not_found"));
        await expect(
          other.commands.decideRow(other.caller(), oneRow(id, 2, "leave_out")),
        ).resolves.toEqual(refused("import_not_found"));
      });

      it.each([
        { group: "other" },
        { group: "new", reason: "other" },
        { group: "new", planRevision: "1" },
        { group: "new", tenantId: "x" },
        { group: "new", search: "x".repeat(201) },
      ])("refuses a question it does not know: %o", async (asked) => {
        const { s, id } = await reviewed(["Fresh"]);

        await expect(readPage(s, id, asked)).resolves.toEqual(
          refused("request_refused"),
        );
      });
    });
  });
}
