import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { createImportPeople } from "../../../../packages/api/src/admin/imports-migration/import-people";
import type { PersonFound } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { workflowChunkEvent } from "../../../../packages/api/src/workflows/events";
import { deliver, drain, recover } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { scan } from "../issue-2557/job-scenarios";
import { csv, idOf, knownPeople } from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";
import { openPeopleList } from "./people-list";
import { viewOf } from "./rename-scenarios";

type Row = Readonly<Record<string, string>>;

const LAST_ATTEMPT = 4;
const NOBODY_KNOWS = { outcome: "refused", code: "import_not_found" };

export const peopleIn = async (
  { ports, caller }: Pick<Stage, "caller" | "ports">,
  importId: string,
) => {
  const source = createImportPeople(ports);
  const people: string[] = [];
  let after: string | undefined;

  do {
    const page = await source.read(caller(), importId, after);

    if (page.outcome === "refused") {
      throw new Error(page.code);
    }

    people.push(...page.people);
    after = page.nextAfter;
  } while (after !== undefined);

  return people;
};

export function describeImportPeople(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;
    let people: ReturnType<typeof knownPeople>;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
      s = stage(world);
      people = knownPeople(s);
    });

    const jobOf = () =>
      createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: REGISTRY,
      });

    const planned = async (rows: readonly Row[], source?: string) => {
      const { file, columns } = csv(rows);

      return await checkRows(
        s,
        target(
          saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(await toColumns(s, file, 1)),
              columns,
              ...(source !== undefined && { source: { name: source } }),
            }),
          ),
        ),
      );
    };

    const confirm = async (importId: string) => {
      const confirmed = await pressConfirm(s, importId);

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);
    };

    const drainAll = async (job = jobOf(), work = world.work) =>
      await drain(work, job, s.planBox);

    const imported = async (rows: readonly Row[]) => {
      const { id } = await planned(rows);
      await confirm(id);
      await drainAll();

      return id;
    };

    const addedIn = (importId: string, ...rows: readonly number[]) =>
      rows.map((row) => {
        const id = s.people.get(`${world.A}/import/${importId}/row/${row}`);

        if (id === undefined) {
          throw new Error(`Row ${row} added nobody`);
        }

        return id;
      });

    const expectPeople = async (
      importId: string,
      ...expected: readonly string[]
    ) => {
      await expect(peopleIn(s, importId)).resolves.toEqual(
        expected.toSorted((one, other) => (one < other ? -1 : 1)),
      );
    };

    const refuseWrite = (
      port: string,
      code: "changed_since_check" | "restriction_not_saved",
      about: (asked: {
        readonly personId: string;
        readonly restriction: string | undefined;
      }) => boolean,
    ) => {
      s.crm.hooks.answer = ({ port: called, request }) =>
        called === port &&
        about({
          personId: "record" in request ? request.record.id : request.personId,
          restriction:
            "restriction" in request ? request.restriction : undefined,
        })
          ? { outcome: "refused", code }
          : undefined;
    };

    it("lists whom the import added or changed, each person once, and nobody else", async () => {
      for (const name of ["Filled", "Refused", "Held", "Gone"]) {
        people.know(name);
      }

      people.know("Kept", { employer: "South" });
      people.know("Same", { employer: "North" });
      people.know("Untouched", { employer: "South" });
      s.answers.staff = (id) => id === idOf("Held");
      const { match } = s.answers;
      s.answers.match = (asked) =>
        asked.values.some(({ value }) => value === "Gone")
          ? { match: "left_out" }
          : (match?.(asked) ?? { match: "none" });
      refuseWrite(
        "fillInPerson",
        "changed_since_check",
        ({ personId }) => personId === idOf("Refused"),
      );
      s.answers.next = ({ values }) =>
        values.some(({ value }) => value === "Nobody")
          ? { outcome: "refused", code: "owner_refused" }
          : undefined;

      const { id } = await planned([
        { first_name: "Ana", employer: "North", phone: "" },
        { first_name: "Filled", employer: "North", phone: "" },
        { first_name: "Filled", employer: "", phone: "+1 555 010 0001" },
        { first_name: "Kept", employer: "North", phone: "+1 555 010 0002" },
        { first_name: "Same", employer: "North", phone: "" },
        { first_name: "Untouched", employer: "North", phone: "" },
        { first_name: "Refused", employer: "North", phone: "" },
        { first_name: "Nobody", employer: "North", phone: "" },
        { first_name: "Held", employer: "North", phone: "" },
        { first_name: "Gone", employer: "North", phone: "" },
      ]);

      await confirm(id);
      await drainAll();

      await expect(world.outcomes(id)).resolves.toMatchObject([
        { row_number: 2, outcome: "added", changed_record_id: null },
        { outcome: "filled_in", changed_record_id: idOf("Filled") },
        { outcome: "filled_in", changed_record_id: idOf("Filled") },
        { outcome: "kept", changed_record_id: idOf("Kept") },
        { outcome: "not_filled_in", changed_record_id: null },
        { outcome: "not_added", changed_record_id: null },
      ]);
      await expectPeople(id, ...addedIn(id, 2), idOf("Filled"), idOf("Kept"));
    });

    it("lists a person for whom one restriction was saved and the next was refused", async () => {
      people.know("Part");
      people.know("None");
      refuseWrite(
        "restrictPerson",
        "restriction_not_saved",
        ({ personId, restriction }) =>
          personId === idOf("None") || restriction === "no_contact",
      );

      const id = await imported([
        { first_name: "Part", no_mail: "yes", no_contact: "yes" },
        { first_name: "None", no_mail: "yes", no_contact: "yes" },
      ]);

      await expect(world.outcomes(id)).resolves.toMatchObject([
        { outcome: "not_filled_in", reason_code: "restriction_partly_saved" },
        { outcome: "not_filled_in", reason_code: "restriction_not_saved" },
      ]);
      await expectPeople(id, idOf("Part"));
    });

    describe("a link to a source ID", () => {
      let bindings: ReturnType<typeof boundSources>;

      beforeEach(() => {
        bindings = boundSources();
        s = stage(world, undefined, bindings);
        people = knownPeople(s);
        s.answers.revision = (id) => `r${s.crm.personOf(id).version}`;
        s.answers.find = ({ values }): PersonFound => {
          const name =
            values.find(({ field }) => field === "first_name")?.value ?? "";

          return people.knows(name)
            ? {
                found: "one_person",
                record: {
                  id: idOf(name),
                  revision: `r${s.crm.personOf(idOf(name)).version}`,
                  firstName: "agrees",
                },
              }
            : { found: "nobody" };
        };
      });

      const boundJob = () =>
        createPeopleImportJob({
          owners: s.owners,
          sources: bindings.sources,
          access: s.ports.access,
          registry: REGISTRY,
        });

      it("alone puts nobody in the list and gives the page no link", async () => {
        people.know("Linked");
        s.crm.hooks.answer = ({ port }) =>
          port === "keepOptInEvidence"
            ? { outcome: "refused", code: "owner_refused" }
            : undefined;

        const { id } = await planned(
          [{ first_name: "Linked", donor: "D-1", opted_in: "2021-04-01" }],
          "SiteStacker",
        );

        await confirm(id);
        await drainAll(boundJob());
        await expect(world.outcomes(id)).resolves.toMatchObject([
          {
            outcome: "not_filled_in",
            reason_code: "row_unfinished",
            changed_record_id: null,
          },
        ]);
        await expectPeople(id);
        await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");
      });

      it("beside a saved value lists the person", async () => {
        people.know("Linked");

        const { id } = await planned(
          [{ first_name: "Linked", donor: "D-1", employer: "North" }],
          "SiteStacker",
        );

        await confirm(id);
        await drainAll(boundJob());
        await expectPeople(id, idOf("Linked"));
      });
    });

    const failingAt = (...failing: readonly string[]): WorkflowWorld => ({
      ...world.work,
      rpc: async (name, args) => {
        if (failing.includes(name)) {
          throw new Error("The worker died");
        }

        return await world.work.rpc(name, args);
      },
    });

    const nextEvent = () => {
      const event = s.planBox.events.shift();

      if (event === undefined) {
        throw new Error("No event was sent");
      }

      return event;
    };

    const die = async (work = world.work, attempt = 0) => {
      await expect(
        deliver(work, jobOf(), s.planBox, nextEvent(), attempt),
      ).rejects.toThrow();
    };

    const takeUpAgain = async () => {
      await scan(world, s.planBox);
      await world.work.expireLeases();
      await recover(world.work, s.planBox, { jobs: [jobOf()] });

      const events = s.planBox.events
        .splice(0)
        .filter(
          ({ data }) =>
            workflowChunkEvent.parse(data).subject.type === "import",
        );

      s.planBox.events.push(...events);
    };

    const stop = async (importId: string) => {
      const answer = await s.commands.end(s.caller(), {
        operationId: randomUUID(),
        importId,
        wish: "stop",
      });

      if (answer.outcome === "refused") {
        throw new Error(answer.code);
      }

      if (answer.job !== undefined) {
        await sendJob(answer.job, s.planBox.dispatcher);
      }
    };

    const goOn = async (importId: string) => {
      const answer = await s.commands.resume(
        s.caller(),
        target(await readImport(s, importId)),
      );

      if (answer.outcome === "refused" || answer.job === undefined) {
        throw new Error("The import did not go on");
      }

      await sendJob(answer.job, s.planBox.dispatcher);
    };

    const expectStopped = async (importId: string, reason?: string) => {
      const { status, stopped } = await readImport(s, importId);

      expect(status).toMatch(/^(?:failed|needs_attention|stopped)$/u);

      if (reason !== undefined) {
        expect(stopped).toBe(reason);
      }
    };

    it("lists people whose result was only found again after the answer got lost", async () => {
      people.know("Known");

      const { id } = await planned([
        { first_name: "Ana", employer: "North" },
        { first_name: "Known", employer: "North" },
      ]);

      await confirm(id);
      await die(failingAt("record_import_outcomes"));
      await stop(id);
      await expectPeople(id);
      await takeUpAgain();
      await drainAll();
      expect(s.crm.asked).toHaveLength(1);
      await expectPeople(id, ...addedIn(id, 2), idOf("Known"));
    });

    const PART = { first_name: "Part", employer: "North", no_mail: "yes" };

    const failFillIn = () => {
      s.crm.hooks.answer = ({ port }) => {
        if (port === "fillInPerson") {
          throw new Error("The worker died");
        }
      };
    };

    const partSaved = async (attempt = 0) => {
      people.know("Part");
      failFillIn();

      const { id } = await planned([
        { first_name: "Ana", employer: "North", no_mail: "" },
        PART,
      ]);

      await confirm(id);
      await die(world.work, attempt);

      return id;
    };

    describe("a row of which only a part was saved when the import stopped", () => {
      it("brings its person into the list when somebody goes on", async () => {
        const id = await partSaved();
        await stop(id);
        await takeUpAgain();
        await drainAll();
        await expectStopped(id);
        await expect(viewOf(s, id)).resolves.toMatchObject({
          summary: expect.arrayContaining([
            { code: "partly_saved", label: "Partly saved", count: 1 },
          ]) as unknown,
        });
        await expectPeople(id, ...addedIn(id, 2));

        s.crm.hooks.answer = undefined;
        await goOn(id);
        await drainAll();
        await expectPeople(id, ...addedIn(id, 2), idOf("Part"));
      });

      it.each(["protected", "not protected"])(
        "does so too after a stop that no look-up confirmed, with a person who is then %s",
        async (then) => {
          const id = await partSaved();
          await takeUpAgain();
          s.answers.staff = (person) => person === idOf("Part");
          s.crm.hooks.answer = undefined;
          await drainAll();
          await expectStopped(id, "write_not_confirmed");
          await expectPeople(id, ...addedIn(id, 2));

          if (then === "not protected") {
            s.answers.staff = undefined;
          }

          await goOn(id);
          await drainAll();
          await expectPeople(id, ...addedIn(id, 2), idOf("Part"));
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { outcome: "added" },
            then === "protected"
              ? { outcome: "not_filled_in", reason_code: "row_unfinished" }
              : { outcome: "filled_in", reason_code: null },
          ]);
        },
      );

      it("does so too when the workers gave up", async () => {
        const id = await partSaved(LAST_ATTEMPT);
        await drainAll();
        await expectStopped(id, "repeated_failure");
        await expectPeople(id, ...addedIn(id, 2));

        s.crm.hooks.answer = undefined;
        await goOn(id);
        await drainAll();
        await expectPeople(id, ...addedIn(id, 2), idOf("Part"));
      });
    });

    it("lists nobody whose write is still unknown, and lists them once it is known", async () => {
      people.know("Known");

      const { id } = await planned([
        { first_name: "Ana", employer: "North" },
        { first_name: "Known", employer: "North" },
      ]);

      await confirm(id);
      await die(failingAt("record_import_outcomes"));
      s.answers.wrote = () => ({ outcome: "unknown" });
      await stop(id);
      await takeUpAgain();
      await drainAll();
      await expectStopped(id);
      await expectPeople(id);
      await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");

      s.answers.wrote = undefined;
      await goOn(id);
      await drainAll();
      expect(s.crm.asked).toHaveLength(1);
      await expectPeople(id, ...addedIn(id, 2), idOf("Known"));
    });

    it("lists a person whose phone number was saved before they became protected", async () => {
      people.know("Known");

      const { id } = await planned([
        { first_name: "Known", phone: "+1 555 010 0001" },
      ]);

      await confirm(id);
      await die(failingAt("record_import_outcomes"));
      s.answers.wrote = () => ({ outcome: "unknown" });
      await stop(id);
      await takeUpAgain();
      await drainAll();
      s.answers.wrote = undefined;
      s.answers.staff = (person) => person === idOf("Known");
      await goOn(id);
      await drainAll();
      await expectPeople(id, idOf("Known"));
    });

    it("says that a restriction is missing when the person became protected before the next one", async () => {
      people.know("Part");
      s.crm.hooks.answer = ({ port, request }) => {
        if (port === "restrictPerson" && request.restriction === "no_contact") {
          throw new Error("The worker died");
        }
      };

      const { id } = await planned([
        { first_name: "Part", no_mail: "yes", no_contact: "yes" },
      ]);

      await confirm(id);
      await die();
      await stop(id);
      await takeUpAgain();
      await drainAll();
      await expectPeople(id);
      s.answers.staff = (person) => person === idOf("Part");
      await goOn(id);
      await drainAll();
      await expect(world.outcomes(id)).resolves.toMatchObject([
        { outcome: "not_filled_in", reason_code: "restriction_partly_saved" },
      ]);
      await expectPeople(id, idOf("Part"));
    });

    it("lists nobody of whom nothing was saved before they became protected", async () => {
      people.know("Known");

      const { id } = await planned([
        { first_name: "Ana", employer: "North" },
        { first_name: "Known", employer: "North" },
      ]);

      s.crm.hooks.answer = ({ port }) => {
        if (port === "fillInPerson") {
          throw new Error("The worker died");
        }
      };

      await confirm(id);
      await die();
      await stop(id);
      await takeUpAgain();
      await drainAll();
      s.answers.staff = (person) => person === idOf("Known");
      await goOn(id);
      await drainAll();
      await expect(world.outcomes(id)).resolves.toMatchObject([
        { outcome: "added" },
        { outcome: "not_filled_in", reason_code: "changed_since_check" },
      ]);
      await expectPeople(id, ...addedIn(id, 2));
    });

    describe("what the worker says about a row", () => {
      const held = async () => {
        people.know("Known");
        people.know("Kept", { employer: "South" });

        const { id } = await planned([
          { first_name: "Ana", employer: "North", phone: "" },
          { first_name: "Known", employer: "North", phone: "" },
          { first_name: "Kept", employer: "North", phone: "+1 555 010 0001" },
        ]);

        await confirm(id);

        return id;
      };

      const record = async (
        outcomes: readonly Readonly<
          Record<string, string | number | boolean>
        >[],
      ) => {
        const id = await held();
        const real = world.work.rpc;
        const answers: Awaited<ReturnType<typeof real>>[] = [];

        await deliver(
          {
            ...world.work,
            rpc: async (name, args) => {
              if (name !== "record_import_outcomes") {
                return await real(name, args);
              }

              const answer = await real(name, {
                ...args,
                p_outcomes: outcomes.map((outcome) => ({
                  reason_code: null,
                  added_record_id: null,
                  ...outcome,
                })),
              });

              answers.push(answer);

              return answer;
            },
          },
          jobOf(),
          s.planBox,
          nextEvent(),
          0,
        ).catch(() => undefined);

        return { id, answer: answers[0] };
      };

      it.each([
        [
          "a new person",
          {
            row_number: 2,
            outcome: "not_added",
            reason_code: "row_unfinished",
          },
        ],
        [
          "a kept row that saved nothing",
          { row_number: 4, outcome: "kept", saved_with_kept: false },
        ],
        [
          "a row with a reason that says nothing was saved",
          {
            row_number: 3,
            outcome: "not_filled_in",
            reason_code: "changed_since_check",
          },
        ],
      ])("is refused when it names %s as changed", async (_, outcome) => {
        const { id, answer } = await record([{ ...outcome, changed: true }]);

        expect(answer).toMatchObject({ code: "22023" });
        await expect(world.outcomes(id)).resolves.toEqual([]);
      });

      it("stores the person of a filled-in row also without the key", async () => {
        const { id, answer } = await record([
          { row_number: 3, outcome: "filled_in" },
          { row_number: 4, outcome: "kept", saved_with_kept: true },
        ]);

        expect(answer).toMatchObject({ data: { outcome: "recorded" } });
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { row_number: 3, changed_record_id: idOf("Known") },
          { row_number: 4, changed_record_id: null },
        ]);
      });
    });

    it("lists the same people after the rows of the plan are deleted", async () => {
      people.know("Known");

      const id = await imported([
        { first_name: "Ana", employer: "North" },
        { first_name: "Known", employer: "North" },
      ]);

      const before = await peopleIn(s, id);
      expect(before).toHaveLength(2);
      await world.sweepRows(id);
      await expect(peopleIn(s, id)).resolves.toEqual(before);
      await expect(viewOf(s, id)).resolves.toHaveProperty("peopleLink");
    });

    it("gives one answer for a foreign import, an unknown one and a person without Data Tools", async () => {
      const id = await imported([{ first_name: "Ana", employer: "North" }]);
      const source = createImportPeople(s.ports);

      await expect(source.read(s.caller(world.B), id)).resolves.toEqual(
        NOBODY_KNOWS,
      );
      await expect(source.read(s.caller(), randomUUID())).resolves.toEqual(
        NOBODY_KNOWS,
      );
      await expect(source.read(s.caller(), "people")).resolves.toEqual(
        NOBODY_KNOWS,
      );

      s.take("imports.run");
      s.take("imports.prepare");
      await expect(source.read(s.caller(), id)).resolves.toMatchObject({
        outcome: "found",
      });
      s.take("imports.view");
      await expect(source.read(s.caller(), id)).resolves.toEqual(NOBODY_KNOWS);
    });

    describe("the link on the import's page", () => {
      it("appears after the end, for View and with hidden values too", async () => {
        const { id } = await planned([
          { first_name: "Ana", employer: "North" },
        ]);

        await confirm(id);
        await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");
        await drainAll();

        const peopleLink = { path: `/crm/people?import=${id}` };
        await expect(viewOf(s, id)).resolves.toMatchObject({ peopleLink });
        await expect(
          s.queries.readImport(s.caller(), id, { hidden: true }),
        ).resolves.toMatchObject({ peopleLink });
        s.take("imports.run");
        s.take("imports.prepare");
        await expect(viewOf(s, id)).resolves.toMatchObject({ peopleLink });
      });

      it("goes away while the import runs again", async () => {
        const rows = Array.from({ length: 101 }, (_value, index) => ({
          first_name: `New${index}`,
          employer: "North",
        }));

        const { id } = await planned(rows);
        await confirm(id);
        await deliver(world.work, jobOf(), s.planBox, nextEvent(), 0);
        await stop(id);
        await drainAll();
        await expect(viewOf(s, id)).resolves.toHaveProperty("peopleLink");
        await goOn(id);
        await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");
        await drainAll();
        await expect(viewOf(s, id)).resolves.toHaveProperty("peopleLink");
      });

      it("stays away when the People list gives no usable address", async () => {
        const id = await imported([{ first_name: "Ana", employer: "North" }]);

        const without = async () => {
          await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");
        };

        s.answers.peopleOf = () => ({ sight: "hidden" });
        await without();
        s.answers.peopleOf = () => ({ sight: "seen", path: "//example.org" });
        await without();
        s.answers.peopleOf = () => {
          throw new Error("The People list is away");
        };

        await without();

        s.answers.peopleOf = undefined;
        await expect(viewOf(s, id)).resolves.toHaveProperty("peopleLink");
        const { peopleOf: _left, ...owners } = s.owners;
        await expect(
          createImportQueries({ ...s.ports, owners }).readImport(
            s.caller(),
            id,
          ),
        ).resolves.not.toHaveProperty("peopleLink");
      });
    });

    describe("the People list with this filter", () => {
      it("shows the import's name and way back, and only people this viewer may see", async () => {
        for (const name of [
          "Seen",
          "Hidden",
          "Alias",
          "First",
          "Second",
          "Erased",
        ]) {
          people.know(name);
        }

        const id = await imported(
          ["Seen", "Hidden", "Alias", "First", "Second", "Erased"].map(
            (name) => ({ first_name: name, employer: "North" }),
          ),
        );

        const directory = {
          survivorOf: (person: string) =>
            person === idOf("First") ? idOf("Second") : person,
          isErased: (person: string) => person === idOf("Erased"),
        };

        people.hide("Hidden");
        s.answers.sight = (person) =>
          person === idOf("Hidden")
            ? { sight: "hidden" }
            : {
                sight: "seen",
                label:
                  ["Seen", "Second"].find((name) => idOf(name) === person) ??
                  "Protected Person",
                now: [],
              };

        const { name } = await viewOf(s, id);

        await expect(openPeopleList(s, directory, id)).resolves.toEqual({
          filter: {
            label: `Added or changed by ${name}`,
            back: `/data-tools/imports/${id}`,
          },
          people: ["Protected Person", "Second", "Seen"],
        });
      });

      it("knows no such filter without Data Tools, for a foreign import or an unknown one", async () => {
        const id = await imported([{ first_name: "Ana", employer: "North" }]);

        const directory = {
          survivorOf: (person: string) => person,
          isErased: () => false,
        };

        const none = { filter: undefined, people: [] };
        await expect(
          openPeopleList(s, directory, randomUUID()),
        ).resolves.toEqual(none);
        await expect(
          openPeopleList(s, directory, id, world.B),
        ).resolves.toEqual(none);
        s.take("imports.run");
        s.take("imports.prepare");
        s.take("imports.view");
        await expect(openPeopleList(s, directory, id)).resolves.toEqual(none);
      });
    });
  });
}
