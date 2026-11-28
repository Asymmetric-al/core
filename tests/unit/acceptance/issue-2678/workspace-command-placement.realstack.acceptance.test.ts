import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addPartnerHarness } from "./add-partner.harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const NOT_SET_UP = { code: "42501", hint: "worker_record_not_set_up" };

/**
 * AL-2678, WP5 rest part C, ruling 3's second condition: no writer leaves a
 * NULL key, or another worker's key, for a caller it can place, and the
 * commands that write a worker's rows (Add Partner, a ministry update and its
 * withdrawal) place a caller exactly as the workspace's resolver does. On the
 * shared fixture (harness.ts): UM works in A on Party pMA, UM2 on pM2.
 *
 * State 5: UM2's account link names UM's Party, whose worker row's login is
 * UM's. State 6: UM's login also holds a second worker row in A.
 */
describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest part C: Add Partner and the ministry-update commands place a caller by the workspace's five conditions",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const h = addPartnerHarness(db);
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    const submit = (tenant: string) =>
      `select public.submit_ministry_update('${tenant}', null, 'Placed?', '<p>Words</p>', null, 'public', null, false, null, false) r`;
    const withdraw = (tenant: string, post: string) =>
      `select public.withdraw_own_ministry_update('${tenant}', '${post}') r`;
    const rows = async (tenant: string) =>
      (
        await db.query(
          `select (select count(*) from public.donors where tenant_id = $1)::int donors,
                  (select count(*) from public.posts where tenant_id = $1)::int posts,
                  (select count(*) from public.crm_command_logs where tenant_id = $1)::int logs`,
          [tenant],
        )
      ).rows[0];

    it("state 5: a caller whose link names another worker's Party adds no partner and submits no update into that worker's book; each refusal carries worker_record_not_set_up and nothing is written (red: both write under UM's key)", async () => {
      await h.tx(async (id) => {
        await db.query(
          "update public.account_links set party_id = $1 where tenant_id = $2 and user_id = $3",
          [id.pMA, id.TA, id.UM2],
        );
        const before = await rows(id.TA!);
        const who = h.caller(id, "UM2", "mM2", "TA");
        const added = await h.attempt(id, who, h.partner(id.TA!, randomUUID()));
        expect({ code: added.code, hint: added.hint }).toEqual(NOT_SET_UP);
        const update = await h.attempt(id, who, submit(id.TA!));
        expect({ code: update.code, hint: update.hint }).toEqual(NOT_SET_UP);
        const withdrawn = await h.attempt(
          id,
          who,
          withdraw(id.TA!, randomUUID()),
        );
        expect({ code: withdrawn.code, hint: withdrawn.hint }).toEqual(
          NOT_SET_UP,
        );
        expect(await rows(id.TA!)).toEqual(before);
      });
    });

    it("state 6: a caller whose login holds two worker rows adds no partner (it would carry no key) and submits no update; nothing is written (red: Add Partner writes a donor with no key)", async () => {
      await h.tx(async (id) => {
        const second = randomUUID();
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Second row')",
          [second, id.TA],
        );
        await db.query(
          "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, $1)",
          [id.TA, second, id.UM],
        );
        const before = await rows(id.TA!);
        const who = h.caller(id, "UM", "mM", "TA");
        const added = await h.attempt(id, who, h.partner(id.TA!, randomUUID()));
        expect({ code: added.code, hint: added.hint }).toEqual(NOT_SET_UP);
        const update = await h.attempt(id, who, submit(id.TA!));
        expect({ code: update.code, hint: update.hint }).toEqual(NOT_SET_UP);
        expect(await rows(id.TA!)).toEqual(before);
      });
    });

    it("states 1 and 4: no link, or a link to a Party with no worker row, are refused with the same hint (a guard on the existing refusals, now marked)", async () => {
      await h.tx(async (id) => {
        await db.query(
          "delete from public.account_links where tenant_id = $1 and user_id = $2",
          [id.TA, id.UM2],
        );
        const who = h.caller(id, "UM2", "mM2", "TA");
        const added = await h.attempt(id, who, h.partner(id.TA!, randomUUID()));
        expect({ code: added.code, hint: added.hint }).toEqual(NOT_SET_UP);
        const update = await h.attempt(id, who, submit(id.TA!));
        expect({ code: update.code, hint: update.hint }).toEqual(NOT_SET_UP);
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [id.TA, id.UM2, id.pD2],
        );
        const linked = await h.attempt(
          id,
          who,
          h.partner(id.TA!, randomUUID()),
        );
        expect({ code: linked.code, hint: linked.hint }).toEqual(NOT_SET_UP);
      });
    });

    it("a placed caller still adds a partner, which carries their worker's key, and submits an update under it (guard)", async () => {
      await h.tx(async (id) => {
        const who = h.caller(id, "UM", "mM", "TA");
        const added = await h.attempt(id, who, h.partner(id.TA!, randomUUID()));
        expect(added.code).toBeNull();
        const donor = await db.query(
          "select ministry_assignment_id as key from public.donors where id = $1",
          [added.r!.donorId],
        );
        expect(donor.rows[0].key).toBe(id.mA);
        const update = await h.attempt(id, who, submit(id.TA!));
        expect(update.code).toBeNull();
        const post = await db.query(
          "select ministry_assignment_id as key from public.posts where id = $1",
          [update.r],
        );
        expect(post.rows[0].key).toBe(id.mA);
      });
    });
  },
);
