import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { bindImportedDonor } from "../issue-570/commands";
import { A, B, denied, household, migrated, party } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2279 import agreement", () => {
  const { db, rollback } = migrated();

  it.each(["individual", "Church", "foundation", "ORGANIZATION"])(
    "rejects the legacy word %s as a kind",
    async (word) => {
      const result = await db.query(
        "select private.crm_first_name_agrees($1, 'Mary Smith', 'Mary', 'Smith') as agrees",
        [word],
      );

      expect(result.rows).toEqual([{ agrees: false }]);
    },
  );

  it.each([
    ["Individual", null, true],
    ["individual", null, true],
    [null, null, true],
    ["other", null, true],
    ["Church", null, false],
    ["church", null, false],
    [" FounDation ", null, false],
    ["ORGANIZATION", null, false],
    ["Church", "person", true],
    ["individual", "org", false],
    ["individual", "household", false],
  ] as const)(
    "compares %s with kind %s by the same rule in search and recheck before and after the fill",
    (type, kind, agrees) =>
      rollback(async () => {
        const email = `${randomUUID()}@example.org`;

        const person =
          kind === "household" ? await household(db) : await party(db, kind);

        await db.query(
          "alter table public.donors disable trigger donors_record_party_kind",
        );
        await db.query(
          `insert into public.donors(tenant_id,party_id,name,email,type) values
        ($1,$2,'Mary Smith',$3,$4),($5,$6,'Mary Smith',$3,'individual')`,
          [A, person, email, type, B, await party(db, "person", B)],
        );
        await db.query(
          "alter table public.donors enable trigger donors_record_party_kind",
        );
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A,
        ]);

        const find = async (first: string) =>
          (
            await db.query<{ hits: unknown }>(
              "select private.find_crm_people($1,$2) as hits",
              [
                A,
                JSON.stringify([
                  {
                    row_number: 1,
                    email,
                    first_name: first,
                    last_name: "Smith",
                  },
                ]),
              ],
            )
          ).rows;

        const check = "select private.check_crm_people($1,$2) as answer";

        const args = [
          A,
          JSON.stringify([
            {
              row_number: 1,
              given: [
                { field: "first_name", value: "Mary" },
                { field: "last_name", value: "Smith" },
                { field: "email", value: email },
              ],
            },
          ]),
        ];

        const verify = async () => {
          await expect(find("Mary")).resolves.toMatchObject([
            { hits: [{ id: person, agrees }] },
          ]);
          await expect(find("Other")).resolves.toMatchObject([
            { hits: [{ id: person, agrees: false }] },
          ]);

          let answer: unknown;

          if (agrees) {
            await denied(db, "CRM01", check, args);
          } else {
            answer = (await db.query<{ answer: unknown }>(check, args)).rows;
          }

          const accepted = [
            expect.objectContaining({
              answer: [expect.objectContaining({ row_number: 1 })],
            }),
          ];

          expect(answer).toEqual(agrees ? undefined : accepted);
        };

        await verify();
        await db.query("select * from private.fill_party_kinds(null,1000)");
        await verify();
      }),
  );

  it.each([
    ["post-migration edited non-imported donor", "edited", true],
    ["sealed imported church with mutated donors.type", "sealed_church", false],
    [
      "imported donor without sealed type and mutated donors.type",
      "sealed_none",
      true,
    ],
  ] as const)(
    "follows creation-time donor evidence for %s before and after the fill",
    (_label, mode, agrees) =>
      rollback(async () => {
        const email = `${randomUUID()}@example.org`;
        const person = await party(db, null);

        await db.query(
          `insert into public.donors(tenant_id,party_id,name,email,type) values
        ($1,$2,'Mary Smith',$3,'individual')`,
          [A, person, email],
        );

        if (mode === "edited") {
          await db.query(
            "update public.donors set type='Church' where party_id=$1",
            [person],
          );
        } else if (mode === "sealed_church") {
          await bindImportedDonor(db, person, "church");
        } else {
          await bindImportedDonor(db, person, null);
          await db.query(
            "update public.donors set type='church' where party_id=$1",
            [person],
          );
        }

        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A,
        ]);

        const args = [
          A,
          JSON.stringify([
            {
              row_number: 1,
              given: [
                { field: "first_name", value: "Mary" },
                { field: "last_name", value: "Smith" },
                { field: "email", value: email },
              ],
            },
          ]),
        ];

        const verify = async () => {
          const hits = (
            await db.query("select private.find_crm_people($1,$2) as hits", [
              A,
              JSON.stringify([
                {
                  row_number: 1,
                  email,
                  first_name: "Mary",
                  last_name: "Smith",
                },
              ]),
            ])
          ).rows;

          expect(hits).toMatchObject([{ hits: [{ id: person, agrees }] }]);

          const check = "select private.check_crm_people($1,$2) as answer";

          let answer: unknown;

          if (agrees) {
            await denied(db, "CRM01", check, args);
          } else {
            answer = (await db.query<{ answer: unknown }>(check, args)).rows;
          }

          const accepted = [
            expect.objectContaining({
              answer: [expect.objectContaining({ row_number: 1 })],
            }),
          ];

          expect(answer).toEqual(agrees ? undefined : accepted);
        };

        await verify();
        await db.query("select * from private.fill_party_kinds(null,1000)");
        await verify();
      }),
  );

  it("invalidates a matched person revision if an unknown party is classified as an organization before recheck", () =>
    rollback(async () => {
      const email = `${randomUUID()}@example.org`;
      const person = await party(db, null);

      await db.query(
        `insert into public.donors(tenant_id,party_id,name,email,type)
         values ($1,$2,'Mary Smith',$3,'individual')`,
        [A, person, email],
      );
      await db.query("select set_config('app.current_tenant_id',$1,true)", [A]);

      const found = (
        await db.query<{
          hits: { id: string; agrees: boolean; revision: string }[];
        }>("select private.find_crm_people($1,$2) as hits", [
          A,
          JSON.stringify([
            { row_number: 1, email, first_name: "Mary", last_name: "Smith" },
          ]),
        ])
      ).rows[0]?.hits[0];

      expect(found).toMatchObject({ id: person, agrees: true });
      const revision = found?.revision;
      expect(revision).toMatch(/^[0-9a-f]{64}$/);

      await db.query(
        "select private.record_party_kind($1,$2,'org','staff',null,null)",
        [A, person],
      );

      await denied(
        db,
        "CRM01",
        "select private.check_crm_people($1,$2) as answer",
        [
          A,
          JSON.stringify([
            {
              row_number: 1,
              record_id: person,
              record_revision: revision,
              given: [
                { field: "first_name", value: "Mary" },
                { field: "last_name", value: "Smith" },
                { field: "email", value: email },
              ],
            },
          ]),
        ],
      );
    }));
});
