import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";
import type { Database } from "@asym/database/types";
import { createClient as createSupabase } from "@supabase/supabase-js";
import { assert, describe, expect, it, test } from "vitest";
import {
  registrationStack,
  API,
  ANON,
  SERVICE,
  REQUIRED,
  READY,
  REFUSED,
  phrase,
  browser,
} from "./n4-2b-registration-fixtures";

test.runIf(REQUIRED && !READY)(
  "the local-supabase job supplies N4_SIGN_IN_IT_* (fails, never skips)",
  () => expect(READY).toBe(true),
);

describe.skipIf(!READY)(
  "AL-2671 N4 2b, ruling D4: a registration's password is the one typed at the landing step, after the press (local stack)",
  () => {
    const {
      f,
      login,
      ask,
      links,
      press,
      land,
      submitPassword,
      submitDuringConfirmation,
      submitBothForms,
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

    it("(a) a squatter's password from the provider's public sign-up endpoint stops working when the owner registers through Core: only the password typed at the landing step signs in", async () => {
      const email = `d4-a-${randomUUID()}@example.test`;
      const squatter = phrase();
      const owner = phrase();

      const signUp = await createSupabase<Database>(API, ANON, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth.signUp({ email, password: squatter });

      expect(signUp.error).toBeNull();
      await expect(login(email)).resolves.toMatchObject({ confirmed: false });

      await ask(email);
      const [link] = links(email);
      assert.isDefined(link);
      const owner_browser = browser();
      expect((await press(owner_browser, link)).status).toBe(200);
      const landed = await land(owner_browser, link, owner);
      expect(landed.status).toBe(303);
      expect(landed.headers.get("location")).toMatch(/\/donor-dashboard$/);
      expect(
        [...owner_browser.jar.keys()].some((name) =>
          /^sb-.+-auth-token/.test(name),
        ),
        "the person is signed in",
      ).toBe(true);

      await expect(login(email)).resolves.toMatchObject({ confirmed: true });
      await expect(signsIn(email, squatter)).resolves.toBe(false);
      await expect(signsIn(email, owner)).resolves.toBe(true);
      await expect(linkStatus(link)).resolves.toBe("landed");
    });

    it("(b) of two overlapping registrations, only the password typed at a landing step signs in, and the other link is refused, whichever is pressed", async () => {
      const older = `d4-b1-${randomUUID()}@example.test`;
      await ask(older);
      await ask(older);
      const [first, second] = links(older);
      assert.isDefined(first);
      assert.isDefined(second);
      expect((await press(browser(), first)).status).toBe(410);
      const kept = browser();
      expect((await press(kept, second)).status).toBe(200);
      const chosen = phrase();
      expect((await land(kept, second, chosen)).status).toBe(303);
      await expect(signsIn(older, chosen)).resolves.toBe(true);
      expect((await press(browser(), first)).status).toBe(410);

      const racing = `d4-b2-${randomUUID()}@example.test`;
      await ask(racing);
      const [pressedFirst] = links(racing);
      assert.isDefined(pressedFirst);
      const early = browser();
      expect((await press(early, pressedFirst)).status).toBe(200);
      await ask(racing);
      const [, later] = links(racing);
      assert.isDefined(later);
      const typedTooLate = phrase();
      expect((await land(early, pressedFirst, typedTooLate)).status).toBe(410);
      await expect(login(racing)).resolves.toMatchObject({ confirmed: false });
      const finishing = browser();
      expect((await press(finishing, later)).status).toBe(200);
      const typed = phrase();
      expect((await land(finishing, later, typed)).status).toBe(303);
      await expect(signsIn(racing, typedTooLate)).resolves.toBe(false);
      await expect(signsIn(racing, typed)).resolves.toBe(true);
      expect((await press(browser(), pressedFirst)).status).toBe(410);
    });

    it("(c) a link pressed and its landing step abandoned sets no password and confirms nothing, and the link is used: another browser is told it was opened", async () => {
      const email = `d4-c-${randomUUID()}@example.test`;
      await ask(email);
      const before = await login(email);
      expect(before).toMatchObject({ confirmed: false });
      assert.isNotNull(before);
      const [link] = links(email);
      assert.isDefined(link);
      expect((await press(browser(), link)).status).toBe(200);
      const after = await login(email);
      expect(after).toMatchObject({ confirmed: false, hash: before.hash });
      await expect(linkStatus(link)).resolves.toBe("redeemed");
      expect((await press(browser(), link)).status).toBe(409);
      await expect(login(email)).resolves.toMatchObject({
        confirmed: false,
        hash: before.hash,
      });
    });

    it("(d) a confirmed login is never touched by a registration: no link, no mail, the same password", async () => {
      const email = `d4-d-${randomUUID()}@example.test`;
      const password = phrase();

      const created = await fetch(`${API}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          apikey: SERVICE,
          Authorization: `Bearer ${SERVICE}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email, password, email_confirm: true }),
      });

      expect(created.status).toBe(200);
      const before = await login(email);
      await ask(email);
      expect(links(email)).toEqual([]);

      const { rows } = await f.admin.query(
        "select count(*)::int as n from public.protected_action_links where recipient_email_normalized = $1",
        [email],
      );

      expect(readRow(rows[0]).n).toBe(0);
      await expect(login(email)).resolves.toEqual(before);
      await expect(signsIn(email, password)).resolves.toBe(true);
    });

    it("(e) presses and lands a registration link through the doorway only while the donor account surface is mapped to the name it was issued for: after a move the press is refused and works once the mapping comes back, while a landing refused during the move stays ended and sets no password (issue 2671 carry item 10)", async () => {
      const moved = `n4-2b-d4-moved-${randomUUID().slice(0, 8)}.example.test`;

      const move = (host: string) =>
        f.admin.query(
          "update private.core_surface_hosts set host = $1 where surface = 'donor_account'",
          [host],
        );

      const pressedAfter = `d4-e1-${randomUUID()}@example.test`;
      await ask(pressedAfter);
      const [first] = links(pressedAfter);
      assert.isDefined(first);
      await move(moved);

      try {
        expect((await press(browser(), first)).status).toBe(410);
      } finally {
        await move(f.core.donor_account);
      }

      await expect(linkStatus(first)).resolves.toBe("issued");
      const owner = browser();
      expect((await press(owner, first)).status).toBe(200);
      const chosen = phrase();
      expect((await land(owner, first, chosen)).status).toBe(303);
      await expect(signsIn(pressedAfter, chosen)).resolves.toBe(true);

      const landedDuring = `d4-e2-${randomUUID()}@example.test`;
      await ask(landedDuring);
      const [second] = links(landedDuring);
      assert.isDefined(second);
      const during = browser();
      expect((await press(during, second)).status).toBe(200);
      const typed = phrase();
      await move(moved);

      try {
        expect((await land(during, second, typed)).status).toBe(410);
      } finally {
        await move(f.core.donor_account);
      }

      expect((await land(during, second, typed)).status).toBe(410);
      await expect(login(landedDuring)).resolves.toMatchObject({
        confirmed: false,
      });
      await expect(signsIn(landedDuring, typed)).resolves.toBe(false);
    });

    it("(F1, case 3) a registration landing whose password the provider refuses leaves no session in the browser, and a squatter's earlier password no longer signs in; a stronger password then lands", async () => {
      const email = `d4-f1-${randomUUID()}@example.test`;
      const squatter = phrase();
      await squatted(email, squatter);
      await ask(email);
      const [link] = links(email);
      assert.isDefined(link);
      const owner = browser();
      expect((await press(owner, link)).status).toBe(200);
      const refused = await land(owner, link, REFUSED);
      expect(refused.status, "the provider refused the password").toBe(422);
      expect(authCookies(owner)).toEqual([]);
      expect(
        refused.headers
          .getSetCookie()
          .filter((cookie) => /^sb-.+-auth-token/.test(cookie)),
      ).toEqual([]);
      await expect(signsIn(email, squatter)).resolves.toBe(false);
      await expect(linkStatus(link)).resolves.toBe("redeemed");
      const chosen = phrase();
      expect((await land(owner, link, chosen)).status).toBe(303);
      expect(authCookies(owner)).not.toEqual([]);
      await expect(signsIn(email, squatter)).resolves.toBe(false);
      await expect(signsIn(email, chosen)).resolves.toBe(true);
    });

    async function reservationRunsOut(email: string) {
      const { rowCount } = await f.admin.query(
        `update private.link_issuance_leases set expires_at = now() - interval '1 second'
          where account_digest = encode(sha256(convert_to('login-password:' || (select id from auth.users where email = $1), 'UTF8')), 'hex')`,
        [email],
      );

      assert.equal(rowCount, 1);
    }

    it.each(["before", "after"])(
      "(g) a reply lost %s saving the password leaves only the right next step, even after login bookkeeping",
      async (when) => {
        const email = `d4-unknown-${randomUUID()}@example.test`;
        await ask(email);
        const [link] = links(email);
        assert.isDefined(link);
        const owner = browser();
        expect((await press(owner, link)).status).toBe(200);
        const first = phrase();
        const second = phrase();
        const provider = globalThis.fetch;
        const committed = when === "after";
        let writes = 0;
        let saved = false;
        let stopped: Response;

        try {
          globalThis.fetch = async (input, init) => {
            const request = new Request(input, init);

            if (
              request.method === "PUT" &&
              new URL(request.url).pathname === "/auth/v1/user"
            ) {
              writes += 1;

              if (committed) {
                const answer = await provider(input, init);
                saved = answer.ok;
              }

              return Response.json({ message: "interrupted" }, { status: 503 });
            }

            return await provider(input, init);
          };

          stopped = await land(owner, link, first);
        } finally {
          globalThis.fetch = provider;
        }

        expect(writes).toBe(1);
        expect(saved).toBe(committed);
        expect(stopped.status).toBe(503);
        expect(authCookies(owner)).toEqual([]);
        await expect(linkStatus(link)).resolves.toBe("redeemed");

        const touched = await f.admin.query(
          `update auth.users u set updated_at = clock_timestamp()
             from public.protected_action_links l
            where l.selector = $1 and u.id = l.recipient_user_id and u.email_confirmed_at is not null
            returning nullif(u.encrypted_password, '') is not null as chosen`,
          [link.selector],
        );

        expect(touched.rows).toEqual([{ chosen: committed }]);
        const busy = await submitPassword(owner, link, stopped, second);
        expect(busy.status).toBe(409);
        await reservationRunsOut(email);
        const retry = await submitPassword(owner, link, busy, second);
        expect(retry.status).toBe(committed ? 422 : 303);

        expect(authCookies(owner).length === 0).toBe(committed);

        const finished = committed
          ? await submitPassword(owner, link, retry, first)
          : retry;

        expect(finished.status).toBe(303);
        await expect(signsIn(email, second)).resolves.toBe(!committed);
        await expect(signsIn(email, first)).resolves.toBe(committed);
        await expect(linkStatus(link)).resolves.toBe("landed");
        expect(links(email)).toHaveLength(1);
      },
    );

    it("(g) a missing reply after Auth confirmed the login keeps the original form usable", async () => {
      const email = `d4-verify-${randomUUID()}@example.test`;
      await ask(email);
      const [link] = links(email);
      assert.isDefined(link);
      const owner = browser();
      expect((await press(owner, link)).status).toBe(200);
      const first = phrase();
      const chosen = phrase();
      const provider = globalThis.fetch;
      let stopped: Response;
      let verified = false;

      try {
        globalThis.fetch = async (input, init) => {
          const url = new URL(new Request(input, init).url);
          const reply = await provider(input, init);

          if (url.pathname === "/auth/v1/verify") {
            verified = reply.ok;

            return Response.json({ message: "interrupted" }, { status: 503 });
          }

          return reply;
        };

        stopped = await land(owner, link, first);
      } finally {
        globalThis.fetch = provider;
      }

      expect(verified).toBe(true);
      expect(stopped.status).toBe(503);
      expect(authCookies(owner)).toEqual([]);
      await expect(linkStatus(link)).resolves.toBe("redeemed");
      const finished = await submitPassword(owner, link, stopped, chosen);
      expect(finished.status).toBe(303);
      await expect(signsIn(email, first)).resolves.toBe(false);
      await expect(signsIn(email, chosen)).resolves.toBe(true);
      await expect(linkStatus(link)).resolves.toBe("landed");
      expect(links(email)).toHaveLength(1);
    });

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
        expect(
          (await submitPassword(owner, link, stopped, chosen)).status,
        ).toBe(410);
        expect(owner.cookies.has("asym_landing")).toBe(false);
        expect(authCookies(owner)).toEqual([]);
        await expect(membershipOf(email)).resolves.toBe(0);
        await expect(signsIn(email, chosen)).resolves.toBe(false);
      });
    });

    it("(g) if the session was kept but the database reply was lost, the person can finish on the same page", async () => {
      const email = `d4-reply-${randomUUID()}@example.test`;
      await ask(email);
      const [link] = links(email);
      assert.isDefined(link);
      const owner = browser();
      expect((await press(owner, link)).status).toBe(200);
      const chosen = phrase();
      const provider = globalThis.fetch;
      let lost = false;

      try {
        globalThis.fetch = async (input, init) => {
          const url = new URL(new Request(input, init).url);
          const answer = await provider(input, init);

          if (
            !lost &&
            url.pathname.endsWith("/rpc/stash_protected_landing_session")
          ) {
            lost = answer.ok;

            return Response.json({ message: "reply lost" }, { status: 503 });
          }

          return answer;
        };

        expect((await land(owner, link, chosen)).status).toBe(303);
      } finally {
        globalThis.fetch = provider;
      }

      expect(lost).toBe(true);
      await expect(signsIn(email, chosen)).resolves.toBe(true);
      await expect(linkStatus(link)).resolves.toBe("landed");
      expect(links(email)).toHaveLength(1);
    });

    it("(g) an unfinished earlier sign-up leaves nothing behind, also when the landing stops halfway: its password never works on the confirmed address, and a session from before the new password ends", async () => {
      const email = `d4-g-${randomUUID()}@example.test`;
      const earlier = phrase();
      await squatted(email, earlier);
      await expect(signsIn(email, earlier)).resolves.toBe(false);
      await ask(email);
      const [link] = links(email);
      assert.isDefined(link);
      const owner = browser();
      expect((await press(owner, link)).status).toBe(200);

      const provider = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);

        return request.method === "PUT" &&
          new URL(request.url).pathname === "/auth/v1/user"
          ? Response.json({}, { status: 503 })
          : await provider(input, init);
      };

      try {
        expect((await land(owner, link, phrase())).status).toBe(503);
      } finally {
        globalThis.fetch = provider;
      }

      const halfway = await login(email);
      expect(halfway).toMatchObject({ confirmed: true });
      assert.isNotNull(halfway);
      await expect(signsIn(email, earlier)).resolves.toBe(false);

      const service = createSupabase<Database>(API, SERVICE, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const minted = await service.auth.admin.generateLink({
        type: "magiclink",
        email,
      });

      assert.isNotNull(minted.data.properties);

      const elsewhere = createSupabase<Database>(API, ANON, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const opened = await elsewhere.auth.verifyOtp({
        type: "magiclink",
        token_hash: minted.data.properties.hashed_token,
      });

      expect(opened.error).toBeNull();
      expect((await elsewhere.auth.getUser()).error).toBeNull();

      const chosen = phrase();
      const held = await land(owner, link, chosen);
      expect(held.status).toBe(409);
      await expect(held.text()).resolves.toContain(
        "We’re still finishing your account. Try again in a moment.",
      );
      expect(authCookies(owner)).toEqual([]);
      await expect(signsIn(email, chosen)).resolves.toBe(false);
      await reservationRunsOut(email);
      expect((await land(owner, link, chosen)).status).toBe(303);
      expect(authCookies(owner)).not.toEqual([]);
      expect((await elsewhere.auth.getUser()).error).not.toBeNull();
      expect((await elsewhere.auth.refreshSession()).error).not.toBeNull();
      await expect(signsIn(email, earlier)).resolves.toBe(false);
      await expect(signsIn(email, chosen)).resolves.toBe(true);

      const { rows } = await f.admin.query(
        `select u.email_change, (select count(*)::int from auth.identities i where i.user_id = u.id and i.provider <> 'email') as outside,
                (select count(*)::int from private.login_address_changes c where c.user_id = u.id) as changes
           from auth.users u where u.id = $1`,
        [halfway.id],
      );

      expect(rows).toEqual([{ email_change: "", outside: 0, changes: 0 }]);
    });

    async function giverDonor(email: string) {
      await f.admin.query("begin");

      try {
        await f.admin.query(
          "select set_config('app.current_tenant_id', $1, true)",
          [f.tenantA],
        );

        const { rows } = await f.admin.query(
          `select private.insert_giver_donor(
                    $1::uuid, public.donor_party_for_insert($1::uuid, null, 'New giver', $2), 'New giver', $2, null) as id`,
          [f.tenantA, email],
        );

        await f.admin.query("commit");

        return readText(readRow(rows[0]).id);
      } catch (error) {
        await f.admin.query("rollback");
        throw error;
      }
    }

    const recordsOf = async (email: string) =>
      readRows(
        (
          await f.admin.query(
            `select d.id from public.account_links al
               join auth.users u on u.id = al.user_id
               join public.donors d on d.tenant_id = al.tenant_id and d.party_id = al.party_id
              where u.email = $1 and al.tenant_id = $2`,
            [email, f.tenantA],
          )
        ).rows,
      ).map((row) => readText(row.id));

    const interruptions = [
      ["before", false],
      ["after", false],
      ["before", true],
    ] as const;

    async function interruptedSignup(
      email: string,
      link: Parameters<typeof press>[1],
      when: "before" | "after",
      lostPage: boolean,
    ) {
      const owner = browser();
      const pressed = await press(owner, link);
      expect(pressed.status).toBe(200);
      const originalLanding = owner.cookies.get("asym_landing");
      assert.isDefined(originalLanding);
      const first = phrase();

      const sending = lostPage
        ? { cookies: new Map(owner.cookies), jar: new Map(owner.jar) }
        : owner;

      const { stopped, attempts, saves } = await interruptSessionStorage(
        sending,
        link,
        first,
        when,
      );

      expect(attempts).toBe(6);
      expect(stopped.status).toBe(503);
      expect(saves).toBe(0);
      expect(authCookies(sending)).toEqual([]);
      expect(sending.cookies.get("asym_landing")).toBe(originalLanding);
      expect(stopped.headers.getSetCookie()).toEqual([]);
      await expect(linkStatus(link)).resolves.toBe("redeemed");

      const state = await f.admin.query(
        "select seal_version from public.protected_action_links where selector=$1",
        [link.selector],
      );

      expect(state.rows).toEqual([{ seal_version: when === "after" ? 3 : 2 }]);

      const earlierPage = {
        cookies: new Map(owner.cookies),
        jar: new Map<string, string>(),
      };

      return async () => {
        const chosen = phrase();

        const finished = await submitPassword(
          owner,
          link,
          lostPage ? pressed : stopped,
          chosen,
        );

        expect(finished.status).toBe(303);
        expect(owner.cookies.has("asym_landing")).toBe(false);
        await expect(linkStatus(link)).resolves.toBe("landed");
        await expect(signsIn(email, first)).resolves.toBe(false);
        await expect(signsIn(email, chosen)).resolves.toBe(true);
        expect(links(email)).toHaveLength(1);

        return () => land(earlierPage, link, first);
      };
    }

    it.each(interruptions)(
      "(g) registration can finish when all replies fail %s session storage (lost page: %s)",
      async (when, lostPage) => {
        const email = `d4-keep-${randomUUID()}@example.test`;
        const expected = lostPage ? [await giverDonor(email)] : [];
        await ask(email);
        const [link] = links(email);
        assert.isDefined(link);

        const resume = await interruptedSignup(email, link, when, lostPage);
        await expect(recordsOf(email)).resolves.toEqual([]);

        const repeat = await resume();
        await expect(recordsOf(email)).resolves.toEqual(expected);
        expect((await repeat()).status).toBe(410);
        await expect(recordsOf(email)).resolves.toEqual(expected);
      },
    );

    it.each(interruptions)(
      "(g) an invitation can finish when all replies fail %s session storage (lost page: %s)",
      async (when, lostPage) => {
        await asStaff(async () => {
          const email = `d4-invite-keep-${randomUUID()}@example.test`;
          const invitation = await invited(email, { admin: true });

          const resume = await interruptedSignup(
            email,
            invitation.link(),
            when,
            lostPage,
          );

          await expect(membershipOf(email)).resolves.toBe(0);
          await expect(invitationStatus(invitation.selector)).resolves.toBe(
            "issued",
          );

          const repeat = await resume();
          await expect(membershipOf(email)).resolves.toBe(1);
          await expect(invitationStatus(invitation.selector)).resolves.toBe(
            "accepted",
          );
          expect((await repeat()).status).toBe(410);
          await expect(membershipOf(email)).resolves.toBe(1);
        });
      },
    );

    it("(h) AL-2671 FR-114: the one mailed link finishes the account and links the donor's record; an address without a record gets the same answer and no link", async () => {
      const email = `d4-h-${randomUUID()}@example.test`;
      const other = `d4-h-none-${randomUUID()}@example.test`;
      const donor = await giverDonor(email);
      const answers: string[] = [];

      for (const address of [email, other]) {
        await ask(address);
        const [link, ...more] = links(address);
        assert.isDefined(link);
        const owner = browser();
        const pressed = await press(owner, link);
        expect(pressed.status).toBe(200);
        await expect(pressed.text()).resolves.toContain(
          "adds any giving history D4 Organization can match to you by this address",
        );
        const landed = await land(owner, link, phrase());
        answers.push(
          `${landed.status} ${landed.headers.get("location")} ${await landed.text()}`,
        );
        expect(authCookies(owner)).not.toEqual([]);
        await expect(linkStatus(link)).resolves.toBe("landed");
        expect(more).toEqual([]);
        expect(links(address)).toHaveLength(1);
      }

      expect(new Set(answers).size).toBe(1);
      await expect(recordsOf(email)).resolves.toEqual([donor]);
      await expect(recordsOf(other)).resolves.toEqual([]);
    });

    async function lockDonorRecord(donor: string) {
      const locked = await f.admin.query(
        `select p.id from public.parties p
           join public.donors d on d.tenant_id = p.tenant_id and d.party_id = p.id
          where d.tenant_id = $1 and d.id = $2 for update of p`,
        [f.tenantA, donor],
      );

      expect(locked.rowCount).toBe(1);
    }

    it.each(["claim and confirmation", "other sessions"])(
      "(i) AL-2671 FR-114: when %s fail, the returned form accepts only the saved password",
      async (failure) => {
        const email = `d4-retry-${randomUUID()}@example.test`;
        const donor = await giverDonor(email);
        await ask(email);
        const [link] = links(email);
        assert.isDefined(link);
        const owner = browser();
        expect((await press(owner, link)).status).toBe(200);
        const chosen = phrase();
        const wrong = phrase();
        const provider = globalThis.fetch;
        const interrupted = new Set<string>();
        let stopped: Response;

        try {
          globalThis.fetch = async (input, init) => {
            const url = new URL(new Request(input, init).url);

            const refuse =
              failure === "other sessions"
                ? url.pathname.endsWith("/logout") &&
                  url.searchParams.get("scope") === "others"
                : url.pathname.endsWith("/rpc/start_account_claim") ||
                  url.pathname.endsWith("/rpc/confirm_protected_landing");

            if (refuse) {
              interrupted.add(url.pathname);

              return Response.json(
                { message: "unavailable" },
                {
                  status: failure === "other sessions" ? 403 : 503,
                },
              );
            }

            return await provider(input, init);
          };

          stopped = await land(owner, link, chosen);
        } finally {
          globalThis.fetch = provider;
        }

        expect(stopped.status).toBe(503);
        expect(interrupted.size).toBe(failure === "other sessions" ? 1 : 2);
        await expect(linkStatus(link)).resolves.toBe("redeemed");
        expect(authCookies(owner)).toEqual([]);
        await expect(recordsOf(email)).resolves.toEqual([]);

        const denied = await submitPassword(owner, link, stopped, wrong);
        expect(denied.status).toBe(422);
        expect(authCookies(owner)).toEqual([]);
        await expect(recordsOf(email)).resolves.toEqual([]);
        await expect(linkStatus(link)).resolves.toBe("redeemed");

        const finished = await submitPassword(owner, link, denied, chosen);
        expect(finished.status).toBe(303);
        await expect(recordsOf(email)).resolves.toEqual([donor]);
        await expect(linkStatus(link)).resolves.toBe("landed");
        await expect(signsIn(email, wrong)).resolves.toBe(false);
        await expect(signsIn(email, chosen)).resolves.toBe(true);
        expect(links(email)).toHaveLength(1);
      },
    );

    it.each([
      "the donor record",
      "start_account_claim",
      "issue_account_claim_after_link",
      "redeem_account_claim",
    ])(
      "(i) AL-2671 FR-114: after %s is unavailable, the same link finishes with the password already chosen and no second email",
      async (step) => {
        const email = `d4-i-${randomUUID()}@example.test`;
        const donor = await giverDonor(email);
        await ask(email);
        const [link] = links(email);
        assert.isDefined(link);
        const owner = browser();
        expect((await press(owner, link)).status).toBe(200);
        const chosen = phrase();
        const provider = globalThis.fetch;
        const busy = step === "the donor record";

        if (busy) {
          await f.admin.query("begin");
        }

        try {
          if (busy) {
            await lockDonorRecord(donor);
          } else {
            globalThis.fetch = async (input, init) =>
              new URL(new Request(input, init).url).pathname.endsWith(
                `/rpc/${step}`,
              )
                ? Response.json({ message: "down" }, { status: 503 })
                : await provider(input, init);
          }

          const stopped = await land(owner, link, chosen);
          expect(stopped.status).toBe(503);
          await expect(stopped.text()).resolves.toContain(
            "Try again with the same password",
          );
          expect(authCookies(owner)).toEqual([]);
        } finally {
          if (busy) {
            await f.admin.query("rollback");
          } else {
            globalThis.fetch = provider;
          }
        }

        await expect(linkStatus(link)).resolves.toBe("opened");
        await expect(recordsOf(email)).resolves.toEqual([]);
        expect((await land(owner, link, phrase())).status).toBe(422);
        await expect(recordsOf(email)).resolves.toEqual([]);
        const landed = await land(owner, link, chosen);
        expect(landed.status).toBe(303);
        expect(authCookies(owner)).not.toEqual([]);
        await expect(recordsOf(email)).resolves.toEqual([donor]);
        await expect(linkStatus(link)).resolves.toBe("landed");
        expect(links(email)).toHaveLength(1);
        await expect(signsIn(email, chosen)).resolves.toBe(true);
      },
    );

    const EARLIER = {
      first_name: "Earlier",
      last_name: "Name",
      full_name: "Earlier Name",
      display_name: "Earlier Name",
      name: "Earlier Name",
      avatar_url: "https://images.example.test/earlier.png",
    };

    async function named(email: string) {
      const { rows } = await f.admin.query(
        `select u.raw_user_meta_data as data, p.first_name, p.last_name, p.full_name, p.display_name, p.avatar_url
           from auth.users u join public.profiles p on p.user_id = u.id where u.email = $1`,
        [email],
      );

      return JSON.stringify(rows);
    }

    const phases = ["confirmation", "storage"] as const;

    async function overlap(
      email: string,
      link: Parameters<typeof press>[1],
      phase: (typeof phases)[number],
    ) {
      const owner = browser();
      expect((await press(owner, link)).status).toBe(200);
      const chosen = phrase();
      const other = phrase();

      const { finished, concurrent, stillOpen, second } =
        await submitDuringConfirmation(owner, link, chosen, other, phase);

      expect(finished.status).toBe(303);
      expect(concurrent.status).toBe(409);
      expect(stillOpen).toBe(true);
      expect(authCookies(second)).toEqual([]);
      await expect(concurrent.text()).resolves.toContain(
        "We’re still finishing your account. Try again in a moment.",
      );
      await expect(signsIn(email, chosen)).resolves.toBe(true);
      await expect(signsIn(email, other)).resolves.toBe(false);
    }

    it.each(phases)(
      "(j) asks a second registration to retry when its read overlaps %s",
      async (phase) => {
        const email = `d4-overlap-${randomUUID()}@example.test`;
        const donor = await giverDonor(email);
        await ask(email);
        const [link] = links(email);
        assert.isDefined(link);
        await overlap(email, link, phase);
        await expect(recordsOf(email)).resolves.toEqual([donor]);
      },
    );

    it.each(phases)(
      "(j) asks a second new invitation submission to retry when its read overlaps %s",
      async (phase) => {
        await asStaff(async () => {
          const email = `d4-invite-overlap-${randomUUID()}@example.test`;
          const invitation = await invited(email, { admin: true });
          await overlap(email, invitation.link(), phase);
          await expect(membershipOf(email)).resolves.toBe(1);
          await expect(invitationStatus(invitation.selector)).resolves.toBe(
            "accepted",
          );
        });
      },
    );

    describe.each(["registration", "invitation"] as const)(
      "(j) a %s and the other form for the same login",
      (first) => {
        it.each(phases)(
          "keeps the other link unused and asks the person to retry during %s",
          async (phase) => {
            const email = `d4-both-${randomUUID()}@example.test`;
            const donor = await giverDonor(email);
            await ask(email);
            const [registration] = links(email);
            assert.isDefined(registration);
            const invitation = await invited(email, { admin: true });
            const chosen = phrase();
            const other = phrase();

            const { finished, concurrent, second, status } =
              await submitBothForms(
                registration,
                invitation.link(),
                first,
                chosen,
                other,
                phase,
              );

            expect(finished.status).toBe(303);
            expect(status).toBe("redeemed");
            expect(authCookies(second)).toEqual([]);
            await expect(signsIn(email, chosen)).resolves.toBe(true);
            await expect(signsIn(email, other)).resolves.toBe(false);
            await expect(recordsOf(email)).resolves.toEqual(
              first === "registration" ? [donor] : [],
            );
            await expect(membershipOf(email)).resolves.toBe(
              first === "invitation" ? 1 : 0,
            );
            expect(concurrent.status).toBe(409);
            expect(second.cookies.has("asym_landing")).toBe(true);
            await expect(concurrent.text()).resolves.toContain(
              "We’re still finishing your account. Try again in a moment.",
            );
          },
        );
      },
    );

    async function whileResetWaits(
      first: () => Promise<Response>,
      meanwhile: () => Promise<void>,
    ) {
      const provider = globalThis.fetch;
      const asked = Promise.withResolvers<null>();
      const resume = Promise.withResolvers<null>();
      let stopped = false;
      globalThis.fetch = async (input, init) => {
        const { pathname } = new URL(new Request(input, init).url);

        if (!stopped && pathname.endsWith("/rpc/reset_unconfirmed_login")) {
          stopped = true;
          asked.resolve(null);
          await resume.promise;
        }

        return await provider(input, init);
      };

      try {
        const answer = first();
        await asked.promise;
        await meanwhile();
        resume.resolve(null);

        return await answer;
      } finally {
        globalThis.fetch = provider;
      }
    }

    it("(j) AL-2671 FR-114: of two submissions that overlap, the second is asked to try again and the password chosen in the first signs in; no password and no name from an earlier unfinished sign-up is left", async () => {
      const email = `d4-j-${randomUUID()}@example.test`;
      const earlier = phrase();
      await squatted(email, earlier, EARLIER);
      await expect(signsIn(email, earlier)).resolves.toBe(false);
      await ask(email);
      await expect(named(email)).resolves.toContain("Earlier");
      const [link] = links(email);
      assert.isDefined(link);
      const owner = browser();
      expect((await press(owner, link)).status).toBe(200);
      const other = { cookies: new Map(owner.cookies), jar: new Map() };
      const chosen = phrase();
      const typedMeanwhile = phrase();

      const landed = await whileResetWaits(
        () => land(owner, link, chosen),
        async () => {
          const second = await land(other, link, typedMeanwhile);
          expect(second.status).toBe(409);
          await expect(second.text()).resolves.toContain(
            "We’re still finishing your account. Try again in a moment.",
          );
          await expect(login(email)).resolves.toMatchObject({
            confirmed: false,
          });
        },
      );

      expect(landed.status).toBe(303);
      await expect(signsIn(email, chosen)).resolves.toBe(true);
      await expect(signsIn(email, typedMeanwhile)).resolves.toBe(false);
      await expect(signsIn(email, earlier)).resolves.toBe(false);
      const left = await named(email);
      expect(left).not.toMatch(/earlier/i);
      expect(left).toContain('"first_name":null');
    });

    it("(k) AL-2671 FR-114: a submission that stood still until its reservation ran out and another one had finished the login changes nothing: the chosen password signs in and a name set since stays", async () => {
      const email = `d4-k-${randomUUID()}@example.test`;
      await ask(email);
      const [link] = links(email);
      assert.isDefined(link);
      const owner = browser();
      expect((await press(owner, link)).status).toBe(200);
      const other = { cookies: new Map(owner.cookies), jar: new Map() };
      const chosen = phrase();
      const typedTooLate = phrase();

      const late = await whileResetWaits(
        () => land(owner, link, typedTooLate),
        async () => {
          await reservationRunsOut(email);
          expect((await land(other, link, chosen)).status).toBe(303);
          await f.admin.query(
            "update public.profiles set full_name = 'Ada' where user_id = (select id from auth.users where email = $1)",
            [email],
          );
        },
      );

      expect(late.status).toBe(409);
      await expect(signsIn(email, chosen)).resolves.toBe(true);
      await expect(signsIn(email, typedTooLate)).resolves.toBe(false);
      await expect(named(email)).resolves.toContain('"full_name":"Ada"');
    });

    describe("Joining by invitation", () => {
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
          const { email, mailed, invitee, chosen } =
            await acceptedWithoutAnswer();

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
  },
);
