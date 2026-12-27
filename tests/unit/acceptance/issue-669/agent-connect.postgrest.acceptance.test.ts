import { randomBytes, randomUUID } from "node:crypto";
import { inspect } from "node:util";

import { createClient } from "@supabase/supabase-js";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { proveOnlyProviderSession } from "../shared/provider-session";
import { agentWithBooks } from "./agent-reads-harness";
import type { AgentWithBooks } from "./agent-reads-harness";
import { requireLocalStack } from "./local-stack";
import { one } from "./nhi-harness";

const url = process.env.WP3_TENANT_IT_URL;
const database = process.env.WP3_TENANT_IT_DATABASE_URL;
const service = process.env.WP3_TENANT_IT_SERVICE_KEY;
const anon = process.env.WP3_TENANT_IT_ANON_KEY;
const ready = [url, database, service, anon].every(Boolean);

const CORE = "https://admin.asymmetric.al";
const PROGRAM = "https://program.example/oauth/client.json";
const REDIRECT = "https://program.example/callback";

test.runIf(process.env.GITHUB_JOB === "local-supabase")(
  "the local-supabase job names the stack of this suite (fails, never skips)",
  () => expect(ready).toBe(true),
);

class Program implements OAuthClientProvider {
  readonly clientMetadataUrl = PROGRAM;
  readonly redirectUrl = REDIRECT;
  readonly clientMetadata = {
    client_name: "Program",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
  };

  sentTo: URL | undefined;
  known: OAuthClientInformationMixed | undefined;
  held: OAuthTokens | undefined;
  verifier = "";
  discovered: OAuthDiscoveryState | undefined;
  readonly seen: string[] = [];

  state = () => "state a+b&c";
  clientInformation = () => this.known;
  tokens = () => this.held;
  codeVerifier = () => this.verifier;
  discoveryState = () => this.discovered;

  saveClientInformation(known: OAuthClientInformationMixed) {
    this.known = known;
  }

  saveTokens(tokens: OAuthTokens) {
    this.held = tokens;
    this.seen.push(tokens.access_token, tokens.refresh_token ?? "");
  }

  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
    this.seen.push(verifier);
  }

  saveDiscoveryState(found: OAuthDiscoveryState) {
    this.discovered = found;
  }

  redirectToAuthorization(address: URL) {
    this.sentTo = address;
  }

  invalidateCredentials(scope: string) {
    if (scope === "all" || scope === "tokens") {
      this.held = undefined;
    }
  }
}

type Body = Readonly<Record<string, string | readonly string[] | null>>;

async function corePaths() {
  const [metadata, authorize, token, revoke, start, allow, end, agents] =
    await Promise.all([
      import("../../../../packages/api/src/oauth/metadata"),
      import("../../../../packages/api/src/oauth/authorize"),
      import("../../../../packages/api/src/oauth/token"),
      import("../../../../packages/api/src/oauth/revoke"),
      import("../../../../packages/api/src/admin/agents/start-connection"),
      import("../../../../packages/api/src/admin/agents/allow-connection"),
      import("../../../../packages/api/src/admin/agents/end-connection"),
      import("../../../../packages/api/src/agents/database"),
    ]);

  const { lookUpVerifiedName } = await import("@asym/auth/verified-name");

  return {
    metadata: metadata.GET,
    authorize: authorize.answerAuthorizeRequest,
    token: token.POST,
    revoke: revoke.POST,
    start: start.createStartConnection({
      readDocument: async () => ({
        ok: true,
        client: {
          clientId: PROGRAM,
          host: "program.example",
          name: "Program",
          redirectUris: [REDIRECT],
        },
      }),
    }),
    allow: allow.POST,
    end: end.POST,
    read: agents.readReportForAgent,
    lookUpName: lookUpVerifiedName,
  };
}

describe.skipIf(!ready)(
  "AL-2898: the MCP library's client connects as Anna's agent, reads, renews and is ended",
  () => {
    const db = new Client({ connectionString: database });
    const password = randomBytes(24).toString("base64url");
    const written: string[] = [];
    const sent: string[] = [];

    let world: AgentWithBooks;
    let session = "";

    let core: Awaited<ReturnType<typeof corePaths>>;

    let Sentry: typeof import("@sentry/nextjs");

    beforeAll(async () => {
      assert(url && service && anon);
      requireLocalStack(url, db);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", anon);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", anon);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", service);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", CORE);
      vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
      vi.stubEnv("SENTRY_DSN", "https://public@example.invalid/1");

      for (const method of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, method).mockImplementation((...said: unknown[]) => {
          written.push(inspect(said, { depth: 20 }));
        });
      }

      Sentry = await import("@sentry/nextjs");
      await import("../../../../apps/admin/sentry.server.config");
      const transport = Sentry.getClient()?.getTransport();
      assert(transport);
      vi.spyOn(transport, "send").mockImplementation(async (envelope) => {
        sent.push(inspect(envelope, { depth: 20 }));

        return {};
      });

      core = await corePaths();

      await db.connect();
      await db.query("BEGIN");
      world = await agentWithBooks(db, `a-${randomUUID()}.example`);
      const email = `anna-${randomUUID()}@example.test`;
      await db.query(
        `UPDATE auth.users
            SET instance_id = '00000000-0000-0000-0000-000000000000', aud = 'authenticated', role = 'authenticated',
                email = $2, encrypted_password = extensions.crypt($3, extensions.gen_salt('bf')),
                email_confirmed_at = now(), created_at = now(), updated_at = now(),
                raw_app_meta_data = '{"provider":"email","providers":["email"]}', raw_user_meta_data = '{}',
                confirmation_token = '', recovery_token = '', email_change_token_new = '', email_change = '',
                phone_change = '', phone_change_token = '', email_change_token_current = '', reauthentication_token = ''
          WHERE id = $1`,
        [world.anna.user, email, password],
      );
      await db.query(
        `INSERT INTO auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
         VALUES (gen_random_uuid(), $1::uuid, $1::uuid::text, 'email',
                 jsonb_build_object('sub', $1::uuid::text, 'email', $2::text, 'email_verified', true), now(), now())`,
        [world.anna.user, email],
      );
      await db.query("DELETE FROM auth.sessions WHERE user_id = $1", [
        world.anna.user,
      ]);
      await db.query("COMMIT");

      const { data, error } = await createClient(url, anon, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth.signInWithPassword({ email, password });

      assert(data.session, error?.message);
      session = data.session.access_token;
      await proveOnlyProviderSession(db, world.anna.user, world.tenant);
    }, 90_000);

    afterAll(async () => {
      await Sentry.close(1);
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await db.query("ROLLBACK");

      const { rows } = await db.query(
        "SELECT DISTINCT user_id FROM authz.memberships WHERE tenant_id = $1",
        [world.tenant],
      );

      await removeTenantsAndLogins(db, {
        tenants: [world.tenant],
        users: readRows(rows).map(({ user_id }) => readText(user_id)),
      });
      await db.end();
    }, 60_000);

    const click = (path: string, body: Body) =>
      new NextRequest(`${CORE}/api/admin/agents/${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${session}`,
          "content-type": "application/json",
          "x-asym-role-class": "staff",
          "x-asym-tenant": world.tenant,
          "x-asym-assignment": world.anna.assignment,
        },
        body: JSON.stringify(body),
      });

    const wire = async (input: string | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { origin, pathname } = new URL(request.url);

      if (origin === CORE) {
        switch (pathname) {
          case "/.well-known/oauth-authorization-server": {
            return core.metadata(request);
          }

          case "/oauth/token": {
            return await core.token(request);
          }

          default: {
            return new Response(null, { status: 404 });
          }
        }
      }

      return origin === `https://${world.website.host}` &&
        pathname === "/.well-known/oauth-protected-resource"
        ? Response.json({
            resource: origin,
            authorization_servers: [CORE],
            scopes_supported: ["accounting.view"],
            bearer_methods_supported: ["header"],
          })
        : new Response(null, { status: 404 });
    };

    const connect = async (program: Program, authorizationCode?: string) =>
      await Sentry.startSpan(
        { name: "connect" },
        async () =>
          await auth(program, {
            serverUrl: `https://${world.website.host}`,
            authorizationCode,
            fetchFn: wire,
          }),
      );

    const allowed = async (program: Program) => {
      await expect(connect(program)).resolves.toBe("REDIRECT");
      assert(program.sentTo);

      const page = await core.authorize(new Request(program.sentTo), {
        lookUpName: core.lookUpName,
        readPerson: async () => ({
          kind: "signed_in",
          userId: world.anna.user,
          organizationNames: new Map(),
          assignments: [
            {
              assignmentId: world.anna.assignment,
              userId: world.anna.user,
              tenantId: world.tenant,
              revision: "1",
              membershipRole: "staff",
              staffRole: null,
              isTenantAdmin: true,
            },
          ],
        }),
      });

      expect(page.status).toBe(303);

      const { pathname, search, searchParams } = new URL(
        page.headers.get("location") ?? "",
        CORE,
      );

      expect(pathname).toBe(`/${world.tenant}/settings/agents/connect`);
      const requestId = searchParams.get("core_request");
      searchParams.delete("core_request");
      expect(search).toContain("core_request=");

      const started = await core.start(
        click("connections/start", {
          requestId,
          query: `?${searchParams}`,
        }),
      );

      expect(started.status).toBe(200);
      await expect(started.json()).resolves.toMatchObject({
        isOpen: true,
        program: { host: "program.example", name: "Program" },
        address: world.website.host,
        capabilitiesAsked: ["accounting.view"],
      });

      const decided = await core.allow(
        click("connections/allow", {
          requestId,
          agentId: world.agent.id,
          legalEntityId: world.north,
          capabilities: ["accounting.view"],
        }),
      );

      expect(decided.status).toBe(200);

      const { location } = z
        .object({ location: z.string() })
        .parse(await decided.json());

      const back = new URL(location);
      expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
      expect(back.searchParams.get("state")).toBe(program.state());
      expect(back.searchParams.get("iss")).toBe(CORE);
      const code = back.searchParams.get("code") ?? "";
      program.seen.push(code);

      await expect(connect(program, code)).resolves.toBe("AUTHORIZED");

      return { connection: requestId, code };
    };

    const read = async (program: Program) =>
      await core.read(
        {
          token: program.held?.access_token ?? "",
          address: world.website.host,
        },
        {},
      );

    const endOf = async (connection: string | null) =>
      await one(
        db,
        "SELECT end_cause FROM authz.agent_connections WHERE id = $1",
        [connection],
      );

    const secretsStay = async (program: Program) => {
      await Sentry.flush(1000);

      const { rows } = await db.query(
        "SELECT row_to_json(entry)::text AS line FROM public.audit_logs AS entry WHERE tenant_id = $1",
        [world.tenant],
      );

      const audit = readRows(rows).map(({ line }) => readText(line));
      expect(audit.length).toBeGreaterThan(0);
      expect(sent.length).toBeGreaterThan(0);
      expect(program.seen.length).toBeGreaterThan(3);

      for (const secret of program.seen) {
        expect(secret.length).toBeGreaterThan(20);

        for (const [place, said] of Object.entries({ written, sent, audit })) {
          expect(
            said.some((line) => line.includes(secret)),
            place,
          ).toBe(false);
        }
      }
    };

    it("connects, reads, renews, and starts again when the person disconnects it", async () => {
      const program = new Program();
      const { connection } = await allowed(program);

      expect(program.held).toMatchObject({
        token_type: "Bearer",
        scope: "accounting.view",
      });
      await expect(read(program)).resolves.toMatchObject({
        outcome: "answered",
        answer: { state: "found", report: { legalEntityId: world.north } },
      });

      const first = program.held;
      await expect(connect(program)).resolves.toBe("AUTHORIZED");
      expect(program.held?.access_token).not.toBe(first?.access_token);
      expect(program.held?.refresh_token).not.toBe(first?.refresh_token);
      await expect(read(program)).resolves.toMatchObject({
        outcome: "answered",
      });

      const ended = await core.end(
        click("connections/end", { connectionId: connection }),
      );

      await expect(ended.json()).resolves.toMatchObject({
        changed: true,
        endCause: "person",
      });
      await expect(read(program)).resolves.toEqual({ outcome: "credential" });
      program.sentTo = undefined;
      await expect(connect(program)).resolves.toBe("REDIRECT");
      expect(program.held).toBeUndefined();
      expect(program.sentTo).toBeDefined();
      await secretsStay(program);
    }, 60_000);

    it("ends when the program revokes it, and when a used refresh token is shown again", async () => {
      const revoking = new Program();
      const revoked = await allowed(revoking);

      const answer = await core.revoke(
        new Request(`${CORE}/oauth/revoke`, {
          method: "POST",
          body: new URLSearchParams({
            token: revoking.held?.refresh_token ?? "",
            client_id: PROGRAM,
          }),
        }),
      );

      expect(answer.status).toBe(200);
      await expect(endOf(revoked.connection)).resolves.toEqual({
        end_cause: "client",
      });
      await expect(read(revoking)).resolves.toEqual({ outcome: "credential" });

      const robbed = new Program();
      const { connection } = await allowed(robbed);
      const stolen = robbed.held;
      await connect(robbed);
      vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "false");

      const again = await core.token(
        new Request(`${CORE}/oauth/token`, {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: stolen?.refresh_token ?? "",
            client_id: PROGRAM,
            resource: `https://${world.website.host}`,
          }),
        }),
      );

      vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
      expect(again.status).toBe(503);
      await expect(endOf(connection)).resolves.toEqual({ end_cause: "reuse" });
      await expect(read(robbed)).resolves.toEqual({ outcome: "credential" });
      await secretsStay(revoking);
      await secretsStay(robbed);
    }, 60_000);
  },
);
