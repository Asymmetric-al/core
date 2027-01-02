import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  inTx,
  uniqueEmail,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import {
  answer,
  answered,
  asServer,
  authServerDeletes,
  claim,
  connect,
  donor,
  donorLogin,
  donorLoginZone,
  erase,
  finish,
  login,
  member,
  reserveLogin,
  said,
  session,
  setting,
  sharesMailbox,
  value,
} from "./identity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "what an erasure reaches (AL-2683, ADR-0239)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(async () => await db.connect());

    afterAll(async () => await endClean(db));

    const count = async (from: string, params: unknown[]) =>
      await value(db, `count(*)::int FROM ${from}`, params);

    const rowOf = async (table: string, id: string) =>
      answer.parse(
        await value(db, `to_jsonb(t) FROM ${table} AS t WHERE t.id = $1`, [id]),
      );

    it("ends a login that serves this organization alone, and no other login of the person", () =>
      inTx(db, async () => {
        const { A, B, admin } = await setting(db);
        await donorLoginZone(db);
        const mailbox = uniqueEmail("giver");
        const shared = await login(db, mailbox);
        const here = await donorLogin(db, A, mailbox);
        const there = await donorLogin(db, B, mailbox);
        const party = await donor(db, A, { user: here.id, email: mailbox });
        await donor(db, B, { user: there.id, email: mailbox });
        await session(db, here.id);
        await session(db, there.id);

        const key = randomUUID();
        const outcome = answered(await erase(db, admin, party.party, { key }));
        expect(outcome).toMatchObject({ logins_ended: 1 });

        const {
          login_obligation_ids: [obligation],
        } = z
          .object({ login_obligation_ids: z.array(z.guid()).length(1) })
          .parse(outcome);

        expect(answered(await erase(db, admin, party.party, { key }))).toEqual(
          outcome,
        );
        await expect(rowOf("public.profiles", here.id)).resolves.toMatchObject({
          email: null,
          first_name: null,
          full_name: null,
          phone: null,
          closed_at: expect.stringMatching(/^\d{4}-/) as unknown,
        });

        for (const other of [shared, there]) {
          await expect(
            rowOf("public.profiles", other.id),
          ).resolves.toMatchObject({
            first_name: "Robin",
            closed_at: null,
          });
        }

        await expect(
          count("auth.sessions WHERE user_id = $1", [here.id]),
        ).resolves.toBe(0);
        await expect(
          count("auth.sessions WHERE user_id = $1", [there.id]),
        ).resolves.toBe(1);

        const [work, ...rest] = await claim(
          db,
          "soft_delete_login",
          obligation,
        );

        expect(rest).toEqual([]);
        expect(work).toMatchObject({
          user_id: here.id,
          attempt: 1,
          obligation_id: obligation,
        });

        if (!work) {
          throw new Error("nothing was owed");
        }

        await expect(claim(db, "soft_delete_login")).resolves.toEqual([]);
        await expect(finish(db, work)).resolves.toBe("open");
        await expect(finish(db, work)).resolves.toBe("lease_lost");

        const [again] = await claim(
          db,
          "soft_delete_login",
          work.obligation_id,
        );

        if (!again) {
          throw new Error("the work was lost");
        }

        expect(again.attempt).toBe(2);
        await session(db, here.id);
        await authServerDeletes(db, here.id);
        await expect(finish(db, again)).resolves.toBe("done");
        await expect(
          count("auth.sessions WHERE user_id = $1", [here.id]),
        ).resolves.toBe(0);
        await expect(
          count("private.donor_logins WHERE mailbox = $1", [mailbox]),
        ).resolves.toBe(1);
        await expect(
          count("auth.users WHERE id = $1", [here.id]),
        ).resolves.toBe(1);
      }));

    it("gives the ended login no account again while its deletion is owed", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        await donorLoginZone(db);
        const mailbox = uniqueEmail("giver");
        const here = await donorLogin(db, A, mailbox);
        const party = await donor(db, A, { user: here.id, email: mailbox });
        const fresh = await donor(db, A, { email: null });
        await sharesMailbox(db, A, fresh.party, mailbox);
        answered(await erase(db, admin, party.party));

        for (const sql of [
          `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
             VALUES ('${A.tenant}', $1, '${fresh.party}', 'account_claim')`,
          `INSERT INTO authz.memberships (user_id, tenant_id, role) VALUES ($1, '${A.tenant}', 'missionary')`,
          "UPDATE authz.memberships SET is_active = true WHERE user_id = $1",
        ]) {
          expect(said(await attempt(db, sql, [here.id])), sql).toMatch(
            /login_is_closed/,
          );
        }

        expect(
          said(
            await attempt(
              db,
              "UPDATE public.profiles SET phone = '1' WHERE id = $1",
              [here.id],
            ),
          ),
        ).toMatch(/profile_is_closed/);
      }));

    it("removes an address that was only reserved, unless somebody else uses it", () =>
      inTx(db, async () => {
        const { A, B, admin } = await setting(db);
        await donorLoginZone(db);
        const alone = uniqueEmail("alone");
        const shared = uniqueEmail("shared");

        for (const side of [A, B]) {
          await reserveLogin(db, side, alone);
          await reserveLogin(db, side, shared);
        }

        const one = await donor(db, A, { email: alone });
        const two = await donor(db, A, { email: shared });
        const spouse = await donor(db, A, { email: null, name: "Sam Example" });
        await sharesMailbox(db, A, spouse.party, shared);
        answered(await erase(db, admin, one.party));
        answered(await erase(db, admin, two.party));

        const reserved = (side: { tenant: string }, mailbox: string) =>
          count("private.donor_logins WHERE tenant_id = $1 AND mailbox = $2", [
            side.tenant,
            mailbox,
          ]);

        await expect(reserved(A, alone)).resolves.toBe(0);
        await expect(reserved(B, alone)).resolves.toBe(1);
        await expect(reserved(A, shared)).resolves.toBe(1);
      }));

    it("empties the other records about the person and leaves other people's alone", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const person = await donor(db, A);
        const other = await donor(db, A, { name: "Sam Example" });
        const household = randomUUID();
        const alone = randomUUID();

        for (const [id, name] of [
          [household, "Robin and Sam Example"],
          [alone, "Robin Example's home"],
        ] as const) {
          await db.query(
            "INSERT INTO public.parties (id, tenant_id, display_name, party_kind, party_kind_source) VALUES ($1, $2, $3, 'household', 'staff')",
            [id, A.tenant, name],
          );
          await db.query(
            "INSERT INTO public.households (tenant_id, id, head_party_id) VALUES ($1, $2, $3)",
            [A.tenant, id, person.party],
          );
        }

        await db.query(
          `INSERT INTO public.household_members (tenant_id, household_id, member_party_id, started_at, ended_at)
           VALUES ($1, $2, $4, now() - interval '9 days', now() - interval '5 days'),
                  ($1, $3, $4, now() - interval '4 days', NULL),
                  ($1, $3, $5, now() - interval '4 days', NULL)`,
          [A.tenant, alone, household, person.party, other.party],
        );

        for (const who of [person, other]) {
          await db.query(
            `INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type, linked_record_label, author_name)
             VALUES ($1, 'Call', 'They moved house', 'standard', $2, 'donor', 'Robin Example', 'Staff')`,
            [A.tenant, who.donor],
          );
          await db.query(
            "INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, note, amount) VALUES ($1, $2, 'note', 'Robin called', 'Private', 5)",
            [A.tenant, who.donor],
          );
        }

        await db.query(
          "INSERT INTO private.party_restricted (party_id, tenant_id, legal_name) VALUES ($1, $2, 'Robin Q. Example')",
          [person.party, A.tenant],
        );
        await db.query(
          "INSERT INTO public.crm_person_receipts (tenant_id, identity, values_digest, party_id) VALUES ($1, 'x:1', repeat('a', 64), $2)",
          [A.tenant, person.party],
        );

        expect(answered(await erase(db, admin, person.party))).toMatchObject({
          household_names_to_check: [household],
        });
        await expect(rowOf("public.parties", alone)).resolves.toMatchObject({
          display_name: "Erased household",
        });
        await expect(rowOf("public.parties", household)).resolves.toMatchObject(
          {
            display_name: "Robin and Sam Example",
          },
        );
        await expect(
          count("public.households WHERE head_party_id = $1", [person.party]),
        ).resolves.toBe(0);
        await expect(
          count(
            "public.household_members WHERE member_party_id = $1 AND ended_at IS NULL",
            [person.party],
          ),
        ).resolves.toBe(0);
        await expect(
          count(
            "public.household_members WHERE member_party_id = $1 AND ended_at IS NULL",
            [other.party],
          ),
        ).resolves.toBe(1);
        await expect(
          count(
            "public.crm_notes WHERE linked_record_id = $1 AND body = 'Erased' AND linked_record_label IS NULL",
            [person.donor],
          ),
        ).resolves.toBe(1);
        await expect(
          count(
            "public.crm_notes WHERE linked_record_id = $1 AND body = 'They moved house'",
            [other.donor],
          ),
        ).resolves.toBe(1);
        await expect(
          count(
            "public.donor_activities WHERE donor_id = $1 AND title = 'Erased' AND note IS NULL AND amount = 5",
            [person.donor],
          ),
        ).resolves.toBe(1);
        await expect(
          count(
            "public.donor_activities WHERE donor_id = $1 AND note = 'Private'",
            [other.donor],
          ),
        ).resolves.toBe(1);
        await expect(
          count("private.party_restricted WHERE party_id = $1", [person.party]),
        ).resolves.toBe(0);
        await expect(
          count(
            "public.crm_person_receipts WHERE tenant_id = $1 AND erased_at IS NOT NULL AND values_digest IS NULL",
            [A.tenant],
          ),
        ).resolves.toBe(1);
      }));

    it("covers the records that were merged into the person, and asks for the one that stayed", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const kept = await donor(db, A);
        const merged = await donor(db, A, { name: "R. Example" });
        await db.query(
          "UPDATE public.parties SET merged_into_party_id = $2 WHERE id = $1",
          [merged.party, kept.party],
        );
        expect(said(await erase(db, admin, merged.party))).toMatch(
          /person_was_merged/,
        );
        answered(await erase(db, admin, kept.party));
        await expect(
          rowOf("public.parties", merged.party),
        ).resolves.toMatchObject({
          display_name: "Erased person",
        });
        await expect(
          rowOf("public.donors", merged.donor),
        ).resolves.toMatchObject({
          name: null,
          email: null,
        });
        expect(answered(await erase(db, admin, merged.party))).toMatchObject({
          outcome: "already_erased",
        });
      }));

    it("refuses a household", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const household = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name, party_kind, party_kind_source) VALUES ($1, $2, 'The Examples', 'household', 'staff')",
          [household, A.tenant],
        );
        expect(said(await erase(db, admin, household))).toMatch(
          /party_is_not_a_person/,
        );
      }));

    it("takes a worker's page offline for good, whether it is about them or names them in its words", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const assignment = await worker(db, A, "standard");

        const party = String(
          await value(db, "party_id FROM public.missionaries WHERE id = $1", [
            assignment,
          ]),
        );

        const site = String(await value(db, "gen_random_uuid()"));
        await db.query(
          "INSERT INTO public.sites (id, tenant_id, name) VALUES ($1, $2, 'Site')",
          [site, A.tenant],
        );
        await db.query("SET LOCAL session_replication_role = replica");

        const publish = async (
          path: string,
          about: string | null,
          body: string,
        ) => {
          const release = randomUUID();
          const head = randomUUID();
          await db.query(
            `INSERT INTO public.site_releases
               (id, tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id, path, subject_kind, reach,
                content_digest, body, screened_text, ministry_assignment_id, published_by, published_by_assignment_id)
             VALUES ($1, $2, $3, gen_random_uuid(), 'page', $1, gen_random_uuid(), $4,
                     CASE WHEN $6::uuid IS NULL THEN 'standard' ELSE 'missionary' END, 'listed',
                     repeat('a', 64), jsonb_build_object('t', $5::text), private.fold_name_for_screening($5), $6, gen_random_uuid(), gen_random_uuid())`,
            [release, A.tenant, site, path, body, about],
          );
          await db.query(
            `INSERT INTO public.site_release_heads (id, tenant_id, site_id, doc_kind, doc_id, locale, status, path, release_id, head_revision)
             SELECT $1, tenant_id, site_id, doc_kind, doc_id, locale, 'live', path, id, 1 FROM public.site_releases WHERE id = $2`,
            [head, release],
          );

          return { head, release, path };
        };

        const aboutThem = await publish("/team", assignment, "Our team");

        const byWords = await publish(
          "/news",
          null,
          "A letter from Rest1 worker this week",
        );

        const plain = await publish("/about", null, "About us");
        await db.query("SET LOCAL session_replication_role = origin");

        answered(await erase(db, admin, party));
        await expect(
          rowOf("public.site_release_heads", plain.head),
        ).resolves.toMatchObject({ status: "live" });

        for (const page of [aboutThem, byWords]) {
          await expect(
            rowOf("public.site_release_heads", page.head),
          ).resolves.toMatchObject({
            status: "withdrawn",
            release_id: null,
          });
          expect(
            said(
              await attempt(
                db,
                "UPDATE public.site_release_heads SET status = 'live', withdrawal_cause = NULL, release_id = $2, path = $3 WHERE id = $1",
                [page.head, page.release, page.path],
              ),
            ),
            page.path,
          ).toMatch(/erased_person_is_final/);
        }

        const republish = (words: string) =>
          attempt(
            db,
            `WITH next_intent AS (
             INSERT INTO public.publish_intents
               (tenant_id, site_id, requested_by, assignment_id, resolved_reach, page_doc_id, page_version_id,
                page_path, expected_page_head_revision, subject_kind, expires_at)
             SELECT tenant_id, site_id, published_by, published_by_assignment_id, reach, doc_id,
                    gen_random_uuid(), path, 2, 'standard', now() + interval '10 minutes'
               FROM public.site_releases WHERE id = $1
             RETURNING *
           )
           INSERT INTO public.site_releases
             (tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id, path, subject_kind, reach,
              content_digest, body, screened_text, published_by, published_by_assignment_id)
           SELECT tenant_id, site_id, id, 'page', page_doc_id, page_version_id, page_path,
                  'standard', resolved_reach, repeat('b',64), jsonb_build_object('t', $2::text),
                  private.fold_name_for_screening($2), requested_by, assignment_id
             FROM next_intent RETURNING id AS r`,
            [byWords.release, words],
          );

        expect(answered(await republish("An unrelated update"))).toBeTruthy();

        for (const words of [
          "A letter from Rest1 worker this week",
          "An update about REST1 Worker abroad",
        ]) {
          expect(said(await republish(words))).toMatch(
            /erased_person_is_final/,
          );
        }

        expect(
          said(
            await attempt(
              db,
              `INSERT INTO public.site_releases
             (tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id, path, subject_kind, reach,
              content_digest, body, referenced_worker_ids, published_by, published_by_assignment_id)
           SELECT tenant_id, site_id, intent_id, doc_kind, doc_id, gen_random_uuid(), path, 'standard', reach,
                  content_digest, body, ARRAY[ministry_assignment_id], published_by, published_by_assignment_id
             FROM public.site_releases WHERE id = $1`,
              [aboutThem.release],
            ),
          ),
        ).toMatch(/erased_person_is_final/);
      }));

    it("erases a restricted worker without needing an alias of theirs", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const assignment = await worker(db, A, "high_risk", "Quiet River");

        const party = String(
          await value(db, "party_id FROM public.missionaries WHERE id = $1", [
            assignment,
          ]),
        );

        answered(await erase(db, admin, party));
        await expect(rowOf("public.parties", party)).resolves.toMatchObject({
          display_name: "Erased person",
          public_alias: "Former worker",
          security_level: "high_risk",
        });
      }));

    it("owes the removal of the images under this organization's folder alone", () =>
      inTx(db, async () => {
        const { A, B, admin } = await setting(db);
        const person = await login(db);
        const party = await donor(db, A, { user: person.id });

        const url = (side: { tenant: string }) =>
          `https://files.example.test/storage/v1/object/public/profiles/avatars/${side.tenant}/${person.id}/me.png`;

        await db.query(
          "UPDATE public.profiles SET avatar_url = $2 WHERE id = $1",
          [person.id, url(A)],
        );
        const mine = `avatars/${A.tenant}/${person.id}/me.png`;

        for (const name of [
          mine,
          `covers/${A.tenant}/${person.id}/me.png`,
          `avatars/${B.tenant}/${person.id}/me.png`,
          `avatars/${A.tenant}/${randomUUID()}/you.png`,
        ]) {
          await db.query(
            "INSERT INTO storage.objects (bucket_id, name) VALUES ('profiles', $1)",
            [name],
          );
        }

        answered(await erase(db, admin, party.party));
        await expect(
          rowOf("public.profiles", person.id),
        ).resolves.toMatchObject({
          avatar_url: null,
          first_name: "Robin",
        });
        const work = await claim(db, "remove_images");
        expect(
          work
            .map((w) => String(w.target))
            .toSorted((a, b) => a.localeCompare(b)),
        ).toEqual([
          `avatars/${A.tenant}/${person.id}/`,
          `covers/${A.tenant}/${person.id}/`,
        ]);
        const avatars = work.find((w) => w.target?.startsWith("avatars/"));

        if (!avatars) {
          throw new Error("no avatar folder was owed");
        }

        await expect(finish(db, avatars)).resolves.toBe("open");
        await db.query("DELETE FROM storage.objects WHERE name = $1", [mine]);
        const [again] = await claim(db, "remove_images", avatars.obligation_id);

        if (!again) {
          throw new Error("the work was lost");
        }

        await expect(finish(db, again)).resolves.toBe("done");
      }));

    it("a targeted retry cannot claim another organization's images or use its lease", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB } = await setting(db);
        const person = await login(db);
        const a = await donor(db, A, { user: person.id });
        const b = await donor(db, B, { user: person.id });

        const avatar = (tenant: string) =>
          `avatars/${tenant}/${person.id}/nested/me.png`;

        for (const side of [A, B]) {
          await db.query(
            "INSERT INTO storage.objects (bucket_id, name) VALUES ('profiles', $1)",
            [avatar(side.tenant)],
          );
        }

        answered(await erase(db, admin, a.party));
        answered(await erase(db, adminB, b.party));

        const forA = z
          .uuid()
          .parse(
            await value(
              db,
              "id FROM private.identity_obligations WHERE kind = 'remove_images' AND tenant_id = $1",
              [A.tenant],
            ),
          );

        await expect(claim(db, "remove_images", randomUUID())).resolves.toEqual(
          [],
        );
        const [first, ...rest] = await claim(db, "remove_images", forA);
        expect(rest).toEqual([]);
        const [next, ...remaining] = await claim(db, "remove_images");
        expect(remaining).toEqual([]);

        if (!first || !next) {
          throw new Error("each organization owes its own cleanup");
        }

        expect(first.obligation_id).toBe(forA);
        expect(next.obligation_id).not.toBe(forA);

        const keys = async (id: string, lease: string) =>
          answered(
            await asServer(
              db,
              "SELECT public.identity_image_keys($1, $2) AS r",
              [id, lease],
            ),
          );

        await expect(keys(forA, next.lease)).resolves.toEqual([]);
        await expect(keys(next.obligation_id, first.lease)).resolves.toEqual(
          [],
        );
        await expect(finish(db, { ...first, lease: next.lease })).resolves.toBe(
          "lease_lost",
        );
        await expect(keys(forA, first.lease)).resolves.toEqual([
          avatar(A.tenant),
        ]);
        await expect(keys(next.obligation_id, next.lease)).resolves.toEqual([
          avatar(B.tenant),
        ]);
      }));

    it("ends an agent of the person and keeps its rows", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const person = await login(db);
        const party = await donor(db, A, { user: person.id });
        const row = await member(db, A, person.id, "admin");
        const agent = randomUUID();
        await db.query(
          `INSERT INTO authz.service_accounts (id, tenant_id, owner_membership_id, display_name) VALUES ($1, $2, $3, 'Helper')`,
          [agent, A.tenant, row],
        );
        answered(await erase(db, admin, party.party));
        await expect(
          rowOf("authz.service_accounts", agent),
        ).resolves.toMatchObject({
          is_active: false,
          owner_membership_id: row,
          stop_cause: "owner_left",
        });
      }));

    it("keeps a worker who shares a login's Party out of nobody's reach but that Party's", () =>
      inTx(db, async () => {
        const { A, admin } = await setting(db);
        const one = await login(db);
        const two = await login(db);
        const party = await donor(db, A, { user: one.id });
        await connect(db, A, party.party, two.id, "donor");
        expect(answered(await erase(db, admin, party.party))).toMatchObject({
          memberships_ended: 2,
        });
      }));
  },
);
