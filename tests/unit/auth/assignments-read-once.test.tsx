import { renderOnServer } from "./render-on-server";
import { createAuthRequests } from "./next-auth-request";
import { headers } from "next/headers";
import { Suspense } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTenantShell } from "../../../apps/admin/lib/admin-access";
import { createWebStudioCallerResolver } from "../../../apps/admin/src/cms/auth/supabase-strategy";
import { shareWebsiteReadInRender } from "../../../apps/admin/src/cms/website-directory";
import { requireWebStudioAccess } from "../../../apps/admin/src/cms/web-studio-access";
import {
  getAuthContext,
  getSignedInAssignments,
} from "../../../packages/auth/context";
import type { AuthContext } from "../../../packages/auth/context";

const SUPABASE = "https://example.supabase.co";
const HOST = "admin.example.org";
const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";

interface Row {
  id: string;
  user_id: string;
  tenant_id: string;
  role: "donor" | "missionary" | "staff";
  staff_role: string | null;
  is_tenant_admin: boolean;
  updated_at: string;
}

interface Person {
  readonly id: string;
  readonly token: string;
  rows: Row[];
}

function rowOf(
  id: string,
  userId: string,
  tenantId: string,
  role: Row["role"],
): Row {
  return {
    id,
    user_id: userId,
    tenant_id: tenantId,
    role,
    staff_role: role === "staff" ? "finance" : null,
    is_tenant_admin: false,
    updated_at: "2026-11-17T09:00:00.000000+00:00",
  };
}

const ANNA_ID = "00000000-0000-4000-8000-0000000000a1";
const BEN_ID = "00000000-0000-4000-8000-0000000000b1";
const ANNA_STAFF = "00000000-0000-4000-8000-000000000a01";
const ANNA_DONOR = "00000000-0000-4000-8000-000000000a02";
const BEN_STAFF = "00000000-0000-4000-8000-000000000b01";

function people() {
  const anna: Person = {
    id: ANNA_ID,
    token: "anna-access",
    rows: [
      rowOf(ANNA_STAFF, ANNA_ID, TENANT_A, "staff"),
      rowOf(ANNA_DONOR, ANNA_ID, TENANT_A, "donor"),
    ],
  };

  const ben: Person = {
    id: BEN_ID,
    token: "ben-access",
    rows: [rowOf(BEN_STAFF, BEN_ID, TENANT_B, "staff")],
  };

  return { anna, ben };
}

type AssignmentsAnswer = "rows" | "server error" | "no connection";

const state = {
  ...people(),
  calls: new Array<string>(),
  answers: new Array<AssignmentsAnswer>(),
};

function readsOf(person?: Person): number {
  return state.calls.filter((call) =>
    person
      ? call === `current_user_assignments ${person.token}`
      : call.startsWith("current_user_assignments "),
  ).length;
}

function sessionChecks(): number {
  return state.calls.filter((call) => call.startsWith("check_staff_session "))
    .length;
}

function assignmentsAnswer(person: Person): Response {
  const answer = state.answers.shift() ?? "rows";

  if (answer === "no connection") {
    throw new TypeError("fetch failed");
  }

  return answer === "server error"
    ? Response.json({ message: "unavailable" }, { status: 500 })
    : Response.json(person.rows);
}

function answerOf(person: Person, url: URL): Response {
  const tenantId = person.rows[0]?.tenant_id ?? TENANT_A;

  switch (url.pathname) {
    case "/auth/v1/user": {
      return Response.json({ id: person.id, email: "person@example.org" });
    }

    case "/rest/v1/profiles": {
      const profile = { id: `profile-${person.token}` };

      return Response.json(
        url.searchParams.get("select") === "id"
          ? profile
          : [{ first_name: "Sam", last_name: "Lee", avatar_url: null }],
      );
    }

    case "/rest/v1/rpc/current_user_assignments": {
      return assignmentsAnswer(person);
    }

    case "/rest/v1/rpc/current_user_organizations": {
      return Response.json([{ tenant_id: tenantId, name: "Organization" }]);
    }

    case "/rest/v1/rpc/current_tenant_shell": {
      return Response.json([
        { id: tenantId, name: "Organization", slug: "organization" },
      ]);
    }

    case "/rest/v1/rpc/check_staff_session": {
      return Response.json({ state: "unrestricted" });
    }

    default: {
      throw new Error(`Unexpected call to ${url.pathname}`);
    }
  }
}

async function network(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const token = request.headers.get("authorization")?.replace("Bearer ", "");

  const person = [state.anna, state.ben].find(
    (candidate) => candidate.token === token,
  );

  if (url.origin !== SUPABASE || !person) {
    throw new Error(`Unexpected call to ${url.href}`);
  }

  state.calls.push(`${url.pathname.split("/").at(-1)} ${person.token}`);

  return answerOf(person, url);
}

function sessionCookie(person: Person): string {
  const session = JSON.stringify({
    access_token: person.token,
    refresh_token: `${person.token}-refresh`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 4_102_444_800,
    user: { id: person.id },
  });

  return `__Host-sb-example-auth-token=base64-${Buffer.from(session).toString("base64url")}`;
}

function requestOf(person: Person, claims: Record<string, string> = {}) {
  return new Request(`https://${HOST}/page`, {
    headers: {
      host: HOST,
      "x-forwarded-proto": "https",
      cookie: sessionCookie(person),
      ...claims,
    },
  });
}

function staffPage(person: Person) {
  const [row] = person.rows;

  if (!row) {
    throw new TypeError("Expected a person with a staff row");
  }

  return {
    "x-asym-role-class": "staff",
    "x-asym-tenant": row.tenant_id,
    "x-asym-assignment": row.id,
    "x-asym-address-prefix": `/${row.tenant_id}`,
    "x-asym-pathname": `/${row.tenant_id}/contributions`,
  };
}

const requests = createAuthRequests();

async function render(request: Request, model: ReactNode): Promise<string> {
  return await requests
    .inRequest(request, async () => new Response(await renderOnServer(model)))
    .then(async (response) => await response.text());
}

async function handle(
  request: Request,
  run: (request: Request) => Promise<void>,
): Promise<void> {
  await requests.inRequest(request, async (incoming) => {
    await run(incoming);

    return new Response(null);
  });
}

function decisionOf(context: AuthContext) {
  return {
    userId: context.userId,
    tenantId: context.tenantId,
    assignmentId: context.assignment?.assignmentId ?? null,
    denial: context.assignmentDenial ?? null,
  };
}

type Decision = ReturnType<typeof decisionOf>;

async function Reads({
  into,
  read,
  children,
}: {
  into: Decision[];
  read: () => Promise<AuthContext>;
  children?: ReactNode;
}) {
  into.push(decisionOf(await read()));

  return <section>{children}</section>;
}

beforeEach(() => {
  Object.assign(state, people(), { calls: [], answers: [] });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "unit-test-public-key");
  vi.stubGlobal("fetch", network);
});

afterEach(async () => {
  await requests.settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("one read of the caller's assignments in one render", () => {
  it("serves Mission Control's shell and its page", async () => {
    const shells: unknown[] = [];
    const pages: Decision[] = [];

    async function Shell({ children }: { children: ReactNode }) {
      const { scope } = await getTenantShell("/contributions");
      shells.push({
        tenantId: scope.tenantId,
        assignmentId: scope.assignmentId,
      });

      return <main>{children}</main>;
    }

    await render(
      requestOf(state.anna, staffPage(state.anna)),
      <Suspense fallback={null}>
        <Shell>
          <Reads into={pages} read={() => getAuthContext()} />
        </Shell>
      </Suspense>,
    );

    expect(shells).toEqual([{ tenantId: TENANT_A, assignmentId: ANNA_STAFF }]);
    expect(pages).toEqual([
      {
        userId: ANNA_ID,
        tenantId: TENANT_A,
        assignmentId: ANNA_STAFF,
        denial: null,
      },
    ]);
    expect(readsOf()).toBe(1);
  });

  it("serves a Web Studio screen: its gate, the layout's Payload user and the page's Payload user", async () => {
    const resolveCaller = createWebStudioCallerResolver();
    const callers: unknown[] = [];
    const websites = vi.fn(async () => [{ id: "one", label: "Site 1" }]);
    const directory = shareWebsiteReadInRender(websites);

    async function PayloadUser({ children }: { children?: ReactNode }) {
      const caller = await resolveCaller({
        headers: await headers(),
        request: null,
      });

      if (caller.kind === "allow") {
        await directory(caller.assignment);
      }

      callers.push(
        caller.kind === "allow" ? caller.assignment.assignmentId : caller.kind,
      );

      return <section>{children}</section>;
    }

    async function Gate({ children }: { children: ReactNode }) {
      const { scope } = await requireWebStudioAccess("/web-studio", directory);
      callers.push(scope.assignmentId);

      return <main>{children}</main>;
    }

    await render(
      requestOf(state.anna),
      <Gate>
        <PayloadUser>
          <Gate>
            <PayloadUser />
          </Gate>
        </PayloadUser>
      </Gate>,
    );

    expect(callers).toEqual([ANNA_STAFF, ANNA_STAFF, ANNA_STAFF, ANNA_STAFF]);
    expect(readsOf()).toBe(1);
    expect(websites).toHaveBeenCalledOnce();

    await render(
      requestOf(state.anna),
      <Gate>
        <PayloadUser />
      </Gate>,
    );

    expect(readsOf()).toBe(2);
    expect(websites).toHaveBeenCalledTimes(2);
  });

  it("serves callers that ask at the same moment", async () => {
    const decisions: Decision[] = [];

    await render(
      requestOf(state.anna, staffPage(state.anna)),
      <>
        <Reads into={decisions} read={() => getAuthContext()} />
        <Reads into={decisions} read={() => getAuthContext()} />
        <Reads into={decisions} read={() => getAuthContext()} />
      </>,
    );

    expect(decisions.map(({ assignmentId }) => assignmentId)).toEqual([
      ANNA_STAFF,
      ANNA_STAFF,
      ANNA_STAFF,
    ]);
    expect(readsOf()).toBe(1);
  });

  it("leaves each caller its own decision from the shared rows", async () => {
    const staff: Decision[] = [];
    const donor: Decision[] = [];
    const missionary: Decision[] = [];
    const elsewhere: Decision[] = [];

    await render(
      requestOf(state.anna),
      <>
        <Reads
          into={staff}
          read={() => getAuthContext(undefined, { roleClass: "staff" })}
        />
        <Reads
          into={donor}
          read={() => getAuthContext(undefined, { roleClass: "donor" })}
        />
        <Reads
          into={missionary}
          read={() => getAuthContext(undefined, { roleClass: "missionary" })}
        />
        <Reads
          into={elsewhere}
          read={() =>
            getAuthContext(undefined, {
              roleClass: "staff",
              expectedTenantId: TENANT_B,
            })
          }
        />
      </>,
    );

    const refused = { userId: ANNA_ID, tenantId: null, assignmentId: null };

    expect({ staff, donor, missionary, elsewhere }).toEqual({
      staff: [
        {
          userId: ANNA_ID,
          tenantId: TENANT_A,
          assignmentId: ANNA_STAFF,
          denial: null,
        },
      ],
      donor: [
        {
          userId: ANNA_ID,
          tenantId: TENANT_A,
          assignmentId: ANNA_DONOR,
          denial: null,
        },
      ],
      missionary: [{ ...refused, denial: "no_assignment" }],
      elsewhere: [{ ...refused, denial: "no_assignment" }],
    });
    expect(readsOf()).toBe(1);
  });

  it("still asks about an ended session for every caller whose scope is refused", async () => {
    const decisions: Decision[] = [];

    await render(
      requestOf(state.anna, {
        ...staffPage(state.anna),
        "x-asym-assignment": BEN_STAFF,
      }),
      <Reads into={decisions} read={() => getAuthContext()}>
        <Reads into={decisions} read={() => getAuthContext()} />
      </Reads>,
    );

    expect(decisions.map(({ denial }) => denial)).toEqual([
      "not_owned_or_inactive",
      "not_owned_or_inactive",
    ]);
    expect(sessionChecks()).toBe(2);
    expect(readsOf()).toBe(1);
  });
});

describe("what one render never shares", () => {
  it("keeps two people in two requests at the same moment apart", async () => {
    const anna: Decision[] = [];
    const ben: Decision[] = [];

    const page = (into: Decision[]) => (
      <Reads into={into} read={() => getAuthContext()}>
        <Reads into={into} read={() => getAuthContext()} />
      </Reads>
    );

    await Promise.all([
      render(requestOf(state.anna, staffPage(state.anna)), page(anna)),
      render(requestOf(state.ben, staffPage(state.ben)), page(ben)),
    ]);

    expect(anna.map(({ assignmentId }) => assignmentId)).toEqual([
      ANNA_STAFF,
      ANNA_STAFF,
    ]);
    expect(ben.map(({ assignmentId }) => assignmentId)).toEqual([
      BEN_STAFF,
      BEN_STAFF,
    ]);
    expect([readsOf(state.anna), readsOf(state.ben)]).toEqual([1, 1]);
  });

  it("reads again for the same person's next request, which sees a removed membership", async () => {
    const decisions: Decision[] = [];
    const claims = staffPage(state.anna);

    await render(
      requestOf(state.anna, claims),
      <Reads into={decisions} read={() => getAuthContext()} />,
    );
    state.anna.rows = [];
    await render(
      requestOf(state.anna, claims),
      <Reads into={decisions} read={() => getAuthContext()} />,
    );

    expect(decisions.map(({ denial }) => denial)).toEqual([
      null,
      "not_owned_or_inactive",
    ]);
    expect(readsOf()).toBe(2);
  });

  it("reads separately for a second session that reaches the same render", async () => {
    const resolveCaller = createWebStudioCallerResolver();
    const callers: unknown[] = [];
    const websites = vi.fn(async () => []);
    const directory = shareWebsiteReadInRender(websites);

    async function PayloadUser({
      person,
      children,
    }: {
      person: Person;
      children?: ReactNode;
    }) {
      const caller = await resolveCaller({
        headers: requestOf(person).headers,
        request: null,
      });

      if (caller.kind === "allow") {
        await directory(caller.assignment);
        await directory({ ...caller.assignment });
        await directory({ ...caller.assignment, revision: "updated" });
      }

      callers.push(
        caller.kind === "allow"
          ? [caller.userId, caller.assignment.assignmentId]
          : caller.kind,
      );

      return <section>{children}</section>;
    }

    await render(
      requestOf(state.anna),
      <PayloadUser person={state.anna}>
        <PayloadUser person={state.ben} />
      </PayloadUser>,
    );

    expect(callers).toEqual([
      [ANNA_ID, ANNA_STAFF],
      [BEN_ID, BEN_STAFF],
    ]);
    expect(websites).toHaveBeenCalledTimes(4);
    expect([readsOf(state.anna), readsOf(state.ben)]).toEqual([1, 1]);
  });
});

describe("a caller that brings its own request", () => {
  it("is never served from the render", async () => {
    const decisions: Decision[] = [];
    const request = requestOf(state.anna, staffPage(state.anna));

    await render(
      request,
      <Reads into={decisions} read={() => getAuthContext()}>
        <Reads into={decisions} read={() => getAuthContext(request)} />
      </Reads>,
    );

    expect(decisions.map(({ assignmentId }) => assignmentId)).toEqual([
      ANNA_STAFF,
      ANNA_STAFF,
    ]);
    expect(readsOf()).toBe(2);
  });
});

describe("a failed read", () => {
  it.each(["server error", "no connection"] as const)(
    "is unavailable for every caller of the render and is forgotten afterwards (%s)",
    async (answer) => {
      const resolveCaller = createWebStudioCallerResolver();
      const decisions: Decision[] = [];
      const others: unknown[] = [];
      const request = requestOf(state.anna, staffPage(state.anna));

      async function Others() {
        others.push(
          (await getSignedInAssignments()).kind,
          (await resolveCaller({ headers: request.headers, request: null }))
            .kind,
        );

        return null;
      }

      const page = (
        <Reads into={decisions} read={() => getAuthContext()}>
          <Reads into={decisions} read={() => getAuthContext()} />
          <Others />
        </Reads>
      );

      state.answers = [answer];
      await render(request, page);

      expect(decisions.map(({ userId, denial }) => [userId, denial])).toEqual([
        [ANNA_ID, "reader_error"],
        [ANNA_ID, "reader_error"],
      ]);
      expect(others).toEqual(["unavailable", "unavailable"]);
      expect(readsOf()).toBe(1);

      decisions.length = 0;
      others.length = 0;
      await render(request, page);

      expect(decisions.map(({ assignmentId }) => assignmentId)).toEqual([
        ANNA_STAFF,
        ANNA_STAFF,
      ]);
      expect(others).toEqual(["signed_in", "allow"]);
      expect(readsOf()).toBe(2);
    },
  );
});

describe("a failed read and Mission Control's shell", () => {
  it.each(["the page first", "the shell first"] as const)(
    "is unavailable, never no access, and works again on the next request (%s)",
    async (order) => {
      const shells: string[] = [];
      const pages: Decision[] = [];

      async function Shell({ children }: { children?: ReactNode }) {
        try {
          const { scope } = await getTenantShell("/contributions");
          shells.push(scope.assignmentId);
        } catch (error) {
          shells.push(error instanceof Error ? error.name : "not an error");
        }

        return <main>{children}</main>;
      }

      const page = (children?: ReactNode) => (
        <Reads into={pages} read={() => getAuthContext()}>
          {children}
        </Reads>
      );

      const screen =
        order === "the page first" ? page(<Shell />) : <Shell>{page()}</Shell>;

      const request = requestOf(state.anna, staffPage(state.anna));

      state.answers = ["server error"];
      await render(request, screen);
      await render(request, screen);

      expect(shells).toEqual(["AdminShellUnavailableError", ANNA_STAFF]);
      expect(pages.map(({ denial }) => denial)).toEqual(["reader_error", null]);
      expect(readsOf()).toBe(2);
    },
  );
});

describe("outside a render", () => {
  it.each([
    ["a route handler, with its request", (request: Request) => request],
    ["a server action, without a request", () => undefined],
  ] as const)(
    "a read after a write in the same request sees the write: %s",
    async (_, requestFor) => {
      const decisions: Decision[] = [];

      const read = async (request: Request) => {
        decisions.push(decisionOf(await getAuthContext(requestFor(request))));
      };

      await handle(
        requestOf(state.anna, staffPage(state.anna)),
        async (request) => {
          await read(request);
          state.anna.rows = [];
          await read(request);
        },
      );

      expect(decisions.map(({ denial }) => denial)).toEqual([
        null,
        "not_owned_or_inactive",
      ]);
      expect(readsOf()).toBe(2);
    },
  );

  it("the organization chooser's list and Payload's own API calls read every time", async () => {
    const resolveCaller = createWebStudioCallerResolver();
    const kinds: string[] = [];

    await handle(requestOf(state.anna), async (request) => {
      const read = async () => {
        kinds.push(
          (await getSignedInAssignments()).kind,
          (
            await resolveCaller({
              headers: request.headers,
              request: { method: "GET", url: request.url },
            })
          ).kind,
        );
      };

      await read();
      state.anna.rows = [];
      await read();
    });

    expect(kinds).toEqual(["signed_in", "allow", "signed_in", "refuse"]);
    expect(readsOf()).toBe(4);
  });
});
