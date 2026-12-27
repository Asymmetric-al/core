import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn, readInteger } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  admitHosts,
  asCaller,
  attempt,
  endClean,
  inTx,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";

import type { Side } from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const CHECK =
  "SELECT private.check_publish_worker_safety($1, '{}'::uuid[], $2::uuid[], $3) AS workers";

const REQUEST = `SELECT public.request_site_publish(
    p_tenant_id => $1, p_site_id => $2, p_page_doc_id => gen_random_uuid(), p_page_version_id => gen_random_uuid(),
    p_page_slug => $3, p_subject_kind => $4, p_ministry_assignment_id => NULL, p_fund_id => $5,
    p_referenced_worker_ids => '{}', p_referenced_fund_ids => $6::uuid[], p_navigation_doc_id => NULL,
    p_navigation_updated_at => NULL, p_reach => 'listed', p_locale => 'en') AS r`;

const UNAVAILABLE = {
  ok: false,
  code: "42501",
  hint: "fund_unavailable",
  message: "Referenced fund is not available in this organization",
};

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-66: the publish check itself refuses another organization's fund (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    async function fund(
      side: Side,
      name: string,
      options: { hidden?: boolean; closed?: boolean; missionary?: string } = {},
    ) {
      const id = randomUUID();
      await role(db, null);
      await db.query(
        `INSERT INTO public.funds
           (id, tenant_id, legal_entity_id, name, fund_kind, public_visibility, is_active, missionary_id)
         VALUES ($1, $2, $3, $4, $5::text, $6, $7, $8)`,
        [
          id,
          side.tenant,
          side.entity,
          name,
          options.missionary ? "missionary" : "organization",
          options.hidden ? "hidden" : "listed",
          !options.closed,
          options.missionary ?? null,
        ],
      );

      return id;
    }

    async function world() {
      const { A, B } = await seedTwoTenants(db);

      const funds = async (side: Side) => ({
        open: await fund(side, "Open Fund"),
        hidden: await fund(side, "Hidden Fund", { hidden: true }),
        closed: await fund(side, "Closed Fund", { closed: true }),
      });

      return { A, B, a: await funds(A), b: await funds(B) };
    }

    it("runs as a role that row security does not hide the other organization from, so only the check's own condition can refuse", () =>
      inTx(db, async () => {
        const { A, B, a, b } = await world();
        await role(db, null);

        const visible = await db.query(
          "SELECT count(*)::int AS n FROM public.funds WHERE id = ANY($1::uuid[])",
          [[a.open, b.open]],
        );

        expect(readInteger(readColumn(visible.rows[0], "n"))).toBe(2);

        for (const [reader, own, foreign] of [
          [A, a, b],
          [B, b, a],
        ] as const) {
          for (const reach of ["listed", "link_only"]) {
            await expect(
              attempt(db, CHECK, [reader.tenant, [own.open], reach]),
            ).resolves.toMatchObject({ ok: true, rows: [{ workers: [] }] });

            for (const [state, id] of Object.entries(foreign)) {
              await expect(
                attempt(db, CHECK, [reader.tenant, [id], reach]),
                `another organization's ${state} fund`,
              ).resolves.toMatchObject(UNAVAILABLE);
              await expect(
                attempt(db, CHECK, [reader.tenant, [own.open, id], reach]),
                `another organization's ${state} fund beside an own fund`,
              ).resolves.toMatchObject(UNAVAILABLE);
            }
          }
        }
      }));

    it("names only the other organization's fund in the refusal, and never its worker", () =>
      inTx(db, async () => {
        const { A, B, a } = await world();
        const missionary = await worker(db, B, "standard");
        const project = await fund(B, "Field Project", { missionary });
        await role(db, null);

        await expect(
          attempt(
            db,
            `DO $$
             DECLARE v_detail text;
             BEGIN
               PERFORM private.check_publish_worker_safety('${A.tenant}', '{}', ARRAY['${a.open}','${project}']::uuid[], 'listed');
               RAISE EXCEPTION 'published';
             EXCEPTION WHEN insufficient_privilege THEN
               GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
               RAISE EXCEPTION 'detail: %', v_detail;
             END $$`,
          ),
        ).resolves.toMatchObject({ message: `detail: fund_id=${project}` });
      }));

    it("refuses a publish request for another organization's fund, as its subject or in its body, with row security and the release's own key both out of the way", () =>
      inTx(db, async () => {
        const { A, a, b } = await world();
        const publisher = await staff(db, A, "admin");
        const { siteId } = await admitHosts(db, A);

        const request = (
          slug: string,
          subject: string | null,
          body: string[],
        ) =>
          asCaller(db, publisher, REQUEST, [
            A.tenant,
            siteId,
            slug,
            subject ? "project" : "standard",
            subject,
            body,
          ]);

        const intents = async () => {
          await role(db, null);

          const { rows } = await db.query(
            "SELECT count(*)::int AS n FROM public.publish_intents WHERE tenant_id = $1",
            [A.tenant],
          );

          return readInteger(readColumn(rows[0], "n"));
        };

        await role(db, null);
        await db.query("ALTER TABLE public.funds DISABLE ROW LEVEL SECURITY");
        await db.query(
          "ALTER TABLE public.site_releases DROP CONSTRAINT site_releases_fund_fkey",
        );

        await expect(
          request("foreign-subject", b.open, []),
        ).resolves.toMatchObject(UNAVAILABLE);
        await expect(
          request("foreign-body", null, [a.open, b.open]),
        ).resolves.toMatchObject(UNAVAILABLE);
        await expect(intents()).resolves.toBe(0);

        await expect(
          request("own-subject", a.open, [a.open]),
        ).resolves.toMatchObject({ ok: true });
        await expect(intents()).resolves.toBe(1);
      }));
  },
);
