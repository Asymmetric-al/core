import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { commitment } from "../issue-2685/monthly-commitment-fixture";
import { donorPortal } from "../issue-2682/donor-screen";
import { postingKit } from "./donor-giving-posting-harness";
import { readRow, readRowId, readText } from "./postgres-result";
import { namedGiversKit } from "./worker-named-givers-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  person,
  role,
  staff,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const MIGRATIONS = "supabase/migrations";

async function rollbackOfTheReaders() {
  const files = await readdir(MIGRATIONS);

  const [name, ...others] = files.filter(
    (file) =>
      file.startsWith("rollback_") &&
      file.endsWith("_al2671_missionary_named_givers.sql"),
  );

  assert.isDefined(name);
  expect(others).toEqual([]);

  return await readFile(`${MIGRATIONS}/${name}`, "utf-8");
}

const STARTS_UNNAMED =
  "SELECT public.signed_in_giver_starts_unnamed($1, $2, $3) AS answer";

describe.skipIf(!ADMIN_URL)(
  "what naming givers to missionaries leaves alone, and where a signed-in gift starts (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);
    const givers = namedGiversKit(db, kit);

    beforeAll(() => db.connect());

    afterAll(async () => {
      await endClean(db);
    });

    it("answers staff the same with and without the missionaries' new readers", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const owner = await givers.missionaryIn(A);
        const donors: string[] = [];

        for (const preferences of [
          {},
          { defaultAnonymousToRecipient: false },
          { defaultAnonymousToRecipient: true },
          { defaultAnonymousToPublic: true },
        ]) {
          for (const anonymous of [false, true]) {
            const giver = await givers.supporter(A, { preferences });
            donors.push(giver.id);
            await givers.give(
              admin,
              A,
              giver,
              [{ amount: 2500, missionary: owner.worker }],
              anonymous,
            );
            await commitment(db, A, {
              donor: giver.id,
              worker: owner.worker,
              anonymous,
            });
          }
        }

        const team = [
          admin,
          await staff(db, A, "finance"),
          await staff(db, A, "development"),
          await staff(db, A, "member_care"),
        ];

        const askAll = async (who: Staff) => {
          const answers: {
            sql: string;
            ok: boolean;
            code?: string;
            rows: unknown;
          }[] = [];

          for (const [sql, args] of [
            [
              "SELECT public.staff_recurring_commitments($1, NULL, NULL, 200) AS answer",
              [A.tenant],
            ],
            [
              "SELECT to_jsonb(gift) AS answer FROM public.staff_monthly_gifts() AS gift",
              [],
            ],
            [
              "SELECT id, public.staff_gift_commitment(id) AS answer FROM unnest($1::uuid[]) AS id",
              [donors],
            ],
            [
              "SELECT id, public.staff_crm_person_record(id) AS answer FROM unnest($1::uuid[]) AS id",
              [donors],
            ],
            [
              "SELECT public.staff_giving_report('missionaries', NULL, NULL) AS answer",
              [],
            ],
            [
              "SELECT public.staff_giving_report('donors', NULL, NULL) AS answer",
              [],
            ],
            [
              "SELECT public.staff_giving_report_snapshot('donors') AS answer",
              [],
            ],
          ] as const) {
            const { ok, code, rows } = await asCaller(db, who, sql, [...args]);
            answers.push({ sql, ok, code, rows });
          }

          return answers;
        };

        const withReaders = [];

        for (const who of team) {
          withReaders.push(await askAll(who));
        }

        const rollback = await rollbackOfTheReaders();
        await role(db, null);
        await db.query(rollback.replaceAll(/^(?:BEGIN|COMMIT);$/gmu, ""));

        for (const [index, who] of team.entries()) {
          await expect(askAll(who)).resolves.toEqual(withReaders[index]);
        }

        expect(withReaders[1]?.map(({ ok }) => ok)).toEqual(
          Array.from({ length: 7 }, () => true),
        );
        expect(JSON.stringify(withReaders)).toContain(donors[0]);
      }));

    async function signedInGiver(side: Side, preferences: string | null) {
      const giver = await person(db, side, { link: true, donor: true });
      await role(db, null);
      await db.query(
        "UPDATE public.donors SET giving_preferences = $2::jsonb WHERE id = $1",
        [giver.donor, preferences],
      );

      return giver.user;
    }

    async function startsUnnamed(
      target: { fund?: string; worker?: string },
      user: unknown,
    ) {
      await role(db, "service_role");

      const { rows } = await db.query(STARTS_UNNAMED, [
        target.fund ?? null,
        target.worker ?? null,
        user,
      ]);

      await role(db, null);

      return readRow(rows[0]).answer;
    }

    async function donorLogin(side: Side, user: unknown): Promise<Staff> {
      await role(db, null);
      await db.query(
        `INSERT INTO public.profiles (id, user_id, tenant_id, email)
         VALUES ($1::uuid, $1::uuid, $2, $1::uuid::text || '@donor.test') ON CONFLICT DO NOTHING`,
        [user, side.tenant],
      );

      const { rows } = await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
         VALUES ($1, $2, 'donor', true) RETURNING id`,
        [user, side.tenant],
      );

      return {
        user: readText(user),
        tenant: side.tenant,
        assignment: readRowId(rows[0]),
      };
    }

    async function settingsHideName(login: Staff) {
      const { donor } = await donorPortal(db, login);

      return donor.givingPreferences.defaultAnonymousToRecipient === true;
    }

    it.each([
      ["never set", "{}", false],
      ["never written", null, false],
      ["empty", "null", false],
      ["cleared", '{"defaultAnonymousToRecipient": null}', false],
      ["show my name", '{"defaultAnonymousToRecipient": false}', false],
      ["hide my name", '{"defaultAnonymousToRecipient": true}', true],
      [
        "a value nobody can read",
        '{"defaultAnonymousToRecipient": "no"}',
        true,
      ],
      ["a list in place of the settings", "[]", true],
      ["a text in place of the settings", '"hidden"', true],
    ])(
      "starts a gift to a fund or a missionary from the giver's setting, and shows the same in Settings: %s",
      (_label, preferences, unnamed) =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const owner = await givers.missionaryIn(A);
          const user = await signedInGiver(A, preferences);

          await expect(startsUnnamed({ fund: A.fund }, user)).resolves.toBe(
            unnamed,
          );
          await expect(
            startsUnnamed({ worker: owner.worker }, user),
          ).resolves.toBe(unnamed);
          await expect(
            donorLogin(A, user).then(settingsHideName),
          ).resolves.toBe(unnamed);
        }),
    );

    it.each(["[]", '{"defaultAnonymousToRecipient": "no"}'])(
      "writes a whole setting when the donor saves over %s",
      (stored) =>
        inTx(db, async () => {
          const { A } = await kit.world();
          const user = await signedInGiver(A, stored);
          const login = await donorLogin(A, user);

          for (const hidden of [false, true]) {
            const saved = await asCaller(
              db,
              login,
              "SELECT public.update_donor_portal_profile($1, '{}'::jsonb, $2::jsonb)",
              [
                A.tenant,
                JSON.stringify({
                  giving_preferences: { defaultAnonymousToRecipient: hidden },
                }),
              ],
            );

            expect(saved.ok, saved.message).toBe(true);
            await expect(settingsHideName(login)).resolves.toBe(hidden);
            await expect(startsUnnamed({ fund: A.fund }, user)).resolves.toBe(
              hidden,
            );
          }
        }),
    );

    it("reads the setting of the organization the gift goes to, and answers nothing for an unknown or unclear target", () =>
      inTx(db, async () => {
        const { A, B } = await kit.world();
        const owner = await givers.missionaryIn(A);

        const user = await signedInGiver(
          A,
          '{"defaultAnonymousToRecipient": true}',
        );

        await expect(startsUnnamed({ fund: A.fund }, user)).resolves.toBe(true);
        await expect(startsUnnamed({ fund: B.fund }, user)).resolves.toBe(
          false,
        );
        await expect(
          startsUnnamed({ fund: randomUUID() }, user),
        ).resolves.toBeNull();
        await expect(startsUnnamed({}, user)).resolves.toBeNull();
        await expect(
          startsUnnamed({ fund: A.fund, worker: owner.worker }, user),
        ).resolves.toBeNull();
      }));

    it("lets only the server ask", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const owner = await givers.missionaryIn(A);

        for (const caller of [admin, owner]) {
          await expect(
            asCaller(db, caller, STARTS_UNNAMED, [A.fund, null, caller.user]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }
      }));
  },
);
