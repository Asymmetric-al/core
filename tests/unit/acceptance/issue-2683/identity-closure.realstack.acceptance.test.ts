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
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import {
  asCaller as asEveCaller,
  eveOrg,
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import { commitment } from "../issue-2685/monthly-commitment-fixture";
import {
  answer,
  answered,
  asPerson,
  asServer,
  authServerBans,
  authServerDeletes,
  claim,
  closeAccount,
  connect,
  donor,
  donorLogin,
  donorLoginZone,
  finish,
  issueCode,
  login,
  member,
  proveCode,
  said,
  session,
  setting,
  value,
} from "./identity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "a person closes their account, and an operator locks a login (AL-2683, ADR-0239)",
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

    async function proved(user: string) {
      const own = await session(db, user);
      await expect(issueCode(db, user, own, "12345678")).resolves.toMatchObject(
        {
          issued: true,
        },
      );
      await expect(proveCode(db, user, own, "12345678")).resolves.toBe(true);

      return own;
    }

    it("keeps erasure disabled until its activation migration", () =>
      inTx(db, async () => {
        for (const name of ["public", "tenant_guard"]) {
          await expect(
            value(
              db,
              "has_function_privilege('authenticated', $1, 'execute')",
              [`${name}.erase_person(uuid,uuid,uuid,text)`],
            ),
          ).resolves.toBe(false);
        }
      }));

    it("closes the login everywhere and leaves each organization's record as it was", () =>
      inTx(db, async () => {
        const { A, B } = await setting(db);
        const person = await login(db);
        const here = await donor(db, A, { user: person.id });
        const there = await donor(db, B, { user: person.id });

        const before = [
          await rowOf("public.parties", here.party),
          await rowOf("public.donors", there.donor),
        ];

        const live = await commitment(db, A, { donor: here.donor });
        const own = await proved(person.id);
        const elsewhere = await session(db, person.id);

        const result = answer.parse(
          answered(await closeAccount(db, person.id, own)),
        );

        expect(result).toMatchObject({
          outcome: "closed",
          organizations: 2,
          memberships_ended: 2,
          gifts_stopping: 1,
          gifts_to_stop: 0,
        });
        await expect(
          rowOf("public.profiles", person.id),
        ).resolves.toMatchObject({
          email: null,
          first_name: null,
          last_name: null,
          full_name: null,
          phone: null,
          closed_at: expect.stringMatching(/^\d{4}-/) as unknown,
        });
        await expect(
          count("public.account_links WHERE user_id = $1", [person.id]),
        ).resolves.toBe(0);
        await expect(
          count("authz.memberships WHERE user_id = $1 AND NOT is_active", [
            person.id,
          ]),
        ).resolves.toBe(2);
        expect([
          await rowOf("public.parties", here.party),
          await rowOf("public.donors", there.donor),
        ]).toEqual(before);
        await expect(
          rowOf("public.recurring_groups", live.group),
        ).resolves.toMatchObject({
          commitment_status: "stop_pending",
          cancel_kind: "donor",
          cancel_user_id: person.id,
        });
        await expect(
          count("auth.sessions WHERE id = $1", [elsewhere]),
        ).resolves.toBe(0);
        await expect(
          count(
            "public.audit_logs WHERE tenant_id IS NULL AND action = 'account_closed' AND user_id = $1",
            [person.id],
          ),
        ).resolves.toBe(1);

        const [work] = await claim(
          db,
          "soft_delete_login",
          String(result.login_obligation_id),
        );

        if (!work) {
          throw new Error("nothing was owed");
        }

        await expect(finish(db, work, "auth_server_down")).resolves.toBe(
          "open",
        );
        expect(answered(await closeAccount(db, person.id, own))).toMatchObject({
          outcome: "already_closed",
          login_obligation_id: work.obligation_id,
        });
        const [again] = await claim(db, "soft_delete_login");

        if (!again) {
          throw new Error("the work was lost");
        }

        await authServerDeletes(db, person.id);
        await expect(finish(db, again)).resolves.toBe("done");
        await expect(
          count("auth.sessions WHERE user_id = $1", [person.id]),
        ).resolves.toBe(0);
        await expect(
          count("auth.users WHERE id = $1", [person.id]),
        ).resolves.toBe(1);
      }));

    it("retries when a claim adds a link in a membership tenant during the gift scan", () =>
      inTx(db, async () => {
        const { A, B } = await setting(db);
        const person = await login(db);
        const here = await donor(db, A, { user: person.id });
        const there = await donor(db, B);
        await member(db, B, person.id, "donor");
        await commitment(db, A, { donor: here.donor, status: "pending" });
        const missed = await commitment(db, B, { donor: there.donor });
        const own = await proved(person.id);

        await db.query(`
          CREATE FUNCTION pg_temp.claim_during_stop() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            INSERT INTO public.account_links(tenant_id, user_id, party_id, linked_via)
            VALUES ('${B.tenant}', NEW.user_id, '${there.party}', 'account_claim');
            RETURN NEW;
          END $$;
          CREATE TRIGGER late_claim AFTER INSERT ON private.identity_obligations
          FOR EACH ROW WHEN (NEW.kind = 'stop_gift') EXECUTE FUNCTION pg_temp.claim_during_stop()
        `);
        expect(said(await closeAccount(db, person.id, own))).toMatch(
          /account_changed/,
        );
        await expect(
          count("private.account_closures WHERE user_id=$1", [person.id]),
        ).resolves.toBe(0);
        await db.query(
          "DROP TRIGGER late_claim ON private.identity_obligations",
        );
        await db.query(
          "INSERT INTO public.account_links(tenant_id, user_id, party_id, linked_via) VALUES ($1,$2,$3,'account_claim')",
          [B.tenant, person.id, there.party],
        );
        expect(answered(await closeAccount(db, person.id, own))).toMatchObject({
          gifts_stopping: 1,
          gifts_to_stop: 1,
        });
        await expect(
          rowOf("public.recurring_groups", missed.group),
        ).resolves.toMatchObject({ commitment_status: "stop_pending" });
      }));

    it("keeps the stop for a signed-in checkout without a donor until the first invoice arrives", () =>
      inTx(db, async () => {
        const { A, B } = await setting(db);
        const person = await login(db);
        const other = await login(db);
        const record = await donor(db, A, { user: person.id });
        const pending = await commitment(db, A, { status: "pending" });
        const separate = await commitment(db, B, { status: "pending" });
        const unrelated = await commitment(db, A, { status: "pending" });

        await db.query(
          `INSERT INTO public.recurring_intake_contacts (tenant_id, group_id, email, actor_user_id, email_confirmed)
           VALUES ($1, $2, 'same@example.test', $3, true),
                  ($4, $5, 'same@example.test', $3, true),
                  ($1, $6, 'same@example.test', $7, true)`,
          [
            A.tenant,
            pending.group,
            person.id,
            B.tenant,
            separate.group,
            unrelated.group,
            other.id,
          ],
        );

        expect(
          answered(await closeAccount(db, person.id, await proved(person.id))),
        ).toMatchObject({
          gifts_stopping: 0,
          gifts_to_stop: 2,
        });

        const retry = "SELECT public.retry_identity_stops(10) AS r";

        expect(answered(await asServer(db, retry))).toMatchObject({ open: 2 });
        await expect(
          count(
            "private.identity_obligations WHERE kind = 'stop_gift' AND gift_id = $1",
            [unrelated.group],
          ),
        ).resolves.toBe(0);
        await db.query(
          "UPDATE public.recurring_groups SET donor_id = $2, commitment_status = 'active' WHERE id = $1",
          [pending.group, record.donor],
        );
        await db.query(
          "UPDATE private.identity_obligations SET next_at = now()",
        );
        expect(answered(await asServer(db, retry))).toMatchObject({
          stopped: 1,
          open: 1,
        });
        await expect(
          rowOf("public.recurring_groups", pending.group),
        ).resolves.toMatchObject({
          commitment_status: "stop_pending",
          cancel_user_id: person.id,
        });
        await expect(
          count(
            "private.identity_obligations WHERE kind = 'stop_gift' AND done_at IS NULL AND gift_id = $1",
            [separate.group],
          ),
        ).resolves.toBe(1);
      }));

    it("a stop survives activation of a monthly gift without a resolved donor", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await login(db);
        await member(db, A, person.id, "donor");

        const pending = await commitment(db, A, { status: "pending" });

        await db.query(
          `INSERT INTO public.recurring_intake_contacts (tenant_id, group_id, email, actor_user_id, email_confirmed)
           VALUES ($1, $2, 'same@example.test', $3, true)`,
          [A.tenant, pending.group, person.id],
        );
        expect(
          answered(await closeAccount(db, person.id, await proved(person.id))),
        ).toMatchObject({ gifts_to_stop: 1 });
        await authServerDeletes(db, person.id);
        await db.query(
          "UPDATE public.recurring_groups SET donor_id=NULL, commitment_status='active' WHERE id=$1",
          [pending.group],
        );
        await db.query("UPDATE private.identity_obligations SET next_at=now()");
        const retry = "SELECT public.retry_identity_stops(10) AS r";
        expect(answered(await asServer(db, retry))).toMatchObject({
          stopped: 1,
          open: 0,
        });
        expect(answered(await asServer(db, retry))).toMatchObject({
          stopped: 0,
          open: 0,
        });
        await expect(
          rowOf("public.recurring_groups", pending.group),
        ).resolves.toMatchObject({
          commitment_status: "stop_pending",
          cancel_user_id: person.id,
          donor_id: null,
        });
        await expect(
          count(
            "public.recurring_provider_ops WHERE group_id = $1 AND request_kind = 'cancel_subscription'",
            [pending.group],
          ),
        ).resolves.toBe(1);
      }));

    it("recovers a pending checkout that commits just after the closure scan", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await login(db);
        const pending = await commitment(db, A, { status: "pending" });

        answered(await closeAccount(db, person.id, await proved(person.id)));
        await db.query(
          `INSERT INTO public.recurring_intake_contacts (tenant_id, group_id, email, actor_user_id, email_confirmed)
           VALUES ($1, $2, 'pending@example.test', $3, true)`,
          [A.tenant, pending.group, person.id],
        );
        expect(
          answered(
            await asServer(db, "SELECT public.retry_identity_stops(10) AS r"),
          ),
        ).toMatchObject({ open: 1 });
        await expect(
          count(
            "private.identity_obligations WHERE kind = 'stop_gift' AND cause = 'closure' AND user_id = $1 AND gift_id = $2",
            [person.id, pending.group],
          ),
        ).resolves.toBe(1);
      }));

    it("refuses a signed-in person who calls the database directly, whatever login they name", () =>
      inTx(db, async () => {
        const person = await login(db);
        const own = await session(db, person.id);
        await issueCode(db, person.id, own, "12345678");
        await expect(proveCode(db, person.id, own, "12345678")).resolves.toBe(
          true,
        );

        const direct = await asPerson(
          db,
          { sub: person.id, session_id: own },
          "SELECT public.close_account($1, $2) AS r",
          [person.id, own],
        );

        expect(said(direct)).toMatch(
          /permission denied for function close_account/,
        );
        await expect(
          rowOf("public.profiles", person.id),
        ).resolves.toMatchObject({
          closed_at: null,
        });
      }));

    it("acknowledges the same code after a lost reply without extending proof", () =>
      inTx(db, async () => {
        const person = await login(db);
        const own = await session(db, person.id);
        const other = await session(db, person.id);
        const prove = () => proveCode(db, person.id, own, "12345678");

        await issueCode(db, person.id, own, "12345678");
        await expect(prove()).resolves.toBe(true);

        const recorded = () =>
          value(
            db,
            "proved_at::text FROM private.closure_codes WHERE user_id = $1 AND ended_at IS NULL",
            [person.id],
          );

        const original = await recorded();

        await expect(proveCode(db, person.id, other, "12345678")).resolves.toBe(
          false,
        );
        await expect(proveCode(db, person.id, own, "87654321")).resolves.toBe(
          false,
        );
        await expect(prove()).resolves.toBe(true);
        await expect(recorded()).resolves.toBe(original);

        await db.query(
          "UPDATE private.closure_codes SET created_at = now() - interval '11 minutes' WHERE user_id = $1",
          [person.id],
        );
        await expect(prove()).resolves.toBe(false);
      }));

    it("needs a code from the same session, entered within ten minutes, and uses it once", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await login(db);
        await donor(db, A, { user: person.id });
        const own = await session(db, person.id);
        const other = await session(db, person.id);

        const refused = async (from: string) =>
          expect(said(await closeAccount(db, person.id, from))).toMatch(
            /Enter the code/,
          );

        await refused(own);
        await expect(
          issueCode(db, person.id, own, "12345678"),
        ).resolves.toMatchObject({
          mailbox: person.email,
        });
        await refused(own);
        await expect(proveCode(db, person.id, other, "12345678")).resolves.toBe(
          false,
        );
        await expect(proveCode(db, person.id, own, "12345678")).resolves.toBe(
          true,
        );
        await refused(other);
        await db.query(
          "UPDATE private.closure_codes SET proved_at = now() - interval '11 minutes'",
        );
        await refused(own);
        expect(said(await closeAccount(db, person.id, randomUUID()))).toMatch(
          /Sign in/,
        );
        await expect(
          rowOf("public.profiles", person.id),
        ).resolves.toMatchObject({
          closed_at: null,
        });
      }));

    it("ends a code after five wrong tries and limits how often one is sent", () =>
      inTx(db, async () => {
        await setting(db);
        const person = await login(db);
        const own = await session(db, person.id);
        await issueCode(db, person.id, own, "12345678");
        await expect(
          issueCode(db, person.id, own, "87654321"),
        ).resolves.toEqual({
          issued: false,
          reason: "too_many",
        });

        for (let wrong = 0; wrong < 5; wrong += 1) {
          await expect(proveCode(db, person.id, own, "00000000")).resolves.toBe(
            false,
          );
        }

        await expect(proveCode(db, person.id, own, "12345678")).resolves.toBe(
          false,
        );

        for (let sent = 1; sent < 5; sent += 1) {
          await db.query(
            "UPDATE private.closure_codes SET created_at = created_at - interval '2 minutes'",
          );
          await expect(
            issueCode(db, person.id, own, "12345678"),
          ).resolves.toMatchObject({ issued: true });
        }

        await db.query(
          "UPDATE private.closure_codes SET created_at = created_at - interval '2 minutes'",
        );
        await expect(
          issueCode(db, person.id, own, "12345678"),
        ).resolves.toEqual({
          issued: false,
          reason: "too_many",
        });
        await expect(
          issueCode(db, person.id, randomUUID(), "12345678"),
        ).resolves.toEqual({ issued: false, reason: "no_session" });
      }));

    it("is refused for the last administrator, and changes nothing then", () =>
      inTx(db, async () => {
        const { A, B, admin } = await setting(db);
        await donor(db, B, { user: admin.user });
        const own = await proved(admin.user);
        expect(said(await closeAccount(db, admin.user, own))).toMatch(
          /last administrator/,
        );
        await expect(
          count("public.account_links WHERE user_id = $1", [admin.user]),
        ).resolves.toBe(1);
        const second = await login(db);
        await member(db, A, second.id, "admin");
        expect(answered(await closeAccount(db, admin.user, own))).toMatchObject(
          { outcome: "closed" },
        );
      }));

    it("closes one donor account when the login serves one organization, with a code to the donor's mailbox", () =>
      inTx(db, async () => {
        const { A, B } = await setting(db);
        await donorLoginZone(db);
        const mailbox = uniqueEmail("giver");
        const here = await donorLogin(db, A, mailbox);
        const there = await donorLogin(db, B, mailbox);
        await donor(db, A, { user: here.id, email: mailbox });
        await donor(db, B, { user: there.id, email: mailbox });
        const own = await session(db, here.id);
        await expect(
          issueCode(db, here.id, own, "12345678"),
        ).resolves.toMatchObject({
          mailbox,
        });
        await proveCode(db, here.id, own, "12345678");
        expect(answered(await closeAccount(db, here.id, own))).toMatchObject({
          organizations: 1,
        });
        await expect(rowOf("public.profiles", there.id)).resolves.toMatchObject(
          {
            closed_at: null,
            first_name: "Robin",
          },
        );
        await expect(
          count("public.account_links WHERE user_id = $1", [there.id]),
        ).resolves.toBe(1);
        const [work] = await claim(db, "soft_delete_login");

        if (!work) {
          throw new Error("nothing was owed");
        }

        await authServerDeletes(db, here.id);
        await expect(finish(db, work)).resolves.toBe("done");
        await expect(
          count("private.donor_logins WHERE mailbox = $1 AND tenant_id = $2", [
            mailbox,
            A.tenant,
          ]),
        ).resolves.toBe(0);
        await expect(
          count("private.donor_logins WHERE mailbox = $1 AND tenant_id = $2", [
            mailbox,
            B.tenant,
          ]),
        ).resolves.toBe(1);
      }));

    it("leaves a monthly gift that another person of a shared record set up", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const one = await login(db);
        const two = await login(db);
        const record = await donor(db, A, { user: one.id });
        await connect(db, A, record.party, two.id, "donor");
        const mine = await commitment(db, A, { donor: record.donor });
        const theirs = await commitment(db, A, { donor: record.donor });

        for (const [group, user] of [
          [mine.group, one.id],
          [theirs.group, two.id],
        ]) {
          await db.query(
            `INSERT INTO public.recurring_intake_contacts (tenant_id, group_id, email, actor_user_id, email_confirmed)
             VALUES ($1, $2, 'giver@example.test', $3, true)`,
            [A.tenant, group, user],
          );
        }

        answered(await closeAccount(db, one.id, await proved(one.id)));
        await expect(
          rowOf("public.recurring_groups", mine.group),
        ).resolves.toMatchObject({ commitment_status: "stop_pending" });
        await expect(
          rowOf("public.recurring_groups", theirs.group),
        ).resolves.toMatchObject({ commitment_status: "active" });
      }));

    it("stops a monthly gift that the person set up before their donor account had its own login", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        await donorLoginZone(db);
        const before = await login(db);
        const other = await login(db);
        const own = await donorLogin(db, A, before.email);
        const record = await donor(db, A, { user: own.id });

        await connect(db, A, record.party, other.id, "donor");

        const mine = await commitment(db, A, { donor: record.donor });

        await db.query(
          `INSERT INTO public.recurring_intake_contacts (tenant_id, group_id, email, actor_user_id, email_confirmed)
           VALUES ($1, $2, 'giver@example.test', $3, true)`,
          [A.tenant, mine.group, before.id],
        );

        answered(await closeAccount(db, own.id, await proved(own.id)));

        await expect(
          rowOf("public.recurring_groups", mine.group),
        ).resolves.toMatchObject({ commitment_status: "stop_pending" });
      }));

    it("doesn't take a person's second login for another person", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        await donorLoginZone(db);
        const first = await login(db);
        const own = await donorLogin(db, A, first.email);
        const record = await donor(db, A, { user: own.id });

        await connect(db, A, record.party, first.id, "donor");

        const gift = await commitment(db, A, { donor: record.donor });

        answered(await closeAccount(db, own.id, await proved(own.id)));

        await expect(
          rowOf("public.recurring_groups", gift.group),
        ).resolves.toMatchObject({ commitment_status: "stop_pending" });
      }));

    it("takes no write to a closed profile from a token that is still valid", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await login(db);
        await donor(db, A, { user: person.id });
        const own = await proved(person.id);
        answered(await closeAccount(db, person.id, own));

        const result = await asPerson(
          db,
          { sub: person.id, session_id: own },
          'SELECT public.update_own_profile($1, \'{"first_name": "Robin"}\') AS r',
          [A.tenant],
        );

        expect(result.ok).toBe(false);
        expect(
          said(
            await attempt(
              db,
              "UPDATE public.profiles SET closed_at = NULL WHERE id = $1",
              [person.id],
            ),
          ),
        ).toMatch(/profile_is_closed/);
      }));

    it("owes the images under every organization's folder", () =>
      inTx(db, async () => {
        const { A, B } = await setting(db);
        const person = await login(db);
        await donor(db, A, { user: person.id });

        for (const side of [A, B]) {
          await db.query(
            "INSERT INTO storage.objects (bucket_id, name) VALUES ('profiles', $1)",
            [`avatars/${side.tenant}/${person.id}/me.png`],
          );
        }

        answered(await closeAccount(db, person.id, await proved(person.id)));
        await expect(claim(db, "remove_images")).resolves.toHaveLength(2);
      }));

    const LOCK = "SELECT public.lock_login($1, $2) AS r";

    async function operator() {
      const person = await login(db);
      await db.query(
        "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'test', 'test')",
        [person.id],
      );

      return { ...person, session: await session(db, person.id) };
    }

    it("requires the listed operator to have a live session and refuses a lock immediately", () =>
      inTx(db, async () => {
        const responder = await operator();
        const retiring = await operator();

        const caller = {
          sub: retiring.id,
          aal: "aal2",
          session_id: retiring.session,
        };

        await db.query("delete from auth.sessions where id=$1", [
          retiring.session,
        ]);
        expect(
          said(
            await asPerson(db, caller, LOCK, [retiring.id, "Confirm session"]),
          ),
        ).toMatch(/live operator session/);

        const active = await session(db, retiring.id);

        expect(
          answered(
            await asPerson(
              db,
              { sub: responder.id, aal: "aal2", session_id: responder.session },
              LOCK,
              [retiring.id, "Retire login"],
            ),
          ),
        ).toMatchObject({ outcome: "lock_recorded" });
        expect(
          said(
            await asPerson(db, { ...caller, session_id: active }, LOCK, [
              retiring.id,
              "Confirm session",
            ]),
          ),
        ).toMatch(/live operator session/);

        const replacement = await session(db, retiring.id);

        expect(
          said(
            await asPerson(db, { ...caller, session_id: replacement }, LOCK, [
              retiring.id,
              "Confirm session",
            ]),
          ),
        ).toMatch(/live operator session/);
      }));

    it("refuses a locked operator's Eve commands and reads on a live session, and admits an unlocked one", () =>
      inTx(db, async () => {
        const responder = await operator();
        const tenant = await eveOrg(db, "login lock");
        const locked = await verifiedOperator(db, tenant);
        const unlocked = await verifiedOperator(db, tenant);
        await db.query(
          `INSERT INTO public.eve_notification_channel_configs
             (tenant_id, channel, minimum_severity, destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds, policy_version)
           VALUES ($1, 'email', 'medium', 'platform-owners', 21600, 3, 60, 1)`,
          [tenant],
        );

        const write = async (who: typeof locked, enabled: boolean) =>
          await asEveCaller(
            db,
            who,
            "SELECT public.set_eve_notification_channel('email', $1, NULL, NULL, NULL, gen_random_uuid()) AS r",
            [enabled],
          );

        const read = async (who: typeof locked) =>
          await asEveCaller(
            db,
            who,
            "SELECT public.read_eve_model_policy_versions($1, 1, 1) AS r",
            [tenant],
          );

        const emailEnabled = async () =>
          await value(
            db,
            "enabled FROM public.eve_notification_channel_configs WHERE tenant_id = $1 AND channel = 'email'",
            [tenant],
          );

        await expect(write(locked, true)).resolves.toMatchObject({ ok: true });
        await expect(read(locked)).resolves.toMatchObject({ ok: true });
        await expect(emailEnabled()).resolves.toBe(true);

        expect(
          answered(
            await asPerson(
              db,
              { sub: responder.id, aal: "aal2", session_id: responder.session },
              LOCK,
              [locked.user, "Stolen laptop"],
            ),
          ),
        ).toMatchObject({ outcome: "lock_recorded" });

        const refused = {
          ok: false,
          code: "42501",
          message: "platform: a live operator session is required",
        };

        await expect(write(locked, false)).resolves.toMatchObject(refused);
        await expect(read(locked)).resolves.toMatchObject(refused);
        await expect(emailEnabled()).resolves.toBe(true);
        await expect(
          count("auth.sessions WHERE user_id = $1", [locked.user]),
        ).resolves.toBe(2);

        await expect(read(unlocked)).resolves.toMatchObject({ ok: true });
        await expect(write(unlocked, false)).resolves.toMatchObject({
          ok: true,
        });
        await expect(emailEnabled()).resolves.toBe(false);
      }));

    it("hides every Eve row from a locked operator who selects it directly on a live session", () =>
      inTx(db, async () => {
        const responder = await operator();
        const tenant = await eveOrg(db, "login lock rows");
        const locked = await verifiedOperator(db, tenant);
        const unlocked = await verifiedOperator(db, tenant);
        await db.query(
          `INSERT INTO public.eve_notification_channel_configs
             (tenant_id, channel, minimum_severity, destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds, policy_version)
           VALUES ($1, 'email', 'medium', 'platform-owners', 21600, 3, 60, 1)`,
          [tenant],
        );

        const seen = async (who: typeof locked) => ({
          verified: answered(
            await asEveCaller(
              db,
              who,
              "SELECT authz.caller_is_verified_operator() AS r",
            ),
          ),
          rows: answered(
            await asEveCaller(
              db,
              who,
              "SELECT count(*)::int AS r FROM public.eve_notification_channel_configs WHERE tenant_id = $1",
              [tenant],
            ),
          ),
        });

        await expect(seen(locked)).resolves.toEqual({
          verified: true,
          rows: 1,
        });

        expect(
          answered(
            await asPerson(
              db,
              { sub: responder.id, aal: "aal2", session_id: responder.session },
              LOCK,
              [locked.user, "Stolen laptop"],
            ),
          ),
        ).toMatchObject({ outcome: "lock_recorded" });

        await expect(seen(locked)).resolves.toEqual({
          verified: false,
          rows: 0,
        });
        await expect(
          count("auth.sessions WHERE user_id = $1", [locked.user]),
        ).resolves.toBeGreaterThan(0);
        await expect(seen(unlocked)).resolves.toEqual({
          verified: true,
          rows: 1,
        });
      }));

    it("locks a login for an operator with a second factor and a reason", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await login(db);
        const record = await donor(db, A, { user: person.id });
        await session(db, person.id);
        const op = await operator();

        const as = (aal: string) => ({
          sub: op.id,
          session_id: op.session,
          aal,
        });

        expect(
          said(
            await asPerson(db, as("aal1"), LOCK, [
              person.id,
              "Stolen password",
            ]),
          ),
        ).toMatch(/second factor/);
        expect(
          said(await asPerson(db, as("aal2"), LOCK, [person.id, "\u00A0"])),
        ).toMatch(/reason/);
        expect(
          said(await asPerson(db, as("aal2"), LOCK, [op.id, "Mine"])),
        ).toMatch(/own login/);
        expect(
          said(
            await asPerson(db, { ...as("aal2"), sub: person.id }, LOCK, [
              op.id,
              "Mine",
            ]),
          ),
        ).toMatch(/not a platform operator/);

        const profile = await rowOf("public.profiles", person.id);

        const result = answer.parse(
          answered(
            await asPerson(db, as("aal2"), LOCK, [
              person.id,
              "Stolen password",
            ]),
          ),
        );

        await expect(rowOf("public.profiles", person.id)).resolves.toEqual(
          profile,
        );
        await expect(
          rowOf("authz.memberships", record.membership ?? ""),
        ).resolves.toMatchObject({ is_active: true });
        await expect(
          count("public.account_links WHERE user_id = $1", [person.id]),
        ).resolves.toBe(1);
        await expect(
          count("auth.sessions WHERE user_id = $1", [person.id]),
        ).resolves.toBe(0);
        await expect(
          count(
            "public.audit_logs WHERE tenant_id IS NULL AND action = 'login_locked' AND user_id = $1 AND resource_id = $2 AND details ->> 'reason' = 'Stolen password'",
            [op.id, person.id],
          ),
        ).resolves.toBe(1);

        const [work] = await claim(
          db,
          "ban_login",
          String(result.login_obligation_id),
        );

        if (!work) {
          throw new Error("nothing was owed");
        }

        await expect(finish(db, work)).resolves.toBe("open");
        const [again] = await claim(db, "ban_login", work.obligation_id);

        if (!again) {
          throw new Error("the work was lost");
        }

        await session(db, person.id);
        await authServerBans(db, person.id);
        await expect(finish(db, again)).resolves.toBe("done");
        await expect(
          count("auth.sessions WHERE user_id = $1", [person.id]),
        ).resolves.toBe(0);
      }));

    it("shows what is still owed, and gives the code calls to the server alone", () =>
      inTx(db, async () => {
        const { A } = await setting(db);
        const person = await login(db);
        await donor(db, A, { user: person.id });
        answered(await closeAccount(db, person.id, await proved(person.id)));

        const health = await asServer(
          db,
          "SELECT to_jsonb(h) AS r FROM public.identity_obligation_health() AS h",
        );

        expect(answered(health)).toMatchObject({
          kind: "soft_delete_login",
          open_count: 1,
        });
        await role(db, "authenticated");

        for (const call of [
          "issue_closure_code(gen_random_uuid(), gen_random_uuid(), '')",
          "prove_closure_code(gen_random_uuid(), gen_random_uuid(), '')",
          "identity_obligation_health()",
        ]) {
          expect(
            said(await attempt(db, `SELECT public.${call}`)),
            call,
          ).toMatch(/permission denied/);
        }

        await role(db, null);
      }));
  },
);
