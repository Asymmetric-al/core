import { z } from "zod";
import { readOptionalColumn, readRows } from "../../../fixtures/pg-results";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import {
  readCommand,
  readInteger,
  readRow,
  readText,
} from "../issue-2681/postgres-result";
import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import type { QueryResult } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { landingDigest } from "../../../../packages/api/src/auth/link-seal";
import { doorwayOnPostgres } from "./doorway-on-postgres";
import {
  CORE,
  digest,
  newSelector,
  protectedLinkFixtures,
} from "./protected-links-fixtures";
import type { Answer, Link, Login } from "./protected-links-fixtures";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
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
      tenantA,
      tenantB,
      g,
      sites,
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

    const opened: Client[] = [];

    beforeAll(() => f.setup());
    afterEach(() =>
      Promise.all(opened.splice(0).map((c) => c.end().catch(() => undefined))),
    );

    afterAll(() => f.teardown());

    const refused: Answer = { status: "refused" };

    const sleep = (ms: number) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      });

    async function rawSession(): Promise<Client> {
      const c = new Client({ connectionString: ADMIN_URL });
      opened.push(c);
      await c.connect();

      return c;
    }

    async function session(): Promise<Client> {
      const c = await rawSession();
      await c.query("set role service_role");

      return c;
    }

    const pidOf = async (c: Client) =>
      readInteger(
        readRow((await c.query("select pg_backend_pid() as pid")).rows[0]).pid,
      );

    async function waitsFor(waiter: number, holder: number): Promise<boolean> {
      for (let tries = 0; tries < 50; tries += 1) {
        const { rows } = await admin.query(
          "select $2::int = any(pg_blocking_pids($1::int)) as blocked",
          [waiter, holder],
        );

        if (readOptionalColumn(rows[0], "blocked") === true) {
          return true;
        }

        await sleep(100);
      }

      return false;
    }

    const settled = async (query: Promise<QueryResult>) => {
      let result: QueryResult;

      try {
        result = await query;
      } catch (error) {
        if (error === null || error === undefined) {
          throw new TypeError("Missing query error", { cause: error });
        }

        return {
          failed: isRecord(error) ? (error.code ?? "unknown") : "unknown",
        };
      }

      return { answer: readCommand(result.rows[0]) };
    };

    const issueIn = async (c: Client, who: Login, to: string, epoch: number) =>
      await c.query(
        "select public.issue_address_change($1, 'staff', $2, $3, $4, $5, $6, $7, $8, $9, $10, 3600, true, $11) as r",
        [
          await f.assignmentOf(who),
          who.user,
          who.email,
          to,
          newSelector(),
          randomBytes(32),
          randomBytes(60),
          newSelector(),
          randomBytes(32),
          randomBytes(60),
          epoch,
        ],
      );

    const epochRead = (who: Login) =>
      f.asService(async (c) =>
        Number(
          readRow(
            (
              await c.query("select public.login_link_epoch($1) as r", [
                who.user,
              ])
            ).rows[0],
          ).r,
        ),
      );

    const changeRowsOf = async (who: Login) =>
      readRows(
        (
          await admin.query(
            `select (select count(*)::int from public.protected_action_links
                    where recipient_user_id = $1
                      and kind in ('address_change_current', 'address_change_new')) as links,
                  (select count(*)::int from private.login_address_changes where user_id = $1) as requests`,
            [who.user],
          )
        ).rows,
      )[0];

    const recordIn = (
      c: Client,
      link: Link,
      mine: Buffer,
      kind: Side,
      who: Login,
    ) =>
      c.query(
        "select public.record_address_change($1, 'staff', $2, $3, $4, $5) as r",
        [link.selector, mine, CORE, kind, who.user],
      );

    const emailOf = async (who: Login) =>
      readOptionalColumn(
        (
          await admin.query("select email from auth.users where id = $1", [
            who.user,
          ])
        ).rows[0],
        "email",
      );

    const requestOf = async (link: Link) =>
      readRows(
        (
          await admin.query(
            `select c.id::text, c.status, c.new_email_normalized
             from private.login_address_changes c
             join public.protected_action_links l on l.id in (c.current_link_id, c.new_link_id)
            where l.selector = $1`,
            [link.selector],
          )
        ).rows,
      )[0];

    const epochOf = async (who: Login) =>
      Number(
        readOptionalColumn(
          (
            await admin.query(
              "select coalesce((select epoch from private.login_link_epochs where user_id = $1), 0)::text as epoch",
              [who.user],
            )
          ).rows[0],
          "epoch",
        ),
      );

    const revoke = (selector: string) =>
      admin.query(
        "update public.membership_invitations set status = 'revoked', revoked_at = now() where selector = $1",
        [selector],
      );

    async function pressed(link: Link, generation = CORE) {
      const mine = landing();
      await expect(
        press(link, mine, { generation, sealed: randomBytes(70) }),
      ).resolves.toMatchObject({ status: "redeemed" });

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
        await expect(press(link, landing())).resolves.toEqual(refused);

        const later = await login({ confirmed: false });
        const first = await f.invitation(later.email, "staff");
        const pressedLink = await f.issueInvitation(later, first);
        const mine = await pressed(pressedLink);
        await revoke(first);
        await f.invitation(later.email, "staff");
        await expect(read(pressedLink, mine, CORE)).resolves.toEqual(refused);
        await expect(
          open(pressedLink, mine, CORE, ["invitation"]),
        ).resolves.toEqual(refused);
        await expect(
          confirm(pressedLink, mine, CORE, ["invitation", later.user]),
        ).resolves.toEqual(refused);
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
        await expect(open(link, mine, CORE, ["invitation"])).resolves.toEqual(
          refused,
        );

        const other = await login({ confirmed: false });
        const own = await f.invitation(other.email, "staff");
        const ownLink = await f.issueInvitation(other, own);
        const theirs = await pressed(ownLink);
        await admin.query(
          "update public.membership_invitations set status = 'accepted', accepted_at = now(), accepted_by = $2 where selector = $1",
          [own, other.user],
        );
        await expect(
          open(ownLink, theirs, CORE, ["invitation"]),
        ).resolves.toMatchObject({
          status: "sealed",
        });
        await confirm(ownLink, theirs, CORE, ["invitation", other.user]);
        await expect(
          open(ownLink, theirs, CORE, ["invitation"]),
        ).resolves.toEqual({
          status: "open",
          recipient_user_id: other.user,
        });
        await admin.query(
          "update public.membership_invitations set status = 'revoked', accepted_at = null, revoked_at = now() where selector = $1",
          [own],
        );
        await expect(
          open(ownLink, theirs, CORE, ["invitation"]),
        ).resolves.toEqual(refused);
      });

      it("refuses a second use and a second look at a used landing, and a link issued in between still opens", async () => {
        const who = await login({ confirmed: false });
        const first = await f.invitation(who.email, "staff");
        const link = await f.issueInvitation(who, first);
        const mine = await pressed(link);
        const recipient: [string, string] = ["invitation", who.user];
        await admin.query(
          "update public.membership_invitations set status = 'accepted', accepted_at = now(), accepted_by = $2 where selector = $1",
          [first, who.user],
        );
        await confirm(link, mine, CORE, recipient);
        const firstBrowser = await session();
        const secondBrowser = await session();
        const holder = await pidOf(firstBrowser);
        const waiter = await pidOf(secondBrowser);

        const finish = (client: Client) =>
          settled(
            client.query(
              "select public.consume_protected_landing($1, $2, $3, $4, $5, $6) as r",
              [link.selector, link.surface, mine, CORE, ...recipient],
            ),
          );

        await firstBrowser.query("begin");

        try {
          await expect(finish(firstBrowser)).resolves.toEqual({
            answer: { status: "landed" },
          });
          const overlapping = finish(secondBrowser);

          await expect(waitsFor(waiter, holder)).resolves.toBe(true);
          await firstBrowser.query("commit");
          await expect(overlapping).resolves.toEqual({ answer: refused });
        } catch (error) {
          await firstBrowser.query("rollback");
          throw error;
        }

        const next = await f.invitation(who.email, "staff");
        const later = await f.issueInvitation(who, next);
        await expect(consume(link, mine, CORE, recipient)).resolves.toEqual(
          refused,
        );
        await expect(open(link, mine, CORE, ["invitation"])).resolves.toEqual(
          refused,
        );
        await expect(
          open(later, await pressed(later), CORE, ["invitation"]),
        ).resolves.toMatchObject({ status: "sealed" });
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
        const inItsOwn = await f.issueInvitation(who, elsewhere);
        expect(
          inItsOwn.answer,
          "another organization's invitation anchors the link to that organization (N5 part 2)",
        ).toMatchObject({ issued: true });

        const owner = await admin.query(
          "select tenant_id from public.protected_action_links where selector = $1",
          [inItsOwn.selector],
        );

        expect(owner.rows).toEqual([{ tenant_id: tenantB }]);

        for (const [selector, why] of [
          [theirs, "another address's invitation"],
          [missionary, "another role's invitation"],
          [newSelector(), "no invitation"],
        ] as const) {
          expect((await f.issueInvitation(who, selector)).answer, why).toEqual({
            issued: false,
          });
        }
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
        await expect(press(pressLink, landing())).resolves.toEqual(refused);
        await expect(stored(pressLink)).resolves.toMatchObject({
          status: "issued",
        });

        const atSeal = await login({ confirmed: false });
        const sealLink = await registration(atSeal);
        const sealing = landing();
        await expect(f.redeem(sealLink, CORE, sealing)).resolves.toMatchObject({
          status: "redeemed",
        });
        await confirmLogin(atSeal);
        await expect(
          f.seal(sealLink, sealing, CORE, [randomBytes(70)]),
        ).resolves.toEqual(refused);

        const atRead = await login({ confirmed: false });
        const readLink = await registration(atRead);
        const reading = await pressed(readLink);
        await confirmLogin(atRead);
        await expect(read(readLink, reading, CORE)).resolves.toEqual(refused);
        await expect(
          open(readLink, reading, CORE, ["registration"]),
        ).resolves.toEqual(refused);
        await expect(
          press(readLink, landing(), { existing: reading }),
        ).resolves.toEqual(refused);

        const stashedBy = await login({ confirmed: false });
        const stashLink = await registration(stashedBy);
        const stashing = await pressed(stashLink);
        await expect(
          call(
            "select public.stash_protected_landing_session($1, $2, $3, $4, $5, $6, $7) as r",
            [
              stashLink.selector,
              "donor_account",
              stashing,
              CORE,
              "registration",
              stashedBy.user,
              randomBytes(90),
            ],
          ),
        ).resolves.toEqual({ status: "stashed" });
        await confirmLogin(stashedBy);
        await expect(read(stashLink, stashing, CORE)).resolves.toMatchObject({
          status: "live",
          state: "redeemed",
        });
        await expect(
          open(stashLink, stashing, CORE, ["registration"]),
        ).resolves.toMatchObject({ status: "session" });
        await expect(
          press(stashLink, landing(), { existing: stashing }),
        ).resolves.toMatchObject({ status: "resumed" });
      });

      it("bounds an earlier link by its own expiry, and the landing by its own, when the step after a password save answered 503 and nothing advanced the epoch (item 33)", async () => {
        const who = await staff();
        await member(who, tenantB);
        const earlier = await issue(who, { tenant: tenantB });
        const saved = await issue(who);
        const mine = await pressed(saved);
        const before = await epochOf(who);
        await expect(press(earlier, landing())).resolves.toMatchObject({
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
        await expect(press(earlier, landing())).resolves.toEqual(refused);
        await expect(
          confirm(saved, mine, CORE, ["recovery", who.user]),
        ).resolves.toEqual(refused);
        await expect(epochOf(who)).resolves.toBe(before);
      });

      it("refuses to confirm a landing that has no seal (item 45)", async () => {
        const who = await staff();
        const link = await issue(who);
        const mine = landing();
        await expect(f.redeem(link, CORE, mine)).resolves.toMatchObject({
          status: "redeemed",
        });
        await expect(stored(link)).resolves.toMatchObject({
          seal_version: null,
        });
        await expect(
          confirm(link, mine, CORE, ["recovery", who.user]),
        ).resolves.toEqual(refused);
        await expect(stored(link)).resolves.toMatchObject({
          status: "redeemed",
        });
      });

      it("extends an issuance lease only while it is held when its row lock is had: a second session waits across its expiry and is refused (items 43, 47)", async () => {
        const account = `n4-2c-lease-${randomUUID()}@example.test`;
        f.trackLeaseAccount(account);

        const token = await f.asService(async (c) =>
          readText(
            readRow(
              (
                await c.query(
                  "select public.take_link_issuance_lease($1) as r",
                  [account],
                )
              ).rows[0],
            ).r,
          ),
        );

        const where =
          "account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')";

        const holder = await rawSession();
        const waiter = await session();

        try {
          const [holderPid, waiterPid] = [
            await pidOf(holder),
            await pidOf(waiter),
          ];

          await admin.query(
            `update private.link_issuance_leases set expires_at = clock_timestamp() + interval '1500 milliseconds' where ${where}`,
            [account],
          );
          await holder.query("begin");
          await holder.query(
            `select 1 from private.link_issuance_leases where ${where} for update`,
            [account],
          );

          const before = z
            .date()
            .nullish()
            .parse(
              readOptionalColumn(
                (
                  await holder.query(
                    `select expires_at from private.link_issuance_leases where ${where}`,
                    [account],
                  )
                ).rows[0],
                "expires_at",
              ),
            );

          const extended = waiter.query(
            "select public.extend_link_issuance_lease($1, $2, 300) as r",
            [account, token],
          );

          await expect(waitsFor(waiterPid, holderPid)).resolves.toBe(true);
          expect(
            readRows(
              (
                await admin.query(
                  `select clock_timestamp() < expires_at as held from private.link_issuance_leases where ${where}`,
                  [account],
                )
              ).rows,
            ),
            "the waiter blocked while the lease was still held",
          ).toEqual([{ held: true }]);
          await sleep(2000);
          await holder.query("commit");
          expect(readRow((await extended).rows[0]).r).toBe(false);

          const after = z
            .date()
            .nullish()
            .parse(
              readOptionalColumn(
                (
                  await admin.query(
                    `select expires_at from private.link_issuance_leases where ${where}`,
                    [account],
                  )
                ).rows[0],
                "expires_at",
              ),
            );

          expect(after?.getTime()).toBe(before?.getTime());
        } finally {
          await holder.end().catch(() => undefined);
          await waiter.end().catch(() => undefined);
        }
      });

      it("refuses a press and a confirmation whose expiry passed while a second session waited for the row's lock, and changes no row (item 47)", async () => {
        const who = await staff();
        const link = await issue(who);
        const lander = await staff();
        const landed = await issue(lander);
        const mine = await pressed(landed);
        const holder = await rawSession();
        const pressing = await session();
        const confirming = await session();

        try {
          const [holderPid, pressingPid, confirmingPid] = [
            await pidOf(holder),
            await pidOf(pressing),
            await pidOf(confirming),
          ];

          await admin.query(
            "update public.protected_action_links set expires_at = clock_timestamp() + interval '2500 milliseconds' where selector = $1",
            [link.selector],
          );
          await admin.query(
            "update public.protected_action_links set landing_expires_at = clock_timestamp() + interval '2500 milliseconds' where selector = $1",
            [landed.selector],
          );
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
              CORE,
              landing(),
              randomBytes(70),
            ],
          );

          const confirmAnswer = confirming.query(
            "select public.confirm_protected_landing($1, 'staff', $2, $3, 'recovery', $4) as r",
            [landed.selector, mine, CORE, lander.user],
          );

          await expect(waitsFor(pressingPid, holderPid)).resolves.toBe(true);
          await expect(waitsFor(confirmingPid, holderPid)).resolves.toBe(true);
          expect(
            readRows(
              (
                await admin.query(
                  `select selector,
                        clock_timestamp() + interval '1 second'
                          <= case when selector = $1 then expires_at else landing_expires_at end as live
                   from public.protected_action_links
                  where selector = any(array[$1, $2])
                  order by selector = $1 desc`,
                  [link.selector, landed.selector],
                )
              ).rows,
            ),
            "each waiter blocked while its link was still eligible",
          ).toEqual([
            { selector: link.selector, live: true },
            { selector: landed.selector, live: true },
          ]);
          await sleep(2000);
          await holder.query("commit");
          expect(readRow((await pressAnswer).rows[0]).r).toEqual(refused);
          expect(readRow((await confirmAnswer).rows[0]).r).toEqual(refused);
          await expect(stored(link)).resolves.toMatchObject({
            status: "issued",
            seal_version: 1,
            landing_digest: null,
          });
          await expect(stored(landed)).resolves.toMatchObject({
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
              and p.proname in ('issue_invitation_link', 'issue_address_change', 'record_address_change', 'finish_address_change', 'login_link_epoch')
            order by 1`,
        );

        expect(readRows(calls.rows)).toHaveLength(9);

        for (const row of readRows(calls.rows)) {
          expect(row, readText(row.signature)).toMatchObject({
            anon: false,
            authenticated: false,
            service_role: true,
          });
        }

        const helpers = await admin.query(
          `select p.oid::regprocedure::text as signature,
                  has_function_privilege('service_role', p.oid, 'EXECUTE') as service,
                  has_function_privilege('tenant_guard', p.oid, 'EXECUTE') as guard
             from pg_proc p
            where p.pronamespace = 'private'::regnamespace
              and p.proname in ('bound_invitation_admits_link', 'open_address_change', 'record_address_change_side', 'finish_address_change_request', 'address_change_admits')
            order by 1`,
        );

        expect(readRows(helpers.rows)).toHaveLength(5);

        for (const row of readRows(helpers.rows)) {
          expect(row, readText(row.signature)).toMatchObject({
            service: false,
            guard: true,
          });
        }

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
        await expect(epochOf(who)).resolves.toBe(before + 1);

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
            generation: CORE,
            recipient: who.user,
            email: who.email,
            status: "issued",
          },
          {
            kind: "address_change_new",
            surface: "staff",
            generation: CORE,
            recipient: who.user,
            email: request.to,
            status: "issued",
          },
        ]);
        await expect(requestOf(request.current)).resolves.toMatchObject({
          status: "pending",
          new_email_normalized: request.to,
        });
        await expect(press(earlier, landing())).resolves.toEqual(refused);
      });

      it("records a change of address only while the staff surface is mapped to the name its links were issued for, so after a move the record step is refused before any provider call and nothing changes; a change already recorded and applied by the provider still finishes applied after a move, and the link epoch advances once (issue 2671 carry item 10)", async () => {
        const who = await staff();
        const request = await change(who);
        const current = await pressed(request.current);
        const fresh = await pressed(request.fresh);
        const moved = `n4-2c-moved-${randomUUID().slice(0, 8)}.example.test`;

        const move = (host: string) =>
          admin.query(
            "update private.core_surface_hosts set host = $1 where surface = 'staff'",
            [host],
          );

        await move(moved);

        try {
          await expect(
            recordChange(
              request.current,
              current,
              "address_change_current",
              who,
            ),
          ).resolves.toEqual(refused);
        } finally {
          await move(f.core.staff);
        }

        await expect(requestOf(request.current)).resolves.toMatchObject({
          status: "pending",
        });
        await recordChange(
          request.current,
          current,
          "address_change_current",
          who,
        );

        const ready = await recordChange(
          request.fresh,
          fresh,
          "address_change_new",
          who,
        );

        expect(ready).toMatchObject({ status: "ready", new_email: request.to });
        const before = await epochOf(who);
        await move(moved);
        let finished: unknown;

        try {
          finished = await finishChange(
            request.fresh,
            fresh,
            "address_change_new",
            who,
            String(ready.request_id),
            true,
          );
        } finally {
          await move(f.core.staff);
        }

        expect(finished).toEqual({ status: "applied" });
        await expect(requestOf(request.fresh)).resolves.toMatchObject({
          status: "applied",
        });
        await expect(epochOf(who)).resolves.toBe(before + 1);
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
          await expect(
            recordChange(linkOf(first), firstLanding, first, who),
          ).resolves.toEqual({ status: "waiting" });
          await expect(emailOf(who), order.join(" then ")).resolves.toBe(
            who.email,
          );
          await expect(requestOf(request.current)).resolves.toMatchObject({
            status: "pending",
          });
          await expect(stored(linkOf(first))).resolves.toMatchObject({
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
          await expect(requestOf(request.fresh)).resolves.toMatchObject({
            status: "recorded",
          });
          await expect(emailOf(who)).resolves.toBe(who.email);
        }
      });

      it("never combines the links of two requests: a newer request ends the older one, pressed or not (rules 1 and 3)", async () => {
        const who = await staff();
        const older = await change(who);
        const olderCurrent = await pressed(older.current);
        await expect(
          recordChange(
            older.current,
            olderCurrent,
            "address_change_current",
            who,
          ),
        ).resolves.toEqual({ status: "waiting" });
        const newer = await change(who);
        await expect(press(older.fresh, landing())).resolves.toEqual(refused);
        await expect(
          recordChange(
            older.current,
            olderCurrent,
            "address_change_current",
            who,
          ),
        ).resolves.toEqual(refused);
        await expect(requestOf(older.current)).resolves.toMatchObject({
          status: "ended",
        });
        const newerNew = await pressed(newer.fresh);
        await expect(
          recordChange(newer.fresh, newerNew, "address_change_new", who),
        ).resolves.toEqual({ status: "waiting" });
        const newerCurrent = await pressed(newer.current);
        await expect(
          recordChange(
            newer.current,
            newerCurrent,
            "address_change_current",
            who,
          ),
        ).resolves.toMatchObject({ status: "ready", new_email: newer.to });
      });

      it("refuses a link pressed on another name or surface, recorded under another kind or by another login, or issued for another organization's name (rule 1)", async () => {
        const who = await staff();
        await member(who, tenantB);
        const request = await change(who);
        await expect(
          press(request.current, landing(), { generation: g.A2 }),
        ).resolves.toEqual(refused);
        await expect(
          press(request.current, landing(), { surface: "missionary" }),
        ).resolves.toEqual(refused);
        await expect(
          press(request.current, landing(), { generation: g.B }),
        ).resolves.toEqual(refused);
        const mine = await pressed(request.current);
        const stranger = await staff();
        await expect(
          recordChange(
            request.current,
            mine,
            "address_change_current",
            stranger,
          ),
        ).resolves.toEqual(refused);
        await expect(
          recordChange(request.current, mine, "address_change_new", who),
        ).resolves.toEqual(refused);
        await expect(
          recordChange(
            request.current,
            mine,
            "address_change_current",
            who,
            g.B,
          ),
        ).resolves.toEqual(refused);
        await expect(
          recordChange(
            request.current,
            landing(),
            "address_change_current",
            who,
          ),
        ).resolves.toEqual(refused);
        await expect(
          recordChange(request.current, mine, "address_change_current", who),
        ).resolves.toEqual({ status: "waiting" });
      });

      it("ends a pending request on a password change and on a recovery (the epoch, rule 3)", async () => {
        const changed = await staff();
        const byPassword = await change(changed);
        const passwordSide = await pressed(byPassword.current);
        await f.asService((c) =>
          c.query("select public.advance_login_link_epoch($1)", [changed.user]),
        );
        await expect(
          recordChange(
            byPassword.current,
            passwordSide,
            "address_change_current",
            changed,
          ),
        ).resolves.toEqual(refused);

        const recovered = await staff();
        const byRecovery = await change(recovered);
        const recoverySide = await pressed(byRecovery.fresh);
        const recovery = await issue(recovered);
        const recoveryLanding = await pressed(recovery);
        await expect(
          open(recovery, recoveryLanding, CORE, ["recovery"]),
        ).resolves.toMatchObject({ status: "sealed" });
        await expect(
          confirm(recovery, recoveryLanding, CORE, [
            "recovery",
            recovered.user,
          ]),
        ).resolves.toEqual({ status: "opened" });
        await expect(
          consume(recovery, recoveryLanding, CORE, [
            "recovery",
            recovered.user,
          ]),
        ).resolves.toEqual({ status: "landed" });
        await expect(
          recordChange(
            byRecovery.fresh,
            recoverySide,
            "address_change_new",
            recovered,
          ),
        ).resolves.toEqual(refused);
      });

      async function issuedOnceEnded(
        who: Login,
        complete: (c: Client) => Promise<QueryResult> | Promise<void>,
      ) {
        const epoch = await epochRead(who);
        const completing = await session();
        const issuing = await session();

        const [completingPid, issuingPid] = [
          await pidOf(completing),
          await pidOf(issuing),
        ];

        await completing.query("begin");
        await complete(completing);
        const issued = settled(issueIn(issuing, who, newAddress(), epoch));
        await expect(
          waitsFor(issuingPid, completingPid),
          "the issue waits for the epoch lock",
        ).resolves.toBe(true);
        await completing.query("commit");

        return { epoch, issued: await issued };
      }

      it("issues nothing once a password change has completed since the request read the login's epoch, even one the issue waited for: no link, no request, no advance, and a link issued after the change stays live (rule 3, T5)", async () => {
        const who = await staff();

        const { epoch, issued } = await issuedOnceEnded(who, (c) =>
          c.query("select public.advance_login_link_epoch($1)", [who.user]),
        );

        expect(issued).toEqual({ answer: { issued: false } });
        await expect(changeRowsOf(who)).resolves.toEqual({
          links: 0,
          requests: 0,
        });
        await expect(epochOf(who)).resolves.toBe(epoch + 1);

        const before = await epochRead(who);
        await f.asService((c) =>
          c.query("select public.advance_login_link_epoch($1)", [who.user]),
        );
        const later = await issue(who);
        expect(later.answer).toMatchObject({ issued: true });
        expect(
          (await f.issueAddressChange(who, newAddress(), { epoch: before }))
            .answer,
        ).toEqual({ issued: false });
        await expect(epochOf(who)).resolves.toBe(before + 1);
        await expect(changeRowsOf(who)).resolves.toEqual({
          links: 0,
          requests: 0,
        });
        await pressed(later);

        expect((await change(who)).answer).toMatchObject({ issued: true });
      });

      it("issues nothing once a recovery has completed since the request read the login's epoch, even one the issue waited for: no link, no request, no advance (rule 3, T5)", async () => {
        const who = await staff();
        const recovery = await issue(who);
        const recoveryLanding = await pressed(recovery);
        await expect(
          open(recovery, recoveryLanding, CORE, ["recovery"]),
        ).resolves.toMatchObject({ status: "sealed" });
        await expect(
          confirm(recovery, recoveryLanding, CORE, ["recovery", who.user]),
        ).resolves.toEqual({ status: "opened" });

        const { epoch, issued } = await issuedOnceEnded(who, async (c) =>
          expect(
            readRow(
              (
                await c.query(
                  "select public.consume_protected_landing($1, $2, $3, $4, 'recovery', $5) as r",
                  [
                    recovery.selector,
                    recovery.surface,
                    recoveryLanding,
                    CORE,
                    who.user,
                  ],
                )
              ).rows[0],
            ).r,
          ).toEqual({ status: "landed" }),
        );

        expect(issued).toEqual({ answer: { issued: false } });
        await expect(changeRowsOf(who)).resolves.toEqual({
          links: 0,
          requests: 0,
        });
        await expect(epochOf(who)).resolves.toBe(epoch + 1);

        expect((await change(who)).answer).toMatchObject({ issued: true });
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
        await expect(
          recordChange(toTaken.current, current, "address_change_current", who),
        ).resolves.toEqual({ status: "waiting" });
        const fresh = await pressed(toTaken.fresh);
        await expect(
          recordChange(toTaken.fresh, fresh, "address_change_new", who),
        ).resolves.toEqual({ status: "declined" });
        await expect(requestOf(toTaken.fresh)).resolves.toMatchObject({
          status: "declined",
        });
        await expect(emailOf(who)).resolves.toBe(who.email);
        await expect(emailOf(taken)).resolves.toBe(taken.email);
        await expect(
          recordChange(toTaken.fresh, fresh, "address_change_new", who),
        ).resolves.toEqual(refused);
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
        await expect(read(request.fresh, fresh, CORE)).resolves.toMatchObject({
          status: "live",
          state: "landed",
        });
        const earlier = await issue(who);
        const before = await epochOf(who);
        await expect(
          finishChange(
            request.fresh,
            landing(),
            "address_change_new",
            who,
            String(ready.request_id),
            true,
          ),
        ).resolves.toEqual(refused);
        await expect(
          finishChange(
            request.fresh,
            fresh,
            "address_change_new",
            who,
            String(ready.request_id),
            true,
          ),
        ).resolves.toEqual({ status: "applied" });
        await expect(requestOf(request.fresh)).resolves.toMatchObject({
          status: "applied",
        });
        await expect(epochOf(who)).resolves.toBe(before + 1);
        await expect(press(earlier, landing())).resolves.toEqual(refused);
        await expect(
          recordChange(request.fresh, fresh, "address_change_new", who),
        ).resolves.toEqual(refused);
        await expect(read(request.fresh, fresh, CORE)).resolves.toEqual(
          refused,
        );
      });

      it("records both links of one request exactly once when they are pressed at once in two sessions: the later waits for the earlier's lock and answers ready", async () => {
        const who = await staff();
        const request = await change(who);
        const current = await pressed(request.current);
        const fresh = await pressed(request.fresh);
        const first = await session();
        const second = await session();

        try {
          const [firstPid, secondPid] = [
            await pidOf(first),
            await pidOf(second),
          ];

          await first.query("begin");

          const firstAnswer = readRow(
            (
              await recordIn(
                first,
                request.current,
                current,
                "address_change_current",
                who,
              )
            ).rows[0],
          ).r;

          const secondAnswer = settled(
            recordIn(second, request.fresh, fresh, "address_change_new", who),
          );

          await expect(waitsFor(secondPid, firstPid)).resolves.toBe(true);
          await first.query("commit");
          expect(firstAnswer).toEqual({ status: "waiting" });
          await expect(secondAnswer).resolves.toMatchObject({
            answer: { status: "ready", new_email: request.to },
          });
        } finally {
          await first.end().catch(() => undefined);
          await second.end().catch(() => undefined);
        }
      });

      it("serializes a recorded request's repeated record and a newer request's issue in the database: the record answers that request's own address and payload, and a record after the newer request is refused (rule 2, two sessions; the provider's update is issue 2877 item 58)", async () => {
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
        const epoch = await epochRead(who);
        const pressing = await session();
        const issuing = await session();

        try {
          const [pressingPid, issuingPid] = [
            await pidOf(pressing),
            await pidOf(issuing),
          ];

          await pressing.query("begin");

          const pressedAgain = readRow(
            (
              await recordIn(
                pressing,
                first.fresh,
                first.landingNew,
                "address_change_new",
                who,
              )
            ).rows[0],
          ).r;

          const newer = settled(issueIn(issuing, who, newAddress(), epoch));
          await expect(waitsFor(issuingPid, pressingPid)).resolves.toBe(true);
          await pressing.query("commit");
          expect(pressedAgain).toMatchObject({
            status: "ready",
            new_email: first.to,
            request_id: first.ready.request_id,
          });
          await expect(newer).resolves.toMatchObject({
            answer: { issued: true },
          });
        } finally {
          await pressing.end().catch(() => undefined);
          await issuing.end().catch(() => undefined);
        }

        await expect(requestOf(first.fresh)).resolves.toMatchObject({
          status: "ended",
        });

        const late = await staff();
        const second = await recorded(late);
        await f.issueAddressChange(late, newAddress());
        await expect(
          recordChange(
            second.fresh,
            second.landingNew,
            "address_change_new",
            late,
          ),
        ).resolves.toEqual(refused);
        await expect(emailOf(late)).resolves.toBe(late.email);
      });

      it("issues only for an active member who is no platform operator, from the login's own current address, and never to that address", async () => {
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
              membership: randomUUID(),
            })
          ).answer,
        ).toEqual({ issued: false });
      });

      const lapse = (...links: Link[]) =>
        admin.query(
          "update public.protected_action_links set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where selector = any($1::text[])",
          [links.map((link) => link.selector)],
        );

      it("frees an address that only an expired or ended request names: another member asks for it at once and gets both links, and the stale row is retired (R1, the review's case A)", async () => {
        const abandoned = await staff();
        const next = await staff();
        const lapsed = newAddress();
        const expired = await change(abandoned, lapsed);
        await lapse(expired.current, expired.fresh);
        const afterExpiry = await f.issueAddressChange(next, lapsed);
        expect(afterExpiry.answer).toMatchObject({ issued: true });
        await expect(stored(afterExpiry.fresh)).resolves.toMatchObject({
          status: "issued",
        });
        await expect(stored(expired.fresh)).resolves.toMatchObject({
          status: "replaced",
        });

        const changedPassword = await staff();
        const later = await staff();
        const ended = newAddress();
        const byPassword = await change(changedPassword, ended);
        await f.asService((c) =>
          c.query("select public.advance_login_link_epoch($1)", [
            changedPassword.user,
          ]),
        );
        const afterEpoch = await f.issueAddressChange(later, ended);
        expect(afterEpoch.answer).toMatchObject({ issued: true });
        await expect(stored(afterEpoch.fresh)).resolves.toMatchObject({
          status: "issued",
        });
        await expect(stored(byPassword.fresh)).resolves.toMatchObject({
          status: "replaced",
        });
      });

      it("frees an address whose live request was issued on a name the staff surface no longer maps to: after a move, another member asks for it and gets both links, and the stale link is replaced (AL-2671 PR 1c fix item 5)", async () => {
        const holder = await staff();
        const next = await staff();
        const wanted = newAddress();
        const before = await change(holder, wanted);
        await expect(stored(before.fresh)).resolves.toMatchObject({
          status: "issued",
        });
        const moved = `n4-2c-moved-${randomUUID().slice(0, 8)}.example.test`;

        const move = (host: string) =>
          admin.query(
            "update private.core_surface_hosts set host = $1 where surface = 'staff'",
            [host],
          );

        await move(moved);

        try {
          const after = await f.issueAddressChange(next, wanted);
          expect(after.answer).toMatchObject({
            issued: true,
            deliver_new: true,
          });
          await expect(stored(after.fresh)).resolves.toMatchObject({
            status: "issued",
          });
          await expect(stored(before.fresh)).resolves.toMatchObject({
            status: "replaced",
          });
        } finally {
          await move(f.core.staff);
        }
      });

      it("never fails an issue on another login's leftover link for the caller's own address: a member that changed away from the address elsewhere leaves nothing that blocks its next owner (R1, the review's case B)", async () => {
        const moved = await staff();
        await member(moved, tenantB);
        const shared = moved.email;
        const leftover = await change(moved);
        const elsewhere = newAddress();
        await admin.query("update auth.users set email = $2 where id = $1", [
          moved.user,
          elsewhere,
        ]);
        await f.asService((c) =>
          c.query("select public.advance_login_link_epoch($1)", [moved.user]),
        );
        const owner = await login();
        await admin.query("update auth.users set email = $2 where id = $1", [
          owner.user,
          shared,
        ]);
        await member(owner);

        const next = await f.issueAddressChange(
          { user: owner.user, email: shared },
          newAddress(),
        );

        expect(next.answer).toMatchObject({ issued: true });
        await expect(stored(next.current)).resolves.toMatchObject({
          status: "issued",
        });
        await expect(stored(leftover.current)).resolves.toMatchObject({
          status: "replaced",
        });
      });

      it("takes a login's link rows before its epoch lock: a newer request issued while a press holds the redeemed link waits for that press, the press records its side, and the newer request then ends it (R2, two sessions)", async () => {
        const who = await staff();
        const older = await change(who);
        const olderCurrent = await pressed(older.current);
        const epoch = await epochRead(who);
        const pressing = await rawSession();
        const issuing = await session();

        try {
          const [pressingPid, issuingPid] = [
            await pidOf(pressing),
            await pidOf(issuing),
          ];

          await pressing.query("begin");
          await pressing.query(
            "select 1 from public.protected_action_links where selector = $1 for update",
            [older.current.selector],
          );
          const newer = settled(issueIn(issuing, who, newAddress(), epoch));
          await expect(
            waitsFor(issuingPid, pressingPid),
            "the newer request waits for the press's row",
          ).resolves.toBe(true);
          await pressing.query("set local role service_role");

          const recorded = await settled(
            recordIn(
              pressing,
              older.current,
              olderCurrent,
              "address_change_current",
              who,
            ),
          );

          await pressing.query("failed" in recorded ? "rollback" : "commit");
          expect(recorded, "the press records its side").toEqual({
            answer: { status: "waiting" },
          });
          await expect(newer).resolves.toMatchObject({
            answer: { issued: true },
          });
        } finally {
          await pressing.end().catch(() => undefined);
          await issuing.end().catch(() => undefined);
        }

        await expect(requestOf(older.current)).resolves.toMatchObject({
          status: "ended",
        });
      });

      it("makes a press of a redeemed link wait while a newer request of its login holds the login, then refuses it (R2, the other order)", async () => {
        const who = await staff();
        const older = await change(who);
        const olderCurrent = await pressed(older.current);
        const epoch = await epochRead(who);
        const issuing = await session();
        const pressing = await session();

        try {
          const [issuingPid, pressingPid] = [
            await pidOf(issuing),
            await pidOf(pressing),
          ];

          await issuing.query("begin");

          const issued = readRow(
            (await issueIn(issuing, who, newAddress(), epoch)).rows[0],
          ).r;

          const recorded = settled(
            recordIn(
              pressing,
              older.current,
              olderCurrent,
              "address_change_current",
              who,
            ),
          );

          await expect(waitsFor(pressingPid, issuingPid)).resolves.toBe(true);
          await issuing.query("commit");
          expect(issued).toMatchObject({ issued: true });
          await expect(recorded).resolves.toEqual({ answer: refused });
        } finally {
          await issuing.end().catch(() => undefined);
          await pressing.end().catch(() => undefined);
        }

        await expect(requestOf(older.current)).resolves.toMatchObject({
          status: "ended",
        });
      });

      it("issues the current address's link alike when the new address is held by another member's live request or is not to be mailed, and that request can never complete (R3)", async () => {
        const free = await change(await staff());
        const wanted = newAddress();
        const holder = await staff();
        const held = await change(holder, wanted);
        const rival = await staff();

        const toHeld = await f.issueAddressChange(rival, wanted, {
          deliverNew: true,
        });

        const suppressed = await staff();

        const toSuppressed = await f.issueAddressChange(
          suppressed,
          newAddress(),
          { deliverNew: false },
        );

        for (const [label, request] of [
          ["held by another member's live request", toHeld],
          ["not to be mailed", toSuppressed],
        ] as const) {
          expect(Object.keys(request.answer).sort(), label).toEqual(
            Object.keys(free.answer).sort(),
          );
          expect(request.answer, label).toMatchObject({
            issued: true,
            deliver_new: false,
          });
          await expect(stored(request.current), label).resolves.toMatchObject({
            status: "issued",
          });
          await expect(stored(request.fresh), label).resolves.toEqual({
            status: "replaced",
            landing_digest: null,
            sealed_credential: null,
            seal_version: null,
          });
          await expect(press(request.fresh, landing()), label).resolves.toEqual(
            refused,
          );
        }

        expect(free.answer).toMatchObject({ deliver_new: true });
        await expect(stored(held.fresh)).resolves.toMatchObject({
          status: "issued",
        });
        const mine = await pressed(toHeld.current);
        await expect(
          recordChange(toHeld.current, mine, "address_change_current", rival),
        ).resolves.toEqual({ status: "waiting" });
      });

      it("answers ready with the address the request's current link was sent to, whatever the login's address reads afterwards (R4)", async () => {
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
        await expect(
          recordChange(request.fresh, fresh, "address_change_new", who),
        ).resolves.toMatchObject({
          status: "ready",
          new_email: request.to,
          old_email: who.email,
        });
        await admin.query("update auth.users set email = $2 where id = $1", [
          who.user,
          request.to,
        ]);
        await expect(
          recordChange(request.fresh, fresh, "address_change_new", who),
        ).resolves.toMatchObject({ status: "ready", old_email: who.email });
      });

      it("names the link's login when a press resumes an earlier one, so the doorway admits again (R6)", async () => {
        const who = await staff();
        const request = await change(who);
        const mine = await pressed(request.current);
        await expect(
          press(request.current, landing(), { existing: mine }),
        ).resolves.toMatchObject({
          status: "resumed",
          recipient_user_id: who.user,
        });
      });

      it("asks and confirms a change only on a surface the person may sign in to: a member without that surface's role is refused at the issue, the admission, the press, the read and the record (R9)", async () => {
        const donor = await member(await login(), tenantA, true, "donor");

        const admits = (surface: string, email: string) =>
          f.callAdmission(
            "select public.admit_site_link_recipient($1, $2, 'address_change_current', $3) as r",
            [sites[tenantA], surface, email],
          );

        await expect(admits("staff", donor.email)).resolves.toBe(false);
        await expect(admits("donor_account", donor.email)).resolves.toBe(true);
        expect(
          (await f.issueAddressChange(donor, newAddress())).answer,
        ).toEqual({ issued: false });
        expect(
          (
            await f.issueAddressChange(donor, newAddress(), {
              surface: "donor_account",
            })
          ).answer,
        ).toMatchObject({ issued: true });

        const who = await staff();
        await member(who, tenantA, true, "donor");
        await expect(admits("staff", who.email)).resolves.toBe(true);
        const request = await change(who);
        const mine = await pressed(request.current);
        await admin.query(
          "update authz.memberships set is_active = false, revoked_at = now() where user_id = $1 and role = 'staff'",
          [who.user],
        );
        await expect(admits("staff", who.email)).resolves.toBe(false);
        await expect(press(request.fresh, landing())).resolves.toEqual(refused);
        await expect(read(request.current, mine, CORE)).resolves.toEqual(
          refused,
        );
        await expect(
          recordChange(request.current, mine, "address_change_current", who),
        ).resolves.toEqual(refused);
      });

      it("admits no change of e-mail in a suspended organization, as its surfaces admit no one there (addendum A3, confirmation M-2)", async () => {
        const who = await staff(tenantB);
        const assignment = await f.assignmentOf(who, tenantB);

        const admits = () =>
          f.callAdmission(
            "select public.admit_membership_link_recipient($1, 'staff', 'address_change_current', $2) as r",
            [assignment, who.email],
          );

        await expect(admits()).resolves.toBe(true);
        await admin.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [tenantB],
        );

        try {
          await expect(admits()).resolves.toBe(false);
          expect(
            (
              await f.issueAddressChange(who, newAddress(), {
                tenant: tenantB,
              })
            ).answer,
          ).toEqual({ issued: false });
        } finally {
          await admin.query(
            "update public.tenants set status = 'active' where id = $1",
            [tenantB],
          );
        }
      });
    });

    describe("R49b (FR-110): a press binds a link sent to an existing login only when that login is signed in", () => {
      const unbound = ["protected_link_origin", "press_protected_link"];
      let doorway: Awaited<ReturnType<typeof doorwayOnPostgres>>;

      beforeAll(async () => {
        doorway = await doorwayOnPostgres(f);
      });

      afterAll(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      });

      it.each(["mailInvitation", "mailClaim"] as const)(
        "%s: another account's press and a signed-out press leave the stored link as it was issued, and the recipient's press then binds it",
        async (mail) => {
          const recipient = await login();
          const link = await doorway[mail](recipient);
          const issued = await doorway.row(link);
          expect(issued).toMatchObject({
            status: "issued",
            seal_version: 1,
            landing_digest: null,
            landing_expires_at: null,
            redeemed_at: null,
          });

          for (const visitor of [await login(), null]) {
            const refusal = await doorway.press(link, visitor);
            expect(refusal.status).toBe(401);
            expect(refusal.called).toEqual(unbound);
            expect(refusal.landing).toEqual([]);
            expect(refusal.page).toContain(
              visitor ? 'name="step" value="switch"' : '<a href="/login">',
            );
            await expect(doorway.row(link)).resolves.toEqual(issued);
          }

          const bound = await doorway.press(link, recipient);
          expect(bound.status).toBe(200);
          expect(bound.landing).toHaveLength(1);
          expect(bound.called).toEqual([
            ...unbound,
            "press_protected_link",
            "open_protected_landing",
          ]);
          await expect(doorway.row(link)).resolves.toMatchObject({
            status: "redeemed",
            seal_version: 2,
            landing_digest: `\\x${landingDigest(bound.landing[0] ?? "").toString("hex")}`,
          });
        },
      );

      it("binds a new person's invitation, whose login still awaits its confirmation, whoever is signed in in that browser", async () => {
        for (const visitor of [await login(), null]) {
          const link = await doorway.mailInvitation(
            await login({ confirmed: false }),
          );

          const bound = await doorway.press(link, visitor);
          expect(bound.status).toBe(200);
          expect(bound.page).toContain('name="password"');
          await expect(doorway.status(link)).resolves.toBe("redeemed");
        }
      });
    });
  },
);
