import { randomUUID } from "node:crypto";

import { vi } from "vitest";
import { z } from "zod";

import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
import type { Json } from "../../../packages/database/types";

export const CORE = "https://core.example.test";
export const ZONE = "donor.asymmetric.al";
export const TENANT_A = "1f1e2d3c-4b5a-4968-8776-655443322110";
export const TENANT_B = "2f1e2d3c-4b5a-4968-8776-655443322110";
export const HOST_A = `hope.${ZONE}`;
export const HOST_B = `harbor.${ZONE}`;
export const VISITOR = "198.51.100.23";
export const PASSWORD = "a right sign-in phrase";

const SENDER_ID = "5e9de700-0000-4000-8000-00000000000a";
const text = z.string();
const args = z.record(z.string(), z.unknown());

export type RpcBody = z.infer<typeof args>;

interface Login {
  id: string;
  email: string;
  confirmed: boolean;
  password: string | null;
}

type DonorRecord = "already linked" | "none";

const GENERATED = "@donor-login.invalid";

interface DonorLogin {
  tenant: string;
  mailbox: string;
  address: string;
  user: string | null;
}

interface Row {
  tenant: string;
  email: string;
  selector: string;
  verifier: string;
  code: string;
  tries: number;
  status: "issued" | "redeemed" | "opened" | "replaced" | "ended";
  landing: string | null;
  user: string | null;
}

const hostOf = (tenant: string) => (tenant === TENANT_A ? HOST_A : HOST_B);

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const now = () => Math.floor(Date.now() / 1000);

const userOf = (login: Login) => ({
  id: login.id,
  aud: "authenticated",
  role: "authenticated",
  email: login.email,
  email_confirmed_at: login.confirmed ? "2026-12-01T00:00:00Z" : null,
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
});

const json = (body: unknown, status = 200) =>
  body === null
    ? new Response(null, { status: 204 })
    : Response.json(body, { status });

export function createSignInWorld() {
  const world = {
    calls: new Array<string>(),
    names: new Map<string, string>(),
    logins: new Map<string, Login>(),
    members: new Set<string>(),
    staff: new Set<string>(),
    donorLogins: new Array<DonorLogin>(),
    closed: new Set<string>(),
    generatedFor: new Array<string>(),
    checkedFor: new Array<string>(),
    cleared: new Array<string>(),
    amr: "password",
    operators: new Set<string>(),
    suspendedAt: new Set<string>(),
    rows: new Array<Row>(),
    tokens: new Map<string, string>(),
    settled: new Array<string>(),
    limitKeys: new Array<{ account: string; address: string }>(),
    mailKeys: new Array<{ account: string; address: string }>(),
    ended: new Array<string>(),
    verified: new Array<string>(),
    verify: new Array<"busy" | "lost" | "down">(),
    down: new Set<string>(),
    takes: new Array<"lost" | "not taken">(),
    answers: new Map<string, (body: RpcBody) => Json>(),
    limited: new Set<string>(),
    claimed: new Array<string>(),
    claimFailures: 0,
    crowdedAttempts: 0,
    records: new Map<string, DonorRecord>(),
    addLogin(email: string, options: Partial<Login> = {}): Login {
      const login: Login = {
        id: randomUUID(),
        email,
        confirmed: true,
        password: PASSWORD,
        ...options,
      };

      world.logins.set(email, login);

      return login;
    },
    addDonorLogin(
      tenant: string,
      mailbox: string,
      options: Partial<Login> = {},
    ): Login {
      const address = `${randomUUID().replaceAll("-", "")}${GENERATED}`;
      const login = world.addLogin(address, options);
      world.donorLogins.push({ tenant, mailbox, address, user: login.id });

      return login;
    },
    loginAt(tenant: string, mailbox: string): Login | undefined {
      const own = world.donorLogins.find(
        (login) =>
          login.tenant === tenant &&
          login.mailbox === mailbox.toLowerCase() &&
          login.user !== null,
      );

      if (own) {
        return world.logins.get(own.address);
      }

      return world.members.has(`${tenant}|${mailbox}`)
        ? world.logins.get(mailbox)
        : undefined;
    },
    mailboxOf(login: Login): string {
      return (
        world.donorLogins.find(({ user }) => user === login.id)?.mailbox ??
        login.email
      );
    },
    row(): Row {
      const row = world.rows.at(-1);

      if (!row) {
        throw new Error("No sign-in was issued");
      }

      return row;
    },
  };

  function session(login: Login) {
    const id = randomUUID();

    return {
      access_token: [
        part({ alg: "HS256", typ: "JWT" }),
        part({
          sub: login.id,
          email: login.email,
          session_id: id,
          exp: now() + 3600,
          amr: [{ method: world.amr, timestamp: now() }],
        }),
        "sig",
      ].join("."),
      refresh_token: `refresh-${id}`,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: now() + 3600,
      user: userOf(login),
    };
  }

  function loginOf(token: string): Login | undefined {
    const payload = z
      .object({ sub: text })
      .safeParse(
        token.split(".").length === 3
          ? JSON.parse(
              Buffer.from(token.split(".")[1] ?? "", "base64url").toString() ||
                "{}",
            )
          : {},
      );

    return [...world.logins.values()].find(
      ({ id }) => id === payload.data?.sub,
    );
  }

  function redeem(body: z.infer<typeof args>) {
    const row = world.rows.find(
      ({ tenant, selector }) =>
        tenant === body.p_expected_tenant_id && selector === body.p_selector,
    );

    const byCode = body.p_code_digest !== null;

    if (!row || (!byCode && row.verifier !== body.p_verifier_digest)) {
      return { status: "refused" };
    }

    if (row.status !== "issued") {
      return { status: "ended" };
    }

    if (byCode && row.tries >= 5) {
      return { status: "refused" };
    }

    if (byCode && row.code !== body.p_code_digest) {
      row.tries += 1;

      return { status: "refused" };
    }

    if (world.operators.has(row.email)) {
      return { status: "refused" };
    }

    if (body.p_landing_digest === null) {
      return { status: "ready", email: row.email };
    }

    row.status = "redeemed";
    row.landing = text.parse(body.p_landing_digest);

    return { status: "redeemed", email: row.email };
  }

  function servesOrganization(tenant: string, login: Login): boolean {
    const own = world.donorLogins.find(({ user }) => user === login.id);

    if (own) {
      return own.tenant === tenant;
    }

    return !world.donorLogins.some(
      ({ tenant: at, mailbox, user }) =>
        at === tenant && mailbox === login.email && user !== null,
    );
  }

  function reserve(tenant: string, mailbox: string) {
    if (world.operators.has(mailbox) || world.closed.has(tenant)) {
      return [];
    }

    const known = world.loginAt(tenant, mailbox);

    if (known) {
      return [{ login_address: known.email, user_id: known.id }];
    }

    let own = world.donorLogins.find(
      (login) => login.tenant === tenant && login.mailbox === mailbox,
    );

    if (!own) {
      own = {
        tenant,
        mailbox,
        address: `${randomUUID().replaceAll("-", "")}${GENERATED}`,
        user: null,
      };

      world.donorLogins.push(own);
    }

    return [{ login_address: own.address, user_id: own.user }];
  }

  const landed = (body: z.infer<typeof args>) =>
    world.rows.find(
      (row) =>
        row.tenant === body.p_expected_tenant_id &&
        row.selector === body.p_selector &&
        row.status === "redeemed" &&
        row.landing === body.p_landing_digest,
    );

  function database(
    name: string,
    body: z.infer<typeof args>,
    caller: Login | undefined,
  ) {
    switch (name) {
      case "reserve_donor_login": {
        const mailbox = text.parse(body.p_mailbox).toLowerCase();

        const link = world.rows.find(
          ({ selector, email, status }) =>
            selector === body.p_link_selector &&
            email === mailbox &&
            status === "redeemed",
        );

        return link && body.p_site_id === null
          ? reserve(link.tenant, mailbox)
          : [];
      }

      case "login_address_at": {
        return (
          world.loginAt(
            text.parse(body.p_tenant_id),
            text.parse(body.p_mailbox),
          )?.email ?? `${randomUUID().replaceAll("-", "")}${GENERATED}`
        );
      }

      case "login_recovery_unused": {
        return true;
      }

      case "advance_login_link_epoch": {
        return null;
      }

      case "clear_sign_in_account": {
        world.cleared.push(text.parse(body.p_account));

        return null;
      }

      case "own_login_mailbox": {
        return caller ? world.mailboxOf(caller) : null;
      }

      case "mail_read_tenant_sender": {
        const tenant = text.parse(body.p_tenant_id);
        const sender = world.names.get(tenant);

        return sender === undefined
          ? null
          : {
              id: SENDER_ID,
              tenant_id: tenant,
              is_connected: true,
              domain_authenticated: true,
              default_from_email: "care@example.test",
              default_from_name: sender,
              reply_to_email: null,
              resend_api_key_encrypted: encryptResendApiKey("re_fixture"),
            };
      }

      case "take_sign_in_mail": {
        world.mailKeys.push({
          account: text.parse(body.p_account),
          address: text.parse(body.p_address),
        });

        return !world.limited.has("mail");
      }

      case "take_link_issuance_lease": {
        return randomUUID();
      }

      case "extend_link_issuance_lease": {
        return !world.limited.has("lease");
      }

      case "issue_sign_in": {
        const row: Row = {
          tenant: text.parse(body.p_expected_tenant_id),
          email: text.parse(body.p_email).toLowerCase(),
          selector: text.parse(body.p_selector),
          verifier: text.parse(body.p_verifier_digest),
          code: text.parse(body.p_code_digest),
          tries: 0,
          status: "issued",
          landing: null,
          user: null,
        };

        for (const earlier of world.rows) {
          if (earlier.tenant === row.tenant && earlier.email === row.email) {
            earlier.status = "replaced";
          }
        }

        world.rows.push(row);

        return {
          issued: true,
          host: hostOf(row.tenant),
          expires_at: "2027-01-01T00:00:00+00:00",
        };
      }

      case "end_unsent_protected_link": {
        const row = world.rows.find(
          ({ selector }) => selector === body.p_selector,
        );

        if (row) {
          row.status = "ended";
        }

        return { ended: row !== undefined };
      }

      case "redeem_sign_in": {
        return redeem(body);
      }

      case "bind_sign_in": {
        const row = landed(body);

        const login = [...world.logins.values()].find(
          ({ id }) => id === body.p_user_id,
        );

        if (
          !row ||
          !login?.confirmed ||
          world.mailboxOf(login) !== row.email ||
          !servesOrganization(row.tenant, login) ||
          world.limited.has("bind")
        ) {
          return false;
        }

        row.status = "opened";
        row.user = login.id;

        return true;
      }

      case "release_sign_in": {
        const row = landed(body);

        if (!row || world.limited.has("release")) {
          return false;
        }

        row.status = "issued";
        row.landing = null;

        return true;
      }

      case "reserve_sign_in_attempt": {
        world.limitKeys.push({
          account: text.parse(body.p_account),
          address: text.parse(body.p_address),
        });

        if (world.crowdedAttempts > 0) {
          world.crowdedAttempts -= 1;

          return null;
        }

        return world.limited.has("attempt")
          ? null
          : "2026-12-28T19:00:00+00:00";
      }

      case "settle_sign_in_attempt": {
        world.settled.push(text.parse(body.p_outcome));

        return null;
      }

      case "organization_account_membership": {
        const key = `${text.parse(body.p_tenant_id)}|${text.parse(body.p_email)}`;

        return world.members.has(key)
          ? "b0b0b0b0-0000-4000-8000-00000000000a"
          : null;
      }

      case "link_names_giving_history": {
        return true;
      }

      case "start_account_claim": {
        if (world.claimFailures > 0) {
          world.claimFailures -= 1;

          return new Response("{}", { status: 500 });
        }

        return [];
      }

      case "issue_account_claim_after_link": {
        return { issued: true };
      }

      case "redeem_account_claim": {
        if (world.records.has(text.parse(body.p_tenant_id))) {
          return { status: "refused" };
        }

        world.claimed.push(text.parse(body.p_tenant_id));

        return { status: "linked" };
      }

      case "protected_link_origin": {
        const row = world.rows.find(
          ({ selector }) => selector === body.p_selector,
        );

        return row
          ? [
              {
                tenant_id: row.tenant,
                host: hostOf(row.tenant),
                surface: "donor_account",
              },
            ]
          : [];
      }

      case "current_user_assignments": {
        return [];
      }

      case "current_user_suspended_donor_assignments": {
        return [...world.suspendedAt].map((tenant) => ({
          id: randomUUID(),
          user_id: randomUUID(),
          tenant_id: tenant,
          role: "donor",
          staff_role: null,
          is_tenant_admin: false,
          updated_at: "2026-12-01T00:00:00Z",
        }));
      }

      case "caller_is_platform_operator": {
        return false;
      }

      case "caller_has_donor_history_at": {
        return (
          world.records.get(text.parse(body.p_tenant_id)) === "already linked"
        );
      }

      case "press_protected_link": {
        return { status: "refused" };
      }

      case "open_protected_landing": {
        return { status: "open", recipient_user_id: randomUUID() };
      }

      case "check_website_hand_off": {
        return [{ tenant_id: TENANT_A, host_admitted: true }];
      }

      case "release_link_issuance_lease": {
        return null;
      }

      case "reserve_login_finish": {
        const login = [...world.logins.values()].find(
          ({ id }) => id === body.p_user_id,
        );

        return {
          account: "login-finish",
          token: randomUUID(),
          passwordChosen: login?.confirmed ? Boolean(login.password) : null,
        };
      }

      case "reset_unconfirmed_login": {
        const login = [...world.logins.values()].find(
          ({ id }) => id === body.p_user_id,
        );

        if (!login) {
          return { state: "unknown" };
        }

        if (login.confirmed) {
          return { state: "confirmed" };
        }

        login.password = null;

        return { state: "waiting", email: login.email };
      }

      default: {
        throw new Error(`Unexpected call ${name}`);
      }
    }
  }

  function provider(path: string, method: string, body: z.infer<typeof args>) {
    if (path === "/admin/generate_link") {
      const email = text.parse(body.email);
      world.generatedFor.push(email);
      const known = world.logins.get(email);

      const reserved = world.donorLogins.find(
        ({ address, user }) => address === email && user === null,
      );

      if (!known && email.endsWith(GENERATED) && !reserved) {
        return json({ error_code: "unexpected_failure" }, 500);
      }

      const login =
        known ?? world.addLogin(email, { confirmed: false, password: null });

      if (reserved) {
        reserved.user = login.id;
      }

      const token = `hash-${randomUUID()}`;
      world.tokens.set(token, email);

      return json({
        ...userOf(login),
        hashed_token: token,
        verification_type: known ? "magiclink" : "signup",
      });
    }

    if (path === "/verify") {
      const token = text.parse(body.token_hash);
      world.verified.push(`${text.parse(body.type)}:${token}`);
      const fault = world.verify.shift();

      if (fault === "busy") {
        return json({ error_code: "over_request_rate_limit" }, 429);
      }

      if (fault === "down") {
        return json({}, 502);
      }

      const login = world.logins.get(world.tokens.get(token) ?? "");
      world.tokens.delete(token);

      if (!login) {
        return json({ error_code: "otp_expired" }, 403);
      }

      login.confirmed = true;

      return fault === "lost" ? json({}, 502) : json(session(login));
    }

    if (path.startsWith("/admin/users/")) {
      const login = [...world.logins.values()].find(
        ({ id }) => id === path.slice("/admin/users/".length),
      );

      if (!login) {
        return json({}, 404);
      }

      return json(userOf(login));
    }

    if (path.startsWith("/token")) {
      world.checkedFor.push(text.parse(body.email));
      const login = world.logins.get(text.parse(body.email).toLowerCase());

      return login?.confirmed && login.password === body.password
        ? json(session(login))
        : json({ error_code: "invalid_credentials" }, 400);
    }

    throw new Error(`Unexpected provider call ${method} ${path}`);
  }

  async function answer(input: RequestInfo | URL, init?: RequestInit) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const sent = await request.text();
    const body = sent ? args.parse(JSON.parse(sent)) : {};

    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = url.pathname.slice("/rest/v1/rpc/".length);
      world.calls.push(name);

      if (world.down.has(name)) {
        return json({ message: "fixture outage" }, 500);
      }

      const taking =
        name === "redeem_sign_in" && body.p_landing_digest !== null
          ? world.takes.shift()
          : undefined;

      if (taking === "not taken") {
        return json({ message: "fixture outage" }, 500);
      }

      const answered = world.answers.get(name);

      const result = answered
        ? answered(body)
        : database(
            name,
            body,
            loginOf(
              (request.headers.get("authorization") ?? "").slice(
                "Bearer ".length,
              ),
            ),
          );

      if (taking === "lost") {
        return json({ message: "fixture outage" }, 500);
      }

      return result instanceof Response ? result : json(result);
    }

    if (url.pathname === "/rest/v1/profiles") {
      const id = url.searchParams.get("user_id")?.slice("eq.".length) ?? null;

      return json([
        {
          id: `profile-${id}`,
          user_id: id,
          first_name: "Ada",
          last_name: "Lovelace",
          display_name: null,
          avatar_url: null,
        },
      ]);
    }

    if (url.pathname === "/rest/v1/tenants") {
      world.calls.push("tenants");

      return json({ message: "fixture outage" }, 500);
    }

    const path = `${url.pathname.slice("/auth/v1".length)}${url.search}`;
    world.calls.push(`${request.method} ${url.pathname}`);

    if (path === "/user") {
      const login = loginOf(
        (request.headers.get("authorization") ?? "").slice("Bearer ".length),
      );

      if (login && request.method === "PUT") {
        login.password = text.parse(body.password);
      }

      return login ? json(userOf(login)) : json({ code: "bad_jwt" }, 401);
    }

    if (path.startsWith("/logout")) {
      const scope = url.searchParams.get("scope");

      if (scope === "local") {
        const login = loginOf(
          (request.headers.get("authorization") ?? "").slice("Bearer ".length),
        );

        world.ended.push(login ? world.mailboxOf(login) : "");
      }

      return json(null);
    }

    return world.down.has("provider")
      ? json({}, 503)
      : provider(path, request.method, body);
  }

  return {
    world,
    session,
    install: () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", CORE);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture-public-key");
      vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
      vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
      vi.stubEnv("DONOR_ACCOUNT_ZONE", ZONE);
      vi.stubGlobal("fetch", answer);
      world.names.set(TENANT_A, "Hope Mission");
      world.names.set(TENANT_B, "Harbor Light");
    },
  };
}
