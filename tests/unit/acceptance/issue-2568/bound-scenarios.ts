import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { PERSON_REFUSALS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type {
  ImportOwners,
  PersonFound,
  RecordVersion,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { RowOutcome } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { deliver, drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  readImport,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
  pressConfirm,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import { boundSources } from "../issue-2569/people";
import { csv, idOf, knownPeople } from "./known-people";

type Row = Readonly<Record<string, string>>;

const CHANGED = "changed_since_check";

const NOT_SAVED = "Your file says yes under No mail. We didn't save that.";

const MIXED: readonly Row[] = [
  { first_name: "New", donor: "D-1", phone: "555-0101" },
  { first_name: "Fill", donor: "D-2", phone: "555-0102" },
  { first_name: "Part", donor: "D-3", employer: "North", phone: "555-0103" },
  { first_name: "Use", donor: "D-4", phone: "555-0104" },
  { first_name: "Plain", donor: "", phone: "555-0105" },
];

const HIDDEN = "hidden from the person who started it";

const hide = ({ answers }: Stage, id: string) => {
  const { sight } = answers;

  answers.sight = (person, viewer) =>
    person === id
      ? { sight: "hidden" }
      : (sight?.(person, viewer) ?? { sight: "hidden" });
};

const guards = [
  [
    "a member of staff",
    ({ answers }: Stage, id: string) => {
      answers.staff = (person) => person === id;
    },
  ],
  [
    "deceased",
    ({ answers }: Stage, id: string) => {
      answers.deceased = (person) => person === id;
    },
  ],
  [HIDDEN, hide],
] as const;

export function describeBound(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let bindings: ReturnType<typeof boundSources>;
    let s: Stage;
    let people: ReturnType<typeof knownPeople>;
    const uncertain = new Set<string>();

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      bindings = boundSources();
      s = stage(world, undefined, bindings);
      people = knownPeople(s);
      uncertain.clear();

      const versionOf = (id: string): RecordVersion => ({
        id,
        revision: `r${s.crm.personOf(id).version}`,
      });

      s.answers.revision = (id) => versionOf(id).revision;

      s.answers.find = ({ values }): PersonFound => {
        const name = values.find(({ field }) => field === "first_name")?.value;

        if (name === undefined || !people.knows(name)) {
          return { found: "nobody" };
        }

        return {
          found: "one_person",
          record: {
            ...versionOf(idOf(name)),
            firstName: uncertain.has(name) ? "differs" : "agrees",
          },
        };
      };
    });

    const plan = async (rows: readonly Row[], addressService?: boolean) => {
      const { file, columns } = csv(rows);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(await toColumns(s, file, 1)),
          columns,
          source: { name: "Sitestacker" },
          addressService,
        }),
      );

      return await checkRows(s, target(confirmed));
    };

    const decide = async (
      importId: string,
      row: number,
      choice: string,
      recordId?: string,
    ) => {
      const decided = await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision: 1,
        row,
        seenDecision: null,
        ...(recordId && { recordId }),
        choice,
      });

      expect(decided.outcome).not.toBe("refused");
    };

    const run = async (importId: string, owners?: Partial<ImportOwners>) => {
      const confirmed = await pressConfirm(s, importId, { planRevision: 1 });

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);

      return await drain(
        world.work,
        createPeopleImportJob({
          owners: { ...s.owners, ...owners },
          sources: bindings.sources,
          access: s.ports.access,
          registry: REGISTRY,
        }),
        s.planBox,
      );
    };

    const importJob = () =>
      createPeopleImportJob({
        owners: s.owners,
        sources: bindings.sources,
        access: s.ports.access,
        registry: REGISTRY,
      });

    const stored = async (importId: string) =>
      (await world.outcomes(importId)).map(
        ({ row_number: row, outcome, reason_code: reason }) => [
          row,
          outcome,
          reason,
        ],
      );

    const outcomesOf = async (importId: string, outcome: RowOutcome) => {
      const found = await s.queries.readOutcomes(s.caller(), {
        importId,
        outcome,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found.rows;
    };

    const boundIds = () =>
      Object.fromEntries(
        bindings.saved().map(({ sourceId, target: { id } }) => [sourceId, id]),
      );

    const bindId = async (sourceId: string, personId: string) => {
      await bindings.owners.bindingCommand.record({
        namespace: {
          tenantId: world.A,
          environment: "preview",
          sourceSystem: "sitestacker",
          installation: "main",
          mode: "live",
        },
        recordFamily: "person",
        sourceId,
        bindingRole: "person_1",
        target: { kind: "person", id: personId },
        actorId: randomUUID(),
        runId: randomUUID(),
      });
    };

    const bindTo = async (
      importId: string,
      sourceId: string,
      personId: string,
    ) => {
      expect((await readImport(s, importId)).sourceNamespaceId).toBeDefined();
      await bindId(sourceId, personId);
    };

    const merge = (from: string, into: string) => {
      bindings.merge(
        world.A,
        { kind: "person", id: from },
        { kind: "person", id: into },
      );
    };

    const phonesOf = (name: string) =>
      s.crm
        .personOf(idOf(name))
        .details.flatMap(({ field, values }) =>
          field === "phone" ? values : [],
        );

    const askedToWrite = (name: string) =>
      s.crm.asked.filter(
        ({ request }) =>
          ("record" in request ? request.record.id : request.personId) ===
          idOf(name),
      );

    const nothingWritten = (name: string) => {
      const { details, evidence, fields, households, restrictions } =
        s.crm.personOf(idOf(name));

      expect({
        details,
        evidence,
        employer: fields.get("employer")?.value,
        households: [...households],
        restrictions: [...restrictions],
      }).toEqual({
        details: [],
        evidence: [],
        employer: undefined,
        households: [],
        restrictions: [],
      });
    };

    const mixed = async () => {
      people.know("Fill");
      people.know("Part", { employer: "South" });
      people.know("Use");
      uncertain.add("Use");
      const { id } = await plan(MIXED);
      await decide(id, 5, "use_match");

      return id;
    };

    describe("the source ID of a row", () => {
      it("binds everybody the import writes to, and nobody without one", async () => {
        const id = await mixed();
        await run(id);

        await expect(stored(id)).resolves.toEqual([
          [2, "added", null],
          [3, "filled_in", null],
          [4, "kept", null],
          [5, "filled_in", null],
          [6, "added", null],
        ]);
        expect(boundIds()).toEqual({
          "D-1": s.people.get(`${world.A}/import/${id}/row/2`),
          "D-2": idOf("Fill"),
          "D-3": idOf("Part"),
          "D-4": idOf("Use"),
        });
        expect(
          bindings
            .saved()
            .map(({ actorId, bindingRole, runId }) => [
              bindingRole,
              actorId,
              runId,
            ]),
        ).toEqual(
          Array.from({ length: 4 }, () => [
            "person_1",
            world.personOf(world.A),
            id,
          ]),
        );
      });

      it.each([
        ["only says no mail", { no_mail: "yes" }],
        ["only brings a day of opting in", { opted_in: "2021-04-01" }],
        ["only brings a household", { household: "H1", second: "Bo" }],
      ])("binds the person of a row that %s", async (_, cells) => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", donor: "D-1", ...cells },
        ]);

        await run(id);

        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
        expect(boundIds()).toEqual({ "D-1": idOf("Ana") });
      });

      const failLast = async (id: string, replay = false) => {
        const confirmed = await pressConfirm(s, id);

        if (confirmed.outcome === "refused" || confirmed.job === undefined) {
          throw new Error("Confirm gave no job");
        }

        await sendJob(confirmed.job, s.planBox.dispatcher);
        const job = importJob();

        if (replay) {
          s.crm.hooks.after = ({ port }) => {
            if (port === "fillInPerson") {
              throw new Error("Binding acknowledgement lost");
            }
          };

          await expect(drain(world.work, job, s.planBox)).rejects.toThrow();
          s.crm.hooks.after = undefined;
          await recoverImport(world, s.planBox);
        }

        const event = s.planBox.events.shift();

        if (event === undefined) {
          throw new Error("No event was sent");
        }

        await expect(
          deliver(world.work, job, s.planBox, event, 4),
        ).rejects.toThrow();
        await drain(world.work, job, s.planBox);
      };

      it.each(["new", "existing", "unspecified"])(
        "checks the binding receipt when saving the only evidence fails (binding: %s)",
        async (binding) => {
          people.know("Ana");

          const { id } = await plan([
            { first_name: "Ana", donor: "D-1", opted_in: "2021-04-01" },
          ]);

          if (binding === "existing") {
            await bindTo(id, "D-1", idOf("Ana"));
          } else if (binding === "unspecified") {
            s.answers.wrote = (identity) =>
              identity.endsWith("/row/2")
                ? {
                    outcome: "written",
                    personId: idOf("Ana"),
                    requested: 0,
                    did: [],
                    effects: [],
                  }
                : undefined;
          }

          s.crm.hooks.before = ({ port }) => {
            if (port === "keepOptInEvidence") {
              throw new Error("Interrupted before evidence");
            }
          };

          await failLast(id);
          expect(boundIds()).toEqual({ "D-1": idOf("Ana") });
          await expect(stored(id)).resolves.toEqual([]);
          await expect(readImport(s, id)).resolves.toMatchObject({
            status: binding === "existing" ? "failed" : "needs_attention",
            partSaved: binding === "new",
            stopped:
              binding === "unspecified"
                ? "write_not_confirmed"
                : "repeated_failure",
          });
        },
      );

      it.each([false, true])(
        "keeps a saved binding after refused evidence and a last-attempt failure on the next row (replay: %s)",
        async (replay) => {
          people.know("Ana");
          people.know("Ben");

          const { id } = await plan([
            { first_name: "Ana", donor: "D-1", opted_in: "2021-04-01" },
            { first_name: "Ben", donor: "D-2", opted_in: "2021-04-02" },
          ]);

          s.crm.hooks.answer = ({ port, request }) => {
            if (port === "fillInPerson" && request.origin.row === 3) {
              throw new Error("Interrupted before the second fill");
            }

            return port === "keepOptInEvidence"
              ? { outcome: "refused", code: "owner_refused" }
              : undefined;
          };

          await failLast(id, replay);
          expect(s.crm.asked.map(({ port }) => port)).toEqual([
            ...(replay ? ["fillInPerson"] : []),
            "fillInPerson",
            "keepOptInEvidence",
            "fillInPerson",
          ]);
          expect(boundIds()).toEqual({ "D-1": idOf("Ana") });
          expect(s.crm.personOf(idOf("Ana")).evidence).toEqual([]);
          await expect(stored(id)).resolves.toEqual([
            [2, "not_filled_in", "row_unfinished"],
          ]);
          await expect(readImport(s, id)).resolves.toMatchObject({
            status: "needs_attention",
            partSaved: true,
            stopped: "repeated_failure",
          });
          const page = await s.queries.readImport(s.caller(), id);

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          expect(page.notice).toContain(
            "A part of at least one row was saved. Rows that are already saved stay. Prepare reversal is the way to take them back.",
          );
        },
      );

      it.each([false, true])(
        "reconciles a saved restriction before a protected retry (unknown: %s)",
        async (unknown) => {
          people.know("Ana");

          const { id } = await plan([
            { first_name: "Ana", donor: "D-1", no_mail: "yes" },
          ]);

          const confirmed = await pressConfirm(s, id);

          if (confirmed.outcome === "refused" || confirmed.job === undefined) {
            throw new Error("Confirm gave no job");
          }

          await sendJob(confirmed.job, s.planBox.dispatcher);
          const job = importJob();
          await expect(
            drain(
              {
                ...world.work,
                rpc: async (name, args) => {
                  if (name === "record_import_outcomes") {
                    throw new Error("No outcome");
                  }

                  return await world.work.rpc(name, args);
                },
              },
              job,
              s.planBox,
            ),
          ).rejects.toThrow();
          expect(s.crm.personOf(idOf("Ana")).restrictions).toContain("no_mail");
          s.answers.staff = () => true;

          if (unknown) {
            s.answers.wrote = () => ({ outcome: "unknown" });
          }

          await recoverImport(world, s.planBox);
          expect(s.planBox.events).toHaveLength(1);
          await drain(world.work, job, s.planBox);
          expect(s.crm.asked).toHaveLength(1);
          await expect(stored(id)).resolves.toEqual(
            unknown ? [] : [[2, "filled_in", null]],
          );
          await expect(readImport(s, id)).resolves.toMatchObject(
            unknown
              ? { status: "needs_attention", stopped: "write_not_confirmed" }
              : { status: "done" },
          );
        },
      );

      it("binds the person when everything of the row turned out to be kept", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", donor: "D-1", employer: "North" },
        ]);

        s.crm.edit(idOf("Ana"), "employer", "Staff entry");
        await run(id);

        await expect(stored(id)).resolves.toEqual([[2, "kept", null]]);
        expect(boundIds()).toEqual({ "D-1": idOf("Ana") });
      });

      it("binds nobody for a row without a change", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", donor: "D-1" },
          { first_name: "New", donor: "D-2" },
        ]);

        await run(id);

        expect(Object.keys(boundIds())).toEqual(["D-2"]);
      });

      const ELSEWHERE = [
        ["a detail", { phone: "555-0199" }, []],
        [
          "a restriction and a detail",
          { phone: "555-0199", no_mail: "yes" },
          [NOT_SAVED],
        ],
        [
          "two restrictions",
          { no_mail: "yes", no_contact: "yes" },
          [
            "Your file says yes under No mail and No contact. We didn't save that.",
          ],
        ],
        ["a day of opting in", { opted_in: "2021-04-01" }, []],
        ["a household", { household: "H1", second: "Bo" }, []],
      ] as const;

      it.each(ELSEWHERE)(
        "that names somebody else since the check refuses the whole row with %s",
        async (_, cells, notes) => {
          people.know("Ana");

          const { id } = await plan([
            { first_name: "Ana", donor: "D-1", ...cells },
            { first_name: "New", donor: "D-2" },
          ]);

          const other = randomUUID();
          await bindTo(id, "D-1", other);
          await run(id);

          nothingWritten("Ana");
          await expect(stored(id)).resolves.toEqual([
            [2, "not_filled_in", CHANGED],
            [3, "added", null],
          ]);
          expect(boundIds()).toMatchObject({ "D-1": other });
          await expect(outcomesOf(id, "not_filled_in")).resolves.toEqual([
            {
              row: 2,
              happened: "We couldn't write everything in this row.",
              nextStep: "Check this person in the People list.",
              notes,
            },
          ]);

          s.take("imports.prepare");
          await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject([
            { notes: [] },
          ]);
        },
      );
    });

    it.each(PERSON_REFUSALS)(
      "nothing of a row is written when the owner refuses to fill it in: %s",
      async (code) => {
        people.know("Ana");

        s.crm.hooks.answer = ({ port }) =>
          port === "fillInPerson" ? { outcome: "refused", code } : undefined;

        const { id } = await plan([
          {
            first_name: "Ana",
            donor: "D-1",
            phone: "555-0101",
            opted_in: "2021-04-01",
            household: "H1",
            second: "Bo",
          },
        ]);

        await run(id);

        expect(s.crm.asked.map(({ port }) => port)).toEqual(["fillInPerson"]);
        nothingWritten("Ana");
        expect(boundIds()).toEqual({});
        await expect(stored(id)).resolves.toEqual([[2, "not_filled_in", code]]);
      },
    );

    describe("two IDs of one system for one person", () => {
      const TWICE: readonly Row[] = [
        { first_name: "Ana", donor: "D-1", phone: "555-0101" },
        { first_name: "Ana", donor: "D-2", phone: "555-0102", no_mail: "yes" },
      ];

      it("in one file: the second row isn't written, and the next file asks", async () => {
        people.know("Ana");
        const { id } = await plan(TWICE);
        await run(id);

        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "not_filled_in", CHANGED],
        ]);
        expect(boundIds()).toEqual({ "D-1": idOf("Ana") });
        expect(phonesOf("Ana")).toEqual(["555-0101"]);
        expect(s.crm.personOf(idOf("Ana")).restrictions.size).toBe(0);
        await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject([
          { row: 3, notes: [NOT_SAVED] },
        ]);

        const { plan: next } = await plan(TWICE.slice(1));
        expect(next?.groups).toMatchObject({ needs_decision: 1, fill_in: 0 });
      });

      it.each([false, true])(
        "from another import since the check, the row isn't written (the other record was merged into them: %s)",
        async (isMerged) => {
          const ana = people.know("Ana");

          const { id } = await plan([
            { first_name: "Ana", donor: "D-2", phone: "555-0101" },
          ]);

          const holder = isMerged ? randomUUID() : ana;
          await bindTo(id, "D-9", holder);

          if (isMerged) {
            merge(holder, ana);
          }

          await run(id);

          nothingWritten("Ana");
          await expect(stored(id)).resolves.toEqual([
            [2, "not_filled_in", CHANGED],
          ]);
          expect(boundIds()).toEqual({ "D-9": holder });
        },
      );

      it("that are both theirs already keep everything working", async () => {
        const ana = people.know("Ana");
        await bindId("D-1", ana);
        await bindId("D-2", ana);
        const { id } = await plan(TWICE);
        await run(id);

        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "filled_in", null],
        ]);
        expect(phonesOf("Ana")).toEqual(["555-0101", "555-0102"]);
      });

      it("one of which came with a record that was merged into them, still fills them in", async () => {
        const ana = people.know("Ana");
        const old = randomUUID();
        await bindId("D-1", old);
        await bindId("D-2", ana);
        merge(old, ana);
        const { id } = await plan(TWICE);
        await run(id);

        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "filled_in", null],
        ]);
        expect(boundIds()).toEqual({ "D-1": old, "D-2": ana });
      });

      it.each([
        ["nothing else", undefined, {}],
        [
          "an address from a change-of-address service",
          true,
          { street: "1 Main St", postcode: "02134" },
        ],
      ])(
        "are fine when somebody chose this person, with %s",
        async (_, addressService, cells) => {
          const ana = people.know("Ana");
          await bindId("D-9", ana);

          const { id } = await plan(
            [{ first_name: "Ana", donor: "D-1", phone: "555-0101", ...cells }],
            addressService,
          );

          await decide(id, 2, "use_match");
          await run(id);

          await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
          expect(boundIds()).toEqual({ "D-1": ana, "D-9": ana });
        },
      );

      it("aren't settled by a decision that was only about an address", async () => {
        people.know("Ana");

        const { id } = await plan(
          [
            { first_name: "Ana", donor: "D-1", street: "1 Main St" },
            { first_name: "Ana", donor: "D-2", street: "2 Main St" },
          ],
          true,
        );

        await decide(id, 2, "use_match");
        await decide(id, 3, "use_match");
        await run(id);

        await expect(stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "not_filled_in", CHANGED],
        ]);
        expect(boundIds()).toEqual({ "D-1": idOf("Ana") });
      });
    });

    describe("choosing one of several matches", () => {
      const rows = [{ first_name: "Ana", donor: "D-1", phone: "555-0101" }];

      const chooseAna = async () => {
        const ana = people.know("Ana");
        const anna = people.know("Anna");

        s.answers.find = () => ({
          found: "several_people",
          records: [
            { id: anna, revision: "r1", firstName: "differs" },
            { id: ana, revision: "r1", firstName: "agrees" },
          ],
        });

        const { id } = await plan(rows);
        await decide(id, 2, "use_match", ana);

        return id;
      };

      it("starts no job when the only chosen person is hidden before Confirm", async () => {
        const id = await chooseAna();
        const requests = await world.work.requests();
        hide(s, idOf("Ana"));

        await expect(pressConfirm(s, id)).resolves.toEqual({
          outcome: "refused",
          code: "no_writable_rows",
        });
        await expect(world.work.requests()).resolves.toEqual(requests);
        expect(s.crm.asked).toEqual([]);
        expect(bindings.saved()).toEqual([]);
        await expect(stored(id)).resolves.toEqual([]);
      });

      it.each(
        guards.flatMap(([who, protect]) =>
          ["Ana", "Anna"].map((name) => [name, who, protect] as const),
        ),
      )("writes nothing when %s becomes %s", async (name, who, protect) => {
        const id = await chooseAna();
        const confirmed = await pressConfirm(s, id);

        if (confirmed.outcome === "refused" || confirmed.job === undefined) {
          throw new Error("Confirm gave no job");
        }

        protect(s, idOf(name));
        await sendJob(confirmed.job, s.planBox.dispatcher);
        const result = await drain(world.work, importJob(), s.planBox);

        expect(s.crm.asked).toEqual([]);
        expect(bindings.saved()).toEqual([]);
        const lostSight = who === HIDDEN;

        if (lostSight) {
          expect(result).toMatchObject([
            { outcome: "stopped", reason: "authority_lost" },
          ]);
        }

        await expect(stored(id)).resolves.toEqual(
          lostSight ? [] : [[2, "not_filled_in", CHANGED]],
        );
        await expect(outcomesOf(id, "not_filled_in")).resolves.toEqual(
          lostSight
            ? []
            : [
                {
                  row: 2,
                  happened: "We couldn't write everything in this row.",
                  nextStep: "Check this person in the People list.",
                  notes: [],
                },
              ],
        );
      });

      it("writes nothing if the unchosen match becomes staff while the import waits", async () => {
        const first = await plan([{ first_name: "Other", donor: "D-9" }]);
        const id = await chooseAna();
        const running = await pressConfirm(s, first.id);

        if (running.outcome === "refused" || running.job === undefined) {
          throw new Error("Confirm gave no job");
        }

        await expect(pressConfirm(s, id)).resolves.toMatchObject({
          import: { status: "waiting_to_start" },
        });
        s.answers.staff = (person) => person === idOf("Anna");
        await sendJob(running.job, s.planBox.dispatcher);
        await drain(world.work, importJob(), s.planBox);

        expect(askedToWrite("Ana")).toEqual([]);
        nothingWritten("Ana");
        expect(boundIds()).not.toHaveProperty("D-1");
        await expect(stored(id)).resolves.toEqual([
          [2, "not_filled_in", CHANGED],
        ]);
      });

      it("checks both once, writes only to the chosen person and recognizes the same match on replay", async () => {
        const id = await chooseAna();
        const asked: string[][] = [];

        await run(id, {
          staffAmong: async (question) => {
            asked.push(question.recordIds.toSorted());

            return await s.owners.staffAmong(question);
          },
        });

        expect(asked).toEqual([[idOf("Ana"), idOf("Anna")].toSorted()]);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
        await expect(plan(rows)).resolves.toMatchObject({
          plan: { updates: 0, groups: { no_change: 1, needs_decision: 0 } },
        });
        expect(s.searched).toHaveLength(1);
        expect(s.crm.asked).toHaveLength(1);
        expect(phonesOf("Ana")).toEqual(["555-0101"]);
        nothingWritten("Anna");
        expect(bindings.saved()).toHaveLength(1);
        expect(boundIds()).toEqual({ "D-1": idOf("Ana") });
      });
    });

    describe("a person who became protected since the check", () => {
      const refusing = guards.filter(([who]) => who !== HIDDEN);

      const cases = refusing.flatMap(([who, protect]) =>
        (["Fill", "Part", "Use"] as const).map(
          (name) => [name, who, protect] as const,
        ),
      );

      it.each(cases)(
        "gets nothing and no binding: %s, who is %s",
        async (name, _who, protect) => {
          const id = await mixed();
          const row = { Fill: 3, Part: 4, Use: 5 }[name];
          const before = structuredClone(s.crm.personOf(idOf(name)));
          protect(s, idOf(name));
          await run(id);

          expect(askedToWrite(name)).toEqual([]);
          expect(s.crm.personOf(idOf(name))).toEqual(before);
          expect(Object.values(boundIds())).not.toContain(idOf(name));
          expect(Object.keys(boundIds())).toHaveLength(3);
          await expect(stored(id)).resolves.toContainEqual([
            row,
            "not_filled_in",
            CHANGED,
          ]);

          const [shown] = await outcomesOf(id, "not_filled_in");
          expect(shown).toEqual({
            row,
            happened: "We couldn't write everything in this row.",
            nextStep: "Check this person in the People list.",
            notes: [],
          });
        },
      );

      const merged = [
        "merged into somebody else",
        ({ crm }: Stage, id: string) => {
          crm.gone.add(id);
        },
      ] as const;

      it.each(["Fill", "Part", "Use"] as const)(
        "ends the whole import before anything is written when the person who started it may not see: %s",
        async (name) => {
          const id = await mixed();
          const confirmed = await pressConfirm(s, id);

          if (confirmed.outcome === "refused" || confirmed.job === undefined) {
            throw new Error("Confirm gave no job");
          }

          s.answers.sight = (recordId) =>
            recordId === idOf(name)
              ? { sight: "hidden" }
              : { sight: "seen", label: "Somebody", now: [] };

          await sendJob(confirmed.job, s.planBox.dispatcher);
          await expect(
            drain(world.work, importJob(), s.planBox),
          ).resolves.toMatchObject([
            { outcome: "stopped", reason: "authority_lost" },
          ]);
          expect(s.crm.asked).toEqual([]);
          expect(boundIds()).not.toContain(idOf(name));
          await expect(stored(id)).resolves.toEqual([]);
        },
      );

      it.each([...refusing, merged])(
        "gets nothing when it happened while the import waited to start: %s",
        async (_, protect) => {
          const first = await plan([{ first_name: "Other", donor: "D-9" }]);
          const id = await mixed();
          const running = await pressConfirm(s, first.id);

          if (running.outcome === "refused" || running.job === undefined) {
            throw new Error("Confirm gave no job");
          }

          await expect(pressConfirm(s, id)).resolves.toMatchObject({
            import: { status: "waiting_to_start" },
          });
          protect(s, idOf("Fill"));
          await sendJob(running.job, s.planBox.dispatcher);
          await drain(world.work, importJob(), s.planBox);

          nothingWritten("Fill");
          expect(Object.values(boundIds())).not.toContain(idOf("Fill"));
          await expect(stored(id)).resolves.toEqual([
            [2, "added", null],
            [3, "not_filled_in", CHANGED],
            [4, "kept", null],
            [5, "filled_in", null],
            [6, "added", null],
          ]);
        },
      );

      it.each([...guards, merged])(
        "gets nothing when it happens between the question of the part and the write: %s",
        async (_, protect) => {
          const id = await mixed();

          s.crm.hooks.before = ({ request }) => {
            if ("record" in request && request.record.id === idOf("Fill")) {
              protect(s, idOf("Fill"));
            }
          };

          await run(id);

          nothingWritten("Fill");
          expect(Object.values(boundIds())).not.toContain(idOf("Fill"));
          await expect(stored(id)).resolves.toContainEqual([
            3,
            "not_filled_in",
            CHANGED,
          ]);
          await expect(stored(id)).resolves.toHaveLength(5);
        },
      );

      it("isn't restricted, and the row says so to who may see the file", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", donor: "D-1", no_mail: "yes" },
        ]);

        s.answers.staff = () => true;
        await run(id);

        nothingWritten("Ana");
        await expect(outcomesOf(id, "not_filled_in")).resolves.toMatchObject([
          { notes: [NOT_SAVED] },
        ]);
      });

      it("is asked about once for a part, together with everybody else in it", async () => {
        const id = await mixed();
        const asked: string[][] = [];

        await run(id, {
          staffAmong: async (question) => {
            asked.push([...question.recordIds].toSorted());

            return await s.owners.staffAmong(question);
          },
        });

        expect(asked).toEqual([
          [idOf("Fill"), idOf("Part"), idOf("Use")].toSorted(),
        ]);
      });
    });

    describe("the same file a second time", () => {
      const again = async (rows: readonly Row[]) => {
        const first = await plan(rows);
        await run(first.id);
        s.crm.asked.length = 0;

        return await plan(rows);
      };

      const PEOPLE: readonly Row[] = [
        { first_name: "Known", donor: "D-1", employer: "North" },
        { first_name: "New", donor: "D-2", employer: "North", tag: "Choir" },
        { first_name: "Newer", donor: "D-3", phone: "555-0101" },
      ];

      it("adds nobody and changes nothing", async () => {
        people.know("Known");
        const count = async () => await Promise.resolve(s.living().length);

        const second = await again(PEOPLE);

        expect(second.plan).toMatchObject({
          rows: 3,
          new: 0,
          updates: 0,
          groups: { no_change: 3, fill_in: 0, needs_decision: 0, kept: 0 },
        });
        await expect(count()).resolves.toBe(2);
        expect(s.crm.asked).toEqual([]);
      });

      it("leaves recorded restrictions alone on a repeat file and writes nothing", async () => {
        people.know("Known");

        const second = await again(
          PEOPLE.map((row, index) => ({
            ...row,
            no_mail: index === 1 ? "no" : "yes",
          })),
        );

        expect(second.plan).toMatchObject({
          rows: 3,
          new: 0,
          updates: 0,
          groups: { no_change: 3, fill_in: 0, needs_decision: 0 },
        });

        expect(s.crm.asked).toEqual([]);

        const partlyRecorded = await plan([
          {
            ...PEOPLE[0],
            first_name: "Known",
            no_mail: "yes",
            no_contact: "yes",
          },
          { ...PEOPLE[2], first_name: "Newer", no_mail: "yes" },
        ]);

        expect(partlyRecorded.plan?.groups).toMatchObject({
          no_change: 1,
          fill_in: 1,
        });
        await run(partlyRecorded.id);
        await expect(stored(partlyRecorded.id)).resolves.toEqual([
          [2, "filled_in", null],
        ]);
        expect(s.crm.asked).toHaveLength(1);
        expect(s.crm.asked[0]).toMatchObject({
          request: { restriction: "no_contact" },
        });
        expect(s.living()).toHaveLength(2);
        expect(bindings.saved()).toHaveLength(3);
      });
    });

    describe("a match by its source ID", () => {
      it.each([
        ["a restriction", { no_mail: "yes" }, "fill_in"],
        ["a restriction that says no", { no_mail: "no" }, "no_change"],
        ["a mark for the main phone", { phone_first: "yes" }, "no_change"],
        ["a household of one", { household: "H1" }, "no_change"],
      ])("with only %s is put in its group", async (_, cells, group) => {
        people.know("Ana");

        const first = await plan([
          { first_name: "Ana", donor: "D-1", tag: "Choir" },
        ]);

        await run(first.id);

        const { plan: counted } = await plan([
          { first_name: "Renamed", donor: "D-1", ...cells },
        ]);

        expect(counted?.groups).toMatchObject({ [group]: 1 });
      });
    });

    describe("two reasons to decide", () => {
      const ADDRESS = { street: "1 Main St", postcode: "02134" };

      it("asks once, for the uncertain match, and says where the address comes from", async () => {
        people.know("Ana");
        uncertain.add("Ana");

        const { id } = await plan(
          [{ first_name: "Ana", donor: "D-1", ...ADDRESS }],
          true,
        );

        const page = await s.queries.readRows(s.caller(), {
          importId: id,
          planRevision: 1,
          group: "needs_decision",
        });

        expect(page).toMatchObject({
          rows: [
            {
              row: 2,
              reason: { code: "first_name_differs" },
              address: { happened: expect.any(String) as unknown },
            },
          ],
          reasons: [{ code: "first_name_differs", rows: 1 }],
        });

        await decide(id, 2, "use_match");
        await run(id);
        await expect(stored(id)).resolves.toEqual([[2, "filled_in", null]]);
      });

      it("files no possible duplicate for a new person who waited only for their address", async () => {
        const { id } = await plan(
          [{ first_name: "New", donor: "D-1", ...ADDRESS }],
          true,
        );

        await decide(id, 2, "add_as_new");
        await run(id);

        await expect(stored(id)).resolves.toEqual([[2, "added", null]]);
        expect(s.filed).toEqual([]);
        await expect(world.duplicates(id)).resolves.toEqual([
          {
            row_number: 2,
            duplicate_id: null,
            duplicate_kind: null,
            other_record_id: null,
          },
        ]);

        const view = await s.queries.readImport(s.caller(), id);
        expect(view).toMatchObject({ filing: false });
      });

      it("files a possible duplicate for its own row, after one that waited only for its address", async () => {
        const ana = people.know("Ana");
        uncertain.add("Ana");

        const { id } = await plan(
          [
            { first_name: "New", donor: "D-1", ...ADDRESS },
            { first_name: "Ana", donor: "D-2" },
          ],
          true,
        );

        await decide(id, 2, "add_as_new");
        await decide(id, 3, "add_as_new");
        await run(id);

        await expect(world.duplicates(id)).resolves.toEqual([
          {
            row_number: 2,
            duplicate_id: null,
            duplicate_kind: null,
            other_record_id: null,
          },
          {
            row_number: 3,
            duplicate_id: expect.any(String) as unknown,
            duplicate_kind: "possible_duplicate",
            other_record_id: ana,
          },
        ]);
      });
    });
  });
}
