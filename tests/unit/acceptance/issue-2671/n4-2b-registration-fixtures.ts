import { readPasswordForm } from "../../auth/doorway-password-form";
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
import { assert, afterAll, afterEach, beforeAll, expect, vi } from "vitest";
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

function replyPause(path: string) {
  const reached = Promise.withResolvers<null>();
  const resume = Promise.withResolvers<null>();

  return {
    path,
    resume: () => resume.resolve(null),
    async pause() {
      reached.resolve(null);
      await resume.promise;
    },
    async waitFor(request: Promise<Response>) {
      const early = request.then(() => {
        throw new Error(`Expected a reply from ${path} before finishing`);
      });

      await Promise.race([reached.promise, early]);
    },
  };
}

async function withPausedReplies<T>(
  pauses: ReturnType<typeof replyPause>[],
  run: () => Promise<T>,
) {
  const steps = [...pauses];
  const send = globalThis.fetch;

  try {
    globalThis.fetch = async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname;
      const answer = await send(input, init);

      if (steps[0] && path.endsWith(steps[0].path)) {
        await steps.shift()?.pause();
      }

      return answer;
    };

    return await run();
  } finally {
    globalThis.fetch = send;

    for (const step of pauses) {
      step.resume();
    }
  }
}

export const EARLIER = {
  first_name: "Earlier",
  last_name: "Name",
  full_name: "Earlier Name",
  display_name: "Earlier Name",
  name: "Earlier Name",
  avatar_url: "https://images.example.test/earlier.png",
};

export async function whileResetWaits(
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

export function registrationStack() {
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
      await f.admin.query(`delete from public.${table} where tenant_id = $1`, [
        f.tenantA,
      ]);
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

  async function submitDuringConfirmation(
    owner: Browser,
    link: Link,
    password: string,
    other: string,
    phase: "confirmation" | "storage",
  ) {
    const second = { cookies: new Map(owner.cookies), jar: new Map() };
    const confirming = phase === "confirmation";

    const before = replyPause(
      confirming ? "/rpc/begin_login_confirmation" : "/auth/v1/verify",
    );

    const read = replyPause(
      role === "staff" && confirming
        ? "/rpc/open_login_confirmation"
        : "/rpc/read_protected_landing",
    );

    const after = replyPause(
      confirming ? "/auth/v1/verify" : "/rpc/stash_protected_landing_session",
    );

    return await withPausedReplies([before, read, after], async () => {
      const first = land(owner, link, password);
      await before.waitFor(first);
      const following = land(second, link, other);
      await read.waitFor(following);
      before.resume();
      await after.waitFor(first);
      read.resume();
      const concurrent = await following;
      const stillOpen = second.cookies.has("asym_landing");
      after.resume();

      return { finished: await first, concurrent, stillOpen, second };
    });
  }

  async function interruptSessionStorage(
    owner: Browser,
    link: Link,
    first: string,
    when: "before" | "after",
  ) {
    const provider = globalThis.fetch;
    let stopped: Response;
    let attempts = 0;
    let saves = 0;

    try {
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);

        if (pathname.endsWith("/rpc/stash_protected_landing_session")) {
          attempts += 1;

          if (when === "after") {
            await provider(input, init);
          }

          return Response.json({ message: "interrupted" }, { status: 503 });
        }

        if (request.method === "PUT" && pathname === "/auth/v1/user") {
          saves += 1;
        }

        return await provider(input, init);
      };

      stopped = await land(owner, link, first);
    } finally {
      globalThis.fetch = provider;
    }

    return { stopped, attempts, saves };
  }

  async function submitPassword(
    who: Browser,
    link: Link,
    response: Response,
    password: string,
  ) {
    const path = `${base}/auth/link/${link.selector}`;
    const csrf = who.cookies.get(csrfCookie);
    assert.isDefined(csrf);
    const fields = await readPasswordForm(response, path, csrf, password);

    return await post(who, link, Object.fromEntries(fields));
  }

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

  async function invited(
    email: string,
    options: { admin?: boolean } = {},
  ): Promise<{ selector: string; link: () => Link }> {
    const selector = randomBytes(24).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");

    const digest = createHash("sha256")
      .update(`asym-membership-invitation:v1:${selector}:${verifier}`, "utf-8")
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
        id: "sender",
        organization: "D4 Organization",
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

  async function onSurface<T>(
    surface: "donor" | "staff",
    run: () => Promise<T>,
  ) {
    const previous = { role, base };
    role = surface;
    base = surface === "staff" ? "/admin" : "";
    vi.stubEnv("CORE_APP_BASE_PATH", base);

    try {
      return await run();
    } finally {
      base = previous.base;
      role = previous.role;
      vi.stubEnv("CORE_APP_BASE_PATH", base);
    }
  }

  const asStaff = (run: () => Promise<void>) => onSurface("staff", run);

  async function submitBothForms(
    registration: Link,
    invitation: Link,
    first: "registration" | "invitation",
    password: string,
    other: string,
    phase: "confirmation" | "storage",
  ) {
    const donor = browser();
    const staff = browser();
    expect((await press(donor, registration)).status).toBe(200);

    await asStaff(async () => {
      expect((await press(staff, invitation)).status).toBe(200);
    });

    const finishRegistration = (value: string) =>
      onSurface("donor", () => land(donor, registration, value));

    const accept = (value: string) =>
      onSurface("staff", () => land(staff, invitation, value));

    const donorFirst = first === "registration";

    const pause = replyPause(
      phase === "confirmation"
        ? "/auth/v1/verify"
        : "/rpc/stash_protected_landing_session",
    );

    return await withPausedReplies([pause], async () => {
      const starting = donorFirst
        ? finishRegistration(password)
        : accept(password);

      await pause.waitFor(starting);

      const concurrent = donorFirst
        ? await accept(other)
        : await finishRegistration(other);

      const second = donorFirst ? staff : donor;
      const unused = donorFirst ? invitation : registration;
      const status = await linkStatus(unused);
      pause.resume();

      return { finished: await starting, concurrent, second, status };
    });
  }

  async function reservationRunsOut(email: string) {
    const { rowCount } = await f.admin.query(
      `update private.link_issuance_leases set expires_at = now() - interval '1 second'
        where account_digest = encode(sha256(convert_to('login-password:' || (select id from auth.users where email = $1), 'UTF8')), 'hex')`,
      [email],
    );

    assert.equal(rowCount, 1);
  }

  async function named(email: string) {
    const { rows } = await f.admin.query(
      `select u.raw_user_meta_data as data, p.first_name, p.last_name, p.full_name, p.display_name, p.avatar_url
         from auth.users u join public.profiles p on p.user_id = u.id where u.email = $1`,
      [email],
    );

    return JSON.stringify(rows);
  }

  return {
    f,
    reservationRunsOut,
    named,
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
  };
}

export { API, ANON, SERVICE, REQUIRED, READY, REFUSED, phrase, browser };
