import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  inTx,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import {
  ALLOWLIST,
  answered,
  asAdmin,
  asUser,
  auditOf,
  end,
  endAsAdmin,
  expire,
  grant,
  login,
  member,
  missing,
  open,
  operator,
  readableTables,
  setting,
  tryOpen,
  value,
} from "./operator-support-harness";

import type { Attempt } from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const REFUSED = { ok: false, code: "42501" };

const FUNDS =
  "SELECT count(*)::int AS r FROM public.funds WHERE name = 'Wells'";

const minutesOf = (g: { opened_at: string; expires_at: string }) =>
  (Date.parse(g.expires_at) - Date.parse(g.opened_at)) / 60_000;

describe.skipIf(!ADMIN_URL)(
  "an operator's support access is a context of its own (AL-2683, ADR-0228)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(async () => await db.connect());

    afterAll(async () => await endClean(db));

    async function scene() {
      const { A, B, admin, adminB } = await setting(db);
      await role(db, null);

      for (const side of [A, B]) {
        await db.query(
          "INSERT INTO public.funds (tenant_id, legal_entity_id, name) VALUES ($1, $2, 'Wells')",
          [side.tenant, side.entity],
        );
      }

      return { A, B, admin, adminB, op: await operator(db) };
    }

    const under = (g: { grant_id: string; tenant_id: string }) => ({
      selected: { tenant: g.tenant_id, assignment: g.grant_id },
    });

    const count = (result: Attempt) => Number(answered(result));

    const reads = async (
      user: string,
      g: { grant_id: string; tenant_id: string },
      aal?: string,
    ) => count(await asUser(db, user, FUNDS, [], { ...under(g), aal }));

    describe("opening and ending", () => {
      it("opens for fifteen minutes, records who and why, and tells the organization's log", () =>
        inTx(db, async () => {
          const { A, op } = await scene();

          const g = await open(db, op, A.tenant, {
            reason: "  Receipts are late \n",
          });

          expect(g).toMatchObject({
            tenant_id: A.tenant,
            operator_id: op,
            reason: "Receipts are late",
          });
          expect(minutesOf(g)).toBe(15);
          await expect(
            value(
              db,
              "to_jsonb(s) FROM authz.support_grants AS s WHERE s.id = $1",
              [g.grant_id],
            ),
          ).resolves.toMatchObject({
            operator_id: op,
            granted_by: op,
            tenant_id: A.tenant,
            ended_at: null,
          });
          await expect(auditOf(db, g.grant_id)).resolves.toEqual([
            {
              action: "support_access_opened",
              tenant: A.tenant,
              user: op,
              reason: "Receipts are late",
            },
          ]);
          await expect(
            value(
              db,
              "count(*)::int FROM authz.memberships WHERE user_id = $1",
              [op],
            ),
          ).resolves.toBe(0);
        }));

      it("takes one to sixty whole minutes", () =>
        inTx(db, async () => {
          const { A, B, op } = await scene();
          expect(minutesOf(await open(db, op, A.tenant, { minutes: 60 }))).toBe(
            60,
          );

          for (const minutes of [0, -5, 61, null]) {
            await expect(
              tryOpen(db, op, B.tenant, { minutes }),
            ).resolves.toMatchObject({ ok: false, code: "22023" });
          }
        }));

      it("needs a reason, a second factor, a listed operator and an active organization", () =>
        inTx(db, async () => {
          const { A, B, op, admin } = await scene();

          for (const reason of [null, "", " \t\u00A0", "x".repeat(501)]) {
            await expect(
              tryOpen(db, op, A.tenant, { reason }),
            ).resolves.toMatchObject({ ok: false, code: "22023" });
          }

          await expect(
            tryOpen(db, op, A.tenant, { aal: "aal1" }),
          ).resolves.toMatchObject(REFUSED);
          await expect(
            tryOpen(db, admin.user, A.tenant),
          ).resolves.toMatchObject(REFUSED);
          await expect(tryOpen(db, op, missing())).resolves.toMatchObject({
            ok: false,
            code: "P0002",
          });
          await role(db, null);
          await db.query(
            "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
            [B.tenant],
          );
          await expect(tryOpen(db, op, B.tenant)).resolves.toMatchObject({
            ok: false,
            code: "55000",
          });
          await expect(
            value(db, "count(*)::int FROM authz.support_grants"),
          ).resolves.toBe(0);
        }));

      it("keeps one open grant per operator and organization, and every earlier one as history", () =>
        inTx(db, async () => {
          const { A, B, op } = await scene();
          const first = await open(db, op, A.tenant);
          await expect(tryOpen(db, op, A.tenant)).resolves.toMatchObject({
            ok: false,
            code: "55000",
          });
          await open(db, op, B.tenant);
          await open(db, await operator(db), A.tenant);
          await expire(db, first.grant_id);
          const second = await open(db, op, A.tenant);
          expect(second.grant_id).not.toBe(first.grant_id);
          await expect(
            value(
              db,
              "count(*)::int FROM authz.support_grants WHERE operator_id = $1 AND tenant_id = $2",
              [op, A.tenant],
            ),
          ).resolves.toBe(2);
        }));

      it("ends at once, by any operator with a second factor, and is recorded once", () =>
        inTx(db, async () => {
          const { A, op, admin } = await scene();
          const other = await operator(db);
          const g = await open(db, op, A.tenant);
          await expect(reads(op, g)).resolves.toBe(1);
          await expect(end(db, op, g.grant_id, "aal1")).resolves.toMatchObject(
            REFUSED,
          );
          await expect(end(db, admin.user, g.grant_id)).resolves.toMatchObject(
            REFUSED,
          );

          expect(answered(await end(db, other, g.grant_id))).toMatchObject({
            outcome: "ended",
          });
          await expect(reads(op, g)).resolves.toBe(0);
          expect(answered(await end(db, op, g.grant_id))).toMatchObject({
            outcome: "already_over",
          });
          await expect(auditOf(db, g.grant_id)).resolves.toEqual([
            {
              action: "support_access_opened",
              tenant: A.tenant,
              user: op,
              reason: g.reason,
            },
            {
              action: "support_access_ended",
              tenant: A.tenant,
              user: other,
              reason: g.reason,
            },
          ]);
          await expect(end(db, op, missing())).resolves.toMatchObject({
            ok: false,
            code: "P0002",
          });
        }));

      it("keeps the record closed to everybody but the commands", () =>
        inTx(db, async () => {
          const { A, op } = await scene();
          const g = await open(db, op, A.tenant);

          for (const sql of [
            "SELECT * FROM authz.support_grants",
            "UPDATE authz.support_grants SET expires_at = expires_at + interval '1 minute'",
            "DELETE FROM authz.support_grants",
          ]) {
            await expect(
              asUser(db, op, sql, [], under(g)),
            ).resolves.toMatchObject(REFUSED);
          }

          await role(db, null);
          await expect(
            db.query(
              "UPDATE authz.support_grants SET expires_at = opened_at + interval '61 minutes'",
            ),
          ).rejects.toThrow(/support_grants_at_most_an_hour/);
        }));
    });

    describe("what the request acts under", () => {
      it("reads the allowed rows of the one organization the grant names", () =>
        inTx(db, async () => {
          const { A, B, op } = await scene();
          const g = await open(db, op, A.tenant);
          expect(
            answered(
              await asUser(
                db,
                op,
                "SELECT array_agg(DISTINCT tenant_id) AS r FROM public.funds",
                [],
                under(g),
              ),
            ),
          ).toEqual([A.tenant]);
          expect(
            count(
              await asUser(
                db,
                op,
                "SELECT count(*)::int AS r FROM public.field_policies",
                [],
                under(g),
              ),
            ),
          ).toBeGreaterThan(0);
          await expect(reads(op, { ...g, tenant_id: B.tenant })).resolves.toBe(
            0,
          );
        }));

      it("reads nothing until the request names the grant", () =>
        inTx(db, async () => {
          const { A, op } = await scene();
          await open(db, op, A.tenant);
          expect(
            count(
              await asUser(db, op, FUNDS, [], {
                selected: { tenant: A.tenant },
              }),
            ),
          ).toBe(0);
          expect(count(await asUser(db, op, FUNDS))).toBe(0);
        }));

      it.each([
        "expiry",
        "suspension",
        "leaving the operator list",
        "leaving and rejoining the list",
      ])("stops at the next request after %s", (what) =>
        inTx(db, async () => {
          const { A, op } = await scene();
          const g = await open(db, op, A.tenant);
          await expect(reads(op, g)).resolves.toBe(1);
          await role(db, null);

          if (what === "expiry") {
            await expire(db, g.grant_id);
          } else if (what === "suspension") {
            await db.query(
              "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
              [A.tenant],
            );
          } else {
            await db.query(
              "DELETE FROM authz.platform_operators WHERE user_id = $1",
              [op],
            );
          }

          if (what.includes("rejoining")) {
            await db.query(
              "INSERT INTO authz.platform_operators (user_id, added_at, added_by, reason) VALUES ($1, clock_timestamp(), 'f', 'f')",
              [op],
            );
          }

          await expect(reads(op, g)).resolves.toBe(0);
          expect(
            answered(
              await asUser(
                db,
                op,
                "SELECT public.current_support_access() AS r",
                [],
                under(g),
              ),
            ),
          ).toBeNull();
        }),
      );

      it("is the operator's alone, and only with the second factor", () =>
        inTx(db, async () => {
          const { A, op, admin } = await scene();
          const g = await open(db, op, A.tenant);
          await expect(reads(op, g, "aal1")).resolves.toBe(0);
          expect(
            answered(
              await asUser(
                db,
                op,
                "SELECT public.current_support_access() AS r",
                [],
                { ...under(g), aal: "aal1" },
              ),
            ),
          ).toBeNull();
          await expect(reads(await operator(db), g)).resolves.toBe(0);
          await expect(reads(admin.user, g)).resolves.toBe(0);
        }));

      it("never joins, and never falls back to, a membership of the same person", () =>
        inTx(db, async () => {
          const { A, op } = await scene();
          const membership = await member(db, A, op, "admin");
          const g = await open(db, op, A.tenant);

          const STAFF =
            "SELECT authz.staff_read() OR authz.assignment_is_tenant_admin() AS r";

          const LEFT = "SELECT authz.current_tenant_id() AS r";

          expect(answered(await asUser(db, op, STAFF, [], under(g)))).toBe(
            false,
          );
          expect(
            answered(
              await asUser(
                db,
                op,
                "SELECT authz.support_read() AS r",
                [],
                under(g),
              ),
            ),
          ).toBe(true);

          const asMember = {
            selected: { tenant: A.tenant, assignment: membership },
          };

          expect(answered(await asUser(db, op, STAFF, [], asMember))).toBe(
            true,
          );
          expect(
            answered(
              await asUser(
                db,
                op,
                "SELECT authz.support_read() AS r",
                [],
                asMember,
              ),
            ),
          ).toBe(false);

          answered(await end(db, op, g.grant_id));
          expect(answered(await asUser(db, op, LEFT, [], under(g)))).toBeNull();
          await expect(reads(op, g)).resolves.toBe(0);
        }));

      it("hides the operator's own account link while the grant is selected", () =>
        inTx(db, async () => {
          const { A, op } = await scene();
          await role(db, null);
          const party = missing();
          await db.query(
            "INSERT INTO public.parties (id, tenant_id, display_name, party_kind, party_kind_source) VALUES ($1, $2, 'Op', 'person', 'staff')",
            [party, A.tenant],
          );
          await db.query(
            "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
            [A.tenant, op, party],
          );
          const donor = await member(db, A, op, "donor");
          const g = await open(db, op, A.tenant);
          const LINKS = "SELECT count(*)::int AS r FROM public.account_links";
          expect(count(await asUser(db, op, LINKS, [], under(g)))).toBe(0);
          expect(
            count(
              await asUser(db, op, LINKS, [], { ...under(g), aal: "aal1" }),
            ),
          ).toBe(0);
          expect(
            count(
              await asUser(db, op, LINKS, [], {
                selected: { tenant: A.tenant, assignment: donor },
              }),
            ),
          ).toBe(1);
        }));

      it("tells the server which context the request resolved to", () =>
        inTx(db, async () => {
          const { A, op, admin } = await scene();
          const g = await open(db, op, A.tenant);
          const ASK = "SELECT public.current_support_access() AS r";
          expect(answered(await asUser(db, op, ASK, [], under(g)))).toEqual({
            kind: "operator_support",
            grant_id: g.grant_id,
            tenant_id: A.tenant,
            operator_id: op,
            expires_at: g.expires_at,
            capabilities: ["admin.dashboard.access", "admin.reports.view"],
          });
          expect(
            answered(
              await asUser(db, admin.user, ASK, [], {
                selected: { tenant: A.tenant, assignment: admin.assignment },
              }),
            ),
          ).toBeNull();
        }));
    });

    describe("what stays closed", () => {
      it("admits a grant on the allowed tables alone, for reading alone", () =>
        inTx(db, async () => {
          await role(db, null);

          const { rows } = await db.query<{
            name: string;
            cmd: string;
            permissive: string;
          }>(
            `SELECT p.tablename AS name, p.cmd, p.permissive,
                    coalesce(p.qual, '') || coalesce(p.with_check, '') ~ 'NOT' AS negated
               FROM pg_policies AS p
              WHERE coalesce(p.qual, '') || coalesce(p.with_check, '') ~ 'support_(read|grant|access)'`,
          );

          expect(rows.every((r) => r.cmd === "SELECT")).toBe(true);
          expect(
            rows
              .filter((r) => r.permissive === "PERMISSIVE")
              .map((r) => r.name)
              .toSorted((a, b) => a.localeCompare(b)),
          ).toEqual(ALLOWLIST.filter((name) => name !== "field_policies"));
          expect(rows.filter((r) => r.permissive !== "PERMISSIVE")).toEqual([
            {
              name: "account_links",
              cmd: "SELECT",
              permissive: "RESTRICTIVE",
              negated: true,
            },
          ]);
        }));

      it("finds no organization row in any other table the Data API can read", () =>
        inTx(db, async () => {
          const { A, op } = await scene();
          const g = await open(db, op, A.tenant);
          const leaked: string[] = [];

          for (const { name, of_tenant } of await readableTables(db)) {
            if (!of_tenant || ALLOWLIST.includes(name)) {
              continue;
            }

            const result = await asUser(
              db,
              op,
              `SELECT count(tenant_id)::int AS r FROM public."${name}"`,
              [],
              under(g),
            );

            if (result.ok && count(result) > 0) {
              leaked.push(name);
            }
          }

          expect(leaked).toEqual([]);
        }));

      it("shows neither a worker's fund nor a message that isn't a receipt", () =>
        inTx(db, async () => {
          const { A, op } = await scene();
          await role(db, null);
          const party = missing();
          const worker = missing();
          await db.query(
            "INSERT INTO public.parties (id, tenant_id, display_name, party_kind, party_kind_source) VALUES ($1, $2, 'Hidden Name', 'person', 'staff')",
            [party, A.tenant],
          );
          await db.query(
            "INSERT INTO public.missionaries (id, tenant_id, legal_entity_id, party_id) VALUES ($1, $2, $3, $4)",
            [worker, A.tenant, A.entity, party],
          );
          await db.query(
            "INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id) VALUES ($1, $2, 'Hidden Name', $3)",
            [A.tenant, A.entity, worker],
          );
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            `INSERT INTO public.email_send_logs
               (tenant_id, idempotency_key, correlation_id, status, purpose, source_kind, source_id,
                recipient_kind, recipient_id, consent, request_digest, staged_gift_id)
             SELECT $1, 'support-' || purpose, gen_random_uuid()::text, 'failed', purpose, 'operation_audit_event',
                    gen_random_uuid(), 'donor', gen_random_uuid(), '{"allowed": true}', repeat('a', 64), gen_random_uuid()
               FROM unnest(ARRAY['receipt', 'correction_notice']) AS purpose`,
            [A.tenant],
          );
          await db.query("SET LOCAL session_replication_role = origin");
          const g = await open(db, op, A.tenant);

          const names =
            "SELECT count(*)::int AS r FROM public.funds WHERE name = 'Hidden Name' OR missionary_id IS NOT NULL";

          expect(count(await asUser(db, op, names, [], under(g)))).toBe(0);
          expect(
            answered(
              await asUser(
                db,
                op,
                "SELECT array_agg(purpose) AS r FROM public.email_send_logs",
                [],
                under(g),
              ),
            ),
          ).toEqual(["receipt"]);
          await expect(
            asUser(
              db,
              op,
              "SELECT recipient_id AS r FROM public.email_send_logs",
              [],
              under(g),
            ),
          ).resolves.toMatchObject(REFUSED);
        }));

      it("leaves no signed-in function that asks for the organization alone, beyond those reviewed", () =>
        inTx(db, async () => {
          await expect(
            value(
              db,
              `jsonb_agg(f.name ORDER BY f.name COLLATE "C") FROM (
                 SELECT p.oid::regprocedure::text AS name,
                        regexp_replace(p.prosrc, '--[^\n]*', '', 'g') AS body
                   FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
                  WHERE n.nspname IN ('public', 'authz') AND p.prosecdef
                    AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS f
                WHERE f.body ~ 'authz[.]current_tenant_id[(]'
                  AND f.body !~ 'assignment_(is|holds)|staff_read|has_(staff_)?membership|request_assignment[(]|caller_assignment|require_caller_'`,
            ),
          ).resolves.toEqual([
            "authz.approved_profile_photo_uses(uuid)",
            "authz.caller_donor_ids()",
            "authz.caller_missionary_ids()",
            "authz.caller_partner_assignments()",
            "missionary_posted_gift_history(date)",
          ]);
        }));

      it("reads no donor, gift to a worker, care record, restricted note or protected name", () =>
        inTx(db, async () => {
          const { A, op, admin } = await scene();
          const party = missing();
          await role(db, null);
          await db.query(
            `INSERT INTO public.parties (id, tenant_id, display_name, party_kind, party_kind_source)
             VALUES ($1, $2, 'Hidden Name', 'person', 'staff')`,
            [party, A.tenant],
          );
          await db.query(
            "INSERT INTO public.donors (tenant_id, party_id, name, email) VALUES ($1, $2, 'Hidden Name', 'hidden@example.test')",
            [A.tenant, party],
          );
          const g = await open(db, op, A.tenant);

          for (const table of ["parties", "donors"]) {
            const sql = `SELECT count(id)::int AS r FROM public.${table}`;
            expect(count(await asUser(db, op, sql, [], under(g)))).toBe(0);
            expect(
              count(
                await asUser(db, admin.user, sql, [], {
                  selected: { tenant: A.tenant, assignment: admin.assignment },
                }),
              ),
            ).toBeGreaterThan(0);
          }

          for (const sql of [
            "SELECT count(*)::int AS r FROM public.crm_notes",
            "SELECT count(*)::int AS r FROM public.member_care_activities",
            "SELECT count(*)::int AS r FROM public.member_care_private_notes",
            "SELECT count(*)::int AS r FROM public.worker_records(NULL)",
            "SELECT count(*)::int AS r FROM public.unreviewed_worker_security_levels()",
            "SELECT count(*)::int AS r FROM public.external_identifiers",
          ]) {
            const result = await asUser(db, op, sql, [], under(g));
            expect(result.ok ? count(result) : result.code).toBe(
              result.ok ? 0 : "42501",
            );
          }

          await expect(
            asUser(
              db,
              op,
              "SELECT * FROM public.member_care_directory_rows($1, NULL, 10)",
              [A.tenant],
              under(g),
            ),
          ).resolves.not.toMatchObject({ ok: true, rows: [expect.anything()] });
        }));

      it("writes nothing and runs no governed command, where an ordinary staff member can", () =>
        inTx(db, async () => {
          const { A, op, admin } = await scene();
          const g = await open(db, op, A.tenant);

          for (const [sql, params] of [
            [
              "SELECT public.end_tenant_support_access($1, $2)",
              [A.tenant, g.grant_id],
            ],
            ["SELECT public.log_care_activity($1, 'call', 'no')", [missing()]],
            [
              "SELECT public.revoke_membership($1, $2, 'no')",
              [A.tenant, admin.assignment],
            ],
            [
              'SELECT public.update_own_profile($1, \'{"first_name": "No"}\', NULL)',
              [A.tenant],
            ],
            [
              "SELECT public.react_to_ministry_update($1, $2, 'like')",
              [A.tenant, missing()],
            ],
            ["SELECT public.set_donor_avatar($1, $2)", [A.tenant, missing()]],
          ] as const) {
            await expect(
              asUser(db, op, sql, [...params], under(g)),
              sql,
            ).resolves.toMatchObject(REFUSED);
          }

          const writable = await value(
            db,
            `jsonb_agg(DISTINCT p.tablename) FROM pg_policies AS p
              WHERE p.cmd <> 'SELECT' AND 'authenticated' = ANY (p.roles) AND p.permissive = 'PERMISSIVE'`,
          );

          for (const table of z.array(z.string()).nonempty().parse(writable)) {
            await expect(
              asUser(
                db,
                op,
                `DELETE FROM public."${table}" WHERE true RETURNING 1 AS r`,
                [],
                under(g),
              ),
              table,
            ).resolves.not.toMatchObject({
              ok: true,
              rows: [expect.anything()],
            });
          }

          const LABEL =
            "INSERT INTO public.support_labels (tenant_id, id, name, slug) VALUES ($1, 'urgent-t', 'Urgent', 'urgent-t') RETURNING 1 AS r";

          await expect(
            asUser(db, op, LABEL, [A.tenant], under(g)),
          ).resolves.toMatchObject(REFUSED);
          expect(
            answered(
              await asUser(db, admin.user, LABEL, [A.tenant], asAdmin(admin)),
            ),
          ).toBe(1);
          expect(
            answered(
              await asUser(
                db,
                op,
                "SELECT authz.has_membership($1) OR authz.has_staff_membership($1) AS r",
                [A.tenant],
                under(g),
              ),
            ),
          ).toBe(false);
        }));
    });

    describe("what the organization sees", () => {
      const SEE = "SELECT public.tenant_support_access($1) AS r";

      it("shows its administrators who is in, why and until when, and the earlier visits", () =>
        inTx(db, async () => {
          const { A, B, op, admin, adminB } = await scene();
          const old = await open(db, op, A.tenant, { reason: "Earlier" });
          await expire(db, old.grant_id);
          const live = await open(db, op, A.tenant, { reason: "Now" });
          await open(db, op, B.tenant, { reason: "Elsewhere" });

          const see = async (who: typeof admin) =>
            answered(
              await asUser(db, who.user, SEE, [who.tenant], {
                selected: { tenant: who.tenant, assignment: who.assignment },
              }),
            );

          await expect(see(admin)).resolves.toEqual([
            {
              grant_id: live.grant_id,
              operator_name: "Robin Example",
              reason: "Now",
              state: "open",
              opened_at: live.opened_at,
              expires_at: live.expires_at,
              ended_at: null,
            },
            expect.objectContaining({
              grant_id: old.grant_id,
              reason: "Earlier",
              state: "expired",
            }),
          ]);
          await expect(see(adminB)).resolves.toEqual([
            expect.objectContaining({ reason: "Elsewhere" }),
          ]);
          answered(await end(db, op, live.grant_id));
          await expect(see(admin)).resolves.toEqual([
            expect.objectContaining({
              reason: "Now",
              state: "ended",
              ended_at: expect.any(String) as unknown,
            }),
            expect.objectContaining({ reason: "Earlier", state: "expired" }),
          ]);
        }));

      it("shows nobody else, the operator under the grant included", () =>
        inTx(db, async () => {
          const { A, B, op, admin } = await scene();
          const g = await open(db, op, A.tenant);
          await expect(
            asUser(db, op, SEE, [A.tenant], under(g)),
          ).resolves.toMatchObject(REFUSED);
          await expect(
            asUser(db, admin.user, SEE, [B.tenant], {
              selected: { tenant: A.tenant, assignment: admin.assignment },
            }),
          ).resolves.toMatchObject(REFUSED);
          const person = await login(db);
          const assignment = await member(db, A, person.id, "missionary");
          await expect(
            asUser(db, person.id, SEE, [A.tenant], {
              selected: { tenant: A.tenant, assignment },
            }),
          ).resolves.toMatchObject(REFUSED);
        }));

      it("lets its administrator end one at once, and records who did", () =>
        inTx(db, async () => {
          const { A, op, admin } = await scene();
          const g = await open(db, op, A.tenant);
          await expect(reads(op, g)).resolves.toBe(1);

          expect(answered(await endAsAdmin(db, admin, g.grant_id))).toEqual({
            grant_id: g.grant_id,
            outcome: "ended",
            ended_at: expect.any(String) as unknown,
          });
          await expect(reads(op, g)).resolves.toBe(0);
          await expect(
            value(db, "ended_by FROM authz.support_grants WHERE id = $1", [
              g.grant_id,
            ]),
          ).resolves.toBe(admin.user);

          for (const again of [
            await endAsAdmin(db, admin, g.grant_id),
            await end(db, op, g.grant_id),
          ]) {
            expect(answered(again)).toMatchObject({ outcome: "already_over" });
          }

          await expect(auditOf(db, g.grant_id)).resolves.toEqual([
            {
              action: "support_access_opened",
              tenant: A.tenant,
              user: op,
              reason: g.reason,
            },
            {
              action: "support_access_ended",
              tenant: A.tenant,
              user: admin.user,
              reason: g.reason,
            },
          ]);
        }));

      it("says when one had already run out, and writes nothing", () =>
        inTx(db, async () => {
          const { A, op, admin } = await scene();
          const g = await open(db, op, A.tenant);
          await expire(db, g.grant_id);
          expect(
            answered(await endAsAdmin(db, admin, g.grant_id)),
          ).toMatchObject({ outcome: "already_over" });
          await expect(
            value(db, "ended_at FROM authz.support_grants WHERE id = $1", [
              g.grant_id,
            ]),
          ).resolves.toBeNull();
          await expect(auditOf(db, g.grant_id)).resolves.toHaveLength(1);
        }));

      it("lets nobody else end one that way, and finds no other organization's", () =>
        inTx(db, async () => {
          const { A, op, admin, adminB } = await scene();
          const g = await open(db, op, A.tenant);

          for (const id of [g.grant_id, missing()]) {
            await expect(endAsAdmin(db, adminB, id)).resolves.toMatchObject({
              ok: false,
              code: "P0002",
            });
          }

          await expect(
            endAsAdmin(db, adminB, g.grant_id, A.tenant),
          ).resolves.toMatchObject(REFUSED);

          const person = await login(db);

          for (const as of ["missionary", "donor"] as const) {
            const assignment = await member(db, A, person.id, as);
            await expect(
              endAsAdmin(
                db,
                { ...admin, user: person.id, assignment },
                g.grant_id,
              ),
            ).resolves.toMatchObject(REFUSED);
          }

          await role(db, null);
          await db.query(
            "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
            [admin.assignment],
          );
          await expect(
            endAsAdmin(db, admin, g.grant_id),
          ).resolves.toMatchObject(REFUSED);
          await expect(reads(op, g)).resolves.toBe(1);
        }));

      it("lists the open grants for operators with a second factor", () =>
        inTx(db, async () => {
          const { A, B, op, admin } = await scene();
          const over = await open(db, op, B.tenant);
          await expire(db, over.grant_id);
          const g = await open(db, op, A.tenant);
          const LIST = "SELECT public.open_support_grants() AS r";
          const listed = answered(await asUser(db, await operator(db), LIST));
          expect(listed).toEqual([
            expect.objectContaining({
              grant_id: g.grant_id,
              tenant_name: expect.any(String) as unknown,
            }),
          ]);
          expect(grant.array().parse(listed)).toHaveLength(1);
          await expect(
            asUser(db, op, LIST, [], { aal: "aal1" }),
          ).resolves.toMatchObject(REFUSED);
          await expect(asUser(db, admin.user, LIST)).resolves.toMatchObject(
            REFUSED,
          );
          expect(grant.array().parse(listed)[0]?.operator_id).toBe(op);
        }));
    });
  },
);
