import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAuthRequests } from "../../../auth/next-auth-request";
import { closureConnection } from "../../../../../packages/api/src/identity/account-closure/connection";
import { createAccountClosure } from "../../../../../packages/api/src/identity/account-closure/route";

import type { ClosureConnection } from "../../../../../packages/api/src/identity/account-closure/connection";
import type { AccountClosurePorts } from "../../../../../packages/api/src/identity/account-closure/route";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "closure-service");
  vi.stubEnv("ACCOUNT_CLOSURE_ENABLED", "true");
});

const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const SESSION = "0c9b8a7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const MEMBERSHIP = "b0b0b0b0-0000-4000-8000-0000000000b1";
const OBLIGATION = "aaaaaaaa-0000-4000-8000-0000000000a1";
const MAILBOX = "person@example.test";
const ORIGIN = "https://app.asymmetric.al";
const PATH = "/api/auth/account-closure";

const rpcArgs = z.object({
  p_user_id: z.string().optional(),
  p_session_id: z.string().optional(),
  p_code_digest: z.string().optional(),
  p_id: z.string().optional(),
  p_limit: z.number().optional(),
});

type RpcArgs = z.infer<typeof rpcArgs>;

type Mail = ClosureConnection["mail"]["deliver"];

const rpc = vi.fn<(name: string, args: RpcArgs) => Response>();
const deleteUser = vi.fn<(id: string, body: string) => void>();
const deliver = vi.fn<Mail>();
const readOwner = vi.fn<AccountClosurePorts["readOwner"]>();
const readContext = vi.fn<AccountClosurePorts["readContext"]>();
const readSender = vi.fn<AccountClosurePorts["readSender"]>();
const requests = createAuthRequests();

const ok = (data: Parameters<typeof Response.json>[0]) => Response.json(data);

const refused = (
  code: string,
  hint: string | null = null,
  message = "private",
) => Response.json({ code, hint, message, details: null }, { status: 400 });

const closed = (outcome = "closed") =>
  ok({
    outcome,
    user_id: USER,
    organizations: 2,
    memberships_ended: 2,
    gifts_stopping: 1,
    gifts_to_stop: 1,
    login_obligation_id: OBLIGATION,
  });

function database(overrides: Partial<Record<string, () => Response>> = {}) {
  let digest: string | undefined;

  rpc.mockImplementation((name, args) => {
    const override = overrides[name];

    if (override) {
      return override();
    }

    switch (name) {
      case "issue_closure_code": {
        digest = args.p_code_digest;

        return ok({
          issued: true,
          mailbox: MAILBOX,
          expires_at: "2027-01-01T12:10:00+00:00",
        });
      }

      case "prove_closure_code": {
        return ok(digest !== undefined && args.p_code_digest === digest);
      }

      case "close_account": {
        return closed();
      }

      case "claim_identity_obligations": {
        return ok([
          {
            obligation_id: OBLIGATION,
            kind: "soft_delete_login",
            tenant_id: null,
            user_id: USER,
            bucket: null,
            target: null,
            lease: SESSION,
          },
        ]);
      }

      case "finish_identity_obligation": {
        return ok("done");
      }

      default: {
        throw new Error(`Unexpected command: ${name}`);
      }
    }
  });
}

async function transport(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  const body = await request.text();
  const [, name] = /^\/rest\/v1\/rpc\/(\w+)$/.exec(pathname) ?? [];
  const [, login] = /^\/auth\/v1\/admin\/users\/(.+)$/.exec(pathname) ?? [];

  if (name) {
    return rpc(name, rpcArgs.parse(JSON.parse(body)));
  }

  if (login && request.method === "DELETE") {
    deleteUser(login, body);

    return Response.json({});
  }

  throw new Error(`Unexpected request: ${pathname}`);
}

function connected(): ClosureConnection | null {
  const live = closureConnection();

  return live && { ...live, mail: { deliver } };
}

const routes = (connect: () => ClosureConnection | null = connected) =>
  createAccountClosure({ connect, readOwner, readContext, readSender });

const answerSchema = z.object({
  ok: z.boolean().optional(),
  available: z.boolean().optional(),
  status: z.string().optional(),
  delivery: z.string().optional(),
  stopsMonthlyGifts: z.boolean().optional(),
  code: z.string().optional(),
  error: z.string().optional(),
});

interface Body {
  code?: string;
  confirm?: boolean | string;
  userId?: string;
  email?: string;
}

type Route = keyof ReturnType<typeof createAccountClosure>;

interface Ask {
  body?: Body;
  headers?: Record<string, string>;
  connect?: () => ClosureConnection | null;
}

async function ask(route: Route, { body = {}, headers, connect }: Ask = {}) {
  const request = new Request(`${ORIGIN}${PATH}`, {
    method: route === "status" ? "GET" : "POST",
    headers: {
      host: "app.asymmetric.al",
      origin: ORIGIN,
      "content-type": "application/json",
      "x-asym-role-class": "donor",
      ...headers,
    },
    ...(route !== "status" && { body: JSON.stringify(body) }),
  });

  const response = await requests.inRequest(request, routes(connect)[route]);

  return {
    response,
    status: response.status,
    body: answerSchema.parse(JSON.parse((await response.text()) || "{}")),
  };
}

const calls = (name: string) => rpc.mock.calls.filter(([fn]) => fn === name);

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((line) => line.startsWith("__Host-account-closure="));

function mailedCode() {
  const text = deliver.mock.lastCall?.[1].text ?? "";
  const [, first, second] = /(\d{4}) (\d{4})/.exec(text) ?? [];

  return `${first}${second}`;
}

async function asked() {
  const { response } = await ask("sendCode");

  return {
    code: mailedCode(),
    cookie: cookieOf(response)?.split(";", 1)[0] ?? "",
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", transport);

  for (const fn of [rpc, deliver, deleteUser, readOwner, readContext]) {
    fn.mockReset();
  }

  readSender.mockReset();
  database();
  deliver.mockResolvedValue({ status: "sent" });
  readOwner.mockResolvedValue({ userId: USER, sessionId: SESSION });
  readContext.mockResolvedValue({
    assignment: {
      userId: USER,
      assignmentId: MEMBERSHIP,
      tenantId: TENANT,
      membershipRole: "donor",
    },
  });
  readSender.mockResolvedValue({ id: "sender" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await requests.settle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("closing an account is off until the release connects it", () => {
  const off = () => null;

  it("reports that it is unavailable and runs no command", async () => {
    await expect(ask("status", { connect: off })).resolves.toMatchObject({
      status: 200,
      body: { available: false },
    });

    for (const route of ["sendCode", "proveCode", "close"] as const) {
      const answer = await ask(route, {
        connect: off,
        body: { code: "12345678", confirm: true },
      });

      expect(answer.status).toBe(404);
    }

    expect(readOwner).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("connects to named actions only", () => {
    expect(Object.keys(closureConnection() ?? {}).toSorted()).toEqual([
      "closeAccount",
      "finishClosure",
      "issueCode",
      "mail",
      "proveCode",
    ]);
  });

  it("checks the session before it reaches for the service client", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.resetModules();

    const fresh =
      await import("../../../../../packages/api/src/identity/account-closure/connection");

    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "closure-service");
    const connect = () => fresh.closureConnection();

    readOwner.mockResolvedValue(null);
    await expect(
      ask("close", { connect, body: { confirm: true } }),
    ).resolves.toMatchObject({ status: 401 });

    readOwner.mockResolvedValue({ userId: USER, sessionId: SESSION });
    await expect(
      ask("close", { connect, body: { confirm: true } }),
    ).resolves.toMatchObject({
      status: 503,
      body: { code: "ACCOUNT_CLOSURE_TRY_AGAIN" },
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("is available once connected", async () => {
    await expect(ask("status")).resolves.toMatchObject({
      body: { available: true },
    });
  });
});

describe("who may ask", () => {
  const BODIES = {
    sendCode: {},
    proveCode: { code: "12345678" },
    close: { confirm: true },
  } as const;

  const steps = ["sendCode", "proveCode", "close"] as const;

  it.each(steps)("%s refuses a request from another site", async (step) => {
    const answer = await ask(step, {
      body: BODIES[step],
      headers: { origin: "https://elsewhere.example" },
    });

    expect(answer.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(steps)("%s refuses an organization's own name", async (step) => {
    const answer = await ask(step, {
      body: BODIES[step],
      headers: {
        host: "giving.ministry-example.org",
        origin: "https://giving.ministry-example.org",
      },
    });

    expect(answer.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(steps)("%s needs a verified session", async (step) => {
    readOwner.mockResolvedValue(null);
    expect((await ask(step, { body: BODIES[step] })).status).toBe(401);
    readOwner.mockResolvedValue("unavailable");
    expect((await ask(step, { body: BODIES[step] })).status).toBe(503);
    expect(readSender).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(steps)("%s refuses a person or mailbox in the body", async (step) => {
    for (const extra of [{ userId: USER }, { email: "other@example.test" }]) {
      const answer = await ask(step, { body: { ...BODIES[step], ...extra } });
      expect(answer.status).toBe(400);
    }

    expect(rpc).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe("the code", () => {
  it("goes only to the mailbox the database names, and the database gets only a digest", async () => {
    const { status, body, response } = await ask("sendCode");
    expect(status).toBe(200);

    const [request, mail] = deliver.mock.lastCall ?? [];
    expect(request).toMatchObject({
      tenantId: TENANT,
      membershipId: MEMBERSHIP,
      userId: USER,
      mailbox: MAILBOX,
    });

    const code = mailedCode();
    expect(code).toMatch(/^\d{8}$/);
    expect(mail?.subject).not.toContain(code.slice(0, 4));

    const [, args] = calls("issue_closure_code")[0] ?? [];
    expect(args).toEqual({
      p_user_id: USER,
      p_session_id: SESSION,
      p_code_digest: expect.stringMatching(/^\\x[0-9a-f]{64}$/) as unknown,
    });

    const cookie = cookieOf(response);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(response.headers.get("cache-control")).toContain("no-store");

    const said = JSON.stringify(body) + String(cookie);
    expect(said).not.toContain(code);
    expect(said).not.toContain(MAILBOX);
  });

  it("is not issued when the organization cannot send mail", async () => {
    readSender.mockResolvedValue(null);
    const answer = await ask("sendCode");
    expect(answer.status).toBe(503);
    expect(answer.body.code).toBe("ACCOUNT_CLOSURE_MAIL_UNAVAILABLE");
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["failed", "suppressed", "not_sent"] as const)(
    "is not claimed as sent when the mail is %s",
    async (status) => {
      deliver.mockResolvedValue({ status });
      const answer = await ask("sendCode");
      expect(answer.status).toBe(503);
      expect(answer.body.code).toBe("ACCOUNT_CLOSURE_MAIL_NOT_SENT");
    },
  );

  it("says so when the delivery is uncertain, and the code still works", async () => {
    deliver.mockRejectedValue(new Error(`${MAILBOX} timed out`));
    const answer = await ask("sendCode");
    expect(answer.body).toMatchObject({ ok: true, delivery: "uncertain" });
    expect(cookieOf(answer.response)).toBeDefined();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      MAILBOX,
    );
  });

  it("uses the donor's suspended membership only when no ordinary assignment exists", async () => {
    readContext.mockResolvedValueOnce({ assignment: null });
    await expect(ask("sendCode")).resolves.toMatchObject({ status: 200 });
    expect(readContext.mock.calls[1]?.[1]).toEqual({
      roleClass: "donor",
      tenantStatus: "suspended",
    });
    expect(deliver.mock.lastCall?.[0]).toMatchObject({
      membershipId: MEMBERSHIP,
      userId: USER,
      tenantId: TENANT,
    });
  });

  it("checks ownership again before using a suspended donor's mail sender", async () => {
    readContext
      .mockResolvedValueOnce({ assignment: null })
      .mockResolvedValueOnce({
        assignment: {
          userId: crypto.randomUUID(),
          assignmentId: MEMBERSHIP,
          tenantId: TENANT,
          membershipRole: "donor",
        },
      });
    expect((await ask("sendCode")).status).toBe(403);
    expect(readSender).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("needs a live membership on this surface to send from", async () => {
    readContext.mockResolvedValue({
      assignment: {
        userId: USER,
        assignmentId: MEMBERSHIP,
        tenantId: TENANT,
        membershipRole: "staff",
      },
    });
    expect((await ask("sendCode")).status).toBe(403);
    expect(readSender).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["too_many", 429],
    ["no_session", 401],
    ["closed", 409],
  ])("answers the database's %s with %i", async (reason, status) => {
    database({ issue_closure_code: () => ok({ issued: false, reason }) });
    expect((await ask("sendCode")).status).toBe(status);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("is proved with the same browser's secret", async () => {
    const { code, cookie } = await asked();

    const spaced = `${code.slice(0, 4)} ${code.slice(4)}`;

    await expect(
      ask("proveCode", { body: { code: spaced }, headers: { cookie } }),
    ).resolves.toMatchObject({ status: 200, body: { ok: true } });

    const [, args] = calls("prove_closure_code")[0] ?? [];
    expect(args).toMatchObject({ p_user_id: USER, p_session_id: SESSION });

    const elsewhere = await ask("proveCode", { body: { code } });
    expect(elsewhere.status).toBe(422);
    expect(calls("prove_closure_code")).toHaveLength(1);
  });

  it("counts a wrong code at the database and refuses it", async () => {
    const { code, cookie } = await asked();
    const wrong = code === "00000000" ? "11111111" : "00000000";

    const answer = await ask("proveCode", {
      body: { code: wrong },
      headers: { cookie },
    });

    expect(answer.status).toBe(422);
    expect(calls("prove_closure_code")).toHaveLength(1);
  });
});

describe("the last step", () => {
  const close = () => ask("close", { body: { confirm: true } });

  it("never infers that a previous attempt failed when it cannot verify the outcome", async () => {
    readOwner.mockResolvedValueOnce("unavailable");
    const unavailable = await close();

    expect(unavailable.status).toBe(503);
    expect(unavailable.body.error).not.toMatch(
      /still open|nothing has changed/i,
    );
    database({ close_account: () => refused("55P03", null) });
    const busy = await close();

    expect(busy.status).toBe(503);
    expect(busy.body.error).not.toMatch(/still open|nothing has changed/i);
  });

  it("needs an explicit confirmation", async () => {
    for (const body of [{}, { confirm: false }, { confirm: "true" }]) {
      expect((await ask("close", { body })).status).toBe(400);
    }

    expect(rpc).not.toHaveBeenCalled();
  });

  it("closes the session's own account, then follows up on that one login", async () => {
    const { status, body, response } = await close();
    expect(status).toBe(200);
    expect(body).toEqual({
      ok: true,
      status: "closed",
      stopsMonthlyGifts: true,
    });
    expect(calls("close_account")).toEqual([
      ["close_account", { p_user_id: USER, p_session_id: SESSION }],
    ]);
    expect(response.headers.getSetCookie().join("\n")).toMatch(
      /__Host-account-closure=;.*Max-Age=0/i,
    );
    expect(deleteUser).not.toHaveBeenCalled();

    await requests.settle();
    expect(calls("claim_identity_obligations")[0]?.[1]).toMatchObject({
      p_id: OBLIGATION,
      p_limit: 1,
    });
    expect(calls("retry_identity_stops")).toEqual([]);
    expect(deleteUser).toHaveBeenCalledExactlyOnceWith(
      USER,
      JSON.stringify({ should_soft_delete: true }),
    );
  });

  it("stays closed when the follow-up fails, and leaves it to the sweep", async () => {
    database({
      claim_identity_obligations: () => refused("08006", null, MAILBOX),
    });
    expect((await close()).status).toBe(200);
    await requests.settle();
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[auth] account_closure_follow_up_deferred"],
    ]);
  });

  it("can be repeated after a lost answer, without a membership", async () => {
    database({ close_account: () => closed("already_closed") });
    readContext.mockResolvedValue({ assignment: null });
    expect((await close()).body).toMatchObject({ ok: true, status: "closed" });
    await requests.settle();
    expect(deleteUser).toHaveBeenCalledOnce();
  });

  it.each([
    ["42501", "last_administrator", 409, "ACCOUNT_CLOSURE_LAST_ADMINISTRATOR"],
    ["42501", "FRESH_PROOF_REQUIRED", 409, "ACCOUNT_CLOSURE_PROOF_REQUIRED"],
    ["42501", "SESSION_EXPIRED", 401, "ACCOUNT_CLOSURE_SIGNED_OUT"],
    ["XX000", null, 503, "ACCOUNT_CLOSURE_NOT_CLOSED"],
  ])("answers %s %s with %i %s", async (code, hint, status, answer) => {
    database({ close_account: () => refused(code, hint) });
    const said = await close();
    expect(said).toMatchObject({ status, body: { code: answer } });
    expect(JSON.stringify(said.body)).not.toContain("private");
    await requests.settle();
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("tells a last administrator what to do", async () => {
    database({ close_account: () => refused("42501", "last_administrator") });
    expect((await close()).body.error).toMatch(/make someone else/i);
  });

  it("tells a platform operator what to do", async () => {
    database({
      close_account: () =>
        refused("42501", null, "platform_operator_cannot_close"),
    });
    await expect(close()).resolves.toMatchObject({
      status: 409,
      body: { code: "ACCOUNT_CLOSURE_OPERATOR" },
    });
  });

  it.each(["40001", "40P01", "55P03"])(
    "tries again when the transaction lost to another one (%s)",
    async (code) => {
      let tries = 0;
      database({
        close_account: () => {
          tries += 1;

          return tries === 1 ? refused(code, null) : closed();
        },
      });
      expect((await close()).status).toBe(200);
      expect(tries).toBe(2);
    },
  );

  it("does not claim a result when the database's answer is lost", async () => {
    database({
      close_account: () => {
        throw new TypeError("connection reset");
      },
    });
    await expect(close()).resolves.toMatchObject({
      status: 503,
      body: { code: "ACCOUNT_CLOSURE_UNCERTAIN" },
    });
  });

  it("does not call an unreadable answer a closure", async () => {
    database({ close_account: () => ok({ outcome: "closed" }) });
    await expect(close()).resolves.toMatchObject({
      status: 503,
      body: { code: "ACCOUNT_CLOSURE_UNCERTAIN" },
    });
  });
});
