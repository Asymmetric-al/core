import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  inTx,
  role,
  staff,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import { commitment } from "../issue-2685/monthly-commitment-fixture";
import { insertPostedGift } from "../database-guards/harness";
import {
  answer,
  answered,
  asServer,
  connect,
  donor,
  erase,
  login,
  member,
  said,
  setting,
  value,
} from "./identity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "an organization erases a person (AL-2683, ADR-0239)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(async () => await db.connect());

    afterAll(async () => await endClean(db));

    const rowOf = async (table: string, id: string) =>
      answer.parse(
        await value(db, `to_jsonb(t) FROM ${table} AS t WHERE t.id = $1`, [id]),
      );

    it("anonymizes that organization's record and leaves the login and the other organization alone", () =>
      inTx(db, async () => {
        const { A, B, admin } = await setting(db);
        const person = await login(db);

        const here = await donor(db, A, {
          user: person.id,
          email: person.email,
        });

        const there = await donor(db, B, {
          user: person.id,
          email: person.email,
        });

        const thereBefore = [
          await rowOf("public.parties", there.party),
          await rowOf("public.donors", there.donor),
        ];

        const profile = await rowOf("public.profiles", person.id);

        const result = answer.parse(
          answered(await erase(db, admin, here.party)),
        );

        expect(result).toMatchObject({
          outcome: "erased",
          party_id: here.party,
          logins_ended: 0,
        });

        await expect(
          rowOf("public.parties", here.party),
        ).resolves.toMatchObject({
          display_name: "Erased person",
          public_alias: null,
          do_not_publish: true,
          tags: [],
        });
        await expect(rowOf("public.donors", here.donor)).resolves.toMatchObject(
          {
            name: null,
            email: null,
            phone: null,
            location: null,
            notes: null,
            giving_preferences: {},
            do_not_contact: true,
            do_not_email: true,
            stripe_customer_id: "cus_identity",
            total_given: 2500,
            gift_count: 1,
          },
        );
        await expect(
          value(
            db,
            "count(*)::int FROM public.account_links WHERE tenant_id = $1 AND user_id = $2",
            [A.tenant, person.id],
          ),
        ).resolves.toBe(0);
        await expect(
          rowOf("authz.memberships", here.membership ?? ""),
        ).resolves.toMatchObject({
          is_active: false,
        });

        expect([
          await rowOf("public.parties", there.party),
          await rowOf("public.donors", there.donor),
        ]).toEqual(thereBefore);
        await expect(
          rowOf("authz.memberships", there.membership ?? ""),
        ).resolves.toMatchObject({
          is_active: true,
        });
        await expect(rowOf("public.profiles", person.id)).resolves.toEqual(
          profile,
        );
        await expect(
          value(
            db,
            "count(*)::int FROM private.identity_obligations WHERE user_id = $1 AND kind = 'soft_delete_login'",
            [person.id],
          ),
        ).resolves.toBe(0);
      }));

    it("keeps posted gifts as they were", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const giver = await donor(db, A);

        const gift = await insertPostedGift(
          db,
          {
            tenant: A.tenant,
            entity: A.entity,
            fund: A.fund,
            donor: giver.donor,
          },
          { amount: 2500, lines: [{ amount: 2500 }] },
        );

        const before = await rowOf("public.posted_gifts", gift);
        answered(await erase(db, admin, giver.party));
        await expect(rowOf("public.posted_gifts", gift)).resolves.toEqual(
          before,
        );
      }));

    it("needs a reason, an administrator, a fresh password proof and a person of that organization", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB } = await setting(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(db, A);
        const elsewhere = await donor(db, B);
        expect(
          said(await erase(db, admin, giver.party, { reason: "  " })),
        ).toMatch(/reason/);
        expect(said(await erase(db, finance, giver.party))).toMatch(
          /capability|authority/,
        );
        expect(said(await erase(db, adminB, giver.party))).toMatch(
          /person_not_found/,
        );
        expect(said(await erase(db, admin, elsewhere.party))).toMatch(
          /person_not_found/,
        );

        const session = randomUUID();
        await db.query(
          "INSERT INTO auth.sessions (id, user_id, created_at) VALUES ($1, $2, clock_timestamp())",
          [session, admin.user],
        );
        await db.query(
          "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
          [
            JSON.stringify({
              sub: admin.user,
              role: "authenticated",
              session_id: session,
            }),
            JSON.stringify({
              "x-asym-tenant": A.tenant,
              "x-asym-assignment": admin.assignment,
            }),
          ],
        );
        await role(db, "authenticated");
        expect(
          said(
            await attempt(
              db,
              "SELECT public.erase_person($1, $2, $3, 'Asked')",
              [A.tenant, giver.party, randomUUID()],
            ),
          ),
        ).toMatch(/verification required/i);
        await role(db, null);
        await expect(
          rowOf("public.parties", giver.party),
        ).resolves.toMatchObject({
          display_name: "Robin Example",
        });
      }));

    it("refuses the last administrator and lets a second one be erased", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const own = await donor(db, A, { user: admin.user });
        expect(said(await erase(db, admin, own.party))).toMatch(
          /last administrator/,
        );
        const person = await login(db);
        const other = await donor(db, A, { user: person.id });
        const adminRow = await member(db, A, person.id, "admin");
        answered(await erase(db, admin, other.party));
        await expect(
          rowOf("authz.memberships", adminRow),
        ).resolves.toMatchObject({
          is_active: false,
          is_tenant_admin: false,
        });
      }));

    it("answers a repeated request once, and refuses its key for somebody else", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const giver = await donor(db, A);
        const other = await donor(db, A);
        const key = randomUUID();
        const first = answered(await erase(db, admin, giver.party, { key }));
        expect(answered(await erase(db, admin, giver.party, { key }))).toEqual(
          first,
        );
        expect(said(await erase(db, admin, other.party, { key }))).toMatch(
          /request_key_reused/,
        );
        expect(answered(await erase(db, admin, giver.party))).toMatchObject({
          outcome: "already_erased",
        });
        await expect(
          value(
            db,
            "count(*)::int FROM public.audit_logs WHERE action = 'person_erased' AND resource_id = $1",
            [giver.party],
          ),
        ).resolves.toBe(1);
      }));

    it("retries if a donor is added to this person after the gift scan", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const giver = await donor(db, A);
        const survivor = randomUUID();
        const key = randomUUID();
        await db.query(
          "INSERT INTO public.parties(id,tenant_id,display_name,party_kind,party_kind_source) VALUES ($1,$2,'Robin Example','person','staff')",
          [survivor, A.tenant],
        );
        await db.query(
          "UPDATE public.parties SET merged_into_party_id = $2 WHERE id=$1",
          [giver.party, survivor],
        );
        await commitment(db, A, { donor: giver.donor, status: "pending" });
        await db.query(`
          CREATE FUNCTION pg_temp.donor_during_stop() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            INSERT INTO public.donors(tenant_id,party_id,name) VALUES(NEW.tenant_id,'${survivor}','Robin Example');
            RETURN NEW;
          END $$;
          CREATE TRIGGER late_donor AFTER INSERT ON private.identity_obligations
          FOR EACH ROW WHEN (NEW.kind = 'stop_gift') EXECUTE FUNCTION pg_temp.donor_during_stop()
        `);
        expect(said(await erase(db, admin, survivor, { key }))).toMatch(
          /donors_changed/,
        );
        await expect(rowOf("public.parties", survivor)).resolves.toMatchObject({
          display_name: "Robin Example",
        });
        await db.query(
          "DROP TRIGGER late_donor ON private.identity_obligations",
        );
        expect(
          answered(await erase(db, admin, survivor, { key })),
        ).toMatchObject({ outcome: "erased", gifts_to_stop: 1 });
      }));

    it("retains an unassigned monthly stop for a shared login only here, even after the first invoice finds another Party", () =>
      inTx(db, async () => {
        const { A, B, admin } = await setting(db);
        const person = await login(db);
        const unrelated = await login(db);
        const here = await donor(db, A, { user: person.id });
        await donor(db, B, { user: person.id });
        const pending = await commitment(db, A, { status: "pending" });
        const elsewhere = await commitment(db, B, { status: "pending" });
        const other = await commitment(db, A, { status: "pending" });

        await db.query(
          `INSERT INTO public.recurring_intake_contacts(tenant_id,group_id,email,actor_user_id,email_confirmed)
           VALUES ($1,$2,'same@example.test',$3,true),
                  ($4,$5,'same@example.test',$3,true),
                  ($1,$6,'same@example.test',$7,true)`,
          [
            A.tenant,
            pending.group,
            person.id,
            B.tenant,
            elsewhere.group,
            other.group,
            unrelated.id,
          ],
        );
        const key = randomUUID();
        const outcome = answered(await erase(db, admin, here.party, { key }));

        expect(outcome).toMatchObject({ gifts_to_stop: 1, logins_ended: 0 });
        expect(answered(await erase(db, admin, here.party, { key }))).toEqual(
          outcome,
        );
        await expect(
          value(
            db,
            "array_agg(gift_id) FROM private.identity_obligations WHERE kind='stop_gift' AND gift_id=ANY($1::uuid[])",
            [[pending.group, elsewhere.group, other.group]],
          ),
        ).resolves.toEqual([pending.group]);

        const later = await donor(db, A);
        await db.query(
          "UPDATE public.recurring_groups SET donor_id=$2,commitment_status='active' WHERE id=$1",
          [pending.group, later.donor],
        );

        expect(
          answered(
            await asServer(db, "SELECT public.retry_identity_stops(10) AS r"),
          ),
        ).toMatchObject({ stopped: 1 });
        await expect(
          rowOf("public.recurring_groups", pending.group),
        ).resolves.toMatchObject({
          commitment_status: "stop_pending",
          cancel_kind: "staff",
          cancel_user_id: admin.user,
        });
        await expect(
          rowOf("public.recurring_groups", elsewhere.group),
        ).resolves.toMatchObject({ commitment_status: "pending" });
      }));

    it("records a stop on each live monthly gift and keeps what the provider needs", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const giver = await donor(db, A);
        const live = await commitment(db, A, { donor: giver.donor });

        const waiting = await commitment(db, A, {
          donor: giver.donor,
          status: "pending",
        });

        const result = answer.parse(
          answered(await erase(db, admin, giver.party)),
        );

        expect(result).toMatchObject({ gifts_stopping: 1, gifts_to_stop: 1 });
        await expect(
          rowOf("public.recurring_groups", live.group),
        ).resolves.toMatchObject({
          commitment_status: "stop_pending",
          cancel_kind: "staff",
          cancel_user_id: admin.user,
        });
        await expect(
          value(
            db,
            "req_params ->> 'sub_id' FROM public.recurring_provider_ops WHERE group_id = $1 AND request_kind = 'cancel_subscription'",
            [live.group],
          ),
        ).resolves.toBe(live.sub);

        const retry = "SELECT public.retry_identity_stops(10) AS r";
        answered(await asServer(db, retry));
        await expect(
          rowOf("public.recurring_groups", waiting.group),
        ).resolves.toMatchObject({
          commitment_status: "pending",
        });
        await db.query(
          "UPDATE public.recurring_groups SET commitment_status = 'active' WHERE id = $1",
          [waiting.group],
        );
        await db.query(
          "UPDATE private.identity_obligations SET next_at = now()",
        );
        expect(answered(await asServer(db, retry))).toMatchObject({
          stopped: 1,
        });
        await expect(
          rowOf("public.recurring_groups", waiting.group),
        ).resolves.toMatchObject({
          commitment_status: "stop_pending",
        });
      }));

    it("keeps the stop owed while the payment account can't take it", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const giver = await donor(db, A);

        const lost = await commitment(db, A, {
          donor: giver.donor,
          ctrl: "quarantined",
        });

        expect(answered(await erase(db, admin, giver.party))).toMatchObject({
          gifts_stopping: 0,
          gifts_to_stop: 1,
        });
        await expect(
          rowOf("public.recurring_groups", lost.group),
        ).resolves.toMatchObject({
          commitment_status: "active",
        });
      }));

    it("withdraws a worker's profile and updates, and no write brings them back", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const person = await login(db);
        const assignment = await worker(db, A, "standard");

        const party = String(
          await value(db, "party_id FROM public.missionaries WHERE id = $1", [
            assignment,
          ]),
        );

        await connect(db, A, party, person.id, "missionary");
        const revision = randomUUID();
        await db.query(
          `INSERT INTO public.ministry_profile_revisions
             (id, tenant_id, ministry_assignment_id, author_user_id, story, tagline, display_name, review_state)
           VALUES ($1, $2, $3, $4, 'A story', 'A line', 'Robin Example', 'approved')`,
          [revision, A.tenant, assignment, person.id],
        );
        const post = randomUUID();
        await db.query(
          `INSERT INTO public.posts (id, tenant_id, missionary_id, ministry_assignment_id, title, content, status)
           VALUES ($1, $2, $3, $4, 'News', 'Hello', 'published')`,
          [post, A.tenant, person.id, assignment],
        );
        await db.query(
          "UPDATE public.posts SET review_state = 'approved' WHERE id = $1",
          [post],
        );

        answered(await erase(db, admin, party));
        await expect(
          rowOf("public.ministry_profile_revisions", revision),
        ).resolves.toMatchObject({
          review_state: "withdrawn",
          safety_withdrawn: true,
          display_name: null,
        });
        await expect(rowOf("public.posts", post)).resolves.toMatchObject({
          review_state: "withdrawn",
          worker_withheld: true,
        });

        for (const [sql, id] of [
          [
            "UPDATE public.posts SET review_state = 'approved' WHERE id = $1",
            post,
          ],
          [
            "UPDATE public.ministry_profile_revisions SET review_state = 'approved' WHERE id = $1",
            revision,
          ],
          [
            "UPDATE public.parties SET do_not_publish = false WHERE id = $1",
            party,
          ],
          [
            "UPDATE public.parties SET display_name = 'Robin Example' WHERE id = $1",
            party,
          ],
          [
            `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
              SELECT tenant_id, '${person.id}', id, 'account_claim' FROM public.parties WHERE id = $1`,
            party,
          ],
          [
            `INSERT INTO public.posts (tenant_id, missionary_id, ministry_assignment_id, title)
              SELECT tenant_id, '${person.id}', id, 'Again' FROM public.missionaries WHERE party_id = $1`,
            party,
          ],
        ] as const) {
          expect(said(await attempt(db, sql, [id])), sql).toMatch(
            /erased_person_is_final/,
          );
        }

        await db.query("UPDATE public.posts SET like_count = 3 WHERE id = $1", [
          post,
        ]);
        await db.query(
          "UPDATE public.missionaries SET current_funding = 700, bio = 'Back again' WHERE id = $1",
          [assignment],
        );
        await expect(
          rowOf("public.missionaries", assignment),
        ).resolves.toMatchObject({
          current_funding: 700,
          bio: null,
        });
      }));

    it("keeps a giving record's totals moving while its personal values stay empty", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const giver = await donor(db, A);
        answered(await erase(db, admin, giver.party));
        await db.query(
          "UPDATE public.donors SET total_given = 1000, name = 'Robin', email = 'robin@example.test', do_not_email = false WHERE id = $1",
          [giver.donor],
        );
        await expect(
          rowOf("public.donors", giver.donor),
        ).resolves.toMatchObject({
          total_given: 1000,
          name: null,
          email: null,
          do_not_email: true,
        });
      }));

    it("keeps an agent and its ended membership as history", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const person = await login(db);
        const other = await donor(db, A, { user: person.id });
        const row = await member(db, A, person.id, "admin");

        const before = await value(
          db,
          "count(*)::int FROM authz.memberships WHERE tenant_id = $1",
          [A.tenant],
        );

        answered(await erase(db, admin, other.party));
        await expect(
          value(
            db,
            "count(*)::int FROM authz.memberships WHERE tenant_id = $1",
            [A.tenant],
          ),
        ).resolves.toBe(before);
        expect((await rowOf("authz.memberships", row)).revoked_at).toEqual(
          expect.any(String),
        );
      }));

    it("gives nobody else the command, the ledgers or the follow-up calls", () =>
      inTx(db, async () => {
        for (const as of ["anon", "authenticated"] as const) {
          for (const call of [
            "public.claim_identity_obligations(NULL, 1, NULL)",
            "public.finish_identity_obligation(gen_random_uuid(), gen_random_uuid(), NULL)",
            "public.retry_identity_stops(1)",
          ]) {
            await role(db, as);
            expect(
              said(await attempt(db, `SELECT * FROM ${call}`)),
              call,
            ).toMatch(/permission denied/);
          }
        }

        for (const as of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ] as const) {
          for (const table of [
            "person_erasures",
            "erased_parties",
            "identity_obligations",
          ]) {
            await role(db, null);
            await role(db, as);
            expect(
              said(await attempt(db, `SELECT 1 FROM private.${table}`)),
              table,
            ).toMatch(/permission denied/);
          }
        }

        await role(db, null);
      }));
  },
);
