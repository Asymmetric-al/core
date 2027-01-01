import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import { foldSearchText } from "../../../../apps/admin/app/(app)/crm/duplicates/compare-values";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import {
  createDonor,
  createPair,
  duplicatesWorld,
  household,
  id,
  limitToCrm,
  pairSql,
  pairsSql,
  party,
  tenant,
} from "./harness";

const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-514 duplicate comparison readers", () => {
  const { db, read, run, setup } = duplicatesWorld();

  it("folds invisible characters and adjacent text exactly as the duplicate search does", async () => {
    const inputs = [
      "\u070F",
      "\u2800",
      "\u115F",
      "\u0007",
      "\u180B",
      "\uFE0F",
      "\u3164",
      "\uFFA0",
      "\u070FΣ",
      "b\u2800",
      "Z\u115F",
      "\uFEFF\u180B",
      "\uFE0F½",
      " \u180B",
      "Ａna\u1160\u0085  Reyes",
      "e\u034F\u0301",
      "A\u{13430}\u{1BCA0}\u{1D173}\u{E0FFF}B",
      ...Array.from(
        { length: 159 },
        (_, index) => `A${String.fromCodePoint(index + 1)}B`,
      ),
    ];

    const { rows } = await db.query<{ source: string; folded: string }>(
      "select source, coalesce(private.crm_folded_text(source), '') as folded from unnest($1::text[]) as source",
      [inputs],
    );

    expect(rows).toHaveLength(inputs.length);
    expect(
      rows.filter(({ source, folded }) => foldSearchText(source) !== folded),
    ).toEqual([]);
  });

  it("orders by confidence rank (high, possible, low), newest first, then id, and pages stably across tied timestamps", () =>
    setup(async () => {
      const stamp = "2026-12-20T12:00:00.000Z";
      const earlier = "2026-12-19T12:00:00.000Z";

      const make = async (
        confidence: "high" | "possible" | "low",
        createdAt: string,
        pairId: string,
        kind: "person" | "org" | null = "person",
      ) => {
        const left = await createDonor(db, { kind });
        const right = await createDonor(db, { kind });

        return await createPair(db, {
          id: pairId,
          existingDonorId: left.donorId,
          incomingDonorId: right.donorId,
          confidence,
          createdAt,
        });
      };

      const pLowNew = await make(
        "low",
        stamp,
        "00000000-0000-4000-8000-000000000099",
      );

      const pPossibleOld = await make(
        "possible",
        earlier,
        "00000000-0000-4000-8000-000000000050",
        "org",
      );

      const pPossibleTieA = await make(
        "possible",
        stamp,
        "00000000-0000-4000-8000-000000000010",
      );

      const pPossibleTieB = await make(
        "possible",
        stamp,
        "00000000-0000-4000-8000-000000000020",
      );

      const pHigh = await make(
        "high",
        earlier,
        "00000000-0000-4000-8000-000000000001",
        null,
      );

      const hiddenBetween = await createPair(db, {
        id: "00000000-0000-4000-8000-000000000015",
        existingDonorId: (
          await createDonor(db, { securityLevel: "restricted" })
        ).donorId,
        incomingDonorId: (await createDonor(db)).donorId,
        confidence: "possible",
        createdAt: stamp,
      });

      const full = await read(pairsSql({ limit: 50 }));
      expect(full.map((row) => row.pair_id)).toEqual([
        pHigh,
        pPossibleTieB,
        pPossibleTieA,
        pPossibleOld,
        pLowNew,
      ]);
      expect(full.map((row) => row.pair_id)).not.toContain(hiddenBetween);
      expect(full.map((row) => Number(row.confidence_rank))).toEqual([
        1, 2, 2, 2, 3,
      ]);

      const collected: string[] = [];

      let cursor: { rank: number; createdAt: string; id: string } | undefined;

      for (let step = 0; step < 10; step += 1) {
        const page = await read(
          pairsSql({
            limit: 2,
            afterRank: cursor?.rank ?? null,
            afterCreatedAt: cursor?.createdAt ?? null,
            afterId: cursor?.id ?? null,
          }),
        );

        const slice = page.slice(0, 2);
        collected.push(...slice.map((row) => String(row.pair_id)));

        if (page.length <= 2) {
          break;
        }

        const last = slice.at(-1);
        cursor = {
          rank: Number(last?.confidence_rank),
          createdAt: new Date(String(last?.found_at)).toISOString(),
          id: String(last?.pair_id),
        };
      }

      expect(collected).toEqual(full.map((row) => row.pair_id));

      const onlyHigh = await read(pairsSql({ confidence: ["high"] }));
      expect(onlyHigh.map((row) => row.pair_id)).toEqual([pHigh]);

      const onlyOrg = await read(pairsSql({ kinds: ["org"] }));
      expect(onlyOrg.map((row) => row.pair_id)).toEqual([pPossibleOld]);

      const onlyUnknown = await read(pairsSql({ kinds: ["unknown"] }));
      expect(onlyUnknown.map((row) => row.pair_id)).toEqual([pHigh]);

      expect((await run(pairsSql({ confidence: ["bogus"] }))).code).toBe(
        "22023",
      );
      expect((await run(pairsSql({ kinds: ["household"] }))).code).toBe(
        "22023",
      );
      expect((await run(pairsSql({ afterRank: 1 }))).code).toBe("22023");
      expect((await run(pairsSql({ limit: 0 }))).code).toBe("22023");
    }));

  it("pages a donor family from either end of a redirect, on either side, with kind filters", () =>
    setup(async () => {
      const old = await createDonor(db);
      const current = await createDonor(db);
      const incoming = await createDonor(db, { kind: "org" });
      const other = await createDonor(db);
      const unrelated = await createDonor(db);

      await db.query(
        "insert into public.donor_merge_redirects (tenant_id,merged_donor_id,surviving_donor_id) values ($1,$2,$3)",
        [tenant, old.donorId, current.donorId],
      );

      const first = await createPair(db, {
        existingDonorId: old.donorId,
        incomingDonorId: incoming.donorId,
        createdAt: "2026-12-21T00:00:00.000002Z",
      });

      const second = await createPair(db, {
        existingDonorId: other.donorId,
        incomingDonorId: current.donorId,
        createdAt: "2026-12-21T00:00:00.000001Z",
      });

      const ids = async (donorId: string, kinds: string[] | null = null) =>
        (await read(pairsSql({ donorId, kinds }))).map((row) => row.pair_id);

      await expect(ids(incoming.donorId)).resolves.toEqual([first]);
      await expect(ids(unrelated.donorId)).resolves.toEqual([]);

      for (const donorId of [old.donorId, current.donorId]) {
        await expect(ids(donorId, ["org"])).resolves.toEqual([first]);

        const page =
          await read(`select pair_id,confidence_rank,found_at::text as stamp
          from (${pairsSql({ donorId, limit: 1 })}) scoped`);

        expect(page.map((row) => row.pair_id)).toEqual([first, second]);

        const cursor = z
          .object({
            pair_id: z.uuid(),
            confidence_rank: z.number(),
            stamp: z.string(),
          })
          .parse(page[0]);

        const next = await read(
          pairsSql({
            donorId,
            limit: 1,
            afterRank: cursor.confidence_rank,
            afterCreatedAt: cursor.stamp,
            afterId: cursor.pair_id,
          }),
        );

        expect(next.map((row) => row.pair_id)).toEqual([second]);
      }
    }));

  it("checks the surviving kind for a legacy redirect with a different original kind", () =>
    setup(async () => {
      const original = await createDonor(db);
      const current = await createDonor(db, { kind: "org" });
      const other = await createDonor(db);

      await db.query("set local session_replication_role = replica");
      await db.query(
        "insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id) values ($1,$2,$3)",
        [tenant, original.donorId, current.donorId],
      );
      await db.query("set local session_replication_role = origin");

      const pair = await createPair(db, {
        existingDonorId: other.donorId,
        incomingDonorId: original.donorId,
      });

      for (const donorId of [null, original.donorId]) {
        await expect(
          read(pairsSql({ donorId, kinds: ["org"] })),
        ).resolves.toMatchObject([
          {
            pair_id: pair,
            right_donor_id: current.donorId,
            right_party_kind: "org",
          },
        ]);
        await expect(
          read(pairsSql({ donorId, kinds: ["unknown"] })),
        ).resolves.toEqual([]);
      }
    }));

  it("uses the party list names on both sides even when the party name is blank", () =>
    setup(async () => {
      const left = await createDonor(db, { name: "Donor A" });
      const right = await createDonor(db, { name: "Donor B" });

      await db.query(
        "update public.parties set display_name=case when id=$1 then '   ' else 'Party B' end where id in ($1,$2)",
        [left.partyId, right.partyId],
      );

      const pair = await createPair(db, {
        existingDonorId: left.donorId,
        incomingDonorId: right.donorId,
      });

      const names =
        await read(`select display_name from public.crm_party_rows('${tenant}')
        where party_id in ('${left.partyId}','${right.partyId}') order by party_id='${left.partyId}' desc`);

      expect(names).toEqual([
        { display_name: "Name not set" },
        { display_name: "Party B" },
      ]);

      const expected = [
        { a: names[0]?.display_name, b: names[1]?.display_name },
      ];

      for (const donorId of [null, left.donorId]) {
        await expect(
          read(
            `select left_display_name as a, right_display_name as b from (${pairsSql({ donorId })}) scoped`,
          ),
        ).resolves.toEqual(expected);
      }

      await expect(
        read(
          `select pair #>> '{left,display_name}' as a, pair #>> '{right,display_name}' as b from (${pairSql(pair)}) compared`,
        ),
      ).resolves.toEqual(expected);
    }));

  it("returns surviving records, unknown-kind flags, relationship counts from crm_relationship_list, and giving figures only with contributions.view_detail", () =>
    setup(async () => {
      const oldLeft = await createDonor(db, {
        name: "Merged Left",
        kind: "person",
      });

      const survLeft = await createDonor(db, {
        name: "Jordan Hale",
        kind: "person",
        email: "jordan@example.test",
        phone: "+1-555-0101",
        mobile: "+1-555-0102",
        workPhone: "+1-555-0103",
        address: {
          street: "10 Oak St",
          city: "Austin",
          state: "TX",
          zip: "78701",
        },
        website: "https://hale.example.test",
        kindSource: "staff",
      });

      await db.query(
        "insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id) values ($1, $2, $3)",
        [tenant, oldLeft.donorId, survLeft.donorId],
      );

      await db.query(
        "update public.parties set created_at='2024-02-03T10:00:00Z' where id=$1",
        [survLeft.partyId],
      );
      await db.query(
        "update public.donors set created_at='2025-02-03T10:00:00Z' where id=$1",
        [survLeft.donorId],
      );

      const survRight = await createDonor(db, {
        name: "J. Hale",
        kind: null,
        email: "j.hale@example.test",
        phone: "+1-555-0101",
      });

      const home = await household(db, tenant);
      await db.query(
        "update public.parties set display_name = 'Hale Household' where tenant_id = $1 and id = $2",
        [tenant, home],
      );
      await db.query(
        "insert into public.household_members (tenant_id, household_id, member_party_id, role) values ($1, $2, $3, 'child')",
        [tenant, home, survLeft.partyId],
      );

      const protectedRelative = await party(db, "person", tenant);
      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual', public_alias = 'Hidden Kin' where tenant_id = $1 and id = $2",
        [tenant, protectedRelative],
      );
      await db.query(
        `insert into public.crm_relationships (tenant_id, from_party_id, to_party_id, relationship_type_id, relationship_role, staff_from)
         select tenant_id, $2, $3, id, 'sibling', false from public.crm_relationship_types where tenant_id = $1 and key = 'family'`,
        [tenant, survLeft.partyId, protectedRelative],
      );

      const visibleFriend = await party(db, "person", tenant);
      await db.query(
        `insert into public.crm_relationships (tenant_id, from_party_id, to_party_id, relationship_type_id, relationship_role, staff_from)
         select tenant_id, $2, $3, id, 'sibling', false from public.crm_relationship_types where tenant_id = $1 and key = 'family'`,
        [tenant, survLeft.partyId, visibleFriend],
      );

      const linkedUserId = randomUUID();
      await db.query("insert into auth.users (id) values ($1)", [linkedUserId]);
      await db.query(
        "insert into public.account_links (tenant_id, party_id, user_id, linked_via) values ($1, $2, $3, 'account_claim')",
        [tenant, survLeft.partyId, linkedUserId],
      );

      const lastGiftOn = daysAgo(40);
      await db.query(
        `insert into public.donations (tenant_id, id, donor_id, missionary_id, amount, currency, status, intake_format, gift_date)
         values ($1, $2, $3, $4, 5000, 'usd', 'completed', 'legacy_header', $6),
                ($1, $5, $3, $4, 2500, 'cad', 'completed', 'legacy_header', $7)`,
        [
          tenant,
          randomUUID(),
          survLeft.donorId,
          id.otherWorkerRecord,
          randomUUID(),
          daysAgo(80),
          lastGiftOn,
        ],
      );

      const pairId = await createPair(db, {
        existingDonorId: oldLeft.donorId,
        incomingDonorId: survRight.donorId,
        confidence: "possible",
        signals: ["people_search", "same_phone", "similar_name"],
      });

      const [withGivingRow] = await read(pairSql(pairId), "administrator");

      const withGiving = z
        .object({
          pair_id: z.string(),
          confidence: z.string(),
          can_read_giving: z.boolean(),
          left: z.object({
            donor_id: z.string(),
            party_id: z.string(),
            display_name: z.string(),
            party_kind: z.string().nullable(),
            kind_unknown: z.boolean(),
            email: z.string().nullable(),
            phone: z.string().nullable(),
            created_at: z.string(),
            mobile: z.string().nullable(),
            work_phone: z.string().nullable(),
            website: z.string().nullable(),
            household: z
              .object({ party_id: z.string(), name: z.string() })
              .nullable(),
            current_relationships_count: z.number(),
            current_relationships_more: z.boolean(),
            has_login: z.boolean(),
            origin: z.string().nullable(),
            giving: z
              .strictObject({
                totals_by_currency: z.array(
                  z.object({
                    currency: z.string().nullable(),
                    lifetime_cents: z.number(),
                  }),
                ),
                last_gift_on: z.string().nullable(),
              })
              .nullable(),
          }),
          right: z.object({
            donor_id: z.string(),
            party_id: z.string(),
            party_kind: z.string().nullable(),
            kind_unknown: z.boolean(),
            current_relationships_count: z.number(),
            has_login: z.boolean(),
            giving: z.unknown().nullable(),
          }),
        })
        .parse(withGivingRow?.pair);

      expect(withGiving.can_read_giving).toBe(true);
      expect(withGiving.left.donor_id).toBe(survLeft.donorId);
      expect(withGiving.left.party_id).toBe(survLeft.partyId);
      expect(withGiving.left.display_name).toBe("Jordan Hale");
      expect(withGiving.left.mobile).toBe("+1-555-0102");
      expect(withGiving.left.work_phone).toBe("+1-555-0103");
      expect(new Date(withGiving.left.created_at).toISOString()).toBe(
        "2024-02-03T10:00:00.000Z",
      );
      expect(withGiving.left.kind_unknown).toBe(false);
      expect(withGiving.left.household).toEqual({
        party_id: home,
        name: "Hale Household",
      });
      expect(withGiving.left.current_relationships_count).toBe(3);
      expect(withGiving.left.current_relationships_more).toBe(false);
      expect(withGiving.left.has_login).toBe(true);
      expect(withGiving.left.origin).toBeNull();
      expect(withGiving.left.giving).toEqual({
        totals_by_currency: [
          { currency: "cad", lifetime_cents: 2500 },
          { currency: "usd", lifetime_cents: 5000 },
        ],
        last_gift_on: lastGiftOn,
      });
      expect(withGiving.right.kind_unknown).toBe(true);
      expect(withGiving.right.party_kind).toBeNull();
      expect(withGiving.right.has_login).toBe(false);

      await limitToCrm(db);

      const givingReads = async () =>
        (
          await db.query<{ relname: string; reads: string }>(
            `select relname, (seq_tup_read + idx_tup_fetch)::text as reads
               from pg_stat_xact_user_tables
              where relname in ('donations', 'posted_gifts', 'donor_pledges', 'recurring_groups')
              order by relname`,
          )
        ).rows;

      const before = await givingReads();
      const [withoutGivingRow] = await read(pairSql(pairId), "care");

      const withoutGiving = z
        .object({
          can_read_giving: z.boolean(),
          left: z.object({
            current_relationships_count: z.number(),
            giving: z.null(),
          }),
          right: z.object({
            giving: z.null(),
          }),
        })
        .parse(withoutGivingRow?.pair);

      expect(withoutGiving.can_read_giving).toBe(false);
      expect(withoutGiving.left.giving).toBeNull();
      expect(withoutGiving.right.giving).toBeNull();
      expect(withoutGiving.left.current_relationships_count).toBe(2);
      await expect(givingReads()).resolves.toEqual(before);
    }));

  it.each(["protected", "ended"])(
    "omits a %s household from the comparison",
    (state) =>
      setup(async () => {
        const left = await createDonor(db);
        const right = await createDonor(db);
        const home = await household(db, tenant);

        if (state === "protected") {
          await db.query(
            "update public.parties set security_level = 'restricted', security_level_source = 'manual', public_alias = 'Hidden household' where tenant_id = $1 and id = $2",
            [tenant, home],
          );
        }

        await db.query(
          `insert into public.household_members (tenant_id, household_id, member_party_id, role, started_at, ended_at)
         values ($1, $2, $3, 'child', now() - interval '2 days', case when $4 then now() - interval '1 day' end)`,
          [tenant, home, left.partyId, state === "ended"],
        );

        const pair = await createPair(db, {
          existingDonorId: left.donorId,
          incomingDonorId: right.donorId,
        });

        await expect(read(pairSql(pair))).resolves.toMatchObject([
          { pair: { left: { donor_id: left.donorId, household: null } } },
        ]);
      }),
  );

  it("reports Last changed from whichever of the party and donor was updated last", () =>
    setup(async () => {
      const left = await createDonor(db);
      const right = await createDonor(db);

      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.parties set updated_at = '2026-03-01' where tenant_id = $1 and id in ($2, $3)",
        [tenant, left.partyId, right.partyId],
      );
      await db.query(
        "update public.donors set updated_at = case when id = $2 then timestamptz '2026-02-01' else timestamptz '2026-04-01' end where tenant_id = $1 and id in ($2, $3)",
        [tenant, left.donorId, right.donorId],
      );
      await db.query("set local session_replication_role = origin");

      const pair = await createPair(db, {
        existingDonorId: left.donorId,
        incomingDonorId: right.donorId,
      });

      await expect(
        read(`select (pair #>> '{left,updated_at}')::timestamptz = timestamptz '2026-03-01' as party_latest,
                     (pair #>> '{right,updated_at}')::timestamptz = timestamptz '2026-04-01' as donor_latest
                from (${pairSql(pair)}) compared`),
      ).resolves.toEqual([{ party_latest: true, donor_latest: true }]);
    }));

  it("reports only settled totals and the last gift even beyond the history limit", () =>
    setup(async () => {
      const failed = await createDonor(db);
      const mixed = await createDonor(db);

      const pairId = await createPair(db, {
        existingDonorId: failed.donorId,
        incomingDonorId: mixed.donorId,
      });

      await db.query(
        `insert into public.donations (tenant_id, donor_id, amount, currency, status, intake_format, gift_date)
         values ($1, $2, 5000, 'usd', 'failed', 'legacy_header', '2026-01-01'),
                ($1, $3, 2000, 'usd', 'completed', 'legacy_header', '2026-01-03'),
                ($1, $3, 3000, 'usd', 'pending', 'legacy_header', '2026-01-04')`,
        [tenant, failed.donorId, mixed.donorId],
      );

      const giving = () =>
        read(`select pair->'left'->'giving' as failed, pair->'right'->'giving' as mixed
              from (${pairSql(pairId)}) compared`);

      const empty = { totals_by_currency: [], last_gift_on: null };
      await expect(giving()).resolves.toEqual([
        {
          failed: empty,
          mixed: {
            totals_by_currency: [{ currency: "usd", lifetime_cents: 2000 }],
            last_gift_on: "2026-01-03",
          },
        },
      ]);

      await db.query(
        `insert into public.donations (tenant_id, donor_id, amount, currency, status, intake_format, gift_date)
         select $1, $2, 100, 'usd', 'completed', 'legacy_header', date '2026-02-01' + n
         from generate_series(0, 99) as n`,
        [tenant, mixed.donorId],
      );

      await expect(giving()).resolves.toEqual([
        {
          failed: empty,
          mixed: {
            totals_by_currency: [{ currency: "usd", lifetime_cents: 12_000 }],
            last_gift_on: "2026-05-11",
          },
        },
      ]);
    }));

  it("caps current relationship count at 100+ via crm_relationship_list", () =>
    setup(async () => {
      const left = await createDonor(db, { name: "Many Links" });
      const right = await createDonor(db, { name: "Few Links" });

      const pairId = await createPair(db, {
        existingDonorId: left.donorId,
        incomingDonorId: right.donorId,
      });

      await db.query(
        `with targets as (
           insert into public.parties (tenant_id, display_name, party_kind, party_kind_source)
           select $1, 'Link ' || g, 'person', 'staff' from generate_series(1, 102) g
           returning id
         )
         insert into public.crm_relationships (tenant_id, from_party_id, to_party_id, relationship_type_id, relationship_role, staff_from)
         select $1, $2, t.id, rt.id, 'sibling', false
           from targets t
           join public.crm_relationship_types rt on rt.tenant_id = $1 and rt.key = 'family'`,
        [tenant, left.partyId],
      );

      const [row] = await read(pairSql(pairId), "administrator");

      const parsed = z
        .object({
          left: z.object({
            current_relationships_count: z.number(),
            current_relationships_more: z.boolean(),
          }),
          right: z.object({
            current_relationships_count: z.number(),
            current_relationships_more: z.boolean(),
          }),
        })
        .parse(row?.pair);

      expect(parsed.left).toEqual({
        current_relationships_count: 100,
        current_relationships_more: true,
      });
      expect(parsed.right).toEqual({
        current_relationships_count: 0,
        current_relationships_more: false,
      });
    }));

  it("leaves every people table row count and xmin unchanged when listing or opening a pair", () =>
    setup(async () => {
      const left = await createDonor(db, { name: "Read Only Left" });
      const right = await createDonor(db, { name: "Read Only Right" });

      const pairId = await createPair(db, {
        existingDonorId: left.donorId,
        incomingDonorId: right.donorId,
      });

      const tables = [
        "parties",
        "donors",
        "households",
        "household_members",
        "org_profiles",
        "org_contacts",
        "donor_merge_candidates",
        "donor_merge_redirects",
        "crm_relationships",
        "crm_audit_events",
      ];

      const snapshot = async () => {
        const result: Record<string, { n: number; xmins: string } | undefined> =
          {};

        for (const table of tables) {
          const { rows } = await db.query<{ n: number; xmins: string }>(
            `select count(*)::int as n, coalesce(string_agg(xmin::text, ',' order by ctid), '') as xmins from public.${table}`,
          );

          result[table] = rows[0];
        }

        return result;
      };

      const before = await snapshot();
      await read(pairsSql(), "administrator");
      await read(pairSql(pairId), "administrator");
      await expect(snapshot()).resolves.toEqual(before);
    }));

  it("sets exact function owners, search paths, grants, and authenticated-only restrictive policy", () =>
    setup(async () => {
      const { rows } = await db.query(
        `select n.nspname || '.' || p.proname as name,
                p.prosecdef,
                p.provolatile,
                pg_get_userbyid(p.proowner) as owner,
                p.proconfig @> array['search_path=""'] as pinned,
                array(
                  select r from unnest(array['public','anon','authenticated','service_role','tenant_guard']) r
                   where has_function_privilege(r, p.oid, 'execute')
                ) as roles
           from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where (n.nspname = 'private' and p.proname in ('crm_person_state', 'crm_person_state_for_party', 'crm_visible_duplicate_pair'))
             or (n.nspname = 'public' and p.proname in ('crm_duplicate_pair_visible', 'crm_duplicate_pairs', 'crm_duplicate_pair'))
          order by 1`,
      );

      expect(rows).toEqual([
        {
          name: "private.crm_person_state",
          prosecdef: true,
          provolatile: "s",
          owner: "postgres",
          pinned: true,
          roles: ["tenant_guard"],
        },
        {
          name: "private.crm_person_state_for_party",
          prosecdef: false,
          provolatile: "s",
          owner: "postgres",
          pinned: true,
          roles: [],
        },
        {
          name: "private.crm_visible_duplicate_pair",
          prosecdef: false,
          provolatile: "s",
          owner: "postgres",
          pinned: true,
          roles: [],
        },
        {
          name: "public.crm_duplicate_pair",
          prosecdef: true,
          provolatile: "s",
          owner: "postgres",
          pinned: true,
          roles: ["authenticated"],
        },
        {
          name: "public.crm_duplicate_pair_visible",
          prosecdef: true,
          provolatile: "s",
          owner: "postgres",
          pinned: true,
          roles: ["authenticated"],
        },
        {
          name: "public.crm_duplicate_pairs",
          prosecdef: true,
          provolatile: "s",
          owner: "postgres",
          pinned: true,
          roles: ["authenticated"],
        },
      ]);

      const policies = await db.query(
        `select polname, polpermissive, polcmd,
                array(select rolname::text from pg_roles where oid = any(polroles) order by 1) as roles
           from pg_policy
          where polrelid = 'public.donor_merge_candidates'::regclass
          order by polname`,
      );

      expect(policies.rows).toEqual(
        expect.arrayContaining([
          {
            polname: "crm_duplicate_pairs_visible_only",
            polpermissive: false,
            polcmd: "r",
            roles: ["authenticated"],
          },
          {
            polname: "tenant_guard_isolation",
            polpermissive: true,
            polcmd: "*",
            roles: ["tenant_guard"],
          },
        ]),
      );
    }));
});
