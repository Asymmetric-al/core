import {
  authRequest,
  captureAuthMail,
} from "../issue-2678/worker-record.postgrest-fixture";
import { z } from "zod";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient as createSupabase } from "@supabase/supabase-js";
import {
  assert,
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { protectedLinkFixtures } from "./protected-links-fixtures";

import type * as Doorway from "../../../../packages/api/src/auth/doorway";
import type * as InvitationLink from "../../../../packages/api/src/auth/invitation-link";

const API = process.env.N4_SIGN_IN_IT_URL ?? "";
const ANON = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
const SERVICE = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
const DB_URL = process.env.N4_SIGN_IN_IT_DATABASE_URL ?? "";

const REQUIRED =
  process.env.N4_SIGN_IN_IT_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

const READY = Boolean(API && ANON && SERVICE && DB_URL);

test.runIf(REQUIRED && !READY)(
  "the local-supabase job supplies N4_SIGN_IN_IT_* (fails, never skips)",
  () => expect(READY).toBe(true),
);

const h: Parameters<typeof authRequest>[0] & {
  sent: { to: string; text: string }[];
} = {
  jar: new Map<string, string>(),
  tasks: [],
  sent: [],
};

function inRequest<Args extends unknown[], Result>(
  operation: (...args: Args) => Promise<Result>,
) {
  return async (...args: Args) =>
    await authRequest(h, () => operation(...args));
}

type Route = { params: Promise<{ selector: string }> };

type Handler = (request: Request, route?: Route) => Promise<Response>;

type Link = { selector: string; verifier: string };

type Browser = { cookies: Map<string, string>; jar: Map<string, string> };

const REFUSED = `d4 ${"refused ".repeat(12)}`;
const phrase = () => `d4 ${randomBytes(12).toString("base64url")} phrase`;
const visitor = () => `198.19.${randomInt(0, 256)}.${randomInt(1, 255)}`;
const browser = (): Browser => ({ cookies: new Map(), jar: new Map() });

describe.skipIf(!READY)(
  "AL-2671 N4 2b, ruling D4: a registration's password is the one typed at the landing step, after the press (local stack)",
  () => {
    const f = protectedLinkFixtures(
      DB_URL.replace("postgresql://postgres:", "postgresql://supabase_admin:"),
      "n4-2b-d4",
    );

    let register: Handler;
    let doorwayGet: typeof Doorway.GET;
    let doorwayPost: typeof Doorway.POST;
    let accountKey: (email: string) => string;
    let clientKey: (request: Request) => string | null;
    let csrfCookie = "";
    let base = "";
    let role: "donor" | "staff" = "donor";

    const origin = () =>
      `http://${role === "staff" ? f.core.staff : f.core.donor_account}`;

    let mailInvitation: typeof InvitationLink.mailInvitationLink;

    let mailbox: Awaited<ReturnType<typeof captureAuthMail>>;
    beforeAll(async () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", API);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ANON);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE);
      vi.stubEnv("SUPABASE_SECRET_KEY", SERVICE);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("CORE_APP_BASE_PATH", "");
      await f.setup();
      mailbox = await captureAuthMail(
        API,
        SERVICE,
        {
          key: "re_never_used",
          email: "accounts@d4.example.test",
          name: "D4 Organization",
        },
        (mail) => {
          h.sent.push(mail);
        },
      );
      ({ POST: register } =
        await import("../../../../packages/api/src/auth/registration-request"));
      ({ GET: doorwayGet, POST: doorwayPost } =
        await import("../../../../packages/api/src/auth/doorway"));
      ({ signInAccountKey: accountKey, signInClientAddress: clientKey } =
        await import("../../../../packages/api/src/auth/sign-in-answers"));
      ({ CSRF_COOKIE: csrfCookie } =
        await import("../../../../packages/api/src/auth/doorway-page"));
      ({ mailInvitationLink: mailInvitation } =
        await import("../../../../packages/api/src/auth/invitation-link"));
    });

    afterEach(() => mailbox.verify());

    afterAll(async () => {
      for (const table of [
        "account_claim_requests",
        "account_links",
        "donors",
        "parties",
      ]) {
        await f.admin.query(
          `delete from public.${table} where tenant_id = $1`,
          [f.tenantA],
        );
      }

      await f.admin.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [f.users],
      );
      await f.admin.query(
        "delete from public.profiles where id = any($1::uuid[])",
        [f.users],
      );
      await f.teardown();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    const names = () => ({
      "x-asym-role-class": role,
      "x-asym-name-tenant": "core",
    });

    const entrySite = () => `asym-entry-site=v1.${f.sites[f.tenantA]}.`;

    async function login(email: string) {
      const { rows } = await f.admin.query(
        "select id, email_confirmed_at is not null as confirmed, encrypted_password as hash from auth.users where email = $1",
        [email],
      );

      const row = z
        .looseObject({
          id: z.string(),
          confirmed: z.boolean(),
          hash: z.string().nullable(),
        })
        .optional()
        .parse(rows[0]);

      if (row && !f.users.includes(row.id)) {
        f.users.push(row.id);
      }

      return row ?? null;
    }

    async function ask(email: string) {
      const request = new Request(`${origin()}/api/auth/registration`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": visitor(),
          "x-asym-front-visitor": visitor(),
          cookie: entrySite(),
          ...names(),
        },
        body: JSON.stringify({ email }),
      });

      f.trackWindowKey(accountKey(email));
      const address = clientKey(request);

      if (address === null) {
        throw new TypeError("Registration requires a client address");
      }

      f.trackWindowKey(address);
      f.trackLeaseAccount(email);
      const answer = await inRequest(register)(request);
      expect(answer.status).toBe(200);

      while (h.tasks.length) {
        const run = h.tasks.shift();
        assert.isDefined(run);
        await run();
      }

      await login(email);
    }

    function links(email: string): Link[] {
      return h.sent
        .filter((mail) => mail.to === email)
        .map((mail) => {
          const href = /open this link: (\S+)/.exec(mail.text)?.[1];
          assert.isDefined(href);
          const url = new URL(href);

          const selector = url.pathname.split("/").pop();
          assert.isDefined(selector);

          return {
            selector,
            verifier: url.hash.replace(/^#v1\./, ""),
          };
        });
    }

    function keep(who: Browser, response: Response) {
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(";");
        assert.isDefined(pair);
        const at = pair.indexOf("=");
        const name = pair.slice(0, at).trim();
        const value = pair.slice(at + 1);

        if (
          !value ||
          /max-age=0/i.test(line) ||
          /expires=thu, 01 jan 1970/i.test(line)
        ) {
          who.cookies.delete(name);
        } else {
          who.cookies.set(name, value);
        }
      }
    }

    const route = (link: Link): Route => ({
      params: Promise.resolve({ selector: link.selector }),
    });

    async function post(
      who: Browser,
      link: Link,
      fields: Record<string, string>,
    ) {
      if (!who.cookies.has(csrfCookie)) {
        keep(
          who,
          await inRequest(doorwayGet)(
            new Request(`${origin()}${base}/auth/link/${link.selector}`, {
              headers: names(),
            }),
            route(link),
          ),
        );
      }

      h.jar = who.jar;

      const response = await inRequest(doorwayPost)(
        new Request(`${origin()}${base}/auth/link/${link.selector}`, {
          method: "POST",
          headers: {
            ...names(),
            origin: origin(),
            "sec-fetch-site": "same-origin",
            "content-type": "application/x-www-form-urlencoded",
            "x-forwarded-for": visitor(),
            "x-asym-front-visitor": visitor(),
            cookie: [...who.cookies]
              .map(([name, value]) => `${name}=${value}`)
              .join("; "),
          },
          body: new URLSearchParams({
            csrf: String(who.cookies.get(csrfCookie)),
            ...fields,
          }).toString(),
        }),
        route(link),
      );

      keep(who, response);

      return response;
    }

    const press = (who: Browser, link: Link) =>
      post(who, link, { step: "redeem", verifier: link.verifier });

    const land = (who: Browser, link: Link, password: string) =>
      post(who, link, { step: "password", password });

    async function signsIn(email: string, password: string) {
      const client = createSupabase<Database>(API, ANON, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data, error } = await client.auth.signInWithPassword({
        email,
        password,
      });

      return !error && Boolean(data.session);
    }

    const linkStatus = async (link: Link) =>
      z
        .string()
        .optional()
        .parse(
          readRows(
            (
              await f.admin.query(
                "select status from public.protected_action_links where selector = $1",
                [link.selector],
              )
            ).rows,
          )[0]?.status,
        );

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

    let lastRevoked = "";

    async function squatted(
      email: string,
      password: string,
      data: Record<string, string> = {},
    ) {
      const signUp = await createSupabase<Database>(API, ANON, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth.signUp({ email, password, options: { data } });

      expect(signUp.error).toBeNull();
      await expect(login(email)).resolves.toMatchObject({ confirmed: false });
    }

    const authCookies = (who: Browser) =>
      [...who.jar.keys()].filter((name) => /^sb-.+-auth-token/.test(name));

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

    async function invited(
      email: string,
      options: { admin?: boolean } = {},
    ): Promise<{ selector: string; link: () => Link }> {
      const selector = randomBytes(24).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");

      const digest = createHash("sha256")
        .update(
          `asym-membership-invitation:v1:${selector}:${verifier}`,
          "utf-8",
        )
        .digest();

      const { rows } = await f.admin.query(
        `insert into public.membership_invitations
           (tenant_id, email, role, staff_role, is_tenant_admin, purpose, delivery_mode,
            selector, verifier_digest, reason, expires_at)
         values ($1, $2, 'staff', 'development', $3, 'member_invite', 'email', $4, $5,
                 'n4 2b fix round', now() + interval '3 days')
         returning expires_at`,
        [f.tenantA, email, options.admin ?? false, selector, digest],
      );

      const outcome = await mailInvitation({
        tenantId: f.tenantA,
        inviterId: randomUUID(),
        email,
        role: "staff",
        invitation: {
          selector,
          verifier,
          expiresAt: z.date().parse(readRow(rows[0]).expires_at).toISOString(),
        },
        visitor: null,
        sender: {
          apiKey: "re_never_used",
          fromEmail: "accounts@d4.example.test",
          fromName: "D4 Organization",
          replyTo: null,
        },
      });

      expect(outcome).toBe("sent");
      await login(email);

      return {
        selector,
        link: () => {
          const link = links(email).at(-1);
          assert.isDefined(link);

          return link;
        },
      };
    }

    const membershipOf = async (email: string) =>
      readInteger(
        readRow(
          (
            await f.admin.query(
              `select count(*)::int as n from authz.memberships m join auth.users u on u.id = m.user_id
            where u.email = $1 and m.tenant_id = $2 and m.role = 'staff' and m.revoked_at is null`,
              [email, f.tenantA],
            )
          ).rows[0],
        ).n,
      );

    const invitationStatus = async (selector: string) =>
      readText(
        readRow(
          (
            await f.admin.query(
              "select status from public.membership_invitations where selector = $1",
              [selector],
            )
          ).rows[0],
        ).status,
      );

    it("(F1, case 1) an administrator's invitation to a squatted address: a password the provider refuses grants no membership and leaves no session, the squatter's password no longer signs in, and a stronger password joins and signs in", async () => {
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      base = "/admin";
      role = "staff";

      try {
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
      } finally {
        base = "";
        role = "donor";
        vi.stubEnv("CORE_APP_BASE_PATH", "");
      }
    });

    it("(F2, case 1) a revoked invitation's link is refused at the press, before the provider confirms anything: the squatted login stays unconfirmed and the address can still register", async () => {
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      base = "/admin";
      role = "staff";
      const email = `d4-rev-${randomUUID()}@example.test`;
      lastRevoked = email;

      try {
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
        await expect(login(email)).resolves.toMatchObject({ confirmed: false });
        await expect(membershipOf(email)).resolves.toBe(0);
      } finally {
        base = "";
        role = "donor";
        vi.stubEnv("CORE_APP_BASE_PATH", "");
      }

      const { rows } = await f.admin.query(
        "select public.admit_site_link_recipient($1, 'donor_account', 'registration', $2) as r",
        [f.sites[f.tenantA], lastRevoked],
      );

      expect(readRow(rows[0]).r).toBe(true);
    });

    async function reservationRunsOut(email: string) {
      const { rowCount } = await f.admin.query(
        `update private.link_issuance_leases set expires_at = now() - interval '1 second'
          where account_digest = encode(sha256(convert_to('login-password:' || (select id from auth.users where email = $1), 'UTF8')), 'hex')`,
        [email],
      );

      assert.equal(rowCount, 1);
    }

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

    it.each([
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
        globalThis.fetch = async (input, init) =>
          new URL(new Request(input, init).url).pathname.endsWith(
            `/rpc/${step}`,
          )
            ? Response.json({ message: "down" }, { status: 503 })
            : await provider(input, init);

        try {
          const stopped = await land(owner, link, chosen);
          expect(stopped.status).toBe(503);
          await expect(stopped.text()).resolves.toContain(
            "Try again with the same password",
          );
          expect(authCookies(owner)).toEqual([]);
        } finally {
          globalThis.fetch = provider;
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

    it("(l) AL-2671 FR-114: a login left with a password and names by an unfinished sign-up joins by an invitation with neither: the earlier password signs in neither before nor after, the chosen one does", async () => {
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      base = "/admin";
      role = "staff";

      try {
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
      } finally {
        base = "";
        role = "donor";
        vi.stubEnv("CORE_APP_BASE_PATH", "");
      }
    });

    it("(m) AL-2671: an invitation that was accepted before its answer was lost takes the same form again: only the password chosen then signs in, nothing is accepted twice, and a membership ended since stays ended", async () => {
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      base = "/admin";
      role = "staff";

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

      try {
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
      } finally {
        base = "";
        role = "donor";
        vi.stubEnv("CORE_APP_BASE_PATH", "");
      }
    });
  },
);
