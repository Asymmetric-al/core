import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { readInteger, readRow } from "../issue-2681/postgres-result";
import {
  registrationStack,
  EARLIER,
  REQUIRED,
  READY,
  REFUSED,
  phrase,
  browser,
} from "./n4-2b-registration-fixtures";

test.runIf(REQUIRED && !READY)(
  "the local-supabase job supplies N4_SIGN_IN_IT_* for invitations (fails, never skips)",
  () => expect(READY).toBe(true),
);

describe.skipIf(!READY)("AL-2671 N4 2b: Joining by invitation", () => {
  const {
    f,
    named,
    login,
    press,
    land,
    submitPassword,
    interruptSessionStorage,
    signsIn,
    linkStatus,
    squatted,
    authCookies,
    invited,
    membershipOf,
    invitationStatus,
    asStaff,
  } = registrationStack();

  it("(g) a revoked invitation stops the retry after confirmation without storage", async () => {
    await asStaff(async () => {
      const email = `d4-stop-${randomUUID()}@example.test`;
      const invitation = await invited(email, { admin: true });
      const link = invitation.link();
      const owner = browser();
      expect((await press(owner, link)).status).toBe(200);

      const { stopped } = await interruptSessionStorage(
        owner,
        link,
        phrase(),
        "before",
      );

      expect(stopped.status).toBe(503);
      await f.admin.query(
        "update public.membership_invitations set status = 'revoked', revoked_at = now() where selector = $1",
        [invitation.selector],
      );
      const chosen = phrase();
      expect((await submitPassword(owner, link, stopped, chosen)).status).toBe(
        410,
      );
      expect(owner.cookies.has("asym_landing")).toBe(false);
      expect(authCookies(owner)).toEqual([]);
      await expect(membershipOf(email)).resolves.toBe(0);
      await expect(signsIn(email, chosen)).resolves.toBe(false);
    });
  });

  it("a new invitee can retry from the returned form with the saved password if ending other sessions failed", async () => {
    await asStaff(async () => {
      const email = `d4-retry-inv-${randomUUID()}@example.test`;
      const invitation = await invited(email, { admin: true });
      const link = invitation.link();
      const invitee = browser();
      expect((await press(invitee, link)).status).toBe(200);
      const chosen = phrase();
      const wrong = phrase();
      const provider = globalThis.fetch;
      let stopped: Response;
      let refused = false;

      try {
        globalThis.fetch = async (input, init) => {
          const url = new URL(new Request(input, init).url);

          if (
            url.pathname.endsWith("/logout") &&
            url.searchParams.get("scope") === "others"
          ) {
            refused = true;

            return Response.json({ message: "refused" }, { status: 403 });
          }

          return await provider(input, init);
        };

        stopped = await land(invitee, link, chosen);
      } finally {
        globalThis.fetch = provider;
      }

      expect(refused).toBe(true);
      expect(stopped.status).toBe(503);
      expect(authCookies(invitee)).toEqual([]);
      await expect(membershipOf(email)).resolves.toBe(0);
      const denied = await submitPassword(invitee, link, stopped, wrong);
      expect(denied.status).toBe(422);
      expect(authCookies(invitee)).toEqual([]);
      await expect(invitationStatus(invitation.selector)).resolves.toBe(
        "issued",
      );
      await expect(membershipOf(email)).resolves.toBe(0);
      const joined = await submitPassword(invitee, link, denied, chosen);
      expect(joined.status).toBe(303);
      expect(joined.headers.get("location")).toBe("/admin");
      await expect(membershipOf(email)).resolves.toBe(1);
      await expect(signsIn(email, wrong)).resolves.toBe(false);
      await expect(signsIn(email, chosen)).resolves.toBe(true);
    });
  });

  it("(F1, case 1) an administrator's invitation to a squatted address: a password the provider refuses grants no membership and leaves no session, the squatter's password no longer signs in, and a stronger password joins and signs in", async () => {
    await asStaff(async () => {
      const email = `d4-inv-${randomUUID()}@example.test`;
      const squatter = phrase();
      await squatted(email, squatter);
      const invitation = await invited(email, { admin: true });
      const link = invitation.link();
      const invitee = browser();
      expect((await press(invitee, link)).status).toBe(200);
      const refused = await land(invitee, link, REFUSED);
      expect(refused.status).toBe(422);
      expect(authCookies(invitee)).toEqual([]);
      await expect(membershipOf(email)).resolves.toBe(0);
      await expect(invitationStatus(invitation.selector)).resolves.toBe(
        "issued",
      );
      await expect(signsIn(email, squatter)).resolves.toBe(false);
      const chosen = phrase();
      const joined = await land(invitee, link, chosen);
      expect(joined.status).toBe(303);
      expect(joined.headers.get("location")).toBe("/admin");
      await expect(membershipOf(email)).resolves.toBe(1);
      await expect(invitationStatus(invitation.selector)).resolves.toBe(
        "accepted",
      );
      await expect(signsIn(email, chosen)).resolves.toBe(true);
      await expect(signsIn(email, squatter)).resolves.toBe(false);
    });
  });

  it("(F2, case 1) a revoked invitation's link is refused at the press, before the provider confirms anything: the squatted login stays unconfirmed and the address can still register", async () => {
    const email = `d4-rev-${randomUUID()}@example.test`;

    await asStaff(async () => {
      await squatted(email, phrase());
      const invitation = await invited(email);
      await f.admin.query(
        "update public.membership_invitations set status = 'revoked', revoked_at = now() where selector = $1",
        [invitation.selector],
      );
      const invitee = browser();
      const pressed = await press(invitee, invitation.link());
      expect(pressed.status).toBe(410);
      expect(authCookies(invitee)).toEqual([]);
      await expect(login(email)).resolves.toMatchObject({
        confirmed: false,
      });
      await expect(membershipOf(email)).resolves.toBe(0);
    });

    const { rows } = await f.admin.query(
      "select public.admit_site_link_recipient($1, 'donor_account', 'registration', $2) as r",
      [f.sites[f.tenantA], email],
    );

    expect(readRow(rows[0]).r).toBe(true);
  });

  it("(l) AL-2671 FR-114: a login left with a password and names by an unfinished sign-up joins by an invitation with neither: the earlier password signs in neither before nor after, the chosen one does", async () => {
    await asStaff(async () => {
      const email = `d4-l-${randomUUID()}@example.test`;
      const earlier = phrase();
      await squatted(email, earlier, EARLIER);
      const link = (await invited(email, { admin: true })).link();
      const invitee = browser();
      expect((await press(invitee, link)).status).toBe(200);
      await expect(signsIn(email, earlier)).resolves.toBe(false);
      const chosen = phrase();
      expect((await land(invitee, link, chosen)).status).toBe(303);
      await expect(membershipOf(email)).resolves.toBe(1);
      await expect(signsIn(email, earlier)).resolves.toBe(false);
      await expect(signsIn(email, chosen)).resolves.toBe(true);
      await expect(named(email)).resolves.not.toMatch(/earlier/i);
    });
  });

  it("(m) AL-2671: an invitation that was accepted before its answer was lost takes the same form again: only the password chosen then signs in, nothing is accepted twice, and a membership ended since stays ended", async () => {
    const acceptances = async (email: string) =>
      readInteger(
        readRow(
          (
            await f.admin.query(
              `select count(*)::int as n from public.audit_logs a join auth.users u on u.id = a.user_id
                  where u.email = $1 and a.action = 'membership_invitation_accepted'`,
              [email],
            )
          ).rows[0],
        ).n,
      );

    async function acceptedWithoutAnswer() {
      const email = `d4-m-${randomUUID()}@example.test`;
      const { selector, link } = await invited(email);
      const mailed = link();
      const invitee = browser();
      expect((await press(invitee, mailed)).status).toBe(200);
      const chosen = phrase();
      const provider = globalThis.fetch;
      globalThis.fetch = async (input, init) =>
        /\/rpc\/(consume_protected_landing|advance_login_link_epoch)$/.test(
          new URL(new Request(input, init).url).pathname,
        )
          ? Response.json({ message: "down" }, { status: 503 })
          : await provider(input, init);

      try {
        expect((await land(invitee, mailed, chosen)).status).toBe(503);
      } finally {
        globalThis.fetch = provider;
      }

      await expect(linkStatus(mailed)).resolves.toBe("opened");
      await expect(invitationStatus(selector)).resolves.toBe("accepted");
      await expect(membershipOf(email)).resolves.toBe(1);
      expect(authCookies(invitee)).toEqual([]);

      return { email, mailed, invitee, chosen };
    }

    await asStaff(async () => {
      const { email, mailed, invitee, chosen } = await acceptedWithoutAnswer();

      const other = phrase();
      expect((await land(invitee, mailed, other)).status).toBe(422);
      expect(authCookies(invitee)).toEqual([]);
      const joined = await land(invitee, mailed, chosen);
      expect(joined.status).toBe(303);
      expect(joined.headers.get("location")).toBe("/admin");
      expect(authCookies(invitee)).not.toEqual([]);
      await expect(linkStatus(mailed)).resolves.toBe("landed");
      await expect(membershipOf(email)).resolves.toBe(1);
      await expect(acceptances(email)).resolves.toBe(1);
      await expect(signsIn(email, chosen)).resolves.toBe(true);
      await expect(signsIn(email, other)).resolves.toBe(false);

      const ended = await acceptedWithoutAnswer();
      await f.admin.query(
        `update authz.memberships m set is_active = false, revoked_at = now()
             from auth.users u where u.id = m.user_id and u.email = $1`,
        [ended.email],
      );
      expect(
        (await land(ended.invitee, ended.mailed, ended.chosen)).status,
      ).toBe(303);
      await expect(membershipOf(ended.email)).resolves.toBe(0);
      await expect(acceptances(ended.email)).resolves.toBe(1);
    });
  });
});
