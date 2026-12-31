import { createAuthRequests } from "./next-auth-request";
import { renderToReadableStream } from "react-dom/server";
import { assert, vi } from "vitest";
import { z } from "zod";

import type { ReactElement } from "react";

const API = "http://127.0.0.1:54321";
const NAME_TENANT_HEADER = "x-asym-name-tenant";

export const SUSPENDED = "00000000-0000-4000-8000-0000000000a1";
export const OTHER_SUSPENDED = "00000000-0000-4000-8000-0000000000a2";
export const ACTIVE = "00000000-0000-4000-8000-0000000000b1";

export const ADDRESS_ORGANIZATION = "Hope Mission";

const STATUS = new Map([
  [SUSPENDED, "suspended"],
  [OTHER_SUSPENDED, "suspended"],
  [ACTIVE, "active"],
]);

export interface HeldRow {
  readonly tenantId: string;
  readonly role: "donor" | "missionary" | "staff";
  readonly revoked?: true;
}

export interface Visitor {
  readonly session: "none" | "accepted" | "rejected";
  readonly rows: readonly HeldRow[];
  readonly nameTenantId?: string | null;
  readonly accountTenantId?: string | null;
  readonly unconfigured?: true;
  readonly staffProofDue?: true;
  readonly failing?: string;
}

const USER = "00000000-0000-4000-9000-0000000000c1";
const TOKEN = "visitor-fixture";

const cookie = `sb-127-auth-token=base64-${Buffer.from(
  JSON.stringify({
    access_token: TOKEN,
    refresh_token: "refresh-fixture",
    expires_at: 4_102_444_800,
    token_type: "bearer",
    user: { id: USER },
  }),
).toString("base64url")}`;

function refused(message: string, hint: string | null = null) {
  return Response.json(
    { code: "42501", message, details: null, hint },
    { status: 403 },
  );
}

function resolveCommandAssignment(visitor: Visitor, tenantId: string) {
  const live = visitor.rows.filter(
    (row) => row.tenantId === tenantId && !row.revoked,
  );

  if (live.length === 0) {
    return refused(
      "tenant_guard: the caller has no live assignment in this tenant",
    );
  }

  if (live.length > 1) {
    return refused(
      "tenant_guard: the caller has several live assignments in this tenant and the request names none",
    );
  }

  if (visitor.staffProofDue) {
    return refused("Staff verification required.", "SESSION_EXPIRED");
  }

  if (STATUS.get(tenantId) !== "active") {
    return refused("tenant_guard: tenant is not active");
  }

  return refused(
    "tenant_guard: request tenant scope is required and must match command tenant",
  );
}

function assignmentRows(
  visitor: Visitor,
  keep: (row: HeldRow, status: string | undefined) => boolean,
) {
  return visitor.rows.flatMap((row, index) =>
    !row.revoked && keep(row, STATUS.get(row.tenantId))
      ? [
          {
            id: `00000000-0000-4000-8000-00000000010${index}`,
            user_id: USER,
            tenant_id: row.tenantId,
            role: row.role,
            staff_role: row.role === "staff" ? "development" : null,
            is_tenant_admin: false,
            updated_at: "2026-12-01T00:00:00Z",
          },
        ]
      : [],
  );
}

export function suspendedOrganizationPages() {
  const requests = createAuthRequests();
  const reads: string[] = [];
  const unexpected: string[] = [];

  async function answer(visitor: Visitor, request: Request) {
    const url = new URL(request.url);
    const path = `${request.method} ${url.pathname}`;
    reads.push(path);

    if (
      url.origin === API &&
      path === "POST /rest/v1/rpc/resolve_donor_account_name" &&
      visitor.accountTenantId
    ) {
      return Response.json([
        {
          tenant_id: visitor.accountTenantId,
          display_name: ADDRESS_ORGANIZATION,
        },
      ]);
    }

    if (
      url.origin !== API ||
      request.headers.get("authorization") !== `Bearer ${TOKEN}`
    ) {
      unexpected.push(path);
      throw new Error(`Unexpected request: ${path}`);
    }

    if (visitor.failing === path) {
      return Response.json({ message: "unavailable" }, { status: 400 });
    }

    if (path === "GET /auth/v1/user") {
      return visitor.session === "accepted"
        ? Response.json({ id: USER, email: "visitor@example.test" })
        : Response.json(
            { code: 403, error_code: "bad_jwt", msg: "invalid JWT" },
            { status: 403 },
          );
    }

    if (path === "POST /rest/v1/rpc/current_user_assignments") {
      return Response.json(
        assignmentRows(visitor, (_row, status) => status === "active"),
      );
    }

    if (path === "POST /rest/v1/rpc/current_user_suspended_donor_assignments") {
      return Response.json(
        assignmentRows(
          visitor,
          (row, status) => row.role === "donor" && status === "suspended",
        ),
      );
    }

    if (path === "POST /rest/v1/rpc/current_user_in_suspended_organization") {
      const { p_role: role } = z
        .strictObject({ p_role: z.enum(["staff", "missionary"]) })
        .parse(await request.json());

      return Response.json(
        !visitor.staffProofDue &&
          visitor.rows.some(
            (row) =>
              !row.revoked &&
              row.role === role &&
              STATUS.get(row.tenantId) === "suspended",
          ),
      );
    }

    if (path === "POST /rest/v1/rpc/resolve_command_assignment") {
      const { p_tenant_id: tenantId } = z
        .strictObject({ p_tenant_id: z.string() })
        .parse(await request.json());

      return resolveCommandAssignment(visitor, tenantId);
    }

    if (path === "GET /rest/v1/profiles") {
      return Response.json({ id: "00000000-0000-4000-8000-0000000000d9" });
    }

    if (path === "POST /rest/v1/rpc/caller_is_platform_operator") {
      return Response.json(false);
    }

    if (path === "POST /rest/v1/rpc/caller_has_donor_history_at") {
      const { p_tenant_id: tenantId } = z
        .strictObject({ p_tenant_id: z.string() })
        .parse(await request.json());

      return Response.json(
        visitor.rows.some(
          (row) =>
            row.tenantId === tenantId && row.role === "donor" && row.revoked,
        ),
      );
    }

    unexpected.push(path);
    throw new Error(`Unexpected request: ${path}`);
  }

  async function visit<T>(
    visitor: Visitor,
    handle: () => Promise<T>,
    held?: Promise<null>,
  ): Promise<T> {
    reads.length = 0;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        await held;

        return await answer(visitor, new Request(input, init));
      },
    );

    const headers = new Headers({
      host: "localhost:3000",
      "x-forwarded-proto": "http",
    });

    if (visitor.session !== "none") {
      headers.set("cookie", cookie);
    }

    if (visitor.nameTenantId !== undefined) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    }

    if (visitor.nameTenantId) {
      headers.set(NAME_TENANT_HEADER, visitor.nameTenantId);
    }

    if (visitor.accountTenantId !== undefined) {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:3000");
    }

    if (visitor.accountTenantId) {
      headers.set("host", "hope.account.localhost:3000");
      headers.set("x-asym-role-class", "donor");
      headers.set("x-asym-account-tenant", visitor.accountTenantId);
    }

    if (visitor.unconfigured) {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    }

    const answers: T[] = [];

    await requests.inRequest(
      new Request("http://localhost:3000/no-access", { headers }),
      async () => {
        answers.push(await handle());

        return new Response(null);
      },
    );

    const [handled] = answers;
    assert.isDefined(handled);

    return handled;
  }

  async function render(page: ReactElement) {
    const errors: unknown[] = [];

    const stream = await renderToReadableStream(page, {
      onError: (error) => {
        errors.push(error);
      },
    });

    return {
      stream,
      done: async () => {
        await stream.allReady;
        assert.deepEqual(errors, []);
      },
    };
  }

  async function read(visitor: Visitor, page: ReactElement) {
    const markup = await visit(visitor, async () => {
      const { stream, done } = await render(page);
      await done();

      return await new Response(stream).text();
    });

    const main = new DOMParser()
      .parseFromString(markup, "text/html")
      .querySelector("main");

    assert.isNotNull(main);
    document.body.replaceChildren(document.adoptNode(main));

    return { main, markup };
  }

  async function readBeforeTheAnswer(visitor: Visitor, page: ReactElement) {
    const database = Promise.withResolvers<null>();

    return await visit(
      visitor,
      async () => {
        const { stream, done } = await render(page);
        const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
        let first = "";
        let rest = "";

        while (!first.includes("</main>")) {
          const { done: ended, value } = await reader.read();
          assert.isFalse(ended);
          first += value;
        }

        database.resolve(null);
        await done();

        for (
          let next = await reader.read();
          !next.done;
          next = await reader.read()
        ) {
          rest += next.value;
        }

        return { first, rest };
      },
      database.promise,
    );
  }

  async function end() {
    await requests.settle();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    assert.deepEqual(unexpected.splice(0), []);
  }

  return { end, read, readBeforeTheAnswer, reads, visit };
}
