import { readRowId, readRows } from "../../../fixtures/pg-results";
import { readRow, readText } from "../issue-2681/postgres-result";
import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  actorOf,
  answer,
  attempt,
  blockedBy,
  committedGiver,
  donorAssignment,
  existingDonor,
  giftRow,
  giver,
  inTx,
  paymentIntent,
  person,
  pidOf,
  recordReference,
  revoke,
  role,
  said,
  settledDonor,
  siteName,
  step,
  stepIn,
  suspend,
  twoSessions,
  uniqueEmail,
  website,
  world,
  writes,
} from "./n5-2-signed-in-checkout-harness";
import type { Anchor, Side } from "./n5-2-signed-in-checkout-harness";
import {
  BEGIN_SQL,
  beginArgs,
  guestContact,
} from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const STEPS = ["config", "limit", "check", "begin", "checked_begin"] as const;

async function backfilledLink(
  db: Client,
  side: Side,
  user: string,
  party: string,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
     VALUES ($1, $2, $3, 'profile_backfill') ON CONFLICT DO NOTHING`,
    [side.tenant, user, party],
  );
}

async function ownedPerson(
  db: Client,
  side: Side,
  options: NonNullable<Parameters<typeof person>[2]>,
) {
  const p = await person(db, side, options);

  if ((options.worker || options.donorProfile) && p.party) {
    await backfilledLink(db, side, p.user, p.party);
  }

  return p;
}

async function linkDonorToLogin(
  db: Client,
  side: Side,
  donor: string,
  user: string,
  how: "link" | "donorProfile" | "worker",
) {
  await role(db, null);

  const party = readText(
    readRow(
      (
        await db.query("SELECT party_id FROM public.donors WHERE id = $1", [
          donor,
        ])
      ).rows[0],
    ).party_id,
  );

  if (how === "link") {
    await db.query(
      `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
       VALUES ($1, $2, $3, 'account_claim')`,
      [side.tenant, user, party],
    );
  } else if (how === "donorProfile") {
    await db.query("UPDATE public.donors SET profile_id = $2 WHERE id = $1", [
      donor,
      user,
    ]);
    await backfilledLink(db, side, user, party);
  } else {
    await db.query(
      `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id, profile_id)
       VALUES ($1, $2, $3, $4)`,
      [side.tenant, side.entity, party, user],
    );
    await backfilledLink(db, side, user, party);
  }
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N5 part 2, PR 2: a signed-in gift on Core takes its organization from the designation and needs a live donor assignment there (real stack; every test rolled back unless it says two sessions)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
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
          await expect(
            giftRow(db, readText(toA.donation_id)),
          ).resolves.toMatchObject({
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

          await expect(
            giftRow(db, readText(otherSite.donation_id)),
          ).resolves.toMatchObject({ tenant_id: w.A.tenant, site_id: null });

          const ownSite = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              lines: [{ fund: w.A.fund, amount: 2500 }],
              sourceSite: w.siteA.siteId,
            }),
          );

          await expect(
            giftRow(db, readText(ownSite.donation_id)),
          ).resolves.toMatchObject({
            tenant_id: w.A.tenant,
            site_id: w.siteA.siteId,
          });

          const toB = answer(
            await step(db, { missionary: w.workerB }, "begin", {
              giver: g,
              lines: [{ missionary: w.workerB, amount: 4000 }],
              sourceSite: w.siteA.siteId,
            }),
          );

          await expect(
            giftRow(db, readText(toB.donation_id)),
          ).resolves.toMatchObject({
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

          expect(own).toEqual({
            connected_account_id: w.A.account,
            way_back_host: w.siteA.host,
            recipient_name: "R1a fund",
            needs_legal_name: true,
            fund_terms: [],
            card_fee: { choice: "optional_opt_out", rate_bps: 290 },
          });

          const other = answer(
            await step(db, { fund: w.A.fund }, "config", {
              giver: g,
              targets: [{ fund: w.A.fund }],
              sourceSite: w.siteB.siteId,
            }),
          );

          expect(other).toEqual({
            connected_account_id: w.A.account,
            way_back_host: null,
            recipient_name: "R1a fund",
            needs_legal_name: true,
            fund_terms: [],
            card_fee: { choice: "optional_opt_out", rate_bps: 290 },
          });

          const worker = answer(
            await step(db, { missionary: w.workerB }, "config", {
              giver: g,
              targets: [{ missionary: w.workerB }],
            }),
          );

          expect(worker).toEqual({
            connected_account_id: w.B.account,
            way_back_host: null,
            recipient_name: "Field partner",
            needs_legal_name: true,
            fund_terms: [],
            card_fee: { choice: "optional_opt_out", rate_bps: 290 },
          });
        }));

      it("config answers the active website name of the source Site that the giver's return names as the way back, and the Site's primary name for any other return", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const alias = await siteName(db, w.A, w.siteA.siteId, true);
          const notActive = await siteName(db, w.A, w.siteA.siteId, false);
          const second = await website(db, w.A, false);

          const way = async (
            returnHost: string | null,
            sourceSite = w.siteA.siteId,
          ) =>
            answer(
              await step(db, { fund: w.A.fund }, "config", {
                giver: g,
                targets: [{ fund: w.A.fund }],
                sourceSite,
                returnHost,
              }),
            ).way_back_host;

          await expect(way(alias)).resolves.toBe(alias);
          await role(db, "anon");
          expect(
            (
              await db.query(
                "SELECT way_back_host FROM public.checkout_giving_config($1,$2,'website',$3)",
                [
                  alias,
                  JSON.stringify([{ fund_id: w.A.fund }]),
                  w.siteA.siteId,
                ],
              )
            ).rows,
          ).toEqual([{ way_back_host: alias }]);
          await expect(way(w.siteA.host)).resolves.toBe(w.siteA.host);

          for (const other of [
            notActive,
            second.host,
            w.siteB.host,
            "elsewhere.example.test",
            null,
          ]) {
            await expect(way(other), String(other)).resolves.toBe(w.siteA.host);
          }

          await expect(way(alias, second.siteId)).resolves.toBe(second.host);
          await expect(way(alias, w.siteB.siteId)).resolves.toBeNull();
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

          await expect(
            giftRow(db, readText(r.donation_id)),
          ).resolves.toMatchObject({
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

          const second = await step(db, { fund: w.A.fund }, "begin", {
            giver: g,
            lines: [
              { missionary: w.workerA, amount: 2500 },
              { fund: w.A.fund, amount: 2500 },
            ],
          });

          expect(said(second)).toBe("22023 anchor_not_first_line");
          await expect(writes(db, [w.A.tenant, w.B.tenant])).resolves.toEqual(
            before,
          );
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
          await revoke(db, revoked.assignments[w.A.tenant]);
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

          await expect(writes(db, [w.A.tenant, w.B.tenant])).resolves.toEqual(
            before,
          );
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

          await expect(writes(db, [w.A.tenant, w.B.tenant])).resolves.toEqual(
            before,
          );
        }));

      it("guest_way names the source Site when it is A's, else A's default Site, else another active Site of A serving the website, else nothing", () =>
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

          await expect(way(second.siteId)).resolves.toBe(second.host);
          await expect(way(w.siteB.siteId)).resolves.toBe(w.siteA.host);
          await expect(way(null)).resolves.toBe(w.siteA.host);
          await role(db, null);
          await db.query(
            "UPDATE public.sites SET is_default = false, status = 'inactive' WHERE id = $1",
            [w.siteA.siteId],
          );
          await expect(way(null)).resolves.toBe(second.host);
          await expect(way(w.siteB.siteId)).resolves.toBe(second.host);
          await expect(way(w.siteA.siteId)).resolves.toBe(second.host);
          await role(db, null);
          await db.query(
            "UPDATE public.sites SET status = 'inactive' WHERE id = $1",
            [second.siteId],
          );
          await expect(way(null)).resolves.toBeNull();
          await expect(way(second.siteId)).resolves.toBeNull();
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
          await revoke(db, g.assignments[w.A.tenant]);
          const before = await writes(db, [w.A.tenant]);

          for (const [name, req] of [
            ["checked_begin", fresh],
            ["check", fresh],
            ["begin", r],
          ] as const) {
            expect(
              said(await step(db, { fund: w.A.fund }, name, req)),
              name,
            ).toBe("42501 donor_assignment_required");
          }

          await expect(writes(db, [w.A.tenant])).resolves.toEqual(before);

          const h = await giver(db, [w.A]);

          const checkedH = {
            giver: h,
            key: randomUUID(),
            lines: [{ fund: w.A.fund, amount: 2500 }],
          };

          expect(
            answer(await step(db, { fund: w.A.fund }, "check", checkedH)).state,
          ).toBe("clear");
          const begunH = { ...checkedH, key: randomUUID() };
          answer(await step(db, { fund: w.A.fund }, "begin", begunH));
          await role(db, null);
          await suspend(db, w.A.tenant);
          const beforeSuspended = await writes(db, [w.A.tenant]);

          for (const [name, req] of [
            ["checked_begin", checkedH],
            ["begin", begunH],
          ] as const) {
            expect(
              said(await step(db, { fund: w.A.fund }, name, req)),
              `suspended ${name}`,
            ).toBe("55000 organization_inactive");
          }

          for (const name of STEPS) {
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
          }

          await expect(writes(db, [w.A.tenant])).resolves.toEqual(
            beforeSuspended,
          );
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

          await expect(blockedBy(db, pid2)).resolves.toBe(true);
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

          const hidden = readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'Hidden', 'hidden') RETURNING id`,
                [w.A.tenant, w.A.entity],
              )
            ).rows[0],
          );

          const inactive = readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, is_active)
               VALUES ($1, $2, 'Closed', false) RETURNING id`,
                [w.A.tenant, w.A.entity],
              )
            ).rows[0],
          );

          for (const anchor of [
            { fund: randomUUID() },
            { missionary: randomUUID() },
            { fund: hidden },
            { fund: inactive },
          ] satisfies Anchor[]) {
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
          await expect(writes(db, [w.A.tenant])).resolves.toEqual(before);
        }));

      it("same-entity lines, the fee bound and the test binding still hold", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const lines = [{ fund: w.A.fund, amount: 2500 }];
          await role(db, null);

          const second = readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'Second entity fund', 'direct_link_only') RETURNING id`,
                [w.A.tenant, w.A.otherEntity],
              )
            ).rows[0],
          );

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
                fee: 100_000,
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
          await expect(writes(db, [w.A.tenant])).resolves.toEqual(before);
        }));
    });

    describe("H1: the donor record of a signed-in gift is chosen by the login alone, never by an address typed into the form", () => {
      const lines = (fund: string) => [{ fund, amount: 2500 }];

      it("an unconfirmed login with no record of its own that types another donor's address is refused at every step, and nothing is written", () =>
        inTx(db, async () => {
          const w = await world(db);
          const typed = uniqueEmail("typed");
          await existingDonor(db, w.A, { name: "Typed Donor", email: typed });
          const g = await giver(db, [w.A], [], { confirmed: false });
          const before = await writes(db, [w.A.tenant]);

          for (const name of STEPS) {
            expect(
              said(
                await step(db, { fund: w.A.fund }, name, {
                  giver: g,
                  contactEmail: typed,
                  lines: lines(w.A.fund),
                  targets: [{ fund: w.A.fund }],
                }),
              ),
              name,
            ).toBe("42501 donor_assignment_required");
          }

          await expect(writes(db, [w.A.tenant])).resolves.toEqual(before);
        }));

      it("a confirmed login whose own address is on a donor that another login owns, by its link or its donor row, is refused at every step, whatever address is typed (D-18, AL-2678 WP5-Expand: a donor row's login owns it through the account link WP8b's catch-up gave it, never donors.profile_id alone)", () =>
        inTx(db, async () => {
          const w = await world(db);

          for (const owned of [
            { link: true, donor: true },
            { donorProfile: true },
          ] as const) {
            const shared = uniqueEmail("shared");
            await ownedPerson(db, w.A, {
              confirmed: true,
              ...owned,
              donorEmail: shared,
            });
            const g = await giver(db, [w.A], [], { email: shared });
            const before = await writes(db, [w.A.tenant]);

            for (const contactEmail of [shared, uniqueEmail("typed")]) {
              for (const name of STEPS) {
                expect(
                  said(
                    await step(db, { fund: w.A.fund }, name, {
                      giver: g,
                      contactEmail,
                      lines: lines(w.A.fund),
                      targets: [{ fund: w.A.fund }],
                    }),
                  ),
                  `${name} ${JSON.stringify(owned)}`,
                ).toBe("42501 donor_assignment_required");
              }
            }

            await expect(writes(db, [w.A.tenant])).resolves.toEqual(before);
          }
        }));

      it("a confirmed login whose own address is on a donor whose Party is a worker record another login owns is refused at every step, and nothing is written (D-18, AL-2678 WP5-Expand: the worker record's login owns it through the account link WP8b's catch-up gave it, never missionaries.profile_id alone)", () =>
        inTx(db, async () => {
          const w = await world(db);
          const shared = uniqueEmail("shared");

          const owner = await ownedPerson(db, w.A, {
            confirmed: true,
            worker: true,
            donor: true,
            donorEmail: shared,
          });

          const g = await giver(db, [w.A], [], { email: shared });
          expect(g.user).not.toBe(owner.user);
          const before = await writes(db, [w.A.tenant]);

          for (const name of STEPS) {
            expect(
              said(
                await step(db, { fund: w.A.fund }, name, {
                  giver: g,
                  lines: lines(w.A.fund),
                  targets: [{ fund: w.A.fund }],
                }),
              ),
              name,
            ).toBe("42501 donor_assignment_required");
          }

          await expect(writes(db, [w.A.tenant])).resolves.toEqual(before);
        }));

      it("the login's own record is chosen in each of its three ways (link, worker row, donor row), unconfirmed and with another donor's address typed (D-18, AL-2678 WP5-Expand: the worker row and the donor row are the login's own through the account link WP8b's catch-up gave it)", () =>
        inTx(db, async () => {
          const w = await world(db);
          const typed = uniqueEmail("typed");

          const typedDonor = await existingDonor(db, w.A, {
            name: "Typed Donor",
            email: typed,
          });

          for (const way of [
            { link: true, donor: true },
            { worker: true },
            { donorProfile: true },
          ] as const) {
            const own = await ownedPerson(db, w.A, {
              confirmed: false,
              ...way,
            });

            await donorAssignment(db, w.A.tenant, own.user);

            const gift = answer(
              await step(db, { fund: w.A.fund }, "begin", {
                actor: actorOf({
                  user: own.user,
                  email: own.email,
                  confirmed: false,
                }),
                contactEmail: typed,
                lines: lines(w.A.fund),
              }),
            );

            const settled = await settledDonor(db, w.A, gift);
            expect(settled, JSON.stringify(way)).toMatchObject({
              outcome: "applied",
              party: own.party,
            });
            expect(settled.donor, JSON.stringify(way)).not.toBe(typedDonor);
          }
        }));

      it("a confirmed login with no record of its own gives on the donor its own address names when no other login owns it, and on a new record when none does, never on the typed address", () =>
        inTx(db, async () => {
          const w = await world(db);
          const typed = uniqueEmail("typed");

          const typedDonor = await existingDonor(db, w.A, {
            name: "Typed Donor",
            email: typed,
          });

          const mine = uniqueEmail("mine");

          const unowned = await existingDonor(db, w.A, {
            name: "Signed Giver",
            email: mine,
          });

          const g = await giver(db, [w.A], [], { email: mine });

          const onMine = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              contactEmail: typed,
              lines: lines(w.A.fund),
            }),
          );

          await expect(settledDonor(db, w.A, onMine)).resolves.toMatchObject({
            outcome: "applied",
            donor: unowned,
          });
          const fresh = await giver(db, [w.A]);

          const onNew = await settledDonor(
            db,
            w.A,
            answer(
              await step(db, { fund: w.A.fund }, "begin", {
                giver: fresh,
                contactEmail: typed,
                lines: lines(w.A.fund),
              }),
            ),
          );

          expect(onNew.outcome).toBe("applied");
          expect(onNew.donor).toEqual(expect.any(String));
          expect([unowned, typedDonor]).not.toContain(onNew.donor);
        }));

      it("holds attribution when the confirmed address changes between intake and settlement", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          await existingDonor(db, w.A, {
            name: "Signed Giver",
            email: g.email,
          });

          const gift = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              lines: lines(w.A.fund),
            }),
          );

          await role(db, null);

          const changed = await db.query(
            "UPDATE auth.users SET email=$2 WHERE id=$1 RETURNING id",
            [g.user, uniqueEmail("changed")],
          );

          expect(changed.rowCount).toBe(1);
          await expect(settledDonor(db, w.A, gift)).resolves.toMatchObject({
            outcome: "applied",
            donor: null,
          });
        }));

      it("two sessions: settlement waits for the Party writer and records the paid gift without a donor", () =>
        twoSessions(db, ADMIN_URL, async (writer, settlement, w) => {
          const g = await committedGiver(db, [w.A]);
          const other = await committedGiver(db, [w.A]);
          await db.query("BEGIN");

          const donor = await existingDonor(db, w.A, {
            name: "Signed Giver",
            email: g.email,
          });

          const gift = answer(
            await step(db, { fund: w.A.fund }, "begin", {
              giver: g,
              lines: lines(w.A.fund),
            }),
          );

          await db.query("COMMIT");
          const pid = await pidOf(settlement);
          await writer.query("BEGIN");

          const locked = await writer.query(
            "SELECT p.id FROM public.parties p JOIN public.donors d ON d.party_id=p.id WHERE d.id=$1 FOR UPDATE OF p",
            [donor],
          );

          expect(locked.rowCount).toBe(1);
          await linkDonorToLogin(writer, w.A, donor, other.user, "link");
          await settlement.query("BEGIN");
          const result = settledDonor(settlement, w.A, gift);

          try {
            await expect(blockedBy(db, pid)).resolves.toBe(true);
          } finally {
            await writer.query("COMMIT");

            try {
              await result;
            } finally {
              await settlement.query("ROLLBACK");
            }
          }

          await expect(result).resolves.toMatchObject({
            outcome: "applied",
            donor: null,
          });
        }));

      it("a gift begun on the donor the login's own address names, whose donor staff link to another login before settlement, is posted to no donor and waits for staff (D-18, AL-2678 WP5-Expand: a donor row or worker row given to another login carries that login's account link, as WP8b's catch-up gave every legacy login)", () =>
        inTx(db, async () => {
          const w = await world(db);

          for (const linkedBy of ["link", "donorProfile", "worker"] as const) {
            const mine = uniqueEmail("mine");

            const named = await existingDonor(db, w.A, {
              name: "Signed Giver",
              email: mine,
            });

            const g = await giver(db, [w.A], [], { email: mine });

            const gift = answer(
              await step(db, { fund: w.A.fund }, "begin", {
                giver: g,
                lines: lines(w.A.fund),
              }),
            );

            const staffLinked = await person(db, w.A, { confirmed: true });
            await linkDonorToLogin(db, w.A, named, staffLinked.user, linkedBy);
            await expect(
              settledDonor(db, w.A, gift),
              linkedBy,
            ).resolves.toMatchObject({
              outcome: "applied",
              donor: null,
            });
            await role(db, null);
            expect(
              (
                await db.query(
                  `SELECT donor_id, donor_match_status
                     FROM public.staged_gifts
                    WHERE donation_id = $1`,
                  [gift.donation_id],
                )
              ).rows,
              linkedBy,
            ).toEqual([{ donor_id: null, donor_match_status: "needs_review" }]);
          }
        }));
    });

    describe("H2: a key is one giver's", () => {
      it("another signed-in giver's same key and terms answer as an unused key: counted by the limiter, checked clear and begun as a new gift; the first giver's retry is exempt and replays", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const other = await giver(db, [w.A]);
          const anchor: Anchor = { fund: w.A.fund };
          const key = randomUUID();
          const lines = [{ fund: w.A.fund, amount: 2500 }];

          const first = answer(
            await step(db, anchor, "begin", { giver: g, key, lines }),
          );

          const attempts = async () =>
            (await writes(db, [w.A.tenant])).attempts;

          const counted = await attempts();
          expect(
            answer(await step(db, anchor, "limit", { giver: g, key })),
          ).toMatchObject({ admitted: true });
          await expect(attempts()).resolves.toBe(counted);
          expect(
            answer(await step(db, anchor, "limit", { giver: other, key })),
          ).toMatchObject({ admitted: true });
          await expect(attempts()).resolves.toBe(counted + 2);
          expect(
            answer(
              await step(db, anchor, "check", { giver: other, key, lines }),
            ).state,
          ).toBe("clear");

          const second = answer(
            await step(db, anchor, "begin", { giver: other, key, lines }),
          );

          expect(second.outcome).toBe("created");
          expect(second.donation_id).not.toBe(first.donation_id);
          await expect(
            giftRow(db, readText(second.donation_id)),
          ).resolves.toMatchObject({ actor_user_id: other.user });
          expect(
            answer(await step(db, anchor, "begin", { giver: g, key, lines })),
          ).toMatchObject({
            outcome: "replayed",
            donation_id: first.donation_id,
          });
          expect(
            answer(await step(db, anchor, "check", { giver: g, key, lines }))
              .state,
          ).toBe("existing");
        }));

      it("a second giver with the first giver's key and terms neither reads, clears nor replaces the first giver's waiting check, and the first giver still confirms it", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const other = await giver(db, [w.A]);
          const anchor: Anchor = { fund: w.A.fund };
          const lines = [{ fund: w.A.fund, amount: 2500 }];

          const earlier = answer(
            await step(db, anchor, "begin", { giver: g, lines }),
          );

          const pi = paymentIntent();
          await recordReference(db, readText(earlier.donation_id), pi);
          const key = randomUUID();
          expect(
            answer(await step(db, anchor, "check", { giver: g, key, lines }))
              .state,
          ).toBe("needs_provider");
          expect(
            answer(
              await step(db, anchor, "check", {
                giver: g,
                key,
                lines,
                provider: { [pi]: { fault: true } },
              }),
            ),
          ).toMatchObject({ state: "paused", outcome: "check_unavailable" });

          const pauses = async () => {
            await role(db, null);

            return readRows(
              (
                await db.query(
                  "SELECT key_digest, actor_user_id, terms_digest, outcome, expires_at FROM public.signed_in_repeat_checks WHERE tenant_id = $1",
                  [w.A.tenant],
                )
              ).rows,
            );
          };

          const held = await pauses();
          expect(held).toHaveLength(1);
          expect(
            said(
              await step(db, anchor, "checked_begin", {
                giver: other,
                key,
                lines,
                repeatCheck: "confirmed_unchecked",
              }),
            ),
          ).toBe("22023 repeat_check_missing");
          expect(
            answer(
              await step(db, anchor, "check", { giver: other, key, lines }),
            ).state,
          ).toBe("clear");

          const theirs = answer(
            await step(db, anchor, "checked_begin", {
              giver: other,
              key,
              lines,
              repeatCheck: "clear",
            }),
          );

          expect(theirs.outcome).toBe("created");
          await expect(pauses()).resolves.toEqual(held);

          const mine = answer(
            await step(db, anchor, "checked_begin", {
              giver: g,
              key,
              lines,
              repeatCheck: "confirmed_unchecked",
            }),
          );

          expect(mine.outcome).toBe("created");
          expect(mine.donation_id).not.toBe(theirs.donation_id);
        }));

      const asLogin = (g: { user: string }, key: string) =>
        `login:${g.user}:${createHash("sha256").update(key, "utf-8").digest("hex")}`;

      async function asGuest(sql: string, params: unknown[]) {
        await role(db, null);
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
        );
        await role(db, "service_role");
        const a = await attempt(db, sql, params);
        await role(db, null);

        return a;
      }

      const guestLimit = (host: string, key: string) =>
        asGuest(
          "SELECT public.take_intake_attempt($1, 'website', '203.0.113.9', $2, NULL) AS r",
          [host, key],
        );

      const guestBegin = (
        host: string,
        key: string,
        lines: { fund: string; amount: number }[],
        contact: ReturnType<typeof guestContact>,
      ) => asGuest(BEGIN_SQL, beginArgs({ host, key, lines, contact }));

      async function keyRow(donationId: string) {
        await role(db, null);

        return readRows(
          (
            await db.query(
              "SELECT key_digest, request_digest, donation_id FROM public.donation_intake_requests WHERE donation_id = $1",
              [donationId],
            )
          ).rows,
        );
      }

      it("a guest who sends the exact text a signed-in giver's begun key becomes is answered as for an unused key: counted by the guest limit, begun as a new guest gift that replays on its own retry, and nothing of the giver's is touched", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const anchor: Anchor = { fund: w.A.fund };
          const key = randomUUID();
          const lines = [{ fund: w.A.fund, amount: 2500 }];

          const mine = answer(
            await step(db, anchor, "begin", { giver: g, key, lines }),
          );

          const mineId = readText(mine.donation_id);
          const myKey = await keyRow(mineId);
          const myGift = await giftRow(db, mineId);
          const text = asLogin(g, key);
          const counted = (await writes(db, [w.A.tenant])).attempts;
          expect(answer(await guestLimit(w.siteA.host, text))).toMatchObject({
            admitted: true,
          });
          expect((await writes(db, [w.A.tenant])).attempts).toBe(counted + 1);
          const contact = guestContact();

          const theirs = answer(
            await guestBegin(w.siteA.host, text, lines, contact),
          );

          expect(theirs.outcome).toBe("created");
          expect(theirs.donation_id).not.toBe(mineId);
          await expect(
            giftRow(db, readText(theirs.donation_id)),
          ).resolves.toMatchObject({
            tenant_id: w.A.tenant,
            entry_surface: "website",
            actor_user_id: null,
          });
          expect(
            answer(await guestBegin(w.siteA.host, text, lines, contact)),
          ).toMatchObject({
            outcome: "replayed",
            donation_id: theirs.donation_id,
          });
          await expect(keyRow(mineId)).resolves.toEqual(myKey);
          await expect(giftRow(db, mineId)).resolves.toEqual(myGift);
          expect(
            answer(await step(db, anchor, "begin", { giver: g, key, lines })),
          ).toMatchObject({ outcome: "replayed", donation_id: mineId });
        }));

      it("in the other order, a guest's gift begun with that exact text leaves the signed-in giver's key unused: counted by the limit, checked clear and begun as the giver's own new gift, which replays on its retry", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const anchor: Anchor = { fund: w.A.fund };
          const key = randomUUID();
          const lines = [{ fund: w.A.fund, amount: 2500 }];
          const text = asLogin(g, key);

          const theirs = answer(
            await guestBegin(w.siteA.host, text, lines, guestContact()),
          );

          expect(theirs.outcome).toBe("created");
          const counted = (await writes(db, [w.A.tenant])).attempts;
          expect(
            answer(await step(db, anchor, "limit", { giver: g, key })),
          ).toMatchObject({ admitted: true });
          expect((await writes(db, [w.A.tenant])).attempts).toBe(counted + 2);
          expect(
            answer(await step(db, anchor, "check", { giver: g, key, lines }))
              .state,
          ).toBe("clear");

          const mine = answer(
            await step(db, anchor, "begin", { giver: g, key, lines }),
          );

          expect(mine.outcome).toBe("created");
          expect(mine.donation_id).not.toBe(theirs.donation_id);
          await expect(
            giftRow(db, readText(mine.donation_id)),
          ).resolves.toMatchObject({
            entry_surface: "donor_account",
            actor_user_id: g.user,
          });
          expect(
            answer(await step(db, anchor, "begin", { giver: g, key, lines })),
          ).toMatchObject({
            outcome: "replayed",
            donation_id: mine.donation_id,
          });
        }));

      it("a guest's attempt stored before the deploy, under the bare SHA-256 of its key, is answered on its retry as an unused key: counted by the guest limit, begun as a new guest gift that replays on its own retry, and the stored attempt is untouched", () =>
        inTx(db, async () => {
          const w = await world(db);
          const key = randomUUID();
          const lines = [{ fund: w.A.fund, amount: 2500 }];
          const contact = guestContact();

          const stored = answer(
            await guestBegin(w.siteA.host, key, lines, contact),
          );

          expect(stored.outcome).toBe("created");
          const storedId = readText(stored.donation_id);
          await role(db, null);
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            "UPDATE public.donation_intake_requests SET key_digest = $2 WHERE donation_id = $1",
            [storedId, createHash("sha256").update(key, "utf-8").digest("hex")],
          );
          await db.query("SET LOCAL session_replication_role = origin");
          const storedKey = await keyRow(storedId);
          const storedGift = await giftRow(db, storedId);
          const counted = (await writes(db, [w.A.tenant])).attempts ?? 0;
          expect(answer(await guestLimit(w.siteA.host, key))).toMatchObject({
            admitted: true,
          });
          expect((await writes(db, [w.A.tenant])).attempts).toBe(counted + 1);

          const retry = answer(
            await guestBegin(w.siteA.host, key, lines, contact),
          );

          expect(retry.outcome).toBe("created");
          expect(retry.donation_id).not.toBe(storedId);
          expect(
            answer(await guestBegin(w.siteA.host, key, lines, contact)),
          ).toMatchObject({
            outcome: "replayed",
            donation_id: retry.donation_id,
          });
          await expect(keyRow(storedId)).resolves.toEqual(storedKey);
          await expect(giftRow(db, storedId)).resolves.toEqual(storedGift);
        }));
    });

    describe("N1: a closed or hidden fund refuses a new gift and still replays the first giver's committed one", () => {
      it("after the fund closes, and after it is hidden, the first giver's exact replay gets its stored gift through limit, check and begin; a new key, another giver and guest_way answer 22023 target_not_found", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const other = await giver(db, [w.A]);
          await role(db, null);

          const fund = readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'Closing fund', 'listed') RETURNING id`,
                [w.A.tenant, w.A.entity],
              )
            ).rows[0],
          );

          const anchor: Anchor = { fund };
          const key = randomUUID();
          const lines = [{ fund, amount: 2500 }];

          const first = answer(
            await step(db, anchor, "begin", { giver: g, key, lines }),
          );

          const checkKey = async (who: typeof g) =>
            answer(
              await step(db, anchor, "config", {
                giver: who,
                key,
                targets: [anchor],
              }),
            ).verified_held_key;

          await expect(checkKey(g)).resolves.toBe(key);
          await expect(checkKey(other)).resolves.toBeUndefined();

          for (const change of [
            "UPDATE public.funds SET is_active = false WHERE id = $1",
            "UPDATE public.funds SET is_active = true, public_visibility = 'hidden' WHERE id = $1",
          ]) {
            await role(db, null);
            await db.query(change, [fund]);
            expect(
              answer(await step(db, anchor, "limit", { giver: g, key })),
              change,
            ).toMatchObject({ admitted: true });
            expect(
              answer(await step(db, anchor, "check", { giver: g, key, lines }))
                .state,
              change,
            ).toBe("existing");
            expect(
              answer(await step(db, anchor, "begin", { giver: g, key, lines })),
              change,
            ).toMatchObject({
              outcome: "replayed",
              donation_id: first.donation_id,
            });

            for (const [who, k, name] of [
              [g, randomUUID(), "begin"],
              [g, randomUUID(), "limit"],
              [g, randomUUID(), "check"],
              [other, key, "begin"],
              [other, key, "limit"],
              [g, key, "guest_way"],
            ] as const) {
              expect(
                said(
                  await step(db, anchor, name, {
                    giver: who,
                    key: k,
                    lines,
                    targets: [anchor],
                  }),
                ),
                `${change} ${name}`,
              ).toBe("22023 target_not_found");
            }
          }
        }));

      it("config answers for the login's own held key on a closed or hidden fund, as the replay does; a new key, another login's key and the key at a fund it was not begun at answer 22023 target_not_found, and another closed fund among the targets answers nothing", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          const other = await giver(db, [w.A]);
          await role(db, null);

          const [firstFund, secondFund] = readRows(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'Closing fund', 'listed'), ($1, $2, 'Other closing fund', 'listed')
               RETURNING id`,
                [w.A.tenant, w.A.entity],
              )
            ).rows,
          );

          const fund = readRowId(firstFund);
          const otherFund = readRowId(secondFund);
          const anchor: Anchor = { fund };
          const key = randomUUID();
          answer(
            await step(db, anchor, "begin", {
              giver: g,
              key,
              lines: [{ fund, amount: 2500 }],
            }),
          );

          const live = answer(
            await step(db, anchor, "config", {
              giver: g,
              key,
              targets: [anchor],
            }),
          );

          const connectedAccountId: unknown = expect.any(String);
          expect(live).toMatchObject({
            connected_account_id: connectedAccountId,
            recipient_name: "Closing fund",
          });

          for (const change of [
            "UPDATE public.funds SET is_active = false WHERE id = ANY($1::uuid[])",
            "UPDATE public.funds SET is_active = true, public_visibility = 'hidden' WHERE id = ANY($1::uuid[])",
          ]) {
            await role(db, null);
            await db.query(change, [[fund, otherFund]]);
            expect(
              answer(
                await step(db, anchor, "config", {
                  giver: g,
                  key,
                  targets: [anchor],
                }),
              ),
              change,
            ).toEqual(live);

            for (const [who, k, at, label] of [
              [g, randomUUID(), anchor, "a new key"],
              [other, key, anchor, "another login's"],
              [g, key, { fund: otherFund }, "at another fund"],
            ] as const) {
              expect(
                said(
                  await step(db, at, "config", {
                    giver: who,
                    key: k,
                    targets: [at],
                  }),
                ),
                `${change} ${label}`,
              ).toBe("22023 target_not_found");
            }

            await expect(
              step(db, anchor, "config", {
                giver: g,
                key,
                targets: [anchor, { fund: otherFund }],
              }),
              `${change} with another closed fund`,
            ).resolves.toMatchObject({ ok: true, rows: [{ r: null }] });
          }
        }));

      it("a giver's own committed key, sent with an active, visible fund it was not begun at, is checked as existing without its gift and refused as reused, and its first request still replays; sent with that fund closed or hidden, it answers 22023 target_not_found at limit, check and begin, as a fund that does not exist does", () =>
        inTx(db, async () => {
          const w = await world(db);
          const g = await giver(db, [w.A]);
          await role(db, null);

          const fund = readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'Other fund', 'listed') RETURNING id`,
                [w.A.tenant, w.A.entity],
              )
            ).rows[0],
          );

          const key = randomUUID();

          const atA = {
            giver: g,
            key,
            lines: [{ fund: w.A.fund, amount: 2500 }],
          };

          const first = answer(
            await step(db, { fund: w.A.fund }, "begin", atA),
          );

          const atLive = { giver: g, key, lines: [{ fund, amount: 2500 }] };
          const checked = answer(await step(db, { fund }, "check", atLive));
          expect(checked.state).toBe("existing");
          expect(JSON.stringify(checked)).not.toContain(
            readText(first.donation_id),
          );
          expect(said(await step(db, { fund }, "begin", atLive))).toBe(
            "23505 idempotency_key_reused",
          );
          expect(
            answer(await step(db, { fund: w.A.fund }, "begin", atA)),
          ).toMatchObject({
            outcome: "replayed",
            donation_id: first.donation_id,
          });
          const absent = randomUUID();

          for (const name of ["limit", "check", "begin"]) {
            expect(
              said(
                await step(db, { fund: absent }, name, {
                  giver: g,
                  key,
                  lines: [{ fund: absent, amount: 2500 }],
                }),
              ),
              `absent ${name}`,
            ).toBe("22023 target_not_found");
          }

          for (const change of [
            "UPDATE public.funds SET is_active = false WHERE id = $1",
            "UPDATE public.funds SET is_active = true, public_visibility = 'hidden' WHERE id = $1",
          ]) {
            await role(db, null);
            await db.query(change, [fund]);

            for (const name of ["limit", "check", "begin"]) {
              expect(
                said(
                  await step(db, { fund }, name, {
                    giver: g,
                    key,
                    lines: [{ fund, amount: 2500 }],
                  }),
                ),
                `${change} ${name}`,
              ).toBe("22023 target_not_found");
            }
          }
        }));
    });
  },
);
