import { z } from "zod";
import type { Database } from "@asym/database/types";
import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import {
  anon,
  database,
  identityKeysFixture,
  required,
  service,
  url,
} from "./identity-keys.postgrest-fixture";
import type { Person } from "./identity-keys.postgrest-fixture";
import { listMissionaryTasks } from "../../../../packages/api/src/missionary-portal/service";
import { sendTaskCommand } from "../../../../packages/api/src/missionary-portal/task-commands";
import { donorActivitySchema } from "../../../../packages/database/collections/schemas/giving";

import { fixtureSetting, readResponseRows, readResponse } from "./harness";

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2678 identity keys through PostgREST with real tokens",
  () => {
    const fx = identityKeysFixture();
    const { TA, TB, ids, user, token, api, as, body } = fx;

    it("the running build's task statements work on the new keys: the donor embed resolves through missionary_tasks_donor_id_fkey, and integer and fractional sort keys come back as JSON numbers", async () => {
      const client = createClient<Database>(
        fixtureSetting(url),
        fixtureSetting(anon),
        {
          auth: { persistSession: false, autoRefreshToken: false },
          global: {
            headers: {
              Authorization: `Bearer ${token.missionary}`,
              "x-asym-tenant": TA,
              "x-asym-assignment": ids.mMissionary,
            },
          },
        },
      );

      const scope = {
        sessionClient: client,
        profileId: user.missionary,
        tenantId: TA,
        assignmentId: ids.mMissionary,
      };

      for (const patch of [
        { title: "Call the donor", donor_id: ids.dDonor, sort_key: 100 },
        { title: "Pray", sort_key: 15.5 },
      ]) {
        await sendTaskCommand(scope, {
          key: randomUUID(),
          requestId: randomUUID(),
          operation: "create",
          patch,
        });
      }

      const listed = await listMissionaryTasks(scope);
      expect(listed.map((t) => [t.title, t.sort_key])).toEqual([
        ["Pray", 15.5],
        ["Call the donor", 100],
      ]);

      const raw = await api(
        `rest/v1/rpc/missionary_owned_tasks?${new URLSearchParams({ select: "id,sort_key,donor_id,donor:donors!missionary_tasks_donor_id_fkey(id,name,email,avatar_url,giving_preferences)", order: "sort_key.asc" })}`,
        {
          key: service,
          bearer: service,
          body: {
            p_profile_id: user.missionary,
            p_tenant_id: TA,
            p_assignment_id: ids.mMissionary,
          },
        },
      );

      const rows = readResponseRows(await body(raw));
      expect(raw.status, JSON.stringify(rows)).toBe(200);
      expect(rows.map((r) => z.number().safeParse(r.sort_key).success)).toEqual(
        [true, true],
      );
      expect(
        rows.map((r) =>
          r.donor === null || r.donor === undefined
            ? null
            : (readResponse(r.donor).id ?? null),
        ),
      ).toEqual([null, ids.dDonor]);
    });

    it("AL-2671: the running build reads follower requests through missionary_own_follower_requests with flat donor columns and embeds no donor (AL-2677 replaced the embed), so follower_requests_donor_id_fkey is now the composite (tenant_id, donor_id) key: the retired read's embed by a column hint on donor_id answers PGRST200, and an embed by the key's name still resolves the donor", async () => {
      const read = (embed: string) =>
        api(
          `rest/v1/rpc/missionary_follower_requests?${new URLSearchParams({ select: `id,donor_id,status,donor:${embed}(id,name,avatar_url,status,total_given,last_gift_date)` })}`,
          {
            key: service,
            bearer: service,
            body: {
              p_profile_id: user.missionary,
              p_tenant_id: TA,
              p_assignment_id: ids.mMissionary,
            },
          },
        );

      const hinted = await read("donors!donor_id");
      const refused = readResponse(await body(hinted));
      expect([hinted.status, refused?.code], JSON.stringify(refused)).toEqual([
        400,
        "PGRST200",
      ]);
      const named = await read("donors!follower_requests_donor_id_fkey");
      const rows = readResponseRows(await body(named));
      expect(named.status, JSON.stringify(rows)).toBe(200);
      expect(rows.map((r) => readResponse(r.donor).id)).toEqual([ids.dDonor]);
    });

    it("the old activity read parses with the running build's schema", async () => {
      const response = await api("rest/v1/rpc/missionary_activities", {
        key: service,
        bearer: service,
        body: {
          p_profile_id: user.missionary,
          p_tenant_id: TA,
          p_assignment_id: ids.mMissionary,
          p_donor_ids: [ids.dDonor],
        },
      });

      const rows = readResponseRows(await body(response));
      expect(response.status, JSON.stringify(rows)).toBe(200);
      expect(rows).toHaveLength(1);
      expect(donorActivitySchema.parse(rows[0]).id).toBe(ids.aDonor);
    });

    it("a backfilled donor and a claimed donor whose donor record names no profile each read their own donor record and gifts, and nobody else's (AL-2671: the gifts through donor_own_donations and, for the missionary, missionary_own_legacy_gifts; donations and donor_activities answer them no row, while staff read both activities)", async () => {
      const idsFrom = async (
        who: Person,
        path: string,
        args?: Record<string, never>,
      ) => {
        const response = await as(who, path, { body: args });
        const answer = await body(response);
        expect(response.status, JSON.stringify(answer)).toBe(200);

        return readResponseRows(answer).map((r) => r.id);
      };

      for (const [who, gift, donor] of [
        ["donor", ids.gDonor, ids.dDonor],
        ["claimed", ids.gClaimed, ids.dClaimed],
      ] satisfies [Person, string, string][]) {
        for (const [table, expected] of [
          ["donations", []],
          ["donor_activities", []],
          ["donors", [donor]],
        ] as const) {
          await expect(
            idsFrom(who, `rest/v1/${table}?select=id&tenant_id=eq.${TA}`),
            `${table}, ${who}`,
          ).resolves.toEqual(expected);
        }

        await expect(
          idsFrom(who, "rest/v1/rpc/donor_own_donations", {}),
          `donor_own_donations, ${who}`,
        ).resolves.toEqual([gift]);
      }

      await expect(
        idsFrom(
          "admin",
          `rest/v1/donor_activities?select=id&tenant_id=eq.${TA}&order=title.desc`,
        ),
      ).resolves.toEqual([ids.aDonor, ids.aClaimed]);
      await expect(
        idsFrom("missionary", `rest/v1/donations?select=id&tenant_id=eq.${TA}`),
      ).resolves.toEqual([]);
      await expect(
        idsFrom(
          "missionary",
          "rest/v1/rpc/missionary_own_legacy_gifts?order=amount.asc",
          {},
        ),
      ).resolves.toEqual([ids.gDonor, ids.gClaimed]);

      const otherTenant = await as(
        "staffB",
        `rest/v1/donations?select=id&tenant_id=eq.${TA}`,
      );

      await expect(body(otherTenant)).resolves.toEqual([]);
    });

    it("WP5 claim A fix round (B2): a linked donor reads no record of where its address came from through the Data API: a select naming email_source or email_revision on donors answers 400, its whole row carries neither, and the private provenance table is not served; its own row still reads, and the owner reads its provenance", async () => {
      for (const column of ["email_source", "email_revision"]) {
        const named = await as(
          "donor",
          `rest/v1/donors?select=id,${column}&id=eq.${ids.dDonor}`,
        );

        expect([column, named.status]).toEqual([column, 400]);
      }

      const whole = await as(
        "donor",
        `rest/v1/donors?select=*&id=eq.${ids.dDonor}`,
      );

      const rows = readResponseRows(await body(whole));
      expect(whole.status, JSON.stringify(rows)).toBe(200);
      expect(rows.map((r) => r.id)).toEqual([ids.dDonor]);
      expect(
        Object.keys(readResponse(rows[0])).filter((k) =>
          ["email_source", "email_revision"].includes(k),
        ),
      ).toEqual([]);

      for (const [headers, status, code] of [
        [{}, 404, "PGRST205"],
        [{ "Accept-Profile": "private" }, 406, "PGRST106"],
      ] as const) {
        const hidden = await as(
          "donor",
          "rest/v1/donor_email_provenance?select=*",
          { headers },
        );

        expect(hidden.status).toBe(status);
        await expect(body(hidden)).resolves.toMatchObject({ code });
      }

      expect(
        (
          await fx.db.query(
            "select email_source, email_revision::int as revision from private.donor_email_provenance where tenant_id = $1 and donor_id = $2",
            [TA, ids.dDonor],
          )
        ).rows,
      ).toEqual([{ email_source: "unproven", revision: 1 }]);
    });

    it("the running build's caller-token statements still answer a backfilled donor: the donor record by profile, the profile by id and by user_id, and the feed-preference read and upsert", async () => {
      const byProfile = await as(
        "donor",
        `rest/v1/donors?select=id&profile_id=eq.${user.donor}`,
      );

      await expect(body(byProfile)).resolves.toEqual([{ id: ids.dDonor }]);

      for (const column of ["id", "user_id"]) {
        const profile = await api(
          `rest/v1/profiles?select=id&${column}=eq.${user.donor}`,
          { bearer: token.donor },
        );

        await expect(body(profile)).resolves.toEqual([{ id: user.donor }]);
      }

      const lookup = await as(
        "donor",
        `rest/v1/donors?select=id&tenant_id=eq.${TA}&profile_id=in.(${user.donor})&limit=2`,
      );

      await expect(body(lookup)).resolves.toEqual([{ id: ids.dDonor }]);

      const upsert = await as(
        "donor",
        "rest/v1/donor_feed_preferences?on_conflict=donor_id,tenant_id&select=*",
        {
          body: {
            donor_id: ids.dDonor,
            tenant_id: TA,
            updated_at: new Date().toISOString(),
            show_org_posts: false,
          },
          headers: {
            Prefer: "resolution=merge-duplicates,return=representation",
            Accept: "application/vnd.pgrst.object+json",
          },
        },
      );

      const saved = await body(upsert);
      expect(upsert.status, JSON.stringify(saved)).toBeLessThan(300);
      expect(saved).toMatchObject({
        donor_id: ids.dDonor,
        show_org_posts: false,
      });

      const read = await as(
        "donor",
        `rest/v1/donor_feed_preferences?select=*&donor_id=eq.${ids.dDonor}&tenant_id=eq.${TA}`,
      );

      expect(readResponseRows(await body(read)).map((r) => r.donor_id)).toEqual(
        [ids.dDonor],
      );

      const foreign = await as(
        "claimed",
        "rest/v1/donor_feed_preferences?on_conflict=donor_id,tenant_id",
        {
          body: { donor_id: ids.dDonor, tenant_id: TA, show_org_posts: true },
          headers: { Prefer: "resolution=merge-duplicates" },
        },
      );

      expect([401, 403]).toContain(foreign.status);
    });

    it("party_restricted is not on the Data API; an administrator reads a worker's legal name only through the audited reveal with a reason; plain staff, a donor, a missionary and another tenant's staff do not, and read_party_restricted runs for nobody; direct writes of the safety fields are refused and the commands set them (D-18, AL-2678 r2b1 R2B-Q1: the read function lost its signed-in grant and plain staff, added to the fixture, lost the read)", async () => {
      const set = await as("admin", "rest/v1/rpc/set_worker_identity", {
        body: {
          p_tenant_id: TA,
          p_party_id: ids.pMissionary,
          p_legal_name: "Legal Worker",
          p_real_country: "Country",
          p_precise_location: "Place",
          p_display_name: null,
          p_security_level: "restricted",
          p_public_alias: "Shepherd",
          p_reason: "Field security",
        },
      });

      expect(set.status, JSON.stringify(await body(set))).toBe(200);

      for (const who of ["admin", "donor", "missionary"] satisfies Person[]) {
        const direct = await as(who, "rest/v1/party_restricted?select=*", {
          headers: { "Accept-Profile": "private" },
        });

        expect(direct.status).not.toBe(200);
        const exposed = await as(who, "rest/v1/party_restricted?select=*");
        expect(exposed.status).not.toBe(200);
      }

      const reveal = (who: Person) =>
        as(who, "rest/v1/rpc/reveal_worker_identity", {
          body: {
            p_tenant_id: TA,
            p_party_id: ids.pMissionary,
            p_reason: "Field security review",
          },
        });

      const revealed = await reveal("admin");
      expect(revealed.status).toBe(200);
      await expect(body(revealed)).resolves.toEqual({
        party_id: ids.pMissionary,
        legal_name: "Legal Worker",
        real_country: "Country",
        precise_location: "Place",
      });

      for (const who of [
        "plain",
        "donor",
        "missionary",
        "staffB",
      ] satisfies Person[]) {
        const refused = await reveal(who);
        expect(refused.status, who).toBe(403);
        const error = readResponse(await body(refused));
        expect(error.code, who).toBe("42501");
        expect(JSON.stringify(error)).not.toContain("Legal Worker");
      }

      for (const who of ["admin", "plain", "donor"] satisfies Person[]) {
        const old = await as(who, "rest/v1/rpc/read_party_restricted", {
          body: { p_party_id: ids.pMissionary },
        });

        expect(old.status, who).toBe(403);
        await expect(body(old)).resolves.toMatchObject({
          code: "42501",
          message: "permission denied for function read_party_restricted",
        });
      }

      for (const [method, path, payload] of [
        [
          "PATCH",
          `rest/v1/parties?id=eq.${ids.pMissionary}`,
          { security_level: "standard" },
        ],
        [
          "PATCH",
          `rest/v1/parties?id=eq.${ids.pMissionary}`,
          { public_alias: "Other" },
        ],
        [
          "PATCH",
          `rest/v1/parties?id=eq.${ids.pMissionary}`,
          { do_not_publish: true },
        ],
        [
          "POST",
          "rest/v1/parties",
          {
            tenant_id: TA,
            display_name: "x",
            security_level: "high_risk",
            public_alias: "y",
          },
        ],
      ] as const) {
        const response = await as("admin", path, { method, body: payload });
        const error = readResponse(await body(response));
        expect(response.status, `${method} ${JSON.stringify(payload)}`).toBe(
          403,
        );
        expect(error.code).toBe("42501");
        expect(error.message, `${method} ${JSON.stringify(payload)}`).toBe(
          "permission denied for table parties",
        );
      }

      const restricted = await as(
        "admin",
        "rest/v1/rpc/restrict_worker_publication",
        {
          body: {
            p_tenant_id: TA,
            p_party_id: ids.pMissionary,
            p_security_level: "high_risk",
            p_public_alias: null,
            p_do_not_publish: true,
            p_reason: "Escalated",
          },
        },
      );

      await expect(body(restricted)).resolves.toMatchObject({
        security_level: "high_risk",
        security_level_source: "manual",
        do_not_publish: true,
      });

      const projected = await as(
        "donor",
        "rest/v1/rpc/worker_public_display_name",
        {
          body: {
            p_public_alias: "Shepherd",
            p_approved_profile_display_name: null,
            p_party_display_name: "Worker",
          },
        },
      );

      await expect(body(projected)).resolves.toBe("Shepherd");
    });

    it("AL-2671: a donor, a claimed donor and a missionary read no Party through the Data API, not even the one linked to their login, whether they name the safety columns, filter on them, count or ask for the row whole; staff read every Party of their organization, and another organization's staff read none of it", async () => {
      const stored = await fx.db.query(
        "select id, security_level, do_not_publish from public.parties where tenant_id = $1 order by id",
        [TA],
      );

      const columns = "select=id,security_level,do_not_publish";

      for (const [who, party] of [
        ["donor", ids.pDonor],
        ["claimed", ids.pClaimed],
        ["missionary", ids.pMissionary],
      ] satisfies [Person, string][]) {
        const link = await as(
          who,
          `rest/v1/account_links?select=party_id&tenant_id=eq.${TA}`,
        );

        await expect(body(link), who).resolves.toEqual([{ party_id: party }]);

        for (const query of [
          columns,
          "select=*",
          `${columns}&id=eq.${party}`,
          "select=id&security_level=in.(standard,sensitive,restricted,high_risk)",
          "select=id&do_not_publish=in.(true,false)",
        ]) {
          const response = await as(who, `rest/v1/parties?${query}`);
          expect(response.status, `${who} ${query}`).toBe(200);
          await expect(body(response), `${who} ${query}`).resolves.toEqual([]);
        }

        const counted = await as(who, "rest/v1/parties?select=id", {
          method: "HEAD",
          headers: { Prefer: "count=exact" },
        });

        expect(counted.headers.get("content-range"), who).toBe("*/0");
      }

      for (const who of ["admin", "plain"] satisfies Person[]) {
        const response = await as(who, `rest/v1/parties?${columns}&order=id`);
        expect(response.status, who).toBe(200);
        await expect(body(response), who).resolves.toEqual(stored.rows);
      }

      const otherOrganization = await as(
        "staffB",
        `rest/v1/parties?${columns}&tenant_id=eq.${TA}`,
      );

      expect(otherOrganization.status).toBe(200);
      await expect(body(otherOrganization)).resolves.toEqual([]);
    });

    it("an unmatched claim start, a random-token redemption, a direct read and a status read through the Data API: the wiring of the claim entries (the four-way equality of matched and unmatched starts is proved in account-claims.realstack)", async () => {
      const inA = { "x-asym-tenant": TA };

      const started = await api("rest/v1/rpc/start_account_claim", {
        bearer: token.staffB,
        body: { p_tenant_id: TA },
        headers: inA,
      });

      expect(started.status).toBe(200);
      await expect(body(started)).resolves.toEqual({ status: "received" });

      const redeemed = await api("rest/v1/rpc/redeem_account_claim", {
        bearer: token.staffB,
        body: { p_tenant_id: TA, p_token: randomUUID() },
        headers: inA,
      });

      await expect(body(redeemed)).resolves.toEqual({ status: "refused" });

      const direct = await api(`rest/v1/account_claim_requests?select=*`, {
        bearer: token.staffB,
        headers: inA,
      });

      await expect(body(direct)).resolves.toEqual([]);

      const status = await api("rest/v1/rpc/account_claim_status", {
        bearer: token.staffB,
        body: { p_tenant_id: TA },
        headers: inA,
      });

      await expect(body(status)).resolves.toEqual([]);
    });

    it("WP5 rest 2 item zero (b) through the Data API: a login already tied by its own donor to another Party of the organization redeems a valid claim token and gets the uniform refusal; nothing is linked (its one link stays on its own Party), the claimed donor is untouched, the refusal is audited as caller_already_linked and the pair is recorded once (red: linked) (D-18, AL-2678 WP5-Expand: the tie to its own donor is the login's account link, not donors.profile_id, and the audited reason is the one the function gives a caller who already holds a link, as in party-lock)", async () => {
      const db = fx.db;
      const mail = `wp5-plain-${TA}@example.test`;
      const own = randomUUID();
      const ownDonor = randomUUID();
      const claimable = randomUUID();
      const claimedDonor = randomUUID();
      const t = randomBytes(32).toString("base64url");

      try {
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $3, 'Plain own'), ($2, $3, 'Plain claimable')",
          [own, claimable, TA],
        );
        await db.query(
          "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $5, $2, 'Plain', null), ($3, $5, $4, 'Plain claimable', $6)",
          [ownDonor, own, claimedDonor, claimable, TA, mail],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
          [TA, user.plain, own],
        );
        await db.query(
          "update private.donor_email_provenance set email_source = 'staff' where tenant_id = $1 and donor_id = $2",
          [TA, claimedDonor],
        );
        await db.query(
          `insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by, token_sha256, token_expires_at, donor_email_at_issue, donor_email_revision_at_issue)
           values ($1, $2, $3, $4, sha256(convert_to($5, 'UTF8')), now() + interval '1 hour', $3, (select p.email_revision from private.donor_email_provenance p where p.tenant_id = $1 and p.donor_id = $2))`,
          [TA, claimedDonor, mail, user.plain, t],
        );

        const redeemed = await api("rest/v1/rpc/redeem_account_claim", {
          bearer: token.plain,
          body: { p_tenant_id: TA, p_token: t },
          headers: { "x-asym-tenant": TA },
        });

        expect([redeemed.status, await body(redeemed)]).toEqual([
          200,
          { status: "refused" },
        ]);

        const after = await db.query(
          `select (select array_agg(party_id) from public.account_links where tenant_id = $1 and user_id = $2) links,
                  (select party_id from public.donors where id = $3) claimed_party,
                  (select array_agg(details->>'reason') from public.audit_logs where tenant_id = $1 and user_id = $2 and action = 'account_claim_refused') reasons,
                  (select array_agg(existing_donor_id::text || '>' || incoming_donor_id::text) from public.donor_merge_candidates where tenant_id = $1 and status = 'open' and $3 in (existing_donor_id, incoming_donor_id)) pairs`,
          [TA, user.plain, claimedDonor],
        );

        expect(after.rows).toEqual([
          {
            links: [own],
            claimed_party: claimable,
            reasons: ["caller_already_linked"],
            pairs: [`${ownDonor}>${claimedDonor}`],
          },
        ]);
      } finally {
        await db.query(
          "delete from public.donor_merge_candidates where tenant_id = $1 and $2 in (existing_donor_id, incoming_donor_id)",
          [TA, claimedDonor],
        );
        await db.query(
          "delete from public.account_claim_requests where tenant_id = $1 and donor_id = $2",
          [TA, claimedDonor],
        );
        await db.query(
          "delete from public.account_links where tenant_id = $1 and user_id = $2",
          [TA, user.plain],
        );
        await db.query(
          "delete from authz.memberships where tenant_id = $1 and user_id = $2 and role = 'donor'",
          [TA, user.plain],
        );
        await db.query("delete from public.donors where id = any($1::uuid[])", [
          [ownDonor, claimedDonor],
        ]);
        await db.query(
          "delete from public.parties where id = any($1::uuid[])",
          [[own, claimable]],
        );
      }
    });

    it("each claim entry binds the organization it names to the request's header through the Data API (finding B3; confirmation half B: the lane's exact message, blank and malformed headers, and a caller who holds a redeemed request): start and redeem answer 403 (42501) to a missing, blank, malformed or other organization's header, and the status read answers the redeemed request only under the right header", async () => {
      const mail = `wp5-c-${ids.dClaimed}@example.test`;
      await fx.db.query(
        `insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by, status, token_sha256, token_expires_at, token_redeemed_at, donor_email_at_issue, resolved_at)
         values ($1, $2, $3, $4, 'verified', $5, now() + interval '1 hour', now(), $3, now())`,
        [TA, ids.dClaimed, mail, user.claimed, randomBytes(32)],
      );

      const statusAs = (headers: Record<string, string>) =>
        api("rest/v1/rpc/account_claim_status", {
          bearer: token.claimed,
          body: { p_tenant_id: TA },
          headers,
        });

      const right = await statusAs({ "x-asym-tenant": TA });
      expect(right.status).toBe(200);
      const rows = readResponseRows(await body(right));
      expect(rows).toHaveLength(1);
      expect(Object.keys(readResponse(rows[0])).sort()).toEqual([
        "created_at",
        "resolved_at",
        "status",
        "updated_at",
      ]);
      expect(readResponse(rows[0]).status).toBe("verified");

      const mismatchedHeaders: Record<string, string>[] = [
        {},
        { "x-asym-tenant": "" },
        { "x-asym-tenant": "not-a-uuid" },
        { "x-asym-tenant": TB },
      ];

      for (const headers of mismatchedHeaders) {
        for (const [path, payload] of [
          ["rest/v1/rpc/start_account_claim", { p_tenant_id: TA }],
          [
            "rest/v1/rpc/redeem_account_claim",
            { p_tenant_id: TA, p_token: randomUUID() },
          ],
        ] as const) {
          const refused = await api(path, {
            bearer: token.staffB,
            body: payload,
            headers,
          });

          expect(refused.status, `${path} ${JSON.stringify(headers)}`).toBe(
            403,
          );
          const error = readResponse(await body(refused));
          expect(error.code).toBe("42501");
          expect(error.message, `${path} ${JSON.stringify(headers)}`).toBe(
            "tenant_guard: request tenant scope is required and must match command tenant",
          );
        }

        const status = await statusAs(headers);
        expect(status.status, JSON.stringify(headers)).toBe(200);
        await expect(body(status), JSON.stringify(headers)).resolves.toEqual(
          [],
        );
      }
    });
  },
);
