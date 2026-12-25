import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import type {
  ImportedPerson,
  ImportOwners,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { UntargetedBinding } from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";

interface BoundPerson {
  readonly sourceId: string;
  readonly bindingRole: string;
  readonly personId: string;
  readonly actorId: string;
  readonly runId: string;
}

export interface PersonWorld {
  readonly owner: Pick<ImportOwners, "addPerson">;
  readonly subject: ImportedPerson["actingPerson"];
  readonly elsewhere: ImportedPerson["actingPerson"];
  readonly prepare: (
    subject: ImportedPerson["actingPerson"],
    sourceId: string,
    runId: string,
  ) => Promise<UntargetedBinding>;
  readonly people: () => Promise<readonly string[]>;
  readonly bindings: () => Promise<readonly BoundPerson[]>;
  readonly addKnown: (firstName: string, email: string) => Promise<string>;
  readonly shareMailbox: (email: string) => Promise<void>;
  readonly bind: (sourceId: string, personId: string) => Promise<void>;
  readonly eraseSource: (sourceId: string) => Promise<void>;
  readonly erasePerson: (personId: string) => Promise<void>;
  readonly breakNextBinding: () => void;
  readonly endAuthority: () => Promise<void>;
}

export const CHANGED = {
  outcome: "refused",
  code: "changed_since_check",
} as const;

interface Asked {
  readonly importId?: string;
  readonly row?: number;
  readonly firstName?: string;
  readonly email?: string;
  readonly sourceId?: string;
  readonly addSeparately?: boolean;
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
      importId: from = importId,
      row = 2,
      firstName = "Ana",
      email,
      sourceId,
      addSeparately = false,
      subject = world.subject,
    }: Asked = {}) =>
      await world.owner.addPerson({
        actingPerson: subject,
        identity: `import/${from}/row/${row}`,
        origin: { kind: "import", importId: from, row },
        values: [
          { field: "first_name", value: firstName },
          { field: "last_name", value: "Reyes" },
          ...(email === undefined ? [] : [{ field: "email", value: email }]),
        ],
        binding:
          sourceId === undefined
            ? undefined
            : await world.prepare(subject, sourceId, from),
        addSeparately,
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

      it("leave nothing behind when the binding fails, and a retry adds one person", async () => {
        world.breakNextBinding();
        await expect(add({ sourceId: "D-1" })).rejects.toThrow();
        await expect(kept()).resolves.toEqual({ people: [], bindings: [] });

        const personId = await added({ sourceId: "D-1" });
        const { people, bindings } = await kept();
        expect(people).toEqual([personId]);
        expect(bindings).toHaveLength(1);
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
        await addsNobody({ ...asked, addSeparately: true });
        await expect(world.people()).resolves.toEqual([]);
      });
    });

    describe("a source ID", () => {
      it.each([false, true])(
        "that is bound or erased adds nobody, with one and the same answer (decided to add: %s)",
        async (addSeparately) => {
          await world.bind("D-1", randomUUID());
          await world.eraseSource("D-2");

          await addsNobody({ sourceId: "D-1", addSeparately });
          await addsNobody({ sourceId: "D-2", addSeparately });
        },
      );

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

      it("add the person when only the first name differs", async () => {
        await world.addKnown("Ben", email);

        await expect(added({ email })).resolves.toEqual(expect.any(String));
      });

      it("add a person a member decided to add", async () => {
        await world.addKnown("Ana", email);

        const personId = await added({
          email,
          sourceId: "D-1",
          addSeparately: true,
        });

        await expect(world.people()).resolves.toEqual([personId]);
        await expect(world.bindings()).resolves.toMatchObject([{ personId }]);
      });

      it("add one person when two imports ask at the same time", async () => {
        const answers = await Promise.all([
          add({ email }),
          add({ email, importId: randomUUID() }),
        ]);

        expect(answers).toContainEqual(CHANGED);
        await expect(world.people()).resolves.toHaveLength(1);
      });
    });

    it("adds and binds nobody for a person who lost the right", async () => {
      await world.endAuthority();

      await expect(add({ sourceId: "D-1" })).resolves.toEqual({
        outcome: "authority_lost",
      });
      await expect(kept()).resolves.toEqual({ people: [], bindings: [] });
    });
  });
}
