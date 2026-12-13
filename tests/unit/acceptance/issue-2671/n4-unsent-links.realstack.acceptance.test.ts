import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { digest, protectedLinkFixtures } from "./protected-links-fixtures";
import type { Link, Login } from "./protected-links-fixtures";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4, review of pull request 2993: a link record whose mail certainly did not go is ended by the guard that owns it (real stack)",
  () => {
    const f = protectedLinkFixtures(ADMIN_URL, "n4-unsent");

    const {
      admin,
      tenantA,
      login,
      staff,
      call,
      issue,
      press,
      stored,
      landing,
    } = f;

    beforeAll(() => f.setup());
    afterAll(() => f.teardown());

    const end = (link: Link, verifier: Buffer = link.verifier) =>
      call("select public.end_unsent_protected_link($1, $2) as r", [
        link.selector,
        digest(`v:${verifier.toString("hex")}`),
      ]);

    const liveLinks = async (kind: string, email: string) =>
      (
        await admin.query(
          `select count(*)::int as n from public.protected_action_links
            where tenant_id = $1 and kind = $2 and recipient_email_normalized = lower($3)
              and status in ('issued', 'redeemed', 'opened')`,
          [tenantA, kind, email],
        )
      ).rows[0].n as number;

    const newAddress = () => `n4-unsent-new-${randomUUID()}@example.test`;

    async function endedAndNotLive(link: Link, kind: string, who: Login) {
      expect(await end(link, randomBytes(32))).toMatchObject({ ended: false });
      expect((await stored(link)).status).toBe("issued");
      expect(await end(link)).toEqual({ ended: true, tenant_id: tenantA });
      expect(await stored(link)).toMatchObject({
        status: "replaced",
        sealed_credential: null,
        seal_version: null,
      });
      expect(await liveLinks(kind, who.email)).toBe(0);
      expect(await end(link)).toMatchObject({ ended: false });
    }

    it("a recovery link is ended, not live, sealed to nothing, and a second request for the same person issues a live link as a first", async () => {
      const who = await staff();
      const link = await issue(who);
      expect(link.answer).toMatchObject({ issued: true });
      await endedAndNotLive(link, "recovery", who);
      expect(await press(link, landing())).toEqual({ status: "refused" });
      const second = await issue(who);
      expect(second.answer).toMatchObject({ issued: true });
      expect((await stored(second)).status).toBe("issued");
      expect(await liveLinks("recovery", who.email)).toBe(1);
    });

    it("a registration link is ended and not live, and a second request for the same address issues a live link as a first", async () => {
      const who = await login({ confirmed: false });

      const registration = () =>
        issue(who, { kind: "registration", surface: "donor_account" });

      const link = await registration();
      expect(link.answer).toMatchObject({ issued: true });
      await endedAndNotLive(link, "registration", who);
      const second = await registration();
      expect(second.answer).toMatchObject({ issued: true });
      expect(await liveLinks("registration", who.email)).toBe(1);
    });

    it("an invitation's link is ended and not live, and a second link for the same invitation is issued live as a first", async () => {
      const who = await login();
      const invitation = await f.invitation(who.email, "staff");
      const link = await f.issueInvitation(who, invitation);
      expect(link.answer).toMatchObject({ issued: true });
      await endedAndNotLive(link, "invitation", who);
      const second = await f.issueInvitation(who, invitation);
      expect(second.answer).toMatchObject({ issued: true });
      expect(await liveLinks("invitation", who.email)).toBe(1);
    });

    it("an ended link for a new sign-in address no longer holds that address: another login's request for it is then mailed (the same class)", async () => {
      const address = newAddress();
      const first = await staff();
      const held = await f.issueAddressChange(first, address);
      expect(held.answer).toMatchObject({ issued: true, deliver_new: true });
      const blocked = await f.issueAddressChange(await staff(), address);
      expect(blocked.answer).toMatchObject({
        issued: true,
        deliver_new: false,
      });
      expect(await end(held.fresh)).toEqual({
        ended: true,
        tenant_id: tenantA,
      });
      const next = await f.issueAddressChange(await staff(), address);
      expect(next.answer).toMatchObject({ issued: true, deliver_new: true });
    });

    it("ends only a link still waiting to be pressed: a pressed link, an unknown selector and a wrong verifier end nothing", async () => {
      const who = await staff();
      const link = await issue(who);
      expect(
        await press(link, landing(), { sealed: randomBytes(70) }),
      ).toMatchObject({ status: "redeemed" });
      const before = await stored(link);
      expect(await end(link)).toMatchObject({ ended: false });
      expect(await stored(link)).toEqual(before);
      expect(
        await call("select public.end_unsent_protected_link($1, $2) as r", [
          "x".repeat(43),
          digest("v:unknown"),
        ]),
      ).toEqual({ ended: false });
    });

    it("the guard ends nothing for another organization's id, nor for a missing verifier digest, and leaves the link as it was (review of the auth pull request, note 3)", async () => {
      const who = await staff();
      const link = await issue(who);
      expect(link.answer).toMatchObject({ issued: true });
      const before = await stored(link);
      expect(
        await call(
          "select tenant_guard.end_unsent_protected_link($1, $2, $3) as r",
          [
            f.tenantB,
            link.selector,
            digest(`v:${link.verifier.toString("hex")}`),
          ],
        ),
      ).toEqual({ ended: false, tenant_id: f.tenantB });
      expect(await stored(link)).toEqual(before);
      expect(
        await call("select public.end_unsent_protected_link($1, $2) as r", [
          link.selector,
          null,
        ]),
      ).toEqual({ ended: false, tenant_id: tenantA });
      expect(await stored(link)).toEqual(before);
      expect(before.status).toBe("issued");
    });

    it("only service_role may end a link; the guard's command is the guard's own, for service_role alone", async () => {
      const { rows } = await admin.query(
        `select r,
                has_function_privilege(r, 'public.end_unsent_protected_link(text, bytea)', 'EXECUTE') as wrapper,
                has_function_privilege(r, 'tenant_guard.end_unsent_protected_link(uuid, text, bytea)', 'EXECUTE') as guard
           from unnest(array['anon', 'authenticated', 'service_role']) as r order by r`,
      );

      expect(rows).toEqual([
        { r: "anon", wrapper: false, guard: false },
        { r: "authenticated", wrapper: false, guard: false },
        { r: "service_role", wrapper: true, guard: true },
      ]);

      const owners = (
        await admin.query(
          `select p.oid::regprocedure::text as f, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer
             from pg_proc p
            where p.oid in ('public.end_unsent_protected_link(text, bytea)'::regprocedure,
                            'tenant_guard.end_unsent_protected_link(uuid, text, bytea)'::regprocedure)
            order by 1`,
        )
      ).rows;

      expect(owners).toEqual([
        {
          f: "end_unsent_protected_link(text,bytea)",
          owner: "postgres",
          definer: false,
        },
        {
          f: "tenant_guard.end_unsent_protected_link(uuid,text,bytea)",
          owner: "tenant_guard",
          definer: true,
        },
      ]);
    });
  },
);
