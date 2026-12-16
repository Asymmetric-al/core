import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  open: vi.fn(),
  confirm: vi.fn(),
  consume: vi.fn(),
  advance: vi.fn(),
  answer: vi.fn(),
  user: { current: null as { id: string; email: string } | null },
  order: [] as string[],
  calls: [] as {
    name: string;
    args: { p_tenant_id: string; p_token: string };
    headers: Record<string, string>;
  }[],
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => Array.from(h.jar, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      h.jar.set(name, value);
    },
  }),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: h.user.current }, error: null }),
    },
    rpc: (name: string, args: { p_tenant_id: string; p_token: string }) => {
      const call = { name, args, headers: {} as Record<string, string> };
      h.calls.push(call);

      return {
        setHeader(header: string, value: string) {
          call.headers[header] = value;
          h.order.push(name);

          return Promise.resolve(h.answer(name, args));
        },
        then(
          resolve: (value: unknown) => unknown,
          reject: (reason: unknown) => unknown,
        ) {
          h.order.push(name);

          return Promise.resolve(h.answer(name, args)).then(resolve, reject);
        },
      };
    },
  }),
}));

vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  openProtectedLanding: h.open,
  confirmProtectedLanding: h.confirm,
  consumeProtectedLanding: h.consume,
  advanceLoginLinkEpoch: h.advance,
}));

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";

const USER = {
  id: "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d",
  email: "giver@example.test",
};

const SOMEONE = {
  id: "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47",
  email: "else@example.test",
};

const TOKEN = "t".repeat(43);
const SELECTOR = "s".repeat(43);
const LANDING = newLandingId();

function context() {
  return {
    request: new Request(`https://donor.example.test/auth/link/${SELECTOR}`, {
      method: "POST",
      headers: { "x-asym-front-visitor": "198.51.100.40" },
    }),
    selector: SELECTOR,
    path: `/auth/link/${SELECTOR}`,
    recoveryPath: "/forgot-password",
    tenantId: TENANT,
    nameGeneration: 0,
    surface: "donor_account" as const,
    landingId: LANDING,
    csrf: "c".repeat(43),
  };
}

const opening = (awaitsConfirmation = false) => ({
  status: "sealed",
  recipientUserId: USER.id,
  sealed: sealWithLanding(TOKEN, LANDING, {
    tenantId: TENANT,
    nameGeneration: 0,
    surface: "donor_account",
    kind: "account_claim",
    selector: SELECTOR,
  }),
  awaitsConfirmation,
});

const form = (fields: Record<string, string>) => new URLSearchParams(fields);

function producer() {
  const result = doorwayProducer("account_claim");
  assert.isDefined(result);

  return result;
}

const clearsLanding = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((cookie) => cookie.startsWith("asym_landing=;"));

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  h.jar.clear();
  h.calls.length = 0;
  h.order.length = 0;

  for (const fn of [h.open, h.confirm, h.consume, h.advance, h.answer]) {
    fn.mockReset();
  }

  h.user.current = USER;
  h.open.mockResolvedValue(opening());
  h.confirm.mockImplementation(async () => {
    h.order.push("confirm");

    return true;
  });
  h.consume.mockImplementation(async () => {
    h.order.push("use");

    return true;
  });
  h.advance.mockResolvedValue(true);
  h.answer.mockReturnValue({
    data: { status: "linked" },
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2678 WP5 claim B: the claim link's landing step", () => {
  it("is a doorway kind of its own", () => {
    expect(producer()).toBeDefined();
    expect(producer().kind).toBe("account_claim");
  });

  it("asks the login signed in here only to add the history, with no password, and anyone else to sign in with that login first", async () => {
    const view = await producer().landing(context());
    expect(view.title).toBe("Add your giving history");
    expect(view.form).toMatchObject({
      step: "claim",
      button: "Add your giving history",
    });
    expect(view.form?.password).toBeUndefined();

    for (const someone of [null, SOMEONE]) {
      h.user.current = someone;
      const signIn = await producer().landing(context());
      expect(signIn.form).toBeUndefined();
      expect(signIn.link).toEqual({ href: "/login", label: "Sign in" });
    }

    expect(h.calls).toEqual([]);
  });

  it("refuses a landing the store refuses, or one that still awaits its login's confirmation, and offers a new claim link rather than a password reset", async () => {
    for (const refused of [{ status: "refused" }, opening(true)]) {
      h.open.mockResolvedValue(refused);
      const view = await producer().landing(context());
      expect(view.title).toBe("This link can’t be used");
      expect(view.link?.href).toBe("/auth/claim");
      expect(
        (await producer().act(context(), form({ step: "claim" }))).status,
      ).toBe(410);
    }

    expect(h.calls).toEqual([]);
  });

  it("redeems the sealed token as the signed-in login, in the link's own organization, then confirms and uses the landing and goes to the donor home", async () => {
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(h.calls).toEqual([
      {
        name: "redeem_account_claim",
        args: { p_tenant_id: TENANT, p_token: TOKEN },
        headers: { "x-asym-tenant": TENANT },
      },
    ]);
    expect(h.order).toEqual(["redeem_account_claim", "confirm", "use"]);
    expect(h.confirm).toHaveBeenCalledWith(
      expect.anything(),
      "account_claim",
      USER.id,
    );
    expect(h.consume).toHaveBeenCalledWith(
      expect.anything(),
      "account_claim",
      USER.id,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/donor-dashboard");
    expect(clearsLanding(response)).toBe(true);
  });

  it.each(["expired", "unavailable"])(
    "keeps a committed redemption successful when landing confirmation is %s",
    async (failure) => {
      if (failure === "expired") {
        h.confirm.mockResolvedValue(false);
      } else {
        h.confirm.mockRejectedValue(new Error("unavailable"));
      }

      h.consume.mockResolvedValue(false);
      const response = await producer().act(context(), form({ step: "claim" }));
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/donor-dashboard");
      expect(clearsLanding(response)).toBe(true);
      expect(h.consume).toHaveBeenCalledOnce();
      expect(h.advance.mock.calls).toEqual(
        failure === "unavailable" ? [[USER.id]] : [],
      );
    },
  );

  it("answers a refused redemption with the neutral refusal, linking nothing and keeping no way home", async () => {
    h.answer.mockReturnValue({
      data: { status: "refused" },
      error: null,
    });
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(response.status).toBe(410);
    expect(response.headers.get("location")).toBeNull();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("answers an outage as unavailable and keeps the landing for a retry", async () => {
    h.answer.mockReturnValue({
      data: null,
      error: { code: "57014", message: "canceling statement" },
    });
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(response.status).toBe(503);
    expect(clearsLanding(response)).toBe(false);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("redeems nothing for a browser signed in as anyone else or not at all, or for another step, and keeps the landing for after sign-in", async () => {
    for (const someone of [null, SOMEONE]) {
      h.user.current = someone;
      const response = await producer().act(context(), form({ step: "claim" }));
      expect(response.status).toBe(401);
      expect(clearsLanding(response)).toBe(false);
    }

    h.user.current = USER;
    expect(
      (await producer().act(context(), form({ step: "password" }))).status,
    ).toBe(410);
    expect(h.calls).toEqual([]);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("advances the login's epoch when the landing cannot be used after a redemption", async () => {
    h.consume.mockResolvedValue(false);
    const response = await producer().act(context(), form({ step: "claim" }));
    expect(response.status).toBe(303);
    expect(h.advance).toHaveBeenCalledWith(USER.id);
  });
});
