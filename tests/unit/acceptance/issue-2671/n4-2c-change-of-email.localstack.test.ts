import { z } from "zod";
import { readOptionalColumn } from "../../../fixtures/pg-results";
import { readInteger, readRow } from "../issue-2681/postgres-result";
import { randomBytes, randomInt, randomUUID } from "node:crypto";

import { createClient as createSupabase } from "@supabase/supabase-js";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { protectedLinkFixtures } from "./protected-links-fixtures";

import type * as AuthLinks from "../../../../packages/api/src/auth/auth-links";
import type * as Doorway from "../../../../packages/api/src/auth/doorway";
import type * as ServerClient from "@asym/database/supabase/server";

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

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  tasks: [] as (() => Promise<void> | void)[],
  sent: [] as { to: string; subject: string; text: string }[],
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => Array.from(h.jar, ([name, value]) => ({ name, value })),
    get: (name: string) => {
      const value = h.jar.get(name);

      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (!value || options?.maxAge === 0) {
        h.jar.delete(name);
      } else {
        h.jar.set(name, value);
      }
    },
  }),
  headers: async () => new Headers(),
}));

vi.mock("next/server", async (importActual) => ({
  ...(await importActual<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    h.tasks.push(task);
  },
}));

vi.mock(
  "../../../../packages/api/src/auth/auth-mail",
  async (importActual) => ({
    ...(await importActual<
      typeof import("../../../../packages/api/src/auth/auth-mail")
    >()),
    readAuthSender: async () => ({
      apiKey: "re_never_used",
      fromEmail: "accounts@d3.example.test",
      fromName: "D3 Organization",
      replyTo: null,
    }),
  }),
);

vi.mock(
  "../../../../packages/api/src/identity/auth-mail-store",
  async (importActual) => ({
    ...(await importActual<
      typeof import("../../../../packages/api/src/identity/auth-mail-store")
    >()),
    deliverAuthMail: async (
      request: { recipient: { email: string } },
      mail: { subject: string; text: string },
    ) => {
      h.sent.push({
        to: request.recipient.email,
        subject: mail.subject,
        text: mail.text,
      });

      return { status: "sent", called: true };
    },
  }),
);

type Route = { params: Promise<{ selector: string }> };

type Handler = (request: Request, route?: Route) => Promise<Response>;

type Link = { selector: string; verifier: string };

type Browser = { cookies: Map<string, string>; jar: Map<string, string> };

const phrase = () => `d3 ${randomBytes(12).toString("base64url")} phrase`;
const visitor = () => `198.18.${randomInt(0, 256)}.${randomInt(1, 255)}`;
const browser = (): Browser => ({ cookies: new Map(), jar: new Map() });
const address = (tag: string) => `d3-${tag}-${randomUUID()}@example.test`;

describe.skipIf(!READY)(
  "AL-2671 N4 2c: a registration link ends with a confirmed login, and a login's address changes only through both links of one request (local stack)",
  () => {
    const f = protectedLinkFixtures(
      DB_URL.replace("postgresql://postgres:", "postgresql://supabase_admin:"),
      "n4-2c-d3",
    );

    let register: Handler;
    let askChange: Handler;
    let doorwayGet: typeof Doorway.GET;
    let doorwayPost: typeof Doorway.POST;
    let accountKey: (email: string) => string;
    let csrfCookie = "";
    let serverClient: typeof ServerClient.createClient;
    let links: typeof AuthLinks;

    beforeAll(async () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", API);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ANON);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE);
      vi.stubEnv("SUPABASE_SECRET_KEY", SERVICE);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("CORE_APP_BASE_PATH", "");
      await f.setup();
      ({ POST: register } =
        await import("../../../../packages/api/src/auth/registration-request"));
      ({ POST: askChange } =
        await import("../../../../packages/api/src/auth/email-change-request"));
      ({ GET: doorwayGet, POST: doorwayPost } =
        await import("../../../../packages/api/src/auth/doorway"));
      ({ signInAccountKey: accountKey } =
        await import("../../../../packages/api/src/auth/sign-in-answers"));
      ({ CSRF_COOKIE: csrfCookie } =
        await import("../../../../packages/api/src/auth/doorway-page"));
      ({ createClient: serverClient } =
        await import("@asym/database/supabase/server"));
      links = await import("../../../../packages/api/src/auth/auth-links");
    });

    afterAll(async () => {
      await f.admin.query(
        "delete from auth.sessions where user_id = any($1::uuid[])",
        [f.users],
      );
      await f.admin.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [f.users],
      );
      await f.admin.query(
        "delete from public.profiles where id = any($1::uuid[])",
        [f.users],
      );
      await f.teardown();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    const roleOf = (base: string) => (base === "/admin" ? "staff" : "donor");

    const origin = (base: string) =>
      `http://${base === "/admin" ? f.core.staff : f.core.donor_account}`;

    const names = (base: string) => ({
      "x-asym-role-class": roleOf(base),
      "x-asym-name-tenant": "core",
    });

    const entrySite = () => `asym-entry-site=v1.${f.sites[f.tenantA]}.`;

    async function login(email: string) {
      const { rows } = await f.admin.query(
        "select id, email, email_confirmed_at is not null as confirmed, encrypted_password as hash from auth.users where email = $1",
        [email],
      );

      const row = z
        .looseObject({
          id: z.string(),
          email: z.string(),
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

    async function emailOf(user: string) {
      const { rows } = await f.admin.query(
        "select email from auth.users where id = $1",
        [user],
      );

      return readOptionalColumn(rows[0], "email");
    }

    async function staffWithPassword() {
      const email = address("staff");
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
      const row = await login(email);
      assert.isNotNull(row);
      await f.member({ user: row.id, email });
      f.trackWindowKey(accountKey(email));
      f.trackLeaseAccount(email);

      return { user: row.id, email, password };
    }

    async function confirmElsewhere(user: string) {
      const confirmed = await fetch(`${API}/auth/v1/admin/users/${user}`, {
        method: "PUT",
        headers: {
          apikey: SERVICE,
          Authorization: `Bearer ${SERVICE}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email_confirm: true }),
      });

      expect(confirmed.status).toBe(200);
    }

    async function signIn(who: Browser, email: string, password: string) {
      h.jar = who.jar;
      const client = await serverClient(null);

      const { error } = await client.auth.signInWithPassword({
        email,
        password,
      });

      expect(error).toBeNull();
    }

    async function signsIn(email: string, password: string) {
      const client = createSupabase(API, ANON, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data, error } = await client.auth.signInWithPassword({
        email,
        password,
      });

      return !error && Boolean(data.session);
    }

    const sessions = async (user: string) =>
      readInteger(
        readRow(
          (
            await f.admin.query(
              "select count(*)::int as n from auth.sessions where user_id = $1",
              [user],
            )
          ).rows[0],
        ).n,
      );

    function mailed(email: string): (Link & { subject: string })[] {
      return h.sent
        .filter((mail) => mail.to === email)
        .map((mail) => {
          const found = /open this link: (\S+)/.exec(mail.text);

          if (!found) {
            return { selector: "", verifier: "", subject: mail.subject };
          }

          assert.isDefined(found[1]);
          const url = new URL(found[1]);

          const selector = url.pathname.split("/").pop();
          assert.isDefined(selector);

          return {
            selector,
            verifier: url.hash.replace(/^#v1\./, ""),
            subject: mail.subject,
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
      base: string,
    ) {
      if (!who.cookies.has(csrfCookie)) {
        keep(
          who,
          await doorwayGet(
            new Request(`${origin(base)}${base}/auth/link/${link.selector}`, {
              headers: names(base),
            }),
            route(link),
          ),
        );
      }

      h.jar = who.jar;

      const response = await doorwayPost(
        new Request(`${origin(base)}${base}/auth/link/${link.selector}`, {
          method: "POST",
          headers: {
            ...names(base),
            origin: origin(base),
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

    const linkStatus = async (link: Link) =>
      readOptionalColumn(
        (
          await f.admin.query(
            "select status from public.protected_action_links where selector = $1",
            [link.selector],
          )
        ).rows[0],
        "status",
      );

    const requestStatus = async (link: Link) =>
      readOptionalColumn(
        (
          await f.admin.query(
            `select c.status from private.login_address_changes c
             join public.protected_action_links l on l.id in (c.current_link_id, c.new_link_id)
            where l.selector = $1`,
            [link.selector],
          )
        ).rows[0],
        "status",
      );

    async function requestChange(
      who: Browser,
      person: { email: string; password: string },
      newEmail: string,
    ) {
      vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
      h.jar = who.jar;
      h.sent.length = 0;

      const answer = await askChange(
        new Request(`${origin("/admin")}/admin/api/auth/email-change`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": visitor(),
            "x-asym-front-visitor": visitor(),
            ...names("/admin"),
          },
          body: JSON.stringify({
            currentPassword: person.password,
            newEmail,
          }),
        }),
      );

      expect(answer.status, await answer.clone().text()).toBe(200);

      while (h.tasks.length) {
        const run = h.tasks.shift();
        assert.isDefined(run);
        await run();
      }

      const [toCurrent] = mailed(person.email);
      const [toNew] = mailed(newEmail);
      expect(toCurrent?.selector, "a link to the current address").toBeTruthy();
      expect(toNew?.selector, "a link to the new address").toBeTruthy();

      assert.isDefined(toCurrent);
      assert.isDefined(toNew);

      return { current: toCurrent, fresh: toNew };
    }

    const press = (who: Browser, link: Link) =>
      post(who, link, { step: "redeem", verifier: link.verifier }, "/admin");

    const confirm = (who: Browser, link: Link) =>
      post(who, link, { step: "confirm" }, "/admin");

    it("item 44: a sign-up token ends when its login is confirmed by another route, and Core refuses the link at the press: no credential is returned and the password stays", async () => {
      vi.stubEnv("CORE_APP_BASE_PATH", "");
      const direct = address("token");
      const token = await links.generateProviderToken("signup", direct, null);
      expect(token).toMatchObject({ email: direct });

      if (token === null || token === "unavailable") {
        throw new Error("No sign-up token was issued");
      }

      const made = await login(direct);
      expect(made).toMatchObject({ confirmed: false });
      assert.isNotNull(made);
      await confirmElsewhere(made.id);
      await expect(
        links.redeemProviderToken("signup", token.tokenHash, null),
      ).resolves.toBe("refused");

      const email = address("reg");

      const request = new Request(`${origin("")}/api/auth/registration`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": visitor(),
          "x-asym-front-visitor": visitor(),
          cookie: entrySite(),
          ...names(""),
        },
        body: JSON.stringify({ email }),
      });

      f.trackWindowKey(accountKey(email));
      f.trackLeaseAccount(email);
      h.sent.length = 0;
      expect((await register(request)).status).toBe(200);

      while (h.tasks.length) {
        const run = h.tasks.shift();
        assert.isDefined(run);
        await run();
      }

      const [link] = mailed(email);
      expect(link?.selector).toBeTruthy();
      assert.isDefined(link);
      const before = await login(email);
      expect(before).toMatchObject({ confirmed: false });
      assert.isNotNull(before);
      await confirmElsewhere(before.id);
      const pressing = browser();

      const pressed = await post(
        pressing,
        link,
        { step: "redeem", verifier: link.verifier },
        "",
      );

      expect(pressed.status).toBe(410);
      await expect(linkStatus(link)).resolves.toBe("issued");
      await expect(login(email)).resolves.toMatchObject({
        confirmed: true,
        hash: before.hash,
      });
      expect(
        [...pressing.jar.keys()].some((name) => name.includes("auth-token")),
      ).toBe(false);
    });

    it("changes the address only after both links of one request, either side first, at the provider; a provider failure in between leaves the request recorded and pressing again finishes it; earlier links end; no session is added; the old address is told (D3 rules 1 to 3)", async () => {
      const person = await staffWithPassword();
      const who = browser();
      await signIn(who, person.email, person.password);
      const newEmail = address("new");
      const before = await sessions(person.user);
      const { current, fresh } = await requestChange(who, person, newEmail);
      await expect(sessions(person.user)).resolves.toBe(before);

      const stranger = browser();
      const signedOut = await press(stranger, fresh);
      expect(signedOut.status).toBe(401);
      await expect(linkStatus(fresh)).resolves.toBe("issued");

      expect((await press(who, current)).status).toBe(200);
      const first = await confirm(who, current);
      expect(first.status).toBe(200);
      await expect(first.text()).resolves.toContain("One more step");
      await expect(emailOf(person.user)).resolves.toBe(person.email);

      const earlier = await f.issue(
        { user: person.user, email: person.email },
        { surface: "staff" },
      );

      expect(earlier.answer).toMatchObject({ issued: true });

      expect((await press(who, fresh)).status).toBe(200);
      const realFetch = globalThis.fetch;
      let failNext = true;
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = input instanceof Request ? input.url : String(input);

          if (
            failNext &&
            url.includes("/auth/v1/admin/users/") &&
            (init?.method ?? "GET").toUpperCase() === "PUT"
          ) {
            failNext = false;

            return new Response("{}", { status: 503 });
          }

          return await realFetch(input, init);
        },
      );

      try {
        const failed = await confirm(who, fresh);
        expect(failed.status).toBe(503);
        await expect(requestStatus(fresh)).resolves.toBe("recorded");
        await expect(emailOf(person.user)).resolves.toBe(person.email);
        const done = await confirm(who, fresh);
        expect(done.status).toBe(200);
        await expect(done.text()).resolves.toContain(
          "Your sign-in e-mail is changed",
        );
      } finally {
        vi.unstubAllGlobals();
      }

      await expect(sessions(person.user)).resolves.toBe(before);
      await expect(requestStatus(fresh)).resolves.toBe("applied");
      await expect(emailOf(person.user)).resolves.toBe(newEmail);
      await expect(login(newEmail)).resolves.toMatchObject({ confirmed: true });
      await expect(signsIn(newEmail, person.password)).resolves.toBe(true);
      await expect(signsIn(person.email, person.password)).resolves.toBe(false);
      expect((await f.press(earlier, f.landing())).status).toBe("refused");

      while (h.tasks.length) {
        const run = h.tasks.shift();
        assert.isDefined(run);
        await run();
      }

      const notice = h.sent.filter((mail) => mail.to === person.email);
      expect(notice.map((mail) => mail.subject)).toContain(
        "Your sign-in e-mail was changed",
      );

      for (const mail of notice.filter(
        (m) => m.subject === "Your sign-in e-mail was changed",
      )) {
        expect(mail.text).not.toMatch(/https?:\/\//);
        expect(mail.text).not.toContain(newEmail);
      }

      expect((await confirm(who, fresh)).status).toBe(410);
    });

    it("presses and lands both links through the doorway only while the staff surface is mapped to the name they were issued for: after a move the press is refused and works once the mapping comes back, while a landing refused during the move stays ended and the address never changes (issue 2671 carry item 10)", async () => {
      const person = await staffWithPassword();
      const who = browser();
      await signIn(who, person.email, person.password);
      const newEmail = address("moved");
      const { current, fresh } = await requestChange(who, person, newEmail);
      const moved = `n4-2c-d3-moved-${randomUUID().slice(0, 8)}.example.test`;

      const move = (host: string) =>
        f.admin.query(
          "update private.core_surface_hosts set host = $1 where surface = 'staff'",
          [host],
        );

      await move(moved);

      try {
        expect((await press(who, current)).status).toBe(410);
      } finally {
        await move(f.core.staff);
      }

      await expect(linkStatus(current)).resolves.toBe("issued");
      expect((await press(who, current)).status).toBe(200);
      const first = await confirm(who, current);
      await expect(first.text()).resolves.toContain("One more step");
      expect((await press(who, fresh)).status).toBe(200);
      await move(moved);

      try {
        expect((await confirm(who, fresh)).status).toBe(410);
      } finally {
        await move(f.core.staff);
      }

      await expect(emailOf(person.user)).resolves.toBe(person.email);
      expect((await confirm(who, fresh)).status).toBe(410);
      await expect(emailOf(person.user)).resolves.toBe(person.email);
    });

    it("never combines the links of two requests, and a newer request ends the older (D3 rules 1 and 3)", async () => {
      const person = await staffWithPassword();
      const who = browser();
      await signIn(who, person.email, person.password);
      const older = await requestChange(who, person, address("older"));
      expect((await press(who, older.current)).status).toBe(200);
      expect((await confirm(who, older.current)).status).toBe(200);
      const newer = await requestChange(who, person, address("newer"));
      expect((await press(who, older.fresh)).status).toBe(410);
      expect((await press(who, newer.fresh)).status).toBe(200);
      const halfway = await confirm(who, newer.fresh);
      await expect(halfway.text()).resolves.toContain("One more step");
      await expect(emailOf(person.user)).resolves.toBe(person.email);
    });

    it("changes nothing, and gives one sentence, when the new address already has a login (D3 rule 4)", async () => {
      const person = await staffWithPassword();
      const other = await staffWithPassword();
      const who = browser();
      await signIn(who, person.email, person.password);
      const taken = await requestChange(who, person, other.email);
      expect((await press(who, taken.current)).status).toBe(200);
      expect((await confirm(who, taken.current)).status).toBe(200);
      expect((await press(who, taken.fresh)).status).toBe(200);
      const answer = await confirm(who, taken.fresh);
      expect(answer.status).toBe(200);
      await expect(answer.text()).resolves.toContain(
        "Your sign-in e-mail wasn’t changed",
      );
      await expect(emailOf(person.user)).resolves.toBe(person.email);
      await expect(emailOf(other.user)).resolves.toBe(other.email);
      await expect(signsIn(person.email, person.password)).resolves.toBe(true);
    });
  },
);
