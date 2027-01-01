import {
  stubIdentityRequests,
  ExpectedOutageError,
} from "./identity-transport";
import type { MailRecordStatus } from "../../../packages/api/src/email/gateway";
import { createAuthRequests } from "./next-auth-request";
import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
import { z } from "zod";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { postToDoorway } from "../../../packages/api/src/auth/doorway";
import { addressChangeProducer } from "../../../packages/api/src/auth/address-change";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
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

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const { inRequest, settle: runAfter } = createAuthRequests();

let signedInPerson: { id: string; email: string } | null = null;

const h = vi.hoisted(() => ({
  sessionDown: false,
  endOthers: vi.fn<(scope: string | null) => number>(),
  press: vi.fn<typeof pressProtectedLink>(),
  read: vi.fn(),
  record: vi.fn(),
  finish: vi.fn(),
  advance: vi.fn(),
  setAddress:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-links").setLoginAddress
    >(),
  sender:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-mail").readAuthSender
    >(),
  send: vi.fn<(request: AuthMailRequest, mail: AuthMail) => Promise<boolean>>(),
  suppressed: vi.fn<(tenantId: string, email: string) => Promise<boolean>>(),
  deliver:
    vi.fn<
      (
        request: AuthMailRequest,
        mail: AuthMail,
      ) => Promise<{ status: MailRecordStatus }>
    >(),
  origin: vi.fn(),
}));

const token = "fixture-access";

function cookieFor(userId: string) {
  const session = {
    access_token: token,
    refresh_token: "fixture-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: userId },
  };

  return `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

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
  id: "sender",
};

const CSRF = "c".repeat(43);

const route = (selector: string) => ({ params: Promise.resolve({ selector }) });

function post(
  selector: string,
  fields: Record<string, string>,
  cookies: Record<string, string>,
) {
  const message = new Request(`${ORIGIN}/admin/auth/link/${selector}`, {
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
  });

  const headers = new Headers({ host: HOST });

  if (signedInPerson) {
    headers.set(
      "cookie",
      `__Host-sb-address-auth-token=${cookieFor(signedInPerson.id)}`,
    );
  }

  return inRequest(
    message,
    (request) =>
      postToDoorway(request, route(selector), (kind) =>
        kind === "address_change_current" || kind === "address_change_new"
          ? addressChangeProducer(kind, h.deliver)
          : doorwayProducer(kind),
      ),
    headers,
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

const unexpected: string[] = [];
const ownName = vi.fn<() => Response>();

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://address.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture");
  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
  stubIdentityRequests(
    {
      pressProtectedLink: h.press,
      readProtectedLanding: h.read,
      recordAddressChange: h.record,
      finishAddressChange: h.finish,
      advanceLoginLinkEpoch: h.advance,
      readProtectedLinkOrigin: h.origin,
    },
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      if (
        request.method === "GET" &&
        request.url === "https://address.example.test/auth/v1/user" &&
        request.headers.get("apikey") === "fixture" &&
        request.headers.get("authorization") === `Bearer ${token}`
      ) {
        if (h.sessionDown) {
          return Response.json({}, { status: 503 });
        }

        if (signedInPerson) {
          return Response.json(signedInPerson);
        }
      }

      if (
        request.method === "POST" &&
        request.url.startsWith(
          "https://address.example.test/auth/v1/logout?",
        ) &&
        request.headers.get("authorization") === `Bearer ${token}`
      ) {
        const status = h.endOthers(
          new URL(request.url).searchParams.get("scope"),
        );

        return status === 204
          ? new Response(null, { status })
          : Response.json({ message: "down" }, { status });
      }

      if (
        request.method === "POST" &&
        request.url ===
          "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender" &&
        request.headers.get("apikey") === "fixture-sender-key"
      ) {
        const { p_tenant_id: tenantId } = z
          .strictObject({ p_tenant_id: z.string() })
          .parse(await request.json());

        const sender = await h.sender(tenantId);

        if (!sender) {
          return Response.json(null);
        }

        return Response.json({
          id: "sender",
          tenant_id: tenantId,
          is_connected: true,
          domain_authenticated: true,
          default_from_email: sender.fromEmail,
          default_from_name: sender.fromName,
          reply_to_email: sender.replyTo,
          resend_api_key_encrypted: encryptResendApiKey(sender.apiKey),
        });
      }

      if (
        request.url.startsWith("https://sender.example.test/rest/v1/tenants?")
      ) {
        return ownName();
      }

      if (
        request.url ===
          "https://address.example.test/rest/v1/rpc/own_login_mailbox" &&
        request.headers.get("authorization") === `Bearer ${token}`
      ) {
        return Response.json(OLD);
      }

      if (
        request.method !== "PUT" ||
        request.url !==
          `https://address.example.test/auth/v1/admin/users/${USER}`
      ) {
        unexpected.push(request.url);
        throw new Error("Unexpected address update");
      }

      const body = z
        .strictObject({ email: z.string(), email_confirm: z.literal(true) })
        .parse(await request.json());

      const status = await h.setAddress(USER, body.email);

      if (status === "changed") {
        return Response.json({ id: USER, email: body.email });
      }

      if (status === "taken") {
        return Response.json({ error_code: "email_exists" }, { status: 422 });
      }

      return Response.json({}, { status: status === "refused" ? 400 : 503 });
    },
  );
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  signedInPerson = { id: USER, email: OLD };
  h.sessionDown = false;

  for (const fn of [
    h.endOthers,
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
  h.endOthers.mockReturnValue(204);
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

afterEach(async () => {
  try {
    await runAfter();
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    assert.deepEqual(unexpected.splice(0), []);
  }
});

describe("AL-2671 N4 2c (ruling D3): an authenticated link is never spent while signed out", () => {
  it.each([
    ["signed out", (): null => (signedInPerson = null), "sign in"],
    [
      "signed in as another login",
      () => (signedInPerson = { id: OTHER, email: "other@example.test" }),
      "switch",
    ],
  ] as const)(
    "answers a press %s with the way to the right account and seals nothing",
    async (_who, setup, next) => {
      setup();
      const { selector, verifier } = link("address_change_new");

      const response = await post(
        selector,
        { step: "redeem", verifier },
        { asym_doorway_csrf: CSRF },
      );

      expect(response.status).toBe(401);
      const html = await response.text();
      expect(html).toContain(
        next === "switch"
          ? 'name="step" value="switch"'
          : 'href="/admin/login">Sign in</a>',
      );
      expect(html).not.toContain(verifier);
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
    [
      "signed out",
      (): null => (signedInPerson = null),
      401,
      "Sign in to continue",
    ],
    [
      "signed in as another login",
      () => (signedInPerson = { id: OTHER, email: "other@example.test" }),
      401,
      'name="step" value="switch"',
    ],
    [
      "signed in as the link's login",
      (): undefined => undefined,
      200,
      'name="step" value="confirm"',
    ],
  ] as const)(
    "admits a press that resumes an earlier one again before it shows Confirm: %s (R6)",
    async (_who, setup, status, control) => {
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

      expect(html.includes('name="step" value="confirm"')).toBe(status === 200);
      expect(html).toContain(control);

      expect(h.press).toHaveBeenCalledOnce();
    },
  );

  it("records nothing for a confirmation made while signed out, and keeps the landing", async () => {
    signedInPerson = null;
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
    expect(mail.subject).toBe("Your sign-in e-mail for Give Hope was changed");
    expect(mail.text).not.toMatch(/https?:\/\//);
    expect(mail.text).not.toContain(NEW);
    expect(mail.html).not.toContain("href");
  });

  it("offers sign-in without revealing the outcome when Confirm is repeated after the address changed", async () => {
    h.record.mockResolvedValue({
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    });
    const { confirm, selector } = landed("address_change_new");
    const applied = await confirm();
    expect(applied.status).toBe(200);
    signedInPerson = { id: USER, email: NEW };
    h.read.mockResolvedValue({ status: "refused" });

    const retry = await confirm();

    const withoutLanding = await post(
      selector,
      { step: "confirm" },
      { asym_doorway_csrf: CSRF },
    );

    for (const response of [retry, withoutLanding]) {
      expect(response.status).toBe(410);
      expect(landingCleared(response)).toBe(true);
      expect(response.headers.getSetCookie()).toHaveLength(1);
      const html = await response.text();
      expect(html).toContain("This link can’t be used");
      expect(html).toContain('href="/admin/login">Sign in</a>');
      expect(html).toContain("If you confirmed both links");
      expect(html).not.toContain("forgot-password");
      expect(html).not.toContain(OLD);
      expect(html).not.toContain(NEW);
      expect(html).not.toContain("<form");
    }

    await runAfter();
    expect(h.record).toHaveBeenCalledOnce();
    expect(h.setAddress).toHaveBeenCalledOnce();
    expect(h.finish).toHaveBeenCalledOnce();
    expect(h.send).toHaveBeenCalledOnce();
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
    h.finish.mockRejectedValue(new ExpectedOutageError("records down"));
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

      const declined = [
        expect.anything(),
        "address_change_new",
        USER,
        REQUEST,
        false,
      ];

      expect(h.finish.mock.calls).toEqual(applied === false ? [declined] : []);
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
    await landed("address_change_current").confirm();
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
    await landed("address_change_current").confirm();
    await runAfter();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it.each([
    ["Harbor Trust", () => Response.json([{ name: "Harbor Trust" }])],
    [
      "your organization",
      () => Response.json({ message: "down" }, { status: 503 }),
    ],
  ])(
    "tells the old address in the name of %s when the sender has none, whether or not that name can be read",
    async (shown, answer) => {
      h.record.mockResolvedValue({
        status: "ready",
        requestId: REQUEST,
        newEmail: NEW,
        oldEmail: OLD,
      });
      h.sender.mockResolvedValue({ ...SENDER, fromName: null });
      ownName.mockImplementation(answer);
      await landed("address_change_current").confirm();
      await runAfter();
      expect(h.deliver.mock.calls[0]?.[1]).toMatchObject({
        subject: `Your sign-in e-mail for ${shown} was changed`,
      });
    },
  );

  it("tells the address the request's current link went to, never the address the session reads after the provider's change, under one key for the request whichever attempt finishes it (R4)", async () => {
    h.record.mockResolvedValue({
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    });
    h.finish.mockRejectedValueOnce(new ExpectedOutageError("records down"));
    const { confirm } = landed("address_change_new");
    const failed = await confirm();
    expect(failed.status).toBe(503);
    signedInPerson = { id: USER, email: NEW };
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
      expect(mail.subject).toBe(
        "Your sign-in e-mail for Give Hope was changed",
      );
    }
  });

  it("refuses a landing the records refuse (a moved name among them) before any provider call, and answers unavailable while the session cannot be read", async () => {
    h.record.mockResolvedValue({ status: "refused" });
    const refused = await landed("address_change_current").confirm();
    expect(refused.status).toBe(410);
    expect(landingCleared(refused)).toBe(true);
    await expect(refused.text()).resolves.toContain(
      'href="/admin/login">Sign in</a>',
    );
    expect(h.setAddress).not.toHaveBeenCalled();
    expect(h.finish).not.toHaveBeenCalled();
    h.sessionDown = true;
    const down = await landed("address_change_new").confirm();
    expect(down.status).toBe(503);
  });
});

describe("the address of a donor with a separate login changes at the account, not at the provider (AL-2671)", () => {
  const ready = {
    status: "ready",
    requestId: REQUEST,
    newEmail: NEW,
    oldEmail: OLD,
  };

  beforeEach(() => {
    signedInPerson = {
      id: USER,
      email: `${"9".repeat(32)}@donor-login.invalid`,
    };
    h.record.mockResolvedValue(ready);
  });

  it("finishes the request once, names the new address and tells the old one", async () => {
    const { confirm } = landed("address_change_new");
    const response = await confirm();
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain(NEW);
    expect(landingCleared(response)).toBe(true);
    expect(h.finish).toHaveBeenCalledOnce();
    expect(h.finish.mock.calls[0]?.slice(2)).toEqual([USER, REQUEST, true]);
    await runAfter();
    expect(h.deliver.mock.calls.map(([asked]) => asked.recipient)).toEqual([
      { kind: "login", id: USER, email: OLD },
    ]);
    expect(h.setAddress).not.toHaveBeenCalled();
  });

  it.each(["declined", "refused"])(
    "says the address stayed as it was when the records answer %s, and tells nobody of a change",
    async (answer) => {
      h.finish.mockResolvedValue(answer);
      const { confirm } = landed("address_change_new");
      const response = await confirm();
      const html = await response.text();
      expect(html).toContain("wasn’t changed");
      expect(html).not.toContain(NEW);
      expect(landingCleared(response)).toBe(true);
      await runAfter();
      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.setAddress).not.toHaveBeenCalled();
    },
  );

  it("asks again when an answer is lost, and still tells the old address of the change", async () => {
    h.finish.mockRejectedValueOnce(new ExpectedOutageError("lost"));
    const { confirm } = landed("address_change_new");
    const response = await confirm();
    await expect(response.text()).resolves.toContain(NEW);
    await runAfter();
    expect(h.deliver).toHaveBeenCalledOnce();
    expect(h.setAddress).not.toHaveBeenCalled();
  });

  it("answers 503 and keeps the landing while the records are down, and tells nobody of a change", async () => {
    h.finish.mockRejectedValue(new ExpectedOutageError("down"));
    const { confirm } = landed("address_change_new");
    const response = await confirm();
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    await runAfter();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.setAddress).not.toHaveBeenCalled();
  });
});

describe.each([
  ["a separate login", `${"9".repeat(32)}@donor-login.invalid`],
  ["a shared login", OLD],
])(
  "a finished change of the sign-in address ends the other sessions of %s (AL-2671)",
  (_kind, email) => {
    const ready = {
      status: "ready",
      requestId: REQUEST,
      newEmail: NEW,
      oldEmail: OLD,
    };

    beforeEach(() => {
      signedInPerson = { id: USER, email };
      h.record.mockResolvedValue(ready);
    });

    it("ends them once, before anything changes, and keeps the session that finishes", async () => {
      const { confirm } = landed("address_change_new");
      const response = await confirm();
      expect(response.status).toBe(200);
      await expect(response.text()).resolves.toContain(
        `From now on, sign in with ${NEW}. Your other devices were signed out.`,
      );
      expect(h.endOthers.mock.calls).toEqual([["others"]]);

      const [ended] = h.endOthers.mock.invocationCallOrder;
      assert.isDefined(ended);

      for (const changing of [h.setAddress, h.finish]) {
        for (const order of changing.mock.invocationCallOrder) {
          expect(ended).toBeLessThan(order);
        }
      }

      expect(
        response.headers
          .getSetCookie()
          .filter((cookie) => cookie.includes("auth-token")),
      ).toEqual([]);
    });

    it("changes nothing while they cannot be ended, and the next Confirm does both", async () => {
      h.endOthers.mockReturnValue(503);
      const { confirm } = landed("address_change_new");
      const failed = await confirm();
      expect(failed.status).toBe(503);
      await expect(failed.text()).resolves.toContain(
        "We couldn’t finish the change. Press Confirm to try again.",
      );
      expect(landingCleared(failed)).toBe(false);
      await runAfter();
      expect(h.setAddress).not.toHaveBeenCalled();
      expect(h.finish).not.toHaveBeenCalled();
      expect(h.deliver).not.toHaveBeenCalled();

      h.endOthers.mockClear();
      h.endOthers.mockReturnValue(204);
      const again = await confirm();
      expect(again.status).toBe(200);
      expect(h.endOthers).toHaveBeenCalledOnce();
      expect(h.finish).toHaveBeenCalledOnce();
    });

    it.each(["waiting", "declined", "refused"])(
      "ends nobody's session when the records answer %s",
      async (status) => {
        h.record.mockResolvedValue({ status });
        await landed("address_change_new").confirm();
        expect(h.endOthers).not.toHaveBeenCalled();
      },
    );
  },
);
