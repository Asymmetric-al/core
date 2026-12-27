import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import { readRow, readRowId, readRows, readText } from "./postgres-result";
import { asCaller, staff } from "./wp8a-rest1-harness";
import type { Staff } from "./wp8a-rest1-harness";
import { receiptFiles } from "./wp8b-3-mail-file-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  mailDeps,
  provider,
  receiptClient,
  registerMailGuard,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";

const SAVE =
  "SELECT public.update_donor_portal_profile($1::uuid, '{}'::jsonb, $2::jsonb) AS r";

const READ = "SELECT public.donor_own_news_opt_out() AS opted_out";

const OFF = { news_opt_out: true };
const ON = { news_opt_out: false };

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3648: a donor's News and appeals choice on PostgreSQL",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>;
    let db: Client;
    let files: ReturnType<typeof receiptFiles>;

    const loginFor = async (tenant: string, donor: string): Promise<Staff> => {
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, `login-${user}@example.test`],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'account_claim' FROM public.donors AS d WHERE d.id = $1`,
        [donor, user],
      );

      const assignment = readRowId(
        (
          await db.query(
            "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true) RETURNING id",
            [user, tenant],
          )
        ).rows[0],
      );

      return { user, assignment, tenant };
    };

    const donorSide = async (label: string) => {
      const side = await files.side(label);

      return { ...side, login: await loginFor(side.tenant, side.donor) };
    };

    const call = async (
      who: Staff,
      sql: string,
      params: unknown[] = [],
      client: Client = db,
    ) => {
      await client.query("BEGIN");

      try {
        const answer = await asCaller(client, who, sql, params);
        await client.query("COMMIT");

        return answer;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    };

    const save = (who: Staff, patch: JsonObject, tenant = who.tenant) =>
      call(who, SAVE, [tenant, JSON.stringify(patch)]);

    const saved = async (who: Staff, patch: JsonObject) => {
      const answer = await save(who, patch);
      expect(answer.message).toBeUndefined();
      expect(answer.ok).toBe(true);
    };

    const optedOut = async (who: Staff) => {
      const answer = await call(who, READ);
      expect(answer.message).toBeUndefined();

      return readRow(readRows(answer.rows)[0]).opted_out;
    };

    const rowsOf = async (tenant: string) =>
      readRows(
        (
          await db.query(
            "SELECT email, suppression_type, group_id, source FROM public.email_suppressions WHERE tenant_id = $1 ORDER BY suppression_type, group_id NULLS FIRST",
            [tenant],
          )
        ).rows,
      );

    const flagsOf = async (donor: string) =>
      readRow(
        (
          await db.query(
            "SELECT do_not_email, do_not_contact FROM public.donors WHERE id = $1",
            [donor],
          )
        ).rows[0],
      );

    const suppress = (
      tenant: string,
      email: string,
      type: string,
      group: string | null = null,
    ) =>
      db.query(
        "INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, group_id, source) VALUES ($1, $2, $3, $4, 'resend')",
        [tenant, email, type, group],
      );

    const loginAddress = (user: string, email: string | null) =>
      db.query("UPDATE auth.users SET email = $2 WHERE id = $1", [user, email]);

    const staleProfileCopy = (user: string) =>
      db.query(
        "INSERT INTO public.profiles (id, user_id, email) VALUES ($1, $1, $2) ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email",
        [user, `before-${user}@example.test`],
      );

    const newsRow = (email: string) => ({
      email,
      suppression_type: "unsubscribe",
      group_id: null,
      source: "user",
    });

    const receiptAddresses = async (tenantId: string, stagedGiftId: string) => {
      const p = provider();

      const answer = await sendStagedGiftReceipt({
        supabaseAdmin: receiptClient({
          ...serviceClient(replay.url),
          storage: files.storage,
        }),
        tenantId,
        stagedGiftId,
        mail: mailDeps(replay.url, p.send),
      });

      expect(answer.status).toBe("sent");

      return p.calls.map(({ options }) => options.to);
    };

    beforeAll(async () => {
      replay = await openMailReplay(ADMIN_URL);
      db = new Client({ connectionString: replay.url });
      await db.connect();
      files = receiptFiles(db);
    }, 120_000);

    afterAll(async () => {
      await db?.end();
      await replay?.close();
    });

    it("Off records one opt-out from news, leaves do-not-email alone, and a receipt is still sent", async () => {
      const s = await donorSide("NewsOff");
      await expect(optedOut(s.login)).resolves.toBe(false);

      await saved(s.login, OFF);
      await saved(s.login, OFF);

      await expect(rowsOf(s.tenant)).resolves.toEqual([newsRow(s.email)]);
      await expect(flagsOf(s.donor)).resolves.toMatchObject({
        do_not_email: false,
      });
      await expect(optedOut(s.login)).resolves.toBe(true);

      await expect(receiptAddresses(s.tenant, s.gift)).resolves.toMatchObject([
        { email: s.email },
      ]);
    });

    it("On removes the opt-out from news, whoever recorded it, and lifts do-not-email", async () => {
      const s = await donorSide("NewsOn");
      await suppress(s.tenant, s.email, "unsubscribe");
      await db.query(
        "UPDATE public.donors SET do_not_email = true, do_not_contact = true WHERE id = $1",
        [s.donor],
      );

      await saved(s.login, ON);
      await saved(s.login, ON);

      await expect(rowsOf(s.tenant)).resolves.toEqual([]);
      await expect(flagsOf(s.donor)).resolves.toEqual({
        do_not_email: false,
        do_not_contact: true,
      });
      await expect(optedOut(s.login)).resolves.toBe(false);
    });

    it("leaves a bounce, a complaint, a manual block and an opt-out from one list as they are", async () => {
      const s = await donorSide("NewsOthers");

      const list = readRowId(
        (
          await db.query(
            "INSERT INTO public.email_suppression_groups (tenant_id, name) VALUES ($1, 'Field news') RETURNING id",
            [s.tenant],
          )
        ).rows[0],
      );

      for (const type of ["bounce", "spam", "manual"]) {
        await suppress(s.tenant, s.email, type);
      }

      await suppress(s.tenant, s.email, "unsubscribe", list);
      const before = await rowsOf(s.tenant);
      await expect(optedOut(s.login)).resolves.toBe(false);

      await saved(s.login, OFF);
      await expect(rowsOf(s.tenant)).resolves.toHaveLength(before.length + 1);
      await expect(optedOut(s.login)).resolves.toBe(true);

      await saved(s.login, ON);
      await expect(rowsOf(s.tenant)).resolves.toEqual(before);
    });

    it("keys the address as the consent gate does", async () => {
      const s = await donorSide("NewsKey");
      await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
        s.donor,
        s.email.toUpperCase(),
      ]);

      await saved(s.login, OFF);
      await expect(rowsOf(s.tenant)).resolves.toEqual([newsRow(s.email)]);
      await expect(optedOut(s.login)).resolves.toBe(true);
      await saved(s.login, ON);
      await expect(rowsOf(s.tenant)).resolves.toEqual([]);
    });

    it("two Offs at once leave one row", async () => {
      const s = await donorSide("NewsTwice");

      const clients = [0, 1].map(
        () => new Client({ connectionString: replay.url }),
      );

      await Promise.all(clients.map((client) => client.connect()));

      try {
        const answers = await Promise.all(
          clients.map((client) =>
            call(s.login, SAVE, [s.tenant, JSON.stringify(OFF)], client),
          ),
        );

        expect(answers.map(({ ok }) => ok)).toEqual([true, true]);
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }

      await expect(rowsOf(s.tenant)).resolves.toEqual([newsRow(s.email)]);
    });

    it("touches only the caller's own record, in the caller's own organization", async () => {
      const a = await donorSide("NewsOwn");
      const b = await donorSide("NewsForeign");
      await suppress(b.tenant, a.email, "unsubscribe");
      await suppress(a.tenant, b.email, "unsubscribe");

      await expect(save(a.login, OFF, b.tenant)).resolves.toMatchObject({
        ok: false,
        code: "42501",
      });
      await expect(
        save({ ...a.login, tenant: b.tenant }, OFF),
      ).resolves.toMatchObject({ ok: false, code: "42501" });
      await expect(optedOut(a.login)).resolves.toBe(false);

      await saved(a.login, { ...OFF, email: b.email });
      await expect(optedOut(a.login)).resolves.toBe(true);
      await saved(a.login, ON);

      await expect(rowsOf(a.tenant)).resolves.toMatchObject([
        { email: b.email },
      ]);
      await expect(rowsOf(b.tenant)).resolves.toMatchObject([
        { email: a.email },
      ]);
      await expect(optedOut(b.login)).resolves.toBe(false);
    });

    it.each([
      ["no address", () => null],
      ["an address no mail is sent to", (email: string) => `Donor <${email}>`],
    ])(
      "with %s on the donor record, keys the login address the receipt is sent to",
      async (_label, addressOf) => {
        const s = await donorSide("NewsLogin");
        const login = `login-${randomUUID()}@example.test`;
        await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
          s.donor,
          addressOf(s.email),
        ]);
        await loginAddress(s.login.user, login);
        await staleProfileCopy(s.login.user);

        await saved(s.login, OFF);
        await expect(rowsOf(s.tenant)).resolves.toEqual([newsRow(login)]);
        await expect(optedOut(s.login)).resolves.toBe(true);
        await expect(receiptAddresses(s.tenant, s.gift)).resolves.toMatchObject(
          [{ email: login }],
        );

        await saved(s.login, ON);
        await expect(rowsOf(s.tenant)).resolves.toEqual([]);
        await expect(optedOut(s.login)).resolves.toBe(false);
      },
    );

    it.each(["a login without an address", "two linked logins"])(
      "refuses Off for a donor record without an address and with %s, and saves nothing",
      async (login) => {
        const s = await donorSide("NewsBlank");
        await db.query("UPDATE public.donors SET email = NULL WHERE id = $1", [
          s.donor,
        ]);
        await staleProfileCopy(s.login.user);

        if (login === "two linked logins") {
          const other = await loginFor(s.tenant, s.donor);
          await staleProfileCopy(other.user);
        } else {
          await loginAddress(s.login.user, null);
        }

        await expect(
          save(s.login, { ...OFF, preferred_language: "fr" }),
        ).resolves.toMatchObject({
          ok: false,
          code: "22023",
          hint: "no_email_address",
        });
        await expect(rowsOf(s.tenant)).resolves.toEqual([]);
        await expect(optedOut(s.login)).resolves.toBe(false);

        const language = await db.query(
          "SELECT preferred_language FROM public.donors WHERE id = $1",
          [s.donor],
        );

        expect(readRow(language.rows[0]).preferred_language).not.toBe("fr");
        await saved(s.login, ON);
      },
    );

    it.each([null, "true", 1, {}])("refuses %j as a choice", async (value) => {
      const s = await donorSide("NewsShape");

      await expect(
        save(s.login, { news_opt_out: value }),
      ).resolves.toMatchObject({
        ok: false,
        code: "22023",
        hint: "invalid_news_choice",
      });
      await expect(rowsOf(s.tenant)).resolves.toEqual([]);
    });

    it("reads the release before this one as a choice about news, so it can no longer set do-not-email", async () => {
      const s = await donorSide("NewsPrior");

      await saved(s.login, { do_not_email: true });
      await expect(flagsOf(s.donor)).resolves.toMatchObject({
        do_not_email: false,
      });
      await expect(rowsOf(s.tenant)).resolves.toEqual([newsRow(s.email)]);

      await saved(s.login, { do_not_email: false });
      await expect(rowsOf(s.tenant)).resolves.toEqual([]);
    });

    it("changes neither fact when another setting is saved", async () => {
      const s = await donorSide("NewsUntouched");
      await saved(s.login, OFF);
      await db.query(
        "UPDATE public.donors SET do_not_email = true WHERE id = $1",
        [s.donor],
      );

      await saved(s.login, { preferred_language: "fr" });

      await expect(rowsOf(s.tenant)).resolves.toEqual([newsRow(s.email)]);
      await expect(flagsOf(s.donor)).resolves.toMatchObject({
        do_not_email: true,
      });
    });

    it("gives no role a right on the suppression table, and no staff member the donor's answer", async () => {
      const s = await donorSide("NewsRights");
      await saved(s.login, OFF);

      const { rows } = await db.query(
        `SELECT r.role, p.privilege
           FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r(role),
                unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p(privilege)
          WHERE has_table_privilege(r.role, 'public.email_suppressions', p.privilege)`,
      );

      expect(readRows(rows)).toEqual([
        { role: "service_role", privilege: "SELECT" },
      ]);

      const executors = await db.query(
        `SELECT r.role, f.name
           FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r(role),
                unnest(ARRAY['public.donor_own_news_opt_out()', 'public.update_donor_portal_profile(uuid,jsonb,jsonb)', 'private.donor_mail_key(uuid,uuid)']) AS f(name)
          WHERE has_function_privilege(r.role, f.name, 'EXECUTE') ORDER BY f.name`,
      );

      expect(readRows(executors.rows).map((row) => readText(row.role))).toEqual(
        ["authenticated", "authenticated"],
      );

      await expect(
        call(s.login, "SELECT * FROM public.email_suppressions"),
      ).resolves.toMatchObject({ ok: false, code: "42501" });

      await db.query("BEGIN");

      try {
        const finance = await staff(db, { tenant: s.tenant }, "finance");
        await expect(asCaller(db, finance, READ)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
      } finally {
        await db.query("ROLLBACK");
      }
    });
  },
);
