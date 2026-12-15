import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST } from "../../../packages/api/src/auth/doorway";
import { ADDRESS_CHANGE_CREDENTIAL } from "../../../packages/api/src/auth/email-change-request";
import {
  landingDigest,
  newLandingId,
  newLinkSecrets,
  sealWithVerifier,
} from "../../../packages/api/src/auth/link-seal";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type { AuthMailRequest } from "../../../packages/api/src/identity/auth-mail-store";
import type { pressProtectedLink } from "../../../packages/api/src/identity/protected-links";

const h = vi.hoisted(() => ({
  after: new Array<() => Promise<void>>(),
  person: null as { id: string; email: string } | null,
  sessionDown: false,
  press: vi.fn<typeof pressProtectedLink>(),
  read: vi.fn(),
  record: vi.fn(),
  finish: vi.fn(),
  advance: vi.fn(),
  setAddress: vi.fn(),
  sender: vi.fn(),
  send: vi.fn<(request: AuthMailRequest, mail: AuthMail) => Promise<boolean>>(),
  suppressed: vi.fn<(tenantId: string, email: string) => Promise<boolean>>(),
  deliver:
    vi.fn<
      (request: AuthMailRequest, mail: AuthMail) => Promise<{ status: string }>
    >(),
  origin: vi.fn(),
}));

vi.mock("next/server", async (importActual) => ({
  ...(await importActual<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    h.after.push(task);
  },
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => {
        if (h.sessionDown) {
          return {
            data: { user: null },
            error: { name: "AuthRetryableFetchError", status: 503 },
          };
        }

        return h.person
          ? { data: { user: h.person }, error: null }
          : {
              data: { user: null },
              error: { name: "AuthSessionMissingError", status: 400 },
            };
      },
    },
  }),
  createAnonymousClient: () => null,
}));

vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  pressProtectedLink: h.press,
  readProtectedLanding: h.read,
  recordAddressChange: h.record,
  finishAddressChange: h.finish,
  advanceLoginLinkEpoch: h.advance,
  readProtectedLinkOrigin: h.origin,
}));

vi.mock("../../../packages/api/src/auth/auth-links", () => ({
  setLoginAddress: h.setAddress,
  redeemProviderToken: vi.fn(),
  visitorForwardingFetch: () => undefined,
}));

vi.mock("../../../packages/api/src/auth/auth-mail", async (importActual) => ({
  ...(await importActual<
    typeof import("../../../packages/api/src/auth/auth-mail")
  >()),
  readAuthSender: h.sender,
}));

vi.mock("../../../packages/api/src/identity/auth-mail-store", () => ({
  deliverAuthMail: h.deliver,
}));

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const USER = "2d4c6b8a-0f1e-4d3c-9b2a-1e0f9d8c7b6a";
const OTHER = "7e6d5c4b-3a29-4817-8f6e-5d4c3b2a1908";
const HOST = "app.asymmetric.al";
const ORIGIN = `https://${HOST}`;
const OLD = "person@example.test";
const NEW = "next@example.test";
const REQUEST = "0c9b8a7f-6e5d-4c3b-a291-807f6e5d4c3b";

const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope",
  replyTo: null,
};

const CSRF = "c".repeat(43);

const route = (selector: string) => ({ params: Promise.resolve({ selector }) });

function post(
  selector: string,
  fields: Record<string, string>,
  cookies: Record<string, string>,
) {
  return POST(
    new Request(`${ORIGIN}/admin/auth/link/${selector}`, {
      method: "POST",
      headers: {
        host: HOST,
        "x-asym-role-class": "staff",
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
        cookie: Object.entries(cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
      },
      body: new URLSearchParams({ csrf: CSRF, ...fields }).toString(),
    }),
    route(selector),
  );
}

const landingCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("asym_landing="));

const landingCleared = (response: Response) =>
  landingCookie(response)?.startsWith("asym_landing=;") ?? false;

type Kind = "address_change_current" | "address_change_new";

function link(kind: Kind) {
  const { selector, verifier } = newLinkSecrets();

  const sealed = sealWithVerifier(ADDRESS_CHANGE_CREDENTIAL, verifier, {
    tenantId: TENANT,
    nameGeneration: 0,
    surface: "staff",
    kind,
    selector,
  });

  h.press.mockImplementation(async (args: { landingSealed: Buffer | null }) =>
    args.landingSealed === null
      ? {
          status: "sealable",
          kind,
          surface: "staff",
          sealed,
          recipientUserId: USER,
        }
      : { status: "redeemed", kind, surface: "staff", landingSeconds: 600 },
  );

  return { selector, verifier };
}

function landed(kind: Kind) {
  const { selector } = newLinkSecrets();
  const landing = newLandingId();
  h.read.mockResolvedValue({
    status: "live",
    state: "redeemed",
    kind,
    surface: "staff",
  });

  const confirm = () =>
    post(
      selector,
      { step: "confirm" },
      {
        asym_doorway_csrf: CSRF,
        asym_landing: landing,
      },
    );

  return { selector, landing, confirm };
}

async function runAfter() {
  for (const task of h.after.splice(0)) {
    await task();
  }
}

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  h.after.length = 0;
  h.person = { id: USER, email: OLD };
  h.sessionDown = false;

  for (const fn of [
    h.press,
    h.read,
    h.record,
    h.finish,
    h.advance,
    h.setAddress,
    h.sender,
    h.send,
    h.suppressed,
    h.origin,
  ]) {
    fn.mockReset();
  }

  h.origin.mockResolvedValue({
    tenantId: TENANT,
    host: HOST,
    surface: "staff",
  });
  h.finish.mockResolvedValue("applied");
  h.advance.mockResolvedValue(undefined);
  h.setAddress.mockResolvedValue("changed");
  h.sender.mockResolvedValue(SENDER);
  h.send.mockResolvedValue(true);
  h.suppressed.mockResolvedValue(false);
  h.deliver.mockReset();
  h.deliver.mockImplementation(async (request, mail) =>
    (await h.suppressed(request.tenantId, request.recipient.email))
      ? { status: "suppressed" }
      : { status: (await h.send(request, mail)) ? "sent" : "failed" },
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("AL-2671 N4 2c (ruling D3): an authenticated link is never spent while signed out", () => {
  it.each([
    ["signed out", (): null => (h.person = null)],
    [
      "signed in as another login",
      () => (h.person = { id: OTHER, email: "other@example.test" }),
    ],
  ] as const)(
    "answers a press %s with the sign-in page and seals nothing",
    async (_who, setup) => {
      setup();
      const { selector, verifier } = link("address_change_new");

      const response = await post(
        selector,
        { step: "redeem", verifier },
        { asym_doorway_csrf: CSRF },
      );

      expect(response.status).toBe(401);
      const html = await response.text();
      expect(html).toContain("Sign in to continue");
      expect(html).toContain('href="/admin/login"');
      expect(h.press).toHaveBeenCalledOnce();
      const firstCall = h.press.mock.calls[0];
      assert.isDefined(firstCall);
      expect(firstCall[0].landingSealed).toBeNull();
      expect(landingCookie(response)).toBeUndefined();
    },
  );

  it("seals the press of a login signed in as the link's recipient and asks it to confirm", async () => {
    const { selector, verifier } = link("address_change_new");

    const response = await post(
      selector,
      { step: "redeem", verifier },
      { asym_doorway_csrf: CSRF },
    );

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Confirm your new sign-in e-mail");
    expect(html).toContain('name="step" value="confirm"');
    expect(h.press).toHaveBeenCalledTimes(2);
    const secondCall = h.press.mock.calls[1];
    assert.isDefined(secondCall);
    expect(secondCall[0].landingSealed).not.toBeNull();
    expect(landingCookie(response)).toMatch(/^asym_landing=[A-Za-z0-9_-]{43};/);
  });

  it.each([
    ["signed out", (): null => (h.person = null), 401],
    [
      "signed in as another login",
      () => (h.person = { id: OTHER, email: "other@example.test" }),
      401,
    ],
    ["signed in as the link's login", (): undefined => undefined, 200],
  ] as const)(
    "admits a press that resumes an earlier one again before it shows Confirm: %s (R6)",
    async (_who, setup, status) => {
      setup();
      const { selector, verifier } = newLinkSecrets();
      h.press.mockResolvedValue({
        status: "resumed",
        kind: "address_change_current",
        surface: "staff",
        landingSeconds: 600,
        recipientUserId: USER,
      });

      const response = await post(
        selector,
        { step: "redeem", verifier },
        { asym_doorway_csrf: CSRF, asym_landing: newLandingId() },
      );

      expect(response.status).toBe(status);
      const html = await response.text();

      if (status === 401) {
        expect(html).toContain("Sign in to continue");
        expect(html).not.toContain('name="step" value="confirm"');
      } else {
        expect(html).toContain('name="step" value="confirm"');
      }

      expect(h.press).toHaveBeenCalledOnce();
    },
  );

  it("records nothing for a confirmation made while signed out, and keeps the landing", async () => {
    h.person = null;
    const { confirm } = landed("address_change_current");
    const response = await confirm();
    expect(response.status).toBe(401);
    expect(h.record).not.toHaveBeenCalled();
    expect(landingCleared(response)).toBe(false);
  });
});

describe("AL-2671 N4 2c (ruling D3): the address changes only through both links of one request, by one function", () => {
  it("changes nothing on one link alone: the first confirmation is recorded and the person is told to open the other (rule 1)", async () => {
    h.record.mockResolvedValue({ status: "waiting" });
    const { confirm, landing, selector } = landed("address_change_current");
    const response = await confirm();
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain("One more step");
    expect(h.record).toHaveBeenCalledWith(
      {
        selector,
        surface: "staff",
        landingDigest: landingDigest(landing),
        nameGeneration: 0,
      },
      "address_change_current",
      USER,
    );
    expect(h.setAddress).not.toHaveBeenCalled();
    expect(h.finish).not.toHaveBeenCalled();
    expect(landingCleared(response)).toBe(true);
  });

  it("sets exactly the address the request's second link was sent to, through the one function, then finishes the request and tells the old address in one sentence with no link (rules 1 and 2)", async () => {
    h.record.mockResolvedValue({
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    });
    const { confirm } = landed("address_change_new");
    const response = await confirm();
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Your sign-in e-mail is changed");
    expect(html).toContain(NEW);
    expect(h.setAddress).toHaveBeenCalledExactlyOnceWith(USER, NEW);
    expect(h.finish).toHaveBeenCalledWith(
      expect.objectContaining({ surface: "staff", nameGeneration: 0 }),
      "address_change_new",
      USER,
      REQUEST,
      true,
    );
    const callOrder = h.setAddress.mock.invocationCallOrder[0];
    assert.isDefined(callOrder);
    const callOrder1 = h.finish.mock.invocationCallOrder[0];
    assert.isDefined(callOrder1);
    expect(callOrder).toBeLessThan(callOrder1);
    expect(landingCleared(response)).toBe(true);
    expect(h.send).not.toHaveBeenCalled();
    await runAfter();
    expect(h.send).toHaveBeenCalledOnce();
    const firstCall1 = h.send.mock.calls[0];
    assert.isDefined(firstCall1);
    const [request, mail] = firstCall1;
    expect(request).toEqual({
      tenantId: TENANT,
      purpose: "auth_address_changed",
      requestId: REQUEST,
      recipient: { kind: "login", id: USER, email: OLD },
    });
    expect(mail.subject).toBe("Your sign-in e-mail was changed");
    expect(mail.text).not.toMatch(/https?:\/\//);
    expect(mail.text).not.toContain(NEW);
    expect(mail.html).not.toContain("href");
  });

  it("leaves the request recorded and the landing kept when the provider fails after the record; pressing again finishes it with the same request's address (rule 2)", async () => {
    h.record.mockResolvedValue({
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    });
    h.setAddress.mockResolvedValueOnce("unavailable");
    const { confirm } = landed("address_change_new");
    const failed = await confirm();
    expect(failed.status).toBe(503);
    await expect(failed.text()).resolves.toContain(
      'name="step" value="confirm"',
    );
    expect(landingCleared(failed)).toBe(false);
    expect(h.finish).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();

    const again = await confirm();
    expect(again.status).toBe(200);
    expect(h.setAddress).toHaveBeenCalledTimes(2);
    expect(h.setAddress).toHaveBeenLastCalledWith(USER, NEW);
    expect(h.finish).toHaveBeenCalledOnce();
  });

  it("answers 503 and keeps the landing when the request cannot be finished after the provider changed the address", async () => {
    h.record.mockResolvedValue({
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    });
    h.finish.mockRejectedValue(new Error("records down"));
    const { confirm } = landed("address_change_new");
    const response = await confirm();
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
  });

  it("still ends the login's links when a newer request ended this one after the provider changed the address", async () => {
    h.record.mockResolvedValue({
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    });
    h.finish.mockResolvedValue("refused");
    const { confirm } = landed("address_change_new");
    const response = await confirm();
    expect(response.status).toBe(200);
    expect(h.advance).toHaveBeenCalledWith(USER);
  });

  it("gives one generic sentence, and changes nothing, when the new address has a login, the provider refuses it, or the records decline it (rule 4)", async () => {
    const bodies: string[] = [];

    for (const [setup, applied] of [
      [() => h.setAddress.mockResolvedValue("taken"), false],
      [() => h.setAddress.mockResolvedValue("refused"), false],
      [() => h.record.mockResolvedValue({ status: "declined" }), null],
    ] as const) {
      h.record.mockResolvedValue({
        status: "ready",
        requestId: REQUEST,
        newEmail: NEW,
        oldEmail: OLD,
      });
      h.finish.mockClear();
      h.finish.mockResolvedValue("declined");
      setup();
      const { confirm } = landed("address_change_new");
      const response = await confirm();
      expect(response.status).toBe(200);
      const html = await response.text();
      bodies.push(html.replaceAll(/nonce="[^"]*"/g, ""));
      expect(html).toContain("Your sign-in e-mail wasn’t changed");
      expect(html).not.toContain(NEW);
      expect(landingCleared(response)).toBe(true);

      if (applied === false) {
        expect(h.finish).toHaveBeenCalledWith(
          expect.anything(),
          "address_change_new",
          USER,
          REQUEST,
          false,
        );
      } else {
        expect(h.finish).not.toHaveBeenCalled();
      }
    }

    expect(new Set(bodies).size).toBe(1);
    await runAfter();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("tells the old address nothing when it is suppressed, and never through a sender other than the organization's", async () => {
    h.record.mockResolvedValue({
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    });
    h.suppressed.mockResolvedValue(true);
    await (await landed("address_change_current")).confirm();
    await runAfter();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.deliver).toHaveBeenCalledWith(
      {
        tenantId: TENANT,
        purpose: "auth_address_changed",
        requestId: REQUEST,
        recipient: { kind: "login", id: USER, email: OLD },
      },
      expect.anything(),
    );
    h.suppressed.mockResolvedValue(false);
    h.sender.mockResolvedValue(null);
    h.deliver.mockClear();
    await (await landed("address_change_current")).confirm();
    await runAfter();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it("tells the address the request's current link went to, never the address the session reads after the provider's change, under one key for the request whichever attempt finishes it (R4)", async () => {
    h.record.mockResolvedValue({
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    });
    h.finish.mockRejectedValueOnce(new Error("records down"));
    const { confirm } = landed("address_change_new");
    const failed = await confirm();
    expect(failed.status).toBe(503);
    h.person = { id: USER, email: NEW };
    const again = await confirm();
    expect(again.status).toBe(200);
    await runAfter();
    expect(h.send).toHaveBeenCalledWith(
      {
        tenantId: TENANT,
        purpose: "auth_address_changed",
        requestId: REQUEST,
        recipient: { kind: "login", id: USER, email: OLD },
      },
      expect.any(Object),
    );

    for (const [request, mail] of h.send.mock.calls) {
      expect(request).toEqual({
        tenantId: TENANT,
        purpose: "auth_address_changed",
        requestId: REQUEST,
        recipient: { kind: "login", id: USER, email: OLD },
      });
      expect(mail.subject).toBe("Your sign-in e-mail was changed");
    }
  });

  it("refuses a landing the records refuse (a moved name among them) before any provider call, and answers unavailable while the session cannot be read", async () => {
    h.record.mockResolvedValue({ status: "refused" });
    const refused = await (await landed("address_change_new")).confirm();
    expect(refused.status).toBe(410);
    expect(h.setAddress).not.toHaveBeenCalled();
    expect(h.finish).not.toHaveBeenCalled();
    h.sessionDown = true;
    const down = await (await landed("address_change_new")).confirm();
    expect(down.status).toBe(503);
  });
});
