import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRowId, readText } from "../issue-2681/postgres-result";
import { insertPostedGift, seedTenant } from "./harness";
import type { Tenant } from "./harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  refusal,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "authenticated SECURITY DEFINER readers return nothing for another organization's ids (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    type World = {
      A: Tenant;
      B: Tenant;
      callerA: Staff;
      callerB: Staff;
    };

    const staffOf = (side: Tenant) => staff(db, side, "finance");

    const claiming = (who: Staff, tenant: string) => ({
      "x-asym-tenant": tenant,
      "x-asym-assignment": who.assignment,
    });

    async function twoOrganizations(): Promise<World> {
      const A = await seedTenant(db, "A");
      const B = await seedTenant(db, "B");

      return {
        A,
        B,
        callerA: await staffOf(A),
        callerB: await staffOf(B),
      };
    }

    async function createSite(side: Tenant, label: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            "INSERT INTO public.sites (tenant_id, name) VALUES ($1, $2) RETURNING id",
            [side.tenant, `Guard site ${label}`],
          )
        ).rows[0],
      );
    }

    async function verifiedHost(side: Tenant, label: string) {
      const site = await createSite(side, label);
      const host = `${label.toLowerCase()}-${side.tenant.slice(0, 8)}.guard.example.org`;
      await db.query(
        `INSERT INTO public.site_domains
           (host, tenant_id, site_id, surfaces, expected_project, control_proved_at, attached_at,
            routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
         VALUES ($1, $2, $3, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())`,
        [host, side.tenant, site],
      );

      return host;
    }

    async function livePage(side: Tenant, editor: Staff, label: string) {
      const site = await createSite(side, label);
      const doc = randomUUID();
      const path = `/guard-${label.toLowerCase()}`;
      await db.query(
        `WITH intent AS (
           INSERT INTO public.publish_intents
             (tenant_id, site_id, requested_by, assignment_id, resolved_reach, page_doc_id,
              page_version_id, page_path, subject_kind, expected_page_head_revision,
              expires_at, status, fulfilled_at, fulfil_digest)
           VALUES ($1, $2, $5, $6, 'listed', $3, gen_random_uuid(), $4, 'standard',
                   0, now() + interval '1 hour', 'fulfilled', now(), repeat('a', 64))
           RETURNING *
         ), inserted_release AS (
           INSERT INTO public.site_releases
             (tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id, path,
              subject_kind, reach, content_digest, body, published_by, published_by_assignment_id)
           SELECT tenant_id, site_id, id, 'page', page_doc_id, page_version_id, page_path,
                  subject_kind, resolved_reach, fulfil_digest, '{}'::jsonb, requested_by, assignment_id
             FROM intent
           RETURNING *
         )
         INSERT INTO public.site_release_heads
           (tenant_id, site_id, doc_kind, doc_id, locale, status, path, release_id)
         SELECT tenant_id, site_id, doc_kind, doc_id, locale, 'live', path, id FROM inserted_release`,
        [side.tenant, site, doc, path, editor.user, editor.assignment],
      );

      return { site, doc, path };
    }

    describe("public.posted_gift_anonymity_for_staff(uuid[])", () => {
      const read = (
        who: Staff,
        ids: string[],
        headers?: Record<string, string>,
      ) =>
        asCaller(
          db,
          who,
          `SELECT posted_gift_id, is_anonymous
             FROM public.posted_gift_anonymity_for_staff($1::uuid[])
            ORDER BY posted_gift_id`,
          [ids],
          headers,
        );

      it("returns tenant A's gift to tenant A staff, and nothing of it to tenant B staff who name its id", () =>
        inTx(db, async () => {
          const w = await twoOrganizations();

          const giftA = await insertPostedGift(db, w.A, {
            amount: 2500,
            anonymous: true,
            lines: [{ amount: 2500 }],
          });

          const giftB = await insertPostedGift(db, w.B, {
            amount: 1500,
            lines: [{ amount: 1500 }],
          });

          const ownA = await read(w.callerA, [giftA]);
          expect(ownA.ok, refusal(ownA)).toBe(true);
          expect(
            ownA.rows,
            "positive control: A's staff read A's gift",
          ).toEqual([{ posted_gift_id: giftA, is_anonymous: true }]);

          const ownB = await read(w.callerB, [giftB]);
          expect(ownB.ok, refusal(ownB)).toBe(true);
          expect(
            ownB.rows,
            "the B caller is a valid staff caller in its own organization",
          ).toEqual([{ posted_gift_id: giftB, is_anonymous: false }]);

          const crossed = await read(w.callerB, [giftA, giftB]);
          expect(crossed.ok, refusal(crossed)).toBe(true);
          expect(
            crossed.rows,
            "B's staff naming A's gift id must not learn that it exists or whether it is anonymous",
          ).toEqual([{ posted_gift_id: giftB, is_anonymous: false }]);

          const spoofed = await read(
            w.callerB,
            [giftA],
            claiming(w.callerB, w.A.tenant),
          );

          expect(spoofed.ok, refusal(spoofed)).toBe(true);
          expect(
            spoofed.rows,
            "B's staff naming tenant A in the request header still read nothing of A",
          ).toEqual([]);
        }));
    });

    describe("public.web_studio_publish_hosts(uuid)", () => {
      const read = (
        who: Staff,
        tenant: string,
        headers?: Record<string, string>,
      ) =>
        asCaller(
          db,
          who,
          "SELECT host FROM public.web_studio_publish_hosts($1::uuid) ORDER BY host",
          [tenant],
          headers,
        );

      const hosts = (rows: Awaited<ReturnType<typeof read>>["rows"]) =>
        rows.map((r) => readText(r.host));

      it("lists tenant A's verified host to tenant A staff, and none of A's hosts to tenant B staff", () =>
        inTx(db, async () => {
          const w = await twoOrganizations();
          const hostA = await verifiedHost(w.A, "A");
          const hostB = await verifiedHost(w.B, "B");

          const ownA = await read(w.callerA, w.A.tenant);
          expect(ownA.ok, refusal(ownA)).toBe(true);
          expect(
            hosts(ownA.rows),
            "positive control: A's staff see A's verified host",
          ).toContain(hostA);
          expect(
            hosts(ownA.rows),
            "A's staff reading their own organization never see B's host",
          ).not.toContain(hostB);

          const crossed = await read(w.callerB, w.A.tenant);
          expect(crossed.ok, refusal(crossed)).toBe(true);
          expect(
            hosts(crossed.rows),
            "B's staff asking for tenant A's publish hosts get nothing",
          ).toEqual([]);

          const ownB = await read(w.callerB, w.B.tenant);
          expect(ownB.ok, refusal(ownB)).toBe(true);
          expect(
            hosts(ownB.rows),
            "positive control: B's staff see B's verified host",
          ).toContain(hostB);
          expect(
            hosts(ownB.rows),
            "B's own host list excludes A's host",
          ).not.toContain(hostA);

          const spoofed = await read(
            w.callerB,
            w.A.tenant,
            claiming(w.callerB, w.A.tenant),
          );

          expect(spoofed.ok, refusal(spoofed)).toBe(true);
          expect(
            hosts(spoofed.rows),
            "B's staff naming tenant A in the request header get nothing",
          ).toEqual([]);
        }));
    });

    describe("public.web_studio_live_site_pages(uuid, uuid, text)", () => {
      const read = (
        who: Staff,
        tenant: string,
        site: string,
        headers?: Record<string, string>,
      ) =>
        asCaller(
          db,
          who,
          `SELECT doc_id, path FROM public.web_studio_live_site_pages($1::uuid, $2::uuid, 'en')
            ORDER BY path`,
          [tenant, site],
          headers,
        );

      it("lists tenant A's live page to tenant A staff, and nothing of A's site to tenant B staff", () =>
        inTx(db, async () => {
          const w = await twoOrganizations();
          const a = await livePage(w.A, w.callerA, "A");
          const b = await livePage(w.B, w.callerB, "B");

          const ownA = await read(w.callerA, w.A.tenant, a.site);
          expect(ownA.ok, refusal(ownA)).toBe(true);
          expect(
            ownA.rows,
            "positive control: A's staff see A's live page",
          ).toEqual([{ doc_id: a.doc, path: a.path }]);

          const ownB = await read(w.callerB, w.B.tenant, b.site);
          expect(ownB.ok, refusal(ownB)).toBe(true);
          expect(
            ownB.rows,
            "the B caller is a valid Web Studio editor in its own organization",
          ).toEqual([{ doc_id: b.doc, path: b.path }]);

          const crossed = await read(w.callerB, w.A.tenant, a.site);
          expect(crossed.ok, refusal(crossed)).toBe(true);
          expect(
            crossed.rows,
            "B's staff naming tenant A and A's site get nothing",
          ).toEqual([]);

          const ownTenantForeignSite = await read(
            w.callerB,
            w.B.tenant,
            a.site,
          );

          expect(ownTenantForeignSite.ok, refusal(ownTenantForeignSite)).toBe(
            true,
          );
          expect(
            ownTenantForeignSite.rows,
            "B's staff naming their own tenant with A's site id get nothing of A's site",
          ).toEqual([]);

          const spoofed = await read(
            w.callerB,
            w.A.tenant,
            a.site,
            claiming(w.callerB, w.A.tenant),
          );

          expect(spoofed.ok, refusal(spoofed)).toBe(true);
          expect(
            spoofed.rows,
            "B's staff naming tenant A in the request header get nothing",
          ).toEqual([]);
        }));
    });

    describe("public.web_studio_site_live_host(uuid, uuid)", () => {
      const read = (
        who: Staff,
        tenant: string,
        site: string,
        headers?: Record<string, string>,
      ) =>
        asCaller(
          db,
          who,
          "SELECT host FROM public.web_studio_site_live_host($1::uuid, $2::uuid)",
          [tenant, site],
          headers,
        );

      async function siteWithHome(side: Tenant, label: string) {
        const site = await createSite(side, label);
        const host = `live-${label.toLowerCase()}-${side.tenant.slice(0, 8)}.guard.example.org`;
        await db.query(
          `INSERT INTO public.site_domains
             (host, tenant_id, site_id, surfaces, expected_project, control_proved_at, attached_at,
              routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
           VALUES ($1, $2, $3, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())`,
          [host, side.tenant, site],
        );
        await db.query(
          "UPDATE public.sites SET primary_domain = $3 WHERE tenant_id = $1 AND id = $2",
          [side.tenant, site, host],
        );

        return { site, host };
      }

      it("names the Site's live website name to its own organization's editor, as checkout's way back does, and nothing to another organization", () =>
        inTx(db, async () => {
          const w = await twoOrganizations();
          const a = await siteWithHome(w.A, "A");
          const b = await siteWithHome(w.B, "B");

          const ownA = await read(w.callerA, w.A.tenant, a.site);
          expect(ownA.ok, refusal(ownA)).toBe(true);
          expect(ownA.rows, "positive control").toEqual([{ host: a.host }]);

          const ownB = await read(w.callerB, w.B.tenant, b.site);
          expect(ownB.ok, refusal(ownB)).toBe(true);
          expect(ownB.rows).toEqual([{ host: b.host }]);

          const crossed = await read(w.callerB, w.A.tenant, a.site);
          expect(crossed.ok, refusal(crossed)).toBe(true);
          expect(crossed.rows, "B's staff naming tenant A").toEqual([]);

          const foreignSite = await read(w.callerB, w.B.tenant, a.site);
          expect(foreignSite.ok, refusal(foreignSite)).toBe(true);
          expect(foreignSite.rows, "B's tenant with A's site").toEqual([]);

          const spoofed = await read(
            w.callerB,
            w.A.tenant,
            a.site,
            claiming(w.callerB, w.A.tenant),
          );

          expect(spoofed.ok, refusal(spoofed)).toBe(true);
          expect(spoofed.rows, "B naming A in the header").toEqual([]);
        }));

      it("names nothing for an inactive Site, a name not yet active, or a Site with no primary name", () =>
        inTx(db, async () => {
          const w = await twoOrganizations();
          const inactive = await siteWithHome(w.A, "Inactive");
          await db.query(
            "UPDATE public.sites SET status = 'inactive' WHERE id = $1",
            [inactive.site],
          );
          const unproved = await siteWithHome(w.A, "Unproved");
          await db.query(
            "UPDATE public.site_domains SET activation_proved_at = NULL WHERE host = $1",
            [unproved.host],
          );
          const nameless = await createSite(w.A, "Nameless");

          for (const site of [inactive.site, unproved.site, nameless]) {
            const answer = await read(w.callerA, w.A.tenant, site);
            expect(answer.ok, refusal(answer)).toBe(true);
            expect(answer.rows, site).toEqual([]);
          }
        }));

      it.each(["suspended", "closed"])(
        "names nothing for a %s organization's Site, as admission answers none of its names",
        (status) =>
          inTx(db, async () => {
            const w = await twoOrganizations();
            const a = await siteWithHome(w.A, "Paused");
            const before = await read(w.callerA, w.A.tenant, a.site);
            expect(before.ok, refusal(before)).toBe(true);
            expect(before.rows, "positive control").toEqual([{ host: a.host }]);
            await db.query(
              "UPDATE public.tenants SET status = $2 WHERE id = $1",
              [w.A.tenant, status],
            );
            const after = await read(w.callerA, w.A.tenant, a.site);
            expect(after.ok, refusal(after)).toBe(true);
            expect(after.rows).toEqual([]);
          }),
      );

      it("is a STABLE definer with an empty search path that only authenticated may execute", async () => {
        const { rows } = await db.query(
          `SELECT p.prosecdef, p.provolatile, p.proconfig,
                  pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                  pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
             FROM pg_catalog.pg_proc AS p
            WHERE p.oid = 'public.web_studio_site_live_host(uuid, uuid)'::regprocedure`,
        );

        expect(rows).toEqual([
          {
            prosecdef: true,
            provolatile: "s",
            proconfig: ['search_path=""'],
            owner: "postgres",
            anon: false,
            authenticated: true,
            service_role: false,
          },
        ]);
      });
    });

    describe("public.organization_website_host()", () => {
      const read = (who: Staff, headers?: Record<string, string>) =>
        asCaller(
          db,
          who,
          "SELECT host FROM public.organization_website_host()",
          [],
          headers,
        );

      async function createDefaultSiteWithHost(side: Tenant, label: string) {
        await role(db, null);

        const site = readRowId(
          (
            await db.query(
              "INSERT INTO public.sites (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id",
              [side.tenant, `Default site ${label}`],
            )
          ).rows[0],
        );

        const host = `org-${label.toLowerCase()}-${side.tenant.slice(0, 8)}.guard.example.org`;
        await db.query(
          `INSERT INTO public.site_domains
             (host, tenant_id, site_id, surfaces, expected_project, control_proved_at, attached_at,
              routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
           VALUES ($1, $2, $3, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())`,
          [host, side.tenant, site],
        );
        await db.query(
          "UPDATE public.sites SET primary_domain = $3 WHERE tenant_id = $1 AND id = $2",
          [side.tenant, site, host],
        );

        return { site, host };
      }

      async function addMembershipWithRole(
        side: Tenant,
        membershipRole: "donor" | "missionary",
        existingUserId?: Staff["user"],
      ): Promise<Staff & { email: string }> {
        await role(db, null);
        const userId = existingUserId ?? randomUUID();

        if (!existingUserId) {
          await db.query(
            `INSERT INTO auth.users
               (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
             VALUES
               ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                $2, '', now(), '{}'::jsonb, '{}'::jsonb, now(), now())`,
            [
              userId,
              `${membershipRole}-${userId.slice(0, 8)}@guard.example.org`,
            ],
          );
        }

        const assignment = readRowId(
          (
            await db.query(
              `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
             VALUES ($1, $2, $3, true)
             RETURNING id`,
              [userId, side.tenant, membershipRole],
            )
          ).rows[0],
        );

        return {
          user: userId,
          tenant: side.tenant,
          assignment,
          email: `${membershipRole}-${userId.slice(0, 8)}@guard.example.org`,
        };
      }

      it("returns the active org's default Site live host to signed-in donors and staff, refuses missionary-only callers, isolates org A from org B, and scopes dual-org users to their active org only", () =>
        inTx(db, async () => {
          const w = await twoOrganizations();
          const a = await createDefaultSiteWithHost(w.A, "A");
          const b = await createDefaultSiteWithHost(w.B, "B");
          const donorA = await addMembershipWithRole(w.A, "donor");
          const missionaryA = await addMembershipWithRole(w.A, "missionary");
          const dualInA = await addMembershipWithRole(w.A, "donor");

          const dualInB = await addMembershipWithRole(
            w.B,
            "donor",
            dualInA.user,
          );

          const staffA = await read(w.callerA);
          expect(staffA.ok, refusal(staffA)).toBe(true);
          expect(staffA.rows, "staff positive control").toEqual([
            { host: a.host },
          ]);

          const ownDonorA = await read(donorA);
          expect(ownDonorA.ok, refusal(ownDonorA)).toBe(true);
          expect(ownDonorA.rows, "donor positive control").toEqual([
            { host: a.host },
          ]);

          const ownMissionaryA = await read(missionaryA);
          expect(ownMissionaryA.ok, refusal(ownMissionaryA)).toBe(true);
          expect(
            ownMissionaryA.rows,
            "missionary-only assignment must not read sites.primary_domain",
          ).toEqual([]);

          const spoofed = await read(
            w.callerB,
            claiming(w.callerB, w.A.tenant),
          );

          expect(spoofed.ok, refusal(spoofed)).toBe(true);
          expect(
            spoofed.rows,
            "org B caller spoofing org A header gets nothing",
          ).toEqual([]);

          const dualAsA = await read(dualInA);
          expect(dualAsA.ok, refusal(dualAsA)).toBe(true);
          expect(dualAsA.rows, "dual-org caller scoped to A").toEqual([
            { host: a.host },
          ]);

          const dualAsB = await read(dualInB);
          expect(dualAsB.ok, refusal(dualAsB)).toBe(true);
          expect(dualAsB.rows, "dual-org caller scoped to B").toEqual([
            { host: b.host },
          ]);

          const noHeader = await read(dualInA, {});
          expect(noHeader.ok, refusal(noHeader)).toBe(true);
          expect(noHeader.rows, "missing tenant header fails closed").toEqual(
            [],
          );

          await role(db, null);
          await db.query(
            "UPDATE public.site_domains SET activation_proved_at = NULL WHERE host = $1",
            [a.host],
          );
          const dualAsUnadmittedA = await read(dualInA);
          expect(dualAsUnadmittedA.ok, refusal(dualAsUnadmittedA)).toBe(true);
          expect(
            dualAsUnadmittedA.rows,
            "unadmitted active org A never falls back to org B",
          ).toEqual([]);
        }));

      it("returns nothing for non-default live Sites when default has no domain, unproved domains, or suspended/closed organizations", () =>
        inTx(db, async () => {
          const w = await twoOrganizations();
          const a = await createDefaultSiteWithHost(w.A, "Live");
          const nonDefault = await createSite(w.B, "Extra");
          const extraHost = `extra-${w.B.tenant.slice(0, 8)}.guard.example.org`;
          await db.query(
            `INSERT INTO public.site_domains
               (host, tenant_id, site_id, surfaces, expected_project, control_proved_at, attached_at,
                routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
             VALUES ($1, $2, $3, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())`,
            [extraHost, w.B.tenant, nonDefault],
          );
          await db.query(
            "UPDATE public.sites SET primary_domain = $3 WHERE tenant_id = $1 AND id = $2",
            [w.B.tenant, nonDefault, extraHost],
          );

          const nonDefaultOnly = await read(w.callerB);
          expect(nonDefaultOnly.ok, refusal(nonDefaultOnly)).toBe(true);
          expect(nonDefaultOnly.rows, "only default Site answers").toEqual([]);

          for (const status of ["suspended", "closed"] as const) {
            await role(db, null);
            await db.query(
              "UPDATE public.tenants SET status = $2 WHERE id = $1",
              [w.A.tenant, status],
            );
            const paused = await read(w.callerA);
            expect(paused.ok, refusal(paused)).toBe(true);
            expect(paused.rows, `tenant ${status}`).toEqual([]);
          }

          await role(db, null);
          await db.query(
            "UPDATE public.tenants SET status = 'active' WHERE id = $1",
            [w.A.tenant],
          );
          await db.query(
            "UPDATE public.site_domains SET activation_proved_at = NULL WHERE host = $1",
            [a.host],
          );
          const unproved = await read(w.callerA);
          expect(unproved.ok, refusal(unproved)).toBe(true);
          expect(unproved.rows, "unproved domain").toEqual([]);
        }));

      it("is postgres-owned STABLE SECURITY DEFINER with empty search_path, granted to authenticated only (anon refused)", () =>
        inTx(db, async () => {
          const { rows } = await db.query(
            `SELECT p.prosecdef, p.provolatile, p.proconfig,
                    pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                    pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                    pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                    pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
               FROM pg_catalog.pg_proc AS p
              WHERE p.oid = 'public.organization_website_host()'::regprocedure`,
          );

          expect(rows).toEqual([
            {
              prosecdef: true,
              provolatile: "s",
              proconfig: ['search_path=""'],
              owner: "postgres",
              anon: false,
              authenticated: true,
              service_role: false,
            },
          ]);

          await db.query("SAVEPOINT anon_call");
          await db.query("SET LOCAL ROLE anon");
          await expect(
            db.query("SELECT host FROM public.organization_website_host()"),
          ).rejects.toMatchObject({ code: "42501" });
          await db.query("ROLLBACK TO SAVEPOINT anon_call");
        }));
    });
  },
);
