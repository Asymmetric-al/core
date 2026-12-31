import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CrmPeopleOwner } from "../../../../packages/api/src/admin/crm/import-people";
import type { AccessSubject } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import type {
  PersonFound,
  PersonValue,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";

const SOME_TEXT: unknown = expect.any(String);
const WITH_FIRST_NAME: unknown = expect.arrayContaining(["first_name"]);
const INSIDE_THIS_APP: unknown = expect.stringMatching(/^\/(?![/\\])/);

export interface Known {
  readonly first: string;
  readonly last: string;
  readonly email: string;
}

export interface MatchWorld {
  readonly owner: CrmPeopleOwner;
  readonly acting: AccessSubject;
  readonly stranger: AccessSubject;
  readonly importId: string;
  readonly add: (person: Known) => Promise<string>;
  readonly merge: (personId: string, survivorId: string) => Promise<void>;
  readonly erase: (personId: string) => Promise<void>;
  readonly archive: (personId: string) => Promise<void>;
  readonly protect: (personId: string) => Promise<void>;
  readonly end: () => Promise<void>;
}

export const valuesOf = (
  given: Readonly<Record<string, string>>,
): readonly PersonValue[] =>
  Object.entries(given).map(([field, value]) => ({ field, value }));

const ANA = { first: "Ana", last: "Reyes", email: "ana@example.org" };
const BEN = { first: "Ben", last: "Okoro", email: "ben@example.org" };

const rowOf = ({ first, last, email }: Known) =>
  valuesOf({ first_name: first, last_name: last, email });

export const idsIn = (found: PersonFound): readonly string[] => {
  if (found.found === "nobody") {
    return [];
  }

  return found.found === "one_person"
    ? [found.record.id]
    : found.records.map(({ id }) => id);
};

export const asItIsNow = async (
  owner: Pick<CrmPeopleOwner, "revisionsOf">,
  tenantId: string,
  id: string,
) => {
  const [revision] = await owner.revisionsOf({ tenantId, recordIds: [id] });

  return { id, revision: revision ?? "gone" };
};

export function describeMatchOwnerContract(
  name: string,
  setup: () => Promise<MatchWorld>,
) {
  describe(name, () => {
    let world: MatchWorld;

    beforeEach(async () => {
      world = await setup();
    });

    afterEach(async () => {
      await world.end();
    });

    const find = async (...rows: readonly (readonly PersonValue[])[]) =>
      await world.owner.findPeople({
        actingPerson: world.acting,
        importId: world.importId,
        people: rows.map((values, index) => ({ row: index + 2, values })),
      });

    const revisions = async (...recordIds: readonly string[]) =>
      await world.owner.revisionsOf({
        tenantId: world.acting.tenantId,
        recordIds,
      });

    const file = async (
      ...pairs: readonly {
        readonly row: number;
        readonly personId: string;
        readonly matchedId: string | undefined;
      }[]
    ) =>
      await world.owner.fileDuplicates({
        actingPerson: world.acting,
        importId: world.importId,
        people: pairs.map((pair) => ({
          ...pair,
          identity: `import/${world.importId}/row/${pair.row}/duplicate`,
          reason: "first_name_differs",
        })),
      });

    it("offers the same fields under the same revisions each time, and asks for a name", async () => {
      const first = await world.owner.peopleFields(world.acting);
      const second = await world.owner.peopleFields(world.acting);

      expect(second).toEqual(first);
      expect(first.catalogRevision).not.toBe("");
      expect(first.policyRevision).not.toBe("");
      expect(new Set(first.fields.map(({ key }) => key)).size).toBe(
        first.fields.length,
      );
      expect(
        first.fields.flatMap(({ key, required }) => (required ? [key] : [])),
      ).toEqual(["first_name"]);
    });

    it("finds a person by the email, and says whether the first name agrees", async () => {
      const ana = await world.add(ANA);
      const ben = await world.add(BEN);

      await expect(
        find(
          rowOf(BEN),
          rowOf({ ...ANA, first: "Luis" }),
          rowOf({ ...ANA, email: "nobody@example.org" }),
        ),
      ).resolves.toEqual([
        {
          found: "one_person",
          record: {
            id: ben,
            revision: SOME_TEXT,
            firstName: "agrees",
          },
        },
        {
          found: "one_person",
          record: {
            id: ana,
            revision: SOME_TEXT,
            firstName: "differs",
          },
        },
        { found: "nobody" },
      ]);
    });

    it("never finds a person by the name alone", async () => {
      await world.add(ANA);

      await expect(
        find(valuesOf({ first_name: "Ana", last_name: "Reyes" })),
      ).resolves.toEqual([{ found: "nobody" }]);
    });

    it("gives each row its own answer when a person stands twice in the file", async () => {
      const ana = await world.add(ANA);
      const found = await find(rowOf(ANA), rowOf(BEN), rowOf(ANA));

      expect(found.map(idsIn)).toEqual([[ana], [], [ana]]);
      expect(found[2]).toEqual(found[0]);
    });

    it("answers with the record that took over a merged one", async () => {
      const ana = await world.add(ANA);
      const middle = await world.add({ ...ANA, email: "ana.2@example.org" });
      const last = await world.add({ ...ANA, email: "ana.3@example.org" });
      await world.merge(ana, middle);
      await world.merge(middle, last);

      const [found] = await find(rowOf(ANA));

      expect(found).toMatchObject({
        found: "one_person",
        record: { id: last, firstName: "agrees" },
      });
      await expect(revisions(ana, middle)).resolves.toEqual([null, null]);
    });

    it("finds a protected person like anybody else", async () => {
      const ana = await world.add(ANA);
      const before = await find(rowOf(ANA));
      await world.protect(ana);

      await expect(find(rowOf(ANA))).resolves.toEqual(before);
    });

    it("gives the same revision to whoever asks, and none for a person who is gone", async () => {
      const ana = await world.add(ANA);
      const ben = await world.add(BEN);
      const [found] = await find(rowOf(ANA));

      const [anas, bens] = await revisions(ana, ben);

      expect(found).toMatchObject({ record: { revision: anas } });
      expect(bens).toEqual(expect.any(String));

      await world.erase(ana);

      await expect(revisions(ana, ben)).resolves.toEqual([null, bens]);
      await expect(find(rowOf(ANA))).resolves.toEqual([{ found: "nobody" }]);
    });

    it("accepts a new person and says of nobody that something changes", async () => {
      await expect(
        world.owner.validate({
          actingPerson: world.acting,
          importId: world.importId,
          people: [{ row: 2, values: rowOf(ANA) }],
        }),
      ).resolves.toEqual([{ outcome: "accepted", changes: [] }]);
    });

    const check = async (
      values: readonly PersonValue[],
      recordId?: string,
      separateFrom?: readonly string[],
      restores?: true,
    ) => {
      const [answer] = await world.owner.validate({
        actingPerson: world.acting,
        importId: world.importId,
        people: [
          {
            row: 2,
            values,
            record:
              recordId === undefined
                ? undefined
                : await asItIsNow(world.owner, world.acting.tenantId, recordId),
            restores,
            separateFrom,
          },
        ],
      });

      return answer;
    };

    it("refuses for a new person the email of somebody else, an unknown field and a missing name", async () => {
      await world.add(ANA);

      await expect(check(rowOf({ ...BEN, email: ANA.email }))).resolves.toEqual(
        { outcome: "refused", fields: ["email"] },
      );
      await expect(
        check([...rowOf(BEN), ...valuesOf({ pet: "Rex" })]),
      ).resolves.toEqual({ outcome: "refused", fields: ["pet"] });
      await expect(
        check(valuesOf({ email: BEN.email })),
      ).resolves.toMatchObject({
        outcome: "refused",
        fields: WITH_FIRST_NAME,
      });
    });

    it.each(["Luis", ANA.first])(
      "leaves the email with a person whom the row fitted, for a new person named %s",
      async (first) => {
        const ana = await world.add(ANA);
        const values = rowOf({ ...ANA, first });

        await expect(check(values, undefined, [ana])).resolves.toEqual({
          outcome: "accepted",
          changes: [],
          leftOut: ["email"],
        });
        await expect(
          check(rowOf({ ...BEN, first }), undefined, [ana]),
        ).resolves.toEqual({ outcome: "accepted", changes: [] });
      },
    );

    it("refuses the email of somebody whom the row did not fit", async () => {
      await world.add(ANA);
      const ben = await world.add(BEN);

      await expect(
        check(rowOf({ ...BEN, email: ANA.email }), undefined, [ben]),
      ).resolves.toEqual({ outcome: "refused", fields: ["email"] });
    });

    it("fills in what a person lacks, and nothing for an archived one unless the row restores them", async () => {
      const ana = await world.add(ANA);
      const values = [...rowOf(ANA), ...valuesOf({ phone: "555 1234" })];

      const filledIn = {
        outcome: "accepted",
        changes: [{ field: "phone", kept: false, result: "555 1234" }],
      };

      await expect(check(values, ana)).resolves.toEqual(filledIn);

      await world.archive(ana);

      await expect(check(values, ana)).resolves.toEqual({
        outcome: "accepted",
        changes: [],
      });
      await expect(check(values, ana, undefined, true)).resolves.toEqual(
        filledIn,
      );
    });

    it("files each pair once, gives one identity one answer and merges nobody", async () => {
      const ana = await world.add(ANA);

      const luis = await world.add({
        ...ANA,
        first: "Luis",
        email: "luis@example.org",
      });

      const ben = await world.add(BEN);

      const pairs = [
        { row: 2, personId: luis, matchedId: ana },
        { row: 3, personId: ben, matchedId: ana },
      ];

      const filed = await file(...pairs);

      expect(filed).toEqual(
        [ana, ana].map((otherId) => ({
          outcome: "filed",
          duplicateId: SOME_TEXT,
          kind: "possible_duplicate",
          otherId,
        })),
      );
      expect(filed[0]).not.toEqual(filed[1]);
      await expect(file(...pairs)).resolves.toEqual(filed);
      await expect(revisions(ana, luis, ben)).resolves.toEqual([
        SOME_TEXT,
        SOME_TEXT,
        SOME_TEXT,
      ]);
    });

    it("has nothing to file for a row that names nobody it fitted", async () => {
      const ana = await world.add(ANA);

      await expect(
        file({ row: 2, personId: ana, matchedId: undefined }),
      ).resolves.toEqual([{ outcome: "nothing_to_file" }]);
    });

    it("shows a filed pair inside this app, and nothing to somebody without the right", async () => {
      const ana = await world.add(ANA);
      const ben = await world.add(BEN);

      const [filed] = await file({ row: 2, personId: ben, matchedId: ana });

      if (filed?.outcome !== "filed") {
        throw new Error("Nothing was filed");
      }

      await expect(
        world.owner.duplicateLinks(world.acting, [filed.duplicateId]),
      ).resolves.toEqual([{ sight: "seen", path: INSIDE_THIS_APP }]);
      await expect(
        world.owner.duplicateLinks(world.stranger, [filed.duplicateId]),
      ).resolves.toEqual([{ sight: "hidden" }]);
    });

    it("answers nothing when it is asked nothing", async () => {
      await expect(find()).resolves.toEqual([]);
      await expect(revisions()).resolves.toEqual([]);
      await expect(file()).resolves.toEqual([]);
      await expect(
        world.owner.duplicateLinks(world.acting, []),
      ).resolves.toEqual([]);
    });
  });
}
