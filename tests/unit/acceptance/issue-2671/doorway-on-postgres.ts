import { z } from "zod";
import { createAuthRequests } from "../../auth/next-auth-request";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { assert, vi } from "vitest";

import { CORE } from "./protected-links-fixtures";
import type { Login, protectedLinkFixtures } from "./protected-links-fixtures";

const PROVIDER = "https://doorway.example.test";
const SERVICE_KEY = "fixture-service-key";
const PROVIDER_KEY = "fixture-provider-key";
const CSRF = "c".repeat(43);

const ROLE_CLASS = { staff: "staff", donor_account: "donor" } as const;

const rpcArgs = z.record(
  z.string().regex(/^p_[a-z_]+$/),
  z.union([z.string(), z.number(), z.null()]),
);

export type MailedLink = {
  selector: string;
  verifier: string;
  surface: keyof typeof ROLE_CLASS;
};

export async function doorwayOnPostgres(
  f: ReturnType<typeof protectedLinkFixtures>,
) {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", PROVIDER);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "fixture-anon-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  vi.stubEnv("SUPABASE_SECRET_KEY", PROVIDER_KEY);
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
  vi.stubEnv("CORE_APP_BASE_PATH", "");

  const { POST } = await import("../../../../packages/api/src/auth/doorway");

  const { newLinkSecrets, sealWithVerifier, verifierDigest } =
    await import("../../../../packages/api/src/auth/link-seal");

  const requests = createAuthRequests();
  const called: string[] = [];

  async function rpc(name: string, body: unknown) {
    assert.match(name, /^[a-z_]+$/);
    called.push(name);
    const args = Object.entries(rpcArgs.parse(body));
    const params = args.map(([key], i) => `${key} => $${i + 1}`).join(", ");

    const { rows } = await f.asService((c) =>
      c.query(
        name === "protected_link_origin"
          ? `select coalesce(json_agg(o), '[]'::json) as r from public.${name}(${params}) as o`
          : `select public.${name}(${params}) as r`,
        args.map(([, value]) => value),
      ),
    );

    return Response.json(readRow(rows[0]).r);
  }

  async function loginOf(user: string) {
    const { rows } = await f.admin.query(
      "select id, email, email_confirmed_at from auth.users where id::text = $1",
      [user],
    );

    const login = readRows(rows)[0];

    return login
      ? Response.json(login)
      : Response.json({ msg: "User not found" }, { status: 404 });
  }

  async function provider(input: RequestInfo | URL, init?: RequestInit) {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    const bearer = request.headers.get("authorization")?.slice(7) ?? "";
    assert.equal(origin, PROVIDER);

    if (pathname.startsWith("/rest/v1/rpc/") && bearer === SERVICE_KEY) {
      return await rpc(pathname.slice(13), await request.json());
    }

    if (pathname === "/auth/v1/user") {
      return await loginOf(bearer.replace(/^session-of-/, ""));
    }

    assert.equal(bearer, PROVIDER_KEY);
    assert.equal(request.method, "GET");
    assert.match(pathname, /^\/auth\/v1\/admin\/users\//);

    return await loginOf(pathname.slice(21));
  }

  vi.stubGlobal("fetch", provider);

  function sealed(
    kind: string,
    surface: MailedLink["surface"],
    credential: string,
  ) {
    const { selector, verifier } = newLinkSecrets();

    return {
      link: { selector, verifier, surface },
      digest: verifierDigest(selector, verifier),
      credential: sealWithVerifier(credential, verifier, {
        tenantId: f.tenantA,
        nameGeneration: CORE,
        surface,
        kind,
        selector,
      }),
    };
  }

  async function mailInvitation(who: Login): Promise<MailedLink> {
    const invitation = await f.invitation(who.email, "staff");

    const mailed = sealed(
      "invitation",
      "staff",
      JSON.stringify({
        selector: invitation,
        verifier: "fixture-invitation-verifier",
        email: who.email,
      }),
    );

    const answer = await f.call(
      "select public.issue_invitation_link($1, $2, $3, $4, $5, $6, $7, $8) as r",
      [
        mailed.link.surface,
        who.user,
        who.email,
        invitation,
        mailed.link.selector,
        mailed.digest,
        mailed.credential,
        3600,
      ],
    );

    assert.equal(answer.issued, true);

    return mailed.link;
  }

  async function mailClaim(who: Login): Promise<MailedLink> {
    const mailed = sealed("account_claim", "donor_account", "t".repeat(43));

    await f.admin.query(
      `insert into public.protected_action_links
         (tenant_id, kind, surface, host, name_generation, recipient_user_id, recipient_email_normalized,
          recipient_epoch, selector, verifier_digest_version, verifier_digest, seal_version, sealed_credential, expires_at, status)
       values ($1, 'account_claim', $2, private.protected_link_host($1, 0, $2), 0, $3, public.normalize_email($4),
               private.login_link_epoch($3), $5, 1, $6, 1, $7, now() + interval '1 hour', 'issued')`,
      [
        f.tenantA,
        mailed.link.surface,
        who.user,
        who.email,
        mailed.link.selector,
        mailed.digest,
        mailed.credential,
      ],
    );

    return mailed.link;
  }

  async function press(link: MailedLink, who: Login | null) {
    called.length = 0;
    const host = f.core[link.surface];

    const session = Buffer.from(
      JSON.stringify({
        access_token: `session-of-${who?.user}`,
        refresh_token: "fixture-refresh",
        expires_at: 4_102_444_800,
      }),
    ).toString("base64url");

    const request = new Request(`https://${host}/auth/link/${link.selector}`, {
      method: "POST",
      headers: {
        host,
        origin: `https://${host}`,
        "x-forwarded-proto": "https",
        "x-asym-role-class": ROLE_CLASS[link.surface],
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
        cookie: [
          `asym_doorway_csrf=${CSRF}`,
          ...(who ? [`__Host-sb-doorway-auth-token=base64-${session}`] : []),
        ].join("; "),
      },
      body: new URLSearchParams({
        csrf: CSRF,
        step: "redeem",
        verifier: link.verifier,
      }).toString(),
    });

    const response = await requests.inRequest(request, (pressed) =>
      POST(pressed, { params: Promise.resolve({ selector: link.selector }) }),
    );

    await requests.settle();

    return {
      status: response.status,
      page: await response.text(),
      landing: response.headers
        .getSetCookie()
        .flatMap((cookie) => /^asym_landing=([^;]+);/.exec(cookie)?.[1] ?? []),
      called: [...called],
    };
  }

  const row = async (link: MailedLink) => {
    const { rows } = await f.admin.query(
      "select to_jsonb(l) as link from public.protected_action_links as l where l.selector = $1",
      [link.selector],
    );

    return readRow(readRow(rows[0]).link);
  };

  const status = async (link: MailedLink) => readText((await row(link)).status);

  return { mailInvitation, mailClaim, press, row, status };
}
