import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  answer,
  attempt,
  blockedBy,
  committedGiver,
  giftRow,
  giver,
  inTx,
  pidOf,
  revoke,
  role,
  said,
  step,
  stepIn,
  suspend,
  twoSessions,
  website,
  world,
  writes,
  type Anchor,
} from "./n5-2-signed-in-checkout-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const STEPS = ["config", "limit", "check", "begin", "checked_begin"] as const;

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N5 part 2, PR 2: a signed-in gift on Core takes its organization from the designation and needs a live donor assignment there (real stack; every test rolled back unless it says two sessions)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    describe("test 2: the designation decides; the Site and the referrer never do", () => {
      it("a donor of A and of B gives to either by designation, with no source Site, with the other organization's Site, and through a worker link", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A, w.B]);
          const toA = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              lines: [{ fund: w.A.fund, amount: 2500 }],
            }),
          );
          expect(toA.outcome).toBe("created");
          expect(await giftRow(db, toA.donation_id as string)).toMatchObject({
            tenant_id: w.A.tenant,
            site_id: null,
            entry_surface: "donor_account",
            amount: 2500,
            actor_user_id: g.user,
          });
          const otherSite = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              lines: [{ fund: w.A.fund, amount: 2500 }],
              sourceSite: w.siteB.siteId,
            }),
          );
          expect(
            await giftRow(db, otherSite.donation_id as string),
          ).toMatchObject({ tenant_id: w.A.tenant, site_id: null });
          const ownSite = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              lines: [{ fund: w.A.fund, amount: 2500 }],
              sourceSite: w.siteA.siteId,
            }),
          );
          expect(
            await giftRow(db, ownSite.donation_id as string),
          ).toMatchObject({ tenant_id: w.A.tenant, site_id: w.siteA.siteId });
          const toB = answer(
            await step(db, { missionary: w.workerB }, "begin", {
              giver: g,
              lines: [{ missionary: w.workerB, amount: 4000 }],
              sourceSite: w.siteA.siteId,
            }),
          );
          expect(await giftRow(db, toB.donation_id as string)).toMatchObject({
            tenant_id: w.B.tenant,
            site_id: null,
            entry_surface: "donor_account",
          });
        }));

      it("config answers the designation's organization: its account, the way back only for its own Site, and the recipient", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A, w.B]);
          const own = answer(
            await step(db, { fund: w.A.fund }, "config", {
              giver: g,
              targets: [{ fund: w.A.fund }],
              sourceSite: w.siteA.siteId,
            }),
          );
          expect(own).toMatchObject({
            connected_account_id: w.A.account,
            way_back_host: w.siteA.host,
          });
          const other = answer(
            await step(db, { fund: w.A.fund }, "config", {
              giver: g,
              targets: [{ fund: w.A.fund }],
              sourceSite: w.siteB.siteId,
            }),
          );
          expect(other).toMatchObject({
            connected_account_id: w.A.account,
            way_back_host: null,
          });
          const worker = answer(
            await step(db, { missionary: w.workerB }, "config", {
              giver: g,
              targets: [{ missionary: w.workerB }],
            }),
          );
          expect(worker.connected_account_id).toBe(w.B.account);
        }));

      it("staff of B who is a donor of A gives to A; the anchor must be the first line, and a line of B on A's gift is refused 22023", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A], [w.B]);
          const r = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              lines: [{ fund: w.A.fund, amount: 2500 }],
            }),
          );
          expect(await giftRow(db, r.donation_id as string)).toMatchObject({
            tenant_id: w.A.tenant,
          });
          const before = await writes(db, [w.A.tenant, w.B.tenant]);
          const mixed = await step(db, { fund: w.A.fund }, "begin", {
            giver: g,
            lines: [
              { fund: w.A.fund, amount: 2500 },
              { fund: w.B.fund, amount: 2500 },
            ],
          });
          expect(said(mixed)).toBe("22023 target_not_found");
          const notFirst = await step(db, { fund: w.A.fund }, "begin", {
            giver: g,
            lines: [{ missionary: w.workerA, amount: 2500 }],
          });
          expect(said(notFirst)).toBe("22023 anchor_not_first_line");
          expect(await writes(db, [w.A.tenant, w.B.tenant])).toEqual(before);
        }));
    });

    describe("test 3: no donor assignment in the designation's organization is 42501, with no write, no disclosure and no payment", () => {
      it("a donor of B only, staff of A who is not its donor, and a login with no assignment are each refused at every step; guest_way still names A's website", () =>
        inTx(db, async () => {
          const w = await world(db);
          const donorOfB = await giver(db, [w.B]);
          const staffOfA = await giver(db, [], [w.A]);
          const nobody = await giver(db, []);
          const revoked = await giver(db, [w.A]);
          await revoke(db, revoked.assignments[w.A.tenant]!);
          const before = await writes(db, [w.A.tenant, w.B.tenant]);
          for (const g of [donorOfB, staffOfA, nobody, revoked]) {
            for (const name of STEPS) {
              const a = await step(db, { fund: w.A.fund }, name, {
                giver: g,
                lines: [{ fund: w.A.fund, amount: 2500 }],
                targets: [{ fund: w.A.fund }],
                repeatCheck: "clear",
              });
              expect(said(a), `${name} ${g.email}`).toBe(
                "42501 donor_assignment_required",
              );
            }
            const way = answer(
              await step(db, { fund: w.A.fund }, "guest_way", {
                giver: g,
                sourceSite: w.siteB.siteId,
              }),
            );
            expect(way).toEqual({ way_back_host: w.siteA.host });
          }
          expect(await writes(db, [w.A.tenant, w.B.tenant])).toEqual(before);
        }));

      it("the refusal comes before any read of an earlier gift: a key a member already used answers 42501 to a non-member, not its gift", () =>
        inTx(db, async () => {
          const w = await world(db);
          const member = await giver(db, [w.A]);
          const outsider = await giver(db, [w.B]);
          const key = randomUUID();
          answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: member,
              key,
              lines: [{ fund: w.A.fund, amount: 2500 }],
            }),
          );
          const before = await writes(db, [w.A.tenant, w.B.tenant]);
          for (const name of ["begin", "check", "checked_begin"]) {
            const a = await step(db, { fund: w.A.fund }, name, {
              giver: outsider,
              key,
              lines: [{ fund: w.A.fund, amount: 2500 }],
            });
            expect(said(a), name).toBe("42501 donor_assignment_required");
          }
          expect(await writes(db, [w.A.tenant, w.B.tenant])).toEqual(before);
        }));

      it("guest_way names the source Site when it is A's, else A's default Site, else nothing", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, []);
          const second = await website(db, w.A, false);
          const way = async (sourceSite: string | null) =>
            answer(
              await step(db, { fund: w.A.fund }, "guest_way", {
                giver: g,
                sourceSite,
              }),
            ).way_back_host;
          expect(await way(second.siteId)).toBe(second.host);
          expect(await way(w.siteB.siteId)).toBe(w.siteA.host);
          expect(await way(null)).toBe(w.siteA.host);
          await role(db, null);
          await db.query(
            "UPDATE public.sites SET is_default = false, status = 'inactive' WHERE id = $1",
            [w.siteA.siteId],
          );
          expect(await way(null)).toBeNull();
        }));
    });

    describe("test 4: a revocation or suspension before the lock refuses; the lock holds through the write", () => {
      it("revoked or suspended between steps: the check, the confirmation and the replay of a prior gift are refused with nothing written", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const key = randomUUID();
          const r = {
            giver: g,
            key,
            lines: [{ fund: w.A.fund, amount: 2500 }],
          };
          const first = answer(await step(db, { fund: w.A.fund }, "begin", r));
          const replay = answer(await step(db, { fund: w.A.fund }, "begin", r));
          expect(replay).toMatchObject({
            outcome: "replayed",
            donation_id: first.donation_id,
          });
          const fresh = { ...r, key: randomUUID() };
          expect(
            answer(await step(db, { fund: w.A.fund }, "check", fresh)).state,
          ).toBe("clear");
          await role(db, null);
          await revoke(db, g.assignments[w.A.tenant]!);
          const before = await writes(db, [w.A.tenant]);
          for (const [name, req] of [
            ["checked_begin", fresh],
            ["check", fresh],
            ["begin", r],
          ] as const)
            expect(
              said(await step(db, { fund: w.A.fund }, name, req)),
              name,
            ).toBe("42501 donor_assignment_required");
          expect(await writes(db, [w.A.tenant])).toEqual(before);

          const h = await giver(db, [w.A]);
          await role(db, null);
          await suspend(db, w.A.tenant);
          const beforeSuspended = await writes(db, [w.A.tenant]);
          for (const name of STEPS)
            expect(
              said(
                await step(db, { fund: w.A.fund }, name, {
                  giver: h,
                  lines: [{ fund: w.A.fund, amount: 2500 }],
                  targets: [{ fund: w.A.fund }],
                }),
              ),
              name,
            ).toBe("55000 organization_inactive");
          expect(await writes(db, [w.A.tenant])).toEqual(beforeSuspended);
        }));

      it("another person reusing the key gets neither the prior gift nor a payment; the same person replays the same gift", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const other = await giver(db, [w.A]);
          const key = randomUUID();
          const lines = [{ fund: w.A.fund, amount: 2500 }];
          const first = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              key,
              lines,
            }),
          );
          const before = await writes(db, [w.A.tenant]);
          const reused = await step(db, { fund: w.A.fund }, "begin", {
            giver: other,
            key,
            lines,
          });
          expect(said(reused)).toBe("23505 idempotency_key_reused");
          expect(
            answer(
              await step(db, { fund: w.A.fund }, "begin", {
                giver: g,
                key,
                lines,
              }),
            ),
          ).toMatchObject({
            outcome: "replayed",
            donation_id: first.donation_id,
          });
          expect(await writes(db, [w.A.tenant])).toEqual(before);
        }));

      it("two sessions: a revocation committed before the lock refuses session 1; a revocation after session 1's lock waits for its commit", () =>
        twoSessions(db, ADMIN_URL, async (s1, s2, w) => {
          const g = await committedGiver(db, [w.A]);
          const anchor: Anchor = { fund: w.A.fund };
          const lines = [{ fund: w.A.fund, amount: 2500 }];

          await s2.query(
            "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
            [g.assignments[w.A.tenant]],
          );
          const refused = await stepIn(s1, anchor, "begin", {
            giver: g,
            lines,
          });
          expect(refused.ok ? "ok" : `${refused.code} ${refused.message}`).toBe(
            "42501 donor_assignment_required",
          );

          const h = await committedGiver(db, [w.A]);
          await s1.query("BEGIN");
          const held = await stepIn(s1, anchor, "begin", { giver: h, lines });
          expect(held.ok).toBe(true);
          const pid2 = await pidOf(s2);
          const revoking = s2.query(
            "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
            [h.assignments[w.A.tenant]],
          );
          expect(await blockedBy(db, pid2)).toBe(true);
          await s1.query("COMMIT");
          await revoking;
          const after = await stepIn(s1, anchor, "check", {
            giver: h,
            lines,
          });
          expect(after.ok ? "ok" : `${after.code} ${after.message}`).toBe(
            "42501 donor_assignment_required",
          );
        }));

      it("two sessions: a suspension committed before the lock refuses session 1 with 55000", () =>
        twoSessions(db, ADMIN_URL, async (s1, s2, w) => {
          const g = await committedGiver(db, [w.A]);
          await s2.query(
            "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
            [w.A.tenant],
          );
          const refused = await stepIn(s1, { fund: w.A.fund }, "begin", {
            giver: g,
            lines: [{ fund: w.A.fund, amount: 2500 }],
          });
          expect(refused.ok ? "ok" : `${refused.code} ${refused.message}`).toBe(
            "55000 organization_inactive",
          );
        }));
    });

    describe("test 5: existence, actors, lines and the old paths", () => {
      it("an absent, hidden or inactive designation answers the same 22023 target_not_found to a donor, before any assignment is read", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          await role(db, null);
          const hidden = (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'Hidden', 'hidden') RETURNING id`,
              [w.A.tenant, w.A.entity],
            )
          ).rows[0].id as string;
          const inactive = (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, is_active)
               VALUES ($1, $2, 'Closed', false) RETURNING id`,
              [w.A.tenant, w.A.entity],
            )
          ).rows[0].id as string;
          for (const anchor of [
            { fund: randomUUID() },
            { missionary: randomUUID() },
            { fund: hidden },
            { fund: inactive },
          ] as Anchor[])
            for (const name of [...STEPS, "guest_way"]) {
              const a = await step(db, anchor, name, {
                giver: g,
                lines: [{ ...anchor, amount: 2500 }],
                targets: [anchor],
              });
              expect(said(a), `${name} ${JSON.stringify(anchor)}`).toBe(
                "22023 target_not_found",
              );
            }
        }));

      it("only service_role may call the wrappers; nobody but service_role may call the guard command; an unknown step or no actor is 22023", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          for (const as of ["anon", "authenticated"]) {
            const a = await step(
              db,
              { fund: w.A.fund },
              "config",
              {
                giver: g,
                targets: [{ fund: w.A.fund }],
              },
              as,
            );
            expect(a.code, as).toBe("42501");
            expect(a.message, as).toMatch(/permission denied/);
          }
          await role(db, null);
          const acl = (
            await db.query(
              `SELECT p.oid::regprocedure::text AS f, p.prosecdef AS definer,
                      pg_get_userbyid(p.proowner) AS owner,
                      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                      has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
                 FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
                WHERE (n.nspname, p.proname) IN (('public', 'signed_in_gift_for_fund'),
                                                 ('public', 'signed_in_gift_for_worker'),
                                                 ('tenant_guard', 'signed_in_gift'))
                ORDER BY 1`,
            )
          ).rows;
          expect(acl).toEqual([
            {
              f: "signed_in_gift_for_fund(uuid,text,jsonb)",
              definer: false,
              owner: "postgres",
              anon: false,
              authenticated: false,
              service: true,
            },
            {
              f: "signed_in_gift_for_worker(uuid,text,jsonb)",
              definer: false,
              owner: "postgres",
              anon: false,
              authenticated: false,
              service: true,
            },
            {
              f: "tenant_guard.signed_in_gift(uuid,jsonb,text,jsonb)",
              definer: true,
              owner: "tenant_guard",
              anon: false,
              authenticated: false,
              service: true,
            },
          ]);
          const before = await writes(db, [w.A.tenant]);
          expect(
            said(
              await step(db, { fund: w.A.fund }, "elsewhere", {
                giver: g,
                lines: [{ fund: w.A.fund, amount: 2500 }],
              }),
            ),
          ).toBe("22023 step_unknown");
          expect(
            said(
              await step(db, { fund: w.A.fund }, "begin", {
                actor: null,
                lines: [{ fund: w.A.fund, amount: 2500 }],
              }),
            ),
          ).toBe("22023 actor_required");
          expect(await writes(db, [w.A.tenant])).toEqual(before);
        }));

      it("a changed actor between the check and the confirmation is a mismatch; same-entity lines, the fee bound and the test binding still hold", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const other = await giver(db, [w.A]);
          const key = randomUUID();
          const lines = [{ fund: w.A.fund, amount: 2500 }];
          await role(db, null);
          await db.query(
            `INSERT INTO public.signed_in_repeat_checks
               (tenant_id, key_digest, actor_user_id, terms_digest, outcome, checked_at, expires_at)
             VALUES ($1, encode(sha256(convert_to($2, 'UTF8')), 'hex'), $3, encode(sha256(convert_to('other terms', 'UTF8')), 'hex'), 'check_unavailable', now(), now() + interval '10 minutes')`,
            [w.A.tenant, key, g.user],
          );
          expect(
            said(
              await step(db, { fund: w.A.fund }, "checked_begin", {
                giver: other,
                key,
                lines,
                repeatCheck: "confirmed_unchecked",
              }),
            ),
          ).toBe("22023 repeat_check_mismatch");
          await role(db, null);
          const second = (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'Second entity fund', 'direct_link_only') RETURNING id`,
              [w.A.tenant, w.A.otherEntity],
            )
          ).rows[0].id as string;
          expect(
            said(
              await step(db, { fund: w.A.fund }, "begin", {
                giver: g,
                lines: [...lines, { fund: second, amount: 100 }],
              }),
            ),
          ).toBe("22023 lines_span_entities");
          expect(
            said(
              await step(db, { fund: w.A.fund }, "begin", {
                giver: g,
                lines,
                fee: 100000,
              }),
            ),
          ).toBe("22023 fee_cover_out_of_range");
          await role(db, null);
          await db.query(
            "UPDATE public.payment_account_bindings SET status = 'restricted' WHERE id = $1",
            [w.A.binding],
          );
          expect(
            said(
              await step(db, { fund: w.A.fund }, "begin", { giver: g, lines }),
            ),
          ).toBe("55000 binding_unavailable");
        }));

      it("limit counts the signed-in person and the organization's account bucket", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const first = answer(
            await step(db, { fund: w.A.fund }, "limit", {
              giver: g,
              key: randomUUID(),
            }),
          );
          expect(first).toMatchObject({ admitted: true });
          expect((await writes(db, [w.A.tenant])).attempts).toBe(2);
        }));

      it("the host paths no longer carry a signed-in gift: donor_account is refused by begin_line_gift, take_intake_attempt and the config read, and an actor on a website is refused", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          await role(db, null);
          await db.query(
            "INSERT INTO public.donor_portal_hosts (tenant_id, primary_domain) VALUES ($1, $2)",
            [w.A.tenant, w.siteA.host],
          );
          await db.query(
            "UPDATE public.site_domains SET surfaces = ARRAY['website', 'donor_account'] WHERE host = $1",
            [w.siteA.host],
          );
          const before = await writes(db, [w.A.tenant]);
          await db.query(
            "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
          );
          await role(db, "service_role");
          const lines = JSON.stringify([{ fund_id: w.A.fund, amount: 2500 }]);
          const contact = JSON.stringify({ email: g.email });
          const actor = JSON.stringify({
            user_id: g.user,
            email: g.email,
            email_confirmed: true,
          });
          const begin = (surface: string, who: string | null) =>
            attempt(
              db,
              "SELECT public.begin_line_gift($1, $2, $3, $4::jsonb, 0, 'card', false, NULL, $5::jsonb, $6::jsonb, NULL) AS r",
              [w.siteA.host, surface, randomUUID(), lines, contact, who],
            );
          expect(said(await begin("donor_account", actor))).toBe(
            "42501 host_not_admitted",
          );
          expect(said(await begin("website", actor))).toBe(
            "22023 actor_not_admitted",
          );
          const limit = await attempt(
            db,
            "SELECT public.take_intake_attempt($1, 'donor_account', '203.0.113.9', $2, $3::uuid) AS r",
            [w.siteA.host, randomUUID(), g.user],
          );
          expect(said(limit)).toBe("42501 host_not_admitted");
          await role(db, null);
          expect(
            (
              await db.query(
                "SELECT to_regprocedure('public.check_signed_in_repeat_gift(text,text,text,jsonb,bigint,uuid,jsonb)') AS c, to_regprocedure('public.begin_checked_line_gift(text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid,text)') AS b",
              )
            ).rows[0],
          ).toEqual({ c: null, b: null });
          await db.query("SAVEPOINT n5_config");
          await db.query("SET LOCAL ROLE anon");
          const rows = (
            await db.query(
              "SELECT * FROM public.checkout_giving_config($1, $2::jsonb, 'donor_account', NULL)",
              [w.siteA.host, JSON.stringify([{ fund_id: w.A.fund }])],
            )
          ).rows;
          await db.query("ROLLBACK TO SAVEPOINT n5_config");
          expect(rows).toEqual([]);
          expect(await writes(db, [w.A.tenant])).toEqual(before);
        }));
    });
  },
);
