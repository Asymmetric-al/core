import { randomBytes, randomUUID } from "node:crypto";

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

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4 2b: every protected-link call admits the name as the lookup does, a recovery recipient stays eligible to the end, a press seals as it redeems, a verified session can be stashed, and registration and invitation links go only where they may (real stack)",
  () => {
    const f = protectedLinkFixtures(ADMIN_URL, "n4-2b");
    const {
      admin,
      tenantB,
      tenantC,
      hostC,
      g,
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
          options.generation ?? g.A,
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
      generation = g.A,
      kind = "recovery",
    ) =>
      call(
        "select public.stash_protected_landing_session($1, $2, $3, $4, $5, $6, $7) as r",
        [link.selector, link.surface, mine, generation, kind, who.user, sealed],
      );

    const admitLink = (
      generation: number,
      surface: string,
      kind: string,
      email: string,
    ) =>
      asService(
        async (c) =>
          (
            await c.query(
              "select public.admit_link_recipient($1, $2, $3, $4) as r",
              [generation, surface, kind, email],
            )
          ).rows[0].r as boolean,
      );

    async function pressed(who: Login, generation = g.A, surface = "staff") {
      const link = await issue(who, { generation, surface });
      expect(link.answer, "issued").toMatchObject({ issued: true });
      const mine = landing();
      const landingSeal = randomBytes(70);
      expect(
        await press(link, mine, { generation, sealed: landingSeal }),
      ).toMatchObject({ status: "redeemed" });
      return { link, mine, landingSeal };
    }

    async function opened(who: Login) {
      const done = await pressed(who);
      expect(await open(done.link, done.mine, g.A, ["recovery"])).toMatchObject(
        { status: "sealed" },
      );
      expect(
        await confirm(done.link, done.mine, g.A, ["recovery", who.user]),
      ).toEqual({ status: "opened" });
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
            and p.proname in ('press_protected_link', 'stash_protected_landing_session', 'admit_link_recipient', 'home_name_generation', 'name_home_generation')
          order by 1`,
      );
      expect(calls.rows).toHaveLength(8);
      expect(
        calls.rows
          .map((row) => row.signature)
          .filter((signature) => /generation/.test(signature)),
      ).toEqual([
        "name_home_generation(bigint,text)",
        "tenant_guard.home_name_generation(uuid,text)",
      ]);
      const columns = await admin.query(
        `select c.column_name::text as name,
                has_column_privilege('service_role', 'public.membership_invitations', c.column_name, 'SELECT') as readable
           from information_schema.columns c
          where c.table_schema = 'public' and c.table_name = 'membership_invitations'
          order by 1`,
      );
      expect(
        columns.rows.filter((row) => row.readable).map((row) => row.name),
        "service_role reads no column of the invitations (fix round F5: the home name is found by the verified name's generation)",
      ).toEqual([]);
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
            and p.proname in ('protected_link_host', 'recovery_recipient_eligible', 'digests_equal', 'login_awaits_confirmation', 'live_invitation_expiry', 'invitation_admits_link')
          order by 1`,
      );
      expect(helpers.rows.map((row) => row.signature)).toEqual([
        "private.digests_equal(bytea,bytea)",
        "private.invitation_admits_link(uuid,text,text,uuid,timestamp with time zone)",
        "private.live_invitation_expiry(uuid,text,text)",
        "private.login_awaits_confirmation(uuid)",
        "private.protected_link_host(uuid,bigint,text)",
        "private.recovery_recipient_eligible(uuid,uuid)",
      ]);
      for (const row of helpers.rows)
        expect(row, row.signature).toMatchObject({
          service: false,
          guard: true,
        });
    });

    it("compares verifier digests in constant time (item 19)", async () => {
      const equal = (a: Buffer | null, b: Buffer | null) =>
        admin
          .query("select private.digests_equal($1, $2) as r", [a, b])
          .then((result) => result.rows[0].r as boolean);
      const left = randomBytes(32);
      expect(await equal(left, Buffer.from(left))).toBe(true);
      const other = Buffer.from(left);
      other.writeUInt8(other.readUInt8(31) ^ 1, 31);
      expect(await equal(left, other)).toBe(false);
      expect(await equal(left, left.subarray(0, 31))).toBe(false);
      expect(await equal(null, left)).toBe(false);
    });

    it("admits a recovery recipient only on a name that serves the asked surface in the state it needs, and only an eligible member (item 15)", async () => {
      const inA = await staff();
      expect(await admitLink(g.A, "staff", "recovery", inA.email)).toBe(true);
      expect(await admitLink(g.A2, "staff", "recovery", inA.email)).toBe(false);
      expect(await admitLink(g.claimed, "staff", "recovery", inA.email)).toBe(
        false,
      );
      const inC = await staff(tenantC);
      expect(await admitLink(g.C, "staff", "recovery", inC.email)).toBe(true);
      for (const surface of ["missionary", "donor_account"])
        expect(
          await admitLink(g.C, surface, "recovery", inC.email),
          surface,
        ).toBe(false);
      const outsider = await member(await login(), tenantB);
      expect(await admitLink(g.A, "staff", "recovery", outsider.email)).toBe(
        false,
      );
      expect(await admitLink(g.A, "staff", "unknown_kind", inA.email)).toBe(
        false,
      );
    });

    it("refuses sealing an unsealed landing, confirming a sealed one and using an opened one only while its name is not the organization's home, and sealing once the login's epoch moved (items 15, 48)", async () => {
      const refused = { status: "refused" };
      const redeemed = async (who: Login) => {
        const link = await issue(who, { generation: g.C });
        const mine = landing();
        expect(
          await call(
            "select public.redeem_protected_link($1, $2, $3, $4, $5, $6) as r",
            [link.selector, "staff", verifierDigest(link), g.C, null, mine],
          ),
        ).toMatchObject({ status: "redeemed" });
        return { link, mine };
      };
      const sealer = await staff(tenantC);
      const unsealed = await redeemed(sealer);
      const confirmer = await staff(tenantC);
      const sealed = await pressed(confirmer, g.C);
      const user = await staff(tenantC);
      const opening = await pressed(user, g.C);
      expect(
        await open(opening.link, opening.mine, g.C, ["recovery"]),
      ).toMatchObject({ status: "sealed" });
      expect(
        await confirm(opening.link, opening.mine, g.C, ["recovery", user.user]),
      ).toEqual({ status: "opened" });

      await admin.query(
        "update public.donor_portal_hosts set primary_domain = null where tenant_id = $1",
        [tenantC],
      );
      try {
        expect(
          await f.seal(unsealed.link, unsealed.mine, g.C, [randomBytes(70)]),
        ).toEqual(refused);
        expect(
          await confirm(sealed.link, sealed.mine, g.C, [
            "recovery",
            confirmer.user,
          ]),
        ).toEqual(refused);
        expect(
          await consume(opening.link, opening.mine, g.C, [
            "recovery",
            user.user,
          ]),
        ).toEqual(refused);
      } finally {
        await admin.query(
          "update public.donor_portal_hosts set primary_domain = $2 where tenant_id = $1",
          [tenantC, hostC],
        );
      }
      expect(
        await f.seal(unsealed.link, unsealed.mine, g.C, [randomBytes(70)]),
      ).toEqual({ status: "sealed" });
      expect(
        await confirm(sealed.link, sealed.mine, g.C, [
          "recovery",
          confirmer.user,
        ]),
      ).toEqual({ status: "opened" });
      expect(
        await consume(opening.link, opening.mine, g.C, ["recovery", user.user]),
      ).toEqual({ status: "landed" });

      const moved = await staff(tenantC);
      const later = await redeemed(moved);
      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [moved.user]),
      );
      expect(
        await f.seal(later.link, later.mine, g.C, [randomBytes(70)]),
      ).toEqual(refused);
    });

    it("stops a recovery link at redemption, read, opening and confirmation once its recipient is no longer an eligible member, though the epoch never moved (item 17)", async () => {
      const revoked = await staff();
      const beforeRevoke = await issue(revoked);
      await admin.query(
        "update authz.memberships set is_active = false, revoked_at = now() where user_id = $1",
        [revoked.user],
      );
      expect(await press(beforeRevoke, landing())).toEqual({
        status: "refused",
      });

      const promoted = await staff();
      const landed = await pressed(promoted);
      await admin.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'n4-2b test', 'item 17')",
        [promoted.user],
      );
      const refused = { status: "refused" };
      expect(await read(landed.link, landed.mine, g.A)).toEqual(refused);
      expect(await open(landed.link, landed.mine, g.A, ["recovery"])).toEqual(
        refused,
      );
      expect(
        await confirm(landed.link, landed.mine, g.A, [
          "recovery",
          promoted.user,
        ]),
      ).toEqual(refused);
      expect(
        await press(landed.link, landing(), { existing: landed.mine }),
      ).toEqual(refused);
    });

    it("never lets two landings pass on one epoch: two uses for one login at once land exactly one (item 18)", async () => {
      const who = await staff();
      await member(who, tenantB);
      const inA = await pressed(who, g.A);
      const inB = await pressed(who, g.B);
      for (const [done, generation] of [
        [inA, g.A],
        [inB, g.B],
      ] as const) {
        expect(
          await open(done.link, done.mine, generation, ["recovery"]),
        ).toMatchObject({ status: "sealed" });
        expect(
          await confirm(done.link, done.mine, generation, [
            "recovery",
            who.user,
          ]),
        ).toEqual({ status: "opened" });
      }
      const answers = await Promise.all([
        consume(inA.link, inA.mine, g.A, ["recovery", who.user]),
        consume(inB.link, inB.mine, g.B, ["recovery", who.user]),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([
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
      expect(typeof peek.sealed_credential).toBe("string");
      expect(await stored(link)).toMatchObject({
        status: "issued",
        seal_version: 1,
        landing_digest: null,
      });
      expect(await press(link, landing())).toMatchObject({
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

      expect(await press(link, landing(), { sealed: randomBytes(70) })).toEqual(
        { status: "replayed" },
      );
      expect(await press(link, landing(), { existing: mine })).toMatchObject({
        status: "resumed",
      });
      expect(
        await press(link, landing(), { verifier: randomBytes(32) }),
      ).toEqual({ status: "refused" });
    });

    it("keeps a verified session sealed under its landing until the landing is confirmed, so a failed session write can be tried again (item 22)", async () => {
      const who = await staff();
      const done = await pressed(who);
      const session = randomBytes(90);
      const stranger = await login();
      expect(await stash(done.link, done.mine, stranger, session)).toEqual({
        status: "refused",
      });
      expect(await stash(done.link, done.mine, who, session)).toEqual({
        status: "stashed",
      });
      expect(await stash(done.link, done.mine, who, session)).toEqual({
        status: "refused",
      });
      const reopened = await open(done.link, done.mine, g.A, ["recovery"]);
      expect(reopened).toMatchObject({
        status: "session",
        recipient_user_id: who.user,
      });
      expect(
        Buffer.from(reopened.sealed_credential as string, "base64").equals(
          session,
        ),
      ).toBe(true);
      expect(
        await confirm(done.link, done.mine, g.A, ["recovery", who.user]),
      ).toEqual({ status: "opened" });
      expect(await stored(done.link)).toMatchObject({
        status: "opened",
        sealed_credential: null,
        seal_version: null,
      });
      const usedBy = await staff();
      const used = await opened(usedBy);
      expect(await stash(used.link, used.mine, usedBy, session)).toEqual({
        status: "refused",
      });
    });

    it("issues a registration link only on the donor account surface, only for a login still awaiting confirmation, and admits a registration only where it may go (D4)", async () => {
      const pending = await login({ confirmed: false });
      const confirmed = await login();
      const nobody = `n4-2b-nobody-${randomUUID()}@example.test`;
      expect(
        await admitLink(g.A, "donor_account", "registration", pending.email),
      ).toBe(true);
      expect(
        await admitLink(g.A, "donor_account", "registration", nobody),
      ).toBe(true);
      expect(
        await admitLink(g.A, "donor_account", "registration", confirmed.email),
      ).toBe(false);
      expect(await admitLink(g.A, "staff", "registration", pending.email)).toBe(
        false,
      );
      expect(
        await admitLink(g.C, "donor_account", "registration", pending.email),
        "a ready home is not active for the donor account",
      ).toBe(false);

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
        "select public.issue_invitation_link($1, $2, null, $3, $4, $5, $6, $7, $8) as r",
        [
          g.A,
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
      for (const [who, selector] of unusable)
        expect(
          (await f.issueInvitation(who, selector)).answer,
          who.email,
        ).toEqual({ issued: false });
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
      const member = await staff();
      expect(
        (await issue(member, { kind: "recovery", lifetime: 3601 })).answer,
        "every other link keeps the one-hour bound",
      ).toEqual({ issued: false });
      expect(
        (await issue(existing, { kind: "some_other_kind" })).answer,
      ).toEqual({ issued: false });
    });

    it("admits an invitation recipient before any provider call only with a live emailed invitation of the surface's role in the name's organization", async () => {
      const invited = await login({ confirmed: false });
      const elsewhere = await login();
      await f.invitation(invited.email, "staff");
      await f.invitation(elsewhere.email, "staff", { tenant: f.tenantB });
      const admit = (generation: number, surface: string, email: string) =>
        asService(
          async (c) =>
            (
              await c.query(
                "select public.admit_link_recipient($1, $2, 'invitation', $3) as r",
                [generation, surface, email],
              )
            ).rows[0].r as boolean,
        );
      expect(await admit(g.A, "staff", invited.email)).toBe(true);
      expect(await admit(g.A, "missionary", invited.email)).toBe(false);
      expect(await admit(g.A, "donor_account", invited.email)).toBe(false);
      expect(await admit(g.A, "staff", elsewhere.email)).toBe(false);
      expect(await admit(g.A2, "staff", invited.email)).toBe(false);
    });

    it("gives, for a verified name's generation, the generation of its organization's home name for a surface it serves in the state it needs, and none otherwise, taking no organization from its caller (fix round F5)", async () => {
      const home = (generation: number, surface: string) =>
        asService(
          async (c) =>
            (
              await c.query("select public.name_home_generation($1, $2) as r", [
                generation,
                surface,
              ])
            ).rows[0].r as string | null,
        );
      expect(Number(await home(g.A, "staff"))).toBe(g.A);
      expect(Number(await home(g.A2, "missionary"))).toBe(g.A);
      expect(Number(await home(g.C, "staff"))).toBe(g.C);
      expect(await home(g.C, "missionary")).toBeNull();
      expect(await home(g.B, "missionary")).toBeNull();
      expect(await home(2147483000, "staff")).toBeNull();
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
      expect(await press(earlyLink, landing())).toEqual(refused);

      const late = await login({ confirmed: false });
      const lateInvitation = await f.invitation(late.email, "staff");
      const lateLink = await f.issueInvitation(late, lateInvitation);
      const mine = landing();
      expect(
        await press(lateLink, mine, { sealed: randomBytes(70) }),
      ).toMatchObject({ status: "redeemed" });
      await revoke(lateInvitation);
      expect(await read(lateLink, mine, g.A)).toEqual(refused);
      expect(await open(lateLink, mine, g.A, ["invitation"])).toEqual(refused);
      expect(
        await stash(lateLink, mine, late, randomBytes(90), g.A, "invitation"),
      ).toEqual(refused);
      expect(
        await confirm(lateLink, mine, g.A, ["invitation", late.user]),
      ).toEqual(refused);
      expect(await press(lateLink, landing(), { existing: mine })).toEqual(
        refused,
      );

      const joined = await login({ confirmed: false });
      const joinedInvitation = await f.invitation(joined.email, "staff");
      const joinedLink = await f.issueInvitation(joined, joinedInvitation);
      const theirs = landing();
      expect(
        await press(joinedLink, theirs, { sealed: randomBytes(70) }),
      ).toMatchObject({ status: "redeemed" });
      await admin.query(
        "update public.membership_invitations set status = 'accepted', accepted_at = now(), accepted_by = $2 where selector = $1",
        [joinedInvitation, joined.user],
      );
      expect(await open(joinedLink, theirs, g.A, ["invitation"])).toMatchObject(
        { status: "sealed" },
      );
      expect(
        await confirm(joinedLink, theirs, g.A, ["invitation", joined.user]),
      ).toEqual({ status: "opened" });
    });

    it("refuses sealing a landing and stashing a session for a recovery link once its recipient is no longer an eligible member, and keeps the stored seal (fix round F7)", async () => {
      const refused = { status: "refused" };
      const sealing = await staff();
      const link = await issue(sealing);
      const mine = landing();
      expect(
        await call(
          "select public.redeem_protected_link($1, $2, $3, $4, $5, $6) as r",
          [link.selector, "staff", verifierDigest(link), g.A, null, mine],
        ),
      ).toMatchObject({ status: "redeemed" });
      await admin.query(
        "update authz.memberships set is_active = false, revoked_at = now() where user_id = $1",
        [sealing.user],
      );
      expect(await f.seal(link, mine, g.A, [randomBytes(70)])).toEqual(refused);
      expect(await stored(link)).toMatchObject({
        seal_version: null,
        sealed_credential: null,
      });

      const stashing = await staff();
      const done = await pressed(stashing);
      await admin.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'n4-2b test', 'fix round F7')",
        [stashing.user],
      );
      expect(
        await stash(done.link, done.mine, stashing, randomBytes(90)),
      ).toEqual(refused);
      expect(await stored(done.link)).toMatchObject({ seal_version: 2 });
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
      for (const row of rows) {
        expect(row.def, row.name).toContain(
          "private.digests_equal(v_link.landing_digest",
        );
        expect(row.def, row.name).not.toMatch(
          /v_link\.landing_digest\s+(IS DISTINCT FROM|=)\s+p_/,
        );
      }
    });

    it("admits a recovery recipient through the older three-argument call only on the organization's home name, ready or active (fix round F3)", async () => {
      const admit = (generation: number, email: string) =>
        asService(
          async (c) =>
            (
              await c.query(
                "select public.admit_recovery_recipient($1, $2) as r",
                [generation, email],
              )
            ).rows[0].r as boolean,
        );
      const inA = await staff();
      expect(await admit(g.A, inA.email)).toBe(true);
      expect(await admit(g.A2, inA.email)).toBe(false);
      expect(await admit(g.claimed, inA.email)).toBe(false);
      const inC = await staff(tenantC);
      expect(await admit(g.C, inC.email)).toBe(true);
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
        expect(await f.redeem(link, g.A, mine)).toMatchObject({
          status: "redeemed",
        });
        expect(await f.seal(link, mine, g.A, [randomBytes(70)])).toEqual({
          status: "sealed",
        });
        expect(
          await open(link, mine, g.A, ["invitation"]),
          who.email,
        ).toMatchObject({ status: "sealed", awaits_confirmation: awaits });
      }
    });

    it("extends a held issuance lease to cover the send, only for its holder, only while held, and never past five minutes (issue 2877 item 23)", async () => {
      const account = `n4-2b-lease-${randomUUID()}@example.test`;
      f.trackLeaseAccount(account);
      const token = await asService(
        async (c) =>
          (
            await c.query("select public.take_link_issuance_lease($1) as r", [
              account,
            ])
          ).rows[0].r as string,
      );
      const extend = (who: string, holder: string, seconds: number) =>
        asService(
          async (c) =>
            (
              await c.query(
                "select public.extend_link_issuance_lease($1, $2, $3) as r",
                [who, holder, seconds],
              )
            ).rows[0].r as boolean,
        );
      const expiry = async () =>
        (
          await admin.query(
            "select extract(epoch from expires_at - now())::int as s from private.link_issuance_leases where account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
            [account],
          )
        ).rows[0].s as number;
      expect(await extend(account, randomUUID(), 300)).toBe(false);
      expect(await extend(account, token, 301)).toBe(false);
      expect(await extend(account, token, 0)).toBe(false);
      expect(await expiry()).toBeLessThanOrEqual(120);
      expect(await extend(account, token, 300)).toBe(true);
      expect(await expiry()).toBeGreaterThan(290);
      await admin.query(
        "update private.link_issuance_leases set expires_at = now() - interval '1 second' where account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
        [account],
      );
      expect(await extend(account, token, 300)).toBe(false);
    });
  },
);
