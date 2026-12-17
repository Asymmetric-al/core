import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addPartnerHarness } from "./add-partner.harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  USERS,
  backendPid,
  fixtureIds,
  fixtureSql,
  waitsOrSettles,
  readPgFailure,
} from "./harness";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { readWorkspaceCounts } from "./fixture-counts";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const NOT_SET_UP = { code: "42501", hint: "worker_record_not_set_up" };

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest part C: Add Partner and the ministry-update commands place a caller by the workspace's five conditions",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const h = addPartnerHarness(db);
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const submit = (tenant: string) =>
      `select public.submit_ministry_update('${tenant}', null, 'Placed?', '<p>Words</p>', null, 'public', null, false, null, false) r`;

    const withdraw = (tenant: string, post: string) =>
      `select public.withdraw_own_ministry_update('${tenant}', '${post}') r`;

    const rows = async (tenant: string) =>
      readWorkspaceCounts(
        (
          await db.query(
            `select (select count(*) from public.donors where tenant_id = $1)::int donors,
                  (select count(*) from public.posts where tenant_id = $1)::int posts,
                  (select count(*) from public.crm_command_logs where tenant_id = $1)::int logs`,
            [tenant],
          )
        ).rows[0],
      );

    it("state 5: a caller whose link names another worker's Party adds no partner and submits no update into that worker's book; each refusal carries worker_record_not_set_up and nothing is written (red: both write under UM's key)", async () => {
      await h.tx(async (id) => {
        await db.query(
          "update public.account_links set party_id = $1 where tenant_id = $2 and user_id = $3",
          [id.pMA, id.TA, id.UM2],
        );
        const before = await rows(id.TA);
        const who = h.caller(id, "UM2", "mM2", "TA");
        const added = await h.attempt(id, who, h.partner(id.TA, randomUUID()));
        expect({ code: added.code, hint: added.hint }).toEqual(NOT_SET_UP);
        const update = await h.attempt(id, who, submit(id.TA));
        expect({ code: update.code, hint: update.hint }).toEqual(NOT_SET_UP);

        const withdrawn = await h.attempt(
          id,
          who,
          withdraw(id.TA, randomUUID()),
        );

        expect({ code: withdrawn.code, hint: withdrawn.hint }).toEqual(
          NOT_SET_UP,
        );
        await expect(rows(id.TA)).resolves.toEqual(before);
      });
    });

    it("state 6: a caller's login cannot hold two worker rows (D-18, AL-2678 WP5-Expand: the login is its account link, one per organization, to a Party with one worker row there; a second link or a second worker row for the Party is refused 23505, and a row naming the login only in the retired column places nothing, so Add Partner's donor and the update carry the linked worker's key; red: Add Partner writes a donor with no key)", async () => {
      await h.tx(async (id) => {
        const second = randomUUID();
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Second row')",
          [second, id.TA],
        );
        await db.query("savepoint second_link");

        const link = await db
          .query(
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
            [id.TA, id.UM, second],
          )
          .then(() => ({ code: "inserted", constraint: null }))
          .catch((error: unknown) => {
            const failure = readPgFailure(error);

            return {
              code: failure.code ?? "?",
              constraint: failure.constraint ?? null,
            };
          });

        await db.query("rollback to savepoint second_link");
        expect(link).toEqual({
          code: "23505",
          constraint: "account_links_tenant_user_key",
        });
        await db.query("savepoint second_worker");

        const worker = await db
          .query(
            "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1)",
            [id.TA, id.pMA],
          )
          .then(() => ({ code: "inserted", constraint: null }))
          .catch((error: unknown) => {
            const failure = readPgFailure(error);

            return {
              code: failure.code ?? "?",
              constraint: failure.constraint ?? null,
            };
          });

        await db.query("rollback to savepoint second_worker");
        expect(worker).toEqual({
          code: "23505",
          constraint: "missionaries_tenant_party_key",
        });
        await db.query(
          "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, $1)",
          [id.TA, second, id.UM],
        );
        const who = h.caller(id, "UM", "mM", "TA");
        const added = await h.attempt(id, who, h.partner(id.TA, randomUUID()));
        expect(added.code).toBeNull();

        const donor = await db.query(
          "select ministry_assignment_id as key from public.donors where id = $1",
          [readColumn(added.r, "donorId")],
        );

        expect(readColumn(donor.rows[0], "key")).toBe(id.mA);
        const update = await h.attempt(id, who, submit(id.TA));
        expect(update.code).toBeNull();

        const post = await db.query(
          "select ministry_assignment_id as key from public.posts where id = $1",
          [update.r],
        );

        expect(readColumn(post.rows[0], "key")).toBe(id.mA);
      });
    });

    it("states 1 and 4: no link, or a link to a Party with no worker row, are refused with the same hint (a guard on the existing refusals, now marked)", async () => {
      await h.tx(async (id) => {
        await db.query(
          "delete from public.account_links where tenant_id = $1 and user_id = $2",
          [id.TA, id.UM2],
        );
        const who = h.caller(id, "UM2", "mM2", "TA");
        const added = await h.attempt(id, who, h.partner(id.TA, randomUUID()));
        expect({ code: added.code, hint: added.hint }).toEqual(NOT_SET_UP);
        const update = await h.attempt(id, who, submit(id.TA));
        expect({ code: update.code, hint: update.hint }).toEqual(NOT_SET_UP);
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [id.TA, id.UM2, id.pD2],
        );

        const linked = await h.attempt(id, who, h.partner(id.TA, randomUUID()));

        expect({ code: linked.code, hint: linked.hint }).toEqual(NOT_SET_UP);
      });
    });

    it("a placed caller still adds a partner, which carries their worker's key, and submits an update under it (guard)", async () => {
      await h.tx(async (id) => {
        const who = h.caller(id, "UM", "mM", "TA");
        const added = await h.attempt(id, who, h.partner(id.TA, randomUUID()));
        expect(added.code).toBeNull();

        const donor = await db.query(
          "select ministry_assignment_id as key from public.donors where id = $1",
          [readColumn(added.r, "donorId")],
        );

        expect(readColumn(donor.rows[0], "key")).toBe(id.mA);
        const update = await h.attempt(id, who, submit(id.TA));
        expect(update.code).toBeNull();

        const post = await db.query(
          "select ministry_assignment_id as key from public.posts where id = $1",
          [update.r],
        );

        expect(readColumn(post.rows[0], "key")).toBe(id.mA);
      });
    });

    type Relink = (c: Client, id: Record<string, string>) => Promise<void>;

    const RELINKS = {
      "staff unlink the caller's worker": async (c, id) => {
        await c.query(
          "delete from public.account_links where tenant_id = $1 and user_id = $2",
          [id.TA, id.UM],
        );
      },
      "staff move the caller's login to another worker": async (c, id) => {
        await c.query(
          "update public.account_links set party_id = $3 where tenant_id = $1 and user_id = $2",
          [id.TA, id.UM, id.pM2],
        );
      },
      "staff link a second login to the caller's worker's Party": async (
        c,
        id,
      ) => {
        await c.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
          [id.TA, id.US, id.pMA],
        );
      },
      "staff set the caller's worker's login to another login": async (
        c,
        id,
      ) => {
        await c.query(
          "update public.account_links set user_id = $3 where tenant_id = $1 and user_id = $2",
          [id.TA, id.UM, id.US],
        );
      },
    } satisfies Record<string, Relink>;

    const COMMANDS = {
      "Add Partner": {
        sql: (id: Record<string, string>) =>
          h.partner(readText(id.TA), randomUUID()),
        written:
          "select count(*)::int n from public.donors where tenant_id = $1 and name = 'Partner Pat'",
      },
      "a ministry update": {
        sql: (id: Record<string, string>) =>
          `select public.submit_ministry_update('${id.TA}', null, 'Raced', '<p>Words</p>', null, 'public', null, false, null, false) r`,
        written:
          "select count(*)::int n from public.posts where tenant_id = $1 and title = 'Raced'",
      },
    } as const;

    function isCommand(label: string): label is keyof typeof COMMANDS {
      return Object.hasOwn(COMMANDS, label);
    }

    function isRelink(label: string): label is keyof typeof RELINKS {
      return Object.hasOwn(RELINKS, label);
    }

    const CASES = Object.keys(COMMANDS).flatMap((command) => {
      if (!isCommand(command)) {
        throw new Error(`Unknown command ${command}`);
      }

      return Object.keys(RELINKS).map(
        (relink): [keyof typeof COMMANDS, string] => [command, relink],
      );
    });

    async function removeFixture(id: Record<string, string>) {
      for (const sql of [
        "delete from public.audit_logs where tenant_id = any($1::uuid[])",
        "delete from public.posts where tenant_id = any($1::uuid[])",
        "delete from public.crm_command_logs where tenant_id = any($1::uuid[])",
        "delete from public.donor_feed_preferences where tenant_id = any($1::uuid[])",
        "delete from public.follows where tenant_id = any($1::uuid[])",
        "delete from public.donor_activities where tenant_id = any($1::uuid[])",
        "delete from public.donor_pledges where tenant_id = any($1::uuid[])",
        "delete from public.donations where tenant_id = any($1::uuid[])",
        "delete from public.giving_target_entity_locks where tenant_id = any($1::uuid[])",
        "delete from public.account_links where tenant_id = any($1::uuid[])",
        "delete from public.donors where tenant_id = any($1::uuid[])",
        "delete from public.missionaries where tenant_id = any($1::uuid[])",
        "delete from public.parties where tenant_id = any($1::uuid[])",
        "delete from public.legal_entities where tenant_id = any($1::uuid[])",
        "delete from authz.memberships where tenant_id = any($1::uuid[])",
        "delete from public.tenants where id = any($1::uuid[])",
      ]) {
        await db.query(sql, [[id.TA, id.TB]]);
      }

      await db.query("delete from auth.users where id = any($1::uuid[])", [
        USERS.map((k) => id[k]),
      ]);
    }

    it.each(CASES)(
      "two sessions: %s while %s under the ministry_assignment_key lock and commits is refused 42501 worker_record_not_set_up, and nothing is written (C1; D-18, AL-2678 worker-keys expand: derivation triggers ended per docs/security/tenant-guard.md so the test holder takes ministry_assignment_key explicitly to prove the commands still wait on that lock before reading placement)",
      async (command, relink) => {
        const id: ReturnType<typeof fixtureIds> & Record<string, string> =
          fixtureIds();

        const holder = new Client({ connectionString: ADMIN_URL });
        const callerClient = new Client({ connectionString: ADMIN_URL });
        await db.query(fixtureSql(id));

        let outcome: Promise<{ code: string; hint: string | null }> | null =
          null;

        try {
          await holder.connect();
          await callerClient.connect();
          const holderPid = await backendPid(holder);
          const callerPid = await backendPid(callerClient);
          await holder.query("begin");
          await holder.query(
            "select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ministry_assignment_key'), pg_catalog.hashtext($1::text || ':' || $2::text))",
            [id.TA, id.UM],
          );

          if (!isRelink(relink)) {
            throw new Error("Unknown relink case");
          }

          const changeLink = RELINKS[relink];

          await changeLink(holder, id);
          await callerClient.query("begin");
          await callerClient.query("set local role authenticated");
          await callerClient.query(
            "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
            [
              JSON.stringify({ sub: id.UM, role: "authenticated" }),
              JSON.stringify({
                "x-asym-tenant": id.TA,
                "x-asym-assignment": id.mM,
              }),
            ],
          );
          await callerClient.query("savepoint raced");

          const raceAnswer = async () => {
            try {
              await callerClient.query(COMMANDS[command].sql(id));

              return { code: "answered", hint: null };
            } catch (error) {
              const failure = readPgFailure(error);

              return { code: failure.code ?? "?", hint: failure.hint ?? null };
            }
          };

          outcome = raceAnswer();

          await waitsOrSettles(db, outcome, callerPid, holderPid);
          await holder.query("commit");
          const got = await outcome;

          if (got.code !== "answered") {
            await callerClient.query("rollback to savepoint raced");
          }

          await callerClient.query("reset role");

          const written = await callerClient.query(COMMANDS[command].written, [
            id.TA,
          ]);

          expect({
            outcome: got,
            written: readColumn(written.rows[0], "n"),
          }).toEqual({
            outcome: NOT_SET_UP,
            written: 0,
          });
        } finally {
          await holder.query("rollback").catch(() => undefined);

          if (outcome) {
            await outcome;
          }

          await callerClient.query("rollback").catch(() => undefined);
          await holder.end().catch(() => undefined);
          await callerClient.end().catch(() => undefined);
          await removeFixture(id);
        }
      },
    );
  },
);
