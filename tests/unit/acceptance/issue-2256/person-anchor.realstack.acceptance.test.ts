import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  readBoolean,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { fixtureSessionId } from "../shared/provider-session";
import { UNADMITTED_TABLE_GRANTS_SQL } from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import {
  CONSTRAINTS,
  EXCEPTIONS,
  READER_FUNCTIONS,
  READER_POLICIES,
  read,
} from "./harness";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const POINTER = "see docs/security/identity-person-anchor.md and #2267";

const RETIRED =
  "D-18, AL-2678 (WP5 part 1, plan lines 988 and 1011): the empty persons scaffold of #2256 is dropped and public.parties with donors.party_id and missionaries.party_id takes its place, so each assertion on persons now proves its absence and the same property of the Party that replaces it";

const NOT_A_TENANT_READER = new Set([
  "donor_party_for_insert true",
  "donor_annual_activity true",
  "accept_worker_invitation true",
  "posts_review_on_write true",
  "require_mail_source true",
  "withheld_folded_names_for_parties true",
  "worker_known_names true",
  "withdraw_site_releases_for_parties true",
  "set_donor_avatar true",
  "attach_backfilled_donor_avatar true",
  "support_member_names true",
  "posted_gift_change_history true",
  "derive_eve_run_summary_tenant true",
  "donor_own_donations true",
  "update_donor_portal_profile true",
  "update_own_profile true",
  "record_mail_communication true",
  "crm_duplicate_donors true",
  "crm_note_author_names false",
  "transfer_donor_rights true",
  "tenant_support_access true",
]);

function profilesTenantIdReads(source: string): string[] {
  const names = new Set(["profiles"]);

  for (const match of source.matchAll(
    /(?<![\w$])"?profiles"?\s+(?:AS\s+)?"?(\w+)/gi,
  )) {
    const alias = match[1];

    if (alias === undefined) {
      throw new Error("Missing profiles alias");
    }

    names.add(alias.toLowerCase());
  }

  return [...names]
    .filter((name) =>
      new RegExp(`(?<![\\w$])"?${name}"?\\s*\\.\\s*"?tenant_id\\b`, "i").test(
        source,
      ),
    )
    .sort();
}

test("6: the profiles.tenant_id probe finds a read through the bare table name or any alias, the table name quoted or not", () => {
  expect(
    profilesTenantIdReads(
      "SELECT x.tenant_id FROM public.profiles AS x WHERE x.id = $1",
    ),
  ).toEqual(["x"]);
  expect(
    profilesTenantIdReads(
      'SELECT p.tenant_id FROM public."profiles" AS p WHERE p.id = $1',
    ),
  ).toEqual(["p"]);
  expect(
    profilesTenantIdReads(
      'SELECT 1 FROM "profiles" p JOIN m ON m.tenant_id = p.tenant_id',
    ),
  ).toEqual(["p"]);
  expect(
    profilesTenantIdReads(
      "SELECT 1 FROM public.profiles\n  q JOIN m ON m.tenant_id = q.tenant_id",
    ),
  ).toEqual(["q"]);
  expect(
    profilesTenantIdReads("SELECT public.profiles.tenant_id FROM profiles"),
  ).toEqual(["profiles"]);
  expect(
    profilesTenantIdReads(
      "SELECT prof.full_name FROM public.profiles AS prof JOIN m ON m.tenant_id = $1",
    ),
  ).toEqual([]);
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "OQ9: the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("#2256 person anchor on the real stack", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = () => randomUUID();
  const [A, B, PA, PB, MA] = [id(), id(), id(), id(), id()];
  const [DA1, DA2, DB] = [id(), id(), id()];
  const U = { staffA: id(), staffA_off: id(), staffB: id(), u: id() };

  const rows = async (sql: string, p: unknown[] = []) =>
    readRows((await db.query(sql, p)).rows);

  const one = async (sql: string, p: unknown[] = []) =>
    Object.values((await rows(sql, p))[0] ?? {})[0];

  async function run(
    sql: string,
    p: unknown[] = [],
    role = "",
    sub = "",
    tenant = "",
  ) {
    await db.query("SAVEPOINT s");

    try {
      if (role) {
        const sessionId = await fixtureSessionId(db, role, sub);
        await db.query(`SET LOCAL ROLE ${role}`);
        await db.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)",
          [
            sub,
            JSON.stringify({ session_id: sessionId, sub: sub || null, role }),
            tenant ? JSON.stringify({ "x-asym-tenant": tenant }) : "",
          ],
        );
      }

      const r = await db.query(sql, p);

      return { rows: readRows(r.rows), code: undefined, constraint: "" };
    } catch (error) {
      if (!isRecord(error) || error.code === undefined) {
        throw error;
      }

      return {
        rows: [],
        code: readText(error.code),
        constraint: error.constraint ?? "",
      };
    } finally {
      await db.query("ROLLBACK TO SAVEPOINT s");
    }
  }

  const fails = async (sql: string, p: unknown[] = []) =>
    (await run(sql, p)).code;

  const as = (who: keyof typeof U, sql: string, p: unknown[] = []) =>
    run(sql, p, "authenticated", U[who], who === "staffB" ? B : A);

  const partyIds = async (who: keyof typeof U) =>
    (
      await as(
        who,
        "SELECT id FROM public.parties WHERE id = ANY($1::uuid[]) ORDER BY id",
        [[PA, PB]],
      )
    ).rows.map(readRowId);

  async function fixture() {
    await db.query(
      `INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'acc2256 a', 'acc2256-a-' || $1::text), ($2::uuid, 'acc2256 b', 'acc2256-b-' || $2::text)`,
      [A, B],
    );
    await db.query("INSERT INTO auth.users (id) SELECT unnest($1::uuid[])", [
      Object.values(U),
    ]);
    await db.query(
      "DELETE FROM authz.memberships WHERE user_id = ANY($1::uuid[])",
      [Object.values(U)],
    );
    await db.query(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active) VALUES
       ($1, $4, 'staff', 'finance', true), ($2, $4, 'staff', 'finance', false), ($3, $5, 'staff', 'finance', true)`,
      [U.staffA, U.staffA_off, U.staffB, A, B],
    );
    await db.query(
      "INSERT INTO public.parties (tenant_id, id, display_name) VALUES ($1, $2, 'Party A'), ($3, $4, 'Party B')",
      [A, PA, B, PB],
    );
    await db.query(
      "WITH entity AS (INSERT INTO public.legal_entities(tenant_id,name,country_code,currency,legal_name) VALUES ($2,'Fixture','US','usd','Fixture') RETURNING id) INSERT INTO public.missionaries (id, tenant_id, legal_entity_id, party_id) SELECT $1, $2, id, $3 FROM entity",
      [MA, A, PA],
    );
    await db.query(
      "INSERT INTO public.donors (id, tenant_id, party_id) VALUES ($1, $3, public.donor_party_for_insert($3, null, null, null)), ($2, $3, public.donor_party_for_insert($3, null, null, null)), ($4, $5, public.donor_party_for_insert($5, null, null, null))",
      [DA1, DA2, A, DB, B],
    );
  }

  const tx = async (fn: () => Promise<void>) => {
    await db.query("BEGIN");

    try {
      await fixture();
      await fn();
    } finally {
      await db.query("ROLLBACK");
    }
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it(`1/16: after migrate + seed, no persons table and no person_id column remain; every missionary names its Party and every donor with a tenant names one (${RETIRED})`, async () => {
    await expect(
      one("SELECT to_regclass('public.persons')"),
    ).resolves.toBeNull();
    await expect(
      one(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'person_id'",
      ),
    ).resolves.toBe("0");
    await expect(
      one(
        "SELECT (SELECT count(*) FROM public.missionaries WHERE party_id IS NULL) + (SELECT count(*) FROM public.donors WHERE tenant_id IS NOT NULL AND party_id IS NULL)",
      ),
    ).resolves.toBe("0");
  });

  it("1: AL-570 adds a unique key for kind-matched references to the persons anchor's keys: primary key id, UNIQUE (tenant_id, id), a tenant key that restricts deletion, RLS enabled + forced", async () => {
    expect(
      (
        await rows(
          `SELECT conname, pg_get_constraintdef(oid) d FROM pg_constraint WHERE conrelid = 'public.parties'::regclass AND contype IN ('p', 'u', 'f') ORDER BY conname`,
        )
      )
        .map((r) => readText(r.d))
        .sort(),
    ).toEqual(
      [
        "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT",
        "FOREIGN KEY (tenant_id, merged_into_party_id, party_kind) REFERENCES parties(tenant_id, id, party_kind)",
        "PRIMARY KEY (id)",
        "UNIQUE (tenant_id, id)",
        "UNIQUE (tenant_id, id, party_kind)",
      ].sort(),
    );
    await expect(
      one(
        "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.parties'::regclass",
      ),
    ).resolves.toBe(true);
  });

  it("keeps party references from attaching to withdrawn imports, including the survivor", async () => {
    await expect(
      rows(
        `select t.tgrelid::regclass::text || '.' || a.attname as reference
       from pg_trigger t join pg_attribute a on a.attrelid=t.tgrelid and a.attnum::text=t.tgattr::text
       where t.tgfoid='private.import_person_touch()'::regprocedure and t.tgenabled='O' and t.tgtype=29
         and t.tgname='import_person_touch_' || a.attname
         and t.tgargs=convert_to('party','UTF8') || decode('00','hex') || convert_to(a.attname::text,'UTF8')
           || decode('00','hex') || convert_to('refuse','UTF8') || decode('00','hex')
       order by 1`,
      ),
    ).resolves.toEqual(
      [
        "account_links.party_id",
        "authz.identity_access_grants.party_id",
        "crm_relationships.from_party_id",
        "crm_relationships.to_party_id",
        "household_members.member_party_id",
        "households.head_party_id",
        "households.id",
        "membership_invitations.party_id",
        "org_contacts.contact_party_id",
        "org_contacts.org_party_id",
        "parties.merged_into_party_id",
        "private.country_risk_reviews.party_id",
        "private.expense_claims.claimant_party_id",
        "private.field_support_participants.party_id",
        "private.worker_countries.party_id",
        "private.worker_lowering_consents.party_id",
      ].map((reference) => ({ reference })),
    );
  });

  it("2: staff see only their tenant's parties; inactive staff and non-members see 0", () =>
    tx(async () => {
      await expect(partyIds("staffA")).resolves.toEqual([PA]);
      await expect(partyIds("staffB")).resolves.toEqual([PB]);
      await expect(partyIds("staffA_off")).resolves.toEqual([]);
      await expect(partyIds("u")).resolves.toEqual([]);
    }));

  it("2: staff INSERT/UPDATE/DELETE on parties fail with 42501", () =>
    tx(async () => {
      for (const sql of [
        `INSERT INTO public.parties (tenant_id, display_name) VALUES ('${A}', 'x')`,
        `UPDATE public.parties SET display_name = 'x' WHERE id = '${PA}'`,
        `DELETE FROM public.parties WHERE id = '${PA}'`,
      ]) {
        expect((await as("staffA", sql)).code, sql).toBe("42501");
      }
    }));

  it("2: anon has no privilege and SELECT fails 42501; authenticated SELECT only; exactly one signed-in policy; not published", () =>
    tx(async () => {
      expect((await run("SELECT 1 FROM public.parties", [], "anon")).code).toBe(
        "42501",
      );
      await expect(
        one(
          `SELECT string_agg(r || ':' || p, ',' ORDER BY r, p) FROM unnest(array['anon', 'authenticated']) r,
            unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
           WHERE has_table_privilege(r, 'public.parties', p)`,
        ),
      ).resolves.toBe("authenticated:SELECT");
      await expect(
        one(
          "SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'parties' AND 'authenticated' = ANY(roles)",
        ),
      ).resolves.toBe("1");
      await expect(
        one(
          "SELECT count(*) FROM pg_publication_tables WHERE schemaname = 'public' AND tablename = 'parties'",
        ),
      ).resolves.toBe("0");
    }));

  it("3: after a hosted-style GRANT ALL to anon/authenticated/PUBLIC, the catalog gate names every widened grant on parties", () =>
    tx(async () => {
      await db.query(
        "GRANT ALL ON TABLE public.parties TO anon, authenticated, PUBLIC",
      );

      const widened = (await rows(UNADMITTED_TABLE_GRANTS_SQL)).filter(
        (r) => r.relation === "parties",
      );

      expect(new Set(widened.map((r) => r.grantee))).toEqual(
        new Set(["PUBLIC", "anon", "authenticated"]),
      );
    }));

  it("4/5: the Party keys are same-tenant only; a missionary names exactly one Party; a donor naming a Party carries a tenant", () =>
    tx(async () => {
      await expect(
        one(
          "SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'missionaries' AND column_name = 'party_id'",
        ),
      ).resolves.toBe("NO");
      await expect(
        fails("UPDATE public.missionaries SET party_id = $1 WHERE id = $2", [
          PB,
          MA,
        ]),
      ).resolves.toBe("23503");
      await expect(
        fails("UPDATE public.donors SET party_id = $1 WHERE id = $2", [
          PB,
          DA1,
        ]),
      ).resolves.toBe("23503");
      await expect(
        fails(
          "UPDATE public.donors SET tenant_id = NULL, party_id = $1 WHERE id = $2",
          [PA, DA1],
        ),
      ).resolves.toBe("23514");
      await expect(
        fails(
          "WITH entity AS (SELECT id FROM public.legal_entities WHERE tenant_id = $1 LIMIT 1) INSERT INTO public.missionaries (tenant_id, legal_entity_id) SELECT $1, id FROM entity",
          [A],
        ),
      ).resolves.toBe("23502");
      await expect(
        one(
          "SELECT count(*) FROM pg_constraint WHERE conname = ANY($1::text[])",
          [CONSTRAINTS],
        ),
      ).resolves.toBe("0");
    }));

  it("4: no donors.person_id; donors.party_id is the donor's Party key", () =>
    tx(async () => {
      expect(
        (
          await rows(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'donors' AND column_name IN ('person_id', 'party_id', 'party_type') ORDER BY 1",
          )
        ).map((r) => r.column_name),
      ).toEqual(["party_id"]);
    }));

  it("5: a referenced Party can't be deleted (23503); an unreferenced one can", () =>
    tx(async () => {
      await expect(
        fails("DELETE FROM public.parties WHERE id = $1", [PA]),
      ).resolves.toBe("23503");
      await expect(
        fails("DELETE FROM public.parties WHERE id = $1", [PB]),
      ).resolves.toBeUndefined();
    }));

  it(`6: profiles.tenant_id is a nullable uuid FK -> tenants(id); the reader set equals §1.3 (${POINTER}; D-18, AL-2678 WP5 rest: the Party writer names profiles and tenant_id but reads only a profile's display_name and full_name by id, never profiles.tenant_id, so it is no reader, as the temporary fill trigger is not; D-18, AL-2678 WP5 rest part B: private.accept_worker_invitation checks that a profile row exists by its id and never reads profiles.tenant_id, so it is no reader either; AL-2680: the posts review trigger reads only a profile's user_id by id, so it is no reader either; AL-2680 WP7 PR 3: private.withheld_folded_names_for_parties reads only profile names by id or account_links.user_id, never profiles.tenant_id, so it is no reader either)`, () =>
    tx(async () => {
      await expect(
        one(
          `SELECT data_type || ' ' || is_nullable || ' ' || (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.profiles'::regclass
           AND pg_get_constraintdef(oid) = 'FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT') FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'tenant_id'`,
        ),
      ).resolves.toBe("uuid YES 1");

      const pols = (
        await rows(
          "SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies",
        )
      ).filter((p) => {
        const expr = `${readText(p.qual ?? "")} ${readText(p.with_check ?? "")}`;

        if (p.tablename === "profiles" && /\btenant_id\b/.test(expr)) {
          return true;
        }

        if (/\bprofiles\.tenant_id\b/.test(expr)) {
          return true;
        }

        return [...expr.matchAll(/\bprofiles\s+(?:AS\s+)?(\w+)/gi)].some((m) =>
          new RegExp(`\\b${m[1]}\\.tenant_id\\b`).test(expr),
        );
      });

      expect(
        pols
          .map(
            (p) =>
              `${readText(p.schemaname)}.${readText(p.tablename)} ${readText(p.policyname)}`,
          )
          .sort(),
        `policy readers of profiles.tenant_id changed; ${POINTER}`,
      ).toEqual(READER_POLICIES.filter(() => false));

      const fns = await rows(
        `SELECT CASE WHEN p.proname = 'tenant_member_directory'
          THEN p.proname || '(' || oidvectortypes(p.proargtypes) || ')'
          ELSE p.proname END AS proname, p.prosecdef,
          n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS signature,
          p.prosrc
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'authz', 'private') AND p.prosrc ~* '\\mprofiles\\M' AND p.prosrc ~ '\\mtenant_id\\M'`,
      );

      const receiptLookups = new Map([
        ["private.donor_mail_key(uuid, uuid)", false],
        ["private.receipt_has_mailbox(uuid, uuid)", false],
        ["public.staff_receipt_delivery_states(uuid[], boolean)", true],
      ]);

      for (const [signature, definer] of receiptLookups) {
        const [lookup] = await rows(
          "SELECT prosecdef, prosrc FROM pg_proc WHERE oid = $1::regprocedure",
          [signature],
        );

        expect(lookup?.prosecdef, signature).toBe(definer);
        const source = String(lookup?.prosrc);

        expect(source, signature).toMatch(
          /private\.login_current_email\((?:link\.profile_id|a\.user_id)\)/,
        );
        expect(source, signature).not.toMatch(/\bprofiles\b/);
        expect(source, signature).toMatch(
          /\(a\.tenant_id,\s*a\.party_id\)\s*=\s*\(d\.tenant_id,\s*d\.party_id\)/,
        );
      }

      expect(
        fns
          .map((f) => `${readText(f.proname)} ${readBoolean(f.prosecdef)}`)
          .filter((f) => !NOT_A_TENANT_READER.has(f))
          .sort(),
        `function readers of profiles.tenant_id changed; ${POINTER}`,
      ).toEqual(
        Object.entries(READER_FUNCTIONS)
          .flatMap(([name, definer]) =>
            name === "tenant_member_directory"
              ? [`${name}(uuid) ${definer}`, `${name}(uuid, uuid[]) ${definer}`]
              : [`${name} ${definer}`],
          )
          .sort(),
      );
      await expect(
        one(
          "SELECT to_regprocedure('public.donors_fill_party_after_insert_temp()')",
        ),
      ).resolves.toBeNull();

      const annualActivitySrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'public.donor_annual_activity(integer)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(annualActivitySrc))).toEqual([]);

      const directorySrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'public.member_care_directory_rows(uuid,uuid,integer)'::regprocedure",
      );

      expect(String(directorySrc)).toMatch(/\bm\.tenant_id\b/);
      expect(profilesTenantIdReads(String(directorySrc))).toEqual([]);

      const withheldNamesSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'private.withheld_folded_names_for_parties(uuid,uuid[])'::regprocedure",
      );

      expect(profilesTenantIdReads(String(withheldNamesSrc))).toEqual([]);

      const withheldNamesAsIfSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'private.withheld_folded_names_as_if(uuid,uuid[],uuid,text,text,boolean)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(withheldNamesAsIfSrc))).toEqual([]);

      const knownNamesSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'private.worker_known_names(uuid,uuid[])'::regprocedure",
      );

      expect(String(knownNamesSrc)).toMatch(/\bJOIN public\.profiles\b/);
      expect(profilesTenantIdReads(String(knownNamesSrc))).toEqual([]);

      const newUserSrc = String(
        await one(
          "SELECT prosrc FROM pg_proc WHERE oid = 'public.handle_new_user()'::regprocedure",
        ),
      );

      expect(newUserSrc).toMatch(/\bINSERT INTO public\.profiles\b/);
      expect(newUserSrc).not.toMatch(/\b(tenant_id|role)\b/);
      expect(profilesTenantIdReads(newUserSrc)).toEqual([]);

      const withdrawReleasesSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(withdrawReleasesSrc))).toEqual([]);

      const setDonorAvatarSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'public.set_donor_avatar(uuid,uuid)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(setDonorAvatarSrc))).toEqual([]);

      const attachBackfilledDonorAvatarSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'public.attach_backfilled_donor_avatar(uuid,uuid,uuid,uuid,text)'::regprocedure",
      );

      expect(
        profilesTenantIdReads(String(attachBackfilledDonorAvatarSrc)),
      ).toEqual([]);

      const supportMemberNamesSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'public.support_member_names(uuid,uuid[])'::regprocedure",
      );

      expect(String(supportMemberNamesSrc)).toMatch(/\bm\.tenant_id\b/);
      expect(profilesTenantIdReads(String(supportMemberNamesSrc))).toEqual([]);

      const giftHistorySrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'private.posted_gift_change_history(uuid,uuid)'::regprocedure",
      );

      expect(String(giftHistorySrc)).toMatch(/\bm\.tenant_id\b/);
      expect(profilesTenantIdReads(String(giftHistorySrc))).toEqual([]);

      const duplicateDonorsSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'private.crm_duplicate_donors(uuid,uuid,uuid[])'::regprocedure",
      );

      expect(String(duplicateDonorsSrc)).toMatch(/\bm\.tenant_id\b/);
      expect(profilesTenantIdReads(String(duplicateDonorsSrc))).toEqual([]);

      const mailSource = await one(
        "SELECT prosrc FROM pg_proc WHERE oid='private.require_mail_source(uuid,uuid,jsonb)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(mailSource))).toEqual([]);

      const noteAuthorNamesSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid='private.crm_note_author_names(uuid,uuid[])'::regprocedure",
      );

      expect(String(noteAuthorNamesSrc)).toContain(
        "private.withheld_login(p_tenant_id, ",
      );
      expect(profilesTenantIdReads(String(noteAuthorNamesSrc))).toEqual([]);

      const withheldLoginSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid='private.withheld_login(uuid,uuid)'::regprocedure",
      );

      expect(String(withheldLoginSrc)).toContain("l.tenant_id = p_tenant_id");
      expect(String(withheldLoginSrc)).toContain("w.tenant_id = p_tenant_id");
      expect(String(withheldLoginSrc)).not.toMatch(/\bprofiles\b/);

      const deriveRunSummaryTenantSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid='private.derive_eve_run_summary_tenant()'::regprocedure",
      );

      expect(String(deriveRunSummaryTenantSrc)).toMatch(/\bm\.tenant_id\b/);
      expect(profilesTenantIdReads(String(deriveRunSummaryTenantSrc))).toEqual(
        [],
      );

      const supportAccessSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid='public.tenant_support_access(uuid)'::regprocedure",
      );

      expect(String(supportAccessSrc)).toMatch(/\bg\.tenant_id\b/);
      expect(profilesTenantIdReads(String(supportAccessSrc))).toEqual([]);
      await db.query("SAVEPOINT t26_drop_profiles_tenant_id");

      try {
        await db.query(
          "ALTER TABLE public.profiles DROP COLUMN tenant_id CASCADE",
        );
        const probeSummaryId = id();
        await db.query(
          `INSERT INTO public.eve_run_summaries
             (id, action, governance_decision, decision_reason, status, initiated_by_profile_id)
           VALUES ($1, 't26.no_profiles_tenant_id', 'allowed', 'governance_allowed', 'completed', $2)`,
          [probeSummaryId, U.staffA],
        );
        await expect(
          one("SELECT tenant_id FROM public.eve_run_summaries WHERE id = $1", [
            probeSummaryId,
          ]),
        ).resolves.toBe(A);
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT t26_drop_profiles_tenant_id");
        await db.query("RELEASE SAVEPOINT t26_drop_profiles_tenant_id");
      }

      const adminDirSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid='public.admin_missionary_directory_rows(integer,integer)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(adminDirSrc))).toEqual([]);

      const commentAuthorsSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid='public.admin_comment_authors(uuid[])'::regprocedure",
      );

      expect(String(commentAuthorsSrc)).toMatch(/\bm\.tenant_id\b/);
      expect(profilesTenantIdReads(String(commentAuthorsSrc))).toEqual([]);

      const careDirSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid='public.member_care_directory_rows(uuid,uuid,integer)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(careDirSrc))).toEqual([]);

      const donorOwnDonationsSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'public.donor_own_donations(integer,integer)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(donorOwnDonationsSrc))).toEqual([]);

      const updateDonorPortalProfileSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'public.update_donor_portal_profile(uuid,jsonb,jsonb)'::regprocedure",
      );

      expect(
        profilesTenantIdReads(String(updateDonorPortalProfileSrc)),
      ).toEqual([]);

      const updateOwnProfileSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'public.update_own_profile(uuid,jsonb,jsonb)'::regprocedure",
      );

      expect(profilesTenantIdReads(String(updateOwnProfileSrc))).toEqual([]);

      const transferDonorRightsSrc = await one(
        "SELECT prosrc FROM pg_proc WHERE oid = 'private.transfer_donor_rights(uuid,uuid,uuid,boolean,text,text)'::regprocedure",
      );

      expect(String(transferDonorRightsSrc)).toMatch(
        /\bWHERE src\.id\s*=\s*p_from AND dest\.id\s*=\s*p_to\b/,
      );
      expect(profilesTenantIdReads(String(transferDonorRightsSrc))).toEqual([]);
    }));

  it("8: donor_merge_candidates: same-tenant pair is 'open'; cross-tenant pairs 23503 on the composite FKs; no matching trigger (D-18, AL-2686: only the two AFTER row triggers that preserve references during import reversal)", () =>
    tx(async () => {
      const pair = (t: string, e: string, i: string | null) =>
        run(
          "INSERT INTO public.donor_merge_candidates (tenant_id, existing_donor_id, incoming_donor_id, confidence) VALUES ($1, $2, $3, 'possible') RETURNING status",
          [t, e, i],
        );

      expect((await pair(A, DA1, DA2)).rows).toEqual([{ status: "open" }]);
      await expect(pair(A, DA1, DB)).resolves.toMatchObject({
        code: "23503",
        constraint: "donor_merge_candidates_incoming_donor_same_tenant_fk",
      });
      await expect(pair(A, DB, null)).resolves.toMatchObject({
        code: "23503",
        constraint: "donor_merge_candidates_existing_donor_same_tenant_fk",
      });
      await expect(
        one(
          `SELECT pg_get_expr(d.adbin, d.adrelid)
           FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
           WHERE d.adrelid = 'public.donor_merge_candidates'::regclass AND a.attname = 'status'`,
        ),
        "status default 'open'",
      ).resolves.toBe("'open'::text");

      await expect(
        rows(
          `SELECT t.tgname, t.tgfoid = 'private.import_person_touch()'::regprocedure AS touch,
                  t.tgenabled, t.tgtype, a.attname,
                  encode(t.tgargs, 'escape') AS arguments, t.tgqual IS NOT NULL AS conditional
           FROM pg_trigger t
           LEFT JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum::text = t.tgattr::text
           WHERE t.tgrelid = 'public.donor_merge_candidates'::regclass AND NOT t.tgisinternal
           ORDER BY t.tgname`,
        ),
        "both donors have conditional touch, delete and decision triggers",
      ).resolves.toEqual(
        [
          ["decide", 17, "status", "self"],
          ["delete", 9, null, "latch"],
          ["touch", 21, undefined, "latch"],
        ].flatMap(([action, tgtype, attribute, mode]) =>
          ["existing_donor_id", "incoming_donor_id"].map((column) => ({
            tgname: `import_person_${action}_${column}`,
            touch: true,
            tgenabled: "O",
            tgtype,
            attname: attribute === undefined ? column : attribute,
            arguments: `donor\\000${column}\\000${mode}\\000`,
            conditional: true,
          })),
        ),
      );
    }));

  it("9: field_policies holds no person_id row, and five rows for every column of parties", async () => {
    await expect(
      one(
        "SELECT count(*) FROM public.field_policies WHERE field_key = 'person_id'",
      ),
    ).resolves.toBe("0");

    const policyRows = await one(
      `SELECT count(*) FROM public.field_policies f JOIN information_schema.columns c
         ON c.table_schema = 'public' AND c.table_name = 'parties' AND c.column_name = f.field_key
        WHERE f.record_type = 'parties' AND f.tenant_id IS NULL`,
    );

    const partyColumns = await one(
      "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'parties'",
    );

    expect(policyRows).toBe(String(5 * Number(partyColumns)));
  });

  it("10: parties is not an RLS exception; its owner is superuser or BYPASSRLS (D-18, AL-2678 bot review #9: persons and parties are each checked on their own)", async () => {
    const { entries } = z
      .object({ entries: z.array(z.object({ table: z.string() })) })
      .parse(JSON.parse(read(EXCEPTIONS)));

    const exceptionTables = entries.map((e) => e.table);

    expect(exceptionTables).not.toContain("parties");
    expect(exceptionTables).not.toContain("persons");
    await expect(
      one(
        "SELECT r.rolsuper OR r.rolbypassrls FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE c.oid = 'public.parties'::regclass",
      ),
    ).resolves.toBe(true);
  });

  it("16: no function names person_id, no rule on missionaries, anon/authenticated can't INSERT/UPDATE party_id", async () => {
    await expect(
      rows(
        `SELECT n.nspname || '.' || p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%' AND p.prosrc ~ '\\mperson_id\\M'`,
      ),
      "see #2268",
    ).resolves.toEqual([]);
    await expect(
      one(
        `SELECT (SELECT count(*) FROM pg_rules WHERE schemaname = 'public' AND tablename = 'missionaries') || ' ' || count(*)
           FROM unnest(array['anon', 'authenticated']) r, unnest(array['INSERT', 'UPDATE']) p, unnest(array['public.missionaries', 'public.donors']) t
           WHERE has_column_privilege(r, t, 'party_id', p)`,
      ),
      "no rule; no anon/authenticated INSERT/UPDATE on party_id",
    ).resolves.toBe("0 0");
  });
});
