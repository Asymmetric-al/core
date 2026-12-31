import "next/dist/server/node-environment-baseline";
import { randomInt, randomUUID } from "node:crypto";

import { loginMailbox } from "@asym/auth/login-mailbox";
import type { Database } from "@asym/database/types";
import { createClient as createSupabase } from "@supabase/supabase-js";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { POST as doorwayPost } from "../../../../packages/api/src/auth/doorway";
import { POST as changePost } from "../../../../packages/api/src/auth/email-change-request";
import { readOrganizationName } from "../../../../packages/api/src/auth/organization-name";
import { POST as claimPost } from "../../../../packages/api/src/auth/account-claim-request";
import { POST as passwordPost } from "../../../../packages/api/src/auth/password";
import { POST as registrationPost } from "../../../../packages/api/src/auth/registration-request";
import { POST as mailRoute } from "../../../../packages/api/src/auth/sign-in-link-request";
import { createClient } from "../../../../packages/database/supabase/server";
import { createVisits, isSignedIn } from "../../auth/sign-in-visit";
import type { Browser, Mailed, Place } from "../../auth/sign-in-visit";

const settings = vi.hoisted(() => {
  const api = process.env.N4_SIGN_IN_IT_URL ?? "";
  const anon = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
  const service = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", api);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", anon);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", anon);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", service);
  vi.stubEnv("SUPABASE_SECRET_KEY", service);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "sign-in-stack-fixture");

  return {
    api,
    anon,
    service,
    database: process.env.N4_SIGN_IN_IT_DATABASE_URL ?? "",
  };
});

const REQUIRED =
  process.env.N4_SIGN_IN_IT_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

const READY = Object.values(settings).every(Boolean);

test.runIf(REQUIRED && !READY)(
  "the local-supabase job supplies N4_SIGN_IN_IT_* (fails, never skips)",
  () => expect(READY).toBe(true),
);

const ZONE = "donor.asymmetric.al";
const PROVIDER_KEY = "re_never_used";
const VISITOR_PLACES = 30;
const WAYS = ["link", "code"] as const;

type Way = (typeof WAYS)[number];

interface Organization {
  id: string;
  name: string;
  host: string;
}

interface Guest {
  email: string;
  browser: Browser;
  mail: Mailed;
}

const mailSchema = z.object({ to: z.tuple([z.string()]), text: z.string() });
const idRows = z.array(z.object({ id: z.string() }));
const visitor = () => `198.18.${randomInt(0, 256)}.${randomInt(1, 255)}`;
const mailbox = (word: string) => `si-${word}-${randomUUID()}@example.test`;
const phrase = () => `sign-in ${randomUUID()}`;

describe.skipIf(!READY)(
  "AL-2671 FR-59, FR-87: a donor signs in by a mail at their organization's address, against the installed auth server (local stack)",
  () => {
    const db = new Client({
      connectionString: settings.database.replace(
        "postgresql://postgres:",
        "postgresql://supabase_admin:",
      ),
    });

    const organizations: Organization[] = [];
    const mails = new Map<string, string[]>();
    const places = new Map<string, number>();
    const answersToLose: string[] = [];
    let zoneBefore: { host: string; account_zone: string | null } | undefined;
    let A: Organization;
    let B: Organization;

    const send = globalThis.fetch;

    async function transport(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const request = new Request(input, init);
      const { origin, pathname } = new URL(request.url);

      if (origin === "https://api.resend.com") {
        assert.equal(pathname, "/emails");
        const mail = mailSchema.parse(await request.json());
        const [to] = mail.to;
        mails.set(to, [...(mails.get(to) ?? []), mail.text]);

        return Response.json({ id: randomUUID() });
      }

      assert.equal(origin, new URL(settings.api).origin);

      if (pathname === "/auth/v1/verify") {
        const from = request.headers.get("sb-forwarded-for") ?? "";
        const taken = places.get(from) ?? 0;

        if (taken >= VISITOR_PLACES) {
          return Response.json(
            { code: 429, error_code: "over_request_rate_limit" },
            { status: 429 },
          );
        }

        places.set(from, taken + 1);
      }

      const answer = await send(request);

      if (answersToLose[0] === pathname) {
        answersToLose.shift();
        await answer.arrayBuffer();
        throw new TypeError("The answer was lost");
      }

      return answer;
    }

    const organizationOf = (id: string) => {
      const found = organizations.find((one) => one.id === id);
      assert.isDefined(found);

      return found;
    };

    const visits = createVisits({
      home: "",
      hostOf: (id) => organizationOf(id).host,
      mailRoute,
      mailTo: (email) => mails.get(email)?.at(-1) ?? "",
    });

    async function organization(word: string): Promise<Organization> {
      const id = randomUUID();
      const label = `si-${word}-${id.slice(0, 8)}`;
      const name = `Sign-in ${word}`;
      await db.query(
        "insert into public.tenants (id, name, slug) values ($1, $2, $3)",
        [id, name, label],
      );
      await db.query(
        `insert into public.tenant_email_settings
           (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted)
         values ($1, true, true, $2, $3, $4)
         on conflict (tenant_id) do update
           set is_connected = true, domain_authenticated = true, default_from_email = excluded.default_from_email,
               default_from_name = excluded.default_from_name, resend_api_key_encrypted = excluded.resend_api_key_encrypted`,
        [
          id,
          "accounts@sign-in.example.test",
          name,
          encryptResendApiKey(PROVIDER_KEY),
        ],
      );
      const made = { id, name, host: `${label}.${ZONE}` };
      organizations.push(made);

      return made;
    }

    async function givingRecord(at: Organization, email: string) {
      await db.query("begin");
      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id', $1, true)",
        [at.id],
      );

      const { rows } = await db.query(
        `select private.insert_giver_donor($1::uuid,
           public.donor_party_for_insert($1::uuid, null, 'A giver', $2), 'A giver', $2, null) as id`,
        [at.id, email],
      );

      await db.query("commit");

      return idRows.parse(rows)[0]?.id;
    }

    async function loginOf(email: string, at: Organization) {
      const { rows } = await db.query(
        `select u.id, u.email, u.email_confirmed_at is not null as confirmed, u.encrypted_password as password,
                (select count(*)::int from auth.sessions s where s.user_id = u.id) as sessions
           from private.donor_logins d join auth.users u on u.id = d.user_id
          where d.tenant_id = $2 and d.mailbox = $1`,
        [email, at.id],
      );

      return z
        .array(
          z.object({
            id: z.string(),
            email: z.string(),
            confirmed: z.boolean(),
            password: z.string().nullable(),
            sessions: z.number(),
          }),
        )
        .parse(rows)[0];
    }

    async function sessionsOf(userId: string) {
      const { rowCount } = await db.query(
        "select 1 from auth.sessions where user_id = $1",
        [userId],
      );

      return rowCount;
    }

    async function donorsOf(email: string, at: Organization) {
      const { rows } = await db.query(
        `select d.id
           from public.account_links al
           join private.donor_logins l on l.tenant_id = al.tenant_id and l.user_id = al.user_id
           join public.donors d on d.tenant_id = al.tenant_id and d.party_id = al.party_id
           join authz.memberships m on m.tenant_id = al.tenant_id and m.user_id = al.user_id
                and m.role = 'donor' and m.is_active
          where l.mailbox = $1 and al.tenant_id = $2`,
        [email, at.id],
      );

      return idRows.parse(rows).map(({ id }) => id);
    }

    const provider = () =>
      createSupabase<Database>(settings.api, settings.anon, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

    async function signUpElsewhere(email: string, password: string) {
      const { error } = await provider().auth.signUp({
        email,
        password,
        options: { data: { full_name: "Somebody Else" } },
      });

      assert.isNull(error);
    }

    async function confirmedLogin(email: string, password: string) {
      const { data, error } = await createSupabase<Database>(
        settings.api,
        settings.service,
        { auth: { persistSession: false, autoRefreshToken: false } },
      ).auth.admin.createUser({ email, password, email_confirm: true });

      assert.isNull(error);
      assert.isNotNull(data.user);

      return data.user.id;
    }

    async function passwordWorks(email: string, password: string) {
      const { data } = await provider().auth.signInWithPassword({
        email,
        password,
      });

      return data.session !== null;
    }

    const askAt = (
      at: Organization,
      email: string,
      browser: Browser,
      next?: string,
    ) =>
      visits.askForMail(email, {
        tenant: at.id,
        browser,
        next,
        visitor: visitor(),
      });

    async function mailWindow() {
      const { rows } = await db.query(
        "select date_bin('15 minutes', now(), timestamptz '2000-01-01 00:00:00+00') as start",
      );

      return z.object({ start: z.date() }).parse(rows[0]).start.getTime();
    }

    async function askInTwoTabs(wanted: string) {
      const email = mailbox("two-tabs");
      await givingRecord(A, email);
      const browser: Browser = new Map();
      const start = await mailWindow();
      await askAt(A, email, browser);
      await askAt(A, email, browser);
      const mail = await askAt(A, email, browser, wanted);
      expect(mails.get(email)).toHaveLength(3);
      await askAt(A, email, browser, "/auth/monthly-gifts");

      return {
        browser,
        email,
        mail,
        oneWindow: start === (await mailWindow()),
      };
    }

    async function present(way: Way, mail: Mailed, place: Place) {
      if (way === "link") {
        const answer = await visits.pressLink(mail, place);

        return {
          status: answer.status,
          to: answer.headers.get("location"),
          words: await answer.text(),
        };
      }

      const answer = await visits.enterCode(mail.code, place);

      const body = z
        .object({ to: z.string().optional(), code: z.string().optional() })
        .parse(await answer.json());

      return {
        status: answer.status,
        to: body.to ?? null,
        words: body.code ?? "",
      };
    }

    async function personIn(browser: Browser, at: Organization) {
      const headers = new Headers({
        host: at.host,
        cookie: [...browser].map((pair) => pair.join("=")).join("; "),
      });

      const answer = await visits.inRequest(
        new Request(`https://${at.host}/`, { headers }),
        async () => {
          const client = await createClient(null);
          const { data } = await client.auth.getUser();

          return Response.json(
            data.user ? await loginMailbox(client, data.user) : null,
          );
        },
      );

      return z
        .string()
        .nullable()
        .parse(await answer.json());
    }

    async function signIn(
      way: Way,
      at: Organization,
      email: string,
      next?: string,
    ) {
      const browser: Browser = new Map();
      const mail = await askAt(at, email, browser, next);

      const answer = await present(way, mail, {
        tenant: at.id,
        browser,
        visitor: visitor(),
      });

      return { ...answer, browser, mail };
    }

    const arrived = (way: Way) => (way === "link" ? 303 : 200);

    async function choosePassword(
      at: Organization,
      browser: Browser,
      newPassword: string,
      currentPassword?: string,
    ) {
      const answer = await visits.sendJson(
        "/api/auth/password",
        { newPassword, currentPassword },
        passwordPost,
        { tenant: at.id, browser, visitor: visitor() },
      );

      return answer.status;
    }

    async function passwordAnswer(
      at: Organization,
      email: string,
      password: string,
    ) {
      const browser: Browser = new Map();

      const answer = await visits.enterPassword(email, password, {
        tenant: at.id,
        browser,
        visitor: visitor(),
      });

      return { status: answer.status, words: await answer.text(), browser };
    }

    const entersWith = async (
      at: Organization,
      email: string,
      password: string,
    ) => (await passwordAnswer(at, email, password)).status === 200;

    async function donorWithPassword(at: Organization, email: string) {
      await givingRecord(at, email);
      const { browser } = await signIn("code", at, email);
      const password = phrase();
      assert.equal(await choosePassword(at, browser, password), 200);

      return { browser, password };
    }

    async function reservationsOf(email: string) {
      const { rows } = await db.query(
        "select tenant_id as id from private.donor_logins where mailbox = $1 order by tenant_id",
        [email],
      );

      return idRows.parse(rows).map(({ id }) => id);
    }

    beforeAll(async () => {
      vi.stubGlobal("fetch", transport);
      await db.connect();

      const { rows } = await db.query(
        "select host, account_zone from private.core_surface_hosts where surface = 'donor_account'",
      );

      zoneBefore = z
        .array(
          z.object({ host: z.string(), account_zone: z.string().nullable() }),
        )
        .parse(rows)[0];
      await db.query(
        `insert into private.core_surface_hosts (surface, host, account_zone) values ('donor_account', 'give.asymmetric.al', $1)
         on conflict (surface) do update set account_zone = excluded.account_zone`,
        [ZONE],
      );
      A = await organization("first");
      B = await organization("second");
    });

    afterEach(() => visits.settle());

    afterAll(async () => {
      await (zoneBefore
        ? db.query(
            "update private.core_surface_hosts set host = $1, account_zone = $2 where surface = 'donor_account'",
            [zoneBefore.host, zoneBefore.account_zone],
          )
        : db.query(
            "delete from private.core_surface_hosts where surface = 'donor_account'",
          ));
      await db.end();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    it("names the organization the mail and the pages speak for", async () => {
      await expect(readOrganizationName(A.id)).resolves.toBe(A.name);
    });

    it.each(["staff", "missionary"])(
      "gives a %s person without a donor account here the answer for a wrong password",
      async (role) => {
        const email = mailbox(role);
        const password = phrase();
        const userId = await confirmedLogin(email, password);
        await db.query(
          `insert into authz.memberships (user_id, tenant_id, role, staff_role)
           values ($1, $2, $3::authz.membership_role,
                   case when $3 = 'staff' then 'development'::authz.staff_role end)`,
          [userId, A.id, role],
        );

        const enter = async (typed: string) => {
          const browser: Browser = new Map();

          const answer = await visits.enterPassword(email, typed, {
            tenant: A.id,
            browser,
            visitor: visitor(),
          });

          return {
            status: answer.status,
            body: await answer.text(),
            cookies: browser.size,
          };
        };

        const right = await enter(password);
        expect(right).toEqual(await enter(phrase()));
        expect(right).toMatchObject({ status: 401, cookies: 0 });
        await visits.settle();
        await expect(sessionsOf(userId)).resolves.toBe(0);

        await givingRecord(A, email);
        await signIn("code", A, email);
        const donor = await loginOf(email, A);
        expect(donor?.id).not.toBe(userId);
        await expect(enter(password)).resolves.toEqual(right);
        await visits.settle();
        await expect(sessionsOf(userId)).resolves.toBe(0);
      },
    );

    it("opens no link while the organization's name cannot be read, and takes the same link afterwards", async () => {
      const place = await organization("unnamed");
      const email = mailbox("unnamed");
      const browser: Browser = new Map();
      const mail = await askAt(place, email, browser);
      const at = { tenant: place.id, browser, visitor: visitor() };

      const rename = (name: string) =>
        db.query(
          `with sender as (
             update public.tenant_email_settings set default_from_name = nullif($2, '') where tenant_id = $1
           )
           update public.tenants set name = $2 where id = $1`,
          [place.id, name],
        );

      await rename("");
      const opened = await visits.openLink(mail, at);
      expect(opened.status).toBe(503);
      const words = await opened.text();
      expect(words).not.toContain(place.name);
      expect(words).not.toMatch(/\bcore\b|asymmetric/i);
      expect((await visits.pressLink(mail, at)).status).toBe(503);
      expect(isSignedIn(browser)).toBe(false);
      await expect(loginOf(email, place)).resolves.toBeUndefined();

      await rename(place.name);
      expect((await visits.pressLink(mail, at)).status).toBe(303);
      await expect(personIn(browser, place)).resolves.toBe(email);
    });

    describe.each(WAYS)("by the %s of the mail", (way) => {
      it("signs a person nobody knew in once, on a confirmed login, and joins the giving record of that address here alone", async () => {
        const email = mailbox("new");
        const donor = await givingRecord(A, email);
        await givingRecord(B, email);
        const visit = await signIn(way, A, email);

        expect(visit.status).toBe(arrived(way));
        expect(visit.to).toMatch(/\/donor-dashboard$/);
        await expect(personIn(visit.browser, A)).resolves.toBe(email);
        await expect(loginOf(email, A)).resolves.toMatchObject({
          confirmed: true,
          sessions: 1,
        });
        await expect(donorsOf(email, A)).resolves.toEqual([donor]);
        await expect(donorsOf(email, B)).resolves.toEqual([]);

        for (const again of WAYS) {
          const second: Browser = new Map(
            [...visit.browser].filter(([name]) => !name.includes("session")),
          );

          const answer = await present(again, visit.mail, {
            tenant: A.id,
            browser: second,
          });

          expect(answer.status).toBe(again === "link" ? 410 : 401);
          expect(isSignedIn(second)).toBe(false);
        }
      });

      it("signs a person with an account here in again and leaves their record as it is", async () => {
        const email = mailbox("here");
        const donor = await givingRecord(A, email);
        await signIn(way, A, email);
        const before = await loginOf(email, A);
        const { status, to, browser } = await signIn(way, A, email);

        expect(status).toBe(arrived(way));
        expect(to).toMatch(/\/donor-dashboard$/);
        await expect(personIn(browser, A)).resolves.toBe(email);
        await expect(donorsOf(email, A)).resolves.toEqual([donor]);
        await expect(loginOf(email, A)).resolves.toMatchObject({
          id: before?.id,
          password: before?.password,
        });
      });

      it("opens a login of its own here for a person who has one elsewhere, whose password opens nothing here", async () => {
        const email = mailbox("elsewhere");
        const there = await givingRecord(B, email);
        const elsewhere = await signIn(way, B, email);
        const password = phrase();
        await expect(
          choosePassword(B, elsewhere.browser, password),
        ).resolves.toBe(200);
        const here = await givingRecord(A, email);
        await expect(entersWith(A, email, password)).resolves.toBe(false);
        expect((await signIn(way, A, email)).status).toBe(arrived(way));
        await expect(donorsOf(email, A)).resolves.toEqual([here]);
        await expect(donorsOf(email, B)).resolves.toEqual([there]);
        await expect(entersWith(A, email, password)).resolves.toBe(false);
        await expect(entersWith(B, email, password)).resolves.toBe(true);

        const [own, other] = [await loginOf(email, A), await loginOf(email, B)];
        expect(own?.id).not.toBe(other?.id);
        expect(own?.email).toMatch(/^[0-9a-f]{32}@donor-login\.invalid$/);
      });

      it("opens a login beside a sign-up nobody confirmed, without that sign-up's password and name", async () => {
        const email = mailbox("unfinished");
        const earlier = phrase();
        await signUpElsewhere(email, earlier);
        await givingRecord(A, email);
        const { status, browser } = await signIn(way, A, email);

        expect(status).toBe(arrived(way));
        await expect(personIn(browser, A)).resolves.toBe(email);
        await expect(entersWith(A, email, earlier)).resolves.toBe(false);
        await expect(passwordWorks(email, earlier)).resolves.toBe(false);

        const { rows } = await db.query(
          "select p.full_name, u.raw_user_meta_data ->> 'full_name' as given from public.profiles p join auth.users u on u.id = p.user_id join private.donor_logins l on l.user_id = u.id where l.mailbox = $1 and l.tenant_id = $2",
          [email, A.id],
        );

        expect(rows).toEqual([{ full_name: null, given: null }]);
      });

      it("refuses a platform operator and opens no session", async () => {
        const email = mailbox("operator");
        const operator = await confirmedLogin(email, phrase());
        await db.query(
          "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acceptance', 'Sign-in fixture')",
          [operator],
        );
        const { status, browser } = await signIn(way, A, email);

        expect(status).toBe(way === "link" ? 410 : 401);
        expect(isSignedIn(browser)).toBe(false);
        await expect(reservationsOf(email)).resolves.toEqual([]);
      });

      it("tells a person without a giving record so, and keeps them signed in", async () => {
        const email = mailbox("no-record");
        const { to, browser } = await signIn(way, A, email);

        expect(to).toMatch(/\/no-access$/);
        await expect(personIn(browser, A)).resolves.toBe(email);
      });

      it.each([
        ["a login nobody confirmed", signUpElsewhere, false],
        ["a confirmed login", confirmedLogin, true],
      ] as const)(
        "finishes with a new mail after the auth server's answer was lost for %s, and leaves one session nobody holds",
        async (_which, addLogin, keepsPassword) => {
          const email = mailbox("lost");
          const earlier = phrase();
          await addLogin(email, earlier);
          const donor = await givingRecord(A, email);
          answersToLose.push("/auth/v1/verify");
          const first = await signIn(way, A, email);

          expect(answersToLose).toEqual([]);
          expect(first.status).toBe(503);
          expect(isSignedIn(first.browser)).toBe(false);
          await expect(loginOf(email, A)).resolves.toMatchObject({
            confirmed: true,
            sessions: 1,
          });

          const second = await signIn(way, A, email);
          expect(second.status).toBe(arrived(way));
          await expect(personIn(second.browser, A)).resolves.toBe(email);
          await expect(donorsOf(email, A)).resolves.toEqual([donor]);
          await expect(loginOf(email, A)).resolves.toMatchObject({
            sessions: 2,
          });
          await expect(passwordWorks(email, earlier)).resolves.toBe(
            keepsPassword,
          );
        },
      );

      it("keeps the request of this browser when the answer to a recorded sign-in was lost, and finishes with a new mail", async () => {
        const email = mailbox("unfinished");
        await givingRecord(A, email);
        answersToLose.push("/rest/v1/rpc/bind_sign_in");
        const { status, browser, mail } = await signIn(way, A, email);
        const place = { tenant: A.id, browser, visitor: visitor() };

        expect(answersToLose).toEqual([]);
        expect(status).toBe(503);
        expect(isSignedIn(browser)).toBe(false);
        expect(browser.has("__Host-sign-in")).toBe(true);
        await expect(loginOf(email, A)).resolves.toMatchObject({ sessions: 0 });
        expect((await present(way, mail, place)).status).toBe(
          way === "link" ? 410 : 401,
        );

        const next = await askAt(A, email, browser);
        expect((await present(way, next, place)).status).toBe(arrived(way));
      });

      it("keeps the emailed destination when a fourth request in one 15-minute window sends no mail", async () => {
        const wanted = "/donor-dashboard/history";
        const first = await askInTwoTabs(wanted);

        const { browser, email, mail, oneWindow } = first.oneWindow
          ? first
          : await askInTwoTabs(wanted);

        expect(oneWindow, "both attempts crossed a mail window").toBe(true);
        expect(mails.get(email)).toHaveLength(3);

        const { status, to } = await present(way, mail, {
          tenant: A.id,
          browser,
          visitor: visitor(),
        });

        expect(status).toBe(arrived(way));
        expect(to).toMatch(new RegExp(`${wanted}$`));
      });

      it("adds the giving history once when a claim mail is opened again after signing in, and says it is there", async () => {
        const place = await organization(`claims-${way}`);
        const email = mailbox("claim-again");
        const at = { tenant: place.id, visitor: visitor() };
        await db.query(
          "insert into public.sites (tenant_id, name, is_default) values ($1, 'Site', true)",
          [place.id],
        );
        const { browser: first } = await signIn(way, place, email);
        const donor = await givingRecord(place, email);

        const asked = await visits.sendJson("/api/auth/claim", {}, claimPost, {
          ...at,
          browser: first,
        });

        expect(asked.status).toBe(200);
        await visits.settle();
        const claimMail = visits.linkIn(mails.get(email)?.at(-1) ?? "");
        const browser: Browser = new Map();

        const signedOut = await visits.pressLink(claimMail, { ...at, browser });
        expect(signedOut.status).toBe(401);
        await expect(signedOut.text()).resolves.toContain('href="/login"');
        await expect(donorsOf(email, place)).resolves.toEqual([]);

        const mail = await askAt(place, email, browser);
        expect((await present(way, mail, { ...at, browser })).status).toBe(
          arrived(way),
        );
        await expect(donorsOf(email, place)).resolves.toEqual([donor]);

        const again = await visits.pressLink(claimMail, { ...at, browser });
        expect(again.status).toBe(200);
        const words = await again.text();
        expect(words).toContain(
          "<h1>A record of your giving is already on your account</h1>",
        );
        expect(words).toContain(
          'href="/donor-dashboard">Go to your giving</a>',
        );
        expect(words).not.toContain('value="claim"');
        await expect(donorsOf(email, place)).resolves.toEqual([donor]);
        await expect(personIn(browser, place)).resolves.toBe(email);
      });

      it("mails an address typed in full-width letters once, in its ordinary form", async () => {
        const email = mailbox("full-width");
        await givingRecord(A, email);
        const browser: Browser = new Map();
        const place = { tenant: A.id, browser, visitor: visitor() };

        const typed = email.replaceAll(/[!-~]/g, (letter) =>
          String.fromCodePoint((letter.codePointAt(0) ?? 0) + 0xfe_e0),
        );

        await visits.askMail(typed, place);
        const mail = await visits.readMail(email);
        expect(mails.get(email)).toHaveLength(1);
        expect(mails.has(typed)).toBe(false);
        expect((await present(way, mail, place)).status).toBe(arrived(way));
        await expect(personIn(browser, A)).resolves.toBe(email);
      });

      it("still signs a donor of a suspended organization in", async () => {
        const closed = await organization(`closed-${way}`);
        const email = mailbox("suspended");
        const donor = await givingRecord(closed, email);
        await signIn(way, closed, email);
        await db.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [closed.id],
        );
        const { status, browser } = await signIn(way, closed, email);

        expect(status).toBe(arrived(way));
        await expect(personIn(browser, closed)).resolves.toBe(email);
        await expect(donorsOf(email, closed)).resolves.toEqual([donor]);
      });

      it("lets a password be set once without the old one, which then signs in here", async () => {
        const email = mailbox("password");
        await givingRecord(A, email);
        const { browser } = await signIn(way, A, email);
        const place = { tenant: A.id, browser, visitor: visitor() };

        const choose = (newPassword: string) =>
          visits.sendJson(
            "/api/auth/password",
            { newPassword },
            passwordPost,
            place,
          );

        const chosen = phrase();
        expect((await choose(chosen)).status).toBe(200);

        const second = await choose(phrase());
        expect(second.status).toBe(403);
        await expect(second.json()).resolves.toMatchObject({
          code: "CURRENT_PASSWORD_REQUIRED",
        });

        const later: Browser = new Map();

        const answer = await visits.enterPassword(email, chosen, {
          tenant: A.id,
          browser: later,
          visitor: visitor(),
        });

        expect(answer.status).toBe(200);
        await expect(personIn(later, A)).resolves.toBe(email);
      });

      it("lets thirty people at one internet address in at the same moment, asks the others to wait, and takes their mail a little later", async () => {
        const hall = visitor();
        const people: Guest[] = [];

        for (let person = 0; person < VISITOR_PLACES + 4; person += 1) {
          const email = mailbox("hall");
          const browser: Browser = new Map();
          await givingRecord(A, email);
          people.push({
            email,
            browser,
            mail: await askAt(A, email, browser),
          });
        }

        const enter = async (person: Guest) => ({
          ...person,
          answer: await present(way, person.mail, {
            tenant: A.id,
            browser: person.browser,
            visitor: hall,
          }),
        });

        const entered = await Promise.all(people.map(enter));

        const waiting = entered.filter(
          ({ answer }) => answer.status !== arrived(way),
        );

        expect(waiting).toHaveLength(4);

        for (const { answer, browser } of waiting) {
          expect(answer.status).toBe(503);
          expect(answer.words).toContain(
            way === "code" ? "SIGN_IN_BUSY" : "Many people",
          );
          expect(isSignedIn(browser)).toBe(false);
        }

        places.set(hall, 0);

        for (const person of waiting) {
          const { answer } = await enter(person);
          expect(answer.status).toBe(arrived(way));
          await expect(personIn(person.browser, A)).resolves.toBe(person.email);
        }
      }, 120_000);
    });

    it("finishes an interrupted registration only at the chosen organization after losing the response", async () => {
      const email = mailbox("interrupted");
      const other = await donorWithPassword(B, email);
      const before = await loginOf(email, B);
      assert.isDefined(before);
      const donor = await givingRecord(A, email);
      assert.isDefined(donor);

      await db.query(
        "insert into public.sites (tenant_id, name, is_default) values ($1, 'Website', true) on conflict do nothing",
        [A.id],
      );

      const browser: Browser = new Map();
      const place = { tenant: A.id, browser, visitor: visitor() };
      const sent = mails.get(email)?.length ?? 0;

      const register = await visits.sendJson(
        "/api/auth/registration",
        { email },
        registrationPost,
        place,
      );

      expect(register.status).toBe(200);
      await visits.settle();
      expect(mails.get(email)).toHaveLength(sent + 1);
      const link = visits.linkIn(mails.get(email)?.at(-1) ?? "");
      const pressed = await visits.pressLink(link, place);
      expect(pressed.status).toBe(200);
      const original = new Map(browser);
      const unused = phrase();
      let requests = 0;
      const deliver = globalThis.fetch;

      try {
        globalThis.fetch = async (input, init) => {
          const request = new Request(input, init);

          if (
            new URL(request.url).pathname.endsWith(
              "/rpc/stash_protected_landing_session",
            )
          ) {
            requests += 1;

            return Response.json({ message: "not stored" }, { status: 503 });
          }

          return await deliver(request);
        };

        const stopped = await visits.submitStep(
          link.selector,
          { step: "password", password: unused },
          place,
        );

        expect(stopped.status).toBe(503);
      } finally {
        globalThis.fetch = deliver;
      }

      expect(requests).toBe(6);
      expect(isSignedIn(browser)).toBe(false);
      await expect(donorsOf(email, A)).resolves.toEqual([]);
      const pending = await loginOf(email, A);
      assert.isDefined(pending);
      expect(pending.confirmed).toBe(true);
      expect(pending.id).not.toBe(before.id);
      const chosen = phrase();

      const finished = await visits.submitStep(
        link.selector,
        { step: "password", password: chosen },
        { ...place, browser: original },
      );

      expect(finished.status).toBe(303);
      await expect(personIn(original, A)).resolves.toBe(email);
      await expect(donorsOf(email, A)).resolves.toEqual([donor]);
      await expect(loginOf(email, B)).resolves.toEqual(before);
      await expect(personIn(other.browser, B)).resolves.toBe(email);
      await expect(entersWith(A, email, unused)).resolves.toBe(false);
      await expect(entersWith(A, email, chosen)).resolves.toBe(true);
      await expect(entersWith(B, email, chosen)).resolves.toBe(false);
      await expect(entersWith(B, email, other.password)).resolves.toBe(true);
      expect(mails.get(email)).toHaveLength(sent + 1);
    });

    it("keeps password, sessions and later password of one organization's login away from the other's", async () => {
      const email = mailbox("two");
      const here = await donorWithPassword(A, email);
      const there = await donorWithPassword(B, email);
      expect(here.password).not.toBe(there.password);
      await expect(entersWith(A, email, there.password)).resolves.toBe(false);
      await expect(entersWith(B, email, here.password)).resolves.toBe(false);
      const before = await loginOf(email, B);
      const later = phrase();
      await expect(
        choosePassword(A, here.browser, later, here.password),
      ).resolves.toBe(200);
      await expect(entersWith(A, email, here.password)).resolves.toBe(false);
      await expect(entersWith(A, email, later)).resolves.toBe(true);
      await expect(loginOf(email, B)).resolves.toEqual(before);
      await expect(personIn(there.browser, B)).resolves.toBe(email);
    });

    it("ends the other sessions of one organization's login when its address is changed, and none of the other's", async () => {
      const email = mailbox("moves");
      const next = mailbox("moved");
      const here = await donorWithPassword(A, email);
      const there = await donorWithPassword(B, email);
      const otherDevice = await passwordAnswer(A, email, here.password);
      const place = { tenant: A.id, browser: here.browser, visitor: visitor() };

      const asked = await visits.sendJson(
        "/api/auth/email-change",
        { currentPassword: here.password, newEmail: next },
        changePost,
        place,
      );

      expect(asked.status).toBe(200);
      await visits.settle();

      const confirmLink = async (to: string) => {
        const link = /\/auth\/link\/([\w-]+)#v1\.([\w-]+)/.exec(
          mails.get(to)?.at(-1) ?? "",
        );

        assert.isNotNull(link);
        const [, selector = "", verifier = ""] = link;
        const pressed = await visits.pressLink({ selector, verifier }, place);
        const csrf = /name="csrf" value="([^"]+)"/.exec(await pressed.text());

        return await visits.send(
          `/auth/link/${selector}`,
          {
            body: new URLSearchParams({
              step: "confirm",
              csrf: csrf?.[1] ?? "",
            }).toString(),
            type: "application/x-www-form-urlencoded",
          },
          (request) =>
            doorwayPost(request, { params: Promise.resolve({ selector }) }),
          place,
        );
      };

      expect((await confirmLink(email)).status).toBe(200);
      await expect(personIn(otherDevice.browser, A)).resolves.toBe(email);
      const finished = await confirmLink(next);
      await expect(finished.text()).resolves.toContain(
        `From now on, sign in with ${next}. Your other devices were signed out.`,
      );
      await expect(personIn(otherDevice.browser, A)).resolves.toBeNull();
      await expect(personIn(here.browser, A)).resolves.toBe(next);
      await expect(personIn(there.browser, B)).resolves.toBe(email);
    });

    it("answers a mailbox with a login at another organization as one nobody knows", async () => {
      const known = mailbox("known-elsewhere");
      const { password } = await donorWithPassword(B, known);

      const [elsewhere, nobody] = [
        await passwordAnswer(A, known, password),
        await passwordAnswer(A, mailbox("nobody"), password),
      ];

      expect(elsewhere.status).toBe(401);
      expect(elsewhere).toEqual(nobody);
    });

    async function endAccount(
      own: { id: string },
      email: string,
      markDeleted: () => Promise<{ error: Error | null }>,
    ) {
      const refused = await markDeleted();
      expect(refused.error?.message).toBe("Error soft deleting user");
      await expect(loginOf(email, A)).resolves.toEqual(own);
      await expect(reservationsOf(email)).resolves.toHaveLength(2);
      expect((await signIn("code", A, email)).status).toBe(200);
      await db.query("DELETE FROM public.account_links WHERE user_id = $1", [
        own.id,
      ]);
      await db.query(
        "UPDATE authz.memberships SET is_active = false WHERE user_id = $1",
        [own.id],
      );
    }

    it.each([
      ["kept as a deleted login, once its donor account is ended", true],
      ["removed, having no giving record", false],
    ])(
      "forgets the mailbox when the auth server says the login is %s, and the mailbox can begin again",
      async (_end, soft) => {
        const email = mailbox("deleted");

        if (soft) {
          await givingRecord(A, email);
        }

        await signIn("code", A, email);
        const { password } = await donorWithPassword(B, email);
        const own = await loginOf(email, A);
        assert.isDefined(own);

        const { admin } = createSupabase<Database>(
          settings.api,
          settings.service,
          { auth: { persistSession: false, autoRefreshToken: false } },
        ).auth;

        if (soft) {
          await endAccount(own, email, () => admin.deleteUser(own.id, true));
        }

        const { error } = await admin.deleteUser(own.id, soft);
        expect(error).toBeNull();
        await expect(reservationsOf(email)).resolves.toEqual([B.id]);
        await expect(entersWith(B, email, password)).resolves.toBe(true);

        expect((await signIn("code", A, email)).status).toBe(200);
        const again = await loginOf(email, A);
        expect(again?.id).not.toBe(own.id);
        expect(again?.email).not.toBe(own.email);
      },
    );
  },
);
