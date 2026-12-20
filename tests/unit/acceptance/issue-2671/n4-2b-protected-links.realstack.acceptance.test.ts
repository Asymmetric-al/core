import {
  readBoolean,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  CORE,
  compareStatus,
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

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4 2b: every protected-link call admits the name as the lookup does, a recovery recipient stays eligible to the end, a press seals as it redeems, a verified session can be stashed, and registration and invitation links go only where they may (real stack)",
  () => {
    const f = protectedLinkFixtures(ADMIN_URL, "n4-2b");

    const {
      admin,
      tenantA,
      tenantB,
      tenantC,
      g,
      sites,
      login,
      member,
      staff,
      asService,
      call,
      issue,
      read,
      open,
      confirm,
      consume,
      landing,
      stored,
    } = f;

    beforeAll(() => f.setup());

    afterAll(() => f.teardown());

    const verifierDigest = (link: Link) =>
      digest(`v:${link.verifier.toString("hex")}`);

    const press = (
      link: Link,
      fresh: Buffer,
      options: {
        generation?: number;
        sealed?: Buffer | null;
        existing?: Buffer;
        surface?: string;
        verifier?: Buffer;
      } = {},
    ) =>
      call(
        "select public.press_protected_link($1, $2, $3, $4, $5, $6, $7) as r",
        [
          link.selector,
          options.surface ?? link.surface,
          options.verifier
            ? digest(`v:${options.verifier.toString("hex")}`)
            : verifierDigest(link),
          options.generation ?? CORE,
          options.existing ?? null,
          fresh,
          options.sealed === undefined ? null : options.sealed,
        ],
      );

    const stash = (
      link: Link,
      mine: Buffer,
      who: Login,
      sealed: Buffer,
      generation = CORE,
      kind = "recovery",
    ) =>
      call(
        "select public.stash_protected_landing_session($1, $2, $3, $4, $5, $6, $7) as r",
        [link.selector, link.surface, mine, generation, kind, who.user, sealed],
      );

    const admitLink = (
      tenant: string,
      surface: string,
      kind: string,
      email: string,
    ) =>
      asService(async (c) =>
        readBoolean(
          readRow(
            (
              await c.query(
                "select public.admit_site_link_recipient($1, $2, $3, $4) as r",
                [sites[tenant] ?? randomUUID(), surface, kind, email],
              )
            ).rows[0],
          ).r,
        ),
      );

    async function pressed(who: Login, tenant = tenantA, surface = "staff") {
      const link = await issue(who, { tenant, surface });
      expect(link.answer, "issued").toMatchObject({ issued: true });
      const mine = landing();
      const landingSeal = randomBytes(70);
      await expect(
        press(link, mine, { sealed: landingSeal }),
      ).resolves.toMatchObject({
        status: "redeemed",
      });

      return { link, mine, landingSeal };
    }

    async function opened(who: Login) {
      const done = await pressed(who);
      await expect(
        open(done.link, done.mine, CORE, ["recovery"]),
      ).resolves.toMatchObject({ status: "sealed" });
      await expect(
        confirm(done.link, done.mine, CORE, ["recovery", who.user]),
      ).resolves.toEqual({ status: "opened" });

      return done;
    }

    it("lets only service_role execute the new calls, and only the guard the new helpers", async () => {
      const calls = await admin.query(
        `select p.oid::regprocedure::text as signature,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role
           from pg_proc p
          where p.pronamespace in ('public'::regnamespace, 'tenant_guard'::regnamespace)
            and p.proname in ('press_protected_link', 'stash_protected_landing_session', 'admit_link_recipient',
                              'admit_site_link_recipient', 'admit_membership_link_recipient',
                              'admit_invitation_link_recipient', 'home_name_generation', 'name_home_generation')
          order by 1`,
      );

      expect(readRows(calls.rows)).toHaveLength(9);
      expect(
        readRows(calls.rows)
          .map((row) => readText(row.signature))
          .filter((signature) => signature.includes("generation")),
        "N5 part 2 dropped the public generation wrappers",
      ).toEqual(["tenant_guard.home_name_generation(uuid,text)"]);

      const columns = await admin.query(
        `select c.column_name::text as name,
                has_column_privilege('service_role', 'public.membership_invitations', c.column_name, 'SELECT') as readable
           from information_schema.columns c
          where c.table_schema = 'public' and c.table_name = 'membership_invitations'
          order by 1`,
      );

      expect(
        readRows(columns.rows)
          .filter((row) => readBoolean(row.readable))
          .map((row) => row.name),
        "service_role reads only an invitation's selector and organization, to anchor its link (N5 part 2)",
      ).toEqual(["selector", "tenant_id"]);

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
            and p.proname in ('protected_link_host', 'recovery_recipient_eligible', 'digests_equal', 'login_awaits_confirmation', 'live_invitation_expiry', 'invitation_admits_link')
          order by 1`,
      );

      expect(
        readRows(helpers.rows).map((row) => readText(row.signature)),
      ).toEqual([
        "private.digests_equal(bytea,bytea)",
        "private.invitation_admits_link(uuid,text,text,uuid,timestamp with time zone)",
        "private.live_invitation_expiry(uuid,text,text)",
        "private.login_awaits_confirmation(uuid)",
        "private.protected_link_host(uuid,bigint,text)",
        "private.recovery_recipient_eligible(uuid,uuid)",
      ]);

      for (const row of readRows(helpers.rows)) {
        expect(row, readText(row.signature)).toMatchObject({
          service: false,
          guard: true,
        });
      }
    });

    it("compares verifier digests in constant time (item 19)", async () => {
      const equal = (a: Buffer | null, b: Buffer | null) =>
        admin
          .query("select private.digests_equal($1, $2) as r", [a, b])
          .then((result) => readBoolean(readRow(result.rows[0]).r));

      const left = randomBytes(32);
      await expect(equal(left, Buffer.from(left))).resolves.toBe(true);
      const other = Buffer.from(left);
      other.writeUInt8(other.readUInt8(31) ^ 1, 31);
      await expect(equal(left, other)).resolves.toBe(false);
      await expect(equal(left, left.subarray(0, 31))).resolves.toBe(false);
      await expect(equal(null, left)).resolves.toBe(false);
    });

    it("admits a recovery recipient for a stored Site's organization only, never under a name generation, and only an eligible member (item 15, amended by N5 part 2)", async () => {
      const inA = await staff();
      await expect(
        admitLink(tenantA, "staff", "recovery", inA.email),
      ).resolves.toBe(true);
      await expect(
        admitLink(tenantB, "staff", "recovery", inA.email),
      ).resolves.toBe(false);
      await expect(
        admitLink("no-such-site", "staff", "recovery", inA.email),
      ).resolves.toBe(false);

      const generations = await asService(async (c) => {
        const answers: boolean[] = [];

        for (const generation of [g.A, g.A2, g.claimed]) {
          answers.push(
            readBoolean(
              readRow(
                (
                  await c.query(
                    "select tenant_guard.admit_link_recipient($1, $2, 'staff', 'recovery', $3) as r",
                    [tenantA, generation, inA.email],
                  )
                ).rows[0],
              ).r,
            ),
          );
        }

        return answers;
      });

      expect(generations, "an organization's own name generations").toEqual([
        false,
        false,
        false,
      ]);
      const inC = await staff(tenantC);
      await expect(
        admitLink(tenantC, "staff", "recovery", inC.email),
      ).resolves.toBe(true);
      const outsider = await member(await login(), tenantB);
      await expect(
        admitLink(tenantA, "staff", "recovery", outsider.email),
      ).resolves.toBe(false);
      await expect(
        admitLink(tenantA, "staff", "unknown_kind", inA.email),
      ).resolves.toBe(false);
    });

    it("refuses sealing an unsealed landing, confirming a sealed one and using an opened one under an organization's name generation, and sealing once the login's epoch moved (items 15, 48, amended by N5 part 2)", async () => {
      const refused = { status: "refused" };

      const redeemed = async (who: Login) => {
        const link = await issue(who, { tenant: tenantC });
        const mine = landing();
        await expect(
          call(
            "select public.redeem_protected_link($1, $2, $3, $4, $5, $6) as r",
            [link.selector, "staff", verifierDigest(link), CORE, null, mine],
          ),
        ).resolves.toMatchObject({ status: "redeemed" });

        return { link, mine };
      };

      const sealer = await staff(tenantC);
      const unsealed = await redeemed(sealer);
      const confirmer = await staff(tenantC);
      const sealed = await pressed(confirmer, tenantC);
      const user = await staff(tenantC);
      const opening = await pressed(user, tenantC);
      await expect(
        open(opening.link, opening.mine, CORE, ["recovery"]),
      ).resolves.toMatchObject({ status: "sealed" });
      await expect(
        confirm(opening.link, opening.mine, CORE, ["recovery", user.user]),
      ).resolves.toEqual({ status: "opened" });

      await expect(
        f.seal(unsealed.link, unsealed.mine, g.C, [randomBytes(70)]),
      ).resolves.toEqual(refused);
      await expect(
        confirm(sealed.link, sealed.mine, g.C, ["recovery", confirmer.user]),
      ).resolves.toEqual(refused);
      await expect(
        consume(opening.link, opening.mine, g.C, ["recovery", user.user]),
      ).resolves.toEqual(refused);

      await expect(
        f.seal(unsealed.link, unsealed.mine, CORE, [randomBytes(70)]),
      ).resolves.toEqual({ status: "sealed" });
      await expect(
        confirm(sealed.link, sealed.mine, CORE, ["recovery", confirmer.user]),
      ).resolves.toEqual({ status: "opened" });
      await expect(
        consume(opening.link, opening.mine, CORE, ["recovery", user.user]),
      ).resolves.toEqual({ status: "landed" });

      const moved = await staff(tenantC);
      const later = await redeemed(moved);
      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [moved.user]),
      );
      await expect(
        f.seal(later.link, later.mine, CORE, [randomBytes(70)]),
      ).resolves.toEqual(refused);
    });

    it("stops a recovery link at redemption, read, opening and confirmation once its recipient is no longer an eligible member, though the epoch never moved (item 17)", async () => {
      const revoked = await staff();
      const beforeRevoke = await issue(revoked);
      await admin.query(
        "update authz.memberships set is_active = false, revoked_at = now() where user_id = $1",
        [revoked.user],
      );
      await expect(press(beforeRevoke, landing())).resolves.toEqual({
        status: "refused",
      });

      const promoted = await staff();
      const landed = await pressed(promoted);
      await admin.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'n4-2b test', 'item 17')",
        [promoted.user],
      );
      const refused = { status: "refused" };
      await expect(read(landed.link, landed.mine, CORE)).resolves.toEqual(
        refused,
      );
      await expect(
        open(landed.link, landed.mine, CORE, ["recovery"]),
      ).resolves.toEqual(refused);
      await expect(
        confirm(landed.link, landed.mine, CORE, ["recovery", promoted.user]),
      ).resolves.toEqual(refused);
      await expect(
        press(landed.link, landing(), { existing: landed.mine }),
      ).resolves.toEqual(refused);
    });

    it("never lets two landings pass on one epoch: two uses for one login at once land exactly one (item 18)", async () => {
      const who = await staff();
      await member(who, tenantB);
      const inA = await pressed(who, tenantA);
      const inB = await pressed(who, tenantB);

      for (const [done, generation] of [
        [inA, CORE],
        [inB, CORE],
      ] as const) {
        await expect(
          open(done.link, done.mine, generation, ["recovery"]),
        ).resolves.toMatchObject({ status: "sealed" });
        await expect(
          confirm(done.link, done.mine, generation, ["recovery", who.user]),
        ).resolves.toEqual({ status: "opened" });
      }

      const answers = await Promise.all([
        consume(inA.link, inA.mine, CORE, ["recovery", who.user]),
        consume(inB.link, inB.mine, CORE, ["recovery", who.user]),
      ]);

      expect(answers.map((a) => a.status).sort(compareStatus)).toEqual([
        "landed",
        "refused",
      ]);
    });

    it("reads an issued link's seal without changing it, and redeems it only together with its landing seal, in one statement (item 21)", async () => {
      const who = await staff();
      const link = await issue(who);
      const peek = await press(link, landing());
      expect(peek).toMatchObject({
        status: "sealable",
        kind: "recovery",
        surface: "staff",
      });
      expect(peek.sealed_credential).toBeTypeOf("string");
      await expect(stored(link)).resolves.toMatchObject({
        status: "issued",
        seal_version: 1,
        landing_digest: null,
      });
      await expect(press(link, landing())).resolves.toMatchObject({
        status: "sealable",
      });

      const mine = landing();
      const landingSeal = randomBytes(70);
      const pressedAnswer = await press(link, mine, { sealed: landingSeal });
      expect(pressedAnswer).toMatchObject({
        status: "redeemed",
        kind: "recovery",
        surface: "staff",
      });
      expect(pressedAnswer.landing_seconds).toBeGreaterThan(890);
      expect(pressedAnswer).not.toHaveProperty("sealed_credential");
      const row = await stored(link);
      expect(row.status).toBe("redeemed");
      expect(row.seal_version).toBe(2);
      expect(row.sealed_credential?.equals(landingSeal)).toBe(true);
      expect(row.landing_digest?.equals(mine)).toBe(true);

      await expect(
        press(link, landing(), { sealed: randomBytes(70) }),
      ).resolves.toEqual({ status: "replayed" });
      await expect(
        press(link, landing(), { existing: mine }),
      ).resolves.toMatchObject({
        status: "resumed",
      });
      await expect(
        press(link, landing(), { verifier: randomBytes(32) }),
      ).resolves.toEqual({ status: "refused" });
    });

    it("keeps a verified session sealed under its landing until the landing is confirmed, so a failed session write can be tried again (item 22)", async () => {
      const who = await staff();
      const done = await pressed(who);
      const session = randomBytes(90);
      const stranger = await login();
      await expect(
        stash(done.link, done.mine, stranger, session),
      ).resolves.toEqual({
        status: "refused",
      });
      await expect(stash(done.link, done.mine, who, session)).resolves.toEqual({
        status: "stashed",
      });
      await expect(stash(done.link, done.mine, who, session)).resolves.toEqual({
        status: "refused",
      });
      const reopened = await open(done.link, done.mine, CORE, ["recovery"]);
      expect(reopened).toMatchObject({
        status: "session",
        recipient_user_id: who.user,
      });
      expect(
        Buffer.from(readText(reopened.sealed_credential), "base64").equals(
          session,
        ),
      ).toBe(true);
      await expect(
        confirm(done.link, done.mine, CORE, ["recovery", who.user]),
      ).resolves.toEqual({ status: "opened" });
      await expect(stored(done.link)).resolves.toMatchObject({
        status: "opened",
        sealed_credential: null,
        seal_version: null,
      });
      const usedBy = await staff();
      const used = await opened(usedBy);
      await expect(
        stash(used.link, used.mine, usedBy, session),
      ).resolves.toEqual({
        status: "refused",
      });
    });

    it("issues a registration link only on the donor account surface, only for a login still awaiting confirmation, and admits a registration only where it may go (D4)", async () => {
      const pending = await login({ confirmed: false });
      const confirmed = await login();
      const nobody = `n4-2b-nobody-${randomUUID()}@example.test`;
      await expect(
        admitLink(tenantA, "donor_account", "registration", pending.email),
      ).resolves.toBe(true);
      await expect(
        admitLink(tenantA, "donor_account", "registration", nobody),
      ).resolves.toBe(true);
      await expect(
        admitLink(tenantA, "donor_account", "registration", confirmed.email),
      ).resolves.toBe(false);
      await expect(
        admitLink(tenantA, "staff", "registration", pending.email),
      ).resolves.toBe(false);
      await expect(
        admitLink(
          "no-such-site",
          "donor_account",
          "registration",
          pending.email,
        ),
        "registration needs a stored entry Site",
      ).resolves.toBe(false);

      const refused: Answer = { issued: false };
      expect(
        (
          await issue(pending, {
            kind: "registration",
            surface: "donor_account",
          })
        ).answer,
      ).toMatchObject({ issued: true });
      expect(
        (
          await issue(confirmed, {
            kind: "registration",
            surface: "donor_account",
          })
        ).answer,
        "a confirmed login is never a registration's",
      ).toEqual(refused);
      expect(
        (await issue(pending, { kind: "registration", surface: "staff" }))
          .answer,
      ).toEqual(refused);
      expect(
        (
          await issue(pending, {
            kind: "registration",
            surface: "donor_account",
            email: confirmed.email,
          })
        ).answer,
      ).toEqual(refused);
    });

    it("issues an invitation link only to an address with a live emailed invitation of the surface's role, to the login its address has, up to seven days and never past its invitation (N4 2b, invariant 12)", async () => {
      const newcomer = await login({ confirmed: false });
      const existing = await login();
      const revoked = await login();
      const handed = await login();
      const lapsed = await login();

      const newcomerInvitation = await f.invitation(newcomer.email, "staff", {
        expiresIn: "3 days",
      });

      const existingInvitation = await f.invitation(
        existing.email,
        "missionary",
        { expiresIn: "2 days" },
      );

      const unusable = new Map<Login, string>([
        [
          revoked,
          await f.invitation(revoked.email, "staff", { status: "revoked" }),
        ],
        [
          handed,
          await f.invitation(handed.email, "staff", {
            delivery: "operator_handoff",
          }),
        ],
        [
          lapsed,
          await f.invitation(lapsed.email, "staff", {
            createdAgo: "2 days",
            expiresIn: "-1 day",
          }),
        ],
      ]);

      const day = 24 * 60 * 60;
      expect(
        (
          await f.issueInvitation(newcomer, newcomerInvitation, {
            lifetime: 2 * day,
          })
        ).answer,
      ).toMatchObject({ issued: true });
      expect(
        (
          await f.issueInvitation(existing, existingInvitation, {
            surface: "missionary",
            lifetime: 3 * day,
          })
        ).answer,
        "clamped to its invitation (fix round F4)",
      ).toMatchObject({ issued: true });

      const clamped = await admin.query(
        `select l.expires_at = i.expires_at as same
           from public.protected_action_links l
           join public.membership_invitations i
             on i.tenant_id = l.tenant_id and i.email_normalized = l.recipient_email_normalized
          where l.recipient_email_normalized = $1 and l.kind = 'invitation' and l.status = 'issued'`,
        [existing.email],
      );

      expect(clamped.rows).toEqual([{ same: true }]);
      expect(
        (
          await f.issueInvitation(existing, existingInvitation, {
            surface: "staff",
          })
        ).answer,
        "only the invitation's own role",
      ).toEqual({ issued: false });

      const byAddress = await call(
        "select public.issue_invitation_link($1, null, $2, $3, $4, $5, $6, $7) as r",
        [
          "missionary",
          existing.email,
          existingInvitation,
          newSelector(),
          digest("v:address"),
          randomBytes(60),
          day,
        ],
      );

      expect(byAddress, "the login its address already has").toMatchObject({
        issued: true,
      });

      const recipient = await admin.query(
        "select recipient_user_id from public.protected_action_links where recipient_email_normalized = $1 and kind = 'invitation' and status = 'issued'",
        [existing.email],
      );

      expect(recipient.rows).toEqual([{ recipient_user_id: existing.user }]);

      for (const [who, selector] of unusable) {
        expect(
          (await f.issueInvitation(who, selector)).answer,
          who.email,
        ).toEqual({ issued: false });
      }

      expect(
        (
          await f.issueInvitation(newcomer, newcomerInvitation, {
            surface: "donor_account",
          })
        ).answer,
      ).toEqual({ issued: false });
      expect(
        (
          await f.issueInvitation(existing, existingInvitation, {
            surface: "missionary",
            email: newcomer.email,
          })
        ).answer,
      ).toEqual({ issued: false });
      const seven = await login();

      const sevenInvitation = await f.invitation(seven.email, "staff", {
        expiresIn: "10 days",
      });

      expect(
        (
          await f.issueInvitation(seven, sevenInvitation, {
            lifetime: 7 * day + 60,
          })
        ).answer,
        "never past seven days",
      ).toEqual({ issued: false });
      expect(
        (
          await f.issueInvitation(seven, sevenInvitation, {
            lifetime: 7 * day,
          })
        ).answer,
      ).toMatchObject({ issued: true });
      const recoveryMember = await staff();
      expect(
        (await issue(recoveryMember, { kind: "recovery", lifetime: 3601 }))
          .answer,
        "every other link keeps the one-hour bound",
      ).toEqual({ issued: false });
      expect(
        (await issue(existing, { kind: "some_other_kind" })).answer,
      ).toEqual({ issued: false });
    });

    it("admits an invitation recipient before any provider call only with a live emailed invitation of the surface's role in the name's organization", async () => {
      const invited = await login({ confirmed: false });
      const elsewhere = await login();
      const invitation = await f.invitation(invited.email, "staff");

      const elsewhereInvitation = await f.invitation(elsewhere.email, "staff", {
        tenant: f.tenantB,
      });

      const admit = (selector: string, surface: string, email: string) =>
        asService(async (c) =>
          readBoolean(
            readRow(
              (
                await c.query(
                  "select public.admit_invitation_link_recipient($1, $2, $3) as r",
                  [selector, surface, email],
                )
              ).rows[0],
            ).r,
          ),
        );

      await expect(admit(invitation, "staff", invited.email)).resolves.toBe(
        true,
      );
      await expect(
        admit(invitation, "missionary", invited.email),
      ).resolves.toBe(false);
      await expect(
        admit(invitation, "donor_account", invited.email),
      ).resolves.toBe(false);
      await expect(admit(invitation, "staff", elsewhere.email)).resolves.toBe(
        false,
      );
      await expect(
        admit(elsewhereInvitation, "staff", invited.email),
        "another organization's invitation",
      ).resolves.toBe(false);
      await expect(admit(newSelector(), "staff", invited.email)).resolves.toBe(
        false,
      );
    });

    it("leaves no public call that turns a name generation into an organization's home generation (N5 part 2, replacing fix round F5)", async () => {
      const { rows } = await admin.query(
        "select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and proname = 'name_home_generation'",
      );

      expect(readRow(rows[0]).n).toBe(0);
    });

    it("issues an invitation link whose asked lifetime runs a little past its invitation, ending with the invitation; one with less than a minute left is refused (fix round F4)", async () => {
      const who = await login({ confirmed: false });

      const soon = await f.invitation(who.email, "staff", {
        expiresIn: "120 seconds",
      });

      expect(
        (await f.issueInvitation(who, soon, { lifetime: 125 })).answer,
      ).toMatchObject({ issued: true });

      const ends = await admin.query(
        `select l.expires_at <= i.expires_at as within
           from public.protected_action_links l
           join public.membership_invitations i
             on i.tenant_id = l.tenant_id and i.email_normalized = l.recipient_email_normalized
          where l.recipient_email_normalized = $1 and l.kind = 'invitation' and l.status = 'issued'`,
        [who.email],
      );

      expect(ends.rows).toEqual([{ within: true }]);
      const late = await login({ confirmed: false });

      const lapsing = await f.invitation(late.email, "staff", {
        expiresIn: "30 seconds",
      });

      expect((await f.issueInvitation(late, lapsing)).answer).toEqual({
        issued: false,
      });
    });

    it("stops an invitation link at press, read, open, stash and confirm once its invitation is revoked, before any provider call; a link whose invitation its recipient accepted keeps its landing to the end (fix round F2)", async () => {
      const refused = { status: "refused" };

      const revoke = (selector: string) =>
        admin.query(
          "update public.membership_invitations set status = 'revoked', revoked_at = now() where selector = $1",
          [selector],
        );

      const early = await login({ confirmed: false });
      const earlyInvitation = await f.invitation(early.email, "staff");
      const earlyLink = await f.issueInvitation(early, earlyInvitation);
      expect(earlyLink.answer).toMatchObject({ issued: true });
      await revoke(earlyInvitation);
      await expect(press(earlyLink, landing())).resolves.toEqual(refused);

      const late = await login({ confirmed: false });
      const lateInvitation = await f.invitation(late.email, "staff");
      const lateLink = await f.issueInvitation(late, lateInvitation);
      const mine = landing();
      await expect(
        press(lateLink, mine, { sealed: randomBytes(70) }),
      ).resolves.toMatchObject({ status: "redeemed" });
      await revoke(lateInvitation);
      await expect(read(lateLink, mine, CORE)).resolves.toEqual(refused);
      await expect(open(lateLink, mine, CORE, ["invitation"])).resolves.toEqual(
        refused,
      );
      await expect(
        stash(lateLink, mine, late, randomBytes(90), CORE, "invitation"),
      ).resolves.toEqual(refused);
      await expect(
        confirm(lateLink, mine, CORE, ["invitation", late.user]),
      ).resolves.toEqual(refused);
      await expect(
        press(lateLink, landing(), { existing: mine }),
      ).resolves.toEqual(refused);

      const joined = await login({ confirmed: false });
      const joinedInvitation = await f.invitation(joined.email, "staff");
      const joinedLink = await f.issueInvitation(joined, joinedInvitation);
      const theirs = landing();
      await expect(
        press(joinedLink, theirs, { sealed: randomBytes(70) }),
      ).resolves.toMatchObject({ status: "redeemed" });
      await admin.query(
        "update public.membership_invitations set status = 'accepted', accepted_at = now(), accepted_by = $2 where selector = $1",
        [joinedInvitation, joined.user],
      );
      await expect(
        open(joinedLink, theirs, CORE, ["invitation"]),
      ).resolves.toMatchObject({ status: "sealed" });
      await expect(
        confirm(joinedLink, theirs, CORE, ["invitation", joined.user]),
      ).resolves.toEqual({ status: "opened" });
    });

    it("refuses sealing a landing and stashing a session for a recovery link once its recipient is no longer an eligible member, and keeps the stored seal (fix round F7)", async () => {
      const refused = { status: "refused" };
      const sealing = await staff();
      const link = await issue(sealing);
      const mine = landing();
      await expect(
        call(
          "select public.redeem_protected_link($1, $2, $3, $4, $5, $6) as r",
          [link.selector, "staff", verifierDigest(link), CORE, null, mine],
        ),
      ).resolves.toMatchObject({ status: "redeemed" });
      await admin.query(
        "update authz.memberships set is_active = false, revoked_at = now() where user_id = $1",
        [sealing.user],
      );
      await expect(
        f.seal(link, mine, CORE, [randomBytes(70)]),
      ).resolves.toEqual(refused);
      await expect(stored(link)).resolves.toMatchObject({
        seal_version: null,
        sealed_credential: null,
      });

      const stashing = await staff();
      const done = await pressed(stashing);
      await admin.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'n4-2b test', 'fix round F7')",
        [stashing.user],
      );
      await expect(
        stash(done.link, done.mine, stashing, randomBytes(90)),
      ).resolves.toEqual(refused);
      await expect(stored(done.link)).resolves.toMatchObject({
        seal_version: 2,
      });
    });

    it("compares landing digests in constant time in every call that names a landing (fix round F8)", async () => {
      const { rows } = await admin.query(
        `select p.proname::text as name, pg_get_functiondef(p.oid) as def
           from pg_proc p
          where p.pronamespace = 'tenant_guard'::regnamespace
            and p.proname in ('press_protected_link', 'redeem_protected_link', 'seal_protected_landing',
                              'read_protected_landing', 'open_protected_landing', 'stash_protected_landing_session',
                              'confirm_protected_landing', 'consume_protected_landing')
          order by 1`,
      );

      expect(rows).toHaveLength(8);

      for (const row of readRows(rows)) {
        expect(row.def, readText(row.name)).toContain(
          "private.digests_equal(v_link.landing_digest",
        );
        expect(row.def, readText(row.name)).not.toMatch(
          /v_link\.landing_digest\s+(IS DISTINCT FROM|=)\s+p_/,
        );
      }
    });

    it("leaves no public recovery admission by name generation (N5 part 2, replacing fix round F3)", async () => {
      const { rows } = await admin.query(
        "select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and proname = 'admit_recovery_recipient'",
      );

      expect(readRow(rows[0]).n).toBe(0);
    });

    it("answers, when a sealed landing opens, whether its login still awaits confirmation", async () => {
      const waiting = await login({ confirmed: false });
      const known = await login();

      for (const [who, awaits] of [
        [waiting, true],
        [known, false],
      ] as const) {
        const invitation = await f.invitation(who.email, "staff");
        const link = await f.issueInvitation(who, invitation);
        const mine = landing();
        await expect(f.redeem(link, CORE, mine)).resolves.toMatchObject({
          status: "redeemed",
        });
        await expect(
          f.seal(link, mine, CORE, [randomBytes(70)]),
        ).resolves.toEqual({
          status: "sealed",
        });
        await expect(
          open(link, mine, CORE, ["invitation"]),
          who.email,
        ).resolves.toMatchObject({
          status: "sealed",
          awaits_confirmation: awaits,
        });
      }
    });

    it("extends a held issuance lease to cover the send, only for its holder, only while held, and never past five minutes (issue 2877 item 23)", async () => {
      const account = `n4-2b-lease-${randomUUID()}@example.test`;
      f.trackLeaseAccount(account);

      const token = await asService(async (c) =>
        readText(
          readRow(
            (
              await c.query("select public.take_link_issuance_lease($1) as r", [
                account,
              ])
            ).rows[0],
          ).r,
        ),
      );

      const extend = (who: string, holder: string, seconds: number) =>
        asService(async (c) =>
          readBoolean(
            readRow(
              (
                await c.query(
                  "select public.extend_link_issuance_lease($1, $2, $3) as r",
                  [who, holder, seconds],
                )
              ).rows[0],
            ).r,
          ),
        );

      const expiry = async () =>
        readInteger(
          readRow(
            (
              await admin.query(
                "select extract(epoch from expires_at - now())::int as s from private.link_issuance_leases where account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
                [account],
              )
            ).rows[0],
          ).s,
        );

      await expect(extend(account, randomUUID(), 300)).resolves.toBe(false);
      await expect(extend(account, token, 301)).resolves.toBe(false);
      await expect(extend(account, token, 0)).resolves.toBe(false);
      await expect(expiry()).resolves.toBeLessThanOrEqual(120);
      await expect(extend(account, token, 300)).resolves.toBe(true);
      await expect(expiry()).resolves.toBeGreaterThan(290);
      await admin.query(
        "update private.link_issuance_leases set expires_at = now() - interval '1 second' where account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
        [account],
      );
      await expect(extend(account, token, 300)).resolves.toBe(false);
    });
  },
);
