import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  digest,
  newSelector,
  protectedLinkFixtures,
  type Answer,
  type Link,
  type Login,
} from "./protected-links-fixtures";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Side = "address_change_current" | "address_change_new";

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4 2c: an invitation's link reads its own invitation, a lease and a link judge expiry after their lock, a confirmed registration ends its link, and a login's address changes only through both links of one request (real stack)",
  () => {
    const f = protectedLinkFixtures(ADMIN_URL, "n4-2c");
    const {
      admin,
      tenantB,
      g,
      login,
      member,
      staff,
      call,
      issue,
      read,
      open,
      confirm,
      consume,
      landing,
      press,
      stored,
      recordChange,
      finishChange,
    } = f;

    beforeAll(() => f.setup());
    afterAll(() => f.teardown());

    const refused: Answer = { status: "refused" };
    const sleep = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));

    async function session(): Promise<pg.Client> {
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      await c.query("set role service_role");
      return c;
    }

    async function waitingOnLock(fragment: string): Promise<boolean> {
      for (let tries = 0; tries < 50; tries += 1) {
        const { rows } = await admin.query<{ n: number }>(
          "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like $1",
          [`%${fragment}%`],
        );
        if ((rows[0]?.n ?? 0) > 0) return true;
        await sleep(100);
      }
      return false;
    }

    const emailOf = async (who: Login) =>
      (
        await admin.query<{ email: string }>(
          "select email from auth.users where id = $1",
          [who.user],
        )
      ).rows[0]?.email;

    const requestOf = async (link: Link) =>
      (
        await admin.query<{
          id: string;
          status: string;
          new_email_normalized: string;
        }>(
          `select c.id::text, c.status, c.new_email_normalized
             from private.login_address_changes c
             join public.protected_action_links l on l.id in (c.current_link_id, c.new_link_id)
            where l.selector = $1`,
          [link.selector],
        )
      ).rows[0];

    const epochOf = async (who: Login) =>
      Number(
        (
          await admin.query<{ epoch: string }>(
            "select coalesce((select epoch from private.login_link_epochs where user_id = $1), 0)::text as epoch",
            [who.user],
          )
        ).rows[0]?.epoch,
      );

    const revoke = (selector: string) =>
      admin.query(
        "update public.membership_invitations set status = 'revoked', revoked_at = now() where selector = $1",
        [selector],
      );

    async function pressed(link: Link, generation = g.A) {
      const mine = landing();
      expect(
        await press(link, mine, { generation, sealed: randomBytes(70) }),
      ).toMatchObject({ status: "redeemed" });
      return mine;
    }

    const newAddress = () => `n4-2c-new-${randomUUID()}@example.test`;

    async function change(who: Login, to = newAddress()) {
      const request = await f.issueAddressChange(who, to);
      expect(request.answer, "issued").toMatchObject({ issued: true });
      return { ...request, to };
    }

    describe("item zero", () => {
      it("binds an invitation's link to the invitation it was issued for: revoke A, create B, and A's link is refused (item 42)", async () => {
        const who = await login({ confirmed: false });
        const a = await f.invitation(who.email, "staff");
        const link = await f.issueInvitation(who, a);
        expect(link.answer).toMatchObject({ issued: true });
        const bound = await admin.query(
          `select l.invitation_id = i.id as same
             from public.protected_action_links l
             join public.membership_invitations i on i.selector = $2
            where l.selector = $1`,
          [link.selector, a],
        );
        expect(bound.rows).toEqual([{ same: true }]);
        await revoke(a);
        await f.invitation(who.email, "staff");
        expect(await press(link, landing())).toEqual(refused);

        const later = await login({ confirmed: false });
        const first = await f.invitation(later.email, "staff");
        const pressedLink = await f.issueInvitation(later, first);
        const mine = await pressed(pressedLink);
        await revoke(first);
        await f.invitation(later.email, "staff");
        expect(await read(pressedLink, mine, g.A)).toEqual(refused);
        expect(await open(pressedLink, mine, g.A, ["invitation"])).toEqual(
          refused,
        );
        expect(
          await confirm(pressedLink, mine, g.A, ["invitation", later.user]),
        ).toEqual(refused);
      });

      it("admits the retry after an acceptance only when the link's own invitation was accepted by its recipient (item 42)", async () => {
        const who = await login({ confirmed: false });
        const a = await f.invitation(who.email, "staff");
        const b = await f.invitation(who.email, "staff");
        const link = await f.issueInvitation(who, a);
        const mine = await pressed(link);
        await revoke(a);
        await admin.query(
          "update public.membership_invitations set status = 'accepted', accepted_at = now(), accepted_by = $2 where selector = $1",
          [b, who.user],
        );
        expect(await open(link, mine, g.A, ["invitation"])).toEqual(refused);

        const other = await login({ confirmed: false });
        const own = await f.invitation(other.email, "staff");
        const ownLink = await f.issueInvitation(other, own);
        const theirs = await pressed(ownLink);
        await admin.query(
          "update public.membership_invitations set status = 'accepted', accepted_at = now(), accepted_by = $2 where selector = $1",
          [own, other.user],
        );
        expect(await open(ownLink, theirs, g.A, ["invitation"])).toMatchObject({
          status: "sealed",
        });
      });

      it("caps an invitation link's expiry by its own invitation and issues only for that organization's invitation of that address and role (item 42)", async () => {
        const who = await login({ confirmed: false });
        const soon = await f.invitation(who.email, "staff", {
          expiresIn: "1 day",
        });
        await f.invitation(who.email, "staff", { expiresIn: "6 days" });
        const day = 24 * 60 * 60;
        const link = await f.issueInvitation(who, soon, { lifetime: 3 * day });
        expect(link.answer).toMatchObject({ issued: true });
        const capped = await admin.query(
          `select l.expires_at = i.expires_at as same
             from public.protected_action_links l
             join public.membership_invitations i on i.id = l.invitation_id
            where l.selector = $1`,
          [link.selector],
        );
        expect(capped.rows).toEqual([{ same: true }]);

        const elsewhere = await f.invitation(who.email, "staff", {
          tenant: tenantB,
        });
        const someoneElse = await login({ confirmed: false });
        const theirs = await f.invitation(someoneElse.email, "staff");
        const missionary = await f.invitation(who.email, "missionary");
        for (const [selector, why] of [
          [elsewhere, "another organization's invitation"],
          [theirs, "another address's invitation"],
          [missionary, "another role's invitation"],
          [newSelector(), "no invitation"],
        ] as const)
          expect((await f.issueInvitation(who, selector)).answer, why).toEqual({
            issued: false,
          });
      });

      it("no longer issues an invitation link through the older call, which names no invitation (item 42)", async () => {
        const who = await login({ confirmed: false });
        await f.invitation(who.email, "staff");
        expect(
          (await issue(who, { kind: "invitation", lifetime: 3600 })).answer,
        ).toEqual({ issued: false });
      });

      it("refuses a registration link at the press and the seal, and a landing not yet stashed at the read and the open, once its login is confirmed by another route; a stashed landing keeps working (item 44)", async () => {
        const confirmLogin = (who: Login) =>
          admin.query(
            "update auth.users set email_confirmed_at = now() where id = $1",
            [who.user],
          );
        const registration = (who: Login) =>
          issue(who, { kind: "registration", surface: "donor_account" });

        const atPress = await login({ confirmed: false });
        const pressLink = await registration(atPress);
        expect(pressLink.answer).toMatchObject({ issued: true });
        await confirmLogin(atPress);
        expect(await press(pressLink, landing())).toEqual(refused);
        expect(await stored(pressLink)).toMatchObject({ status: "issued" });

        const atSeal = await login({ confirmed: false });
        const sealLink = await registration(atSeal);
        const sealing = landing();
        expect(await f.redeem(sealLink, g.A, sealing)).toMatchObject({
          status: "redeemed",
        });
        await confirmLogin(atSeal);
        expect(await f.seal(sealLink, sealing, g.A, [randomBytes(70)])).toEqual(
          refused,
        );

        const atRead = await login({ confirmed: false });
        const readLink = await registration(atRead);
        const reading = await pressed(readLink);
        await confirmLogin(atRead);
        expect(await read(readLink, reading, g.A)).toEqual(refused);
        expect(await open(readLink, reading, g.A, ["registration"])).toEqual(
          refused,
        );
        expect(await press(readLink, landing(), { existing: reading })).toEqual(
          refused,
        );

        const stashedBy = await login({ confirmed: false });
        const stashLink = await registration(stashedBy);
        const stashing = await pressed(stashLink);
        expect(
          await call(
            "select public.stash_protected_landing_session($1, $2, $3, $4, $5, $6, $7) as r",
            [
              stashLink.selector,
              "donor_account",
              stashing,
              g.A,
              "registration",
              stashedBy.user,
              randomBytes(90),
            ],
          ),
        ).toEqual({ status: "stashed" });
        await confirmLogin(stashedBy);
        expect(await read(stashLink, stashing, g.A)).toMatchObject({
          status: "live",
          state: "redeemed",
        });
        expect(
          await open(stashLink, stashing, g.A, ["registration"]),
        ).toMatchObject({ status: "session" });
        expect(
          await press(stashLink, landing(), { existing: stashing }),
        ).toMatchObject({ status: "resumed" });
      });

      it("bounds an earlier link by its own expiry, and the landing by its own, when the step after a password save answered 503 and nothing advanced the epoch (item 33)", async () => {
        const who = await staff();
        await member(who, tenantB);
        const earlier = await issue(who, { generation: g.B });
        const saved = await issue(who);
        const mine = await pressed(saved);
        const before = await epochOf(who);
        expect(
          await press(earlier, landing(), { generation: g.B }),
        ).toMatchObject({
          status: "sealable",
        });
        await admin.query(
          "update public.protected_action_links set created_at = now() - interval '40 minutes', expires_at = now() - interval '1 second' where selector = $1",
          [earlier.selector],
        );
        await admin.query(
          "update public.protected_action_links set landing_expires_at = now() - interval '1 second' where selector = $1",
          [saved.selector],
        );
        expect(await press(earlier, landing(), { generation: g.B })).toEqual(
          refused,
        );
        expect(await confirm(saved, mine, g.A, ["recovery", who.user])).toEqual(
          refused,
        );
        expect(await epochOf(who)).toBe(before);
      });

      it("refuses to confirm a landing that has no seal (item 45)", async () => {
        const who = await staff();
        const link = await issue(who);
        const mine = landing();
        expect(await f.redeem(link, g.A, mine)).toMatchObject({
          status: "redeemed",
        });
        expect(await stored(link)).toMatchObject({ seal_version: null });
        expect(await confirm(link, mine, g.A, ["recovery", who.user])).toEqual(
          refused,
        );
        expect(await stored(link)).toMatchObject({ status: "redeemed" });
      });

      it("extends an issuance lease only while it is held when its row lock is had: a second session waits across its expiry and is refused (items 43, 47)", async () => {
        const account = `n4-2c-lease-${randomUUID()}@example.test`;
        f.trackLeaseAccount(account);
        const token = await f.asService(
          async (c) =>
            (
              await c.query("select public.take_link_issuance_lease($1) as r", [
                account,
              ])
            ).rows[0].r as string,
        );
        const where =
          "account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')";
        await admin.query(
          `update private.link_issuance_leases set expires_at = now() + interval '1500 milliseconds' where ${where}`,
          [account],
        );
        const holder = new pg.Client({ connectionString: ADMIN_URL });
        await holder.connect();
        const waiter = await session();
        try {
          await holder.query("begin");
          await holder.query(
            `select 1 from private.link_issuance_leases where ${where} for update`,
            [account],
          );
          const before = (
            await holder.query<{ expires_at: Date }>(
              `select expires_at from private.link_issuance_leases where ${where}`,
              [account],
            )
          ).rows[0]?.expires_at;
          const extended = waiter.query(
            "select public.extend_link_issuance_lease($1, $2, 300) as r",
            [account, token],
          );
          expect(await waitingOnLock("extend_link_issuance_lease")).toBe(true);
          await sleep(2000);
          await holder.query("commit");
          expect((await extended).rows[0].r).toBe(false);
          const after = (
            await admin.query<{ expires_at: Date }>(
              `select expires_at from private.link_issuance_leases where ${where}`,
              [account],
            )
          ).rows[0]?.expires_at;
          expect(after?.getTime()).toBe(before?.getTime());
        } finally {
          await holder.end().catch(() => undefined);
          await waiter.end().catch(() => undefined);
        }
      });

      it("refuses a press and a confirmation whose expiry passed while a second session waited for the row's lock, and changes no row (item 47)", async () => {
        const who = await staff();
        const link = await issue(who);
        await admin.query(
          "update public.protected_action_links set expires_at = now() + interval '1500 milliseconds' where selector = $1",
          [link.selector],
        );
        const lander = await staff();
        const landed = await issue(lander);
        const mine = await pressed(landed);
        await admin.query(
          "update public.protected_action_links set landing_expires_at = now() + interval '1500 milliseconds' where selector = $1",
          [landed.selector],
        );
        const holder = new pg.Client({ connectionString: ADMIN_URL });
        await holder.connect();
        const pressing = await session();
        const confirming = await session();
        try {
          await holder.query("begin");
          await holder.query(
            "select 1 from public.protected_action_links where selector = any($1::text[]) for update",
            [[link.selector, landed.selector]],
          );
          const pressAnswer = pressing.query(
            "select public.press_protected_link($1, 'staff', $2, $3, null, $4, $5) as r",
            [
              link.selector,
              digest(`v:${link.verifier.toString("hex")}`),
              g.A,
              landing(),
              randomBytes(70),
            ],
          );
          const confirmAnswer = confirming.query(
            "select public.confirm_protected_landing($1, 'staff', $2, $3, 'recovery', $4) as r",
            [landed.selector, mine, g.A, lander.user],
          );
          expect(await waitingOnLock("press_protected_link")).toBe(true);
          expect(await waitingOnLock("confirm_protected_landing")).toBe(true);
          await sleep(2000);
          await holder.query("commit");
          expect((await pressAnswer).rows[0].r).toEqual(refused);
          expect((await confirmAnswer).rows[0].r).toEqual(refused);
          expect(await stored(link)).toMatchObject({
            status: "issued",
            seal_version: 1,
            landing_digest: null,
          });
          expect(await stored(landed)).toMatchObject({
            status: "redeemed",
            seal_version: 2,
          });
        } finally {
          await holder.end().catch(() => undefined);
          await pressing.end().catch(() => undefined);
          await confirming.end().catch(() => undefined);
        }
      });
    });

    describe("change of e-mail (D3)", () => {
      it("lets only service_role execute the new calls, and only the guard the new helpers", async () => {
        const calls = await admin.query(
          `select p.oid::regprocedure::text as signature,
                  has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
                  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role
             from pg_proc p
            where p.pronamespace in ('public'::regnamespace, 'tenant_guard'::regnamespace)
              and p.proname in ('issue_invitation_link', 'issue_address_change', 'record_address_change', 'finish_address_change')
            order by 1`,
        );
        expect(calls.rows).toHaveLength(8);
        for (const row of calls.rows)
          expect(row, row.signature).toMatchObject({
            anon: false,
            authenticated: false,
            service_role: true,
          });
        const helpers = await admin.query(
          `select p.oid::regprocedure::text as signature,
                  has_function_privilege('service_role', p.oid, 'EXECUTE') as service,
                  has_function_privilege('tenant_guard', p.oid, 'EXECUTE') as guard
             from pg_proc p
            where p.pronamespace = 'private'::regnamespace
              and p.proname in ('bound_invitation_admits_link', 'open_address_change', 'record_address_change_side', 'finish_address_change_request')
            order by 1`,
        );
        expect(helpers.rows).toHaveLength(4);
        for (const row of helpers.rows)
          expect(row, row.signature).toMatchObject({
            service: false,
            guard: true,
          });
        const table = await admin.query(
          `select c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                  has_table_privilege('service_role', c.oid, 'SELECT') as service,
                  has_table_privilege('tenant_guard', c.oid, 'SELECT') as guard
             from pg_class c where c.oid = 'private.login_address_changes'::regclass`,
        );
        expect(table.rows).toEqual([
          { enabled: true, forced: true, service: false, guard: false },
        ]);
      });

      it("issues two links of one request on the login's own surface name, one to its address and one to the new, and ends every earlier link of the login (rule 3)", async () => {
        const who = await staff();
        const earlier = await issue(who);
        const before = await epochOf(who);
        const request = await change(who);
        expect(request.answer).toMatchObject({ issued: true });
        expect(await epochOf(who)).toBe(before + 1);
        const links = await admin.query(
          `select kind, surface, name_generation::int as generation, recipient_user_id::text as recipient,
                  recipient_email_normalized as email, status
             from public.protected_action_links where selector = any($1::text[]) order by kind`,
          [[request.current.selector, request.fresh.selector]],
        );
        expect(links.rows).toEqual([
          {
            kind: "address_change_current",
            surface: "staff",
            generation: g.A,
            recipient: who.user,
            email: who.email,
            status: "issued",
          },
          {
            kind: "address_change_new",
            surface: "staff",
            generation: g.A,
            recipient: who.user,
            email: request.to,
            status: "issued",
          },
        ]);
        expect(await requestOf(request.current)).toMatchObject({
          status: "pending",
          new_email_normalized: request.to,
        });
        expect(await press(earlier, landing())).toEqual(refused);
      });

      it("changes nothing on one link alone, in either order; the second link of the same request answers ready with exactly the address that request's second link was sent to (rule 1)", async () => {
        for (const order of [
          ["address_change_current", "address_change_new"],
          ["address_change_new", "address_change_current"],
        ] as const) {
          const who = await staff();
          const request = await change(who);
          const linkOf = (side: Side) =>
            side === "address_change_current" ? request.current : request.fresh;
          const [first, second] = order;
          const firstLanding = await pressed(linkOf(first));
          expect(
            await recordChange(linkOf(first), firstLanding, first, who),
          ).toEqual({ status: "waiting" });
          expect(await emailOf(who), order.join(" then ")).toBe(who.email);
          expect(await requestOf(request.current)).toMatchObject({
            status: "pending",
          });
          expect(await stored(linkOf(first))).toMatchObject({
            status: "landed",
          });
          const secondLanding = await pressed(linkOf(second));
          const ready = await recordChange(
            linkOf(second),
            secondLanding,
            second,
            who,
          );
          expect(ready).toMatchObject({
            status: "ready",
            new_email: request.to,
          });
          expect(ready.request_id).toBe((await requestOf(request.fresh))?.id);
          expect(await requestOf(request.fresh)).toMatchObject({
            status: "recorded",
          });
          expect(await emailOf(who)).toBe(who.email);
        }
      });

      it("never combines the links of two requests: a newer request ends the older one, pressed or not (rules 1 and 3)", async () => {
        const who = await staff();
        const older = await change(who);
        const olderCurrent = await pressed(older.current);
        expect(
          await recordChange(
            older.current,
            olderCurrent,
            "address_change_current",
            who,
          ),
        ).toEqual({ status: "waiting" });
        const newer = await change(who);
        expect(await press(older.fresh, landing())).toEqual(refused);
        expect(
          await recordChange(
            older.current,
            olderCurrent,
            "address_change_current",
            who,
          ),
        ).toEqual(refused);
        expect(await requestOf(older.current)).toMatchObject({
          status: "ended",
        });
        const newerNew = await pressed(newer.fresh);
        expect(
          await recordChange(newer.fresh, newerNew, "address_change_new", who),
        ).toEqual({ status: "waiting" });
        const newerCurrent = await pressed(newer.current);
        expect(
          await recordChange(
            newer.current,
            newerCurrent,
            "address_change_current",
            who,
          ),
        ).toMatchObject({ status: "ready", new_email: newer.to });
      });

      it("refuses a link pressed on another name or surface, recorded under another kind or by another login, or issued for another organization's name (rule 1)", async () => {
        const who = await staff();
        await member(who, tenantB);
        const request = await change(who);
        expect(
          await press(request.current, landing(), { generation: g.A2 }),
        ).toEqual(refused);
        expect(
          await press(request.current, landing(), { surface: "missionary" }),
        ).toEqual(refused);
        expect(
          await press(request.current, landing(), { generation: g.B }),
        ).toEqual(refused);
        const mine = await pressed(request.current);
        const stranger = await staff();
        expect(
          await recordChange(
            request.current,
            mine,
            "address_change_current",
            stranger,
          ),
        ).toEqual(refused);
        expect(
          await recordChange(request.current, mine, "address_change_new", who),
        ).toEqual(refused);
        expect(
          await recordChange(
            request.current,
            mine,
            "address_change_current",
            who,
            g.B,
          ),
        ).toEqual(refused);
        expect(
          await recordChange(
            request.current,
            landing(),
            "address_change_current",
            who,
          ),
        ).toEqual(refused);
        expect(
          await recordChange(
            request.current,
            mine,
            "address_change_current",
            who,
          ),
        ).toEqual({ status: "waiting" });
      });

      it("ends a pending request on a password change and on a recovery (the epoch, rule 3)", async () => {
        const changed = await staff();
        const byPassword = await change(changed);
        const passwordSide = await pressed(byPassword.current);
        await f.asService((c) =>
          c.query("select public.advance_login_link_epoch($1)", [changed.user]),
        );
        expect(
          await recordChange(
            byPassword.current,
            passwordSide,
            "address_change_current",
            changed,
          ),
        ).toEqual(refused);

        const recovered = await staff();
        const byRecovery = await change(recovered);
        const recoverySide = await pressed(byRecovery.fresh);
        const recovery = await issue(recovered);
        const recoveryLanding = await pressed(recovery);
        expect(
          await open(recovery, recoveryLanding, g.A, ["recovery"]),
        ).toMatchObject({ status: "sealed" });
        expect(
          await confirm(recovery, recoveryLanding, g.A, [
            "recovery",
            recovered.user,
          ]),
        ).toEqual({ status: "opened" });
        expect(
          await consume(recovery, recoveryLanding, g.A, [
            "recovery",
            recovered.user,
          ]),
        ).toEqual({ status: "landed" });
        expect(
          await recordChange(
            byRecovery.fresh,
            recoverySide,
            "address_change_new",
            recovered,
          ),
        ).toEqual(refused);
      });

      it("issues alike whether or not the new address already has a login, and when it has one the second link declines and nothing changes (rule 4)", async () => {
        const who = await staff();
        const taken = await login();
        const free = await change(who);
        const toTaken = await f.issueAddressChange(who, taken.email);
        expect(Object.keys(toTaken.answer).sort()).toEqual(
          Object.keys(free.answer).sort(),
        );
        expect(toTaken.answer).toMatchObject({ issued: true });
        const current = await pressed(toTaken.current);
        expect(
          await recordChange(
            toTaken.current,
            current,
            "address_change_current",
            who,
          ),
        ).toEqual({ status: "waiting" });
        const fresh = await pressed(toTaken.fresh);
        expect(
          await recordChange(toTaken.fresh, fresh, "address_change_new", who),
        ).toEqual({ status: "declined" });
        expect(await requestOf(toTaken.fresh)).toMatchObject({
          status: "declined",
        });
        expect(await emailOf(who)).toBe(who.email);
        expect(await emailOf(taken)).toBe(taken.email);
        expect(
          await recordChange(toTaken.fresh, fresh, "address_change_new", who),
        ).toEqual(refused);
      });

      it("finishes a recorded request once: a provider failure leaves it recorded and pressing again answers ready with the same address; applied ends every earlier link of the login (rule 2)", async () => {
        const who = await staff();
        const request = await change(who);
        const current = await pressed(request.current);
        await recordChange(
          request.current,
          current,
          "address_change_current",
          who,
        );
        const fresh = await pressed(request.fresh);
        const ready = await recordChange(
          request.fresh,
          fresh,
          "address_change_new",
          who,
        );
        expect(ready).toMatchObject({ status: "ready", new_email: request.to });
        const again = await recordChange(
          request.fresh,
          fresh,
          "address_change_new",
          who,
        );
        expect(again).toEqual(ready);
        const fromOtherSide = await recordChange(
          request.current,
          current,
          "address_change_current",
          who,
        );
        expect(fromOtherSide).toEqual(ready);
        expect(await read(request.fresh, fresh, g.A)).toMatchObject({
          status: "live",
          state: "landed",
        });
        const earlier = await issue(who);
        const before = await epochOf(who);
        expect(
          await finishChange(
            request.fresh,
            landing(),
            "address_change_new",
            who,
            String(ready.request_id),
            true,
          ),
        ).toEqual(refused);
        expect(
          await finishChange(
            request.fresh,
            fresh,
            "address_change_new",
            who,
            String(ready.request_id),
            true,
          ),
        ).toEqual({ status: "applied" });
        expect(await requestOf(request.fresh)).toMatchObject({
          status: "applied",
        });
        expect(await epochOf(who)).toBe(before + 1);
        expect(await press(earlier, landing())).toEqual(refused);
        expect(
          await recordChange(request.fresh, fresh, "address_change_new", who),
        ).toEqual(refused);
        expect(await read(request.fresh, fresh, g.A)).toEqual(refused);
      });

      it("records both links of one request exactly once when they are pressed at once in two sessions: the later waits for the earlier's lock and answers ready", async () => {
        const who = await staff();
        const request = await change(who);
        const current = await pressed(request.current);
        const fresh = await pressed(request.fresh);
        const first = await session();
        const second = await session();
        try {
          await first.query("begin");
          const firstAnswer = (
            await first.query(
              "select public.record_address_change($1, 'staff', $2, $3, 'address_change_current', $4) as r",
              [request.current.selector, current, g.A, who.user],
            )
          ).rows[0].r;
          const secondAnswer = second.query(
            "select public.record_address_change($1, 'staff', $2, $3, 'address_change_new', $4) as r",
            [request.fresh.selector, fresh, g.A, who.user],
          );
          expect(await waitingOnLock("record_address_change")).toBe(true);
          await first.query("commit");
          expect(firstAnswer).toEqual({ status: "waiting" });
          expect((await secondAnswer).rows[0].r).toMatchObject({
            status: "ready",
            new_email: request.to,
          });
        } finally {
          await first.end().catch(() => undefined);
          await second.end().catch(() => undefined);
        }
      });

      it("keeps a recorded request's own address when another session issues a newer request between the record and the update, and ends it when the newer request comes first (rule 2, two sessions)", async () => {
        async function recorded(who: Login) {
          const request = await change(who);
          const current = await pressed(request.current);
          await recordChange(
            request.current,
            current,
            "address_change_current",
            who,
          );
          const fresh = await pressed(request.fresh);
          const ready = await recordChange(
            request.fresh,
            fresh,
            "address_change_new",
            who,
          );
          expect(ready).toMatchObject({ status: "ready" });
          return { ...request, fresh: request.fresh, landingNew: fresh, ready };
        }

        const who = await staff();
        const first = await recorded(who);
        const pressing = await session();
        const issuing = await session();
        try {
          await pressing.query("begin");
          const pressedAgain = (
            await pressing.query(
              "select public.record_address_change($1, 'staff', $2, $3, 'address_change_new', $4) as r",
              [first.fresh.selector, first.landingNew, g.A, who.user],
            )
          ).rows[0].r;
          const newer = issuing.query(
            "select public.issue_address_change($1, 'staff', $2, $3, $4, $5, $6, $7, $8, $9, $10, 3600) as r",
            [
              g.A,
              who.user,
              who.email,
              newAddress(),
              newSelector(),
              randomBytes(32),
              randomBytes(60),
              newSelector(),
              randomBytes(32),
              randomBytes(60),
            ],
          );
          expect(await waitingOnLock("issue_address_change")).toBe(true);
          await pressing.query("commit");
          expect(pressedAgain).toMatchObject({
            status: "ready",
            new_email: first.to,
            request_id: first.ready.request_id,
          });
          expect((await newer).rows[0].r).toMatchObject({ issued: true });
        } finally {
          await pressing.end().catch(() => undefined);
          await issuing.end().catch(() => undefined);
        }
        expect(await requestOf(first.fresh)).toMatchObject({ status: "ended" });

        const late = await staff();
        const second = await recorded(late);
        await f.issueAddressChange(late, newAddress());
        expect(
          await recordChange(
            second.fresh,
            second.landingNew,
            "address_change_new",
            late,
          ),
        ).toEqual(refused);
        expect(await emailOf(late)).toBe(late.email);
      });

      it("issues only for an active member who is no platform operator, from the login's own current address, never to that address, and never to an address another login's pending request names", async () => {
        const who = await staff();
        expect(
          (await f.issueAddressChange(who, who.email.toUpperCase())).answer,
        ).toEqual({ issued: false });
        expect(
          (
            await f.issueAddressChange(who, newAddress(), {
              current: (await login()).email,
            })
          ).answer,
        ).toEqual({ issued: false });
        const outsider = await member(await login(), tenantB);
        expect(
          (await f.issueAddressChange(outsider, newAddress())).answer,
        ).toEqual({ issued: false });
        const operator = await staff();
        await admin.query(
          "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'n4-2c test', 'D3')",
          [operator.user],
        );
        expect(
          (await f.issueAddressChange(operator, newAddress())).answer,
        ).toEqual({ issued: false });
        expect(
          (
            await f.issueAddressChange(who, newAddress(), {
              generation: g.claimed,
            })
          ).answer,
        ).toEqual({ issued: false });
        const wanted = newAddress();
        await change(who, wanted);
        const rival = await staff();
        expect((await f.issueAddressChange(rival, wanted)).answer).toEqual({
          issued: false,
        });
      });
    });
  },
);
