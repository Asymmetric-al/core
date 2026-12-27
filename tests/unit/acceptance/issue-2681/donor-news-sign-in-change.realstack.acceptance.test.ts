import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  CORE,
  protectedLinkFixtures,
} from "../issue-2671/protected-links-fixtures";
import type { Link, Login } from "../issue-2671/protected-links-fixtures";
import { readRow, readRowId, readRows, readText } from "./postgres-result";
import { asCaller } from "./wp8a-rest1-harness";
import { receiptFiles } from "./wp8b-3-mail-file-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  registerMailGuard,
} from "./wp8b-3-p3-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";

const CARRY = "private.carry_news_opt_outs(uuid,text,text)";

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3648: a change of sign-in e-mail keeps the donor's news opt-out on PostgreSQL",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>;
    let db: Client;
    let files: ReturnType<typeof receiptFiles>;
    let links: ReturnType<typeof protectedLinkFixtures>;

    const newAddress = () => `moved-${randomUUID()}@example.test`;

    const donorAddress = (donor: string, email: string | null) =>
      db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
        donor,
        email,
      ]);

    const link = async (
      who: Login,
      side: { tenant: string; donor: string },
    ) => {
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT d.tenant_id, $2, d.party_id, 'account_claim' FROM public.donors AS d WHERE d.id = $1`,
        [side.donor, who.user],
      );
      await links.member(who, side.tenant, true, "donor");
    };

    const donorSide = async (label: string, own: string | null = null) => {
      const side = await files.side(label);
      const who = await links.login();
      await donorAddress(side.donor, own);
      await link(who, side);

      return { ...side, who };
    };

    const listOf = async (tenant: string) =>
      readRowId(
        (
          await db.query(
            "INSERT INTO public.email_suppression_groups (tenant_id, name) VALUES ($1, 'Field news') RETURNING id",
            [tenant],
          )
        ).rows[0],
      );

    const suppress = (
      tenant: string,
      email: string,
      type = "unsubscribe",
      group: string | null = null,
      source = "user",
    ) =>
      db.query(
        "INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, group_id, source) VALUES ($1, $2, $3, $4, $5)",
        [tenant, email, type, group, source],
      );

    const rowsAt = async (tenant: string, email: string) =>
      readRows(
        (
          await db.query(
            "SELECT suppression_type, group_id, source FROM public.email_suppressions WHERE tenant_id = $1 AND email = $2 ORDER BY suppression_type, group_id NULLS FIRST",
            [tenant, email],
          )
        ).rows,
      );

    const optedOut = async (who: Login, tenant: string) => {
      const assignment = await links.assignmentOf(who, tenant);
      await db.query("BEGIN");

      try {
        const answer = await asCaller(
          db,
          { user: who.user, tenant, assignment },
          "SELECT public.donor_own_news_opt_out() AS opted_out",
        );

        expect(answer.message).toBeUndefined();

        return readRow(readRows(answer.rows)[0]).opted_out;
      } finally {
        await db.query("ROLLBACK");
      }
    };

    const pressed = async (sent: Link) => {
      const mine = links.landing();
      await expect(
        links.press(sent, mine, { generation: CORE, sealed: randomBytes(70) }),
      ).resolves.toMatchObject({ status: "redeemed" });

      return mine;
    };

    const confirmedChange = async (
      who: Login,
      tenant: string,
      to = newAddress(),
    ) => {
      const request = await links.issueAddressChange(who, to, {
        tenant,
        surface: "donor_account",
      });

      expect(request.answer).toMatchObject({ issued: true });
      const current = await pressed(request.current);
      const fresh = await pressed(request.fresh);
      await expect(
        links.recordChange(
          request.current,
          current,
          "address_change_current",
          who,
        ),
      ).resolves.toEqual({ status: "waiting" });

      const ready = await links.recordChange(
        request.fresh,
        fresh,
        "address_change_new",
        who,
      );

      expect(ready).toMatchObject({ status: "ready", new_email: to });

      const finish = (applied: boolean) =>
        links.finishChange(
          request.fresh,
          fresh,
          "address_change_new",
          who,
          readText(ready.request_id),
          applied,
        );

      return { to, finish };
    };

    const moveLogin = (who: Login, to: string) =>
      db.query("UPDATE auth.users SET email = $2 WHERE id = $1", [
        who.user,
        to,
      ]);

    const move = async (who: Login, tenant: string, to?: string) => {
      const change = await confirmedChange(who, tenant, to);
      await moveLogin(who, change.to);
      await expect(change.finish(true)).resolves.toEqual({ status: "applied" });

      return change;
    };

    const optOut = (source = "user", group: string | null = null) => ({
      suppression_type: "unsubscribe",
      group_id: group,
      source,
    });

    beforeAll(async () => {
      replay = await openMailReplay(ADMIN_URL);
      db = new Client({ connectionString: replay.url });
      await db.connect();
      files = receiptFiles(db);
      links = protectedLinkFixtures(replay.url, "al3648");
      await links.setup();
    }, 120_000);

    afterAll(async () => {
      await links?.admin.end();
      await db?.end();
      await replay?.close();
    });

    it("carries the opt-out from all news and from one list, and the switch still says off", async () => {
      const s = await donorSide("CarryBoth");
      const list = await listOf(s.tenant);
      await suppress(s.tenant, s.who.email);
      await suppress(s.tenant, s.who.email, "unsubscribe", list, "resend");
      await expect(optedOut(s.who, s.tenant)).resolves.toBe(true);

      const { to } = await move(s.who, s.tenant);

      const expected = [optOut(), optOut("resend", list)];
      await expect(rowsAt(s.tenant, to)).resolves.toEqual(expected);
      await expect(rowsAt(s.tenant, s.who.email)).resolves.toEqual(expected);
      await expect(optedOut(s.who, s.tenant)).resolves.toBe(true);
    });

    it("leaves a bounce, a complaint and a manual block with the old mailbox", async () => {
      const s = await donorSide("CarryHard");

      for (const type of ["bounce", "manual", "spam", "unsubscribe"]) {
        await suppress(s.tenant, s.who.email, type);
      }

      const { to } = await move(s.who, s.tenant);

      await expect(rowsAt(s.tenant, to)).resolves.toEqual([optOut()]);
      await expect(rowsAt(s.tenant, s.who.email)).resolves.toHaveLength(4);
    });

    it("carries nothing for a donor who takes news", async () => {
      const s = await donorSide("CarryNone");
      const { to } = await move(s.who, s.tenant);

      await expect(rowsAt(s.tenant, to)).resolves.toEqual([]);
      await expect(optedOut(s.who, s.tenant)).resolves.toBe(false);
    });

    it("carries nothing when the change is declined", async () => {
      const s = await donorSide("CarryDeclined");
      await suppress(s.tenant, s.who.email);
      const { to, finish } = await confirmedChange(s.who, s.tenant);

      await expect(finish(false)).resolves.toEqual({ status: "declined" });
      await expect(finish(true)).resolves.toEqual({ status: "refused" });

      await expect(rowsAt(s.tenant, to)).resolves.toEqual([]);
      await expect(rowsAt(s.tenant, s.who.email)).resolves.toEqual([optOut()]);
      await expect(optedOut(s.who, s.tenant)).resolves.toBe(true);
    });

    it("carries nothing from a declined or refused finish when the login already has the new address", async () => {
      const s = await donorSide("CarryDeclinedMoved");
      await suppress(s.tenant, s.who.email);
      const { to, finish } = await confirmedChange(s.who, s.tenant);
      await moveLogin(s.who, to);

      await expect(finish(false)).resolves.toEqual({ status: "declined" });
      await expect(rowsAt(s.tenant, to)).resolves.toEqual([]);
      await expect(finish(true)).resolves.toEqual({ status: "refused" });
      await expect(rowsAt(s.tenant, to)).resolves.toEqual([]);
    });

    it("adds nothing at a second confirmation, even after the donor turned news on", async () => {
      const s = await donorSide("CarryTwice");
      await suppress(s.tenant, s.who.email);
      const { to, finish } = await move(s.who, s.tenant);
      await expect(rowsAt(s.tenant, to)).resolves.toEqual([optOut()]);

      await db.query(
        "DELETE FROM public.email_suppressions WHERE tenant_id = $1 AND email = $2",
        [s.tenant, to],
      );
      await expect(finish(true)).resolves.toEqual({ status: "applied" });

      await expect(rowsAt(s.tenant, to)).resolves.toEqual([]);
      await expect(optedOut(s.who, s.tenant)).resolves.toBe(false);
    });

    it("keeps an opt-out the new address already has", async () => {
      const s = await donorSide("CarryExisting");
      const to = newAddress();
      await suppress(s.tenant, s.who.email);
      await suppress(s.tenant, to, "unsubscribe", null, "resend");

      await move(s.who, s.tenant, to);

      await expect(rowsAt(s.tenant, to)).resolves.toEqual([optOut("resend")]);
    });

    it.each(["another address", "the new sign-in address"])(
      "leaves a donor whose own record address is %s as they were",
      async (own) => {
        const to = newAddress();

        const s = await donorSide(
          "CarryOwn",
          own === "another address" ? newAddress() : to,
        );

        await suppress(s.tenant, s.who.email);

        await move(s.who, s.tenant, to);

        await expect(rowsAt(s.tenant, to)).resolves.toEqual([]);
        await expect(optedOut(s.who, s.tenant)).resolves.toBe(false);
      },
    );

    it("carries for a donor whose own record address cannot be mailed", async () => {
      const s = await donorSide("CarryBadOwn", `Donor <${newAddress()}>`);
      await suppress(s.tenant, s.who.email);

      const { to } = await move(s.who, s.tenant);

      await expect(rowsAt(s.tenant, to)).resolves.toEqual([optOut()]);
      await expect(optedOut(s.who, s.tenant)).resolves.toBe(true);
    });

    it("leaves a donor with two logins, who is mailed at neither, as they were", async () => {
      const to = newAddress();
      const s = await donorSide("CarryTwoLogins", `Donor <${to}>`);
      await link(await links.login(), s);
      await suppress(s.tenant, s.who.email);
      await expect(optedOut(s.who, s.tenant)).resolves.toBe(false);

      await move(s.who, s.tenant, to);

      await expect(rowsAt(s.tenant, to)).resolves.toEqual([]);
      await expect(optedOut(s.who, s.tenant)).resolves.toBe(false);
    });

    it("carries in every organization the login is linked in, and in no other", async () => {
      const s = await donorSide("CarryHere");
      const linked = await files.side("CarryLinked");
      await donorAddress(linked.donor, null);
      await link(s.who, linked);
      const unlinked = await files.side("CarryUnlinked");
      await donorAddress(unlinked.donor, null);

      for (const { tenant } of [s, linked, unlinked]) {
        await suppress(tenant, s.who.email);
      }

      const { to } = await move(s.who, s.tenant);

      await expect(rowsAt(s.tenant, to)).resolves.toEqual([optOut()]);
      await expect(rowsAt(linked.tenant, to)).resolves.toEqual([optOut()]);
      await expect(optedOut(s.who, linked.tenant)).resolves.toBe(true);
      await expect(rowsAt(unlinked.tenant, to)).resolves.toEqual([]);
      await expect(rowsAt(unlinked.tenant, s.who.email)).resolves.toEqual([
        optOut(),
      ]);
    });

    it("lets only the owner run the copy, and leaves the finishing command's marks and grants", async () => {
      const { rows } = await db.query(
        `SELECT p.oid::regprocedure::text AS signature, p.prosecdef,
                pg_get_userbyid(p.proowner) AS owner, p.proconfig,
                ARRAY(SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
                        FROM aclexplode(p.proacl) AS a ORDER BY 1)::text[] AS grantees
           FROM pg_proc AS p
          WHERE p.oid IN ($1::regprocedure, 'private.finish_address_change_request(uuid,uuid,uuid,boolean,timestamptz)'::regprocedure)
          ORDER BY 1`,
        [CARRY],
      );

      expect(rows).toEqual([
        {
          signature: CARRY,
          prosecdef: false,
          owner: "postgres",
          proconfig: ['search_path=""'],
          grantees: ["postgres"],
        },
        {
          signature:
            "private.finish_address_change_request(uuid,uuid,uuid,boolean,timestamp with time zone)",
          prosecdef: true,
          owner: "postgres",
          proconfig: ['search_path=""'],
          grantees: ["postgres", "tenant_guard"],
        },
      ]);
    });
  },
);
