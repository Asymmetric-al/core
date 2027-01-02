import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import type {
  ImportedPerson,
  ImportOwners,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type {
  BindingRole,
  UntargetedBinding,
} from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";

interface BoundPerson {
  readonly sourceSystem: string;
  readonly recordFamily: string;
  readonly sourceId: string;
  readonly bindingRole: string;
  readonly personId: string;
  readonly actorId: string;
  readonly runId: string;
}

export interface PersonWorld {
  readonly owner: Pick<
    ImportOwners,
    | "addPerson"
    | "fillInPerson"
    | "restorableAmong"
    | "restorePerson"
    | "restrictPerson"
  >;
  readonly knownOf: (
    personId: string,
  ) => Promise<{ readonly details: number; readonly restrictions: number }>;
  readonly subject: ImportedPerson["actingPerson"];
  readonly elsewhere: ImportedPerson["actingPerson"];
  readonly prepare: (
    subject: ImportedPerson["actingPerson"],
    sourceId: string,
    runId: string,
    sourceSystem?: string,
  ) => Promise<UntargetedBinding>;
  readonly people: () => Promise<readonly string[]>;
  readonly bindings: () => Promise<readonly BoundPerson[]>;
  readonly addKnown: (firstName: string, email: string) => Promise<string>;
  readonly shareMailbox: (email: string) => Promise<void>;
  readonly bind: (
    sourceId: string,
    personId: string,
    bindingRole?: BindingRole,
    sourceSystem?: string,
  ) => Promise<void>;
  readonly merge: (personId: string, survivorId: string) => Promise<void>;
  readonly protect: (
    personId: string,
    how: "deceased" | "hidden" | "staff",
  ) => Promise<void>;
  readonly archive: (
    personId: string,
    by: "import_reversal" | "person",
  ) => Promise<void>;
  readonly isArchived: (personId: string) => Promise<boolean>;
  readonly eraseSource: (sourceId: string) => Promise<void>;
  readonly erasePerson: (personId: string) => Promise<void>;
  readonly breakNextBinding: () => void;
  readonly breakNextPerson: () => void;
  readonly breakNextRestriction: () => void;
  readonly endAuthority: () => Promise<void>;
}

export const SYSTEM = "sitestacker";
export const OTHER_SYSTEM = "card_index";

export const CHANGED = {
  outcome: "refused",
  code: "changed_since_check",
} as const;

const AUTHORITY_LOST = { outcome: "authority_lost" } as const;

const ID: unknown = expect.stringMatching(
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u,
);

const REVISION: unknown = expect.any(String);

const restrictionFor = (personId: string) => ({
  kind: "restriction_added",
  personId,
  write: ID,
  field: "no_mail",
  itemId: ID,
});

const restricted = (personId: string) => ({
  outcome: "added",
  effects: [restrictionFor(personId)],
});

const listed = (personId: string) => ({
  kind: "list_joined",
  personId,
  write: ID,
  field: "list",
  itemId: ID,
  parentId: ID,
});

const alreadyThere = () => ({ outcome: "already_there" });

const tagged =
  (did: "added" | "already_there", bindingSaved: boolean) =>
  (personId: string) => ({
    outcome: "answered",
    bindingSaved,
    fields: [{ field: "tag", did }],
    effects:
      did === "added"
        ? [
            {
              kind: "tags_changed",
              personId,
              write: ID,
              field: "tag",
              before: { state: "absent" },
            },
          ]
        : [],
  });

const boundOnly = (bindingSaved: boolean) => () => ({
  outcome: "answered",
  bindingSaved,
  fields: [],
  effects: [],
});

const NOT_THEIRS = [
  ["names somebody else", "person_1"],
  ["names somebody else in another role", "person_2"],
  ["was erased", undefined],
] as const;

interface Asked {
  readonly sharedAddress?: ImportedPerson["sharedAddress"];
  readonly importId?: string;
  readonly row?: number;
  readonly firstName?: string;
  readonly lastName?: string;
  readonly email?: string;
  readonly sourceId?: string;
  readonly sourceSystem?: string;
  readonly separateFrom?: readonly string[];
  readonly restrictions?: readonly string[];
  readonly lists?: readonly string[];
  readonly subject?: ImportedPerson["actingPerson"];
}

export function describePersonContract(
  name: string,
  setup: () => Promise<PersonWorld> | PersonWorld,
) {
  describe(name, () => {
    let world: PersonWorld;
    const importId = randomUUID();

    beforeEach(async () => {
      world = await setup();
    });

    const add = async ({
      sharedAddress,
      importId: from = importId,
      row = 2,
      firstName = "Ana",
      lastName = "Reyes",
      email,
      sourceId,
      sourceSystem = SYSTEM,
      separateFrom = [],
      restrictions = [],
      lists = [],
      subject = world.subject,
    }: Asked = {}) =>
      await world.owner.addPerson({
        sharedAddress,
        actingPerson: subject,
        fence: {
          dispatchRequestId: randomUUID(),
          fencingToken: 1,
          planRevision: 1,
        },
        identity: `import/${from}/row/${row}`,
        origin: { kind: "import", importId: from, row },
        values: [
          { field: "first_name", value: firstName },
          { field: "last_name", value: lastName },
          ...(email === undefined ? [] : [{ field: "email", value: email }]),
          ...lists.map((value) => ({ field: "list", value })),
        ],
        binding:
          sourceId === undefined
            ? undefined
            : await world.prepare(subject, sourceId, from, sourceSystem),
        separateFrom,
        restrictions,
      });

    const added = async (asked?: Asked) => {
      const answer = await add(asked);

      if (answer.outcome !== "added") {
        throw new Error(answer.outcome);
      }

      return answer.personId;
    };

    const kept = async () => ({
      people: await world.people(),
      bindings: await world.bindings(),
    });

    const addsNobody = async (asked: Asked) => {
      const before = await kept();
      await expect(add(asked)).resolves.toEqual(CHANGED);
      await expect(kept()).resolves.toEqual(before);
    };

    describe("the person and the source ID", () => {
      it("are written together, in the role person_1, with the acting person and the import", async () => {
        const personId = await added({ sourceId: "D-1" });

        await expect(kept()).resolves.toEqual({
          people: [personId],
          bindings: [
            {
              sourceSystem: SYSTEM,
              recordFamily: "person",
              sourceId: "D-1",
              bindingRole: "person_1",
              personId,
              actorId: world.subject.personId,
              runId: importId,
            },
          ],
        });
      });

      it("leave no binding when the row has no source ID", async () => {
        const personId = await added();

        await expect(kept()).resolves.toEqual({
          people: [personId],
          bindings: [],
        });
      });

      it.each([
        ["binding", () => world.breakNextBinding()],
        ["person", () => world.breakNextPerson()],
      ])(
        "leave nothing behind when the %s fails, and a retry adds one person",
        async (_, breakNext) => {
          breakNext();
          await expect(add({ sourceId: "D-1" })).rejects.toThrow();
          await expect(kept()).resolves.toEqual({ people: [], bindings: [] });

          const personId = await added({ sourceId: "D-1" });
          const { people, bindings } = await kept();
          expect(people).toEqual([personId]);
          expect(bindings).toHaveLength(1);
        },
      );
    });

    describe("the restrictions of a new person", () => {
      const asked = { sourceId: "D-1", restrictions: ["no_mail"] };

      it("are saved with the person, and the receipt names each of them once", async () => {
        const answer = await add({
          ...asked,
          restrictions: ["no_mail", "no_mail"],
        });

        const [personId = ""] = await world.people();

        expect(answer).toEqual({
          outcome: "added",
          personId,
          effects: [
            { kind: "person_created", personId, write: ID },
            restrictionFor(personId),
          ],
        });
        await expect(world.knownOf(personId)).resolves.toMatchObject({
          restrictions: 1,
        });
      });

      it("leave no person and no binding when they can't be saved, and a retry adds one", async () => {
        world.breakNextRestriction();

        await expect(add(asked)).resolves.toEqual({
          outcome: "refused",
          code: "restriction_not_saved",
        });
        await expect(kept()).resolves.toEqual({ people: [], bindings: [] });

        const personId = await added(asked);
        await expect(world.people()).resolves.toEqual([personId]);
        await expect(world.knownOf(personId)).resolves.toMatchObject({
          restrictions: 1,
        });
      });
    });

    describe("the lists of a new person", () => {
      it("are named in the receipt, and a list that two columns name just once", async () => {
        const answer = await add({ lists: ["News", "Prayer", "News"] });
        const [personId = ""] = await world.people();

        expect(answer).toEqual({
          outcome: "added",
          personId,
          effects: [
            { kind: "person_created", personId, write: ID },
            listed(personId),
            listed(personId),
          ],
        });
        await expect(world.knownOf(personId)).resolves.toMatchObject({
          details: 2,
        });
      });
    });

    describe("one identity", () => {
      it.each([
        ["with a source ID", { sourceId: "D-1" }],
        ["with an email", { email: "ana@example.org" }],
        ["with neither", {}],
      ])("adds one person, however often it is asked, %s", async (_, asked) => {
        const [first, second] = await Promise.all([added(asked), added(asked)]);
        const later = await added(asked);

        expect([second, later]).toEqual([first, first]);
        await expect(world.people()).resolves.toEqual([first]);
      });

      it.each([
        ["with a source ID", { sourceId: "D-1" }],
        ["without one", {}],
      ])("never brings an erased person back, %s", async (_, asked) => {
        await world.erasePerson(await added(asked));

        await addsNobody(asked);
        await addsNobody({ ...asked, separateFrom: [randomUUID()] });
        await expect(world.people()).resolves.toEqual([]);
      });
    });

    describe("a source ID", () => {
      it.each([false, true])(
        "that is bound or erased adds nobody, with one and the same answer (decided to add: %s)",
        async (isDecided) => {
          const bound = randomUUID();
          await world.bind("D-1", bound);
          await world.eraseSource("D-2");
          const separateFrom = isDecided ? [bound] : [];

          await addsNobody({ sourceId: "D-1", separateFrom });
          await addsNobody({ sourceId: "D-2", separateFrom });
        },
      );

      it("names another person in another system of the same organization", async () => {
        await world.bind("D-1", randomUUID());
        await world.eraseSource("D-2");

        for (const [row, sourceId] of [
          [2, "D-1"],
          [3, "D-2"],
        ] as const) {
          const personId = await added({
            row,
            sourceId,
            sourceSystem: OTHER_SYSTEM,
          });

          await expect(world.bindings()).resolves.toContainEqual(
            expect.objectContaining({
              sourceSystem: OTHER_SYSTEM,
              sourceId,
              personId,
            }),
          );
        }
      });

      it("gets one person when two imports ask at the same time", async () => {
        const answers = await Promise.all([
          add({ sourceId: "D-1" }),
          add({ sourceId: "D-1", importId: randomUUID() }),
        ]);

        expect(answers).toContainEqual(CHANGED);
        const { people, bindings } = await kept();
        expect(people).toHaveLength(1);
        expect(bindings.map(({ personId }) => personId)).toEqual(people);
      });

      it("means nothing to another organization", async () => {
        await added({ sourceId: "D-1", email: "ana@example.org" });
        await added({
          sourceId: "D-1",
          email: "ana@example.org",
          subject: world.elsewhere,
          importId: randomUUID(),
        });

        await expect(world.people()).resolves.toHaveLength(2);
        await expect(world.bindings()).resolves.toHaveLength(2);
      });
    });

    describe("the values, asked again under the owner's lock", () => {
      const email = "ana@example.org";

      it("add nobody when somebody has the same email and first name by now", async () => {
        await world.addKnown("Ana", email);

        await addsNobody({ email });
        await addsNobody({ email, sourceId: "D-1" });
      });

      it("add nobody when one of several people, or of a Shared mailbox, has that name", async () => {
        await world.addKnown("Ben", email);
        await world.addKnown("Ana", email);

        await addsNobody({ email });
        await world.shareMailbox(email);
        await addsNobody({ email });
      });

      it("add nobody when somebody with another first name has the email", async () => {
        await world.addKnown("Ben", email);
        const before = await kept();

        await expect(add({ email })).resolves.toEqual({
          outcome: "refused",
          code: "email_taken",
        });
        await expect(kept()).resolves.toEqual(before);
      });

      it("leave the email with the person a member decided to add them beside, and say so each time", async () => {
        const separateFrom = [await world.addKnown("Ben", email)];
        const answer = await add({ email, separateFrom });

        expect(answer).toMatchObject({ outcome: "added", leftOut: ["email"] });
        await expect(add({ email, separateFrom })).resolves.toEqual(answer);
        await expect(
          add({ row: 3, email: "ben@example.org", separateFrom }),
        ).resolves.not.toHaveProperty("leftOut");
      });

      it("add a person a member decided to add beside everybody who fitted", async () => {
        const separateFrom = [
          await world.addKnown("Ana", email),
          await world.addKnown("Ana", email),
        ];

        const personId = await added({ email, sourceId: "D-1", separateFrom });

        await expect(world.people()).resolves.toEqual([personId]);
        await expect(world.bindings()).resolves.toMatchObject([{ personId }]);
      });

      it("add nobody when somebody else has that name since the decision", async () => {
        const separateFrom = [await world.addKnown("Benedict", email)];
        await world.addKnown("Ben", email);

        await addsNobody({ firstName: "Ben", email, separateFrom });
        await addsNobody({
          firstName: "Ben",
          email,
          sourceId: "D-1",
          separateFrom,
        });
      });

      it("add one person when two imports with the same decision ask one after the other", async () => {
        const separateFrom = [await world.addKnown("Benedict", email)];
        const asked = { firstName: "Ben", email, separateFrom };
        const personId = await added(asked);

        await addsNobody({ ...asked, importId: randomUUID() });
        await expect(world.people()).resolves.toEqual([personId]);
      });

      it.each(["Reyes", "Okoro"])(
        "add both people of one import whose rows have different source IDs, the second one named %s",
        async (lastName) => {
          const holder = {
            row: 2,
            identity: `import/${importId}/row/2`,
            sourceId: "D-1",
          };

          const first = await added({
            email,
            sourceId: "D-1",
            sharedAddress: { keeps: true, holder },
          });

          const second = await added({
            row: 3,
            email,
            lastName,
            sharedAddress: { keeps: false, holder },
            sourceId: "D-2",
          });

          expect(second).not.toBe(first);
          await expect(
            add({
              row: 3,
              email,
              lastName,
              sourceId: "D-2",
              sharedAddress: { keeps: false, holder },
            }),
          ).resolves.toEqual({
            outcome: "added",
            personId: second,
            leftOut: ["email"],
            effects: [{ kind: "person_created", personId: second, write: ID }],
          });
          await expect(world.bindings()).resolves.toMatchObject([
            { sourceId: "D-1", personId: first },
            { sourceId: "D-2", personId: second },
          ]);
        },
      );

      it.each(["record", "binding", "different", "different namespace"])(
        "checks the current holder by %s before adding a sharer",
        async (how) => {
          const holderId = await world.addKnown("Ana", email);

          if (how === "binding" || how === "different namespace") {
            await world.bind(
              "D-1",
              holderId,
              "person_1",
              how === "binding" ? SYSTEM : OTHER_SYSTEM,
            );
          }

          const sharedAddress = {
            keeps: false,
            holder: {
              row: 2,
              identity: `import/${importId}/row/2`,
              sourceId: "D-1",
              ...(how === "record" && { recordId: holderId }),
            },
          };

          const request = { email, row: 3, sourceId: "D-2", sharedAddress };

          if (how === "different" || how === "different namespace") {
            await addsNobody(request);

            return;
          }

          const first = await add(request);
          expect(first).toMatchObject({ outcome: "added", leftOut: ["email"] });
          await expect(add(request)).resolves.toEqual(first);
        },
      );

      it("add nobody beside a person of another import, whatever their source IDs", async () => {
        await added({ email, sourceId: "D-1" });

        await addsNobody({
          importId: randomUUID(),
          email,
          sourceId: "D-2",
        });
      });

      it.each([
        ["neither row", undefined, undefined],
        ["only the first row", "D-1", undefined],
        ["only the second row", undefined, "D-2"],
      ])(
        "add nobody beside a person of the same import when %s has a source ID",
        async (_, first, second) => {
          await added({ email, ...(first && { sourceId: first }) });
          await addsNobody({
            row: 3,
            email,
            ...(second && { sourceId: second }),
          });
        },
      );

      it("add one person when two imports ask at the same time", async () => {
        const answers = await Promise.all([
          add({ email }),
          add({ email, importId: randomUUID() }),
        ]);

        expect(answers).toContainEqual(CHANGED);
        await expect(world.people()).resolves.toHaveLength(1);
      });
    });

    describe("a person who is already in Asym", () => {
      const writes = [
        [
          "a fill-in",
          async (
            personId: string,
            sourceId?: string,
            row = 2,
            chosen = false,
          ) =>
            await world.owner.fillInPerson({
              ...(await matched(sourceId, row, chosen)),
              identity: `import/${importId}/plan/1/row/${row}`,
              record: { id: personId, revision: "r1" },
              additions: [
                {
                  add: "tag",
                  field: "tag",
                  value: { field: "tag", value: "A" },
                },
              ],
            }),
          {
            known: { details: 1, restrictions: 0 },
            first: tagged("added", true),
            withoutBinding: tagged("added", false),
            again: tagged("already_there", false),
          },
        ],
        [
          "a fill-in without an addition",
          async (
            personId: string,
            sourceId?: string,
            row = 2,
            chosen = false,
          ) =>
            await world.owner.fillInPerson({
              ...(await matched(sourceId, row, chosen)),
              identity: `import/${importId}/plan/1/row/${row}`,
              record: { id: personId, revision: "r1" },
              additions: [],
            }),
          {
            known: { details: 0, restrictions: 0 },
            first: boundOnly(true),
            withoutBinding: boundOnly(false),
            again: boundOnly(false),
          },
        ],
        [
          "a restriction",
          async (
            personId: string,
            sourceId?: string,
            row = 2,
            chosen = false,
          ) =>
            await world.owner.restrictPerson({
              ...(await matched(sourceId, row, chosen)),
              identity: `import/${importId}/plan/1/row/${row}/restriction/no_mail`,
              personId,
              restriction: "no_mail",
            }),
          {
            known: { details: 0, restrictions: 1 },
            first: restricted,
            withoutBinding: restricted,
            again: alreadyThere,
          },
        ],
      ] as const;

      const fromRow = (row: number) => ({
        actingPerson: world.subject,
        fence: {
          dispatchRequestId: randomUUID(),
          fencingToken: 1,
          planRevision: 1,
        },
        origin: { kind: "import", importId, row } as const,
      });

      const matched = async (
        sourceId: string | undefined,
        row: number,
        chosen: boolean,
      ) => ({
        ...fromRow(row),
        chosen,
        binding:
          sourceId === undefined
            ? undefined
            : await world.prepare(world.subject, sourceId, importId, SYSTEM),
      });

      const boundPeople = async () =>
        (await world.bindings()).map(({ sourceId, personId, bindingRole }) => [
          sourceId,
          bindingRole,
          personId,
        ]);

      it.each(writes)(
        "is bound by %s, once, however often it is asked",
        async (_, write, wrote) => {
          const ana = await world.addKnown("Ana", "ana@example.org");

          const answer = await write(ana, "D-1");
          expect(answer).toEqual(wrote.first(ana));
          await expect(write(ana, "D-1")).resolves.toEqual(answer);
          await expect(write(ana, "D-1", 3)).resolves.toEqual(wrote.again(ana));

          await expect(boundPeople()).resolves.toEqual([
            ["D-1", "person_1", ana],
          ]);
          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
        },
      );

      it.each(writes)(
        "gets no binding by %s without a source ID",
        async (_, write, wrote) => {
          const ana = await world.addKnown("Ana", "ana@example.org");

          await expect(write(ana)).resolves.toEqual(wrote.withoutBinding(ana));
          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
          await expect(boundPeople()).resolves.toEqual([]);
        },
      );

      const nothing = { details: 0, restrictions: 0 };

      describe.each(writes)("whose source ID isn't theirs: %s", (_, write) => {
        it.each(
          NOT_THEIRS.flatMap(([what, role]) =>
            [false, true].map((chosen) => ({ what, role, chosen })),
          ),
        )(
          "gets nothing when it $what (chosen by a member: $chosen)",
          async ({ role, chosen }) => {
            const ana = await world.addKnown("Ana", "ana@example.org");

            await (role === undefined
              ? world.eraseSource("D-1")
              : world.bind("D-1", randomUUID(), role));

            const before = await boundPeople();

            await expect(write(ana, "D-1", 2, chosen)).resolves.toEqual(
              CHANGED,
            );
            await expect(world.knownOf(ana)).resolves.toEqual(nothing);
            await expect(boundPeople()).resolves.toEqual(before);
          },
        );
      });

      describe.each(writes)(
        "who became protected since the check: %s",
        (_, write) => {
          it.each([
            ["a member of staff", "staff"],
            ["deceased", "deceased"],
            ["hidden from the acting person", "hidden"],
          ] as const)(
            "gets nothing and no binding as %s",
            async (_who, how) => {
              const ana = await world.addKnown("Ana", "ana@example.org");
              await world.protect(ana, how);

              for (const chosen of [false, true]) {
                await expect(write(ana, "D-1", 2, chosen)).resolves.toEqual(
                  CHANGED,
                );
              }

              await expect(world.knownOf(ana)).resolves.toEqual(nothing);
              await expect(boundPeople()).resolves.toEqual([]);
            },
          );
        },
      );

      describe.each(writes)(
        "who was merged away since the check: %s",
        (_, write) => {
          let old: string;
          let survivor: string;

          beforeEach(async () => {
            old = await world.addKnown("Ana", "old@example.org");
            survivor = await world.addKnown("Ana", "ana@example.org");
            await world.merge(old, survivor);
          });

          const now = async () => ({
            old: await world.knownOf(old),
            survivor: await world.knownOf(survivor),
            bound: await boundPeople(),
          });

          it("gets nothing under a new ID when the survivor has another one", async () => {
            await world.bind("D-9", survivor);
            const before = await now();

            await expect(write(old, "D-1")).resolves.toEqual(CHANGED);
            await expect(now()).resolves.toEqual(before);
          });

          it.each([
            ["with a new ID", "D-1", undefined, false],
            ["with an ID of the survivor", "D-1", "D-1", false],
            ["when a member chose them", "D-1", "D-9", true],
            ["without a source ID", undefined, undefined, false],
          ] as const)(
            "is refused, and nothing goes to the survivor, %s",
            async (__, asked, has, chosen) => {
              if (has !== undefined) {
                await world.bind(has, survivor);
              }

              const before = await now();

              await expect(write(old, asked, 2, chosen)).resolves.toEqual(
                CHANGED,
              );
              await expect(now()).resolves.toEqual(before);
            },
          );
        },
      );

      describe.each(writes)("who has another ID: %s", (_, write, wrote) => {
        let ana: string;

        beforeEach(async () => {
          ana = await world.addKnown("Ana", "ana@example.org");
        });

        it("saves nothing under a new ID of the same system", async () => {
          await world.bind("D-9", ana);

          await expect(write(ana, "D-1")).resolves.toEqual(CHANGED);
          await expect(world.knownOf(ana)).resolves.toEqual(nothing);
          await expect(boundPeople()).resolves.toEqual([
            ["D-9", "person_1", ana],
          ]);
        });

        it("saves nothing when this import gave them the other ID", async () => {
          await expect(write(ana, "D-1")).resolves.toEqual(wrote.first(ana));

          await expect(write(ana, "D-2", 3)).resolves.toEqual(CHANGED);
          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
          await expect(boundPeople()).resolves.toHaveLength(1);
        });

        it("saves one of two when both are asked at the same time", async () => {
          const answers = await Promise.all([
            write(ana, "D-1"),
            write(ana, "D-2", 3),
          ]);

          expect(answers).toEqual(
            expect.arrayContaining([CHANGED, wrote.first(ana)]),
          );
          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
          await expect(boundPeople()).resolves.toHaveLength(1);
        });

        it("saves nothing when a record that was merged into them has it", async () => {
          const old = randomUUID();
          await world.bind("D-9", old);
          await world.merge(old, ana);

          await expect(write(ana, "D-1")).resolves.toEqual(CHANGED);
          await expect(world.knownOf(ana)).resolves.toEqual(nothing);
        });

        it("writes under an ID that is theirs already", async () => {
          await world.bind("D-1", ana);
          await world.bind("D-9", ana);

          await expect(write(ana, "D-1")).resolves.toEqual(
            wrote.withoutBinding(ana),
          );
          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
          await expect(boundPeople()).resolves.toHaveLength(2);
        });

        it("writes and binds when a member chose this person", async () => {
          await world.bind("D-9", ana);

          await expect(write(ana, "D-1", 2, true)).resolves.toEqual(
            wrote.first(ana),
          );
          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
          await expect(boundPeople()).resolves.toEqual([
            ["D-9", "person_1", ana],
            ["D-1", "person_1", ana],
          ]);
        });

        it("writes and binds when the other ID is of another system", async () => {
          await world.bind("D-9", ana, "person_1", OTHER_SYSTEM);

          await expect(write(ana, "D-1")).resolves.toEqual(wrote.first(ana));
          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
          await expect(boundPeople()).resolves.toHaveLength(2);
        });
      });

      it.each(writes)(
        "is written by %s under the ID of a record that was merged into them, which keeps its binding",
        async (_, write, wrote) => {
          const ana = await world.addKnown("Ana", "ana@example.org");
          const old = randomUUID();
          await world.bind("D-1", old);
          await world.bind("D-9", ana);
          await world.merge(old, ana);

          await expect(write(ana, "D-1")).resolves.toEqual(
            wrote.withoutBinding(ana),
          );

          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
          await expect(boundPeople()).resolves.toEqual([
            ["D-1", "person_1", old],
            ["D-9", "person_1", ana],
          ]);
        },
      );

      it.each(writes)(
        "is written by %s under an ID that is theirs in another role",
        async (_, write, wrote) => {
          const bo = await world.addKnown("Bo", "bo@example.org");
          await world.bind("D-1", bo, "person_2");
          await world.bind("D-1", randomUUID());

          await expect(write(bo, "D-1")).resolves.toEqual(
            wrote.withoutBinding(bo),
          );

          await expect(world.knownOf(bo)).resolves.toEqual(wrote.known);
          await expect(boundPeople()).resolves.toHaveLength(2);
        },
      );

      it.each(writes)(
        "is neither written nor bound by %s when the binding can't be saved, and a retry does both",
        async (_, write, wrote) => {
          const ana = await world.addKnown("Ana", "ana@example.org");
          world.breakNextBinding();

          await expect(write(ana, "D-1")).rejects.toThrow();
          await expect(boundPeople()).resolves.toEqual([]);
          await expect(world.knownOf(ana)).resolves.toEqual(nothing);

          await expect(write(ana, "D-1")).resolves.toEqual(wrote.first(ana));
          await expect(boundPeople()).resolves.toHaveLength(1);
          await expect(world.knownOf(ana)).resolves.toEqual(wrote.known);
        },
      );

      it.each(writes)(
        "gets nothing by %s after they were erased",
        async (_, write) => {
          const ana = await world.addKnown("Ana", "ana@example.org");
          await world.erasePerson(ana);

          await expect(write(ana, "D-1")).resolves.toEqual(CHANGED);
          await expect(boundPeople()).resolves.toEqual([]);
        },
      );

      it.each(writes)(
        "gets nothing by %s when the acting person lost the right",
        async (_, write) => {
          const ana = await world.addKnown("Ana", "ana@example.org");
          await world.endAuthority();

          await expect(write(ana, "D-1")).resolves.toEqual(AUTHORITY_LOST);
          await expect(world.knownOf(ana)).resolves.toEqual(nothing);
          await expect(boundPeople()).resolves.toEqual([]);
        },
      );

      describe("whom an Import reversal archived", () => {
        const [[, fillIn], , [, restrict]] = writes;

        const restorable = async (
          people: readonly string[],
          actingPerson = world.subject,
        ) =>
          await world.owner.restorableAmong({ actingPerson, importId, people });

        const archived = async () => {
          const ana = await world.addKnown("Ana", "ana@example.org");
          await world.archive(ana, "import_reversal");
          const [revision] = await restorable([ana]);

          return { ana, revision: revision ?? "none" };
        };

        const restore = async (
          personId: string,
          revision: string,
          { row = 2, actingPerson = world.subject } = {},
        ) =>
          await world.owner.restorePerson({
            ...fromRow(row),
            actingPerson,
            identity: `import/${importId}/plan/1/row/${row}/restore`,
            personId,
            revision,
          });

        it("can be restored, unlike somebody in Asym and somebody a person archived", async () => {
          const { ana } = await archived();
          const ben = await world.addKnown("Ben", "ben@example.org");
          const cara = await world.addKnown("Cara", "cara@example.org");
          await world.archive(cara, "person");

          await expect(restorable([cara, ana, ben])).resolves.toEqual([
            null,
            REVISION,
            null,
          ]);
        });

        it("is restored once, however often it is asked", async () => {
          const { ana, revision } = await archived();

          const answer = await restore(ana, revision);

          expect(answer).toEqual({
            outcome: "added",
            effects: [{ kind: "person_unarchived", personId: ana, write: ID }],
          });
          await expect(world.isArchived(ana)).resolves.toBe(false);
          await expect(restorable([ana])).resolves.toEqual([null]);
          await expect(restore(ana, revision, { row: 3 })).resolves.toEqual({
            outcome: "already_there",
          });

          await world.archive(ana, "person");

          await expect(restore(ana, revision)).resolves.toEqual(answer);
          await expect(world.isArchived(ana)).resolves.toBe(true);
        });

        it.each(["import_reversal", "person"] as const)(
          "stays archived when they were archived again since the check, by %s",
          async (by) => {
            const { ana, revision } = await archived();
            await world.archive(ana, by);

            await expect(restore(ana, revision)).resolves.toEqual(CHANGED);
            await expect(world.isArchived(ana)).resolves.toBe(true);
          },
        );

        it.each(["deceased", "hidden", "staff"] as const)(
          "stays archived when they became protected since the check: %s",
          async (how) => {
            const { ana, revision } = await archived();
            await world.protect(ana, how);

            await expect(restore(ana, revision)).resolves.toEqual(CHANGED);
            await expect(world.isArchived(ana)).resolves.toBe(true);
          },
        );

        it("can't be restored after they were erased", async () => {
          const { ana, revision } = await archived();
          await world.erasePerson(ana);

          await expect(restorable([ana])).resolves.toEqual([null]);
          await expect(restore(ana, revision)).resolves.toEqual(CHANGED);
        });

        it("gets a wish not to be contacted while archived, and a value only afterwards", async () => {
          const { ana, revision } = await archived();

          await expect(fillIn(ana)).resolves.toEqual(CHANGED);
          await expect(world.knownOf(ana)).resolves.toEqual(nothing);
          await expect(restrict(ana)).resolves.toEqual(restricted(ana));
          await expect(world.isArchived(ana)).resolves.toBe(true);

          await restore(ana, revision);

          await expect(fillIn(ana)).resolves.toEqual(
            tagged("added", false)(ana),
          );
          await expect(world.knownOf(ana)).resolves.toEqual({
            details: 1,
            restrictions: 1,
          });
        });

        it("stays archived when the acting person lost the right", async () => {
          const { ana, revision } = await archived();
          await world.endAuthority();

          await expect(restorable([ana])).resolves.toEqual([null]);
          await expect(restore(ana, revision)).resolves.toEqual(AUTHORITY_LOST);
          await expect(world.isArchived(ana)).resolves.toBe(true);
        });

        it("means nothing to another organization", async () => {
          const { ana, revision } = await archived();
          const actingPerson = world.elsewhere;

          await expect(restorable([ana], actingPerson)).resolves.toEqual([
            null,
          ]);
          await expect(
            restore(ana, revision, { actingPerson }),
          ).resolves.toEqual(CHANGED);
          await expect(world.isArchived(ana)).resolves.toBe(true);
        });
      });
    });

    it("adds and binds nobody for a person who lost the right", async () => {
      await world.endAuthority();

      await expect(add({ sourceId: "D-1" })).resolves.toEqual(AUTHORITY_LOST);
      await expect(kept()).resolves.toEqual({ people: [], bindings: [] });
    });
  });
}
