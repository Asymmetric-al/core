import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { createImportPeople } from "../../../../packages/api/src/admin/imports-migration/import-people";
import type { PersonFound } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { deliver } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { stage, turnOn } from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { idOf, knownPeople } from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";
import { importRun, LAST_ATTEMPT } from "./import-run";
import type { ImportRun } from "./import-run";
import { openPeopleList } from "./people-list";
import { viewOf } from "./rename-scenarios";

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
    let run: ImportRun;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
      s = stage(world);
      people = knownPeople(s);
      run = importRun(world, s);
    });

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
      run.refuseWrite(
        "fillInPerson",
        "changed_since_check",
        ({ personId }) => personId === idOf("Refused"),
      );
      s.answers.next = ({ values }) =>
        values.some(({ value }) => value === "Nobody")
          ? { outcome: "refused", code: "owner_refused" }
          : undefined;

      const { id } = await run.planned([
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

      await run.confirm(id);
      await run.drainAll();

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
      run.refuseWrite(
        "restrictPerson",
        "restriction_not_saved",
        ({ personId, restriction }) =>
          personId === idOf("None") || restriction === "no_contact",
      );

      const id = await run.imported([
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
        run = importRun(world, s);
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

        const { id } = await run.planned(
          [{ first_name: "Linked", donor: "D-1", opted_in: "2021-04-01" }],
          "SiteStacker",
        );

        await run.confirm(id);
        await run.drainAll(boundJob());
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

        const { id } = await run.planned(
          [{ first_name: "Linked", donor: "D-1", employer: "North" }],
          "SiteStacker",
        );

        await run.confirm(id);
        await run.drainAll(boundJob());
        await expectPeople(id, idOf("Linked"));
      });
    });

    it("lists people whose result was only found again after the answer got lost", async () => {
      people.know("Known");

      const { id } = await run.planned([
        { first_name: "Ana", employer: "North" },
        { first_name: "Known", employer: "North" },
      ]);

      await run.confirm(id);
      await run.die(run.failingAt("record_import_outcomes"));
      await run.stop(id);
      await expectPeople(id);
      await run.takeUpAgain();
      await run.drainAll();
      expect(s.crm.asked).toHaveLength(1);
      await expectPeople(id, ...addedIn(id, 2), idOf("Known"));
    });

    const PART = { first_name: "Part", employer: "North", no_mail: "yes" };

    const partSaved = async (attempt = 0) => {
      people.know("Part");
      run.failFillIn();

      const { id } = await run.planned([
        { first_name: "Ana", employer: "North", no_mail: "" },
        PART,
      ]);

      await run.confirm(id);
      await run.die(world.work, attempt);

      return id;
    };

    describe("a row of which only a part was saved when the import stopped", () => {
      it("brings its person into the list when somebody goes on", async () => {
        const id = await partSaved();
        await run.stop(id);
        await run.takeUpAgain();
        await run.drainAll();
        await run.expectStopped(id);
        await expect(viewOf(s, id)).resolves.toMatchObject({
          summary: expect.arrayContaining([
            { code: "partly_saved", label: "Partly saved", count: 1 },
          ]) as unknown,
        });
        await expectPeople(id, ...addedIn(id, 2));

        s.crm.hooks.answer = undefined;
        await run.goOn(id);
        await run.drainAll();
        await expectPeople(id, ...addedIn(id, 2), idOf("Part"));
      });

      it.each(["protected", "not protected"])(
        "does so too after a stop that no look-up confirmed, with a person who is then %s",
        async (then) => {
          const id = await partSaved();
          await run.takeUpAgain();
          s.answers.staff = (person) => person === idOf("Part");
          s.crm.hooks.answer = undefined;
          await run.drainAll();
          await run.expectStopped(id, "write_not_confirmed");
          await expectPeople(id, ...addedIn(id, 2));

          if (then === "not protected") {
            s.answers.staff = undefined;
          }

          await run.goOn(id);
          await run.drainAll();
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
        await run.drainAll();
        await run.expectStopped(id, "repeated_failure");
        await expectPeople(id, ...addedIn(id, 2));

        s.crm.hooks.answer = undefined;
        await run.goOn(id);
        await run.drainAll();
        await expectPeople(id, ...addedIn(id, 2), idOf("Part"));
      });
    });

    it("lists nobody whose write is still unknown, and lists them once it is known", async () => {
      people.know("Known");

      const { id } = await run.planned([
        { first_name: "Ana", employer: "North" },
        { first_name: "Known", employer: "North" },
      ]);

      await run.confirm(id);
      await run.die(run.failingAt("record_import_outcomes"));
      s.answers.wrote = () => ({ outcome: "unknown" });
      await run.stop(id);
      await run.takeUpAgain();
      await run.drainAll();
      await run.expectStopped(id);
      await expectPeople(id);
      await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");

      s.answers.wrote = undefined;
      await run.goOn(id);
      await run.drainAll();
      expect(s.crm.asked).toHaveLength(1);
      await expectPeople(id, ...addedIn(id, 2), idOf("Known"));
    });

    it("lists a person whose phone number was saved before they became protected", async () => {
      people.know("Known");

      const { id } = await run.planned([
        { first_name: "Known", phone: "+1 555 010 0001" },
      ]);

      await run.confirm(id);
      await run.die(run.failingAt("record_import_outcomes"));
      s.answers.wrote = () => ({ outcome: "unknown" });
      await run.stop(id);
      await run.takeUpAgain();
      await run.drainAll();
      s.answers.wrote = undefined;
      s.answers.staff = (person) => person === idOf("Known");
      await run.goOn(id);
      await run.drainAll();
      await expectPeople(id, idOf("Known"));
    });

    it("says that a restriction is missing when the person became protected before the next one", async () => {
      people.know("Part");
      s.crm.hooks.answer = ({ port, request }) => {
        if (port === "restrictPerson" && request.restriction === "no_contact") {
          throw new Error("The worker died");
        }
      };

      const { id } = await run.planned([
        { first_name: "Part", no_mail: "yes", no_contact: "yes" },
      ]);

      await run.confirm(id);
      await run.die();
      await run.stop(id);
      await run.takeUpAgain();
      await run.drainAll();
      await expectPeople(id);
      s.answers.staff = (person) => person === idOf("Part");
      await run.goOn(id);
      await run.drainAll();
      await expect(world.outcomes(id)).resolves.toMatchObject([
        { outcome: "not_filled_in", reason_code: "restriction_partly_saved" },
      ]);
      await expectPeople(id, idOf("Part"));
    });

    it("lists nobody of whom nothing was saved before they became protected", async () => {
      people.know("Known");

      const { id } = await run.planned([
        { first_name: "Ana", employer: "North" },
        { first_name: "Known", employer: "North" },
      ]);

      s.crm.hooks.answer = ({ port }) => {
        if (port === "fillInPerson") {
          throw new Error("The worker died");
        }
      };

      await run.confirm(id);
      await run.die();
      await run.stop(id);
      await run.takeUpAgain();
      await run.drainAll();
      s.answers.staff = (person) => person === idOf("Known");
      await run.goOn(id);
      await run.drainAll();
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

        const { id } = await run.planned([
          { first_name: "Ana", employer: "North", phone: "" },
          { first_name: "Known", employer: "North", phone: "" },
          { first_name: "Kept", employer: "North", phone: "+1 555 010 0001" },
        ]);

        await run.confirm(id);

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
          run.jobOf(),
          s.planBox,
          run.nextEvent(),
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

      const id = await run.imported([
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
      const id = await run.imported([{ first_name: "Ana", employer: "North" }]);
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
        const { id } = await run.planned([
          { first_name: "Ana", employer: "North" },
        ]);

        await run.confirm(id);
        await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");
        await run.drainAll();

        const peopleLink = { path: `/crm/people?import=${id}` };
        await expect(viewOf(s, id)).resolves.toMatchObject({ peopleLink });
        await expect(
          s.queries.readImport(s.caller(), id, { hidden: true }),
        ).resolves.toMatchObject({ peopleLink });
        s.take("imports.run");
        s.take("imports.prepare");
        await expect(viewOf(s, id)).resolves.toMatchObject({ peopleLink });
      });

      it.each([
        ["filled_in", {}],
        ["kept", { employer: "South" }],
      ] as const)(
        "appears for an import that only changed a person: %s",
        async (outcome, known) => {
          people.know("Known", known);

          const id = await run.imported([
            {
              first_name: "Known",
              employer: "North",
              phone: "+1 555 010 0002",
            },
          ]);

          await expect(world.outcomes(id)).resolves.toMatchObject([
            {
              outcome,
              added_record_id: null,
              changed_record_id: idOf("Known"),
            },
          ]);
          await expect(viewOf(s, id)).resolves.toMatchObject({
            peopleLink: { path: `/crm/people?import=${id}` },
          });
          await expectPeople(id, idOf("Known"));
        },
      );

      it("goes away while the import runs again", async () => {
        const rows = Array.from({ length: 101 }, (_value, index) => ({
          first_name: `New${index}`,
          employer: "North",
        }));

        const { id } = await run.planned(rows);
        await run.confirm(id);
        await deliver(world.work, run.jobOf(), s.planBox, run.nextEvent(), 0);
        await run.stop(id);
        await run.drainAll();
        await expect(viewOf(s, id)).resolves.toHaveProperty("peopleLink");
        await run.goOn(id);
        await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");
        await run.drainAll();
        await expect(viewOf(s, id)).resolves.toHaveProperty("peopleLink");
      });

      it("stays away when the People list gives no usable address", async () => {
        const id = await run.imported([
          { first_name: "Ana", employer: "North" },
        ]);

        const without = async () => {
          await expect(viewOf(s, id)).resolves.not.toHaveProperty("peopleLink");
        };

        s.answers.peopleOf = () => ({ sight: "hidden" });
        await without();

        for (const path of [
          "//example.org",
          "/\\example.org",
          "https://core.example/crm/people",
          "crm/people",
          `/${world.B}/crm/people?import=${id}`,
          `/${world.B}~finance/crm/people?import=${id}`,
          `/${world.A}/crm/people?import=${id}`,
          `/${world.A}?import=${id}`,
          `/${world.B.toUpperCase()}/crm/people`,
          `/./${world.B}/crm/people`,
          `/crm/../${world.B}/crm/people`,
          `/crm/%2E%2E/${world.B}/crm/people`,
          "/\t/example.org",
          `/%7Efinance/crm/people`,
          `/~finance/crm/people`,
        ]) {
          s.answers.peopleOf = () => ({ sight: "seen", path });
          await without();
        }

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

        const id = await run.imported(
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
        const id = await run.imported([
          { first_name: "Ana", employer: "North" },
        ]);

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
