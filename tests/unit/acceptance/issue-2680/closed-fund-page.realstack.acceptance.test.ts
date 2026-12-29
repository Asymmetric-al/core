import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, asRole, lit } from "./harness";
import {
  admissionIds,
  insertRelease,
  seedAdmission,
} from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const migrationText = (name: string) =>
  readFileSync(
    new URL(`../../../../supabase/migrations/${name}`, import.meta.url),
    "utf-8",
  );

const REPLACED = {
  "private.site_release_servable(uuid,uuid[],uuid[],text)":
    "20261213020000_wp7_4c_public_admission.sql",
  "public.read_public_release(text,text,uuid)":
    "20261218040000_wp7_4d_public_release_read.sql",
  "public.read_public_project_frame(text,text,uuid)":
    "20261225010000_wp7_4e_1_public_frames.sql",
  "public.read_public_site(text)":
    "20270116010000_n2_3_public_site_identity.sql",
  "public.admit_public_request_v2(text,text)":
    "20270149010000_a7b_one_admission_read.sql",
};

const ADDED = [
  "public.web_studio_release_fund_unavailable(uuid,uuid)",
  "private.public_site_body(public.site_releases)",
  "private.unavailable_site_funds(public.site_releases)",
];

function earlierDefinition(signature: string, file: string) {
  const name = signature.slice(0, signature.indexOf("("));

  const [definition] =
    new RegExp(
      String.raw`CREATE (?:OR REPLACE )?FUNCTION ${name.replace(".", String.raw`\.`)}\([\s\S]*?\n\$\$;`,
    ).exec(migrationText(file)) ?? [];

  if (!definition) {
    throw new Error(`${file} does not define ${name}`);
  }

  return definition.replace(/^CREATE FUNCTION/, "CREATE OR REPLACE FUNCTION");
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-100: a live page outlives a fund it links to (real database, rolled back)",
  { timeout: 120_000 },
  () => {
    const id = admissionIds();
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      await seedAdmission(db, id);
    });

    afterAll(async () => {
      await db?.query("rollback").catch(() => undefined);
      await db?.end();
    });

    async function aside(run: () => Promise<void>) {
      await db.query("savepoint aside");

      try {
        await run();
      } finally {
        await db.query("rollback to savepoint aside");
      }
    }

    it.each([
      ["closed", "is_active = false"],
      ["hidden", "public_visibility = 'hidden'"],
    ])(
      "keeps a page that links by path to a fund's own page, and that link, once the fund is %s",
      async (_state, change) => {
        await aside(async () => {
          await insertRelease(db, id, {
            tenant: id.TA,
            site: id.sites.a,
            kind: "page",
            path: "/wells",
            subject: { kind: "project", fund: id.funds.open },
          });

          const body = {
            title: "Our work",
            blocks: [
              {
                blockType: "call-to-action",
                buttonLabel: "Read about the wells",
                buttonHref: "/wells",
              },
              {
                blockType: "call-to-action",
                buttonLabel: "Give",
                buttonHref: `/checkout?fund_id=${id.funds.open}`,
              },
              {
                blockType: "cards",
                items: [
                  {
                    title: "More wells",
                    text: "By the school",
                    buttonLabel: "Help",
                    buttonHref: `/checkout?fund_id=${id.funds.open}`,
                  },
                  { title: "News", text: "This week", buttonHref: "/wells" },
                ],
              },
            ],
          };

          const release = await insertRelease(db, id, {
            tenant: id.TA,
            site: id.sites.a,
            kind: "page",
            path: "/our-work",
            funds: [id.funds.open],
            body,
          });

          const visit = async () => {
            const answer = await asRole(db, {})(
              "anon",
              { headers: { "x-asym-live-fund-links": "1" } },
              `select a.release_id, r.body
                 from public.admit_public_request_v2(${lit(id.hosts.a)}, '/our-work') as a
                 cross join lateral public.read_public_release(${lit(id.hosts.a)}, '/our-work', a.release_id) as r`,
            );

            expect(answer).toMatchObject({ code: null });

            return answer.rows;
          };

          await expect(visit()).resolves.toMatchObject([
            { release_id: release, body },
          ]);
          await db.query(`update public.funds set ${change} where id = $1`, [
            id.funds.open,
          ]);
          await expect(visit()).resolves.toMatchObject([
            {
              release_id: release,
              body: {
                blocks: [
                  { buttonHref: "/wells" },
                  { buttonLabel: "Give", buttonHref: "" },
                  {
                    items: [
                      {
                        title: "More wells",
                        text: "By the school",
                        buttonLabel: "Help",
                        buttonHref: "",
                      },
                      {
                        title: "News",
                        text: "This week",
                        buttonHref: "/wells",
                      },
                    ],
                  },
                ],
              },
            },
          ]);
        });
      },
    );

    it("goes back to the earlier readers exactly, by the files its migration names, and forward again", async () => {
      await aside(async () => {
        const functions = async () =>
          (
            await db.query<{
              signature: string;
              definition: string;
              owner: string;
              acl: string | null;
            }>(
              `select p.oid::regprocedure::text as signature,
                      pg_catalog.pg_get_functiondef(p.oid) as definition,
                      p.proowner::regrole::text as owner,
                      p.proacl::text as acl
                 from pg_catalog.pg_proc as p
                where p.oid = any (
                        select pg_catalog.to_regprocedure(s)
                          from pg_catalog.unnest($1::text[]) as s)
                order by p.oid::regprocedure::text collate "C"`,
              [[...Object.keys(REPLACED), ...ADDED]],
            )
          ).rows;

        const forward = migrationText(
          "20270311070000_al3339_live_page_fund_availability.sql",
        );

        const back = [
          ...ADDED.map((signature) => `DROP FUNCTION ${signature};`),
          ...Object.entries(REPLACED).map(([signature, file]) =>
            earlierDefinition(signature, file),
          ),
        ].join("\n");

        for (const file of Object.values(REPLACED)) {
          expect(forward.slice(0, forward.indexOf("BEGIN;"))).toContain(
            file.slice(0, 14),
          );
        }

        const apply = () =>
          db.query(
            forward.slice(
              forward.indexOf("BEGIN;") + "BEGIN;".length,
              forward.lastIndexOf("COMMIT;"),
            ),
          );

        await db.query(back);
        const earlier = await functions();
        await apply();
        const landed = await functions();
        await db.query(back);
        await expect(functions()).resolves.toEqual(earlier);
        await apply();
        await expect(functions()).resolves.toEqual(landed);

        expect(landed).toHaveLength(8);
        expect(earlier).toHaveLength(5);

        for (const { signature, definition } of earlier) {
          expect(definition).not.toBe(
            landed.find((row) => row.signature === signature)?.definition,
          );
        }
      });
    });
  },
);
