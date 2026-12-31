import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { addMember, callAs, realWorld } from "../issue-2557/real-world";
import type { Member } from "../issue-2557/real-world";
import { readStagedGift } from "../issue-2681/postgres-result";
import {
  existingDonor,
  giftIntake,
  giftOf,
  holdsOf,
  pay,
  reasons,
  role,
  seedTwoTenants,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import { fixtureSessionId } from "../shared/provider-session";
import {
  createAsStaff,
  DONORS,
  PARTIES,
  personOf,
  valueOf,
  valuesOf,
} from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const MIGRATION = "20270357366597_al620_name_joiners.sql";
const ROLLBACK = `rollback_${MIGRATION}`;

const SEARCH_STACK = [
  "20270357470900_al2598_reimport.sql",
  "20270357470600_al2598_run_reversal.sql",
  "20270357470500_al2594_correct_people.sql",
  "20270357470400_al2598_heavy_jobs.sql",
  "20270357470300_al2586_prepare_reversal.sql",
  "20270357470200_al2586_import_effects.sql",
  "20270357366798_al2579_bring_held_rows_in.sql",
  "20270357366797_al2575_clear_values.sql",
  "20270357366796_al2569_same_file.sql",
  "20270357366795_al2584_results.sql",
  "20270357366752_al2575_replace_values.sql",
  "20270357366753_al2579_held_review.sql",
  "20270357366751_al2579_held_expiry.sql",
  "20270357366750_al2575_fill_or_ignore.sql",
  "20270357366749_al2565_manage_mappings.sql",
  "20270357366748_al2565_remembered_mappings.sql",
  "20270357366747_al2565_value_choices.sql",
  "20270357366746_al2566_discard_drafts.sql",
  "20270357366745_al2580_rename_import.sql",
  "20270357366744_al2576_resume.sql",
  "20270357366743_al2576_suspended_organization.sql",
  "20270357366742_al2566_two_people.sql",
  "20270357366741_al620_shared_mailbox_import.sql",
  "20270357366714_al2580_one_summary.sql",
  "20270357366713_al2566_follow_only.sql",
  "20270357366712_al2543_long_files.sql",
  "20270357366711_al2569_review_and_filing.sql",
  "20270357366710_al2543_import_rights.sql",
  "20270357366709_al2567_plan_edits.sql",
  "20270357366694_al2671_missionary_named_givers.sql",
  "20270357366680_al3339_inbound_staff_recovery.sql",
  "20270357366679_al3339_inbound_dispatch_order.sql",
  "20270357366678_al2564_xlsx_files.sql",
  "20270357366677_al2576_every_end.sql",
  "20270357366663_al2560_columns_step.sql",
  "20270357366639_al2571_one_heavy_job.sql",
  "20270357366638_al2571_confirm_what_was_seen.sql",
  MIGRATION,
  "20270357366585_al2671_support_source_search_without_accents.sql",
  "20270357366584_al2671_note_author_on_record.sql",
  "20270357366576_al3534_givers_read_partner_updates.sql",
  "20270357366546_al2671_person_record_notes.sql",
  "20270357366544_al2671_search_page_limits.sql",
  "20270357366526_al2568_imports_list_outcomes.sql",
  "20270357366525_al2568_add_only.sql",
  "20270357366405_al2671_r36b_task_search_without_accents.sql",
  "20270357366401_al2671_search_without_accents.sql",
]
  .toSorted()
  .toReversed();

const PERSIAN = "علی\u200Cرضا رضایی";
const PERSIAN_PLAIN = "علیرضا رضایی";
const PERSIAN_MI = "می\u200Cخواهم";
const SINHALA = "ශ්\u200Dරී සිල්වා";
const SINHALA_PLAIN = "ශ්රී සිල්වා";
const LATIN = "Ana\u200CReyes Jones";
const LATIN_PLAIN = "AnaReyes Jones";
const EXACT_200_WITH_JOINER = `${"a".repeat(198)}\u200Cb`;
const LONG_WITH_JOINER = `${"a".repeat(199)}\u200Cb`;
const LONG_PLAIN = `${"a".repeat(199)}b`;
const GREEK_SIGMA = "Νικος\u200Cα";
const GREEK_SIGMA_PLAIN = "Νικοςα";
const PUNCTUATION_NAME = "100% a_b\\c [d] (e)";

const CASES: readonly [string, string, string][] = [
  ["Persian ZWNJ", PERSIAN, PERSIAN],
  ["Sinhala ZWJ", SINHALA, SINHALA],
  ["edge joiners", `\u200D${PERSIAN}\u200C`, PERSIAN],
  ["doubled joiners", "علی\u200C\u200Cرضا رضایی", PERSIAN_PLAIN],
  ["ZWSP beside ZWNJ", "می\u200B\u200Cخواهم", PERSIAN_MI],
  ["joiner beside digit", "Ali\u200C3", "Ali3"],
  [
    "exact 200 stored chars with joiner",
    EXACT_200_WITH_JOINER,
    EXACT_200_WITH_JOINER,
  ],
];

const NFC_JOINER_CASES: readonly [string, string, string][] = [
  ["Arabic alef ZWJ hamza", "\u0627\u200D\u0654", "\u0627\u0654"],
  ["Cyrillic i ZWNJ breve", "\u0438\u200C\u0306", "\u0438\u0306"],
  ["Hangul jamo ZWNJ", "\u1100\u200C\u1161", "\u1100\u1161"],
];

const AFFECTED_PARTIES_QUERY = `
  SELECT pg_catalog.count(DISTINCT p.id)::INTEGER AS value
    FROM public.parties AS p
    JOIN public.donors AS d
      ON d.tenant_id = p.tenant_id
     AND d.party_id = p.id
   WHERE d.name ~ E'[\\u200C\\u200D]'
     AND private.crm_name_text(d.name) IS DISTINCT FROM p.display_name
     AND private.normalize_safety_text(d.name) = p.display_name
`;

function sqlBody(name: string) {
  const raw = readFileSync(
    path.resolve(process.cwd(), "supabase/migrations", name),
    "utf-8",
  );

  const start = raw.search(/^\s*BEGIN;\s*$/m);
  const end = raw.lastIndexOf("COMMIT;");

  if (start === -1 || end === -1 || end < start) {
    throw new Error(`Expected BEGIN/COMMIT in ${name}`);
  }

  return raw.slice(raw.indexOf("\n", start) + 1, end);
}

const idRow = z.object({ id: z.string() });
const namesRows = z.array(z.object({ name: z.string() }));

const partnerData = z.object({
  data: z.object({
    donorId: z.string(),
    partyId: z.string(),
    duplicate: z.boolean(),
  }),
});

const workerData = z.object({
  data: z.object({
    party_id: z.string(),
    assignment_id: z.string(),
  }),
});

const refusalData = z.object({
  code: z.string(),
  message: z.string(),
});

const stagedRow = z.object({
  code: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  row_hash: z.string().nullable().optional(),
});

async function staffNames(
  db: pg.Client,
  m: Member,
  sql: string,
  args: unknown[],
) {
  const sid = await fixtureSessionId(db, "authenticated", m.user, m.tenant);

  await db.query("savepoint staff_read");

  try {
    await db.query(
      "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('app.current_tenant_id', '', true)",
      [
        JSON.stringify({
          sub: m.user,
          role: "authenticated",
          aal: "aal2",
          session_id: sid ?? "",
        }),
        JSON.stringify({
          "x-asym-tenant": m.tenant,
          "x-asym-assignment": m.assignment,
        }),
      ],
    );
    await db.query("set local role authenticated");
    const { rows } = await db.query(sql, args);
    await db.query("reset role");
    await db.query("release savepoint staff_read");

    return namesRows
      .parse(rows)
      .map(({ name }) => name)
      .toSorted();
  } catch (error) {
    await db.query("rollback to savepoint staff_read");
    throw error;
  }
}

async function seedLegalEntity(db: pg.Client, tenant: string) {
  const { rows } = await db.query(
    "insert into public.legal_entities (tenant_id, name, legal_name, country_code, currency) values ($1, 'Main', 'Main Inc', 'US', 'usd') returning id",
    [tenant],
  );

  return idRow.parse(rows[0]).id;
}

async function seedLinkedMissionary(
  db: pg.Client,
  tenant: string,
  entityId?: string,
) {
  const worker = await addMember(db, tenant, { kind: "missionary" });
  const entity = entityId ?? (await seedLegalEntity(db, tenant));

  const { rows } = await db.query(
    `with p as (insert into ${PARTIES} (tenant_id, display_name, security_level, security_level_source, do_not_publish) values ($1, 'Worker', 'standard', 'manual', false) returning id),
          m as (insert into public.missionaries (tenant_id, party_id, legal_entity_id) select $1, p.id, $2 from p)
     select id from p`,
    [tenant, entity],
  );

  const partyId = idRow.parse(rows[0]).id;

  await db.query(
    "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
    [tenant, worker.user, partyId],
  );

  return worker;
}

async function seedProfile(
  db: pg.Client,
  displayName: string | null,
  fullName: string | null,
) {
  const userId = randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [
    userId,
    uniqueEmail("profile"),
  ]);
  await db.query(
    `insert into public.profiles (id, user_id, display_name, full_name)
     values ($1, $1, $2, $3)
     on conflict (id) do update set display_name = excluded.display_name, full_name = excluded.full_name`,
    [userId, displayName, fullName],
  );

  return userId;
}

const storedPair = (db: pg.Client, tenant: string, pId: string, dId: string) =>
  valueOf(
    db,
    `select jsonb_build_object('party', p.display_name, 'donor', d.name) as value from ${PARTIES} p join ${DONORS} d on d.tenant_id = p.tenant_id and d.party_id = p.id where p.tenant_id = $1 and p.id = $2 and d.id = $3`,
    [tenant, pId, dId],
  );

const partyDisplay = (db: pg.Client, tenant: string, id: unknown) =>
  valueOf(
    db,
    `select display_name as value from ${PARTIES} where tenant_id = $1 and id = $2`,
    [tenant, id],
  );

const partnerArgs = (tenant: string, name: string, key = randomUUID()) => ({
  p_tenant_id: tenant,
  p_idempotency_key: key,
  p_name: name,
  p_phone: null,
  p_type: "Individual",
  p_frequency: "Monthly",
  p_location: "Tehran",
  p_request_id: randomUUID(),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#620 name joiners: the migrate job supplies the admin database URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "#620 parties.display_name keeps U+200C and U+200D via private.crm_name_text",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(() => db.query("begin"));

    afterEach(() => db.query("rollback"));

    afterAll(() => db.end());

    it("donor_party_for_insert keeps valid joiners from p_name, profiles.display_name, and profiles.full_name, and create_crm_person agrees across two organizations", async () => {
      const world = await realWorld(db);

      for (const [i, [label, input, expected]] of [
        ...CASES,
        ["only joiners", "\u200C\u200D", "Unnamed supporter"] as const,
      ].entries()) {
        const tenant = i % 2 === 0 ? world.A : world.B;

        const id = await valueOf(
          db,
          "select public.donor_party_for_insert($1, null, $2, null) as value",
          [tenant, input],
        );

        await expect(partyDisplay(db, tenant, id), label).resolves.toBe(
          expected,
        );
      }

      for (const [tenant, displayName, fullName] of [
        [world.A, PERSIAN, SINHALA],
        [world.B, SINHALA, PERSIAN],
      ] as const) {
        const profileWithDisplay = await seedProfile(
          db,
          displayName,
          "Fallback Full Name",
        );

        const fromDisplay = await valueOf(
          db,
          "select public.donor_party_for_insert($1, $2, null, 'fallback@example.test') as value",
          [tenant, profileWithDisplay],
        );

        await expect(
          partyDisplay(db, tenant, fromDisplay),
          "profiles.display_name fallback",
        ).resolves.toBe(displayName);

        const profileWithFull = await seedProfile(db, null, fullName);

        const fromFull = await valueOf(
          db,
          "select public.donor_party_for_insert($1, $2, null, 'fallback@example.test') as value",
          [tenant, profileWithFull],
        );

        await expect(
          partyDisplay(db, tenant, fromFull),
          "profiles.full_name fallback",
        ).resolves.toBe(fullName);
      }

      for (const [tenant, first, last, expected] of [
        [world.A, `\u200C${PERSIAN_MI}\u200D`, "رضایی", `${PERSIAN_MI} رضایی`],
        [world.B, "ශ්\u200Dරී", "සිල්වා", SINHALA],
      ] as const) {
        const { personId } = personOf(
          await createAsStaff(
            db,
            world.staffOf(tenant),
            valuesOf({ first_name: first, last_name: last }),
          ),
        );

        await expect(
          valueOf(
            db,
            `select jsonb_build_object('party', p.display_name, 'donor', d.name, 'audit', concat_ws(' ', e.after_snapshot ->> 'first_name', e.after_snapshot ->> 'last_name')) as value from ${PARTIES} p join ${DONORS} d on d.tenant_id = p.tenant_id and d.party_id = p.id cross join lateral private.crm_audit_history(p.tenant_id, 'party', p.id) e where p.tenant_id = $1 and p.id = $2`,
            [tenant, personId],
          ),
        ).resolves.toEqual({
          party: expected,
          donor: expected,
          audit: expected,
        });
      }
    });

    it("add_partner keeps valid joiners, enforces the 200-char limit, and keeps the joiner-invariant digest on live retries", async () => {
      const world = await realWorld(db);

      for (const tenant of [world.A, world.B]) {
        const worker = await seedLinkedMissionary(db, tenant);

        for (const [label, input, expected] of CASES) {
          const { data } = partnerData.parse(
            await callAs(db, worker, "add_partner", partnerArgs(tenant, input)),
          );

          expect(data.duplicate, label).toBe(false);
          await expect(
            storedPair(db, tenant, data.partyId, data.donorId),
            label,
          ).resolves.toEqual({ party: expected, donor: expected });
        }

        const countsBeforeOverlong = await valueOf(
          db,
          `select jsonb_build_object(
             'parties', (select count(*)::int from ${PARTIES} where tenant_id = $1),
             'donors', (select count(*)::int from ${DONORS} where tenant_id = $1),
             'logs', (select count(*)::int from public.crm_command_logs where tenant_id = $1)
           ) as value`,
          [tenant],
        );

        const tooLong = refusalData.parse(
          await callAs(
            db,
            worker,
            "add_partner",
            partnerArgs(tenant, LONG_WITH_JOINER),
          ),
        );

        expect(tooLong).toMatchObject({
          code: "22023",
          message: "tenant_guard: the partner is not valid",
        });
        await expect(
          valueOf(
            db,
            `select jsonb_build_object(
               'parties', (select count(*)::int from ${PARTIES} where tenant_id = $1),
               'donors', (select count(*)::int from ${DONORS} where tenant_id = $1),
               'logs', (select count(*)::int from public.crm_command_logs where tenant_id = $1)
             ) as value`,
            [tenant],
          ),
        ).resolves.toEqual(countsBeforeOverlong);

        const onlyJoiners = refusalData.parse(
          await callAs(
            db,
            worker,
            "add_partner",
            partnerArgs(tenant, "\u200C\u200D"),
          ),
        );

        expect(onlyJoiners.code).toBe("22023");

        const key = randomUUID();

        const first = partnerData.parse(
          await callAs(
            db,
            worker,
            "add_partner",
            partnerArgs(tenant, PERSIAN, key),
          ),
        ).data;

        expect(first.duplicate).toBe(false);

        const joinerDiffRetry = partnerData.parse(
          await callAs(
            db,
            worker,
            "add_partner",
            partnerArgs(tenant, PERSIAN_PLAIN, key),
          ),
        ).data;

        expect(joinerDiffRetry).toEqual({
          donorId: first.donorId,
          partyId: first.partyId,
          duplicate: true,
        });
        await expect(
          storedPair(db, tenant, first.partyId, first.donorId),
        ).resolves.toEqual({ party: PERSIAN, donor: PERSIAN });

        const longPlainKey = randomUUID();

        const longPlainFirst = partnerData.parse(
          await callAs(
            db,
            worker,
            "add_partner",
            partnerArgs(tenant, LONG_PLAIN, longPlainKey),
          ),
        ).data;

        expect(longPlainFirst.duplicate).toBe(false);

        const longJoinerRetry = partnerData.parse(
          await callAs(
            db,
            worker,
            "add_partner",
            partnerArgs(tenant, LONG_WITH_JOINER, longPlainKey),
          ),
        ).data;

        expect(longJoinerRetry).toEqual({
          donorId: longPlainFirst.donorId,
          partyId: longPlainFirst.partyId,
          duplicate: true,
        });
        await expect(
          storedPair(
            db,
            tenant,
            longPlainFirst.partyId,
            longPlainFirst.donorId,
          ),
        ).resolves.toEqual({ party: LONG_PLAIN, donor: LONG_PLAIN });

        const otherName = refusalData.parse(
          await callAs(
            db,
            worker,
            "add_partner",
            partnerArgs(tenant, "Different Partner Name", key),
          ),
        );

        expect(otherName.code).toBe("23505");
      }
    });

    it("add_partner recognizes repeated submissions across release and rollback", async () => {
      const world = await realWorld(db);
      const worker = await seedLinkedMissionary(db, world.A);
      const beforeKey = randomUUID();
      const beforeLongJoinedKey = randomUUID();
      const beforeLongPlainKey = randomUUID();
      const afterKey = randomUUID();

      await db.query(sqlBody(ROLLBACK));

      const beforeRelease = partnerData.parse(
        await callAs(
          db,
          worker,
          "add_partner",
          partnerArgs(world.A, PERSIAN, beforeKey),
        ),
      ).data;

      expect(beforeRelease.duplicate).toBe(false);

      const beforeLongJoined = partnerData.parse(
        await callAs(
          db,
          worker,
          "add_partner",
          partnerArgs(world.A, LONG_WITH_JOINER, beforeLongJoinedKey),
        ),
      ).data;

      expect(beforeLongJoined.duplicate).toBe(false);

      const beforeLongPlain = partnerData.parse(
        await callAs(
          db,
          worker,
          "add_partner",
          partnerArgs(world.A, LONG_PLAIN, beforeLongPlainKey),
        ),
      ).data;

      expect(beforeLongPlain.duplicate).toBe(false);

      await db.query(sqlBody(MIGRATION));

      const retryAfterRelease = partnerData.parse(
        await callAs(
          db,
          worker,
          "add_partner",
          partnerArgs(world.A, PERSIAN, beforeKey),
        ),
      ).data;

      expect(retryAfterRelease).toEqual({
        donorId: beforeRelease.donorId,
        partyId: beforeRelease.partyId,
        duplicate: true,
      });

      const assertLongRepeats = async (stage: string) => {
        for (const [label, key, original] of [
          ["199+ZWNJ+1 repeated", beforeLongJoinedKey, beforeLongJoined],
          ["200 plain repeated with ZWNJ", beforeLongPlainKey, beforeLongPlain],
        ] as const) {
          const repeated = partnerData.parse(
            await callAs(
              db,
              worker,
              "add_partner",
              partnerArgs(world.A, LONG_WITH_JOINER, key),
            ),
          ).data;

          expect(repeated, `${stage} ${label}`).toEqual({
            donorId: original.donorId,
            partyId: original.partyId,
            duplicate: true,
          });
          await expect(
            storedPair(db, world.A, original.partyId, original.donorId),
            `${stage} ${label} unchanged`,
          ).resolves.toEqual({ party: LONG_PLAIN, donor: LONG_PLAIN });
        }
      };

      await assertLongRepeats("after migration");

      const createdAfterRelease = partnerData.parse(
        await callAs(
          db,
          worker,
          "add_partner",
          partnerArgs(world.A, SINHALA, afterKey),
        ),
      ).data;

      expect(createdAfterRelease.duplicate).toBe(false);
      await expect(
        storedPair(
          db,
          world.A,
          createdAfterRelease.partyId,
          createdAfterRelease.donorId,
        ),
      ).resolves.toEqual({ party: SINHALA, donor: SINHALA });

      await db.query(sqlBody(ROLLBACK));

      const retryAfterRollback = partnerData.parse(
        await callAs(
          db,
          worker,
          "add_partner",
          partnerArgs(world.A, SINHALA, afterKey),
        ),
      ).data;

      expect(retryAfterRollback).toEqual({
        donorId: createdAfterRelease.donorId,
        partyId: createdAfterRelease.partyId,
        duplicate: true,
      });

      await assertLongRepeats("after rollback");
      await db.query(sqlBody(MIGRATION));
      await assertLongRepeats("after second migration");
    });

    it("validate_import_row rejects overlong joiner names and joiners-only, and import_create_person_or_fund keeps valid joiners across two organizations", async () => {
      const world = await realWorld(db);

      for (const tenant of [world.A, world.B]) {
        const staff = world.staffOf(tenant);
        const batchId = randomUUID();

        await db.query(
          "insert into private.import_batches (id, tenant_id, source, request_id, object_key, created_by, state, phase, actor_id, assignment_id) values ($1, $2, 'legacy-crm', $3, $4, $5, 'validating', 'validate', $5, $6)",
          [
            batchId,
            tenant,
            randomUUID(),
            `${tenant}/${batchId}/input.ndjson`,
            staff.user,
            staff.assignment,
          ],
        );
        await db.query("select set_config('app.current_tenant_id', $1, true)", [
          tenant,
        ]);

        const overlong = stagedRow.parse(
          await valueOf(
            db,
            "select tenant_guard.validate_import_row($1, $2, 901, jsonb_build_object('kind','donor','source','legacy-crm','external_id','donor-overlong','name',$3::text,'email',null,'type','individual')) as value",
            [tenant, batchId, LONG_WITH_JOINER],
          ),
        );

        expect(overlong.code).toBe("invalid_name");

        const onlyJoiners = stagedRow.parse(
          await valueOf(
            db,
            "select tenant_guard.validate_import_row($1, $2, 902, jsonb_build_object('kind','donor','source','legacy-crm','external_id','donor-joiners','name',$3::text,'email',null,'type','individual')) as value",
            [tenant, batchId, "\u200C\u200D"],
          ),
        );

        expect(onlyJoiners.code).toBe("invalid_name");

        const staged: [number, string, string, string][] = [];

        for (const [i, [label, input, expected]] of CASES.entries()) {
          const rowNo = i + 1;
          const ext = `donor-${rowNo}`;

          const checked = stagedRow.parse(
            await valueOf(
              db,
              "select tenant_guard.validate_import_row($1, $2, $3, jsonb_build_object('kind','donor','source','legacy-crm','external_id',$4::text,'name',$5::text,'email',null,'type','individual')) as value",
              [tenant, batchId, rowNo, ext, input],
            ),
          );

          expect(checked.code, label).toBeNull();
          const donorId = randomUUID();

          await db.query(
            "insert into private.import_rows (tenant_id, batch_id, row_no, kind, external_id, payload, row_hash, code) values ($1, $2, $3, 'donor', $4, $5::jsonb || jsonb_build_object('id', $6::text), $7, null)",
            [
              tenant,
              batchId,
              rowNo,
              ext,
              JSON.stringify(checked.payload),
              donorId,
              checked.row_hash,
            ],
          );
          staged.push([rowNo, label, donorId, expected]);
        }

        await db.query(
          "update private.import_batches set state = 'committing', phase = 'apply' where tenant_id = $1 and id = $2",
          [tenant, batchId],
        );

        for (const [rowNo, label, donorId, expected] of staged) {
          const partyId = await valueOf(
            db,
            "select private.import_create_person_or_fund($1, $2, $3) ->> 'party_id' as value",
            [tenant, batchId, rowNo],
          );

          await expect(
            storedPair(db, tenant, z.string().parse(partyId), donorId),
            label,
          ).resolves.toEqual({ party: expected, donor: expected });
        }
      }
    });

    it("create_worker and invite_worker keep valid joiners across two organizations, match set_worker_identity, refuse joiners-only, and screen all four address forms plus titles when marked do_not_publish", async () => {
      const world = await realWorld(db);

      const orgs = await Promise.all(
        [world.A, world.B].map(async (tenant) => ({
          tenant,
          entity: await seedLegalEntity(db, tenant),
          admin: await addMember(db, tenant, { kind: "staff", admin: true }),
        })),
      );

      for (const { tenant, admin, entity } of orgs) {
        for (const [label, displayName] of [
          ["ZWNJ", PERSIAN],
          ["ZWJ", SINHALA],
        ] as const) {
          const created = workerData.parse(
            await callAs(db, admin, "create_worker", {
              p_tenant_id: tenant,
              p_display_name: displayName,
              p_legal_name: `Legal\u200C Name ${label}`,
              p_real_country: null,
              p_precise_location: null,
              p_security_level: "standard",
              p_public_alias: null,
              p_legal_entity_id: entity,
              p_reason: "New field worker",
              p_alias_is_pseudonym: null,
            }),
          ).data;

          const invited = workerData.parse(
            await callAs(db, admin, "invite_worker", {
              p_tenant_id: tenant,
              p_email: uniqueEmail(`worker-${label.toLowerCase()}`),
              p_party_id: null,
              p_display_name: displayName,
              p_legal_name: `Invited\u200D Legal ${label}`,
              p_real_country: null,
              p_precise_location: null,
              p_legal_entity_id: entity,
              p_reason: "Invite new field worker",
            }),
          ).data;

          const updatedParty = workerData.parse(
            await callAs(db, admin, "create_worker", {
              p_tenant_id: tenant,
              p_display_name: "Initial Plain Name",
              p_legal_name: "Initial Legal Name",
              p_real_country: null,
              p_precise_location: null,
              p_security_level: "standard",
              p_public_alias: null,
              p_legal_entity_id: entity,
              p_reason: "Baseline worker",
              p_alias_is_pseudonym: null,
            }),
          ).data;

          await expect(
            callAs(db, admin, "set_worker_identity", {
              p_tenant_id: tenant,
              p_party_id: updatedParty.party_id,
              p_legal_name: "Initial Legal Name",
              p_real_country: null,
              p_precise_location: null,
              p_display_name: displayName,
              p_security_level: null,
              p_public_alias: null,
              p_reason: "Update display name",
            }),
          ).resolves.toHaveProperty("data");

          const expectedBySetIdentity = await partyDisplay(
            db,
            tenant,
            updatedParty.party_id,
          );

          expect(expectedBySetIdentity).toBe(displayName);
          await expect(
            partyDisplay(db, tenant, created.party_id),
            `create_worker ${label}`,
          ).resolves.toBe(expectedBySetIdentity);
          await expect(
            partyDisplay(db, tenant, invited.party_id),
            `invite_worker ${label}`,
          ).resolves.toBe(expectedBySetIdentity);
          await expect(
            valueOf(
              db,
              "select legal_name as value from private.party_restricted where tenant_id = $1 and party_id = $2",
              [tenant, created.party_id],
            ),
            `legal_name keeps normalize_safety_text (${label})`,
          ).resolves.toBe(`Legal Name ${label}`);
        }

        const createBlank = refusalData.parse(
          await callAs(db, admin, "create_worker", {
            p_tenant_id: tenant,
            p_display_name: "\u200C\u200D",
            p_legal_name: "Legal Name Only Joiners",
            p_real_country: null,
            p_precise_location: null,
            p_security_level: "standard",
            p_public_alias: null,
            p_legal_entity_id: entity,
            p_reason: "Reject blank display name",
            p_alias_is_pseudonym: null,
          }),
        );

        expect(createBlank.code).toBe("22023");

        const inviteBlank = refusalData.parse(
          await callAs(db, admin, "invite_worker", {
            p_tenant_id: tenant,
            p_email: uniqueEmail("blank-worker"),
            p_party_id: null,
            p_display_name: "\u200C\u200D",
            p_legal_name: "Legal Name Only Joiners",
            p_real_country: null,
            p_precise_location: null,
            p_legal_entity_id: entity,
            p_reason: "Reject blank display name",
          }),
        );

        expect(inviteBlank.code).toBe("22023");
      }

      const [orgA, orgB] = orgs;

      if (!orgA || !orgB) {
        throw new Error("Expected two seeded organizations");
      }

      const screenedCases = [
        {
          command: "create_worker" as const,
          org: orgA,
          otherTenant: orgB.tenant,
          displayName: LATIN,
          plainName: LATIN_PLAIN,
          addresses: [
            "anareyes-jones",
            "ana\u200Creyes-jones",
            "ana%E2%80%8Creyes-jones",
            "ana-reyes-jones",
          ],
        },
        {
          command: "invite_worker" as const,
          org: orgB,
          otherTenant: orgA.tenant,
          displayName: "Lina\u200DSoto Ruiz",
          plainName: "LinaSoto Ruiz",
          addresses: [
            "linasoto-ruiz",
            "lina\u200Dsoto-ruiz",
            "lina%E2%80%8Dsoto-ruiz",
            "lina-soto-ruiz",
          ],
        },
      ];

      for (const item of screenedCases) {
        const { tenant, admin, entity } = item.org;

        const created =
          item.command === "create_worker"
            ? workerData.parse(
                await callAs(db, admin, "create_worker", {
                  p_tenant_id: tenant,
                  p_display_name: item.displayName,
                  p_legal_name: "Protected Legal Record",
                  p_real_country: null,
                  p_precise_location: null,
                  p_security_level: "standard",
                  p_public_alias: null,
                  p_legal_entity_id: entity,
                  p_reason: "Create worker for screening",
                  p_alias_is_pseudonym: null,
                }),
              ).data
            : workerData.parse(
                await callAs(db, admin, "invite_worker", {
                  p_tenant_id: tenant,
                  p_email: uniqueEmail("screened"),
                  p_party_id: null,
                  p_display_name: item.displayName,
                  p_legal_name: "Protected Legal Record",
                  p_real_country: null,
                  p_precise_location: null,
                  p_legal_entity_id: entity,
                  p_reason: "Invite worker for screening",
                }),
              ).data;

        await expect(
          callAs(db, admin, "restrict_worker_publication", {
            p_tenant_id: tenant,
            p_party_id: created.party_id,
            p_security_level: null,
            p_public_alias: null,
            p_do_not_publish: true,
            p_reason: "Do not publish this worker",
          }),
        ).resolves.toHaveProperty("data");

        for (const address of item.addresses) {
          await expect(
            valueOf(
              db,
              `select jsonb_build_object(
                 'own', private.screen_publish_withheld_names($1, $2, '{"title":"Team Update"}'::jsonb, null),
                 'other', private.screen_publish_withheld_names($3, $2, '{"title":"Team Update"}'::jsonb, null)
               ) as value`,
              [tenant, address, item.otherTenant],
            ),
            `${item.command} address ${address}`,
          ).resolves.toEqual({ own: ["page address"], other: [] });
        }

        for (const title of [
          `${item.displayName} update`,
          `${item.plainName} update`,
        ]) {
          await expect(
            valueOf(
              db,
              `select jsonb_build_object(
                 'own', private.screen_publish_withheld_names($1, 'team-update', jsonb_build_object('title', $2::text), null),
                 'other', private.screen_publish_withheld_names($3, 'team-update', jsonb_build_object('title', $2::text), null)
               ) as value`,
              [tenant, title, item.otherTenant],
            ),
            `${item.command} title ${title}`,
          ).resolves.toEqual({ own: ["page title"], other: [] });
        }
      }
    });

    it("payment holds still flag a joiner difference as name_mismatch, while a partner added with a joiner matches a gift spelled the same way without a hold", async () => {
      const fx = await seedTwoTenants(db);
      const mismatchEmail = uniqueEmail("joiner-hold");

      const existingId = await existingDonor(db, fx.A, {
        name: "Al\u200Ci Khan",
        email: mismatchEmail,
      });

      const mismatchIntake = await giftIntake(db, fx.A, {
        contact: { email: mismatchEmail, first: "Ali", last: "Khan" },
      });

      await pay(db, mismatchIntake);

      const mismatchGift = readStagedGift(
        await giftOf(db, mismatchIntake.donationId),
      );

      const mismatchHolds = await holdsOf(db, mismatchGift.id);

      expect(reasons(mismatchHolds)).toEqual(["name_mismatch"]);
      expect(mismatchGift).toMatchObject({
        donor_id: existingId,
        donor_match_status: "needs_review",
        review_reason: "held",
      });

      await role(db, null);

      const missionary = await seedLinkedMissionary(
        db,
        fx.A.tenant,
        fx.A.entity,
      );

      const added = partnerData.parse(
        await callAs(
          db,
          missionary,
          "add_partner",
          partnerArgs(fx.A.tenant, "Al\u200Ci Khan"),
        ),
      ).data;

      const matchEmail = uniqueEmail("joiner-match");
      await db.query(
        `update ${DONORS} set email = $3 where tenant_id = $1 and id = $2`,
        [fx.A.tenant, added.donorId, matchEmail],
      );

      const matchIntake = await giftIntake(db, fx.A, {
        contact: { email: matchEmail, first: "Al\u200Ci", last: "Khan" },
      });

      await pay(db, matchIntake);

      const matchGift = readStagedGift(
        await giftOf(db, matchIntake.donationId),
      );

      const matchHolds = await holdsOf(db, matchGift.id);

      expect(matchHolds).toEqual([]);
      expect(matchGift).toMatchObject({
        donor_id: added.donorId,
        donor_match_status: "matched",
      });
    });

    it("search_crm_donors and search_donor_ids match joiners both ways round and find split Arabic, Cyrillic, and Hangul sequences by exact search across two organizations", async () => {
      const world = await realWorld(db);

      const pairs: readonly [string, string][] = [
        [PERSIAN, PERSIAN_PLAIN],
        [SINHALA, SINHALA_PLAIN],
        [LATIN, LATIN_PLAIN],
        [GREEK_SIGMA, GREEK_SIGMA_PLAIN],
      ];

      for (const tenant of [world.A, world.B]) {
        for (const name of [
          ...pairs.flat(),
          PUNCTUATION_NAME,
          ...NFC_JOINER_CASES.map(([, value]) => value),
        ]) {
          await db.query(
            `insert into ${DONORS} (tenant_id, party_id, name, type) values ($1, public.donor_party_for_insert($1, null, $2, null), $2, 'individual')`,
            [tenant, name],
          );
        }
      }

      for (const [joined, plain] of pairs) {
        const expected = [joined, plain].toSorted();

        for (const term of [joined, plain]) {
          for (const tenant of [world.A, world.B]) {
            await expect(
              staffNames(
                db,
                world.staffOf(tenant),
                "select name from public.search_crm_donors($1, $2)",
                [tenant, term],
              ),
              term,
            ).resolves.toEqual(expected);
          }

          await expect(
            staffNames(
              db,
              world.staffOf(world.A),
              `select d.name from public.search_donor_ids($1, $2, 20) s join ${DONORS} d on d.tenant_id = $1 and d.id = s.id`,
              [world.A, term],
            ),
            term,
          ).resolves.toEqual(expected);
        }
      }

      for (const term of ["νικοςα", "νικοσα"]) {
        await expect(
          staffNames(
            db,
            world.staffOf(world.A),
            "select name from public.search_crm_donors($1, $2)",
            [world.A, term],
          ),
          term,
        ).resolves.toEqual([GREEK_SIGMA, GREEK_SIGMA_PLAIN].toSorted());
      }

      for (const term of ["100%", "a_b", "b\\c", "[d]", "(e)"]) {
        await expect(
          staffNames(
            db,
            world.staffOf(world.A),
            "select name from public.search_crm_donors($1, $2)",
            [world.A, term],
          ),
          term,
        ).resolves.toEqual([PUNCTUATION_NAME]);
      }

      const mixedPattern = z
        .string()
        .parse(
          await valueOf(
            db,
            "select pattern as value from authz.search_term($1)",
            ["aéσςи가 3%_[\\]()"],
          ),
        );

      expect(mixedPattern).not.toMatch(
        /\*\[[^\]]*(?:\\u200[cd]|\u200C|\u200D)[^\]]*\]\*/i,
      );

      for (const [label, exact, withoutJoiner] of NFC_JOINER_CASES) {
        for (const tenant of [world.A, world.B]) {
          await expect(
            staffNames(
              db,
              world.staffOf(tenant),
              "select name from public.search_crm_donors($1, $2)",
              [tenant, exact],
            ),
            label,
          ).resolves.toEqual([exact]);
          await expect(
            staffNames(
              db,
              world.staffOf(tenant),
              "select name from public.search_crm_donors($1, $2)",
              [tenant, withoutJoiner],
            ),
            `${label} without joiner`,
          ).resolves.toEqual([]);
        }
      }
    });

    it("keeps normalize_safety_text unchanged, counts pre-release parties whose display_name lost a joiner, and replays the full search rollback order cleanly", async () => {
      const world = await realWorld(db);

      await expect(
        valueOf(
          db,
          "select jsonb_build_object('p', private.normalize_safety_text($1), 's', private.normalize_safety_text($2)) as value",
          [PERSIAN, SINHALA],
        ),
      ).resolves.toEqual({ p: PERSIAN_PLAIN, s: SINHALA_PLAIN });

      await expect(valueOf(db, AFFECTED_PARTIES_QUERY)).resolves.toBe(0);

      const affectedParty = idRow.parse(
        (
          await db.query(
            `insert into ${PARTIES} (tenant_id, display_name) values ($1, $2) returning id`,
            [world.A, PERSIAN_PLAIN],
          )
        ).rows[0],
      ).id;

      await db.query(
        `insert into ${DONORS} (tenant_id, party_id, name, type) values ($1, $2, $3, 'individual')`,
        [world.A, affectedParty, PERSIAN],
      );

      const editedParty = idRow.parse(
        (
          await db.query(
            `insert into ${PARTIES} (tenant_id, display_name) values ($1, 'Edited By Hand') returning id`,
            [world.A],
          )
        ).rows[0],
      ).id;

      await db.query(
        `insert into ${DONORS} (tenant_id, party_id, name, type) values ($1, $2, $3, 'individual')`,
        [world.A, editedParty, SINHALA],
      );

      await expect(valueOf(db, AFFECTED_PARTIES_QUERY)).resolves.toBe(1);

      const catalog = async () => {
        await db.query("set local search_path = ''");

        return await valueOf(
          db,
          `select pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'fn', n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
               'owner', pg_catalog.pg_get_userbyid(p.proowner),
               'secdef', p.prosecdef,
               'config', p.proconfig,
               'def', pg_catalog.pg_get_functiondef(p.oid),
               'acl', pg_catalog.array_to_string(p.proacl, ',')
             )
             order by n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')'
           ) as value
             from pg_catalog.pg_proc p
             join pg_catalog.pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'authz', 'tenant_guard')`,
        );
      };

      const beforeAllRollbacks = await catalog();

      for (const file of SEARCH_STACK) {
        await db.query(sqlBody(`rollback_${file}`));
      }

      await expect(
        valueOf(
          db,
          "select pg_catalog.to_regprocedure('authz.search_term(text)') is null as value",
        ),
      ).resolves.toBe(true);

      for (const file of SEARCH_STACK.toReversed()) {
        await db.query(sqlBody(file));
      }

      await expect(catalog()).resolves.toEqual(beforeAllRollbacks);
    });
  },
);
