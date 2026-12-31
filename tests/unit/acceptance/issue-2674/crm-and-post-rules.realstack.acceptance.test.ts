import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { seedTenant } from "../database-guards/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-p2r1a-harness";
import { staff } from "../issue-2681/wp8a-rest1-harness";
import { asService, emptyRefusal, tableWrites } from "./database-rules-harness";
import type { Values } from "./database-rules-harness";

const LINKS = "donation_crm_links";
const VIEWS = "crm_table_named_views";
const REDIRECTS = "donor_merge_redirects";
const CANDIDATES = "donor_merge_candidates";
const AUDIT = "donor_merge_audit";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "CRM links, table views, donor merges and post functions keep the rules they were built on, whichever migration last changed them (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { insert, create } = tableWrites(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    const donor = (tenant: string) =>
      db
        .query<{ party: string }>(
          "SELECT public.donor_party_for_insert($1, NULL, NULL, NULL) AS party",
          [tenant],
        )
        .then(({ rows }) =>
          create("donors", {
            tenant_id: tenant,
            party_id: rows[0]?.party ?? null,
          }),
        );

    it("a gift has one parent CRM link per staged gift and per CRM record, and one designation link per allocation and record", () =>
      inTx(db, async () => {
        const { tenant, donor: giver, fund } = await seedTenant(db, "links");

        const gift = async () => {
          const donation = await create("donations", {
            tenant_id: tenant,
            donor_id: giver,
            amount: 4050,
            currency: "usd",
            status: "processing",
          });

          const stagedGift = await create("staged_gifts", {
            tenant_id: tenant,
            donation_id: donation,
            amount: 4050,
          });

          const allocation = () =>
            create("staged_gift_allocations", {
              tenant_id: tenant,
              staged_gift_id: stagedGift,
              fund_id: fund,
              amount: 2025,
            });

          return {
            donation,
            stagedGift,
            allocations: [await allocation(), await allocation()] as const,
          };
        };

        const first = await gift();
        const second = await gift();

        const record = (more: Values): Values => ({
          tenant_id: tenant,
          donation_id: first.donation,
          twenty_object_name: "gift",
          twenty_record_id: "record-1",
          ...more,
        });

        const designation = (allocation_id: string | null): Values =>
          record({ scope: "designation", allocation_id });

        for (const [row, answer] of [
          [record({ staged_gift_id: first.stagedGift }), "accepted 1"],
          [record({}), "23505 idx_donation_crm_links_parent_record"],
          [
            record({
              staged_gift_id: first.stagedGift,
              twenty_record_id: "record-2",
            }),
            "23505 idx_donation_crm_links_parent_staged_gift",
          ],
          [
            record({
              donation_id: second.donation,
              staged_gift_id: second.stagedGift,
            }),
            "accepted 1",
          ],
          [designation(first.allocations[0]), "accepted 1"],
          [designation(first.allocations[1]), "accepted 1"],
          [
            designation(first.allocations[0]),
            "23505 idx_donation_crm_links_designation_record",
          ],
          [
            designation(null),
            "23514 donation_crm_links_designation_allocation_check",
          ],
          [
            designation(randomUUID()),
            "23503 donation_crm_links_allocation_id_fkey",
          ],
          [
            record({ scope: "another", twenty_record_id: "record-3" }),
            "23514 donation_crm_links_scope_check",
          ],
          [
            record({ scope: null, twenty_record_id: "record-3" }),
            emptyRefusal(LINKS, "scope"),
          ],
        ] as const) {
          await expect(insert(LINKS, row), JSON.stringify(row)).resolves.toBe(
            answer,
          );
        }

        await db.query(
          "DELETE FROM public.staged_gift_allocations WHERE id = $1",
          [first.allocations[0]],
        );
        await expect(
          db.query(
            `SELECT scope, allocation_id FROM public.${LINKS} WHERE donation_id = $1 ORDER BY scope`,
            [first.donation],
          ),
        ).resolves.toHaveProperty("rows", [
          { scope: "designation", allocation_id: first.allocations[1] },
          { scope: "parent", allocation_id: null },
        ]);
      }));

    it("a person has one view of each name and one default per table, and one set of preferences per table; an organization has one default per table", () =>
      inTx(db, async () => {
        const { tenant } = await seedTenant(db, "views");
        const { tenant: otherTenant } = await seedTenant(db, "other views");
        const person = (await staff(db, { tenant }, "finance")).user;
        const colleague = (await staff(db, { tenant }, "finance")).user;

        const own: Values = {
          tenant_id: tenant,
          profile_id: person,
          table_id: "crm.gift_history",
        };

        const view = (more: Values): Values => ({ ...own, ...more });

        const organization = {
          tenant_id: tenant,
          table_id: "crm.gift_history",
        };

        for (const [table, row, answer] of [
          [VIEWS, view({ name: "One", is_default: "true" }), "accepted 1"],
          [VIEWS, view({ name: "Two" }), "accepted 1"],
          [VIEWS, view({ name: "Three" }), "accepted 1"],
          [
            VIEWS,
            view({ name: "Two" }),
            "23505 crm_table_named_views_tenant_id_profile_id_table_id_name_key",
          ],
          [
            VIEWS,
            view({ name: "Four", is_default: "true" }),
            "23505 idx_crm_table_named_views_default",
          ],
          [
            VIEWS,
            view({ name: "One", is_default: "true", profile_id: colleague }),
            "accepted 1",
          ],
          [
            VIEWS,
            view({ name: "One", is_default: "true", table_id: "crm.people" }),
            "accepted 1",
          ],
          ["crm_table_user_preferences", own, "accepted 1"],
          [
            "crm_table_user_preferences",
            own,
            "23505 crm_table_user_preferences_tenant_id_profile_id_table_id_key",
          ],
          [
            "crm_table_user_preferences",
            { ...own, profile_id: colleague },
            "accepted 1",
          ],
          [
            "crm_table_user_preferences",
            { ...own, table_id: "crm.people" },
            "accepted 1",
          ],
          ["crm_table_tenant_defaults", organization, "accepted 1"],
          [
            "crm_table_tenant_defaults",
            organization,
            "23505 crm_table_tenant_defaults_tenant_id_table_id_key",
          ],
          [
            "crm_table_tenant_defaults",
            { ...organization, tenant_id: otherTenant },
            "accepted 1",
          ],
          [
            "crm_table_tenant_defaults",
            { ...organization, table_id: "crm.people" },
            "accepted 1",
          ],
        ] as const) {
          await expect(
            insert(table, row),
            `${table} ${JSON.stringify(row)}`,
          ).resolves.toBe(answer);
        }
      }));

    it("a change of view settings replaces only the settings it names, and an empty value removes one", () =>
      inTx(db, async () => {
        const settings = {
          columns: { amount: true, fund: true },
          filtersSort: { sort: "amount" },
          delegatedManagerProfileIds: ["one"],
          activeViewId: "first",
        };

        const patched = async (patch: string) => {
          const answer = await asService(
            db,
            "SELECT public.apply_crm_view_settings_patch($1::jsonb, $2::jsonb) AS settings",
            [JSON.stringify(settings), patch],
          );

          return answer.ok ? answer.rows : answer.message;
        };

        await expect(patched("{}")).resolves.toEqual([{ settings }]);
        await expect(patched('{"another": 1}')).resolves.toEqual([
          { settings },
        ]);

        for (const [name, value] of [
          ["columns", { fund: false }],
          ["filtersSort", { sort: "date" }],
          ["delegatedManagerProfileIds", []],
          ["activeViewId", "second"],
        ] as const) {
          await expect(
            patched(JSON.stringify({ [name]: value })),
            name,
          ).resolves.toEqual([{ settings: { ...settings, [name]: value } }]);
          await expect(
            patched(JSON.stringify({ [name]: null })),
            name,
          ).resolves.toEqual([
            {
              settings: Object.fromEntries(
                Object.entries(settings).filter(([key]) => key !== name),
              ),
            },
          ]);
        }
      }));

    it("a donor merge names two different donors, keeps when it was made, and a donor is merged away once", () =>
      inTx(db, async () => {
        const { tenant, donor: surviving } = await seedTenant(db, "merge");
        const merged = await donor(tenant);
        const third = await donor(tenant);

        await db.query(
          `update public.parties set party_kind = 'person', party_kind_source = 'staff'
            where tenant_id = $1 and id in (select party_id from donors where id in ($2, $3, $4)) and party_kind is null`,
          [tenant, surviving, merged, third],
        );

        const pair = {
          tenant_id: tenant,
          surviving_donor_id: surviving,
          merged_donor_id: merged,
        };

        const decision = {
          ...pair,
          actor_id: randomUUID(),
          actor_type: "staff",
          reason: "Same person",
        };

        const candidate = {
          tenant_id: tenant,
          existing_donor_id: surviving,
          incoming_donor_id: merged,
          confidence: "possible",
        };

        for (const [table, row, answer] of [
          [
            REDIRECTS,
            { ...pair, merged_donor_id: surviving },
            "23514 donor_merge_redirects_distinct_check",
          ],
          [
            REDIRECTS,
            { ...pair, merged_at: null },
            emptyRefusal(REDIRECTS, "merged_at"),
          ],
          [REDIRECTS, pair, "accepted 1"],
          [
            REDIRECTS,
            { ...pair, surviving_donor_id: third },
            "23505 donor_merge_redirects_pkey",
          ],
          [
            AUDIT,
            { ...decision, merged_donor_id: surviving },
            "23514 donor_merge_audit_distinct_check",
          ],
          [AUDIT, decision, "accepted 1"],
          [
            CANDIDATES,
            { ...candidate, incoming_donor_id: surviving },
            "23514 donor_merge_candidates_distinct_check",
          ],
          [CANDIDATES, candidate, "accepted 1"],
          [CANDIDATES, { ...candidate, confidence: "low" }, "accepted 1"],
          [CANDIDATES, { ...candidate, confidence: "high" }, "accepted 1"],
          ...["exact", "none"].map(
            (confidence) =>
              [
                CANDIDATES,
                { ...candidate, confidence },
                "23514 donor_merge_candidates_confidence_check",
              ] as const,
          ),
        ] as const) {
          await expect(
            insert(table, row),
            `${table} ${JSON.stringify(row)}`,
          ).resolves.toBe(answer);
        }

        await expect(
          db.query(
            `SELECT merged_at = now() AS now FROM public.${REDIRECTS} WHERE merged_donor_id = $1`,
            [merged],
          ),
        ).resolves.toHaveProperty("rows", [{ now: true }]);
      }));

    it("the donor row itself does not show that or into whom it was merged", async () => {
      await expect(
        db.query(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'donors'
              AND column_name IN ('merged_at', 'merged_into_donor_id')`,
        ),
      ).resolves.toHaveProperty("rows", []);
    });

    it("the service role can read, add and change CRM links, table views and donor merges", async () => {
      await expect(
        db.query(
          `SELECT name, privilege
             FROM unnest($1::text[]) AS name, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS privilege
            WHERE NOT has_table_privilege('service_role', 'public.' || name, privilege)`,
          [
            [
              LINKS,
              VIEWS,
              REDIRECTS,
              CANDIDATES,
              AUDIT,
              "crm_table_preference_audit_events",
              "crm_table_tenant_defaults",
              "crm_table_user_preferences",
            ],
          ],
        ),
      ).resolves.toHaveProperty("rows", []);
    });

    it("the functions that write posts, reactions, comments and profiles for the server run for the service role and for no browser role", async () => {
      await expect(
        db.query(
          `SELECT p.proname AS name, count(*)::int AS forms,
                  bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) AS service,
                  bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
                          OR has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS browser
             FROM pg_proc AS p
            WHERE p.pronamespace = 'public'::regnamespace
              AND (p.proname LIKE 'atomic\\_%' OR p.proname = 'decrement_post_comment_count')
            GROUP BY p.proname ORDER BY p.proname`,
        ),
      ).resolves.toHaveProperty(
        "rows",
        [
          "atomic_add_post_comment",
          "atomic_create_post_with_audit",
          "atomic_delete_comment_thread",
          "atomic_delete_post_with_audit",
          "atomic_fire_post",
          "atomic_like_post",
          "atomic_pray_for_post",
          "atomic_unfire_post",
          "atomic_unlike_post",
          "atomic_unpray_for_post",
          "atomic_update_missionary_with_audit",
          "atomic_update_post_with_audit",
          "atomic_update_profile_with_audit",
          "decrement_post_comment_count",
        ].map((name) => ({
          name,
          forms: name === "atomic_delete_comment_thread" ? 2 : 1,
          service: true,
          browser: false,
        })),
      );
    });

    it("the post comment count goes down by one and never below zero", () =>
      inTx(db, async () => {
        const { tenant } = await seedTenant(db, "count");

        const post = await create("posts", {
          tenant_id: tenant,
          title: "News",
          comment_count: 2,
        });

        for (const left of [1, 0, 0]) {
          await expect(
            asService(db, "SELECT public.decrement_post_comment_count($1)", [
              post,
            ]),
          ).resolves.toHaveProperty("ok", true);
          await expect(
            db.query("SELECT comment_count FROM public.posts WHERE id = $1", [
              post,
            ]),
          ).resolves.toHaveProperty("rows", [{ comment_count: left }]);
        }
      }));
  },
);
